/**
 * Sign in with Slack (OIDC) + signed HttpOnly session cookie helpers.
 *
 * Open-source portable: all organization-specific values live in env vars:
 * - SLACK_CLIENT_ID
 * - SLACK_CLIENT_SECRET
 * - AUTH_SESSION_SECRET (32+ byte random string for HMAC-SHA256 cookies)
 * - SLACK_ALLOWED_TEAM_ID (optional; auto-derived from SLACK_BOT_TOKEN if unset)
 * - APP_BASE_URL (optional canonical origin, e.g. https://share-git-pages-org.vercel.app)
 * - AUTH_REQUIRED ("true" to require sign-in for mutations; defaults to optional)
 */
import crypto from "node:crypto";

export const SESSION_COOKIE = "artie_session";
export const OAUTH_STATE_COOKIE = "artie_oauth_state";
const SESSION_TTL_SEC = 60 * 60 * 24 * 90; // 90 days
const OAUTH_STATE_TTL_SEC = 60 * 10; // 10 minutes
const SESSION_VERSION = 1;

let cachedBotTeamId = undefined;
let cachedBotTeamToken = null;

function b64urlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64url");
}

function b64urlDecode(str) {
  return Buffer.from(String(str), "base64url").toString("utf8");
}

function signPayload(payloadB64, secret) {
  return crypto.createHmac("sha256", secret).update(payloadB64).digest("base64url");
}

export function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function getAuthConfig(env = process.env) {
  const clientId = (env.SLACK_CLIENT_ID || "").trim();
  const clientSecret = (env.SLACK_CLIENT_SECRET || "").trim();
  const sessionSecret = (env.AUTH_SESSION_SECRET || "").trim();
  const allowedTeamId = (env.SLACK_ALLOWED_TEAM_ID || "").trim() || null;
  const appBaseUrl = (env.APP_BASE_URL || "").trim().replace(/\/+$/, "") || null;
  const required = String(env.AUTH_REQUIRED || "").trim().toLowerCase() === "true";
  const enabled = Boolean(clientId && clientSecret && sessionSecret);
  return {
    enabled,
    provider: enabled ? "slack" : null,
    required: enabled && required,
    clientId,
    clientSecret,
    sessionSecret,
    allowedTeamId,
    appBaseUrl,
  };
}

export function isSecureRequest(request, env = process.env) {
  const proto = (request.headers.get("x-forwarded-proto") || "").split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return true;
  if (proto === "http") return false;
  try {
    const u = new URL(request.url);
    if (u.protocol === "https:") return true;
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return false;
  } catch {
    // Fall through.
  }
  return Boolean(env.VERCEL);
}

export function getRequestOrigin(request) {
  const fwdProto = (request.headers.get("x-forwarded-proto") || "").split(",")[0]?.trim();
  const fwdHost = (request.headers.get("x-forwarded-host") || request.headers.get("host") || "")
    .split(",")[0]
    ?.trim();
  if (fwdHost) {
    const proto = fwdProto || (fwdHost.startsWith("localhost") || fwdHost.startsWith("127.0.0.1") ? "http" : "https");
    return `${proto}://${fwdHost}`;
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return "";
  }
}

export function getCanonicalBaseUrl(request, env = process.env) {
  const cfg = getAuthConfig(env);
  if (cfg.appBaseUrl) return cfg.appBaseUrl;
  return getRequestOrigin(request);
}

export function sanitizeReturnTo(raw) {
  const val = String(raw || "").trim();
  if (!val || val.length > 500) return "/";
  if (/[\x00-\x1f\x7f]/.test(val)) return "/";
  if (!val.startsWith("/") || val.startsWith("//") || val.startsWith("/\\")) return "/";
  try {
    const parsed = new URL(val, "https://return.invalid");
    if (parsed.origin !== "https://return.invalid") return "/";
    const out = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!out.startsWith("/") || out.startsWith("//")) return "/";
    return out;
  } catch {
    return "/";
  }
}

export function parseCookies(cookieHeader) {
  const map = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== "string") return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    // RFC 6265: more-specific cookies appear first; keep first occurrence.
    if (key && !(key in map)) map[key] = val;
  }
  return map;
}

export function formatCookie(name, value, { maxAge, secure = true, sameSite = "Lax", path = "/" } = {}) {
  const parts = [`${name}=${value}`, `Path=${path}`, "HttpOnly", `SameSite=${sameSite}`];
  if (typeof maxAge === "number") parts.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function signToken(payload, secret, ttlSec) {
  const nowSec = Math.floor(Date.now() / 1000);
  const full = {
    v: SESSION_VERSION,
    iat: nowSec,
    exp: nowSec + ttlSec,
    ...payload,
  };
  const body = b64urlEncode(JSON.stringify(full));
  const sig = signPayload(body, secret);
  return `${body}.${sig}`;
}

export function verifyToken(token, secret, nowMs = Date.now()) {
  if (!token || !secret || typeof token !== "string") return null;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot === token.length - 1) return null;
  const body = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = signPayload(body, secret);
  if (!timingSafeEqualStr(sig, expected)) return null;
  try {
    const data = JSON.parse(b64urlDecode(body));
    if (!data || typeof data !== "object") return null;
    if (data.v !== SESSION_VERSION) return null;
    const nowSec = Math.floor(nowMs / 1000);
    if (typeof data.exp !== "number" || data.exp <= nowSec) return null;
    return data;
  } catch {
    return null;
  }
}

