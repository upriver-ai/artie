/**
 * Custom emoji catalog resolver.
 *
 * Merges optional static emojis (from `emojis.json` compiled at build time or
 * `CUSTOM_EMOJIS_JSON` env var) with live Slack workspace custom emojis via
 * `emoji.list` when `SLACK_BOT_TOKEN` has the `emoji:read` scope.
 *
 * Returns a null-prototype map keyed by normalized shortcode (`:name:`) -> HTTPS URL.
 */
import { STATIC_EMOJIS } from "../_generated/emojis.mjs";

export const CUSTOM_EMOJI_RE = /^:[a-z0-9][a-z0-9_+-]{0,48}:$/i;
const RAW_SHORTCODE_RE = /^[a-z0-9][a-z0-9_+-]{0,48}$/i;
const MAX_URL_LEN = 500;
const MAX_CUSTOM_EMOJIS = 5000;
const MAX_ALIAS_DEPTH = 5;
const SLACK_CACHE_TTL_MS = 10 * 60 * 1000;
const SLACK_ERROR_TTL_MS = 5 * 60 * 1000;

let slackCache = {
  tokenKey: null,
  expiresAt: 0,
  map: Object.create(null),
};

export function resetEmojiCacheForTest() {
  slackCache = {
    tokenKey: null,
    expiresAt: 0,
    map: Object.create(null),
  };
}

export function normalizeShortcode(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().toLowerCase();
  if (CUSTOM_EMOJI_RE.test(trimmed)) return trimmed;
  if (RAW_SHORTCODE_RE.test(trimmed)) return `:${trimmed}:`;
  return "";
}

export function isCustomEmojiShortcode(raw) {
  return typeof raw === "string" && CUSTOM_EMOJI_RE.test(raw.trim());
}

export function cleanHttpsEmojiUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_LEN) return null;
  if (!/^https:\/\//i.test(trimmed)) return null;
  return trimmed;
}

export function normalizeEmojiMap(rawMap) {
  const out = Object.create(null);
  if (!rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) return out;

  // Build normalized lookup first so alias chains resolve cleanly.
  const entries = Object.create(null);
  let count = 0;
  for (const [k, v] of Object.entries(rawMap)) {
    if (count >= MAX_CUSTOM_EMOJIS) break;
    const code = normalizeShortcode(k);
    if (!code || typeof v !== "string") continue;
    entries[code] = v.trim();
    count += 1;
  }

  for (const code of Object.keys(entries)) {
    let val = entries[code];
    let depth = 0;
    const seen = new Set([code]);
    while (val && /^alias:/i.test(val) && depth < MAX_ALIAS_DEPTH) {
      const target = normalizeShortcode(val.slice(6));
      if (!target || seen.has(target) || !Object.hasOwn(entries, target)) {
        val = "";
        break;
      }
      seen.add(target);
      val = entries[target];
      depth += 1;
    }
    const url = cleanHttpsEmojiUrl(val);
    if (url) out[code] = url;
  }
  return out;
}

function loadEnvStaticEmojis(env) {
  const raw = env?.CUSTOM_EMOJIS_JSON;
  if (!raw || typeof raw !== "string") return Object.create(null);
  try {
    return normalizeEmojiMap(JSON.parse(raw));
  } catch {
    return Object.create(null);
  }
}

async function loadSlackEmojis(env, fetchImpl) {
  const token = (env?.SLACK_BOT_TOKEN || "").trim();
  if (!token) return Object.create(null);

  const now = Date.now();
  if (slackCache.tokenKey === token && slackCache.expiresAt > now) {
    return slackCache.map;
  }

  try {
    const res = await fetchImpl("https://slack.com/api/emoji.list", {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok || !data.emoji) {
      // Missing `emoji:read` scope or transient error: degrade gracefully and back off.
      slackCache = {
        tokenKey: token,
        expiresAt: now + SLACK_ERROR_TTL_MS,
        map: Object.create(null),
      };
      return slackCache.map;
    }
    const resolved = normalizeEmojiMap(data.emoji);
    slackCache = {
      tokenKey: token,
      expiresAt: now + SLACK_CACHE_TTL_MS,
      map: resolved,
    };
    return resolved;
  } catch {
    slackCache = {
      tokenKey: token,
      expiresAt: now + SLACK_ERROR_TTL_MS,
      map: Object.create(null),
    };
    return slackCache.map;
  }
}

export async function loadCustomEmojis({
  env = process.env,
  fetchImpl = fetch,
  staticEmojis = STATIC_EMOJIS,
} = {}) {
  const merged = Object.create(null);
  const fromBuild = normalizeEmojiMap(staticEmojis);
  const fromEnv = loadEnvStaticEmojis(env);
  const fromSlack = await loadSlackEmojis(env, fetchImpl);

  // Precedence: Slack workspace -> build-time emojis.json -> env override
  for (const src of [fromSlack, fromBuild, fromEnv]) {
    for (const key of Object.keys(src)) {
      if (Object.keys(merged).length >= MAX_CUSTOM_EMOJIS && !Object.hasOwn(merged, key)) {
        break;
      }
      merged[key] = src[key];
    }
  }
  return merged;
}
