import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  SESSION_COOKIE,
  createSessionCookie,
  getSessionFromRequest,
  resetAuthCachesForTest,
  sanitizeReturnTo,
  signToken,
  verifyToken,
} from "../templates/comments/api/_lib/auth.mjs";
import {
  findPersonInRoster,
  isSamePerson,
  resolvePersonAddresses,
} from "../templates/comments/api/_lib/directory.mjs";
import {
  buildSlackBlocks,
  dispatchCommentNotification,
  escapeSlackMrkdwn,
} from "../templates/comments/api/_lib/notify.mjs";
import { createLogoutHandler } from "../templates/comments/api/auth/logout.mjs";
import { createSlackCallbackHandler } from "../templates/comments/api/auth/slack/callback.mjs";
import { createSlackStartHandler } from "../templates/comments/api/auth/slack/start.mjs";
import { createCommentsHandler } from "../templates/comments/api/comments.mjs";
import { createEmojisHandler } from "../templates/comments/api/emojis.mjs";
import {
  normalizeEmojiMap,
  resetEmojiCacheForTest,
} from "../templates/comments/api/_lib/emojis.mjs";
import { createMeHandler } from "../templates/comments/api/me.mjs";

const SECRET = "test-session-secret-0123456789abcdef0123456789abcdef";
const BUILD_SCRIPT = fileURLToPath(
  new URL("../templates/comments/scripts/build.mjs", import.meta.url),
);

const SAMPLE_ROSTER = [
  {
    id: "alex",
    name: "Alex Rivera",
    emails: ["alex@example.com", "alex.personal@gmail.com"],
    github: ["alexrivera"],
    aliases: ["arivera", "Alex"],
    slackUserId: "UALEX001",
  },
  {
    id: "blair",
    name: "Blair Chen",
    emails: ["blair@example.com"],
    github: ["blairc"],
    aliases: ["Blair"],
    slackUserId: "UBLAIR02",
  },
  {
    id: "casey",
    name: "Casey Kim",
    emails: ["casey@example.com"],
    github: [],
    aliases: ["Casey"],
    slackUserId: "UCASEY03",
  },
];

function makeFakeBlobClient() {
  const store = new Map();
  let seq = 0;
  return {
    store,
    async get(pathname, opts = {}) {
      const entry = store.get(pathname);
      if (!entry) return null;
      if (opts.ifNoneMatch && opts.ifNoneMatch === entry.etag) {
        return { statusCode: 304, blob: { etag: entry.etag } };
      }
      return {
        statusCode: 200,
        blob: { etag: entry.etag },
        stream: new Response(entry.body).body,
      };
    },
    async put(pathname, body, opts = {}) {
      const existing = store.get(pathname);
      if (opts.allowOverwrite === false && existing) {
        const err = new Error("Blob already exists");
        err.status = 412;
        throw err;
      }
      if (opts.ifMatch && (!existing || existing.etag !== opts.ifMatch)) {
        const err = new Error("Precondition failed");
        err.status = 412;
        throw err;
      }
      const etag = `"etag-${++seq}"`;
      store.set(pathname, { body: String(body), etag });
      return { etag };
    },
  };
}

