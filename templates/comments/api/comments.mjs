/**
 * Reusable comments API backed by private Vercel Blob (`comments/<slug>.json`).
 *
 * Trust boundary: this handler assumes upstream deployment authentication
 * (for example, Vercel Deployment Protection on a team-only project) unless an
 * `authorize(request, context)` callback or Slack OIDC (`AUTH_REQUIRED=true`)
 * is configured. Do not deploy on an unauthenticated public origin without one.
 */
import crypto from "node:crypto";
import { checkSameOrigin, getRequestOrigin } from "./_lib/auth.mjs";
import { isCustomEmojiShortcode, loadCustomEmojis, normalizeShortcode } from "./_lib/emojis.mjs";
import { resolveIdentity } from "./_lib/identity.mjs";
import {
  dispatchCommentNotification,
  extractSlackUserId,
  getNotificationConfig,
  getPageMetadata,
  isUserPageAuthor,
} from "./_lib/notify.mjs";

const PAGE_RE = /^[a-z0-9][a-z0-9-]{0,100}$/;
const EMPTY_ETAG = '"empty"';
const MAX_COMMENTS = 500;
const MAX_REPLIES = 50;
const MAX_SUBSCRIBERS = 200;
const MAX_REACTION_EMOJIS = 20;
const MAX_REACTORS_PER_EMOJI = 200;
const MAX_EMOJI_LEN = 16;
const MAX_AUTHOR_LEN = 60;
const MAX_TEXT_LEN = 2000;
const MAX_ANCHOR_ID_LEN = 360;
const MAX_ANCHOR_LABEL_LEN = 240;
const MAX_QUOTE_LEN = 300;
const MAX_CONFLICT_RETRIES = 5;

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" })
    : null;
const EMOJI_PICTOGRAPHIC_RE = /\p{Extended_Pictographic}/u;
const EMOJI_FLAG_RE = /^\p{Regional_Indicator}{2}$/u;
const EMOJI_KEYCAP_RE = /^[#*0-9]\uFE0F?\u20E3$/u;
const EMOJI_FORBIDDEN_RE = /[\s\p{Cc}\p{Cs}<>&"']/u;

const BASE_HEADERS = {
  "Cache-Control": "private, no-store",
};

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...BASE_HEADERS,
      ...extraHeaders,
    },
  });
}

function notModifiedResponse(etag) {
  return new Response(null, {
    status: 304,
    headers: {
      ...BASE_HEADERS,
      ...(etag ? { ETag: etag } : {}),
    },
  });
}

function cleanText(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return raw.replace(/\r\n/g, "\n").trim().slice(0, maxLen);
}

function cleanSingleLine(raw, maxLen) {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function cleanEmoji(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (isCustomEmojiShortcode(trimmed)) {
    return normalizeShortcode(trimmed);
  }
  if (trimmed.length > MAX_EMOJI_LEN) return "";
  if (EMOJI_FORBIDDEN_RE.test(trimmed)) return "";
  if (
    !EMOJI_PICTOGRAPHIC_RE.test(trimmed) &&
    !EMOJI_FLAG_RE.test(trimmed) &&
    !EMOJI_KEYCAP_RE.test(trimmed)
  ) {
    return "";
  }
  if (GRAPHEME_SEGMENTER) {
    const segments = [...GRAPHEME_SEGMENTER.segment(trimmed)];
    if (segments.length !== 1) return "";
  }
  return trimmed;
}

function normalizeReactionUser(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = cleanText(raw.id ?? "", 120);
  const name = cleanSingleLine(raw.name ?? "", MAX_AUTHOR_LEN);
  if (!id || !name) return null;
  return { id, name };
}

function normalizeReactions(raw) {
  if (!Array.isArray(raw)) return [];
  const byEmoji = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const emoji = cleanEmoji(entry.emoji);
    if (!emoji) continue;
    if (!byEmoji.has(emoji) && byEmoji.size >= MAX_REACTION_EMOJIS) continue;
    const rawUsers = Array.isArray(entry.users) ? entry.users : [];
    let userMap = byEmoji.get(emoji);
    if (!userMap) {
      userMap = new Map();
      byEmoji.set(emoji, userMap);
    }
    for (const u of rawUsers) {
      const clean = normalizeReactionUser(u);
      if (!clean) continue;
      if (!userMap.has(clean.id) && userMap.size >= MAX_REACTORS_PER_EMOJI) continue;
      userMap.set(clean.id, clean);
    }
  }
  const out = [];
  for (const [emoji, userMap] of byEmoji.entries()) {
    if (userMap.size > 0) {
      out.push({ emoji, users: [...userMap.values()] });
    }
  }
  return out;
}

