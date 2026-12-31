/**
 * GET /api/emojis — returns the available custom emoji map (`:shortcode:` -> HTTPS URL).
 *
 * Returns `{ emojis: {} }` when no custom emojis or Slack `emoji:read` scope are configured.
 */
import { loadCustomEmojis } from "./_lib/emojis.mjs";
import { resolveIdentity } from "./_lib/identity.mjs";

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "private, max-age=300",
};

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...BASE_HEADERS, ...extraHeaders },
  });
}

export function createEmojisHandler(options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const authorize = options.authorize || null;
  const staticEmojis = options.staticEmojis;

  async function GET(request) {
    try {
      if (authorize) {
        const authRes = await authorize(request, { method: "GET", endpoint: "emojis" });
        if (authRes instanceof Response) return authRes;
        if (authRes === false) return jsonResponse({ error: "Forbidden" }, 403, { "Cache-Control": "private, no-store" });
      }
      const { auth, user } = resolveIdentity(request, env);
      if (auth.required && !auth.enabled) {
        return jsonResponse(
          { error: "Authentication is required but not configured" },
          503,
          { "Cache-Control": "private, no-store" },
        );
      }
      if (auth.required && !user) {
        return jsonResponse(
          { error: "Authentication required" },
          401,
          { "Cache-Control": "private, no-store" },
        );
      }
      const emojis = await loadCustomEmojis({
        env,
        fetchImpl,
        ...(staticEmojis !== undefined ? { staticEmojis } : {}),
      });
      return jsonResponse({ emojis }, 200);
    } catch (err) {
      console.error("GET /api/emojis failed:", err);
      return jsonResponse({ emojis: {} }, 200, { "Cache-Control": "private, no-store" });
    }
  }

  return { GET };
}

const defaultHandlers = createEmojisHandler();
export const GET = defaultHandlers.GET;
