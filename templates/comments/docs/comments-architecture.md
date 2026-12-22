# Comments, Identity, and Notification Architecture

This commenting stack is designed to run inside any private Vercel content repo
(including `upriver-ai/artie`) with zero hardcoded organization data.

## Portable files

Copy these paths into a content repo (or scaffold them from `artie init`):

- `public/comments-widget.js`: Shadow DOM commenting UI (text selection, universal DOM
  anchoring, author drag/move, edit/resolve/delete, and optional sign-in/watch UI).
- `api/comments.mjs`: Private Vercel Blob store (`comments/<slug>.json`) with
  optimistic ETag concurrency, viewer-scoped ETags, verified ownership, and
  non-blocking `waitUntil` notification dispatch.
- `api/me.mjs`: Neutral viewer identity and notification capability endpoint.
- `api/_lib/identity.mjs`: Pluggable identity resolver (`slack`, `header`, or `none`).
- `api/_lib/auth.mjs` and `api/auth/slack/{start,callback}.mjs`, `api/auth/logout.mjs`:
  Sign in with Slack (OIDC) and 90-day HMAC-SHA256 `HttpOnly` session cookies.
- `api/_lib/directory.mjs`: Deterministic person and address resolver (zero fuzzy
  name guessing).
- `api/_lib/sinks.mjs` and `api/_lib/notify.mjs`: Canonical comment event fan-out
  to Slack DM, Slack channel, and HMAC-SHA256 webhooks.
- `scripts/build.mjs`: Auto-injects `/comments-widget.js` at build time (skipping
  opted-out and `data-artie-audience="public"` pages), supports both root `*.html`
  and Artie's `public/p/*.html` layout, and compiles `api/_generated/page-authors.mjs`
  and `api/_generated/people.mjs`.
- `docs/slack-app-manifest.yaml` and `people.example.json`: Setup templates.

## Identity modes

1. **Sign in with Slack (OIDC)**: set `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`,
   `AUTH_SESSION_SECRET`, and `APP_BASE_URL`. Set `SLACK_ALLOWED_TEAM_ID` (or
   `SLACK_BOT_TOKEN`, which auto-derives `team_id` fail-closed via `auth.test`).
   Optionally set `AUTH_REQUIRED=true` to require verified sign-in for mutations.
2. **Trusted reverse-proxy headers** (Cloudflare Access, Tailscale, IAP,
   oauth2-proxy): set `AUTH_TRUSTED_HEADER_EMAIL` (and optional
   `AUTH_TRUSTED_HEADER_NAME`, `AUTH_PROVIDER_LABEL`). Only enable this behind a
   proxy that strips client-supplied copies of those headers; do not enable it
   directly on an unproxied Vercel origin.
3. **None (default)**: omit auth env vars; commenters enter a browser-cached name
   and no sign-in UI is shown.

## Roster and notification sinks

Add a `people.json` file at the repo root (see `people.example.json`) to map git
names, emails, and GitHub logins deterministically to Slack user IDs. Do not
commit secrets to `people.json`; `scripts/build.mjs` excludes it from `dist/`.

Configure one or more sinks via env vars:

- **Slack Bot DM**: `SLACK_BOT_TOKEN` (requires `chat:write`, `im:write`,
  `users:read`, `users:read.email`).
- **Slack channel**: `SLACK_NOTIFY_CHANNEL` (with `SLACK_BOT_TOKEN`) or
  `SLACK_WEBHOOK_URL`.
- **Generic signed webhook**: `COMMENTS_WEBHOOK_URL` plus optional
  `COMMENTS_WEBHOOK_SECRET` (sends `X-Artie-Event`, `X-Artie-Timestamp`, and
  `X-Artie-Signature: sha256=...`).
