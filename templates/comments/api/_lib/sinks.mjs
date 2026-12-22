/**
 * Notification delivery sinks for canonical comment events.
 *
 * Built-in sinks:
 * - `slack_dm`: Slack Bot DM per resolved recipient (`SLACK_BOT_TOKEN`).
 * - `slack_channel`: Optional Slack channel or incoming webhook (`SLACK_NOTIFY_CHANNEL` / `SLACK_WEBHOOK_URL`).
 * - `webhook`: Generic HMAC-SHA256 signed JSON webhook (`COMMENTS_WEBHOOK_URL` + `COMMENTS_WEBHOOK_SECRET`).
 */
import crypto from "node:crypto";

const SLACK_API_BASE = "https://slack.com/api";
const FETCH_TIMEOUT_MS = 5000;
const MAX_SNIPPET_LEN = 400;

export function escapeSlackMrkdwn(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function truncateText(text, maxLen = MAX_SNIPPET_LEN, preserveNewlines = false) {
  const clean = preserveNewlines
    ? String(text || "")
        .replace(/\r\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
    : String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

export function buildSlackBlocks({ event, pageMeta, pageUrl, actorName, comment, reply, reason }) {
  const cleanInline = (val, maxLen) =>
    escapeSlackMrkdwn(truncateText(val, maxLen, false).replace(/\*/g, ""));
  const safeActor = cleanInline(actorName || "Someone", 60);
  const safeTitle = cleanInline(pageMeta.title || pageMeta.slug, 140);
  const bodyText = event === "comment.replied" ? reply?.text : comment?.text;
  const safeBody = escapeSlackMrkdwn(truncateText(bodyText || "", MAX_SNIPPET_LEN, true));

  let headline;
  if (event === "comment.replied") {
    headline =
      reason === "comment_author"
        ? `*${safeActor}* replied to your comment on *${safeTitle}*`
        : `*${safeActor}* replied on *${safeTitle}*`;
  } else {
    headline = `*${safeActor}* commented on *${safeTitle}*`;
  }

  const sectionText = `${headline}\n>${safeBody.replace(/\n/g, "\n>")}`.slice(0, 3000);
  const blocks = [
    {
      type: "section",
      text: { type: "mrkdwn", text: sectionText },
    },
  ];

  const contextParts = [];
  if (comment?.quote) {
    contextParts.push(`“${escapeSlackMrkdwn(truncateText(comment.quote, 120))}”`);
  }
  if (comment?.anchorLabel) {
    contextParts.push(escapeSlackMrkdwn(truncateText(comment.anchorLabel, 90)));
  }
  if (contextParts.length > 0) {
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: contextParts.join(" · ").slice(0, 2000) }],
    });
  }

  if (pageUrl && /^https?:\/\//i.test(pageUrl)) {
    blocks.push({
      type: "actions",
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "View comment", emoji: false },
          url: pageUrl,
        },
      ],
    });
  }

  const safeFallbackBody = escapeSlackMrkdwn(truncateText(bodyText || "", 140));
  const fallbackText =
    event === "comment.replied"
      ? `${safeActor} replied on ${safeTitle}: ${safeFallbackBody}`
      : `${safeActor} commented on ${safeTitle}: ${safeFallbackBody}`;

  return { text: fallbackText, blocks };
}

async function slackApi(method, token, body, fetchImpl = fetch) {
  const url = `${SLACK_API_BASE}/${method}`;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) {
      return { ok: false, error: data?.error || `http_${res.status}`, data };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err?.name === "TimeoutError" ? "timeout" : "network_error" };
  }
}

async function sendSlackDm(token, slackUserId, payload, fetchImpl = fetch) {
  let channelId = slackUserId;
  const openRes = await slackApi("conversations.open", token, { users: slackUserId }, fetchImpl);
  if (openRes.ok && openRes.data?.channel?.id) {
    channelId = openRes.data.channel.id;
  } else {
    console.warn(`Slack conversations.open failed for ${slackUserId}:`, openRes.error);
  }
  const postRes = await slackApi(
    "chat.postMessage",
    token,
    {
      channel: channelId,
      text: payload.text,
      blocks: payload.blocks,
      unfurl_links: false,
      unfurl_media: false,
    },
    fetchImpl,
  );
  if (!postRes.ok) {
    console.warn(`Slack chat.postMessage failed for ${slackUserId}:`, postRes.error);
    return { ok: false, slackUserId, error: postRes.error };
  }
  return { ok: true, slackUserId, channel: channelId, ts: postRes.data?.ts };
}

