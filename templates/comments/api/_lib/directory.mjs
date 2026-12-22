/**
 * Deterministic person and address directory for comment notifications.
 *
 * Resolution order (zero fuzzy name guessing):
 * 1. Direct Slack user ID (from verified session or subscriber record).
 * 2. Explicit `people.json` roster compiled into `api/_generated/people.mjs`
 *    (matches exact id, emails, GitHub noreply login, slackUserId, or aliases/name).
 * 3. Optional `SLACK_AUTHOR_MAP_JSON` env var override.
 * 4. Optional exact Slack `users.lookupByEmail` for non-noreply email addresses.
 */
import { PEOPLE_ROSTER } from "../_generated/people.mjs";

const SLACK_API_BASE = "https://slack.com/api";
const LOOKUP_TIMEOUT_MS = 5000;

export function normalizeKey(val) {
  return String(val || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function extractSlackUserId(userId) {
  const s = String(userId || "").trim();
  if (s.startsWith("slack:")) {
    const id = s.slice(6).trim().toUpperCase();
    return /^[UW][A-Z0-9]+$/.test(id) ? id : null;
  }
  const upper = s.toUpperCase();
  return /^[UW][A-Z0-9]+$/.test(upper) ? upper : null;
}

export function extractGithubNoreplyLogin(email) {
  const m = String(email || "")
    .trim()
    .toLowerCase()
    .match(/^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/);
  return m?.[1] ? normalizeKey(m[1]) : null;
}

export function isRealEmail(email) {
  const clean = String(email || "").trim().toLowerCase();
  if (!clean || !clean.includes("@")) return false;
  if (clean.endsWith("@users.noreply.github.com")) return false;
  if (clean.endsWith(".local") || clean.endsWith("@localhost")) return false;
  return true;
}

export function parseAuthorMapEnv(env = process.env) {
  const authorMap = Object.create(null);
  const rawMap = (env.SLACK_AUTHOR_MAP_JSON || "").trim();
  if (!rawMap) return authorMap;
  try {
    const parsed = JSON.parse(rawMap);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed)) {
        const normKey = normalizeKey(k);
        const normVal = extractSlackUserId(v);
        if (normKey && normVal) {
          authorMap[normKey] = normVal;
        }
      }
    }
  } catch (err) {
    console.warn("Invalid SLACK_AUTHOR_MAP_JSON env var:", err?.message || err);
  }
  return authorMap;
}

export function candidateLookupKeys(candidate) {
  const keys = [];
  if (candidate?.id) keys.push(normalizeKey(candidate.id));
  if (candidate?.email) {
    keys.push(normalizeKey(candidate.email));
    const gh = extractGithubNoreplyLogin(candidate.email);
    if (gh) keys.push(gh);
  }
  if (candidate?.github) keys.push(normalizeKey(candidate.github));
  if (candidate?.name) keys.push(normalizeKey(candidate.name));
  return Array.from(new Set(keys.filter(Boolean)));
}

export function findPersonInRoster(candidate, roster = PEOPLE_ROSTER) {
  if (!candidate || !Array.isArray(roster) || roster.length === 0) return null;

  const directSlack =
    extractSlackUserId(candidate.slackUserId) || extractSlackUserId(candidate.userId);
  if (directSlack) {
    const bySlack = roster.find((p) => extractSlackUserId(p?.slackUserId) === directSlack);
    if (bySlack) return bySlack;
  }

  const candEmail = normalizeKey(candidate.email);
  const candGh = extractGithubNoreplyLogin(candidate.email) || normalizeKey(candidate.github);
  const candId = normalizeKey(candidate.id);
  const candName = normalizeKey(candidate.name);

  // Match highest-confidence identifiers first: id -> email -> github -> exact name/alias.
  for (const person of roster) {
    if (!person || typeof person !== "object") continue;
    if (candId && normalizeKey(person.id) === candId) return person;
  }
  if (candEmail) {
    for (const person of roster) {
      const emails = Array.isArray(person?.emails) ? person.emails : [];
      if (emails.some((e) => normalizeKey(e) === candEmail)) return person;
    }
  }
  if (candGh) {
    for (const person of roster) {
      const logins = Array.isArray(person?.github) ? person.github : [];
      if (logins.some((g) => normalizeKey(g) === candGh)) return person;
    }
  }
  if (candName) {
    const nameMatches = roster.filter((person) => {
      if (!person || typeof person !== "object") return false;
      if (normalizeKey(person.name) === candName) return true;
      if (normalizeKey(person.id) === candName) return true;
      const aliases = Array.isArray(person.aliases) ? person.aliases : [];
      return aliases.some((a) => normalizeKey(a) === candName);
    });
    if (nameMatches.length === 1) return nameMatches[0];
  }
  return null;
}