export function createSessionCookie(user, { secret, secure = true } = {}) {
  const token = signToken(
    {
      typ: "session",
      sub: user.userId,
      provider: user.provider || "slack",
      slackUserId: user.slackUserId || null,
      teamId: user.teamId || null,
      name: String(user.name || "").replace(/\s+/g, " ").trim().slice(0, 60),
      email: user.email ? String(user.email).trim().toLowerCase().slice(0, 160) : null,
      avatar: user.avatar && /^https:\/\//i.test(user.avatar) ? String(user.avatar).slice(0, 500) : null,
    },
    secret,
    SESSION_TTL_SEC,
  );
  return formatCookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL_SEC, secure, sameSite: "Lax" });
}

export function clearSessionCookie({ secure = true } = {}) {
  return formatCookie(SESSION_COOKIE, "", { maxAge: 0, secure, sameSite: "Lax" });
}

export function createOAuthStateCookie({ state, nonce, returnTo }, { secret, secure = true } = {}) {
  const token = signToken(
    { typ: "oauth_state", state, nonce, returnTo: sanitizeReturnTo(returnTo) },
    secret,
    OAUTH_STATE_TTL_SEC,
  );
  return formatCookie(OAUTH_STATE_COOKIE, token, { maxAge: OAUTH_STATE_TTL_SEC, secure, sameSite: "Lax" });
}

export function clearOAuthStateCookie({ secure = true } = {}) {
  return formatCookie(OAUTH_STATE_COOKIE, "", { maxAge: 0, secure, sameSite: "Lax" });
}

export function getSessionFromRequest(request, env = process.env) {
  const cfg = getAuthConfig(env);
  if (!cfg.sessionSecret) return null;
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const raw = cookies[SESSION_COOKIE];
  if (!raw) return null;
  const data = verifyToken(raw, cfg.sessionSecret);
  if (!data || data.typ !== "session" || typeof data.sub !== "string" || !data.name) return null;
  if (cfg.allowedTeamId && data.teamId !== cfg.allowedTeamId) {
    return null;
  }
  return {
    userId: data.sub,
    provider: data.provider || "slack",
    slackUserId: data.slackUserId || null,
    teamId: data.teamId || null,
    name: data.name,
    email: data.email || null,
    avatar: data.avatar || null,
  };
}

export function readOAuthStateCookie(request, env = process.env) {
  const cfg = getAuthConfig(env);
  if (!cfg.sessionSecret) return null;
  const cookies = parseCookies(request.headers.get("cookie") || "");
  const raw = cookies[OAUTH_STATE_COOKIE];
  if (!raw) return null;
  const data = verifyToken(raw, cfg.sessionSecret);
  if (!data || data.typ !== "oauth_state" || typeof data.state !== "string" || typeof data.nonce !== "string") {
    return null;
  }
  return {
    state: data.state,
    nonce: data.nonce,
    returnTo: sanitizeReturnTo(data.returnTo),
  };
}

export function decodeJwtPayload(jwt) {
  if (typeof jwt !== "string") return null;
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  try {
    return JSON.parse(b64urlDecode(parts[1]));
  } catch {
    return null;
  }
}

export async function resolveAllowedTeamId(env = process.env, fetchImpl = fetch) {
  const explicit = (env.SLACK_ALLOWED_TEAM_ID || "").trim();
  if (explicit) return { enforced: true, teamId: explicit };
  const allowAny = String(env.SLACK_ALLOW_ANY_TEAM || "").trim().toLowerCase() === "true";
  const botToken = (env.SLACK_BOT_TOKEN || "").trim();
  if (!botToken) {
    if (allowAny) return { enforced: false, teamId: null };
    return { enforced: true, teamId: null, error: "missing_team_restriction" };
  }
  if (cachedBotTeamToken === botToken && cachedBotTeamId) {
    return { enforced: true, teamId: cachedBotTeamId };
  }
  try {
    const res = await fetchImpl("https://slack.com/api/auth.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${botToken}` },
      signal: AbortSignal.timeout(4000),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && typeof data.team_id === "string" && data.team_id) {
      cachedBotTeamToken = botToken;
      cachedBotTeamId = data.team_id;
      return { enforced: true, teamId: data.team_id };
    }
    console.warn("Slack auth.test failed while resolving allowed team_id:", data?.error || res.status);
    return { enforced: true, teamId: null, error: data?.error || `http_${res.status}` };
  } catch (err) {
    console.warn("Slack auth.test request failed:", err?.message || err);
    return { enforced: true, teamId: null, error: "network_error" };
  }
}

export function resetAuthCachesForTest() {
  cachedBotTeamId = undefined;
  cachedBotTeamToken = null;
}

export function checkSameOrigin(request, env = process.env) {
  const fetchSite = (request.headers.get("sec-fetch-site") || "").trim().toLowerCase();
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return "Cross-site requests are not allowed";
  }
  const origin = (request.headers.get("origin") || "").trim();
  if (!origin && fetchSite !== "same-origin") {
    return "Origin header is required";
  }
  if (origin) {
    let parsedOrigin;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      return "Invalid Origin header";
    }
    const allowedOrigins = new Set();
    const canonical = (env.APP_BASE_URL || "").trim().replace(/\/+$/, "");
    if (canonical) {
      try {
        allowedOrigins.add(new URL(canonical).origin.toLowerCase());
      } catch {
        // Ignore malformed APP_BASE_URL.
      }
    }
    try {
      allowedOrigins.add(new URL(request.url).origin.toLowerCase());
    } catch {
      // Ignore malformed request URL.
    }
    const reqOrigin = getRequestOrigin(request);
    if (reqOrigin) {
      try {
        allowedOrigins.add(new URL(reqOrigin).origin.toLowerCase());
      } catch {
        // Ignore malformed origin.
      }
    }
    if (allowedOrigins.size > 0 && !allowedOrigins.has(parsedOrigin.origin.toLowerCase())) {
      return "Cross-origin requests are not allowed";
    }
  }
  return null;
}