export function createSlackDmSink(slackBotToken) {
  return {
    name: "slack_dm",
    async send(canonical, fetchImpl = fetch) {
      const dmRecipients = (canonical.recipients || []).filter((r) => r.addresses?.slack);
      if (dmRecipients.length === 0) return [];
      const settled = await Promise.allSettled(
        dmRecipients.map((rec) => {
          const msg = buildSlackBlocks({
            event: canonical.event,
            pageMeta: canonical.page,
            pageUrl: canonical.page.url,
            actorName: canonical.actor.name,
            comment: canonical.comment,
            reply: canonical.reply,
            reason: rec.reason,
          });
          return sendSlackDm(slackBotToken, rec.addresses.slack, msg, fetchImpl);
        }),
      );
      return settled.map((r) =>
        r.status === "fulfilled" ? r.value : { ok: false, error: r.reason?.message || "dm_failed" },
      );
    },
  };
}

export function createSlackChannelSink({ slackBotToken, slackNotifyChannel, slackWebhookUrl }) {
  return {
    name: "slack_channel",
    async send(canonical, fetchImpl = fetch) {
      const msg = buildSlackBlocks({
        event: canonical.event,
        pageMeta: canonical.page,
        pageUrl: canonical.page.url,
        actorName: canonical.actor.name,
        comment: canonical.comment,
        reply: canonical.reply,
        reason: "channel",
      });
      if (slackBotToken && slackNotifyChannel) {
        const postRes = await slackApi(
          "chat.postMessage",
          slackBotToken,
          {
            channel: slackNotifyChannel,
            text: msg.text,
            blocks: msg.blocks,
            unfurl_links: false,
            unfurl_media: false,
          },
          fetchImpl,
        );
        return { ok: postRes.ok, error: postRes.ok ? null : postRes.error };
      }
      if (slackWebhookUrl) {
        try {
          const res = await fetchImpl(slackWebhookUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json; charset=utf-8" },
            body: JSON.stringify(msg),
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          return { ok: res.ok, status: res.status };
        } catch (err) {
          console.warn("Slack webhook delivery failed:", err?.message || err);
          return { ok: false, error: err?.message || "network_error" };
        }
      }
      return { ok: false, skipped: true };
    },
  };
}

export function createWebhookSink({ webhookUrl, webhookSecret }) {
  return {
    name: "webhook",
    async send(canonical, fetchImpl = fetch) {
      // Neutral webhook contract: omit provider-specific Slack IDs unless in addresses.
      const bodyStr = JSON.stringify({
        event: canonical.event,
        occurredAt: canonical.occurredAt,
        page: canonical.page,
        actor: canonical.actor,
        comment: canonical.comment,
        ...(canonical.reply ? { reply: canonical.reply } : {}),
        recipients: (canonical.recipients || []).map((r) => ({
          ...(r.personId ? { personId: r.personId } : {}),
          ...(r.name ? { name: r.name } : {}),
          reason: r.reason,
          ...(r.addresses ? { addresses: r.addresses } : {}),
        })),
      });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const headers = {
        "Content-Type": "application/json; charset=utf-8",
        "X-Artie-Event": canonical.event,
        "X-Artie-Timestamp": timestamp,
      };
      if (webhookSecret) {
        const sig = crypto
          .createHmac("sha256", webhookSecret)
          .update(`${timestamp}.${bodyStr}`)
          .digest("hex");
        headers["X-Artie-Signature"] = `sha256=${sig}`;
      }
      try {
        const res = await fetchImpl(webhookUrl, {
          method: "POST",
          headers,
          body: bodyStr,
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!res.ok) {
          console.warn(`Generic comments webhook returned HTTP ${res.status}`);
          return { ok: false, status: res.status };
        }
        return { ok: true, status: res.status };
      } catch (err) {
        console.warn("Generic webhook delivery failed:", err?.message || err);
        return { ok: false, error: err?.message || "network_error" };
      }
    },
  };
}

export function createDefaultSinks(cfg) {
  const sinks = [];
  if (cfg.slackBotToken) sinks.push(createSlackDmSink(cfg.slackBotToken));
  if ((cfg.slackBotToken && cfg.slackNotifyChannel) || cfg.slackWebhookUrl) {
    sinks.push(createSlackChannelSink(cfg));
  }
  if (cfg.webhookUrl) sinks.push(createWebhookSink(cfg));
  return sinks;
}

export async function dispatchToSinks(canonical, sinks, fetchImpl = fetch) {
  const settled = await Promise.allSettled(
    sinks.map(async (sink) => ({
      name: sink.name,
      result: await sink.send(canonical, fetchImpl),
    })),
  );
  const byName = {};
  for (let i = 0; i < settled.length; i += 1) {
    const entry = settled[i];
    const name = sinks[i]?.name || `sink_${i}`;
    if (entry.status === "fulfilled") {
      byName[entry.value.name] = entry.value.result;
    } else {
      console.warn(`Notification sink ${name} failed:`, entry.reason?.message || entry.reason);
      byName[name] = { ok: false, error: entry.reason?.message || "sink_failed" };
    }
  }
  return byName;
}