export function isSamePerson(user, author, { roster = PEOPLE_ROSTER, authorMap = Object.create(null) } = {}) {
  if (!user || !author) return false;
  const userSlack =
    extractSlackUserId(user.slackUserId) ||
    extractSlackUserId(user.externalIds?.slack) ||
    extractSlackUserId(user.userId);
  const authorSlack = extractSlackUserId(author.slackUserId);
  if (userSlack && authorSlack) return userSlack === authorSlack;

  const userRoster = findPersonInRoster(user, roster);
  const authorRoster = findPersonInRoster(author, roster);
  if (userRoster?.id && authorRoster?.id) {
    return userRoster.id === authorRoster.id;
  }
  if (userSlack && authorRoster?.slackUserId) {
    return extractSlackUserId(authorRoster.slackUserId) === userSlack;
  }
  if (userSlack) {
    for (const key of candidateLookupKeys(author)) {
      if (Object.hasOwn(authorMap, key) && authorMap[key] === userSlack) return true;
    }
  }
  if (user.email && author.email && normalizeKey(user.email) === normalizeKey(author.email)) {
    return true;
  }
  if (user.name && author.name && normalizeKey(user.name) === normalizeKey(author.name)) {
    return true;
  }
  return false;
}

async function lookupSlackIdByEmail(email, slackBotToken, fetchImpl = fetch) {
  if (!slackBotToken || !isRealEmail(email)) return null;
  try {
    const qs = new URLSearchParams({ email: String(email).trim().toLowerCase() });
    const res = await fetchImpl(`${SLACK_API_BASE}/users.lookupByEmail?${qs.toString()}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${slackBotToken}` },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && data.user?.id) {
      return extractSlackUserId(data.user.id);
    }
  } catch {
    // Non-fatal: caller treats unresolved recipient as skipped.
  }
  return null;
}

export async function resolvePersonAddresses(
  candidate,
  { roster = PEOPLE_ROSTER, authorMap = {}, slackBotToken = null, fetchImpl = fetch } = {},
) {
  if (!candidate) return { personId: null, name: "", email: null, slackUserId: null };

  const rosterHit = findPersonInRoster(candidate, roster);
  const name = rosterHit?.name || candidate.name || "";
  const email =
    (isRealEmail(candidate.email) ? String(candidate.email).trim().toLowerCase() : null) ||
    (Array.isArray(rosterHit?.emails)
      ? rosterHit.emails.find((e) => isRealEmail(e))?.trim().toLowerCase() || null
      : null);

  // 1. Direct Slack ID
  let slackUserId =
    extractSlackUserId(candidate.slackUserId) ||
    extractSlackUserId(candidate.externalIds?.slack) ||
    extractSlackUserId(candidate.userId);

  // 2. Explicit roster entry
  if (!slackUserId && rosterHit?.slackUserId) {
    slackUserId = extractSlackUserId(rosterHit.slackUserId);
  }

  // 3. Optional SLACK_AUTHOR_MAP_JSON env override
  if (!slackUserId && authorMap) {
    for (const key of candidateLookupKeys(candidate)) {
      if (Object.hasOwn(authorMap, key) && authorMap[key]) {
        slackUserId = authorMap[key];
        break;
      }
    }
  }

  // 4. Exact Slack email lookup (no fuzzy name guessing)
  if (!slackUserId && slackBotToken && email) {
    slackUserId = await lookupSlackIdByEmail(email, slackBotToken, fetchImpl);
  }

  return {
    personId: rosterHit?.id || null,
    name,
    email,
    slackUserId,
  };
}