function makeFakeJwt(payload) {
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${h}.${p}.fakesig`;
}

function cookiePair(setCookieHeader) {
  return String(setCookieHeader || "").split(";")[0];
}

test("comments CRUD lifecycle, weak ETag handling, optimistic concurrency, and CSRF checks", async () => {
  const blob = makeFakeBlobClient();
  const { GET, POST } = createCommentsHandler(blob, { sleep: async () => {} });

  const r1 = await GET(new Request("https://team.example.com/api/comments?page=demo"));
  assert.equal(r1.status, 200);
  const emptyEtag = r1.headers.get("etag");
  assert.equal(emptyEtag, '"empty|v:anon"');
  const r304 = await GET(
    new Request("https://team.example.com/api/comments?page=demo", {
      headers: { "If-None-Match": emptyEtag },
    }),
  );
  assert.equal(r304.status, 304);

  // Reject cross-origin POST and non-JSON content-type
  const xOrigin = await POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://evil.example.com" },
      body: JSON.stringify({ page: "demo", action: "create", author: "Alex", text: "Hi" }),
    }),
  );
  assert.equal(xOrigin.status, 403);

  const badMime = await POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "text/plain", Origin: "https://team.example.com" },
      body: "{}",
    }),
  );
  assert.equal(badMime.status, 415);

  // Concurrent initial creation merges both comments cleanly
  const reqA = POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "create", author: "Alex", text: "First", quote: "Q1" }),
    }),
  );
  const reqB = POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "create", author: "Blair", text: "Second" }),
    }),
  );
  const [resA, resB] = await Promise.all([reqA, reqB]);
  assert.equal(resA.status, 201);
  assert.equal(resB.status, 201);

  const after = await (await GET(new Request("https://team.example.com/api/comments?page=demo"))).json();
  assert.equal(after.comments.length, 2);
  const c1 = after.comments.find((c) => c.author === "Alex");
  assert.equal(c1.quote, "Q1");

  // Edit, reply, move, resolve, delete
  const editRes = await POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "edit", commentId: c1.id, text: "First edited" }),
    }),
  );
  assert.equal(editRes.status, 200);
  assert.ok((await editRes.json()).comment.editedAt);

  const badMove = await POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "move", commentId: c1.id, author: "Blair", xPct: 10, yPct: 10 }),
    }),
  );
  assert.equal(badMove.status, 403);

  const okMove = await POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "move", commentId: c1.id, author: "Alex", xPct: 25, yPct: 40 }),
    }),
  );
  assert.equal(okMove.status, 200);
  assert.equal((await okMove.json()).comment.xPct, 25);
});

test("session cookies, open-redirect blocking, and Slack OIDC workspace enforcement", async () => {
  resetAuthCachesForTest();
  const tok = signToken({ typ: "session", sub: "slack:U123", name: "Alex" }, SECRET, 60);
  assert.equal(verifyToken(tok, SECRET).sub, "slack:U123");
  assert.equal(verifyToken(tok, "wrong-secret"), null);
  assert.equal(verifyToken(tok, SECRET, Date.now() + 120_000), null);

  assert.equal(sanitizeReturnTo("/p/report#comment-c_1"), "/p/report#comment-c_1");
  assert.equal(sanitizeReturnTo("https://evil.example/phish"), "/");
  assert.equal(sanitizeReturnTo("//evil.example/phish"), "/");
  assert.equal(sanitizeReturnTo("/\t/evil.example"), "/");

  const env = {
    SLACK_CLIENT_ID: "cid_123",
    SLACK_CLIENT_SECRET: "csec_456",
    AUTH_SESSION_SECRET: SECRET,
    SLACK_BOT_TOKEN: "xoxb-fake-bot",
    APP_BASE_URL: "https://team.example.com",
  };
  const start = createSlackStartHandler(env);
  const startRes = await start(
    new Request("https://team.example.com/api/auth/slack/start?returnTo=/p/report"),
  );
  const authUrl = new URL(startRes.headers.get("location"));
  const state = authUrl.searchParams.get("state");
  const nonce = authUrl.searchParams.get("nonce");
  const stateCookie = cookiePair(startRes.headers.get("set-cookie"));

  const makeFetch = (teamId, authTestOk = true) => async (url) => {
    const s = String(url);
    if (s.includes("openid.connect.token")) {
      return new Response(
        JSON.stringify({
          ok: true,
          access_token: "xoxp-user",
          id_token: makeFakeJwt({
            iss: "https://slack.com",
            aud: "cid_123",
            nonce,
            exp: Math.floor(Date.now() / 1000) + 300,
            sub: "UALEX001",
            "https://slack.com/user_id": "UALEX001",
            "https://slack.com/team_id": teamId,
            name: "Alex Rivera",
            email: "alex@example.com",
          }),
        }),
      );
    }
    if (s.includes("openid.connect.userInfo")) {
      return new Response(
        JSON.stringify({
          ok: true,
          "https://slack.com/user_id": "UALEX001",
          "https://slack.com/team_id": teamId,
          name: "Alex Rivera",
          email: "alex@example.com",
        }),
      );
    }
    if (s.includes("auth.test")) {
      return new Response(JSON.stringify(authTestOk ? { ok: true, team_id: "T_TEAM_OK" } : { ok: false }));
    }
    throw new Error(`Unexpected URL: ${s}`);
  };

  // Fail closed when auth.test fails
  const failRes = await createSlackCallbackHandler(env, makeFetch("T_TEAM_OK", false))(
    new Request(`https://team.example.com/api/auth/slack/callback?code=abc&state=${state}`, {
      headers: { Cookie: stateCookie },
    }),
  );
  assert.ok(failRes.headers.get("location").includes("auth_error=wrong_workspace"));

  // Succeed for matching workspace
  resetAuthCachesForTest();
  const okRes = await createSlackCallbackHandler(env, makeFetch("T_TEAM_OK", true))(
    new Request(`https://team.example.com/api/auth/slack/callback?code=abc&state=${state}`, {
      headers: { Cookie: stateCookie },
    }),
  );
  assert.equal(okRes.headers.get("location"), "https://team.example.com/p/report");
  const sessCookie = okRes.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  assert.ok(sessCookie);

  const meRes = await createMeHandler(env)(
    new Request("https://team.example.com/api/me", { headers: { Cookie: cookiePair(sessCookie) } }),
  );
  const meData = await meRes.json();
  assert.equal(meData.auth.providerLabel, "Slack");
  assert.equal(meData.user.userId, "slack:UALEX001");

  // Missing teamId rejected when SLACK_ALLOWED_TEAM_ID is configured
  const noTeamCookie = cookiePair(
    createSessionCookie({ userId: "slack:U1", slackUserId: "U1", teamId: null, name: "No Team" }, { secret: SECRET }),
  );
  assert.equal(
    getSessionFromRequest(
      new Request("https://team.example.com/api/me", { headers: { Cookie: noTeamCookie } }),
      { ...env, SLACK_ALLOWED_TEAM_ID: "T_TEAM_OK" },
    ),
    null,
  );

  const outRes = await createLogoutHandler(env)(
    new Request("https://team.example.com/api/auth/logout", {
      method: "POST",
      headers: { Origin: "https://team.example.com" },
    }),
  );
  assert.equal(outRes.status, 200);
  assert.ok(outRes.headers.get("set-cookie").includes("Max-Age=0"));
});