function cloneReactions(list) {
  return (Array.isArray(list) ? list : []).map((rx) => ({
    emoji: rx.emoji,
    users: (Array.isArray(rx.users) ? rx.users : []).map((u) => ({ ...u })),
  }));
}

function cleanAvatarUrl(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500 || !/^https:\/\//i.test(trimmed)) return null;
  return trimmed;
}

function clampPct(raw, fallback = 50) {
  if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") {
    return fallback;
  }
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100));
}

function blobPath(page) {
  return `comments/${page}.json`;
}

function toStrongEtag(etag) {
  if (typeof etag !== "string") return null;
  const trimmed = etag.trim();
  if (!trimmed) return null;
  return trimmed.replace(/^W\//i, "");
}

function viewerTagForSession(session) {
  if (!session?.userId) return "anon";
  return crypto.createHash("sha256").update(session.userId).digest("hex").slice(0, 10);
}

function makeViewerEtag(rawEtag, viewerTag) {
  const strong = toStrongEtag(rawEtag) || EMPTY_ETAG;
  const inner = strong.replace(/^"|"$/g, "");
  return `"${inner}|v:${viewerTag}"`;
}

function unwrapViewerEtag(ifNoneMatch, expectedViewerTag) {
  const strong = toStrongEtag(ifNoneMatch);
  if (!strong) return { matchedViewer: false, rawEtag: null };
  const inner = strong.replace(/^"|"$/g, "");
  const sepIdx = inner.lastIndexOf("|v:");
  if (sepIdx === -1) {
    // Legacy un-scoped client ETag: only match when viewer is anonymous
    return {
      matchedViewer: expectedViewerTag === "anon",
      rawEtag: strong,
    };
  }
  const tag = inner.slice(sepIdx + 3);
  const rawInner = inner.slice(0, sepIdx);
  return {
    matchedViewer: tag === expectedViewerTag,
    rawEtag: `"${rawInner}"`,
  };
}

function normalizeReply(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const author = cleanText(raw.author, MAX_AUTHOR_LEN);
  const text = cleanText(raw.text, MAX_TEXT_LEN);
  if (!id || !author || !text) return null;
  const authorId = cleanText(raw.authorId ?? "", 120) || null;
  const authorAvatar = cleanAvatarUrl(raw.authorAvatar);
  return {
    id,
    author,
    ...(authorId ? { authorId } : {}),
    ...(authorAvatar ? { authorAvatar } : {}),
    text,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
    editedAt: typeof raw.editedAt === "string" && raw.editedAt ? raw.editedAt : null,
    reactions: normalizeReactions(raw.reactions),
  };
}

function normalizeComment(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const author = cleanText(raw.author, MAX_AUTHOR_LEN);
  const text = cleanText(raw.text, MAX_TEXT_LEN);
  if (!id || !author || !text) return null;
  const authorId = cleanText(raw.authorId ?? "", 120) || null;
  const authorAvatar = cleanAvatarUrl(raw.authorAvatar);
  const anchorId = cleanText(raw.anchorId ?? raw.cardId ?? "", MAX_ANCHOR_ID_LEN) || null;
  const anchorLabel = cleanText(raw.anchorLabel ?? raw.cardName ?? "", MAX_ANCHOR_LABEL_LEN) || null;
  const quote = cleanText(raw.quote ?? "", MAX_QUOTE_LEN) || null;
  const replies = Array.isArray(raw.replies)
    ? raw.replies.map(normalizeReply).filter(Boolean)
    : [];
  const resolved = Boolean(raw.resolved);
  return {
    id,
    author,
    ...(authorId ? { authorId } : {}),
    ...(authorAvatar ? { authorAvatar } : {}),
    text,
    anchorId,
    anchorLabel,
    quote,
    xPct: clampPct(raw.xPct, 88),
    yPct: clampPct(raw.yPct, 8),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date(0).toISOString(),
    editedAt: typeof raw.editedAt === "string" && raw.editedAt ? raw.editedAt : null,
    resolved,
    resolvedAt: resolved && typeof raw.resolvedAt === "string" && raw.resolvedAt ? raw.resolvedAt : null,
    reactions: normalizeReactions(raw.reactions),
    replies,
  };
}

function normalizeSubscriber(raw) {
  if (!raw || typeof raw !== "object") return null;
  const userId = cleanText(raw.userId ?? "", 120);
  if (!userId) return null;
  const slackUserId = extractSlackUserId(raw.slackUserId || userId);
  const name = cleanText(raw.name ?? "", MAX_AUTHOR_LEN);
  const email = cleanText(raw.email ?? "", 160).toLowerCase() || null;
  return {
    userId,
    ...(slackUserId ? { slackUserId } : {}),
    name,
    ...(email ? { email } : {}),
    muted: Boolean(raw.muted),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
  };
}

function computeViewerSubscription(session, subscribers, pageMeta, env) {
  if (!session) return null;
  const isAuthor = isUserPageAuthor(session, pageMeta, env);
  const record = subscribers.find(
    (s) =>
      s.userId === session.userId ||
      (session.slackUserId && s.slackUserId && s.slackUserId === session.slackUserId),
  );
  if (record) {
    return {
      watching: !record.muted,
      muted: Boolean(record.muted),
      isPageAuthor: isAuthor,
    };
  }
  return {
    watching: isAuthor,
    muted: false,
    isPageAuthor: isAuthor,
  };
}

function publicPageAuthors(pageMeta) {
  const seen = new Set();
  const out = [];
  for (const a of pageMeta?.authors || []) {
    const name = String(a?.name || "").trim();
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    out.push({ name });
  }
  return out;
}

function isNotFoundError(err) {
  return (
    err?.name === "BlobNotFoundError" ||
    err?.status === 404 ||
    err?.statusCode === 404 ||
    /blob not found|blob does not exist/i.test(String(err?.message || ""))
  );
}

function isConflictError(err) {
  return (
    err?.name === "BlobPreconditionFailedError" ||
    err?.status === 412 ||
    err?.statusCode === 412 ||
    err?.status === 409 ||
    err?.statusCode === 409 ||
    /precondition failed|already exists|if-match|etag/i.test(String(err?.message || ""))
  );
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let defaultBlobClientPromise = null;
function loadDefaultBlobClient() {
  if (!defaultBlobClientPromise) {
    defaultBlobClientPromise = import("@vercel/blob")
      .then(({ get, put }) => ({ get, put }))
      .catch((err) => {
        defaultBlobClientPromise = null;
        throw err;
      });
  }
  return defaultBlobClientPromise;
}

const defaultBlobClient = {
  async get(pathname, opts) {
    const client = await loadDefaultBlobClient();
    return client.get(pathname, opts);
  },
  async put(pathname, body, opts) {
    const client = await loadDefaultBlobClient();
    return client.put(pathname, body, opts);
  },
};

let cachedWaitUntil = null;
const waitUntilLoaded = import("@vercel/functions")
  .then((mod) => {
    if (typeof mod?.waitUntil === "function") cachedWaitUntil = mod.waitUntil;
  })
  .catch(() => {
    // Running outside Vercel runtime (e.g., offline unit tests).
  });

async function defaultWaitUntil(promise) {
  const safe = Promise.resolve(promise).catch((err) => {
    console.error("Background comment task failed:", err);
  });
  await waitUntilLoaded;
  if (typeof cachedWaitUntil === "function") {
    cachedWaitUntil(safe);
  }
}

export function createCommentsHandler(blobClient = defaultBlobClient, options = {}) {
  const sleep = options.sleep || defaultSleep;
  const maxRetries = options.maxRetries ?? MAX_CONFLICT_RETRIES;
  const authorize = options.authorize || null;
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || fetch;
  const scheduleBg = options.waitUntil || defaultWaitUntil;
  const notifyFn = options.notifyFn || dispatchCommentNotification;
  const pageAuthorsMap = options.pageAuthorsMap;
  const staticEmojis = options.staticEmojis;

  function resolvePageMeta(page) {
    return pageAuthorsMap ? getPageMetadata(page, pageAuthorsMap) : getPageMetadata(page);
  }

  async function readCommentsState(page, { ifNoneMatch } = {}) {
    const normalizedIfNoneMatch =
      ifNoneMatch && ifNoneMatch !== EMPTY_ETAG ? toStrongEtag(ifNoneMatch) : null;
    try {
      const result = await blobClient.get(blobPath(page), {
        access: "private",
        useCache: false,
        ...(normalizedIfNoneMatch ? { ifNoneMatch: normalizedIfNoneMatch } : {}),
      });
      if (!result) {
        return { exists: false, notModified: false, etag: null, comments: [], subscribers: [] };
      }
      if (result.statusCode === 304) {
        return {
          exists: true,
          notModified: true,
          etag: toStrongEtag(result.blob?.etag) || normalizedIfNoneMatch,
          comments: null,
          subscribers: null,
        };
      }
      if (!result.stream) {
        throw new Error("Unexpected blob response without body stream");
      }
      const text = await new Response(result.stream).text();
      const parsed = JSON.parse(text);
      const rawList = Array.isArray(parsed?.comments) ? parsed.comments : [];
      const rawSubs = Array.isArray(parsed?.subscribers) ? parsed.subscribers : [];
      const etag = toStrongEtag(result.blob?.etag || result.headers?.get?.("etag"));
      return {
        exists: true,
        notModified: false,
        etag,
        comments: rawList.map(normalizeComment).filter(Boolean),
        subscribers: rawSubs.map(normalizeSubscriber).filter(Boolean),
      };
    } catch (err) {
      if (isNotFoundError(err)) {
        return { exists: false, notModified: false, etag: null, comments: [], subscribers: [] };
      }
      throw err;
    }
  }

  async function writeCommentsState(page, comments, subscribers, { exists, etag }) {
    const payload = JSON.stringify({
      version: 1,
      page,
      updatedAt: new Date().toISOString(),
      comments,
      ...(subscribers.length > 0 ? { subscribers } : {}),
    });
    const putOptions = {
      access: "private",
      addRandomSuffix: false,
      contentType: "application/json",
    };
    const strongEtag = toStrongEtag(etag);
    if (!exists) {
      putOptions.allowOverwrite = false;
    } else if (strongEtag) {
      putOptions.allowOverwrite = true;
      putOptions.ifMatch = strongEtag;
    } else {
      throw new Error("Cannot perform conditional update without an ETag");
    }
    const written = await blobClient.put(blobPath(page), payload, putOptions);
    return toStrongEtag(written?.etag);
  }

  async function mutateWithRetry(page, { session, pageMeta, requestOrigin }, mutateFn) {
    const viewerTag = viewerTagForSession(session);
    const authorsPublic = publicPageAuthors(pageMeta);

    for (let attempt = 0; attempt < maxRetries; attempt += 1) {
      const state = await readCommentsState(page);
      const comments = state.comments.map((c) => ({
        ...c,
        reactions: cloneReactions(c.reactions),
        replies: c.replies.map((r) => ({
          ...r,
          reactions: cloneReactions(r.reactions),
        })),
      }));
      const subscribers = state.subscribers.map((s) => ({ ...s }));
      const outcome = mutateFn(comments, subscribers);
      if (outcome.error) {
        return jsonResponse({ error: outcome.error }, outcome.status || 400);
      }
      if (outcome.mutated === false) {
        const rawEtag = state.exists ? state.etag : EMPTY_ETAG;
        const viewerEtag = makeViewerEtag(rawEtag, viewerTag);
        return jsonResponse(
          {
            page,
            pageAuthors: authorsPublic,
            subscription: computeViewerSubscription(session, subscribers, pageMeta, env),
            ...outcome.extra,
            comments,
          },
          outcome.status || 200,
          { ETag: viewerEtag },
        );
      }
      try {
        const newEtag = await writeCommentsState(page, comments, subscribers, state);
        if (outcome.notify) {
          await scheduleBg(
            notifyFn({
              ...outcome.notify,
              page,
              requestOrigin,
              subscribers,
              env,
              fetchImpl,
              ...(pageAuthorsMap ? { pageAuthorsMap } : {}),
            }),
          );
        }
        const viewerEtag = newEtag ? makeViewerEtag(newEtag, viewerTag) : null;
        return jsonResponse(
          {
            page,
            pageAuthors: authorsPublic,
            subscription: computeViewerSubscription(session, subscribers, pageMeta, env),
            ...outcome.extra,
            comments,
          },
          outcome.status || 200,
          viewerEtag ? { ETag: viewerEtag } : {},
        );
      } catch (err) {
        if (isConflictError(err)) {
          if (attempt < maxRetries - 1) {
            await sleep(25 * (attempt + 1) + Math.floor(Math.random() * 35));
            continue;
          }
          return jsonResponse(
            { error: "Someone else updated comments at the same time. Please retry." },
            409,
          );
        }
        throw err;
      }
    }
    return jsonResponse(
      { error: "Someone else updated comments at the same time. Please retry." },
      409,
    );
  }

  async function GET(request) {
    try {
      const url = new URL(request.url);
      const page = (url.searchParams.get("page") || "").trim().toLowerCase();
      if (!PAGE_RE.test(page)) {
        return jsonResponse({ error: "Invalid page slug" }, 400);
      }
      if (authorize) {
        const authRes = await authorize(request, { method: "GET", page });
        if (authRes instanceof Response) return authRes;
        if (authRes === false) return jsonResponse({ error: "Forbidden" }, 403);
      }

      const { auth, user: session } = resolveIdentity(request, env);
      const viewerTag = viewerTagForSession(session);
      const ifNoneMatchHeader = (request.headers.get("if-none-match") || "").trim() || null;
      const { matchedViewer, rawEtag } = unwrapViewerEtag(ifNoneMatchHeader, viewerTag);
      const effectiveIfNoneMatch = matchedViewer ? rawEtag : null;

      const state = await readCommentsState(page, { ifNoneMatch: effectiveIfNoneMatch });
      if (state.notModified) {
        return notModifiedResponse(makeViewerEtag(state.etag || rawEtag, viewerTag));
      }
      if (!state.exists && matchedViewer && rawEtag === EMPTY_ETAG) {
        return notModifiedResponse(makeViewerEtag(EMPTY_ETAG, viewerTag));
      }

      const pageMeta = resolvePageMeta(page);
      const notifyCfg = getNotificationConfig(env);
      const viewerEtag = makeViewerEtag(state.exists ? state.etag : EMPTY_ETAG, viewerTag);
      return jsonResponse(
        {
          page,
          pageAuthors: publicPageAuthors(pageMeta),
          subscription: computeViewerSubscription(session, state.subscribers, pageMeta, env),
          auth,
          user: session,
          notifications: {
            enabled: notifyCfg.enabled,
            channels: notifyCfg.channels,
          },
          comments: state.comments,
        },
        200,
        { ETag: viewerEtag },
      );
    } catch (err) {
      console.error("GET /api/comments failed:", err);
      return jsonResponse({ error: "Failed to load comments" }, 500);
    }
  }

  async function POST(request) {
    try {
      const originErr = checkSameOrigin(request, env);
      if (originErr) {
        return jsonResponse({ error: originErr }, 403);
      }
      const contentType = (request.headers.get("content-type") || "").toLowerCase();
      const mimeType = contentType.split(";")[0].trim();
      if (mimeType !== "application/json") {
        return jsonResponse({ error: "Content-Type must be application/json" }, 415);
      }
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return jsonResponse({ error: "Invalid JSON body" }, 400);
      }

      const page = String(body.page || "").trim().toLowerCase();
      if (!PAGE_RE.test(page)) {
        return jsonResponse({ error: "Invalid page slug" }, 400);
      }

      const action = String(body.action || "create").trim();
      if (authorize) {
        const authRes = await authorize(request, { method: "POST", page, action });
        if (authRes instanceof Response) return authRes;
        if (authRes === false) return jsonResponse({ error: "Forbidden" }, 403);
      }

      const { auth, user: session } = resolveIdentity(request, env);
      if (auth.required && !auth.enabled) {
        return jsonResponse({ error: "Authentication is required but not configured" }, 503);
      }
      if (auth.required && !session) {
        const label = auth.providerLabel ? ` with ${auth.providerLabel}` : "";
        return jsonResponse({ error: `Sign in${label} to comment` }, 401);
      }

      const pageMeta = resolvePageMeta(page);
      const requestOrigin = getRequestOrigin(request);
      const ctx = { session, pageMeta, requestOrigin };

      if (action === "subscribe") {
        if (!session) {
          const label = auth.providerLabel ? ` with ${auth.providerLabel}` : "";
          return jsonResponse({ error: `Sign in${label} to manage notifications` }, 401);
        }
        if (typeof body.watching !== "boolean") {
          return jsonResponse({ error: "watching must be a boolean" }, 400);
        }
        const muted = !body.watching;

        return await mutateWithRetry(page, ctx, (_comments, subscribers) => {
          const existingIdx = subscribers.findIndex(
            (s) =>
              s.userId === session.userId ||
              (session.slackUserId && s.slackUserId && s.slackUserId === session.slackUserId),
          );
          if (existingIdx !== -1) {
            if (Boolean(subscribers[existingIdx].muted) === muted) {
              return { status: 200, mutated: false, extra: {} };
            }
            subscribers[existingIdx] = {
              userId: session.userId,
              ...(session.slackUserId ? { slackUserId: session.slackUserId } : {}),
              name: session.name,
              ...(session.email ? { email: session.email } : {}),
              muted,
              updatedAt: new Date().toISOString(),
            };
            return { status: 200, extra: {} };
          }
          if (subscribers.length >= MAX_SUBSCRIBERS) {
            return { error: "Subscriber limit reached for this page", status: 400 };
          }
          subscribers.push({
            userId: session.userId,
            ...(session.slackUserId ? { slackUserId: session.slackUserId } : {}),
            name: session.name,
            ...(session.email ? { email: session.email } : {}),
            muted,
            updatedAt: new Date().toISOString(),
          });
          return { status: 200, extra: {} };
        });
      }

      if (action === "create") {
        const author = session
          ? cleanSingleLine(session.name, MAX_AUTHOR_LEN)
          : cleanSingleLine(body.author, MAX_AUTHOR_LEN);
        const text = cleanText(body.text, MAX_TEXT_LEN);
        if (!author) return jsonResponse({ error: "Name is required" }, 400);
        if (!text) return jsonResponse({ error: "Comment text is required" }, 400);
        const anchorId = cleanText(body.anchorId ?? body.cardId ?? "", MAX_ANCHOR_ID_LEN) || null;
        const anchorLabel =
          cleanText(body.anchorLabel ?? body.cardName ?? "", MAX_ANCHOR_LABEL_LEN) || null;
        const quote = cleanText(body.quote ?? "", MAX_QUOTE_LEN) || null;
        const xPct = clampPct(body.xPct, 88);
        const yPct = clampPct(body.yPct, 8);
        const actor = session
          ? {
              userId: session.userId,
              slackUserId: session.slackUserId,
              name: author,
              email: session.email,
            }
          : { userId: null, slackUserId: null, name: author, email: null };

        return await mutateWithRetry(page, ctx, (comments) => {
          if (comments.length >= MAX_COMMENTS) {
            return { error: "Comment limit reached for this page", status: 400 };
          }
          const item = {
            id: `c_${crypto.randomBytes(6).toString("hex")}`,
            author,
            ...(session?.userId ? { authorId: session.userId } : {}),
            ...(session?.avatar ? { authorAvatar: session.avatar } : {}),
            text,
            anchorId,
            anchorLabel,
            quote,
            xPct,
            yPct,
            createdAt: new Date().toISOString(),
            editedAt: null,
            resolved: false,
            resolvedAt: null,
            reactions: [],
            replies: [],
          };
          comments.push(item);
          return {
            status: 201,
            extra: { comment: item },
            notify: {
              event: "comment.created",
              comment: item,
              actor,
            },
          };
        });
      }

      if (action === "edit") {
        const commentId = String(body.commentId || "").trim();
        const replyId = String(body.replyId || "").trim() || null;
        const text = cleanText(body.text, MAX_TEXT_LEN);
        if (!commentId) return jsonResponse({ error: "commentId is required" }, 400);
        if (!text) return jsonResponse({ error: "Comment text is required" }, 400);

        return await mutateWithRetry(page, ctx, (comments) => {
          const target = comments.find((c) => c.id === commentId);
          if (!target) return { error: "Comment not found", status: 404 };
          if (replyId) {
            const reply = target.replies.find((r) => r.id === replyId);
            if (!reply) return { error: "Reply not found", status: 404 };
            if (reply.authorId && (!session || session.userId !== reply.authorId)) {
              return { error: "Only the reply author can edit this reply", status: 403 };
            }
            if (reply.text === text) {
              return { status: 200, mutated: false, extra: { comment: target, reply } };
            }
            reply.text = text;
            reply.editedAt = new Date().toISOString();
            return { status: 200, extra: { comment: target, reply } };
          }
          if (target.authorId && (!session || session.userId !== target.authorId)) {
            return { error: "Only the comment author can edit this comment", status: 403 };
          }
          if (target.text === text) {
            return { status: 200, mutated: false, extra: { comment: target } };
          }
          target.text = text;
          target.editedAt = new Date().toISOString();
          return { status: 200, extra: { comment: target } };
        });
      }

      if (action === "reply") {
        const commentId = String(body.commentId || "").trim();
        const author = session
          ? cleanSingleLine(session.name, MAX_AUTHOR_LEN)
          : cleanSingleLine(body.author, MAX_AUTHOR_LEN);
        const text = cleanText(body.text, MAX_TEXT_LEN);
        if (!commentId) return jsonResponse({ error: "commentId is required" }, 400);
        if (!author) return jsonResponse({ error: "Name is required" }, 400);
        if (!text) return jsonResponse({ error: "Reply text is required" }, 400);
        const actor = session
          ? {
              userId: session.userId,
              slackUserId: session.slackUserId,
              name: author,
              email: session.email,
            }
          : { userId: null, slackUserId: null, name: author, email: null };

        return await mutateWithRetry(page, ctx, (comments) => {
          const target = comments.find((c) => c.id === commentId);
          if (!target) return { error: "Comment not found", status: 404 };
          if (target.replies.length >= MAX_REPLIES) {
            return { error: "Reply limit reached", status: 400 };
          }
          const reply = {
            id: `r_${crypto.randomBytes(5).toString("hex")}`,
            author,
            ...(session?.userId ? { authorId: session.userId } : {}),
            ...(session?.avatar ? { authorAvatar: session.avatar } : {}),
            text,
            createdAt: new Date().toISOString(),
            editedAt: null,
            reactions: [],
          };
          target.replies.push(reply);
          return {
            status: 201,
            extra: { comment: target, reply },
            notify: {
              event: "comment.replied",
              comment: target,
              reply,
              actor,
            },
          };
        });
      }

      if (action === "move") {
        const commentId = String(body.commentId || "").trim();
        const author = session
          ? cleanSingleLine(session.name, MAX_AUTHOR_LEN)
          : cleanSingleLine(body.author, MAX_AUTHOR_LEN);
        if (!commentId) return jsonResponse({ error: "commentId is required" }, 400);
        if (!author) return jsonResponse({ error: "Name is required to move a comment" }, 400);
        const anchorId = cleanText(body.anchorId ?? body.cardId ?? "", MAX_ANCHOR_ID_LEN) || null;
        const anchorLabel =
          cleanText(body.anchorLabel ?? body.cardName ?? "", MAX_ANCHOR_LABEL_LEN) || null;
        const xPct = clampPct(body.xPct, 50);
        const yPct = clampPct(body.yPct, 50);

        return await mutateWithRetry(page, ctx, (comments) => {
          const target = comments.find((c) => c.id === commentId);
          if (!target) return { error: "Comment not found", status: 404 };
          if (target.authorId) {
            if (!session || session.userId !== target.authorId) {
              return { error: "Only the comment author can move this comment", status: 403 };
            }
          } else if (target.author.trim().toLowerCase() !== author.toLowerCase()) {
            return { error: "Only the comment author can move this comment", status: 403 };
          }
          if (
            target.anchorId === anchorId &&
            target.anchorLabel === anchorLabel &&
            target.xPct === xPct &&
            target.yPct === yPct
          ) {
            return { status: 200, mutated: false, extra: { comment: target } };
          }
          target.anchorId = anchorId;
          target.anchorLabel = anchorLabel;
          target.xPct = xPct;
          target.yPct = yPct;
          return { status: 200, extra: { comment: target } };
        });
      }

      if (action === "react") {
        const commentId = String(body.commentId || "").trim();
        const replyId = String(body.replyId || "").trim() || null;
        const emoji = cleanEmoji(body.emoji);
        const author = session
          ? cleanSingleLine(session.name, MAX_AUTHOR_LEN)
          : cleanSingleLine(body.author, MAX_AUTHOR_LEN);
        if (!commentId) return jsonResponse({ error: "commentId is required" }, 400);
        if (!emoji) return jsonResponse({ error: "Valid emoji is required" }, 400);
        if (!author) return jsonResponse({ error: "Name is required to react" }, 400);

        const isCustom = isCustomEmojiShortcode(emoji);
        const customEmojiMap = isCustom
          ? await loadCustomEmojis({
              env,
              fetchImpl,
              ...(staticEmojis !== undefined ? { staticEmojis } : {}),
            })
          : null;
        const actorId = session?.userId ? session.userId : `name:${author.toLowerCase()}`;

        return await mutateWithRetry(page, ctx, (comments) => {
          const target = comments.find((c) => c.id === commentId);
          if (!target) return { error: "Comment not found", status: 404 };
          let subject = target;
          let reply = null;
          if (replyId) {
            reply = target.replies.find((r) => r.id === replyId);
            if (!reply) return { error: "Reply not found", status: 404 };
            subject = reply;
          }
          if (!Array.isArray(subject.reactions)) subject.reactions = [];
          const groupIdx = subject.reactions.findIndex((rx) => rx.emoji === emoji);
          let reacted = false;
          if (groupIdx !== -1) {
            const group = subject.reactions[groupIdx];
            const uIdx = group.users.findIndex((u) => u.id === actorId);
            if (uIdx !== -1) {
              group.users.splice(uIdx, 1);
              if (group.users.length === 0) {
                subject.reactions.splice(groupIdx, 1);
              }
              reacted = false;
            } else {
              if (isCustom && !Object.hasOwn(customEmojiMap, emoji)) {
                return { error: "Unknown custom emoji", status: 400 };
              }
              if (group.users.length >= MAX_REACTORS_PER_EMOJI) {
                return { error: "Reaction limit reached for this emoji", status: 400 };
              }
              group.users.push({ id: actorId, name: author });
              reacted = true;
            }
          } else {
            if (isCustom && !Object.hasOwn(customEmojiMap, emoji)) {
              return { error: "Unknown custom emoji", status: 400 };
            }
            if (subject.reactions.length >= MAX_REACTION_EMOJIS) {
              return { error: "Too many distinct reactions on this item", status: 400 };
            }
            subject.reactions.push({
              emoji,
              users: [{ id: actorId, name: author }],
            });
            reacted = true;
          }
          return {
            status: 200,
            extra: {
              reacted,
              comment: target,
              ...(reply ? { reply } : {}),
            },
          };
        });
      }

      if (action === "resolve") {
        const commentId = String(body.commentId || "").trim();
        if (!commentId) return jsonResponse({ error: "commentId is required" }, 400);
        if (typeof body.resolved !== "boolean") {
          return jsonResponse({ error: "resolved must be a boolean" }, 400);
        }
        const resolved = body.resolved;

        return await mutateWithRetry(page, ctx, (comments) => {
          const target = comments.find((c) => c.id === commentId);
          if (!target) return { error: "Comment not found", status: 404 };
          if (target.resolved === resolved) {
            return { status: 200, mutated: false, extra: { comment: target } };
          }
          target.resolved = resolved;
          target.resolvedAt = resolved ? new Date().toISOString() : null;
          return { status: 200, extra: { comment: target } };
        });
      }

      if (action === "delete") {
        const commentId = String(body.commentId || "").trim();
        const replyId = String(body.replyId || "").trim() || null;
        if (!commentId) return jsonResponse({ error: "commentId is required" }, 400);

        return await mutateWithRetry(page, ctx, (comments) => {
          const idx = comments.findIndex((c) => c.id === commentId);
          if (idx === -1) return { error: "Comment not found", status: 404 };
          if (replyId) {
            const target = comments[idx];
            const rIdx = target.replies.findIndex((r) => r.id === replyId);
            if (rIdx === -1) return { error: "Reply not found", status: 404 };
            const reply = target.replies[rIdx];
            if (reply.authorId && (!session || session.userId !== reply.authorId)) {
              return { error: "Only the reply author can delete this reply", status: 403 };
            }
            target.replies.splice(rIdx, 1);
            return { status: 200, extra: { deleted: replyId, comment: target } };
          }
          const target = comments[idx];
          if (target.authorId && (!session || session.userId !== target.authorId)) {
            return { error: "Only the comment author can delete this comment", status: 403 };
          }
          comments.splice(idx, 1);
          return { status: 200, extra: { deleted: commentId } };
        });
      }

      return jsonResponse({ error: "Unsupported action" }, 400);
    } catch (err) {
      console.error("POST /api/comments failed:", err);
      return jsonResponse({ error: "Failed to save comment" }, 500);
    }
  }

  return { GET, POST };
}

const defaultHandlers = createCommentsHandler();
export const GET = defaultHandlers.GET;
export const POST = defaultHandlers.POST;
