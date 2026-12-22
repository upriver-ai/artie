/**
 * GET /api/me
 *
 * Returns neutral auth descriptor, resolved viewer identity (if any),
 * and active notification capabilities.
 */
import { resolveIdentity } from "./_lib/identity.mjs";
import { getNotificationConfig } from "./_lib/notify.mjs";

export function createMeHandler(env = process.env) {
  return async function GET(request) {
    const { auth, user } = resolveIdentity(request, env);
    const notifyCfg = getNotificationConfig(env);

    return new Response(
      JSON.stringify({
        auth,
        user,
        notifications: {
          enabled: notifyCfg.enabled,
          channels: notifyCfg.channels,
        },
      }),
      {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "private, no-store",
        },
      },
    );
  };
}

export const GET = createMeHandler();
