/**
 * Neutral viewer identity seam for comments.
 *
 * Supported providers (configured purely via env vars):
 * 1. `slack` (Sign in with Slack OIDC + signed HttpOnly cookie, when
 *    SLACK_CLIENT_ID + SLACK_CLIENT_SECRET + AUTH_SESSION_SECRET are set).
 * 2. `header` (trusted reverse-proxy identity headers such as Cloudflare Access,
 *    Tailscale, IAP, or oauth2-proxy, when AUTH_TRUSTED_HEADER_EMAIL is set).
 * 3. `none` (default for bare deployments; commenters enter a browser-cached name).
 */
import { getAuthConfig, getSessionFromRequest } from "./auth.mjs";

function cleanHeaderValue(raw, maxLen) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function displayNameFromEmail(email) {
  const local = String(email || "").split("@")[0] || "";
  return cleanHeaderValue(local.replace(/[._-]+/g, " "), 60) || "Member";
}

export function getIdentityConfig(env = process.env) {
  const required = String(env.AUTH_REQUIRED || "").trim().toLowerCase() === "true";
  const slackCfg = getAuthConfig(env);
  if (slackCfg.enabled) {
    return {
      enabled: true,
      provider: "slack",
      providerLabel: "Slack",
      required,
      loginUrl: "/api/auth/slack/start",
      logoutUrl: "/api/auth/logout",
    };
  }

  const emailHeader = (env.AUTH_TRUSTED_HEADER_EMAIL || "").trim().toLowerCase();
  if (emailHeader) {
    const nameHeader = (env.AUTH_TRUSTED_HEADER_NAME || "").trim().toLowerCase() || null;
    const providerLabel = (env.AUTH_PROVIDER_LABEL || "").trim() || "SSO";
    return {
      enabled: true,
      provider: "header",
      providerLabel,
      required,
      loginUrl: null,
      logoutUrl: null,
      emailHeader,
      nameHeader,
    };
  }

  if (required) {
    console.warn("AUTH_REQUIRED=true is set, but no identity provider is configured.");
  }

  return {
    enabled: false,
    provider: null,
    providerLabel: null,
    required,
    loginUrl: null,
    logoutUrl: null,
  };
}

export function publicAuthDescriptor(cfg) {
  return {
    enabled: Boolean(cfg.enabled),
    provider: cfg.provider || null,
    providerLabel: cfg.providerLabel || null,
    required: Boolean(cfg.required),
    loginUrl: cfg.loginUrl || null,
    logoutUrl: cfg.logoutUrl || null,
  };
}

export function resolveIdentity(request, env = process.env) {
  const cfg = getIdentityConfig(env);
  const auth = publicAuthDescriptor(cfg);
  if (!cfg.enabled) {
    return { auth, user: null };
  }

  if (cfg.provider === "slack") {
    const session = getSessionFromRequest(request, env);
    if (!session) return { auth, user: null };
    return {
      auth,
      user: {
        ...session,
        externalIds: session.slackUserId ? { slack: session.slackUserId } : {},
      },
    };
  }

  if (cfg.provider === "header") {
    const email = cleanHeaderValue(request.headers.get(cfg.emailHeader), 160).toLowerCase();
    if (!email || !/^[^\s,@]+@[^\s,@]+\.[^\s,@]+$/.test(email)) {
      return { auth, user: null };
    }
    const rawName = cfg.nameHeader ? cleanHeaderValue(request.headers.get(cfg.nameHeader), 60) : "";
    const name = rawName || displayNameFromEmail(email);
    return {
      auth,
      user: {
        userId: `header:${email}`,
        provider: "header",
        slackUserId: null,
        teamId: null,
        name,
        email,
        avatar: null,
        externalIds: {},
      },
    };
  }

  return { auth, user: null };
}