test("deterministic directory, trusted header SSO, mrkdwn escaping, HMAC webhook, and sink isolation", async () => {
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    const s = String(url);
    calls.push(s);
    if (s.includes("users.lookupByEmail") && s.includes("dana%40example.com")) {
      return new Response(JSON.stringify({ ok: true, user: { id: "UDANA04" } }));
    }
    if (s.includes("slack.com/api/conversations.open") || s.includes("slack.com/api/chat.postMessage")) {
      throw new Error("simulated slack outage");
    }
    if (s.startsWith("https://hooks.example.com/")) {
      return new Response("ok", { status: 200, headers: { "X-Seen": init.headers["X-Artie-Signature"] || "" } });
    }
    return new Response(JSON.stringify({ ok: false, error: "users_not_found" }));
  };

  const r1 = await resolvePersonAddresses(
    { name: "Blair Chen", email: "987654+blairc@users.noreply.github.com" },
    { roster: SAMPLE_ROSTER, slackBotToken: "xoxb-test", fetchImpl: fakeFetch },
  );
  assert.equal(r1.slackUserId, "UBLAIR02");
  assert.equal(calls.length, 0);

  const r2 = await resolvePersonAddresses(
    { name: "Dana", email: "dana@example.com" },
    { roster: SAMPLE_ROSTER, slackBotToken: "xoxb-test", fetchImpl: fakeFetch },
  );
  assert.equal(r2.slackUserId, "UDANA04");

  const r3 = await resolvePersonAddresses(
    { name: "Unknown Teammate", email: "1+unknown@users.noreply.github.com" },
    { roster: SAMPLE_ROSTER, slackBotToken: "xoxb-test", fetchImpl: fakeFetch },
  );
  assert.equal(r3.slackUserId, null);
  assert.equal(findPersonInRoster({ email: "alex.personal@gmail.com" }, SAMPLE_ROSTER)?.id, "alex");
  assert.equal(
    isSamePerson(
      { userId: "slack:UBLAIR02", slackUserId: "UBLAIR02", name: "Blair Chen" },
      { name: "Blair", email: "987654+blairc@users.noreply.github.com" },
      { roster: SAMPLE_ROSTER },
    ),
    true,
  );

  // Trusted reverse-proxy header identity
  const blob = makeFakeBlobClient();
  const headerEnv = {
    AUTH_TRUSTED_HEADER_EMAIL: "cf-access-authenticated-user-email",
    AUTH_TRUSTED_HEADER_NAME: "cf-access-authenticated-user-name",
    AUTH_PROVIDER_LABEL: "Cloudflare Access",
  };
  const handler = createCommentsHandler(blob, { env: headerEnv });
  const postRes = await handler.POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://team.example.com",
        "cf-access-authenticated-user-email": "alex@example.com",
        "cf-access-authenticated-user-name": "Alex Rivera",
      },
      body: JSON.stringify({ page: "report", action: "create", author: "Spoof", text: "Hi" }),
    }),
  );
  assert.equal(postRes.status, 201);
  assert.equal((await postRes.json()).comment.authorId, "header:alex@example.com");

  // Slack outage must not block generic signed webhook sink
  let capturedWebhook = null;
  const webhookFetch = async (url, init = {}) => {
    if (String(url).includes("slack.com")) throw new Error("slack down");
    capturedWebhook = { headers: init.headers, body: init.body };
    return new Response("ok", { status: 200 });
  };
  const notifyRes = await dispatchCommentNotification({
    event: "comment.created",
    page: "report",
    comment: { id: "c_1", author: "Alex Rivera", text: "Ping <!channel>", createdAt: "2026-12-22T00:00:00Z" },
    actor: { userId: "slack:UALEX001", slackUserId: "UALEX001", name: "Alex Rivera" },
    env: {
      SLACK_BOT_TOKEN: "xoxb-test",
      APP_BASE_URL: "https://team.example.com",
      COMMENTS_WEBHOOK_URL: "https://hooks.example.com/events",
      COMMENTS_WEBHOOK_SECRET: "whsec_demo",
    },
    fetchImpl: webhookFetch,
    pageAuthorsMap: {
      report: { path: "/p/report", title: "Q4 Report", authors: [{ name: "Blair Chen", email: "blair@example.com" }] },
    },
    roster: SAMPLE_ROSTER,
  });
  assert.equal(notifyRes.webhook.ok, true);
  assert.equal(notifyRes.dms[0].ok, false);
  const ts = capturedWebhook.headers["X-Artie-Timestamp"];
  const expectedSig =
    "sha256=" +
    crypto.createHmac("sha256", "whsec_demo").update(`${ts}.${capturedWebhook.body}`).digest("hex");
  assert.equal(capturedWebhook.headers["X-Artie-Signature"], expectedSig);

  assert.equal(escapeSlackMrkdwn("<!channel> & <url>"), "&lt;!channel&gt; &amp; &lt;url&gt;");
  const blocks = buildSlackBlocks({
    event: "comment.created",
    pageMeta: { slug: "report", title: "Q4 *Report*" },
    pageUrl: "https://team.example.com/p/report#comment-c_1",
    actorName: "Alex\n*Admin*",
    comment: { id: "c_1", text: "Check <!channel>" },
    reason: "page_author",
  });
  assert.ok(blocks.text.includes("&lt;!channel&gt;"));
  assert.ok(!blocks.text.includes("<!channel>"));
});

