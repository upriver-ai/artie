/**
 * GET /api/auth/slack/start?returnTo=/my-page
 *
 * Initiates Sign in with Slack (OIDC). If APP_BASE_URL is configured and the
 * request arrives on a different host (e.g. a per-deployment preview URL),
 * bounces first to APP_BASE_URL so the CSRF state cookie and final session
 * cookie are both bound to the canonical origin registered with Slack.
 */
import crypto from "node:crypto";
import {
  createOAuthStateCookie,
  getAuthConfig,
  getCanonicalBaseUrl,
  getRequestOrigin,
  isSecureRequest,
  sanitizeReturnTo,
} from "../../_lib/auth.mjs";

const SLACK_OIDC_AUTHORIZE_URL = "https://slack.com/openid/connect/authorize";

export function createSlackStartHandler(env = process.env) {
  return async function GET(request) {
    const cfg = getAuthConfig(env);
    if (!cfg.enabled) {
      return new Response(JSON.stringify({ error: "Slack authentication is not configured" }), {
        status: 503,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    }

    const url = new URL(request.url);
    const returnTo = sanitizeReturnTo(url.searchParams.get("returnTo"));
    const canonicalBase = getCanonicalBaseUrl(request, env);
    const requestOrigin = getRequestOrigin(request);

    if (cfg.appBaseUrl && requestOrigin && requestOrigin.toLowerCase() !== cfg.appBaseUrl.toLowerCase()) {
      const bounce = new URL("/api/auth/slack/start", cfg.appBaseUrl);
      bounce.searchParams.set("returnTo", returnTo);
      return new Response(null, {
        status: 302,
        headers: {
          Location: bounce.toString(),
          "Cache-Control": "private, no-store",
        },
      });
    }

    const state = crypto.randomBytes(24).toString("base64url");
    const nonce = crypto.randomBytes(24).toString("base64url");
    const redirectUri = `${canonicalBase}/api/auth/slack/callback`;

    const authorizeUrl = new URL(SLACK_OIDC_AUTHORIZE_URL);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", cfg.clientId);
    authorizeUrl.searchParams.set("scope", "openid profile email");
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("state", state);
    authorizeUrl.searchParams.set("nonce", nonce);
    if (cfg.allowedTeamId) {
      authorizeUrl.searchParams.set("team", cfg.allowedTeamId);
    }

    const stateCookie = createOAuthStateCookie(
      { state, nonce, returnTo },
      { secret: cfg.sessionSecret, secure: isSecureRequest(request, env) },
    );

    return new Response(null, {
      status: 302,
      headers: {
        Location: authorizeUrl.toString(),
        "Set-Cookie": stateCookie,
        "Cache-Control": "private, no-store",
      },
    });
  };
}

export const GET = createSlackStartHandler();
