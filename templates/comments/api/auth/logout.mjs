/**
 * POST /api/auth/logout
 *
 * Clears the signed session cookie. Same-origin checked to prevent CSRF logout.
 */
import { checkSameOrigin, clearSessionCookie, isSecureRequest } from "../_lib/auth.mjs";

export function createLogoutHandler(env = process.env) {
  return async function POST(request) {
    const originErr = checkSameOrigin(request, env);
    if (originErr) {
      return new Response(JSON.stringify({ error: originErr }), {
        status: 403,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      });
    }

    const clearCookie = clearSessionCookie({ secure: isSecureRequest(request, env) });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "private, no-store",
        "Set-Cookie": clearCookie,
      },
    });
  };
}

export const POST = createLogoutHandler();