test("build.mjs builds Artie public/p/<slug>.html layout, injects widget, respects opt-outs, and hides people.json", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "artie-build-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  mkdirSync(join(dir, "public/p"), { recursive: true });
  mkdirSync(join(dir, "public/.hidden"), { recursive: true });
  writeFileSync(join(dir, "public/artie-check.txt"), "Artie: team\n");
  writeFileSync(join(dir, "public/comments-widget.js"), "// widget\n");
  writeFileSync(join(dir, "public/.hidden/secret.txt"), "nope");
  writeFileSync(
    join(dir, "public/index.html"),
    '<!doctype html><html><head><meta name="artie-comments" content="off"><title>Artie</title></head><body><h1>Artie</h1></body></html>',
  );
  writeFileSync(
    join(dir, "public/p/q4-report.html"),
    '<!doctype html><html><head><meta name="artie-author" content="Alex Rivera"><meta name="artie-author-email" content="alex@example.com"><title>Q4 Report</title></head><body><aside data-artie-audience="team">Team only</aside><h1>Q4</h1></body></html>',
  );
  writeFileSync(
    join(dir, "public/p/no-comments.html"),
    '<!doctype html><html><head><meta name="artie-comments" content="off"><title>Muted</title></head><body><h1>Muted</h1></body></html>',
  );
  writeFileSync(join(dir, "people.json"), JSON.stringify(SAMPLE_ROSTER));

  execFileSync(process.execPath, [BUILD_SCRIPT], { cwd: dir, encoding: "utf8" });

  assert.equal(readFileSync(join(dir, "dist/artie-check.txt"), "utf8"), "Artie: team\n");
  assert.ok(readFileSync(join(dir, "dist/p/q4-report.html"), "utf8").includes("/comments-widget.js"));
  assert.ok(!readFileSync(join(dir, "dist/p/no-comments.html"), "utf8").includes("/comments-widget.js"));
  assert.ok(!readFileSync(join(dir, "dist/index.html"), "utf8").includes("/comments-widget.js"));
  assert.equal(existsSync(join(dir, "dist/people.json")), false);
  assert.equal(existsSync(join(dir, "dist/.hidden/secret.txt")), false);

  const authorsSrc = readFileSync(join(dir, "api/_generated/page-authors.mjs"), "utf8");
  assert.ok(authorsSrc.includes('"/p/q4-report"'));
  assert.ok(authorsSrc.includes('"Alex Rivera"'));
  const peopleSrc = readFileSync(join(dir, "api/_generated/people.mjs"), "utf8");
  assert.ok(peopleSrc.includes('"UALEX001"'));
});

