/**
 * GET /api/auth/slack/callback
 *
 * Completes Sign in with Slack (OIDC), validates CSRF state, nonce, audience,
 * issuer, expiry, and workspace team_id, then sets a 90-day signed HttpOnly
 * session cookie and redirects back to the originating page.
 */
import {
  clearOAuthStateCookie,
  createSessionCookie,
  decodeJwtPayload,
  getAuthConfig,
  getCanonicalBaseUrl,
  isSecureRequest,
  readOAuthStateCookie,
  resolveAllowedTeamId,
  sanitizeReturnTo,
  timingSafeEqualStr,
} from "../../_lib/auth.mjs";

const SLACK_OIDC_TOKEN_URL = "https://slack.com/api/openid.connect.token";
const SLACK_OIDC_USERINFO_URL = "https://slack.com/api/openid.connect.userInfo";

function safeSameOriginDestination(canonicalBase, returnTo) {
  const base = canonicalBase || "http://localhost";
  const baseUrl = new URL(base);
  const safePath = sanitizeReturnTo(returnTo);
  const dest = new URL(safePath, baseUrl);
  if (dest.origin !== baseUrl.origin) {
    return new URL("/", baseUrl);
  }
  return dest;
}

function redirectWithError(canonicalBase, returnTo, code, clearCookie) {
  const dest = safeSameOriginDestination(canonicalBase, returnTo);
  dest.searchParams.set("auth_error", code);
  const headers = new Headers({
    Location: dest.toString(),
    "Cache-Control": "private, no-store",
  });
  if (clearCookie) headers.append("Set-Cookie", clearCookie);
  return new Response(null, { status: 302, headers });
}

export function createSlackCallbackHandler(env = process.env, fetchImpl = fetch) {
  return async function GET(request) {
    const cfg = getAuthConfig(env);
    const secure = isSecureRequest(request, env);
    const clearState = clearOAuthStateCookie({ secure });
    const canonicalBase = getCanonicalBaseUrl(request, env);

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
    const oauthError = (url.searchParams.get("error") || "").trim();
    const stateParam = (url.searchParams.get("state") || "").trim();
    const code = (url.searchParams.get("code") || "").trim();
    const savedState = readOAuthStateCookie(request, env);
    const returnTo = savedState?.returnTo || "/";

    if (oauthError) {
      return redirectWithError(canonicalBase, returnTo, "cancelled", clearState);
    }
    if (!savedState || !stateParam || !timingSafeEqualStr(stateParam, savedState.state) || !code) {
      return redirectWithError(canonicalBase, returnTo, "invalid_state", clearState);
    }

    try {
      const redirectUri = `${canonicalBase}/api/auth/slack/callback`;
      const form = new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
        redirect_uri: redirectUri,
      });

      const tokenRes = await fetchImpl(SLACK_OIDC_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: AbortSignal.timeout(5000),
      });
      const tokenData = await tokenRes.json().catch(() => null);
      if (!tokenRes.ok || !tokenData?.ok || !tokenData.id_token) {
        console.warn("Slack openid.connect.token failed:", tokenData?.error || tokenRes.status);
        return redirectWithError(canonicalBase, returnTo, "token_exchange", clearState);
      }

      const claims = decodeJwtPayload(tokenData.id_token);
      if (!claims || typeof claims !== "object") {
        return redirectWithError(canonicalBase, returnTo, "invalid_token", clearState);
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const validAud = Array.isArray(claims.aud)
        ? claims.aud.includes(cfg.clientId)
        : claims.aud === cfg.clientId;
      if (
        claims.iss !== "https://slack.com" ||
        !validAud ||
        !timingSafeEqualStr(claims.nonce, savedState.nonce) ||
        typeof claims.exp !== "number" ||
        claims.exp <= nowSec
      ) {
        console.warn("Slack OIDC ID token claim verification failed");
        return redirectWithError(canonicalBase, returnTo, "invalid_claims", clearState);
      }

      let profile = {
        slackUserId: claims["https://slack.com/user_id"] || claims.sub || "",
        teamId: claims["https://slack.com/team_id"] || "",
        name: claims.name || claims.given_name || "",
        email: claims.email || null,
        avatar: claims.picture || null,
      };

      // Optional confirmation/enrichment via userInfo if access_token was returned
      if (tokenData.access_token) {
        try {
          const uiRes = await fetchImpl(SLACK_OIDC_USERINFO_URL, {
            headers: { Authorization: `Bearer ${tokenData.access_token}` },
            signal: AbortSignal.timeout(4000),
          });
          const uiData = await uiRes.json().catch(() => null);
          if (uiRes.ok && uiData?.ok) {
            profile = {
              slackUserId: uiData["https://slack.com/user_id"] || profile.slackUserId,
              teamId: uiData["https://slack.com/team_id"] || profile.teamId,
              name: uiData.name || profile.name,
              email: uiData.email || profile.email,
              avatar: uiData.picture || profile.avatar,
            };
          }
        } catch (err) {
          console.warn("Slack openid.connect.userInfo failed (using ID token claims):", err?.message || err);
        }
      }

      if (!profile.slackUserId || !profile.name) {
        return redirectWithError(canonicalBase, returnTo, "missing_profile", clearState);
      }

      const teamCheck = await resolveAllowedTeamId(env, fetchImpl);
      if (teamCheck.enforced) {
        if (!teamCheck.teamId || profile.teamId !== teamCheck.teamId) {
          console.warn("Slack sign-in rejected: team mismatch or workspace check unavailable");
          return redirectWithError(canonicalBase, returnTo, "wrong_workspace", clearState);
        }
      }

      const sessionCookie = createSessionCookie(
        {
          userId: `slack:${profile.slackUserId}`,
          provider: "slack",
          slackUserId: profile.slackUserId,
          teamId: profile.teamId || null,
          name: profile.name,
          email: profile.email,
          avatar: profile.avatar,
        },
        { secret: cfg.sessionSecret, secure },
      );

      const dest = safeSameOriginDestination(canonicalBase, returnTo);
      const headers = new Headers({
        Location: dest.toString(),
        "Cache-Control": "private, no-store",
      });
      headers.append("Set-Cookie", clearState);
      headers.append("Set-Cookie", sessionCookie);
      return new Response(null, { status: 302, headers });
    } catch (err) {
      console.error("GET /api/auth/slack/callback failed:", err);
      return redirectWithError(canonicalBase, returnTo, "server_error", clearState);
    }
  };
}

export const GET = createSlackCallbackHandler();
