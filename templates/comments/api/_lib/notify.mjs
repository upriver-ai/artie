/**
 * Comment notification coordinator.
 *
 * Resolves recipients deterministically via `directory.mjs`, builds one canonical
 * comment event, and fans out independently to configured `sinks.mjs` adapters.
 */
import { PAGE_AUTHORS } from "../_generated/page-authors.mjs";
import { PEOPLE_ROSTER } from "../_generated/people.mjs";
import {
  extractSlackUserId,
  findPersonInRoster,
  isRealEmail,
  isSamePerson,
  normalizeKey,
  parseAuthorMapEnv,
  resolvePersonAddresses,
} from "./directory.mjs";
import {
  buildSlackBlocks,
  createDefaultSinks,
  dispatchToSinks,
  escapeSlackMrkdwn,
} from "./sinks.mjs";

export { buildSlackBlocks, escapeSlackMrkdwn, extractSlackUserId, isRealEmail, normalizeKey };

export function resetNotifyCachesForTest() {
  // No-op: fuzzy directory caching has been removed.
}

export function getNotificationConfig(env = process.env) {
  const slackBotToken = (env.SLACK_BOT_TOKEN || "").trim() || null;
  const slackNotifyChannel = (env.SLACK_NOTIFY_CHANNEL || "").trim() || null;
  const slackWebhookUrl = (env.SLACK_WEBHOOK_URL || "").trim() || null;
  const webhookUrl = (env.COMMENTS_WEBHOOK_URL || "").trim() || null;
  const webhookSecret = (env.COMMENTS_WEBHOOK_SECRET || "").trim() || null;
  const appBaseUrl = (env.APP_BASE_URL || "").trim().replace(/\/+$/, "") || null;
  const authorMap = parseAuthorMapEnv(env);

  const channels = [];
  if (slackBotToken) channels.push("slack_dm");
  if ((slackBotToken && slackNotifyChannel) || slackWebhookUrl) channels.push("slack_channel");
  if (webhookUrl) channels.push("webhook");

  return {
    enabled: channels.length > 0,
    channels,
    slackBotToken,
    slackNotifyChannel,
    slackWebhookUrl,
    webhookUrl,
    webhookSecret,
    appBaseUrl,
    authorMap,
  };
}

export function getPageMetadata(pageSlug, pageAuthorsMap = PAGE_AUTHORS) {
  const entry =
    pageAuthorsMap && Object.hasOwn(pageAuthorsMap, pageSlug) ? pageAuthorsMap[pageSlug] : null;
  if (!entry || typeof entry !== "object") {
    return {
      slug: pageSlug,
      path: `/${pageSlug}`,
      title: pageSlug,
      authors: [],
    };
  }
  return {
    slug: pageSlug,
    path: typeof entry.path === "string" && entry.path.startsWith("/") ? entry.path : `/${pageSlug}`,
    title: typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : pageSlug,
    authors: Array.isArray(entry.authors) ? entry.authors : [],
  };
}

export function isUserPageAuthor(user, pageMeta, env = process.env, roster = PEOPLE_ROSTER) {
  if (!user || !pageMeta?.authors?.length) return false;
  const cfg = getNotificationConfig(env);
  for (const author of pageMeta.authors) {
    if (isSamePerson(user, author, { roster, authorMap: cfg.authorMap })) return true;
  }
  return false;
}