test("security regressions: AUTH_REQUIRED fail-closed, missing/scheme CSRF, prototype keys, conflicting IDs, and roster-linked mute", async () => {
  const blob = makeFakeBlobClient();

  // 1. AUTH_REQUIRED=true with missing provider env vars fails closed with 503
  const reqOnlyHandler = createCommentsHandler(blob, { env: { AUTH_REQUIRED: "true" } });
  const r503 = await reqOnlyHandler.POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "create", author: "Anon", text: "Nope" }),
    }),
  );
  assert.equal(r503.status, 503);

  // 2. Missing both Origin and Sec-Fetch-Site or scheme mismatch rejected with 403
  const openHandler = createCommentsHandler(blob, { env: {} });
  const noOrigin = await openHandler.POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ page: "demo", action: "create", author: "A", text: "B" }),
    }),
  );
  assert.equal(noOrigin.status, 403);

  const httpScheme = await openHandler.POST(
    new Request("https://team.example.com/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://team.example.com" },
      body: JSON.stringify({ page: "demo", action: "create", author: "A", text: "B" }),
    }),
  );
  assert.equal(httpScheme.status, 403);

  // 3. Prototype property names ("constructor", "__proto__") never match authorMap
  const protoRes = await resolvePersonAddresses(
    { name: "constructor", email: null },
    { roster: SAMPLE_ROSTER },
  );
  assert.equal(protoRes.slackUserId, null);

  // 4. Conflicting Slack IDs with identical display names are never treated as the same person
  assert.equal(
    isSamePerson(
      { userId: "slack:U111", slackUserId: "U111", name: "Same Name" },
      { slackUserId: "U222", name: "Same Name" },
      { roster: SAMPLE_ROSTER },
    ),
    false,
  );

  // 5. Muted header-SSO subscriber suppresses DM to their roster-linked GitHub-noreply author entry
  const notifyRes = await dispatchCommentNotification({
    event: "comment.created",
    page: "doc",
    comment: { id: "c_1", author: "Alex Rivera", text: "Hello", createdAt: "2026-12-22T00:00:00Z" },
    actor: { userId: "slack:UALEX001", slackUserId: "UALEX001", name: "Alex Rivera" },
    subscribers: [
      { userId: "header:blair@example.com", name: "Blair Chen", email: "blair@example.com", muted: true },
    ],
    env: { SLACK_BOT_TOKEN: "xoxb-test" },
    fetchImpl: async () => {
      throw new Error("should not call Slack when sole recipient muted via roster email");
    },
    pageAuthorsMap: {
      doc: {
        path: "/p/doc",
        title: "Doc",
        authors: [{ name: "Blair Chen", email: "987654+blairc@users.noreply.github.com" }],
      },
    },
    roster: SAMPLE_ROSTER,
  });
  assert.deepEqual(notifyRes.recipients, []);
});