export async function collectRecipients({
  event,
  pageMeta,
  comment,
  reply = null,
  subscribers = [],
  actor,
  cfg,
  fetchImpl = fetch,
  roster = PEOPLE_ROSTER,
}) {
  const actorResolved = await resolvePersonAddresses(
    {
      slackUserId: actor?.slackUserId || actor?.externalIds?.slack,
      userId: actor?.userId,
      email: actor?.email,
      name: actor?.name,
    },
    {
      roster,
      authorMap: cfg.authorMap,
      slackBotToken: cfg.slackBotToken,
      fetchImpl,
    },
  );
  const actorSlackId = actorResolved.slackUserId;
  const actorPersonId = actorResolved.personId;
  const actorNameNorm = normalizeKey(actor?.name);
  const actorEmailNorm = normalizeKey(actor?.email || actorResolved.email);

  const mutedSlackIds = new Set();
  const mutedUserIds = new Set();
  const mutedPersonIds = new Set();
  const mutedEmails = new Set();
  const activeSubs = [];
  for (const sub of subscribers) {
    if (!sub || typeof sub !== "object") continue;
    const subSlackId = extractSlackUserId(sub.slackUserId) || extractSlackUserId(sub.userId);
    if (sub.muted) {
      if (subSlackId) mutedSlackIds.add(subSlackId);
      if (sub.userId) mutedUserIds.add(sub.userId);
      if (sub.email) mutedEmails.add(normalizeKey(sub.email));
      const rosterHit = findPersonInRoster(sub, roster);
      if (rosterHit) {
        if (rosterHit.id) mutedPersonIds.add(rosterHit.id);
        const rSlack = extractSlackUserId(rosterHit.slackUserId);
        if (rSlack) mutedSlackIds.add(rSlack);
        for (const e of rosterHit.emails || []) {
          if (e) mutedEmails.add(normalizeKey(e));
        }
      }
    } else {
      activeSubs.push(sub);
    }
  }

  const candidateList = [];
  for (const author of pageMeta.authors || []) {
    candidateList.push({
      reason: "page_author",
      name: author.name || "",
      email: author.email || null,
      slackUserId: author.slackUserId || null,
    });
  }
  for (const sub of activeSubs) {
    candidateList.push({
      reason: "watcher",
      userId: sub.userId || null,
      slackUserId: sub.slackUserId || extractSlackUserId(sub.userId),
      name: sub.name || "",
      email: sub.email || null,
    });
  }
  if (event === "comment.replied" && comment) {
    candidateList.push({
      reason: "comment_author",
      userId: comment.authorId || null,
      slackUserId: extractSlackUserId(comment.authorId),
      name: comment.author || "",
    });
    for (const r of comment.replies || []) {
      if (reply?.id && r.id === reply.id) continue;
      candidateList.push({
        reason: "thread_participant",
        userId: r.authorId || null,
        slackUserId: extractSlackUserId(r.authorId),
        name: r.author || "",
      });
    }
  }

  const deduped = new Map();
  for (const cand of candidateList) {
    if (cand.userId && mutedUserIds.has(cand.userId)) continue;
    if (cand.userId && actor?.userId && cand.userId === actor.userId) continue;
    if (actorEmailNorm && cand.email && normalizeKey(cand.email) === actorEmailNorm) continue;

    const resolved = await resolvePersonAddresses(cand, {
      roster,
      authorMap: cfg.authorMap,
      slackBotToken: cfg.slackBotToken,
      fetchImpl,
    });
    const slackUserId = resolved.slackUserId;
    const email = resolved.email;
    const personId = resolved.personId;

    if (!slackUserId && !email && !personId) continue;
    if (slackUserId && mutedSlackIds.has(slackUserId)) continue;
    if (personId && mutedPersonIds.has(personId)) continue;
    if (email && mutedEmails.has(normalizeKey(email))) continue;
    if (actorSlackId && slackUserId && slackUserId === actorSlackId) continue;
    if (actorPersonId && personId && personId === actorPersonId) continue;
    if (actorEmailNorm && email && normalizeKey(email) === actorEmailNorm) continue;
    if (!actorSlackId && !actorPersonId && actorNameNorm && resolved.name && normalizeKey(resolved.name) === actorNameNorm) {
      continue;
    }

    const dedupeKey = slackUserId
      ? `slack:${slackUserId}`
      : personId
        ? `person:${personId}`
        : `email:${normalizeKey(email)}`;
    if (!deduped.has(dedupeKey)) {
      deduped.set(dedupeKey, {
        personId,
        slackUserId,
        name: resolved.name || cand.name || "",
        reason: cand.reason,
        addresses: {
          ...(slackUserId ? { slack: slackUserId } : {}),
          ...(email ? { email } : {}),
        },
      });
    }
  }

  return Array.from(deduped.values());
}

export async function dispatchCommentNotification({
  event,
  page,
  requestOrigin = "",
  comment,
  reply = null,
  subscribers = [],
  actor,
  env = process.env,
  fetchImpl = fetch,
  pageAuthorsMap = PAGE_AUTHORS,
  roster = PEOPLE_ROSTER,
  sinks = null,
}) {
  const cfg = getNotificationConfig(env);
  const activeSinks = Array.isArray(sinks) ? sinks : createDefaultSinks(cfg);
  if (activeSinks.length === 0) {
    return { skipped: true, reason: "no_notification_channels_configured" };
  }

  const pageMeta = getPageMetadata(page, pageAuthorsMap);
  const baseUrl = (cfg.appBaseUrl || requestOrigin || "").replace(/\/+$/, "");
  const pageUrl = baseUrl && comment?.id ? `${baseUrl}${pageMeta.path}#comment-${comment.id}` : null;

  const recipients = await collectRecipients({
    event,
    pageMeta,
    comment,
    reply,
    subscribers,
    actor,
    cfg,
    fetchImpl,
    roster,
  });

  const canonicalEvent = {
    event,
    occurredAt: new Date().toISOString(),
    page: {
      slug: pageMeta.slug,
      title: pageMeta.title,
      path: pageMeta.path,
      url: pageUrl,
      authors: pageMeta.authors.map((a) => ({ name: a.name })),
    },
    actor: {
      name: actor?.name || (event === "comment.replied" ? reply?.author : comment?.author) || null,
      userId: actor?.userId || null,
    },
    comment: {
      id: comment?.id,
      author: comment?.author,
      authorId: comment?.authorId || null,
      text: comment?.text,
      anchorId: comment?.anchorId || null,
      anchorLabel: comment?.anchorLabel || null,
      quote: comment?.quote || null,
      createdAt: comment?.createdAt,
    },
    ...(reply
      ? {
          reply: {
            id: reply.id,
            author: reply.author,
            authorId: reply.authorId || null,
            text: reply.text,
            createdAt: reply.createdAt,
          },
        }
      : {}),
    recipients,
  };

  const sinkResults = await dispatchToSinks(canonicalEvent, activeSinks, fetchImpl);
  return {
    dms: sinkResults.slack_dm || [],
    channel: sinkResults.slack_channel || null,
    webhook: sinkResults.webhook || null,
    sinks: sinkResults,
    recipients,
  };
}