test("emoji reactions toggle on comments and replies, isolate signed-in identity, validate emoji, and survive concurrency", async () => {
  const blob = makeFakeBlobClient();
  const env = {
    AUTH_SESSION_SECRET: "test-secret-reactions-1234567890",
    SLACK_CLIENT_ID: "cid",
    SLACK_CLIENT_SECRET: "csec",
  };
  let notifyCalls = 0;
  const handler = createCommentsHandler(blob, {
    env,
    sleep: async () => {},
    notifyFn: async () => {
      notifyCalls += 1;
      return { sent: true, recipients: [] };
    },
  });
  const url = "https://team.example.com/api/comments";
  const post = (body, extraHeaders = {}) =>
    handler.POST(
      new Request(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://team.example.com",
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      }),
    );

  // Create root comment and a reply
  const created = await post({
    page: "rx-demo",
    action: "create",
    author: "Alex",
    text: "Ship emoji reactions?",
  });
  assert.equal(created.status, 201);
  const cid = (await created.json()).comment.id;

  const replied = await post({
    page: "rx-demo",
    action: "reply",
    commentId: cid,
    author: "Blair",
    text: "Yes please!",
  });
  assert.equal(replied.status, 201);
  const rid = (await replied.json()).reply.id;
  const notifyCountBeforeReact = notifyCalls;

  // Unsigned user adds 👍, second unsigned user adds 👍 -> count 2
  const r1 = await post({
    page: "rx-demo",
    action: "react",
    commentId: cid,
    emoji: "👍",
    author: "Alex",
  });
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.reacted, true);
  assert.deepEqual(d1.comment.reactions, [
    { emoji: "👍", users: [{ id: "name:alex", name: "Alex" }] },
  ]);

  const r2 = await post({
    page: "rx-demo",
    action: "react",
    commentId: cid,
    emoji: "👍",
    author: "Blair",
  });
  assert.equal(r2.status, 200);
  assert.equal((await r2.json()).comment.reactions[0].users.length, 2);

  // Case-insensitive unsigned toggle removes Alex's reaction
  const r3 = await post({
    page: "rx-demo",
    action: "react",
    commentId: cid,
    emoji: "👍",
    author: "alex",
  });
  assert.equal(r3.status, 200);
  const d3 = await r3.json();
  assert.equal(d3.reacted, false);
  assert.deepEqual(d3.comment.reactions, [
    { emoji: "👍", users: [{ id: "name:blair", name: "Blair" }] },
  ]);

  // Removing last user deletes the emoji bucket completely
  const r4 = await post({
    page: "rx-demo",
    action: "react",
    commentId: cid,
    emoji: "👍",
    author: "Blair",
  });
  assert.equal(r4.status, 200);
  assert.deepEqual((await r4.json()).comment.reactions, []);

  // Verified Slack session overrides spoofed author and cannot be toggled off by unsigned same name
  const alexCookie = createSessionCookie(
    {
      userId: "slack:UALEX001",
      slackUserId: "UALEX001",
      name: "Alex Rivera",
      email: "alex@example.com",
    },
    { secret: env.AUTH_SESSION_SECRET },
  ).split(";")[0];
  const rSigned = await post(
    {
      page: "rx-demo",
      action: "react",
      commentId: cid,
      emoji: "❤️",
      author: "Spoofed Name",
    },
    { Cookie: alexCookie },
  );
  assert.equal(rSigned.status, 200);
  assert.deepEqual((await rSigned.json()).comment.reactions, [
    { emoji: "❤️", users: [{ id: "slack:UALEX001", name: "Alex Rivera" }] },
  ]);

  // Unsigned "Alex Rivera" adds a separate unsigned entry instead of removing signed-in Alex
  const rUnsignedSame = await post({
    page: "rx-demo",
    action: "react",
    commentId: cid,
    emoji: "❤️",
    author: "Alex Rivera",
  });
  assert.equal(rUnsignedSame.status, 200);
  assert.equal((await rUnsignedSame.json()).comment.reactions[0].users.length, 2);

  // Reply reaction works independently of root comment reactions
  const rReply = await post({
    page: "rx-demo",
    action: "react",
    commentId: cid,
    replyId: rid,
    emoji: "🎉",
    author: "Blair",
  });
  assert.equal(rReply.status, 200);
  const dReply = await rReply.json();
  assert.equal(dReply.reacted, true);
  assert.deepEqual(dReply.reply.reactions, [
    { emoji: "🎉", users: [{ id: "name:blair", name: "Blair" }] },
  ]);

  // Invalid emojis, missing author, and unknown targets are rejected cleanly
  for (const badEmoji of ["", "hello", "👍👀", "<script>👍", "123", "a👍"]) {
    const badRes = await post({
      page: "rx-demo",
      action: "react",
      commentId: cid,
      emoji: badEmoji,
      author: "Alex",
    });
    assert.equal(badRes.status, 400, `expected 400 for emoji ${JSON.stringify(badEmoji)}`);
  }
  assert.equal(
    (await post({ page: "rx-demo", action: "react", commentId: cid, emoji: "🔥" })).status,
    400,
  );
  assert.equal(
    (
      await post({
        page: "rx-demo",
        action: "react",
        commentId: "c_missing",
        emoji: "🔥",
        author: "Alex",
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await post({
        page: "rx-demo",
        action: "react",
        commentId: cid,
        replyId: "r_missing",
        emoji: "🔥",
        author: "Alex",
      })
    ).status,
    404,
  );

  // Concurrent distinct reactions both survive ETag optimistic concurrency retry
  const [c1, c2] = await Promise.all([
    post({ page: "rx-demo", action: "react", commentId: cid, emoji: "👀", author: "Alex" }),
    post({ page: "rx-demo", action: "react", commentId: cid, emoji: "🔥", author: "Blair" }),
  ]);
  assert.equal(c1.status, 200);
  assert.equal(c2.status, 200);
  const finalGet = await handler.GET(new Request(`${url}?page=rx-demo`));
  const finalComment = (await finalGet.json()).comments[0];
  const emojis = finalComment.reactions.map((rx) => rx.emoji);
  assert.ok(emojis.includes("👀"));
  assert.ok(emojis.includes("🔥"));

  // Reactions must not trigger Slack/webhook notifications
  assert.equal(notifyCalls, notifyCountBeforeReact);
});

test("custom emojis: Slack emoji.list aliases, GET /api/emojis, :shortcode: reactions, keycaps/flags, and build.mjs emojis.json", async () => {
  resetEmojiCacheForTest();

  // Alias resolution, cycle protection, and non-HTTPS rejection
  const normalized = normalizeEmojiMap({
    party_parrot: "https://emoji.slack-edge.com/T1/party_parrot/abc.gif",
    parrot: "alias:party_parrot",
    loop_a: "alias:loop_b",
    loop_b: "alias:loop_a",
    evil: "javascript:alert(1)",
    http_only: "http://example.com/e.png",
  });
  assert.equal(normalized[":party_parrot:"], "https://emoji.slack-edge.com/T1/party_parrot/abc.gif");
  assert.equal(normalized[":parrot:"], "https://emoji.slack-edge.com/T1/party_parrot/abc.gif");
  assert.equal(normalized[":loop_a:"], undefined);
  assert.equal(normalized[":evil:"], undefined);
  assert.equal(normalized[":http_only:"], undefined);

  // GET /api/emojis merges Slack emoji.list + staticEmojis and enforces AUTH_REQUIRED
  const fakeSlackFetch = async () =>
    new Response(
      JSON.stringify({
        ok: true,
        emoji: {
          party_parrot: "https://emoji.slack-edge.com/T1/party_parrot/abc.gif",
          shipit: "alias:party_parrot",
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  const emojisHandler = createEmojisHandler({
    env: { SLACK_BOT_TOKEN: "xoxb-custom-emoji-test" },
    fetchImpl: fakeSlackFetch,
    staticEmojis: { ":upriver:": "https://cdn.example.com/upriver.png" },
  });
  const eRes = await emojisHandler.GET(new Request("https://team.example.com/api/emojis"));
  assert.equal(eRes.status, 200);
  const eData = await eRes.json();
  assert.equal(eData.emojis[":party_parrot:"], "https://emoji.slack-edge.com/T1/party_parrot/abc.gif");
  assert.equal(eData.emojis[":shipit:"], "https://emoji.slack-edge.com/T1/party_parrot/abc.gif");
  assert.equal(eData.emojis[":upriver:"], "https://cdn.example.com/upriver.png");

  // Comments react accepts known :shortcode:, flags, and keycaps; rejects unknown :shortcode: on add
  const blob = makeFakeBlobClient();
  const handler = createCommentsHandler(blob, {
    env: { SLACK_BOT_TOKEN: "xoxb-custom-emoji-test" },
    fetchImpl: fakeSlackFetch,
    staticEmojis: { ":upriver:": "https://cdn.example.com/upriver.png" },
    sleep: async () => {},
  });
  const url = "https://team.example.com/api/comments";
  const post = (body) =>
    handler.POST(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
        body: JSON.stringify(body),
      }),
    );

  const created = await post({ page: "custom-rx", action: "create", author: "Alex", text: "Test" });
  const cid = (await created.json()).comment.id;

  const rCustom = await post({
    page: "custom-rx",
    action: "react",
    commentId: cid,
    emoji: ":Party_Parrot:",
    author: "Alex",
  });
  assert.equal(rCustom.status, 200);
  assert.equal((await rCustom.json()).comment.reactions[0].emoji, ":party_parrot:");

  const rUnknown = await post({
    page: "custom-rx",
    action: "react",
    commentId: cid,
    emoji: ":does_not_exist:",
    author: "Alex",
  });
  assert.equal(rUnknown.status, 400);

  // Keycap and flag Unicode emojis are accepted
  const rKeycap = await post({
    page: "custom-rx",
    action: "react",
    commentId: cid,
    emoji: "1️⃣",
    author: "Alex",
  });
  assert.equal(rKeycap.status, 200);
  const rFlag = await post({
    page: "custom-rx",
    action: "react",
    commentId: cid,
    emoji: "🇺🇸",
    author: "Alex",
  });
  assert.equal(rFlag.status, 200);

  // Removing a previously stored custom emoji still succeeds even if it is later deleted from Slack
  resetEmojiCacheForTest();
  const emptyEmojiHandler = createCommentsHandler(blob, {
    env: {},
    staticEmojis: {},
    sleep: async () => {},
  });
  const rRemoveRemoved = await emptyEmojiHandler.POST(
    new Request(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://team.example.com" },
      body: JSON.stringify({
        page: "custom-rx",
        action: "react",
        commentId: cid,
        emoji: ":party_parrot:",
        author: "Alex",
      }),
    }),
  );
  assert.equal(rRemoveRemoved.status, 200);
  assert.equal((await rRemoveRemoved.json()).reacted, false);

  // build.mjs compiles emojis.json into api/_generated/emojis.mjs and excludes it from dist/
  const dir = mkdtempSync(join(tmpdir(), "artie-emojis-build-"));
  try {
    mkdirSync(join(dir, "public/p"), { recursive: true });
    writeFileSync(join(dir, "public/p/demo.html"), "<!doctype html><html><body>Hi</body></html>");
    writeFileSync(
      join(dir, "emojis.json"),
      JSON.stringify({ party_parrot: "https://cdn.example.com/parrot.gif", bad: "http://nope" }),
    );
    execFileSync(process.execPath, [BUILD_SCRIPT], { cwd: dir, encoding: "utf8" });
    assert.equal(existsSync(join(dir, "dist/emojis.json")), false);
    const genSrc = readFileSync(join(dir, "api/_generated/emojis.mjs"), "utf8");
    assert.ok(genSrc.includes('":party_parrot:"'));
    assert.ok(!genSrc.includes("http://nope"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
