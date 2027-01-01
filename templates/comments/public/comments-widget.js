(() => {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__artieCommentsInitialized) return;

  const scriptEl = document.currentScript;

  function isOptedOut() {
    if (scriptEl?.dataset?.comments === "off") return true;
    if (document.documentElement?.dataset?.comments === "off") return true;
    if (document.body?.dataset?.comments === "off") return true;
    if (
      document.querySelector(
        'meta[name="artie-comments"][content="off" i], meta[name="scratch-comments"][content="off" i]',
      )
    ) {
      return true;
    }
    if (document.querySelector('aside[data-artie-audience="public"]')) return true;
    return false;
  }

  function derivePageSlug() {
    const explicit =
      scriptEl?.dataset?.page ||
      document.documentElement?.dataset?.commentPage ||
      document.body?.dataset?.commentPage ||
      document.querySelector('meta[name="comment-page"]')?.getAttribute("content") ||
      "";
    let decodedPath = window.location.pathname;
    try {
      decodedPath = decodeURIComponent(window.location.pathname);
    } catch {
      // Keep raw pathname if percent-encoding is malformed.
    }
    const raw = explicit.trim()
      ? explicit.trim()
      : decodedPath
          .replace(/^\/+/, "")
          .replace(/^p\//i, "")
          .replace(/\/+$/, "")
          .replace(/\.html?$/i, "") || "index";
    const slug = raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100);
    return /^[a-z0-9][a-z0-9-]{0,100}$/.test(slug) ? slug : null;
  }

  function init() {
    if (window.__artieCommentsInitialized) return;
    if (isOptedOut()) return;
    const PAGE_SLUG = derivePageSlug();
    if (!PAGE_SLUG) return;
    window.__artieCommentsInitialized = true;

    const API_URL = scriptEl?.dataset?.api || "/api/comments";
    const EMOJIS_API_URL = scriptEl?.dataset?.emojisApi || "/api/emojis";
    const STORAGE_KEY = scriptEl?.dataset?.storageKey || "artie_comment_author";
    const LEGACY_STORAGE_KEY = (scriptEl?.dataset?.legacyStorageKey || "").trim();
    const POLL_MS = 30000;
    const COLORS = [
      "#2563eb",
      "#7c3aed",
      "#db2777",
      "#059669",
      "#d97706",
      "#dc2626",
      "#0891b2",
      "#4f46e5",
    ];
    const QUICK_REACTIONS = ["👍", "👀", "❤️", "🎉", "🔥", "😂", "🙌", "🤔"];
    const EMOJI_CATALOG = [
      ["👍", "thumbs up yes ok approve lgtm +1"],
      ["👎", "thumbs down no -1"],
      ["👀", "eyes looking review watch"],
      ["❤️", "heart love red"],
      ["🎉", "tada party celebrate congrats"],
      ["🔥", "fire lit hot"],
      ["😂", "joy laugh funny lol"],
      ["🙌", "raised hands hooray applause"],
      ["🤔", "thinking hmm question"],
      ["🚀", "rocket ship launch fast"],
      ["💯", "100 hundred perfect agree"],
      ["✅", "check done green yes verified"],
      ["❌", "cross x no wrong cancel"],
      ["👏", "clap applause bravo"],
      ["🙏", "pray thanks please appreciate"],
      ["💡", "bulb idea light tip"],
      ["🤯", "mind blown exploding"],
      ["🫡", "salute aye sir"],
      ["🫶", "heart hands love thanks"],
      ["✨", "sparkles magic clean shine"],
      ["⚡", "zap lightning fast bolt"],
      ["🎯", "dart target bullseye exact"],
      ["🧠", "brain smart think"],
      ["💪", "muscle strong flex"],
      ["🤝", "handshake deal agree"],
      ["👌", "ok hand nice perfect"],
      ["🤙", "call me shaka cool"],
      ["😎", "sunglasses cool"],
      ["🥹", "holding back tears touched"],
      ["😅", "sweat smile phew"],
      ["🥲", "smiling tear"],
      ["😮", "open mouth wow surprised"],
      ["😬", "grimace awkward yikes"],
      ["🫠", "melting face"],
      ["🤷", "shrug dunno"],
      ["🤦", "facepalm"],
      ["💀", "skull dead lol"],
      ["🤡", "clown"],
      ["👻", "ghost"],
      ["🤖", "robot bot ai"],
      ["🐛", "bug issue defect"],
      ["🔧", "wrench fix tool"],
      ["🔒", "lock secure private"],
      ["⚠️", "warning alert caution"],
      ["🚨", "rotating light siren urgent"],
      ["📌", "pushpin pin note"],
      ["📝", "memo note write doc"],
      ["📊", "chart data metrics"],
      ["📈", "chart up growth stonks"],
      ["📉", "chart down drop"],
      ["💰", "money bag revenue"],
      ["🏆", "trophy win winner"],
      ["⭐", "star favorite"],
      ["🌟", "glowing star"],
      ["💎", "gem diamond"],
      ["🎁", "gift present"],
      ["☕", "coffee caffeine"],
      ["🍕", "pizza"],
      ["🍾", "champagne pop celebrate"],
      ["🥂", "cheers toast"],
      ["🍿", "popcorn drama watch"],
      ["🌶️", "hot pepper spicy"],
      ["🤌", "pinched fingers chef kiss"],
      ["➕", "plus add"],
      ["1️⃣", "one first 1"],
      ["2️⃣", "two second 2"],
      ["3️⃣", "three third 3"],
      ["🇺🇸", "us flag usa"],
    ];
    const CUSTOM_SHORTCODE_RE = /^:[a-z0-9][a-z0-9_+-]{0,48}:$/i;
    const UNICODE_EMOJI_RE = /\p{Extended_Pictographic}/u;
    const FLAG_EMOJI_RE = /^\p{Regional_Indicator}{2}$/u;
    const KEYCAP_EMOJI_RE = /^[#*0-9]\uFE0F?\u20E3$/u;
    const EMOJI_FORBIDDEN_RE = /[\s\p{Cc}\p{Cs}<>&"']/u;
    const GRAPHEME_SEG =
      typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
        ? new Intl.Segmenter("en", { granularity: "grapheme" })
        : null;
    const REACT_ICON_SVG =
      '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>';

    // Speech-bubble pin cursor with bottom-left hotspot (4, 21)
    const PIN_CURSOR_SVG = encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">' +
        '<path d="M12 2.5c5.25 0 9.5 3.95 9.5 8.82 0 4.88-4.25 8.83-9.5 8.83H4.2a1.2 1.2 0 0 1-1.15-1.54l1.13-3.78A8.4 8.4 0 0 1 2.5 11.32C2.5 6.45 6.75 2.5 12 2.5z" fill="#0f172a" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>' +
        '<circle cx="9" cy="11.3" r="1.2" fill="#ffffff"/>' +
        '<circle cx="12" cy="11.3" r="1.2" fill="#ffffff"/>' +
        '<circle cx="15" cy="11.3" r="1.2" fill="#ffffff"/>' +
        "</svg>",
    );

    const INLINE_TAGS = new Set([
      "span",
      "a",
      "strong",
      "b",
      "em",
      "i",
      "u",
      "s",
      "small",
      "mark",
      "code",
      "kbd",
      "sub",
      "sup",
      "abbr",
      "time",
      "br",
      "wbr",
      "label",
      "cite",
      "q",
      "del",
      "ins",
    ]);
    const SEMANTIC_ANCHOR_TAGS = new Set([
      "article",
      "section",
      "figure",
      "figcaption",
      "p",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "li",
      "td",
      "th",
      "tr",
      "table",
      "blockquote",
      "pre",
      "img",
      "svg",
      "canvas",
      "video",
      "audio",
      "details",
      "summary",
      "form",
      "fieldset",
      "header",
      "footer",
      "aside",
      "dt",
      "dd",
      "button",
    ]);
    const CONTAINER_TAGS = new Set([
      "section",
      "article",
      "div",
      "figure",
      "aside",
      "details",
      "header",
      "footer",
      "form",
      "fieldset",
    ]);

    const state = {
      comments: [],
      pageAuthors: [],
      subscription: null,
      auth: {
        enabled: false,
        provider: null,
        providerLabel: null,
        required: false,
        loginUrl: null,
        logoutUrl: null,
      },
      user: null,
      notifications: {
        enabled: false,
        channels: [],
      },
      etag: null,
      commentMode: false,
      movingCommentId: null,
      showMarkers: true,
      drawerOpen: false,
      drawerTab: "open",
      switchingAuthor: false,
      drawerEditingAuthor: false,
      activePopover: null, // { mode: "new"|"view", commentId?, anchorId?, anchorLabel?, quote?, xPct, yPct, clientX, clientY }
      editingTarget: null,
      confirmDelete: null,
      reactionPicker: null, // { commentId, replyId: null | string }
      reactionQuery: "",
      pendingReactionKey: null,
      customEmojis: Object.create(null), // ":shortcode:" -> "https://..."
      customEmojisLoaded: false,
      customEmojisLoading: null,
      pendingSelection: null, // { quote, range, rect }
      hoveredLabel: null,
      syncStatus: "ok",
      syncLabel: "Synced",
      deepLinkHandled: false,
      syncSeq: 0,
      loadController: null,
      popoverToken: 0,
      focusTimer: null,
      selectionTimer: null,
      renderRaf: null,
      draggingMarker: null,
      lastOpenNewAt: 0,
    };

    /* ---- Utility helpers ---- */
    function esc(str) {
      return String(str ?? "").replace(
        /[&<>"']/g,
        (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
      );
    }

    function authorColor(name) {
      let h = 0;
      for (const ch of String(name || "?")) h = (h * 31 + ch.charCodeAt(0)) % 997;
      return COLORS[h % COLORS.length];
    }

    function initials(name) {
      const parts = String(name || "?").trim().split(/\s+/);
      return ((parts[0]?.[0] || "?") + (parts[1]?.[0] || "")).toUpperCase();
    }

    function formatRelativeTime(iso) {
      if (!iso) return "";
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return "";
      const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
      if (sec < 45) return "just now";
      if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
      if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
      if (sec < 86400 * 7) return `${Math.floor(sec / 86400)}d ago`;
      return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }

    function formatFullTime(iso) {
      if (!iso) return "";
      const ms = Date.parse(iso);
      if (!Number.isFinite(ms)) return "";
      return new Date(ms).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      });
    }

    function getSavedAuthor() {
      try {
        const current = (localStorage.getItem(STORAGE_KEY) || "").trim();
        if (current) return current;
        if (LEGACY_STORAGE_KEY && LEGACY_STORAGE_KEY !== STORAGE_KEY) {
          const legacy = (localStorage.getItem(LEGACY_STORAGE_KEY) || "").trim();
          if (legacy) {
            localStorage.setItem(STORAGE_KEY, legacy);
            return legacy;
          }
        }
      } catch {
        // Ignore storage restrictions.
      }
      return "";
    }

    function saveAuthor(raw) {
      const clean = String(raw || "").trim().slice(0, 60);
      if (!clean) return "";
      try {
        localStorage.setItem(STORAGE_KEY, clean);
      } catch {
        // Ignore storage restrictions.
      }
      return clean;
    }

    function getEffectiveAuthor() {
      if (state.user?.name) return state.user.name;
      return getSavedAuthor();
    }

    function isCommentAuthor(comment) {
      if (!comment) return false;
      if (comment.authorId) {
        return Boolean(state.user?.userId && state.user.userId === comment.authorId);
      }
      const me = getEffectiveAuthor().trim().toLowerCase();
      return Boolean(me && me === String(comment.author || "").trim().toLowerCase());
    }

    function canEditItem(item) {
      if (!item) return false;
      if (item.authorId) {
        return Boolean(state.user?.userId && state.user.userId === item.authorId);
      }
      return true;
    }

    function getCurrentReactorId() {
      if (state.user?.userId) return state.user.userId;
      const saved = getSavedAuthor().trim().toLowerCase();
      return saved ? `name:${saved}` : null;
    }

    function hasUserReacted(rx) {
      const me = getCurrentReactorId();
      if (!me || !Array.isArray(rx?.users)) return false;
      return rx.users.some((u) => u && u.id === me);
    }

    function formatReactionTooltip(rx, reacted) {
      const names = (Array.isArray(rx?.users) ? rx.users : [])
        .map((u) => u?.name)
        .filter(Boolean);
      const who =
        names.length <= 6
          ? names.join(", ")
          : `${names.slice(0, 6).join(", ")} +${names.length - 6} more`;
      return who ? `${who} (${reacted ? "click to remove" : "click to add"})` : "";
    }

    function isReactionPickerOpen(commentId, replyId = null) {
      return Boolean(
        state.reactionPicker &&
          state.reactionPicker.commentId === commentId &&
          (state.reactionPicker.replyId || null) === (replyId || null),
      );
    }

    function isValidUnicodeEmoji(raw) {
      if (typeof raw !== "string") return false;
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 16 || EMOJI_FORBIDDEN_RE.test(trimmed)) return false;
      if (
        !UNICODE_EMOJI_RE.test(trimmed) &&
        !FLAG_EMOJI_RE.test(trimmed) &&
        !KEYCAP_EMOJI_RE.test(trimmed)
      ) {
        return false;
      }
      if (GRAPHEME_SEG) {
        const segs = [...GRAPHEME_SEG.segment(trimmed)];
        if (segs.length !== 1) return false;
      }
      return true;
    }

    function hasAnyCustomReaction(comments) {
      for (const c of comments || []) {
        for (const rx of c.reactions || []) {
          if (CUSTOM_SHORTCODE_RE.test(rx.emoji || "")) return true;
        }
        for (const r of c.replies || []) {
          for (const rx of r.reactions || []) {
            if (CUSTOM_SHORTCODE_RE.test(rx.emoji || "")) return true;
          }
        }
      }
      return false;
    }

    function ensureCustomEmojisLoaded() {
      if (state.customEmojisLoaded) return Promise.resolve(state.customEmojis);
      if (state.customEmojisLoading) return state.customEmojisLoading;
      state.customEmojisLoading = fetch(EMOJIS_API_URL, {
        credentials: "same-origin",
      })
        .then((res) => (res.ok ? res.json().catch(() => null) : null))
        .then((data) => {
          const map = Object.create(null);
          if (data && data.emojis && typeof data.emojis === "object") {
            for (const [code, url] of Object.entries(data.emojis)) {
              if (CUSTOM_SHORTCODE_RE.test(code) && typeof url === "string" && /^https:\/\//i.test(url)) {
                map[code.toLowerCase()] = url;
              }
            }
          }
          state.customEmojis = map;
          state.customEmojisLoaded = true;
          return map;
        })
        .catch(() => {
          state.customEmojisLoaded = true;
          return state.customEmojis;
        })
        .finally(() => {
          state.customEmojisLoading = null;
          renderDrawer();
          if (state.activePopover?.mode === "view" && !state.editingTarget && !state.confirmDelete) {
            const cid = state.activePopover.commentId;
            const draftText = $("replyText")?.value || "";
            const draftAuthor = $("replyAuthor")?.value || "";
            const hadSearchFocus = shadow.activeElement?.id === "reactionSearchInput";
            const selStart = hadSearchFocus ? shadow.activeElement.selectionStart : null;
            renderViewPopover(cid, false);
            if (draftText && $("replyText")) $("replyText").value = draftText;
            if (draftAuthor && $("replyAuthor")) $("replyAuthor").value = draftAuthor;
            if (hadSearchFocus && $("reactionSearchInput")) {
              $("reactionSearchInput").focus();
              if (selStart !== null) {
                $("reactionSearchInput").setSelectionRange(selStart, selStart);
              }
            }
          }
        });
      return state.customEmojisLoading;
    }

    function renderEmojiGlyphHtml(emoji, sizeClass = "") {
      const code = String(emoji || "");
      if (CUSTOM_SHORTCODE_RE.test(code)) {
        const key = code.toLowerCase();
        const url = Object.hasOwn(state.customEmojis, key) ? state.customEmojis[key] : null;
        if (url) {
          return `<img class="reaction-custom-img${sizeClass ? ` ${sizeClass}` : ""}" src="${esc(url)}" alt="${esc(key)}" loading="lazy" referrerpolicy="no-referrer" />`;
        }
        return `<span class="reaction-shortcode">${esc(key)}</span>`;
      }
      return `<span class="reaction-emoji">${esc(code)}</span>`;
    }

    function computeReactionSearchMatches(queryRaw) {
      const trimmed = String(queryRaw || "").trim();
      const customKeys = Object.keys(state.customEmojis);
      if (!trimmed) {
        return {
          directEmoji: null,
          matches: customKeys.slice(0, 24).map((code) => ({ emoji: code, label: code })),
          isCustomPreview: customKeys.length > 0,
        };
      }
      const lower = trimmed.toLowerCase();
      const bare = lower.replace(/^:+|:+$/g, "");
      const directEmoji = isValidUnicodeEmoji(trimmed) ? trimmed : null;
      const matches = [];
      const seen = new Set();
      if (directEmoji) {
        matches.push({ emoji: directEmoji, label: directEmoji });
        seen.add(directEmoji);
      }
      // Match custom workspace/repo emojis first if user typed a colon or exact prefix
      for (const code of customKeys) {
        if (matches.length >= 24) break;
        const name = code.slice(1, -1);
        if (name.includes(bare) || code.includes(lower)) {
          if (!seen.has(code)) {
            matches.push({ emoji: code, label: code });
            seen.add(code);
          }
        }
      }
      for (const [em, keywords] of EMOJI_CATALOG) {
        if (matches.length >= 24) break;
        if (seen.has(em)) continue;
        if (em === trimmed || keywords.includes(bare)) {
          matches.push({ emoji: em, label: `${em} ${keywords.split(" ")[0]}` });
          seen.add(em);
        }
      }
      return { directEmoji, matches, isCustomPreview: false };
    }

    function renderReactionsHtml(commentId, reactions, { replyId = null, alwaysShowAdd = false } = {}) {
      const list = Array.isArray(reactions)
        ? reactions.filter((rx) => rx && rx.emoji && Array.isArray(rx.users) && rx.users.length > 0)
        : [];
      const pickerOpen = isReactionPickerOpen(commentId, replyId);
      if (!alwaysShowAdd && list.length === 0 && !pickerOpen) return "";

      const pillsHtml = list
        .map((rx) => {
          const reacted = hasUserReacted(rx);
          const count = rx.users.length;
          const tip = formatReactionTooltip(rx, reacted);
          return `<button type="button" class="reaction-pill${reacted ? " reacted" : ""}" data-react-cid="${esc(commentId)}" data-react-rid="${esc(replyId || "")}" data-react-emoji="${esc(rx.emoji)}" title="${esc(tip)}" aria-pressed="${reacted}">${renderEmojiGlyphHtml(rx.emoji)}<span class="reaction-count">${count}</span></button>`;
        })
        .join("");

      const reactedEmojis = new Set(list.filter((rx) => hasUserReacted(rx)).map((rx) => rx.emoji));
      let pickerHtml = "";
      if (pickerOpen) {
        const { matches, isCustomPreview } = computeReactionSearchMatches(state.reactionQuery);
        const resultsHtml = matches.length
          ? `<div class="reaction-results" id="reactionResults">
              ${isCustomPreview ? `<div class="reaction-section-label">Custom</div>` : ""}
              <div class="reaction-grid">
                ${matches
                  .map(
                    (m) =>
                      `<button type="button" class="reaction-choice${reactedEmojis.has(m.emoji) ? " picked" : ""}" data-pick-cid="${esc(commentId)}" data-pick-rid="${esc(replyId || "")}" data-pick-emoji="${esc(m.emoji)}" title="${esc(m.label)}" aria-label="React with ${esc(m.label)}">${renderEmojiGlyphHtml(m.emoji, "lg")}</button>`,
                  )
                  .join("")}
              </div>
            </div>`
          : state.reactionQuery.trim()
            ? `<div class="reaction-empty" id="reactionResults">No matching emoji — paste any emoji to react</div>`
            : "";

        pickerHtml = `
          <div class="reaction-picker" role="group" aria-label="Choose a reaction">
            <div class="reaction-quick-row">
              ${QUICK_REACTIONS.map(
                (em) =>
                  `<button type="button" class="reaction-choice${reactedEmojis.has(em) ? " picked" : ""}" data-pick-cid="${esc(commentId)}" data-pick-rid="${esc(replyId || "")}" data-pick-emoji="${esc(em)}" title="${esc(em)}" aria-label="React with ${esc(em)}">${esc(em)}</button>`,
              ).join("")}
            </div>
            <input
              type="text"
              class="reaction-search"
              id="reactionSearchInput"
              placeholder="Search or paste any emoji..."
              value="${esc(state.reactionQuery)}"
              autocomplete="off"
              spellcheck="false"
              aria-label="Search or paste custom emoji"
            />
            ${resultsHtml}
          </div>
        `;
      }

      return `
        <div class="reactions-wrap${replyId ? " compact" : ""}">
          <div class="reactions-bar">
            ${pillsHtml}
            <button type="button" class="reaction-add-btn${pickerOpen ? " active" : ""}" data-open-picker-cid="${esc(commentId)}" data-open-picker-rid="${esc(replyId || "")}" title="Add reaction" aria-label="Add reaction" aria-expanded="${pickerOpen}">${REACT_ICON_SVG}<span class="reaction-plus">+</span></button>
          </div>
          ${pickerHtml}
        </div>
      `;
    }

    function renderAvatarHtml(name, avatarUrl, sizeClass = "") {
      const cls = sizeClass ? `avatar ${sizeClass}` : "avatar";
      if (avatarUrl && /^https:\/\//i.test(avatarUrl)) {
        return `<span class="${cls}" style="background:${authorColor(name)};overflow:hidden"><img class="avatar-img" src="${esc(avatarUrl)}" alt="" referrerpolicy="no-referrer" /></span>`;
      }
      return `<span class="${cls}" style="background:${authorColor(name)}">${esc(initials(name))}</span>`;
    }

    function safeAuthUrl(raw, fallback) {
      const val = String(raw || "").trim();
      if (/^\/(?!\/)/.test(val) || /^https:\/\//i.test(val)) return val;
      return fallback;
    }

    function getAuthLabel() {
      return state.auth.providerLabel || "SSO";
    }

    function canInteractiveLogin() {
      return Boolean(state.auth.enabled && state.auth.loginUrl);
    }

    function buildLoginUrl() {
      const base = safeAuthUrl(state.auth.loginUrl, "/api/auth/slack/start");
      const ret = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      return `${base}?returnTo=${encodeURIComponent(ret)}`;
    }

    function handleAuthErrorParam() {
      try {
        const u = new URL(window.location.href);
        const code = u.searchParams.get("auth_error");
        if (!code) return;
        const msgs = {
          cancelled: "Sign-in cancelled",
          invalid_state: "Sign-in session expired, try again",
          wrong_workspace: "Sign in with your team's workspace",
          token_exchange: "Could not complete sign-in",
        };
        showToast(msgs[code] || "Sign-in failed");
        u.searchParams.delete("auth_error");
        window.history.replaceState(null, "", `${u.pathname}${u.search}${u.hash}`);
      } catch {
        // Ignore URL parsing issues.
      }
    }

    function cssEscape(val) {
      if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
        return CSS.escape(val);
      }
      return String(val).replace(/["\\]/g, "\\$&");
    }

    function parsePct(raw, fallback) {
      if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") {
        return fallback;
      }
      const n = Number(raw);
      return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : fallback;
    }

    function normalizeSnippet(raw, maxLen = 72) {
      const clean = String(raw || "").replace(/\s+/g, " ").trim();
      if (!clean) return "";
      if (clean.length <= maxLen) return clean;
      return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
    }

    function isEditableTarget(el) {
      if (!el) return false;
      const node = el.nodeType === 1 ? el : el.parentElement;
      if (!node) return false;
      const tag = (node.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return true;
      return Boolean(node.isContentEditable || node.closest?.("input, textarea, select, [contenteditable='true']"));
    }

    function getDeepActiveElement() {
      let active = document.activeElement;
      while (active && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      return active;
    }

    /* ---- Universal DOM element anchoring ---- */
    function isIgnoredElement(el) {
      if (!el) return true;
      const node = el.nodeType === 1 ? el : el.parentElement;
      if (!node) return true;
      if (node === host || node === pageOverlay) return true;
      if (node.closest?.("#artie-comments-root, .acw-page-overlay, .acw-marker, [data-comments-ignore]")) {
        return true;
      }
      return false;
    }

    function isOversizedWrapper(el, rect) {
      const vw = Math.max(window.innerWidth || 0, 1);
      const vh = Math.max(window.innerHeight || 0, 1);
      const docH = Math.max(document.documentElement?.scrollHeight || 0, vh);
      return rect.width >= vw * 0.92 && rect.height >= Math.max(vh * 0.85, docH * 0.65, 650);
    }

    function getExplicitAnchorId(el) {
      if (!el || el.nodeType !== 1) return "";
      return (
        el.getAttribute("data-comment-anchor") ||
        el.getAttribute("data-card-id") ||
        el.getAttribute("data-comment-target") ||
        ""
      ).trim();
    }

    function findClosestExplicitAnchor(el) {
      let cur = el?.nodeType === 1 ? el : el?.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (isIgnoredElement(cur)) return null;
        if (getExplicitAnchorId(cur)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    function resolveAnchorElement(rawTarget) {
      if (!rawTarget) return null;
      let el = rawTarget.nodeType === 1 ? rawTarget : rawTarget.parentElement;
      if (!el || isIgnoredElement(el)) return null;

      const explicit = findClosestExplicitAnchor(el);
      if (explicit && !isIgnoredElement(explicit)) return explicit;

      if (typeof SVGElement !== "undefined" && el instanceof SVGElement && el.tagName.toLowerCase() !== "svg") {
        el = el.closest("svg") || el.parentElement;
      }

      let cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (isIgnoredElement(cur)) return null;
        const tag = cur.tagName.toLowerCase();
        const rect = cur.getBoundingClientRect();
        const hasArea = rect.width >= 14 && rect.height >= 14;

        if (hasArea) {
          if (SEMANTIC_ANCHOR_TAGS.has(tag)) {
            if (!isOversizedWrapper(cur, rect)) return cur;
          } else if (!INLINE_TAGS.has(tag)) {
            if (!isOversizedWrapper(cur, rect)) return cur;
          } else if (cur.id && rect.width >= 40) {
            return cur;
          }
        }
        cur = cur.parentElement;
      }
      return null;
    }

    function hasUniqueId(el) {
      if (!el?.id) return false;
      try {
        return document.querySelectorAll(`#${cssEscape(el.id)}`).length === 1;
      } catch {
        return false;
      }
    }

    function buildCssSelector(el) {
      if (!el || el === document.body || el === document.documentElement) return null;
      const parts = [];
      let cur = el;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (hasUniqueId(cur)) {
          parts.unshift(`#${cssEscape(cur.id)}`);
          break;
        }
        const tag = cur.tagName.toLowerCase();
        const parent = cur.parentElement;
        if (!parent) break;
        let sameTagTotal = 0;
        let sameTagIndex = 0;
        for (const child of parent.children) {
          if (child.tagName.toLowerCase() === tag) {
            sameTagTotal += 1;
            if (child === cur) sameTagIndex = sameTagTotal;
          }
        }
        parts.unshift(sameTagTotal > 1 ? `${tag}:nth-of-type(${sameTagIndex})` : tag);
        if (parent === document.body) {
          parts.unshift("body");
          break;
        }
        cur = parent;
      }
      const selector = parts.join(">");
      if (!selector || selector.length > 345) return null;
      try {
        if (document.querySelector(selector) !== el) return null;
      } catch {
        return null;
      }
      return selector;
    }

    function summarizeElement(el) {
      if (!el) return null;
      const explicitLabel =
        el.getAttribute("data-comment-label") ||
        el.getAttribute("data-card-name") ||
        el.getAttribute("aria-label") ||
        el.getAttribute("alt") ||
        el.getAttribute("title");
      if (explicitLabel && explicitLabel.trim()) {
        return normalizeSnippet(explicitLabel, 90);
      }

      const tag = el.tagName.toLowerCase();
      if (tag === "td" || tag === "th") {
        const cellText = normalizeSnippet(el.textContent, 50);
        const row = el.closest("tr");
        const firstCell = row?.querySelector("th, td");
        const rowHead = firstCell && firstCell !== el ? normalizeSnippet(firstCell.textContent, 36) : "";
        if (rowHead && cellText) return normalizeSnippet(`${rowHead} · ${cellText}`, 84);
        if (cellText) return cellText;
      }

      if (CONTAINER_TAGS.has(tag)) {
        const heading = el.querySelector("h1, h2, h3, h4, h5, h6, figcaption, summary, caption");
        const headText = normalizeSnippet(heading?.textContent, 80);
        if (headText) return headText;
      }

      const text = normalizeSnippet(el.textContent, 76);
      if (text) return text;
      if (tag === "img") return "Image";
      if (tag === "svg") return "Chart / graphic";
      if (tag === "canvas") return "Canvas";
      if (tag === "video") return "Video";
      return `<${tag}>`;
    }

    function buildAnchorDescriptor(el) {
      if (!el) return { el: null, anchorId: null, anchorLabel: null };
      const explicitId = getExplicitAnchorId(el);
      if (explicitId) {
        return {
          el,
          anchorId: explicitId,
          anchorLabel: summarizeElement(el),
        };
      }
      const selector = buildCssSelector(el);
      if (!selector) {
        return { el: null, anchorId: null, anchorLabel: summarizeElement(el) };
      }
      return {
        el,
        anchorId: `dom:${selector}`,
        anchorLabel: summarizeElement(el),
      };
    }

    function findAnchorElement(anchorId, anchorLabel = null) {
      if (!anchorId) return null;
      if (anchorId.startsWith("dom:")) {
        const sel = anchorId.slice(4);
        try {
          const matched = document.querySelector(sel);
          if (matched && !isIgnoredElement(matched)) return matched;
        } catch {
          // Malformed selector; fall through to label fallback.
        }
        if (anchorLabel && anchorLabel.length >= 6) {
          const wanted = normalizeSnippet(anchorLabel, 76).toLowerCase();
          const candidates = document.querySelectorAll(
            "h1,h2,h3,h4,h5,h6,p,li,td,th,tr,section,article,figure,figcaption,blockquote,pre",
          );
          let found = null;
          for (const cand of candidates) {
            if (isIgnoredElement(cand)) continue;
            const summary = normalizeSnippet(summarizeElement(cand), 76).toLowerCase();
            if (summary && summary === wanted) {
              if (found) return null;
              found = cand;
            }
          }
          return found;
        }
        return null;
      }
      const escaped = cssEscape(anchorId);
      const selectors = [
        `[data-comment-anchor="${escaped}"]`,
        `[data-card-id="${escaped}"]`,
        `[data-comment-target="${escaped}"]`,
      ];
      let firstMatch = null;
      for (const sel of selectors) {
        const matches = document.querySelectorAll(sel);
        for (const el of matches) {
          if (isIgnoredElement(el)) continue;
          if (!firstMatch) firstMatch = el;
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return el;
        }
      }
      return firstMatch;
    }

    function computePlacementAtPoint(clientX, clientY, rawTarget = null) {
      const target = rawTarget || document.elementFromPoint(clientX, clientY);
      const resolved = resolveAnchorElement(target);
      const desc = buildAnchorDescriptor(resolved);
      if (desc.el && desc.anchorId) {
        const r = desc.el.getBoundingClientRect();
        const xPct = Math.max(2, Math.min(98, Math.round(((clientX - r.left) / Math.max(r.width, 1)) * 10000) / 100));
        const yPct = Math.max(2, Math.min(98, Math.round(((clientY - r.top) / Math.max(r.height, 1)) * 10000) / 100));
        return {
          anchorId: desc.anchorId,
          anchorLabel: desc.anchorLabel,
          xPct,
          yPct,
        };
      }
      const docW = Math.max(document.documentElement.scrollWidth, window.innerWidth, 1);
      const docH = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, 1);
      const xPct = Math.max(2, Math.min(98, Math.round(((clientX + window.scrollX) / docW) * 10000) / 100));
      const yPct = Math.max(1, Math.min(99, Math.round(((clientY + window.scrollY) / docH) * 10000) / 100));
      return {
        anchorId: null,
        anchorLabel: desc.anchorLabel,
        xPct,
        yPct,
      };
    }

    /* ---- Zero-DOM-mutation text-quote highlighting via CSS Custom Highlight API ---- */
    function findQuoteRange(rootEl, quote) {
      if (!rootEl || !quote) return null;
      const needle = quote.replace(/\s+/g, " ").trim().toLowerCase();
      if (needle.length < 2) return null;
      const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT);
      const chars = [];
      let prevWasSpace = true;
      let node;
      while ((node = walker.nextNode())) {
        if (isIgnoredElement(node.parentElement)) continue;
        const val = node.nodeValue || "";
        for (let i = 0; i < val.length; i += 1) {
          const ch = val[i];
          if (/\s/.test(ch)) {
            if (!prevWasSpace) {
              chars.push({ ch: " ", node, offset: i });
              prevWasSpace = true;
            }
          } else {
            chars.push({ ch: ch.toLowerCase(), node, offset: i });
            prevWasSpace = false;
          }
        }
      }
      if (!chars.length) return null;
      const hay = chars.map((c) => c.ch).join("");
      const idx = hay.indexOf(needle);
      if (idx === -1) return null;
      const start = chars[idx];
      const end = chars[idx + needle.length - 1];
      if (!start || !end) return null;
      try {
        const range = document.createRange();
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset + 1);
        return range;
      } catch {
        return null;
      }
    }

    function renderQuoteHighlights() {
      if (typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights) {
        return;
      }
      CSS.highlights.delete("artie-comment-quote");
      CSS.highlights.delete("artie-comment-quote-active");
      if (!state.showMarkers) return;

      const normalRanges = [];
      const activeRanges = [];
      for (const c of state.comments) {
        if (c.resolved || !c.quote) continue;
        const root = c.anchorId ? findAnchorElement(c.anchorId, c.anchorLabel) : document.body;
        if (!root) continue;
        const range = findQuoteRange(root, c.quote);
        if (!range) continue;
        if (state.activePopover?.mode === "view" && state.activePopover.commentId === c.id) {
          activeRanges.push(range);
        } else {
          normalRanges.push(range);
        }
      }
      if (state.activePopover?.mode === "new" && state.activePopover.quote) {
        const root = state.activePopover.anchorId
          ? findAnchorElement(state.activePopover.anchorId, state.activePopover.anchorLabel)
          : document.body;
        const draftRange = findQuoteRange(root || document.body, state.activePopover.quote);
        if (draftRange) activeRanges.push(draftRange);
      }

      if (normalRanges.length) {
        CSS.highlights.set("artie-comment-quote", new Highlight(...normalRanges));
      }
      if (activeRanges.length) {
        CSS.highlights.set("artie-comment-quote-active", new Highlight(...activeRanges));
      }
    }

    /* ---- Light-DOM styles & single overlay for markers + calm hover highlight ---- */
    const lightStyle = document.createElement("style");
    lightStyle.id = "artie-comments-light-style";
    lightStyle.textContent = `
      html.acw-comment-mode, html.acw-comment-mode * {
        cursor: url("data:image/svg+xml,${PIN_CURSOR_SVG}") 4 21, crosshair !important;
      }
      html.acw-dragging-marker, html.acw-dragging-marker * {
        cursor: grabbing !important;
        user-select: none !important;
      }
      ::highlight(artie-comment-quote) {
        background-color: rgba(250, 204, 21, 0.28);
        color: inherit;
      }
      ::highlight(artie-comment-quote-active) {
        background-color: rgba(250, 204, 21, 0.56);
        color: inherit;
      }
      .acw-highlight-anchor {
        outline: 2px solid rgba(37, 99, 235, 0.72) !important;
        outline-offset: 2px !important;
        transition: outline-color 0.25s ease;
      }
      .acw-page-overlay {
        position: absolute;
        top: 0;
        left: 0;
        width: 100%;
        pointer-events: none;
        z-index: 9000;
      }
      .acw-hover-box {
        position: absolute;
        border: 1.5px solid rgba(37, 99, 235, 0.52);
        background: rgba(37, 99, 235, 0.045);
        box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.08);
        border-radius: 7px;
        pointer-events: none;
        z-index: 9005;
        display: none;
        box-sizing: border-box;
        transition: left 0.06s ease-out, top 0.06s ease-out, width 0.06s ease-out, height 0.06s ease-out;
      }
      .acw-marker {
        position: absolute;
        width: 26px;
        height: 26px;
        border-radius: 50% 50% 50% 4px;
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 11px;
        font-weight: 700;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 2px solid #fff;
        box-shadow: 0 3px 10px rgba(15, 23, 42, 0.26);
        cursor: pointer !important;
        z-index: 9010;
        padding: 0;
        margin: 0;
        line-height: 1;
        pointer-events: auto;
        touch-action: none;
        transform: translate(calc(-4px + var(--acw-offset-x, 0px)), -24px);
        transition: transform 0.12s ease, box-shadow 0.12s ease, opacity 0.12s ease;
      }
      .acw-marker.acw-movable { cursor: grab !important; }
      .acw-marker.acw-draft {
        background: #2563eb;
        pointer-events: none !important;
        box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.24), 0 4px 12px rgba(15, 23, 42, 0.28);
        z-index: 9022;
      }
      .acw-marker.acw-dragging {
        pointer-events: none !important;
        transition: none !important;
        transform: translate(-4px, -26px) scale(1.14);
        box-shadow: 0 8px 20px rgba(15, 23, 42, 0.34);
        z-index: 9030;
      }
      .acw-marker:hover {
        transform: translate(calc(-4px + var(--acw-offset-x, 0px)), -26px) scale(1.1);
        z-index: 9020;
      }
      .acw-marker.acw-resolved {
        opacity: 0.45;
        filter: grayscale(0.55);
      }
      .acw-marker.acw-active {
        box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.36), 0 4px 14px rgba(15, 23, 42, 0.34);
        z-index: 9025;
      }
    `;
    document.head.appendChild(lightStyle);

    const pageOverlay = document.createElement("div");
    pageOverlay.className = "acw-page-overlay";
    pageOverlay.setAttribute("aria-hidden", "true");
    document.body.appendChild(pageOverlay);

    const hoverBox = document.createElement("div");
    hoverBox.className = "acw-hover-box";
    pageOverlay.appendChild(hoverBox);

    function showHoverForElement(el) {
      if (!el) {
        hoverBox.style.display = "none";
        setHoveredLabel(null);
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) {
        hoverBox.style.display = "none";
        setHoveredLabel(null);
        return;
      }
      const pad = 2;
      hoverBox.style.left = `${r.left + window.scrollX - pad}px`;
      hoverBox.style.top = `${r.top + window.scrollY - pad}px`;
      hoverBox.style.width = `${r.width + pad * 2}px`;
      hoverBox.style.height = `${r.height + pad * 2}px`;
      hoverBox.style.display = "block";
      setHoveredLabel(summarizeElement(el));
    }

    function hideHoverBox() {
      hoverBox.style.display = "none";
      setHoveredLabel(null);
    }

    /* ---- Shadow DOM host for dock, mode strip, selection pill, popover, drawer, toast ---- */
    const host = document.createElement("div");
    host.id = "artie-comments-root";
    host.style.cssText = "position: fixed; z-index: 2147483000; inset: 0; pointer-events: none;";
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });

    shadow.innerHTML = `
      <style>
        :host {
          all: initial;
          --bg: #ffffff;
          --bg-subtle: #f8fafc;
          --bg-hover: #f1f5f9;
          --ink: #0f172a;
          --muted: #64748b;
          --line: #e2e8f0;
          --line-strong: #cbd5e1;
          --accent: #2563eb;
          --accent-hover: #1d4ed8;
          --accent-soft: #eff6ff;
          --danger: #dc2626;
          --danger-soft: #fef2f2;
          --quote-bg: #fffbeb;
          --quote-border: #f59e0b;
          --quote-ink: #78350f;
          --ok: #16a34a;
          --warn: #d97706;
          --shadow: 0 12px 32px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(15, 23, 42, 0.08);
          --shadow-sm: 0 4px 16px rgba(15, 23, 42, 0.11);
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
          color: var(--ink);
          line-height: 1.45;
          font-size: 13px;
          box-sizing: border-box;
          -webkit-font-smoothing: antialiased;
        }
        *, *::before, *::after { box-sizing: border-box; }
        .dock, .mode-strip, .sel-pill, .popover, .drawer, .toast {
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
          color: var(--ink);
          line-height: 1.45;
          font-size: 13px;
        }
        button, input, textarea { font: inherit; color: inherit; }

        /* Floating bottom-right dock */
        .dock {
          position: fixed;
          right: 18px;
          bottom: 18px;
          z-index: 15;
          pointer-events: auto;
          display: flex;
          align-items: center;
          gap: 3px;
          background: rgba(255, 255, 255, 0.96);
          backdrop-filter: blur(12px);
          border: 1px solid var(--line-strong);
          border-radius: 999px;
          padding: 4px 5px;
          box-shadow: var(--shadow-sm);
        }
        .dock-btn {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 32px;
          padding: 0 11px;
          border-radius: 999px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--ink);
          font-size: 12.5px;
          font-weight: 600;
          cursor: pointer;
          white-space: nowrap;
          outline: none;
          transition: background 0.12s ease, color 0.12s ease;
        }
        .dock-btn:hover { background: var(--bg-hover); }
        .dock-btn:focus-visible { box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.35); }
        .dock-btn.active {
          background: var(--ink);
          color: #fff;
        }
        .dock-btn.active:hover { background: #1e293b; }
        .dock-btn.icon-only {
          width: 32px;
          padding: 0;
          justify-content: center;
          color: var(--muted);
        }
        .dock-btn.icon-only.is-on { color: var(--ink); }
        .dock-sep {
          width: 1px;
          height: 18px;
          background: var(--line);
          margin: 0 2px;
        }
        .badge {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-width: 19px;
          height: 19px;
          padding: 0 6px;
          border-radius: 999px;
          background: var(--bg-hover);
          color: var(--ink);
          font-size: 11px;
          font-weight: 700;
        }
        .dock-btn.active .badge {
          background: rgba(255, 255, 255, 0.2);
          color: #fff;
        }
        .sync-btn {
          width: 26px;
          height: 26px;
          border-radius: 999px;
          border: none;
          background: transparent;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          cursor: pointer;
          padding: 0;
        }
        .sync-btn:hover { background: var(--bg-hover); }
        .sync-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: var(--ok);
          display: block;
        }
        .sync-dot.saving { background: var(--warn); }
        .sync-dot.err { background: var(--danger); }

        /* Compact bottom-anchored mode strip (never blocks page headings or topbars) */
        .mode-strip {
          position: fixed;
          right: 18px;
          bottom: 64px;
          z-index: 22;
          pointer-events: auto;
          display: none;
          align-items: center;
          gap: 8px;
          max-width: min(460px, calc(100vw - 36px));
          background: #0f172a;
          color: #f8fafc;
          padding: 7px 10px 7px 13px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 500;
          box-shadow: var(--shadow);
        }
        .mode-strip.open { display: flex; }
        .mode-target {
          color: #93c5fd;
          font-weight: 600;
          max-width: 210px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mode-cancel {
          background: rgba(255, 255, 255, 0.14);
          border: none;
          color: #fff;
          padding: 2px 8px;
          border-radius: 999px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          flex-shrink: 0;
        }
        .mode-cancel:hover { background: rgba(255, 255, 255, 0.25); }

        /* Floating text-selection Comment pill */
        .sel-pill {
          position: fixed;
          z-index: 28;
          pointer-events: auto;
          display: none;
          align-items: center;
          gap: 6px;
          height: 32px;
          padding: 0 12px;
          border-radius: 999px;
          border: 1px solid rgba(255, 255, 255, 0.14);
          background: #0f172a;
          color: #fff;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          box-shadow: 0 8px 22px rgba(15, 23, 42, 0.28);
          transform: translateX(-50%);
          transition: transform 0.1s ease, background 0.12s ease;
        }
        .sel-pill:hover { background: #1e293b; transform: translateX(-50%) translateY(-1px); }
        .sel-pill.open { display: inline-flex; }

        /* Popover */
        .popover {
          position: fixed;
          z-index: 25;
          width: 348px;
          max-width: calc(100vw - 24px);
          max-height: calc(100vh - 96px);
          overflow-y: auto;
          background: var(--bg);
          border: 1px solid var(--line-strong);
          border-radius: 14px;
          box-shadow: var(--shadow);
          padding: 13px;
          pointer-events: auto;
          display: none;
          flex-direction: column;
          gap: 9px;
        }
        .popover.open { display: flex; }
        .pop-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          cursor: grab;
          user-select: none;
        }
        .pop-head.dragging { cursor: grabbing; }
        .grip {
          color: #cbd5e1;
          display: inline-flex;
          align-items: center;
          flex-shrink: 0;
          transition: color 0.12s ease;
        }
        .pop-head:hover .grip { color: var(--muted); }
        .pop-meta {
          display: flex;
          align-items: center;
          gap: 6px;
          min-width: 0;
          flex-wrap: wrap;
        }
        .pop-title {
          font-size: 13px;
          font-weight: 700;
          color: var(--ink);
        }
        .avatar {
          width: 24px;
          height: 24px;
          border-radius: 50%;
          color: #fff;
          font-size: 10.5px;
          font-weight: 700;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }
        .avatar.sm { width: 20px; height: 20px; font-size: 9.5px; }
        .author-name {
          font-weight: 600;
          font-size: 12.5px;
          color: var(--ink);
        }
        .ts {
          font-size: 11.5px;
          color: var(--muted);
        }
        .edited-tag {
          font-size: 11px;
          color: var(--muted);
          font-style: italic;
        }
        .pop-context {
          display: flex;
          align-items: center;
          gap: 5px;
          font-size: 11.5px;
          color: var(--muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .pop-context-dot {
          width: 6px;
          height: 6px;
          border-radius: 50%;
          background: var(--line-strong);
          flex-shrink: 0;
        }
        .pop-quote {
          border-left: 2.5px solid var(--quote-border);
          background: var(--quote-bg);
          color: var(--quote-ink);
          padding: 5px 9px;
          border-radius: 0 7px 7px 0;
          font-size: 12px;
          line-height: 1.4;
          display: -webkit-box;
          -webkit-line-clamp: 3;
          -webkit-box-orient: vertical;
          overflow: hidden;
          word-break: break-word;
        }
        .pop-msg {
          font-size: 13.5px;
          color: var(--ink);
          white-space: pre-wrap;
          word-break: break-word;
          line-height: 1.5;
        }
        .pop-msg.resolved-text { color: var(--muted); }
        .resolved-pill {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font-size: 11px;
          font-weight: 600;
          color: #15803d;
          background: #f0fdf4;
          border: 1px solid #bbf7d0;
          border-radius: 999px;
          padding: 2px 8px;
          width: fit-content;
        }
        .pop-tools {
          display: flex;
          align-items: center;
          gap: 3px;
          flex-shrink: 0;
        }
        .icon-btn {
          height: 26px;
          padding: 0 7px;
          border-radius: 7px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--muted);
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 4px;
        }
        .icon-btn:hover { background: var(--bg-hover); color: var(--ink); }
        .text-btn {
          background: none;
          border: none;
          padding: 0;
          font-size: 11.5px;
          font-weight: 500;
          color: var(--muted);
          cursor: pointer;
        }
        .text-btn:hover { color: var(--ink); text-decoration: underline; }
        .text-btn.accent { color: var(--accent); font-weight: 600; }
        .text-btn.danger:hover { color: var(--danger); }

        .btn {
          height: 30px;
          padding: 0 12px;
          border-radius: 8px;
          border: 1px solid var(--line-strong);
          background: var(--bg);
          color: var(--ink);
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          gap: 5px;
        }
        .btn:hover { background: var(--bg-hover); }
        .btn:disabled { opacity: 0.55; cursor: not-allowed; }
        .btn.primary {
          background: var(--ink);
          border-color: var(--ink);
          color: #fff;
        }
        .btn.primary:hover:not(:disabled) { background: #1e293b; }
        .btn.danger {
          background: var(--danger);
          border-color: var(--danger);
          color: #fff;
        }
        .btn.sm { height: 25px; padding: 0 9px; font-size: 11.5px; }

        .form {
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .input, .textarea {
          width: 100%;
          border: 1px solid var(--line-strong);
          border-radius: 8px;
          padding: 7px 9px;
          font-size: 12.5px;
          background: var(--bg);
          color: var(--ink);
          outline: none;
        }
        .input:focus, .textarea:focus {
          border-color: var(--accent);
          box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.14);
        }
        .textarea { resize: vertical; min-height: 66px; line-height: 1.45; }
        .form-foot {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          flex-wrap: wrap;
        }
        .who-chip {
          font-size: 11.5px;
          color: var(--muted);
          display: inline-flex;
          align-items: center;
          gap: 5px;
          min-width: 0;
        }
        .who-chip strong { color: var(--ink); font-weight: 600; }
        .inline-confirm {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          padding: 7px 9px;
          border-radius: 8px;
          background: var(--danger-soft);
          border: 1px solid #fecaca;
          font-size: 12px;
          color: #991b1b;
        }
        .inline-actions { display: flex; align-items: center; gap: 6px; }
        .row-actions {
          display: flex;
          align-items: center;
          gap: 12px;
          margin-top: -2px;
        }

        /* Emoji reactions */
        .reactions-wrap {
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .reactions-wrap.compact {
          margin-top: 2px;
        }
        .reactions-bar {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 5px;
        }
        .reaction-pill {
          height: 24px;
          padding: 0 7px;
          border-radius: 999px;
          border: 1px solid var(--line-strong);
          background: var(--bg-subtle);
          color: var(--ink);
          font-size: 12px;
          font-weight: 600;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 4px;
          transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
        }
        .reaction-pill:hover:not(:disabled) {
          background: var(--bg-hover);
          border-color: var(--ink);
        }
        .reaction-pill.reacted {
          background: var(--accent-soft);
          border-color: rgba(37, 99, 235, 0.35);
          color: var(--accent);
        }
        .reaction-pill.reacted:hover:not(:disabled) {
          border-color: var(--accent);
        }
        .reaction-pill:disabled { opacity: 0.55; cursor: wait; }
        .reaction-emoji { font-size: 13px; line-height: 1; }
        .reaction-custom-img {
          width: 15px;
          height: 15px;
          object-fit: contain;
          display: inline-block;
          vertical-align: middle;
        }
        .reaction-custom-img.lg { width: 18px; height: 18px; }
        .reaction-shortcode {
          font-size: 10.5px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          color: inherit;
        }
        .reaction-count { font-size: 11px; font-variant-numeric: tabular-nums; }
        .reaction-add-btn {
          height: 24px;
          padding: 0 7px;
          border-radius: 999px;
          border: 1px dashed var(--line-strong);
          background: transparent;
          color: var(--muted);
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 2px;
          transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
        }
        .reaction-add-btn:hover,
        .reaction-add-btn.active {
          border-style: solid;
          border-color: var(--ink);
          background: var(--bg-hover);
          color: var(--ink);
        }
        .reaction-plus { font-size: 11px; line-height: 1; }
        .reaction-picker {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 6px;
          border-radius: 10px;
          background: var(--bg);
          border: 1px solid var(--line-strong);
          box-shadow: var(--shadow-sm);
          width: 100%;
        }
        .reaction-quick-row,
        .reaction-grid {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 2px;
        }
        .reaction-results {
          display: flex;
          flex-direction: column;
          gap: 4px;
          max-height: 92px;
          overflow-y: auto;
          padding-top: 2px;
          border-top: 1px solid var(--line);
        }
        .reaction-section-label {
          font-size: 10px;
          font-weight: 600;
          text-transform: uppercase;
          letter-spacing: 0.04em;
          color: var(--muted);
          padding: 0 3px;
        }
        .reaction-search {
          width: 100%;
          height: 26px;
          padding: 0 8px;
          border-radius: 7px;
          border: 1px solid var(--line-strong);
          background: var(--bg-subtle);
          color: var(--ink);
          font-size: 11.5px;
          outline: none;
        }
        .reaction-search:focus {
          background: var(--bg);
          border-color: var(--accent);
          box-shadow: 0 0 0 2px rgba(37, 99, 235, 0.12);
        }
        .reaction-empty {
          font-size: 11px;
          color: var(--muted);
          padding: 2px 3px;
        }
        .reaction-choice {
          width: 28px;
          height: 28px;
          border-radius: 7px;
          border: 1px solid transparent;
          background: transparent;
          font-size: 15px;
          line-height: 1;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          transition: background 0.1s ease, transform 0.1s ease, border-color 0.1s ease;
        }
        .reaction-choice:hover {
          background: var(--bg-hover);
          transform: scale(1.12);
        }
        .reaction-choice.picked {
          background: var(--accent-soft);
          border-color: rgba(37, 99, 235, 0.35);
        }
        .reply-react-btn {
          width: 22px;
          height: 22px;
          padding: 0;
          border-radius: 6px;
          border: 1px solid transparent;
          background: transparent;
          color: var(--muted);
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          justify-content: center;
        }
        .reply-react-btn:hover,
        .reply-react-btn.active {
          background: var(--bg-hover);
          color: var(--ink);
        }
        .d-reactions {
          display: flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 4px;
          margin-top: 2px;
        }
        .d-reaction-pill {
          display: inline-flex;
          align-items: center;
          gap: 3px;
          padding: 1px 6px;
          border-radius: 999px;
          border: 1px solid var(--line);
          background: var(--bg-subtle);
          font-size: 11px;
          font-weight: 600;
          color: var(--muted);
        }
        .d-reaction-pill.reacted {
          background: var(--accent-soft);
          border-color: rgba(37, 99, 235, 0.3);
          color: var(--accent);
        }

        /* Replies */
        .replies {
          border-top: 1px solid var(--line);
          padding-top: 9px;
          display: flex;
          flex-direction: column;
          gap: 8px;
        }
        .reply-item {
          display: flex;
          flex-direction: column;
          gap: 4px;
          padding: 7px 9px;
          border-radius: 9px;
          background: var(--bg-subtle);
          border: 1px solid var(--line);
        }
        .reply-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 6px;
        }
        .reply-body {
          font-size: 12.5px;
          white-space: pre-wrap;
          word-break: break-word;
          color: var(--ink);
        }

        /* Slide-out Drawer */
        .drawer {
          position: fixed;
          top: 0;
          right: 0;
          bottom: 0;
          z-index: 18;
          width: 370px;
          max-width: 94vw;
          background: var(--bg);
          border-left: 1px solid var(--line-strong);
          box-shadow: -10px 0 32px rgba(15, 23, 42, 0.14);
          pointer-events: auto;
          display: flex;
          flex-direction: column;
          transform: translateX(100%);
          transition: transform 0.18s ease;
        }
        .drawer.open { transform: translateX(0); }
        .drawer-head {
          padding: 13px 14px 10px;
          border-bottom: 1px solid var(--line);
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .drawer-top {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .drawer-title { font-size: 14px; font-weight: 700; }
        .drawer-tabs {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .tab-group { display: flex; gap: 6px; }
        .tab-btn {
          height: 27px;
          padding: 0 10px;
          border-radius: 999px;
          border: 1px solid var(--line-strong);
          background: var(--bg);
          color: var(--muted);
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
        }
        .tab-btn.active {
          background: var(--ink);
          border-color: var(--ink);
          color: #fff;
        }
        .drawer-identity {
          display: flex;
          flex-direction: column;
          gap: 6px;
          padding: 8px 14px;
          background: var(--bg-subtle);
          border-bottom: 1px solid var(--line);
          font-size: 12px;
          color: var(--muted);
        }
        .drawer-id-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          width: 100%;
        }
        .avatar-img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
          border-radius: inherit;
        }
        .slack-link {
          display: inline-flex;
          align-items: center;
          gap: 6px;
          height: 27px;
          padding: 0 10px;
          border-radius: 8px;
          border: 1px solid var(--line-strong);
          background: var(--bg);
          color: var(--ink);
          font-size: 12px;
          font-weight: 600;
          text-decoration: none;
          cursor: pointer;
          transition: background 0.12s ease, border-color 0.12s ease;
        }
        .slack-link:hover {
          background: var(--bg-subtle);
          border-color: var(--ink);
        }
        .slack-link.inline {
          height: auto;
          padding: 0;
          border: 0;
          background: transparent;
          color: var(--accent);
          font-weight: 500;
          font-size: 11.5px;
        }
        .slack-link.inline:hover { text-decoration: underline; background: transparent; }
        .notify-pill {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          height: 24px;
          padding: 0 9px;
          border-radius: 999px;
          border: 1px solid var(--line-strong);
          background: var(--bg);
          color: var(--muted);
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
        }
        .notify-pill:hover { border-color: var(--ink); color: var(--ink); }
        .notify-pill.on {
          background: var(--accent-soft);
          border-color: rgba(37, 99, 235, 0.3);
          color: var(--accent);
        }
        .notify-pill:disabled { opacity: 0.6; cursor: default; }
        .page-author-note {
          font-size: 11.5px;
          color: var(--muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          min-width: 0;
        }
        .drawer-list {
          flex: 1;
          overflow-y: auto;
          padding: 12px;
          display: flex;
          flex-direction: column;
          gap: 9px;
        }
        .drawer-empty {
          padding: 24px 10px;
          text-align: center;
          color: var(--muted);
          font-size: 12.5px;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 10px;
        }
        .d-item {
          border: 1px solid var(--line);
          border-radius: 11px;
          padding: 10px 11px;
          cursor: pointer;
          display: flex;
          flex-direction: column;
          gap: 5px;
          background: var(--bg);
          transition: border-color 0.12s ease, background 0.12s ease;
        }
        .d-item:hover { border-color: var(--line-strong); background: var(--bg-subtle); }
        .d-item.resolved { opacity: 0.65; }
        .d-anchor {
          font-size: 11.5px;
          font-weight: 500;
          color: var(--muted);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .d-quote {
          border-left: 2px solid var(--quote-border);
          background: var(--quote-bg);
          color: var(--quote-ink);
          padding: 3px 7px;
          border-radius: 0 5px 5px 0;
          font-size: 11.5px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .d-text {
          font-size: 12.5px;
          color: var(--ink);
          display: -webkit-box;
          -webkit-line-clamp: 3;
          -webkit-box-orient: vertical;
          overflow: hidden;
          white-space: pre-wrap;
        }
        .drawer-foot {
          padding: 10px 12px;
          border-top: 1px solid var(--line);
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          background: var(--bg-subtle);
        }

        /* Toast */
        .toast {
          position: fixed;
          bottom: 66px;
          left: 50%;
          transform: translateX(-50%) translateY(6px);
          z-index: 40;
          background: #0f172a;
          color: #fff;
          padding: 7px 14px;
          border-radius: 999px;
          font-size: 12px;
          font-weight: 500;
          box-shadow: var(--shadow-sm);
          opacity: 0;
          transition: opacity 0.15s ease, transform 0.15s ease;
          pointer-events: none;
        }
        .toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }

        @media (max-width: 600px) {
          .dock { right: 10px; bottom: 10px; }
          .mode-strip { right: 10px; bottom: 56px; }
          .dock-btn { padding: 0 9px; font-size: 12px; }
        }
      </style>

      <div class="mode-strip" id="modeStrip" role="status">
        <span id="modeStripText">Click any element to comment</span>
        <span class="mode-target" id="modeStripTarget" style="display:none"></span>
        <button type="button" class="mode-cancel" id="modeCancel">Esc</button>
      </div>

      <button type="button" class="sel-pill" id="selPill" aria-label="Comment on highlighted text">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        <span>Comment</span>
      </button>

      <div class="dock" id="dock" role="toolbar" aria-label="Page comments">
        <button type="button" class="dock-btn" id="modeBtn" title="Add a comment (shortcut: C) — or highlight any text">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><line x1="12" y1="8" x2="12" y2="14"/><line x1="9" y1="11" x2="15" y2="11"/></svg>
          <span>Comment</span>
        </button>
        <div class="dock-sep"></div>
        <button type="button" class="dock-btn" id="drawerBtn" title="Open comments sidebar">
          <span>Comments</span>
          <span class="badge" id="openCountBadge">0</span>
        </button>
        <button type="button" class="dock-btn icon-only is-on" id="markersBtn" title="Hide comment markers on page" aria-pressed="true">
          <svg id="markersEyeIcon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
        <button type="button" class="sync-btn" id="syncBtn" title="Synced (click to refresh)">
          <span class="sync-dot" id="syncDot"></span>
        </button>
      </div>

      <div class="popover" id="popover" role="dialog" aria-label="Comment"></div>

      <aside class="drawer" id="drawer" aria-label="Comments list">
        <div class="drawer-head">
          <div class="drawer-top">
            <span class="drawer-title">Comments</span>
            <button type="button" class="icon-btn" id="closeDrawerBtn" aria-label="Close comments">✕</button>
          </div>
          <div class="drawer-tabs">
            <div class="tab-group">
              <button type="button" class="tab-btn active" data-tab="open" id="tabOpen">Open (0)</button>
              <button type="button" class="tab-btn" data-tab="resolved" id="tabResolved">Resolved (0)</button>
            </div>
            <button type="button" class="btn sm primary" id="drawerAddBtn">+ Add</button>
          </div>
        </div>
        <div class="drawer-identity" id="drawerIdentity"></div>
        <div class="drawer-list" id="drawerList"></div>
        <div class="drawer-foot">
          <span class="ts" id="drawerSyncText">Synced</span>
          <button type="button" class="text-btn accent" id="drawerPageNoteBtn">+ General page comment</button>
        </div>
      </aside>

      <div class="toast" id="toast" role="status" aria-live="polite"></div>
    `;

    const $ = (id) => shadow.getElementById(id);

    const GRIP_SVG =
      '<span class="grip" title="Drag to move box"><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><circle cx="2.5" cy="2.5" r="1.1"/><circle cx="7.5" cy="2.5" r="1.1"/><circle cx="2.5" cy="7" r="1.1"/><circle cx="7.5" cy="7" r="1.1"/><circle cx="2.5" cy="11.5" r="1.1"/><circle cx="7.5" cy="11.5" r="1.1"/></svg></span>';

    let toastTimer = null;
    function showToast(msg) {
      const el = $("toast");
      el.textContent = msg;
      el.classList.add("show");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
    }

    function setHoveredLabel(label) {
      state.hoveredLabel = label || null;
      const targetEl = $("modeStripTarget");
      if (!targetEl) return;
      if (state.hoveredLabel && (state.commentMode || state.movingCommentId)) {
        targetEl.textContent = `· ${state.hoveredLabel}`;
        targetEl.style.display = "inline";
      } else {
        targetEl.textContent = "";
        targetEl.style.display = "none";
      }
    }

    function setSync(status, label) {
      state.syncStatus = status;
      state.syncLabel = label;
      const dot = $("syncDot");
      dot.className = "sync-dot" + (status === "saving" ? " saving" : status === "err" ? " err" : "");
      $("syncBtn").title = `${label} (click to refresh)`;
      $("drawerSyncText").textContent = label;
    }

    function emitChange() {
      const openCount = state.comments.filter((c) => !c.resolved).length;
      const totalCount = state.comments.length;
      const anchorCounts = {};
      for (const c of state.comments) {
        if (!c.anchorId) continue;
        anchorCounts[c.anchorId] = (anchorCounts[c.anchorId] || 0) + 1;
      }
      $("openCountBadge").textContent = String(openCount);
      $("tabOpen").textContent = `Open (${openCount})`;
      $("tabResolved").textContent = `Resolved (${totalCount - openCount})`;
      window.dispatchEvent(
        new CustomEvent("comments:change", {
          detail: {
            page: PAGE_SLUG,
            comments: state.comments.slice(),
            openCount,
            totalCount,
            anchorCounts,
          },
        }),
      );
    }

    /* ---- Auth & notification preferences ---- */
    function applyMetaFromResponse(data) {
      if (!data || typeof data !== "object") return;
      if (Array.isArray(data.pageAuthors)) state.pageAuthors = data.pageAuthors;
      if ("subscription" in data) state.subscription = data.subscription || null;
      if (data.auth && typeof data.auth === "object") {
        state.auth = {
          enabled: Boolean(data.auth.enabled),
          provider: data.auth.provider || null,
          providerLabel: data.auth.providerLabel || (data.auth.provider === "slack" ? "Slack" : null),
          required: Boolean(data.auth.required),
          loginUrl: data.auth.loginUrl || null,
          logoutUrl: data.auth.logoutUrl || null,
        };
      }
      if ("user" in data) {
        state.user = data.user && typeof data.user === "object" ? data.user : null;
      }
      if (data.notifications && typeof data.notifications === "object") {
        state.notifications = {
          enabled: Boolean(data.notifications.enabled),
          channels: Array.isArray(data.notifications.channels) ? data.notifications.channels : [],
        };
      }
    }

    async function signOut() {
      try {
        const res = await fetch(safeAuthUrl(state.auth.logoutUrl, "/api/auth/logout"), {
          method: "POST",
          credentials: "same-origin",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        state.user = null;
        state.subscription = null;
        state.etag = null;
        renderDrawerIdentity();
        renderMarkers();
        if (state.activePopover?.mode === "new") renderNewPopover();
        if (state.activePopover?.mode === "view") {
          renderViewPopover(state.activePopover.commentId, false);
        }
        showToast("Signed out");
        loadComments(true);
      } catch {
        showToast("Could not sign out");
      }
    }

    async function toggleSubscription(btn) {
      if (!state.user) return;
      const nextWatching = !(state.subscription?.watching);
      if (btn) btn.disabled = true;
      try {
        await mutateComments({ action: "subscribe", watching: nextWatching });
        showToast(
          nextWatching
            ? "Notifications enabled for this page"
            : "Muted notifications for this page",
        );
      } catch (err) {
        showToast(err.message || "Could not update notification preference");
      } finally {
        renderDrawerIdentity();
      }
    }

    /* ---- API persistence ---- */
    async function loadComments(quiet = false) {
      if (state.loadController) {
        state.loadController.abort();
      }
      const controller = new AbortController();
      state.loadController = controller;
      const mySeq = ++state.syncSeq;

      try {
        if (!quiet) setSync("saving", "Loading...");
        const headers = {};
        if (state.etag) headers["If-None-Match"] = state.etag;
        const res = await fetch(`${API_URL}?page=${encodeURIComponent(PAGE_SLUG)}`, {
          cache: "no-store",
          credentials: "same-origin",
          headers,
          signal: controller.signal,
        });
        if (mySeq !== state.syncSeq) return;
        if (res.status === 304) {
          setSync("ok", "Synced");
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const newEtag = res.headers.get("etag");
        const data = await res.json();
        if (mySeq !== state.syncSeq) return;
        if (newEtag) state.etag = newEtag;
        state.comments = Array.isArray(data.comments) ? data.comments : [];
        if (!state.customEmojisLoaded && hasAnyCustomReaction(state.comments)) {
          ensureCustomEmojisLoaded();
        }
        applyMetaFromResponse(data);
        setSync("ok", "Synced");
        emitChange();
        renderMarkers();
        renderDrawer();
        if (
          state.activePopover?.mode === "view" &&
          !state.editingTarget &&
          !state.confirmDelete &&
          !state.reactionPicker
        ) {
          const exists = state.comments.some((c) => c.id === state.activePopover.commentId);
          if (exists) {
            const replyDraft = $("replyText")?.value || "";
            const replyAuthorDraft = $("replyAuthor")?.value || "";
            if (!replyDraft.trim() && !replyAuthorDraft.trim() && !state.switchingAuthor) {
              renderViewPopover(state.activePopover.commentId, false);
            }
          } else {
            closePopover();
          }
        }
        if (!state.deepLinkHandled) {
          state.deepLinkHandled = true;
          handleHashDeepLink();
        }
      } catch (err) {
        if (err?.name === "AbortError" || mySeq !== state.syncSeq) return;
        setSync("err", "Offline");
        if (!quiet) showToast("Could not load comments");
      } finally {
        if (state.loadController === controller) {
          state.loadController = null;
        }
      }
    }

    async function mutateComments(payload) {
      if (state.loadController) {
        state.loadController.abort();
        state.loadController = null;
      }
      const mySeq = ++state.syncSeq;
      setSync("saving", "Saving...");
      const res = await fetch(API_URL, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ page: PAGE_SLUG, ...payload }),
      });
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      const data = contentType.includes("application/json")
        ? await res.json().catch(() => ({}))
        : {};
      if (!res.ok || !contentType.includes("application/json")) {
        if (mySeq === state.syncSeq) setSync("err", "Save failed");
        if (res.status === 401 || res.redirected || (res.ok && !contentType.includes("application/json"))) {
          throw new Error("Session expired — refresh and sign in again to comment");
        }
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      if (mySeq === state.syncSeq) {
        const newEtag = res.headers.get("etag");
        if (newEtag) state.etag = newEtag;
        if (Array.isArray(data.comments)) state.comments = data.comments;
        applyMetaFromResponse(data);
        setSync("ok", "Synced");
        emitChange();
        renderMarkers();
        renderDrawer();
      }
      return data;
    }

    /* ---- Text-selection floating Comment pill ---- */
    function hideSelectionPill() {
      state.pendingSelection = null;
      $("selPill").classList.remove("open");
    }

    function updateSelectionPill() {
      if (
        state.commentMode ||
        state.movingCommentId ||
        state.draggingMarker?.active ||
        state.activePopover
      ) {
        hideSelectionPill();
        return;
      }
      const sel = window.getSelection?.();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        hideSelectionPill();
        return;
      }
      if (
        isIgnoredElement(sel.anchorNode) ||
        isIgnoredElement(sel.focusNode) ||
        isEditableTarget(sel.anchorNode) ||
        isEditableTarget(sel.focusNode)
      ) {
        hideSelectionPill();
        return;
      }
      const quote = normalizeSnippet(sel.toString(), 280);
      if (quote.length < 2) {
        hideSelectionPill();
        return;
      }
      const range = sel.getRangeAt(0);
      let rect = range.getBoundingClientRect();
      if ((!rect || (rect.width === 0 && rect.height === 0)) && range.getClientRects) {
        const rects = range.getClientRects();
        rect = rects.length ? rects[rects.length - 1] : null;
      }
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        hideSelectionPill();
        return;
      }
      // Skip if selection scrolled completely offscreen
      if (rect.bottom < 0 || rect.top > window.innerHeight) {
        hideSelectionPill();
        return;
      }

      state.pendingSelection = { quote, range: range.cloneRange(), rect };
      const pill = $("selPill");
      const centerX = Math.max(64, Math.min(window.innerWidth - 64, rect.left + rect.width / 2));
      const top = rect.top >= 46 ? rect.top - 40 : Math.min(window.innerHeight - 48, rect.bottom + 8);
      pill.style.left = `${Math.round(centerX)}px`;
      pill.style.top = `${Math.round(top)}px`;
      pill.classList.add("open");
    }

    function scheduleSelectionCheck() {
      clearTimeout(state.selectionTimer);
      state.selectionTimer = setTimeout(updateSelectionPill, 60);
    }

    /* ---- On-page markers + draft pin + quote highlights ---- */
    function syncOverlayHeight() {
      const h = Math.max(
        document.documentElement?.scrollHeight || 0,
        document.body?.scrollHeight || 0,
        window.innerHeight || 0,
      );
      pageOverlay.style.height = `${h}px`;
    }

    function scheduleRenderMarkers() {
      if (state.renderRaf !== null) return;
      state.renderRaf = requestAnimationFrame(() => {
        state.renderRaf = null;
        renderMarkers();
      });
    }

    function computeDocPoint(anchorId, anchorLabel, xPct, yPct) {
      const docW = Math.max(document.documentElement.scrollWidth, window.innerWidth, 1);
      const docH = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, 1);
      if (anchorId) {
        const anchorEl = findAnchorElement(anchorId, anchorLabel);
        if (!anchorEl) return null;
        const r = anchorEl.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return null;
        return {
          left: r.left + window.scrollX + (xPct / 100) * r.width,
          top: r.top + window.scrollY + (yPct / 100) * r.height,
          bucketKey: anchorEl,
        };
      }
      return {
        left: (xPct / 100) * docW,
        top: (yPct / 100) * docH,
        bucketKey: "__page__",
      };
    }

    function renderMarkers() {
      if (state.draggingMarker?.active) return;
      pageOverlay.querySelectorAll(".acw-marker").forEach((el) => el.remove());
      renderQuoteHighlights();
      if (!state.showMarkers) return;
      syncOverlayHeight();

      const hostPlacements = new Map();

      state.comments.forEach((c, idx) => {
        const num = idx + 1;
        const xPct = parsePct(c.xPct, 88);
        const yPct = parsePct(c.yPct, 8);
        const pt = computeDocPoint(c.anchorId, c.anchorLabel, xPct, yPct);
        if (!pt) return;

        const placed = hostPlacements.get(pt.bucketKey) || [];
        let stackIdx = 0;
        for (const p of placed) {
          if (Math.abs(p.x - pt.left) < 22 && Math.abs(p.y - pt.top) < 22) {
            stackIdx += 1;
          }
        }
        placed.push({ x: pt.left, y: pt.top });
        hostPlacements.set(pt.bucketKey, placed);

        const dir = pt.left < 96 ? 1 : -1;
        const offsetX = stackIdx * 28 * dir;
        const movable = isCommentAuthor(c);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          "acw-marker" +
          (c.resolved ? " acw-resolved" : "") +
          (state.activePopover?.commentId === c.id ? " acw-active" : "") +
          (movable ? " acw-movable" : "");
        btn.dataset.commentId = c.id;
        btn.style.left = `${Math.round(pt.left * 10) / 10}px`;
        btn.style.top = `${Math.round(pt.top * 10) / 10}px`;
        btn.style.background = authorColor(c.author);
        if (offsetX !== 0) btn.style.setProperty("--acw-offset-x", `${offsetX}px`);
        btn.textContent = String(num);
        const editedNote = c.editedAt ? " (edited)" : "";
        const dragHint = movable ? " · Drag to move" : "";
        btn.title = `${c.author} (${formatRelativeTime(c.createdAt)}${editedNote}): ${c.text}${dragHint}`;
        btn.setAttribute("aria-label", `Comment ${num} by ${c.author}`);

        btn.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0 || !movable || state.commentMode || state.movingCommentId) return;
          ev.stopPropagation();
          state.draggingMarker = {
            comment: c,
            el: btn,
            startX: ev.clientX,
            startY: ev.clientY,
            active: false,
          };
        });

        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (btn.dataset.acwSuppressClick === "1") {
            delete btn.dataset.acwSuppressClick;
            return;
          }
          const r = btn.getBoundingClientRect();
          openViewPopover(c.id, r.left + r.width / 2, r.top + r.height / 2);
        });
        pageOverlay.appendChild(btn);
      });

      // Render a draft pin while composing a new comment so the anchor point stays visible
      if (state.activePopover?.mode === "new") {
        const ctx = state.activePopover;
        const pt = computeDocPoint(
          ctx.anchorId,
          ctx.anchorLabel,
          parsePct(ctx.xPct, 88),
          parsePct(ctx.yPct, 8),
        );
        if (pt) {
          const draft = document.createElement("div");
          draft.className = "acw-marker acw-draft";
          draft.style.left = `${Math.round(pt.left * 10) / 10}px`;
          draft.style.top = `${Math.round(pt.top * 10) / 10}px`;
          draft.textContent = "+";
          pageOverlay.appendChild(draft);
        }
      }
    }

    async function persistCommentMove(comment, clientX, clientY, rawTarget = null) {
      const placement = computePlacementAtPoint(clientX, clientY, rawTarget);
      const author = getEffectiveAuthor();
      if (!author) {
        showToast("Set your name to move comments");
        return;
      }
      try {
        await mutateComments({
          action: "move",
          commentId: comment.id,
          author,
          anchorId: placement.anchorId,
          anchorLabel: placement.anchorLabel,
          xPct: placement.xPct,
          yPct: placement.yPct,
        });
        showToast(
          placement.anchorLabel ? `Moved to "${placement.anchorLabel}"` : "Comment moved",
        );
      } catch (err) {
        showToast(err.message || "Failed to move comment");
        renderMarkers();
      }
    }

    /* ---- Popover positioning (smart flip so it never covers the pin), dragging & rendering ---- */
    function positionPopover(anchorClientX, anchorClientY, { exact = false } = {}) {
      const pop = $("popover");
      const w = Math.min(348, window.innerWidth - 24);
      const estimatedH = Math.min(400, window.innerHeight - 96);

      let left;
      if (exact && Number.isFinite(anchorClientX)) {
        left = Math.max(12, Math.min(window.innerWidth - w - 12, anchorClientX));
      } else if (Number.isFinite(anchorClientX)) {
        const rightSpace = window.innerWidth - (anchorClientX + 30) - 12;
        if (rightSpace >= w) {
          left = anchorClientX + 30;
        } else if (anchorClientX - 28 - w >= 12) {
          left = anchorClientX - 28 - w;
        } else {
          left = Math.max(12, Math.min(window.innerWidth - w - 12, anchorClientX + 24));
        }
      } else {
        left = window.innerWidth - w - 24;
      }

      const rawY = Number.isFinite(anchorClientY) ? anchorClientY - 18 : 80;
      const top = Math.max(16, Math.min(window.innerHeight - estimatedH - 16, rawY));
      pop.style.left = `${Math.round(left)}px`;
      pop.style.top = `${Math.round(top)}px`;
      if (state.activePopover) {
        state.activePopover.popLeft = Math.round(left);
        state.activePopover.popTop = Math.round(top);
      }
    }

    function attachPopoverDrag() {
      const pop = $("popover");
      const head = pop.querySelector(".pop-head");
      if (!head) return;
      head.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0) return;
        if (ev.target.closest("button, input, textarea, a")) return;
        ev.preventDefault();
        const rect = pop.getBoundingClientRect();
        const offsetX = ev.clientX - rect.left;
        const offsetY = ev.clientY - rect.top;
        head.classList.add("dragging");

        const onMove = (moveEv) => {
          const maxLeft = Math.max(12, window.innerWidth - rect.width - 12);
          const maxTop = Math.max(12, window.innerHeight - Math.min(rect.height, 200) - 12);
          const nextLeft = Math.max(12, Math.min(maxLeft, moveEv.clientX - offsetX));
          const nextTop = Math.max(12, Math.min(maxTop, moveEv.clientY - offsetY));
          pop.style.left = `${Math.round(nextLeft)}px`;
          pop.style.top = `${Math.round(nextTop)}px`;
          if (state.activePopover) {
            state.activePopover.popLeft = Math.round(nextLeft);
            state.activePopover.popTop = Math.round(nextTop);
            state.activePopover.dragged = true;
          }
        };
        const onUp = () => {
          head.classList.remove("dragging");
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      });
    }

    function cancelFocusTimer() {
      if (state.focusTimer !== null) {
        clearTimeout(state.focusTimer);
        state.focusTimer = null;
      }
    }

    function closePopover() {
      cancelFocusTimer();
      state.popoverToken += 1;
      state.activePopover = null;
      state.editingTarget = null;
      state.confirmDelete = null;
      state.reactionPicker = null;
      state.reactionQuery = "";
      state.switchingAuthor = false;
      $("popover").classList.remove("open");
      updatePlacementUI();
      renderMarkers();
    }

    function bindCtrlEnterSubmit(textarea, form, submitBtn) {
      textarea.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault();
          if (submitBtn?.disabled) return;
          form.requestSubmit(submitBtn || undefined);
        }
      });
    }

    function openNewPopover({
      anchorId = null,
      anchorLabel = null,
      quote = null,
      xPct = 88,
      yPct = 8,
      clientX,
      clientY,
    } = {}) {
      cancelFocusTimer();
      hideSelectionPill();
      state.lastOpenNewAt = performance.now();
      state.popoverToken += 1;
      state.activePopover = {
        mode: "new",
        anchorId,
        anchorLabel,
        quote: quote || null,
        xPct,
        yPct,
        clientX,
        clientY,
      };
      state.editingTarget = null;
      state.confirmDelete = null;
      state.reactionPicker = null;
      state.reactionQuery = "";
      state.switchingAuthor = false;
      renderNewPopover();
      positionPopover(clientX, clientY);
      $("popover").classList.add("open");
      updatePlacementUI();
      renderMarkers();
    }

    function shouldShowAnchorContext(anchorLabel, quote) {
      if (!anchorLabel) return false;
      if (!quote) return true;
      const a = anchorLabel.toLowerCase();
      const q = quote.toLowerCase();
      return !a.includes(q.slice(0, Math.min(24, q.length))) && !q.includes(a.slice(0, Math.min(24, a.length)));
    }

    function renderNewPopover() {
      const ctx = state.activePopover;
      if (!ctx || ctx.mode !== "new") return;
      const pop = $("popover");
      const signedIn = Boolean(state.user?.name);
      const mustSignIn = state.auth.enabled && state.auth.required && !signedIn;
      const loginLabel = getAuthLabel();
      const showLogin = canInteractiveLogin();
      const savedName = signedIn ? state.user.name : getSavedAuthor();
      const showNameInput = !signedIn && !mustSignIn && (!savedName || state.switchingAuthor);

      let footerLeftHtml;
      if (signedIn) {
        footerLeftHtml = `<span class="who-chip">${renderAvatarHtml(state.user.name, state.user.avatar, "sm")}<span>Posting as <strong>${esc(state.user.name)}</strong></span></span>`;
      } else if (mustSignIn) {
        footerLeftHtml = showLogin
          ? `<a class="slack-link" href="${esc(buildLoginUrl())}">Sign in with ${esc(loginLabel)} to comment</a>`
          : `<span class="ts">Sign in required to comment</span>`;
      } else if (!showNameInput) {
        footerLeftHtml = `<span class="who-chip">Posting as <strong>${esc(savedName)}</strong> · <button type="button" class="text-btn accent" id="switchAuthorBtn">Switch</button>${
          showLogin
            ? ` · <a class="slack-link inline" href="${esc(buildLoginUrl())}">Sign in with ${esc(loginLabel)}</a>`
            : ""
        }</span>`;
      } else if (showLogin) {
        footerLeftHtml = `<a class="slack-link inline" href="${esc(buildLoginUrl())}">Sign in with ${esc(loginLabel)}</a>`;
      } else {
        footerLeftHtml = `<span class="ts">Saved in this browser</span>`;
      }

      pop.innerHTML = `
        <div class="pop-head">
          <div class="pop-meta">
            ${GRIP_SVG}
            <span class="pop-title">New comment</span>
          </div>
          <button type="button" class="icon-btn" id="popClose" aria-label="Close">✕</button>
        </div>
        ${
          shouldShowAnchorContext(ctx.anchorLabel, ctx.quote)
            ? `<div class="pop-context" title="${esc(ctx.anchorLabel)}"><span class="pop-context-dot"></span><span>${esc(ctx.anchorLabel)}</span></div>`
            : !ctx.quote
              ? `<div class="pop-context"><span class="pop-context-dot"></span><span>General page comment</span></div>`
              : ""
        }
        ${ctx.quote ? `<div class="pop-quote" title="${esc(ctx.quote)}">“${esc(ctx.quote)}”</div>` : ""}
        <form class="form" id="newCommentForm">
          ${
            showNameInput
              ? `<input class="input" type="text" id="popAuthor" placeholder="Your name" value="${esc(savedName)}" maxlength="60" required />`
              : ""
          }
          ${
            mustSignIn
              ? `<div class="ts" style="padding:2px 0">Sign in with ${esc(loginLabel)} so your name is verified and replies notify you.</div>`
              : `<textarea class="textarea" id="popText" rows="3" placeholder="Write a comment... (⌘/Ctrl+Enter to post)" maxlength="2000" required></textarea>`
          }
          <div class="form-foot">
            ${footerLeftHtml}
            ${mustSignIn ? "" : `<button type="submit" class="btn primary" id="popSubmitBtn">Post</button>`}
          </div>
        </form>
      `;

      attachPopoverDrag();
      $("popClose").onclick = closePopover;
      if (mustSignIn) return;
      const switchBtn = $("switchAuthorBtn");
      if (switchBtn) {
        switchBtn.onclick = () => {
          const draft = $("popText")?.value || "";
          state.switchingAuthor = true;
          renderNewPopover();
          if ($("popText")) $("popText").value = draft;
          $("popAuthor")?.focus();
          $("popAuthor")?.select();
        };
      }

      const form = $("newCommentForm");
      const textEl = $("popText");
      const submitBtn = $("popSubmitBtn");
      bindCtrlEnterSubmit(textEl, form, submitBtn);
      const focusTarget = showNameInput ? $("popAuthor") : textEl;
      setTimeout(() => focusTarget?.focus(), 10);

      form.onsubmit = async (ev) => {
        ev.preventDefault();
        if (submitBtn.disabled) return;
        const authorInput = $("popAuthor");
        const author = signedIn
          ? state.user.name
          : saveAuthor(authorInput ? authorInput.value : getSavedAuthor());
        const text = textEl.value.trim();
        if (!author) {
          showToast("Enter your name first");
          return;
        }
        if (!text) return;
        const token = state.popoverToken;
        submitBtn.disabled = true;
        submitBtn.textContent = "Saving...";
        try {
          const res = await mutateComments({
            action: "create",
            author,
            text,
            anchorId: ctx.anchorId,
            anchorLabel: ctx.anchorLabel,
            quote: ctx.quote,
            xPct: ctx.xPct,
            yPct: ctx.yPct,
          });
          setCommentMode(false);
          state.switchingAuthor = false;
          if (!state.drawerEditingAuthor) renderDrawerIdentity();
          window.getSelection?.()?.removeAllRanges?.();
          showToast("Comment posted");
          if (state.popoverToken !== token) return;
          if (res.comment?.id) {
            const keepExact = Boolean(ctx.dragged);
            openViewPopover(
              res.comment.id,
              keepExact ? ctx.popLeft : ctx.clientX,
              keepExact ? ctx.popTop : ctx.clientY,
              { exact: keepExact },
            );
          } else {
            closePopover();
          }
        } catch (err) {
          showToast(err.message || "Failed to save comment");
          if (state.popoverToken === token) {
            submitBtn.disabled = false;
            submitBtn.textContent = "Post";
          }
        }
      };
    }

    function openViewPopover(commentId, clientX, clientY, { exact = false } = {}) {
      cancelFocusTimer();
      hideSelectionPill();
      const c = state.comments.find((x) => x.id === commentId);
      if (!c) {
        closePopover();
        return;
      }
      state.popoverToken += 1;
      state.activePopover = { mode: "view", commentId, clientX, clientY };
      state.editingTarget = null;
      state.confirmDelete = null;
      state.reactionPicker = null;
      state.reactionQuery = "";
      state.switchingAuthor = false;
      renderViewPopover(commentId, true, exact);
      $("popover").classList.add("open");
      renderMarkers();
    }

    function renderViewPopover(commentId, reposition = false, exact = false) {
      const c = state.comments.find((x) => x.id === commentId);
      if (!c) {
        closePopover();
        return;
      }
      const pop = $("popover");
      const signedIn = Boolean(state.user?.name);
      const mustSignIn = state.auth.enabled && state.auth.required && !signedIn;
      const loginLabel = getAuthLabel();
      const showLogin = canInteractiveLogin();
      const savedName = signedIn ? state.user.name : getSavedAuthor();
      const canMove = isCommentAuthor(c);
      const canEditMain = canEditItem(c);
      const showReplyNameInput = !signedIn && !mustSignIn && (!savedName || state.switchingAuthor);
      const isEditingMain =
        state.editingTarget &&
        state.editingTarget.commentId === c.id &&
        !state.editingTarget.replyId;
      const isConfirmingMainDelete =
        state.confirmDelete &&
        state.confirmDelete.commentId === c.id &&
        !state.confirmDelete.replyId;

      const repliesHtml = (c.replies || [])
        .map((r) => {
          const isEditingReply =
            state.editingTarget &&
            state.editingTarget.commentId === c.id &&
            state.editingTarget.replyId === r.id;
          const isConfirmingReplyDel =
            state.confirmDelete &&
            state.confirmDelete.commentId === c.id &&
            state.confirmDelete.replyId === r.id;
          const canEditReply = canEditItem(r);
          const replyHasReactions = Array.isArray(r.reactions) && r.reactions.length > 0;
          const replyPickerOpen = isReactionPickerOpen(c.id, r.id);
          return `
            <div class="reply-item" data-reply-id="${esc(r.id)}">
              <div class="reply-head">
                <div class="pop-meta">
                  ${renderAvatarHtml(r.author, r.authorAvatar, "sm")}
                  <span class="author-name">${esc(r.author)}</span>
                  <span class="ts" title="${esc(formatFullTime(r.createdAt))}">${esc(formatRelativeTime(r.createdAt))}</span>
                  ${
                    r.editedAt
                      ? `<span class="edited-tag" title="Edited ${esc(formatFullTime(r.editedAt))}">(edited)</span>`
                      : ""
                  }
                </div>
                ${
                  !isEditingReply && !isConfirmingReplyDel
                    ? `<div class="inline-actions">
                        ${
                          !replyHasReactions && !mustSignIn
                            ? `<button type="button" class="reply-react-btn${replyPickerOpen ? " active" : ""}" data-open-picker-cid="${esc(c.id)}" data-open-picker-rid="${esc(r.id)}" title="Add reaction" aria-label="Add reaction to reply" aria-expanded="${replyPickerOpen}">${REACT_ICON_SVG}</button>`
                            : ""
                        }
                        ${canEditReply ? `<button type="button" class="text-btn" data-edit-reply="${esc(r.id)}">Edit</button>` : ""}
                        ${canEditReply ? `<button type="button" class="text-btn danger" data-del-reply="${esc(r.id)}">Delete</button>` : ""}
                      </div>`
                    : ""
                }
              </div>
              ${
                isEditingReply
                  ? `<form class="form" id="editReplyForm">
                      <textarea class="textarea" id="editReplyText" rows="2" maxlength="2000" required>${esc(r.text)}</textarea>
                      <div class="inline-actions" style="justify-content:flex-end">
                        <button type="button" class="btn sm" id="cancelEditBtn">Cancel</button>
                        <button type="submit" class="btn sm primary" id="saveEditBtn">Save</button>
                      </div>
                    </form>`
                  : `<div class="reply-body">${esc(r.text)}</div>
                     ${renderReactionsHtml(c.id, r.reactions, { replyId: r.id, alwaysShowAdd: false })}`
              }
              ${
                isConfirmingReplyDel
                  ? `<div class="inline-confirm">
                      <span>Delete this reply?</span>
                      <div class="inline-actions">
                        <button type="button" class="btn sm" id="cancelDelBtn">Cancel</button>
                        <button type="button" class="btn sm danger" id="confirmDelBtn">Delete</button>
                      </div>
                    </div>`
                  : ""
              }
            </div>
          `;
        })
        .join("");

      pop.innerHTML = `
        <div class="pop-head">
          <div class="pop-meta">
            ${GRIP_SVG}
            ${renderAvatarHtml(c.author, c.authorAvatar)}
            <span class="author-name">${esc(c.author)}</span>
            <span class="ts" title="${esc(formatFullTime(c.createdAt))}">${esc(formatRelativeTime(c.createdAt))}</span>
            ${
              c.editedAt
                ? `<span class="edited-tag" title="Edited ${esc(formatFullTime(c.editedAt))}">(edited)</span>`
                : ""
            }
          </div>
          <div class="pop-tools">
            <button type="button" class="icon-btn" id="popCopyLink" title="Copy link to comment">Link</button>
            <button type="button" class="icon-btn" id="popResolve">${c.resolved ? "Reopen" : "✓ Resolve"}</button>
            <button type="button" class="icon-btn" id="popClose" aria-label="Close">✕</button>
          </div>
        </div>
        ${
          shouldShowAnchorContext(c.anchorLabel, c.quote)
            ? `<div class="pop-context" title="${esc(c.anchorLabel)}"><span class="pop-context-dot"></span><span>${esc(c.anchorLabel)}</span></div>`
            : ""
        }
        ${c.quote ? `<div class="pop-quote" title="${esc(c.quote)}">“${esc(c.quote)}”</div>` : ""}
        ${
          c.resolved
            ? `<div class="resolved-pill" title="${c.resolvedAt ? `Resolved ${esc(formatFullTime(c.resolvedAt))}` : "Resolved"}">✓ Resolved</div>`
            : ""
        }
        ${
          isEditingMain
            ? `<form class="form" id="editMainForm">
                <textarea class="textarea" id="editMainText" rows="3" maxlength="2000" required>${esc(c.text)}</textarea>
                <div class="inline-actions" style="justify-content:flex-end">
                  <button type="button" class="btn sm" id="cancelEditBtn">Cancel</button>
                  <button type="submit" class="btn sm primary" id="saveEditBtn">Save</button>
                </div>
              </form>`
            : `<div class="pop-msg ${c.resolved ? "resolved-text" : ""}">${esc(c.text)}</div>
               ${renderReactionsHtml(c.id, c.reactions, { alwaysShowAdd: !mustSignIn })}
               ${
                 !isConfirmingMainDelete && (canEditMain || canMove)
                   ? `<div class="row-actions">
                       ${canEditMain ? `<button type="button" class="text-btn" id="editMainBtn">Edit</button>` : ""}
                       ${
                         canMove
                           ? `<button type="button" class="text-btn" id="moveMainBtn" title="Reposition this comment on the page">Move</button>`
                           : ""
                       }
                       ${canEditMain ? `<button type="button" class="text-btn danger" id="deleteMainBtn">Delete</button>` : ""}
                     </div>`
                   : ""
               }`
        }
        ${
          isConfirmingMainDelete
            ? `<div class="inline-confirm">
                <span>Delete this comment?</span>
                <div class="inline-actions">
                  <button type="button" class="btn sm" id="cancelDelBtn">Cancel</button>
                  <button type="button" class="btn sm danger" id="confirmDelBtn">Delete</button>
                </div>
              </div>`
            : ""
        }
        ${repliesHtml ? `<div class="replies">${repliesHtml}</div>` : ""}
        <form class="form" id="replyForm" style="border-top:1px solid var(--line);padding-top:9px;">
          ${
            mustSignIn
              ? `<div class="form-foot">${
                  showLogin
                    ? `<a class="slack-link" href="${esc(buildLoginUrl())}">Sign in with ${esc(loginLabel)} to reply</a>`
                    : `<span class="ts">Sign in required to reply</span>`
                }</div>`
              : `${
                  showReplyNameInput
                    ? `<input class="input" type="text" id="replyAuthor" placeholder="Your name" value="${esc(savedName)}" maxlength="60" required />`
                    : ""
                }
                <textarea class="textarea" id="replyText" rows="2" style="min-height:46px" placeholder="Reply... (⌘/Ctrl+Enter to send)" maxlength="2000" required></textarea>
                <div class="form-foot">
                  ${
                    signedIn
                      ? `<span class="who-chip">${renderAvatarHtml(state.user.name, state.user.avatar, "sm")}<span>As <strong>${esc(state.user.name)}</strong></span></span>`
                      : !showReplyNameInput
                        ? `<span class="who-chip">As <strong>${esc(savedName)}</strong> · <button type="button" class="text-btn accent" id="replySwitchBtn">Switch</button>${
                            showLogin
                              ? ` · <a class="slack-link inline" href="${esc(buildLoginUrl())}">${esc(loginLabel)}</a>`
                              : ""
                          }</span>`
                        : showLogin
                          ? `<a class="slack-link inline" href="${esc(buildLoginUrl())}">Sign in with ${esc(loginLabel)}</a>`
                          : `<span class="ts">Saved in this browser</span>`
                  }
                  <button type="submit" class="btn primary sm" id="replySubmitBtn">Reply</button>
                </div>`
          }
        </form>
      `;

      attachPopoverDrag();
      if (reposition && state.activePopover) {
        positionPopover(state.activePopover.clientX, state.activePopover.clientY, { exact });
      }

      $("popClose").onclick = closePopover;

      function rerenderPreservingReplyDraft() {
        const draftText = $("replyText")?.value || "";
        const draftAuthor = $("replyAuthor")?.value || "";
        renderViewPopover(c.id, false);
        if (draftText && $("replyText")) $("replyText").value = draftText;
        if (draftAuthor && $("replyAuthor")) $("replyAuthor").value = draftAuthor;
      }

      async function handleReactionToggle(emoji, replyId = null, triggerEl = null) {
        if (!emoji) return;
        if (mustSignIn) {
          showToast(`Sign in with ${loginLabel} to react`);
          return;
        }
        const author = signedIn
          ? state.user.name
          : saveAuthor($("replyAuthor")?.value || getSavedAuthor());
        if (!author) {
          state.reactionPicker = null;
          state.switchingAuthor = true;
          rerenderPreservingReplyDraft();
          showToast("Enter your name first to react");
          $("replyAuthor")?.focus();
          return;
        }
        const key = `${c.id}|${replyId || ""}|${emoji}`;
        if (state.pendingReactionKey === key) return;
        const token = state.popoverToken;
        state.pendingReactionKey = key;
        if (triggerEl) triggerEl.disabled = true;
        try {
          await mutateComments({
            action: "react",
            commentId: c.id,
            ...(replyId ? { replyId } : {}),
            emoji,
            ...(signedIn ? {} : { author }),
          });
          if (!signedIn) {
            state.switchingAuthor = false;
            if (!state.drawerEditingAuthor) renderDrawerIdentity();
          }
          if (state.popoverToken === token) {
            state.reactionPicker = null;
            state.reactionQuery = "";
            rerenderPreservingReplyDraft();
          }
        } catch (err) {
          showToast(err.message || "Failed to update reaction");
          if (state.popoverToken === token && triggerEl) {
            triggerEl.disabled = false;
          }
        } finally {
          if (state.pendingReactionKey === key) {
            state.pendingReactionKey = null;
          }
        }
      }

      pop.querySelectorAll("[data-open-picker-cid]").forEach((btn) => {
        btn.onclick = (ev) => {
          ev.stopPropagation();
          if (mustSignIn) {
            showToast(`Sign in with ${loginLabel} to react`);
            return;
          }
          const rid = btn.dataset.openPickerRid || null;
          const opening = !isReactionPickerOpen(c.id, rid);
          state.reactionPicker = opening ? { commentId: c.id, replyId: rid } : null;
          state.reactionQuery = "";
          if (opening) ensureCustomEmojisLoaded();
          rerenderPreservingReplyDraft();
        };
      });

      const reactionSearchInput = $("reactionSearchInput");
      if (reactionSearchInput && state.reactionPicker) {
        const pickerRid = state.reactionPicker.replyId || null;
        reactionSearchInput.addEventListener("input", () => {
          state.reactionQuery = reactionSearchInput.value;
          const pos = reactionSearchInput.selectionStart;
          rerenderPreservingReplyDraft();
          const nextInput = $("reactionSearchInput");
          if (nextInput) {
            nextInput.focus();
            if (pos !== null) nextInput.setSelectionRange(pos, pos);
          }
        });
        reactionSearchInput.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter") {
            ev.preventDefault();
            ev.stopPropagation();
            const raw = reactionSearchInput.value.trim();
            if (!raw) return;
            const { directEmoji, matches } = computeReactionSearchMatches(raw);
            const chosen = directEmoji || matches[0]?.emoji || null;
            if (chosen) {
              handleReactionToggle(chosen, pickerRid);
            } else {
              showToast("Paste any emoji or pick a match");
            }
          }
        });
      }

      pop.querySelectorAll("[data-react-emoji]").forEach((btn) => {
        btn.onclick = (ev) => {
          ev.stopPropagation();
          const rid = btn.dataset.reactRid || null;
          handleReactionToggle(btn.dataset.reactEmoji, rid, btn);
        };
      });

      pop.querySelectorAll("[data-pick-emoji]").forEach((btn) => {
        btn.onclick = (ev) => {
          ev.stopPropagation();
          const rid = btn.dataset.pickRid || null;
          handleReactionToggle(btn.dataset.pickEmoji, rid, btn);
        };
      });

      $("popCopyLink").onclick = async () => {
        const deepUrl = `${window.location.origin}${window.location.pathname}${window.location.search}#comment-${c.id}`;
        try {
          await navigator.clipboard.writeText(deepUrl);
          showToast("Comment link copied");
        } catch {
          window.location.hash = `comment-${c.id}`;
          showToast("Updated URL hash");
        }
      };

      const resolveBtn = $("popResolve");
      resolveBtn.onclick = async () => {
        if (resolveBtn.disabled) return;
        const token = state.popoverToken;
        resolveBtn.disabled = true;
        try {
          await mutateComments({ action: "resolve", commentId: c.id, resolved: !c.resolved });
          showToast(c.resolved ? "Comment reopened" : "Comment resolved");
          if (state.popoverToken === token) renderViewPopover(c.id, false);
        } catch (err) {
          showToast(err.message || "Failed to update comment");
          if (state.popoverToken === token) resolveBtn.disabled = false;
        }
      };

      const editMainBtn = $("editMainBtn");
      if (editMainBtn) {
        editMainBtn.onclick = () => {
          state.confirmDelete = null;
          state.editingTarget = { commentId: c.id };
          renderViewPopover(c.id, false);
          const ta = $("editMainText");
          if (ta) {
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }
        };
      }

      const moveMainBtn = $("moveMainBtn");
      if (moveMainBtn) {
        moveMainBtn.onclick = () => {
          startMoveMode(c.id);
        };
      }

      const deleteMainBtn = $("deleteMainBtn");
      if (deleteMainBtn) {
        deleteMainBtn.onclick = () => {
          state.editingTarget = null;
          state.confirmDelete = { commentId: c.id };
          renderViewPopover(c.id, false);
        };
      }

      pop.querySelectorAll("[data-edit-reply]").forEach((btn) => {
        btn.onclick = () => {
          state.confirmDelete = null;
          state.editingTarget = { commentId: c.id, replyId: btn.dataset.editReply };
          renderViewPopover(c.id, false);
          const ta = $("editReplyText");
          if (ta) {
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }
        };
      });

      pop.querySelectorAll("[data-del-reply]").forEach((btn) => {
        btn.onclick = () => {
          state.editingTarget = null;
          state.confirmDelete = { commentId: c.id, replyId: btn.dataset.delReply };
          renderViewPopover(c.id, false);
        };
      });

      const cancelEditBtn = $("cancelEditBtn");
      if (cancelEditBtn) {
        cancelEditBtn.onclick = () => {
          state.editingTarget = null;
          renderViewPopover(c.id, false);
        };
      }

      const editMainForm = $("editMainForm");
      if (editMainForm) {
        const ta = $("editMainText");
        const saveBtn = $("saveEditBtn");
        bindCtrlEnterSubmit(ta, editMainForm, saveBtn);
        editMainForm.onsubmit = async (ev) => {
          ev.preventDefault();
          if (saveBtn.disabled) return;
          const text = ta.value.trim();
          if (!text) return;
          const token = state.popoverToken;
          saveBtn.disabled = true;
          saveBtn.textContent = "Saving...";
          try {
            await mutateComments({ action: "edit", commentId: c.id, text });
            if (state.popoverToken !== token) return;
            state.editingTarget = null;
            showToast("Comment updated");
            renderViewPopover(c.id, false);
          } catch (err) {
            showToast(err.message || "Failed to save edit");
            if (state.popoverToken === token) {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save";
            }
          }
        };
      }

      const editReplyForm = $("editReplyForm");
      if (editReplyForm) {
        const ta = $("editReplyText");
        const saveBtn = $("saveEditBtn");
        const replyId = state.editingTarget?.replyId;
        bindCtrlEnterSubmit(ta, editReplyForm, saveBtn);
        editReplyForm.onsubmit = async (ev) => {
          ev.preventDefault();
          if (saveBtn.disabled) return;
          const text = ta.value.trim();
          if (!text || !replyId) return;
          const token = state.popoverToken;
          saveBtn.disabled = true;
          saveBtn.textContent = "Saving...";
          try {
            await mutateComments({ action: "edit", commentId: c.id, replyId, text });
            if (state.popoverToken !== token) return;
            state.editingTarget = null;
            showToast("Reply updated");
            renderViewPopover(c.id, false);
          } catch (err) {
            showToast(err.message || "Failed to save edit");
            if (state.popoverToken === token) {
              saveBtn.disabled = false;
              saveBtn.textContent = "Save";
            }
          }
        };
      }

      const cancelDelBtn = $("cancelDelBtn");
      if (cancelDelBtn) {
        cancelDelBtn.onclick = () => {
          state.confirmDelete = null;
          renderViewPopover(c.id, false);
        };
      }

      const confirmDelBtn = $("confirmDelBtn");
      if (confirmDelBtn) {
        confirmDelBtn.onclick = async () => {
          if (confirmDelBtn.disabled) return;
          const target = state.confirmDelete;
          if (!target) return;
          const token = state.popoverToken;
          confirmDelBtn.disabled = true;
          confirmDelBtn.textContent = "Deleting...";
          try {
            await mutateComments({
              action: "delete",
              commentId: target.commentId,
              ...(target.replyId ? { replyId: target.replyId } : {}),
            });
            if (state.popoverToken !== token) return;
            state.confirmDelete = null;
            if (target.replyId) {
              showToast("Reply deleted");
              renderViewPopover(c.id, false);
            } else {
              showToast("Comment deleted");
              closePopover();
            }
          } catch (err) {
            showToast(err.message || "Failed to delete");
            if (state.popoverToken === token) {
              confirmDelBtn.disabled = false;
              confirmDelBtn.textContent = "Delete";
            }
          }
        };
      }

      const replySwitchBtn = $("replySwitchBtn");
      if (replySwitchBtn) {
        replySwitchBtn.onclick = () => {
          const draft = $("replyText")?.value || "";
          state.switchingAuthor = true;
          renderViewPopover(c.id, false);
          if ($("replyText")) $("replyText").value = draft;
          $("replyAuthor")?.focus();
          $("replyAuthor")?.select();
        };
      }

      const replyForm = $("replyForm");
      const replyText = $("replyText");
      const replySubmitBtn = $("replySubmitBtn");
      if (replyForm && replyText && replySubmitBtn) {
        bindCtrlEnterSubmit(replyText, replyForm, replySubmitBtn);
        replyForm.onsubmit = async (ev) => {
          ev.preventDefault();
          if (replySubmitBtn.disabled) return;
          const authorInput = $("replyAuthor");
          const author = signedIn
            ? state.user.name
            : saveAuthor(authorInput ? authorInput.value : getSavedAuthor());
          const text = replyText.value.trim();
          if (!author) {
            showToast("Enter your name first");
            return;
          }
          if (!text) return;
          const token = state.popoverToken;
          replySubmitBtn.disabled = true;
          replySubmitBtn.textContent = "Sending...";
          try {
            await mutateComments({ action: "reply", commentId: c.id, author, text });
            state.switchingAuthor = false;
            if (!state.drawerEditingAuthor) renderDrawerIdentity();
            if (state.popoverToken === token) renderViewPopover(c.id, false);
          } catch (err) {
            showToast(err.message || "Failed to post reply");
            if (state.popoverToken === token) {
              replySubmitBtn.disabled = false;
              replySubmitBtn.textContent = "Reply";
            }
          }
        };
      }
    }

    /* ---- Drawer rendering ---- */
    function renderDrawerIdentity() {
      const container = $("drawerIdentity");
      const authorLabel =
        state.pageAuthors.length > 0
          ? `Page by ${state.pageAuthors.map((a) => a.name).join(", ")}`
          : "";

      if (state.user) {
        const watching = Boolean(state.subscription?.watching);
        const isOwner = Boolean(state.subscription?.isPageAuthor);
        const providerTag = state.auth.providerLabel ? ` · ${esc(state.auth.providerLabel)}` : "";
        const signOutBtn = state.auth.logoutUrl
          ? `<button type="button" class="text-btn" id="drawerSignOut">Sign out</button>`
          : "";
        const notifyRowHtml = state.notifications.enabled
          ? `<div class="drawer-id-row">
              <span class="page-author-note" title="${esc(authorLabel)}">${
                isOwner ? "Your page" : esc(authorLabel || "Notifications")
              }</span>
              <button type="button" class="notify-pill ${watching ? "on" : ""}" id="drawerNotifyBtn" title="${
                watching ? "Click to mute notifications for this page" : "Click to get notified on comments for this page"
              }">${watching ? "● Watching" : "○ Notify me"}</button>
            </div>`
          : authorLabel
            ? `<div class="drawer-id-row"><span class="page-author-note" title="${esc(authorLabel)}">${esc(authorLabel)}</span></div>`
            : "";

        container.innerHTML = `
          <div class="drawer-id-row">
            <span class="who-chip">
              ${renderAvatarHtml(state.user.name, state.user.avatar, "sm")}
              <span><strong>${esc(state.user.name)}</strong>${providerTag}</span>
            </span>
            ${signOutBtn}
          </div>
          ${notifyRowHtml}
        `;
        const outBtn = $("drawerSignOut");
        if (outBtn) outBtn.onclick = () => signOut();
        const notifyBtn = $("drawerNotifyBtn");
        if (notifyBtn) notifyBtn.onclick = () => toggleSubscription(notifyBtn);
        return;
      }

      const saved = getSavedAuthor();
      if (state.drawerEditingAuthor) {
        container.innerHTML = `
          <form id="drawerAuthorForm" style="display:flex;align-items:center;gap:6px;width:100%">
            <input class="input" style="height:26px;padding:3px 8px" id="drawerAuthorInput" type="text" placeholder="Your name" value="${esc(saved)}" maxlength="60" required />
            <button type="submit" class="btn sm primary">Save</button>
            <button type="button" class="btn sm" id="drawerAuthorCancel">Cancel</button>
          </form>
        `;
        const input = $("drawerAuthorInput");
        setTimeout(() => {
          input?.focus();
          input?.select();
        }, 10);
        $("drawerAuthorCancel").onclick = () => {
          state.drawerEditingAuthor = false;
          renderDrawerIdentity();
        };
        $("drawerAuthorForm").onsubmit = (ev) => {
          ev.preventDefault();
          const next = saveAuthor(input.value);
          if (next) {
            state.drawerEditingAuthor = false;
            renderDrawerIdentity();
            renderMarkers();
            if (state.activePopover?.mode === "view") {
              renderViewPopover(state.activePopover.commentId, false);
            }
            showToast(`Commenting as ${next}`);
          }
        };
        return;
      }

      const loginLabel = getAuthLabel();
      const authRow = canInteractiveLogin()
        ? `<div class="drawer-id-row">
            <a class="slack-link" href="${esc(buildLoginUrl())}">Sign in with ${esc(loginLabel)}</a>
            <span class="ts">Verify name &amp; get alerts</span>
          </div>`
        : "";

      const localRow =
        state.auth.enabled && state.auth.required
          ? authorLabel
            ? `<div class="drawer-id-row"><span class="page-author-note">${esc(authorLabel)}</span></div>`
            : ""
          : saved
            ? `<div class="drawer-id-row">
                <span class="who-chip">
                  <span class="avatar sm" style="background:${authorColor(saved)}">${esc(initials(saved))}</span>
                  <span>Commenting as <strong>${esc(saved)}</strong></span>
                </span>
                <button type="button" class="text-btn accent" id="drawerSwitchAuthor">Switch</button>
              </div>`
            : `<div class="drawer-id-row">
                <span>No name saved yet</span>
                <button type="button" class="text-btn accent" id="drawerSwitchAuthor">Set name</button>
              </div>`;

      container.innerHTML = `${authRow}${localRow}`;
      const sw = $("drawerSwitchAuthor");
      if (sw) {
        sw.onclick = () => {
          state.drawerEditingAuthor = true;
          renderDrawerIdentity();
        };
      }
    }

    function focusCommentOnPage(c) {
      cancelFocusTimer();
      if (window.innerWidth < 760 && state.drawerOpen) {
        setDrawerOpen(false);
      }
      if (c.anchorId) {
        let anchorEl = findAnchorElement(c.anchorId, c.anchorLabel);
        if (!anchorEl) {
          window.dispatchEvent(
            new CustomEvent("comments:reveal-anchor", { detail: { anchorId: c.anchorId, comment: c } }),
          );
          anchorEl = findAnchorElement(c.anchorId, c.anchorLabel);
        }
        if (anchorEl) {
          renderMarkers();
          anchorEl.scrollIntoView({ behavior: "smooth", block: "center" });
          anchorEl.classList.add("acw-highlight-anchor");
          setTimeout(() => anchorEl.classList.remove("acw-highlight-anchor"), 1800);
          state.focusTimer = setTimeout(() => {
            state.focusTimer = null;
            renderMarkers();
            const r = anchorEl.getBoundingClientRect();
            const targetX = Math.max(12, Math.min(window.innerWidth - 370, r.right - 340));
            const targetY = Math.max(20, Math.min(window.innerHeight - 360, r.top + 16));
            openViewPopover(c.id, targetX, targetY, { exact: true });
          }, 260);
          return;
        }
      }
      const marker = pageOverlay.querySelector(`.acw-marker[data-comment-id="${cssEscape(c.id)}"]`);
      if (marker) {
        marker.scrollIntoView({ behavior: "smooth", block: "center" });
        state.focusTimer = setTimeout(() => {
          state.focusTimer = null;
          const r = marker.getBoundingClientRect();
          openViewPopover(c.id, r.left + r.width / 2, r.top + r.height / 2);
        }, 260);
        return;
      }
      const x = state.drawerOpen ? Math.max(12, window.innerWidth - 740) : window.innerWidth - 380;
      openViewPopover(c.id, x, 80, { exact: true });
    }

    function renderDrawer() {
      if (!state.drawerEditingAuthor) renderDrawerIdentity();
      const listEl = $("drawerList");
      const shown = state.comments.filter((c) =>
        state.drawerTab === "open" ? !c.resolved : c.resolved,
      );
      if (!shown.length) {
        listEl.innerHTML = `
          <div class="drawer-empty">
            <div>No ${state.drawerTab} comments yet. Highlight any text or click <strong>Comment</strong> to start.</div>
            ${
              state.drawerTab === "open"
                ? `<button type="button" class="btn primary sm" id="emptyAddBtn">+ Add a comment</button>`
                : ""
            }
          </div>
        `;
        const emptyAdd = $("emptyAddBtn");
        if (emptyAdd) emptyAdd.onclick = () => setCommentMode(true);
        return;
      }

      listEl.innerHTML = shown
        .map((c) => {
          const idx = state.comments.indexOf(c) + 1;
          const repCount = (c.replies || []).length;
          const rxList = Array.isArray(c.reactions)
            ? c.reactions.filter((rx) => rx && rx.emoji && Array.isArray(rx.users) && rx.users.length > 0)
            : [];
          const drawerReactionsHtml = rxList.length
            ? `<div class="d-reactions">${rxList
                .map(
                  (rx) =>
                    `<span class="d-reaction-pill${hasUserReacted(rx) ? " reacted" : ""}">${renderEmojiGlyphHtml(rx.emoji)} <span>${rx.users.length}</span></span>`,
                )
                .join("")}</div>`
            : "";
          return `
            <div class="d-item ${c.resolved ? "resolved" : ""}" data-cid="${esc(c.id)}">
              <div class="pop-meta">
                <span class="avatar sm" style="background:${authorColor(c.author)}">${idx}</span>
                <span class="author-name">${esc(c.author)}</span>
                <span class="ts" title="${esc(formatFullTime(c.createdAt))}">${esc(formatRelativeTime(c.createdAt))}</span>
                ${
                  c.editedAt
                    ? `<span class="edited-tag" title="Edited ${esc(formatFullTime(c.editedAt))}">(edited)</span>`
                    : ""
                }
                ${repCount ? `<span class="ts">· ${repCount} ${repCount === 1 ? "reply" : "replies"}</span>` : ""}
              </div>
              ${
                shouldShowAnchorContext(c.anchorLabel, c.quote)
                  ? `<div class="d-anchor" title="${esc(c.anchorLabel)}">${esc(c.anchorLabel)}</div>`
                  : !c.quote
                    ? `<div class="d-anchor">General page comment</div>`
                    : ""
              }
              ${c.quote ? `<div class="d-quote" title="${esc(c.quote)}">“${esc(c.quote)}”</div>` : ""}
              <div class="d-text">${esc(c.text)}</div>
              ${drawerReactionsHtml}
            </div>
          `;
        })
        .join("");

      listEl.querySelectorAll(".d-item").forEach((item) => {
        item.onclick = () => {
          const c = state.comments.find((x) => x.id === item.dataset.cid);
          if (c) focusCommentOnPage(c);
        };
      });
    }

    /* ---- Modes & navigation ---- */
    function updatePlacementUI() {
      const placing = (state.commentMode || Boolean(state.movingCommentId)) && state.activePopover?.mode !== "new";
      document.documentElement.classList.toggle("acw-comment-mode", placing);
      $("modeBtn").classList.toggle("active", state.commentMode);
      $("modeStrip").classList.toggle("open", placing);
      $("modeStripText").textContent = state.movingCommentId
        ? "Click a new spot to move comment"
        : "Click any element to comment";
      if (!placing) hideHoverBox();
    }

    function setCommentMode(on) {
      cancelFocusTimer();
      hideSelectionPill();
      state.commentMode = Boolean(on);
      if (state.commentMode) {
        state.movingCommentId = null;
        setDrawerOpen(false);
        closePopover();
      }
      updatePlacementUI();
    }

    function startMoveMode(commentId) {
      cancelFocusTimer();
      hideSelectionPill();
      state.commentMode = false;
      state.movingCommentId = commentId;
      setDrawerOpen(false);
      closePopover();
      updatePlacementUI();
    }

    function cancelMoveMode() {
      if (!state.movingCommentId) return;
      state.movingCommentId = null;
      updatePlacementUI();
    }

    function setDrawerOpen(open) {
      state.drawerOpen = Boolean(open);
      $("drawer").classList.toggle("open", state.drawerOpen);
      $("drawerBtn").classList.toggle("active", state.drawerOpen);
      if (state.drawerOpen) {
        hideSelectionPill();
        renderDrawer();
      }
    }

    function setShowMarkers(show) {
      state.showMarkers = Boolean(show);
      const btn = $("markersBtn");
      btn.classList.toggle("is-on", state.showMarkers);
      btn.setAttribute("aria-pressed", String(state.showMarkers));
      btn.title = state.showMarkers
        ? "Hide comment markers on page"
        : "Show comment markers on page";
      $("markersEyeIcon").innerHTML = state.showMarkers
        ? '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>'
        : '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/>';
      renderMarkers();
    }

    function handleHashDeepLink() {
      const m = /^#comment-(c_[a-f0-9]+)$/i.exec(window.location.hash || "");
      if (!m) return;
      const target = state.comments.find((c) => c.id === m[1]);
      if (!target) return;
      if (target.resolved) {
        state.drawerTab = "resolved";
        $("tabOpen").classList.remove("active");
        $("tabResolved").classList.add("active");
      }
      if (!state.showMarkers) setShowMarkers(true);
      focusCommentOnPage(target);
    }

    /* ---- Event wiring ---- */
    $("modeBtn").onclick = () => {
      $("modeBtn").blur();
      setCommentMode(!state.commentMode);
    };
    $("modeCancel").onclick = () => {
      setCommentMode(false);
      cancelMoveMode();
    };
    $("drawerBtn").onclick = () => {
      $("drawerBtn").blur();
      setDrawerOpen(!state.drawerOpen);
    };
    $("closeDrawerBtn").onclick = () => setDrawerOpen(false);
    $("markersBtn").onclick = () => {
      $("markersBtn").blur();
      setShowMarkers(!state.showMarkers);
    };
    $("syncBtn").onclick = () => loadComments(false);
    $("drawerAddBtn").onclick = () => setCommentMode(true);
    $("drawerPageNoteBtn").onclick = () => {
      if (window.innerWidth < 760 && state.drawerOpen) {
        setDrawerOpen(false);
      }
      const x = state.drawerOpen ? Math.max(12, window.innerWidth - 740) : Math.max(12, window.innerWidth - 370);
      openNewPopover({
        anchorId: null,
        anchorLabel: null,
        xPct: 92,
        yPct: Math.min(95, Math.max(2, ((window.scrollY + 120) / Math.max(document.documentElement.scrollHeight, 1)) * 100)),
        clientX: x,
        clientY: 90,
      });
    };

    // Keep selection intact on pointerdown, then open composer on click
    $("selPill").addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
    });
    $("selPill").addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const pending = state.pendingSelection;
      if (!pending) return;
      const anchorTarget = pending.range.commonAncestorContainer;
      const pinX = pending.rect.right;
      const pinY = pending.rect.top + Math.min(pending.rect.height / 2, 16);
      const placement = computePlacementAtPoint(pinX, pinY, anchorTarget);
      hideSelectionPill();
      openNewPopover({
        anchorId: placement.anchorId,
        anchorLabel: placement.anchorLabel,
        quote: pending.quote,
        xPct: placement.xPct,
        yPct: placement.yPct,
        clientX: pinX,
        clientY: pinY,
      });
    });

    document.addEventListener("selectionchange", scheduleSelectionCheck);
    window.addEventListener("scroll", hideSelectionPill, { passive: true });

    shadow.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.onclick = () => {
        shadow.querySelectorAll("[data-tab]").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        state.drawerTab = btn.dataset.tab;
        renderDrawer();
      };
    });

    // Live hover highlight in comment/move mode & drag-to-move for author markers
    window.addEventListener("pointermove", (ev) => {
      if (state.draggingMarker) {
        const drag = state.draggingMarker;
        const dist = Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY);
        if (!drag.active && dist >= 6) {
          drag.active = true;
          hideSelectionPill();
          drag.el.classList.add("acw-dragging");
          document.documentElement.classList.add("acw-dragging-marker");
          if (state.activePopover?.commentId === drag.comment.id) {
            closePopover();
          }
        }
        if (drag.active) {
          drag.el.style.left = `${ev.clientX + window.scrollX}px`;
          drag.el.style.top = `${ev.clientY + window.scrollY}px`;
          drag.el.style.removeProperty("--acw-offset-x");
          const under = document.elementFromPoint(ev.clientX, ev.clientY);
          showHoverForElement(resolveAnchorElement(under));
        }
        return;
      }

      if ((state.commentMode || state.movingCommentId) && state.activePopover?.mode !== "new") {
        const path = ev.composedPath ? ev.composedPath() : [ev.target];
        if (path.includes(host)) {
          hideHoverBox();
          return;
        }
        showHoverForElement(resolveAnchorElement(ev.target));
      }
    });

    function finishMarkerDrag(ev, cancelled = false) {
      const drag = state.draggingMarker;
      if (!drag) return;
      state.draggingMarker = null;
      document.documentElement.classList.remove("acw-dragging-marker");
      hideHoverBox();
      if (!drag.active) return;

      const under = !cancelled && ev ? document.elementFromPoint(ev.clientX, ev.clientY) : null;
      drag.el.classList.remove("acw-dragging");
      drag.el.dataset.acwSuppressClick = "1";
      setTimeout(() => {
        delete drag.el.dataset.acwSuppressClick;
      }, 200);

      if (cancelled || !ev) {
        renderMarkers();
        return;
      }
      persistCommentMove(drag.comment, ev.clientX, ev.clientY, under);
    }

    window.addEventListener("pointerup", (ev) => {
      finishMarkerDrag(ev, false);
      scheduleSelectionCheck();
    });
    window.addEventListener("pointercancel", () => finishMarkerDrag(null, true));

    // Click-to-place in Comment Mode or Move Mode
    document.addEventListener(
      "click",
      async (ev) => {
        if ((!state.commentMode && !state.movingCommentId) || state.activePopover?.mode === "new") return;
        const path = ev.composedPath ? ev.composedPath() : [ev.target];
        if (path.includes(host)) return;
        if (ev.target?.closest?.(".acw-marker, [data-comments-ignore]")) return;
        ev.preventDefault();
        ev.stopPropagation();

        const placement = computePlacementAtPoint(ev.clientX, ev.clientY, ev.target);
        hideHoverBox();

        if (state.movingCommentId) {
          const movingId = state.movingCommentId;
          const targetComment = state.comments.find((c) => c.id === movingId);
          cancelMoveMode();
          if (targetComment) {
            await persistCommentMove(targetComment, ev.clientX, ev.clientY, ev.target);
            openViewPopover(targetComment.id, ev.clientX, ev.clientY);
          }
          return;
        }

        openNewPopover({
          anchorId: placement.anchorId,
          anchorLabel: placement.anchorLabel,
          xPct: placement.xPct,
          yPct: placement.yPct,
          clientX: ev.clientX,
          clientY: ev.clientY,
        });
      },
      true,
    );

    // Declarative [data-comment-trigger] clicks & click-outside popover dismissal
    document.addEventListener("click", (ev) => {
      const path = ev.composedPath ? ev.composedPath() : [ev.target];
      if (path.includes(host)) return;

      const trigger = ev.target?.closest?.("[data-comment-trigger]");
      if (trigger && !isIgnoredElement(trigger) && !state.movingCommentId) {
        if (ev.defaultPrevented || performance.now() - state.lastOpenNewAt < 80) {
          return;
        }
        const triggerId = (trigger.getAttribute("data-comment-trigger") || "").trim();
        let anchorEl = triggerId ? findAnchorElement(triggerId) : null;
        if (!anchorEl) {
          anchorEl =
            findClosestExplicitAnchor(trigger) || resolveAnchorElement(trigger.parentElement);
        }
        const desc = anchorEl
          ? buildAnchorDescriptor(anchorEl)
          : {
              el: null,
              anchorId: triggerId || null,
              anchorLabel:
                (trigger.getAttribute("data-comment-label") || "").trim() || triggerId || null,
            };
        const btnRect = trigger.getBoundingClientRect();
        const cx =
          Number.isFinite(ev.clientX) && ev.clientX > 0
            ? ev.clientX
            : btnRect.left + btnRect.width / 2;
        const cy =
          Number.isFinite(ev.clientY) && ev.clientY > 0
            ? ev.clientY
            : btnRect.top + btnRect.height / 2;
        let xPct = 88;
        let yPct = 8;
        if (desc.el) {
          const r = desc.el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            xPct = Math.max(4, Math.min(96, Math.round(((cx - r.left) / r.width) * 10000) / 100));
            yPct = Math.max(4, Math.min(96, Math.round(((cy - r.top) / r.height) * 10000) / 100));
          }
        }
        openNewPopover({
          anchorId: desc.anchorId || triggerId || null,
          anchorLabel:
            desc.anchorLabel ||
            (trigger.getAttribute("data-comment-label") || "").trim() ||
            triggerId ||
            null,
          xPct,
          yPct,
          clientX: cx,
          clientY: cy,
        });
        return;
      }

      if (!state.activePopover || (state.commentMode && state.activePopover.mode !== "new") || state.movingCommentId) {
        return;
      }
      if (ev.target?.closest?.(".acw-marker")) return;
      closePopover();
    });

    // Keyboard shortcuts
    for (const type of ["keydown", "keyup", "keypress"]) {
      shadow.addEventListener(type, (ev) => {
        if (ev.key === "Escape") return;
        if (isEditableTarget(ev.target)) {
          ev.stopPropagation();
        }
      });
    }

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (state.pendingSelection) {
          hideSelectionPill();
          window.getSelection?.()?.removeAllRanges?.();
          return;
        }
        if (state.draggingMarker?.active) {
          finishMarkerDrag(null, true);
          return;
        }
        if (state.editingTarget) {
          const cid = state.editingTarget.commentId;
          state.editingTarget = null;
          renderViewPopover(cid, false);
          return;
        }
        if (state.confirmDelete) {
          const cid = state.confirmDelete.commentId;
          state.confirmDelete = null;
          renderViewPopover(cid, false);
          return;
        }
        if (state.reactionPicker) {
          const cid = state.reactionPicker.commentId;
          const draftText = $("replyText")?.value || "";
          const draftAuthor = $("replyAuthor")?.value || "";
          if (state.reactionQuery) {
            state.reactionQuery = "";
            renderViewPopover(cid, false);
            if (draftText && $("replyText")) $("replyText").value = draftText;
            if (draftAuthor && $("replyAuthor")) $("replyAuthor").value = draftAuthor;
            $("reactionSearchInput")?.focus();
            return;
          }
          state.reactionPicker = null;
          renderViewPopover(cid, false);
          if (draftText && $("replyText")) $("replyText").value = draftText;
          if (draftAuthor && $("replyAuthor")) $("replyAuthor").value = draftAuthor;
          return;
        }
        if (state.movingCommentId) {
          cancelMoveMode();
          return;
        }
        if (state.activePopover) {
          closePopover();
          return;
        }
        if (state.commentMode) {
          setCommentMode(false);
          return;
        }
        if (state.drawerEditingAuthor) {
          state.drawerEditingAuthor = false;
          renderDrawerIdentity();
          return;
        }
        if (state.drawerOpen) {
          setDrawerOpen(false);
        }
        return;
      }

      if (ev.key.toLowerCase() === "c" && !ev.repeat && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
        const originTarget = ev.composedPath ? ev.composedPath()[0] : ev.target;
        if (
          !state.activePopover &&
          !isEditableTarget(originTarget) &&
          !isEditableTarget(getDeepActiveElement())
        ) {
          ev.preventDefault();
          setCommentMode(!state.commentMode);
        }
      }
    });

    window.addEventListener("hashchange", handleHashDeepLink);
    window.addEventListener("resize", () => {
      hideSelectionPill();
      scheduleRenderMarkers();
      if (state.activePopover) {
        positionPopover(
          state.activePopover.dragged ? state.activePopover.popLeft : state.activePopover.clientX,
          state.activePopover.dragged ? state.activePopover.popTop : state.activePopover.clientY,
          { exact: Boolean(state.activePopover.dragged) },
        );
      }
    });
    if (typeof ResizeObserver !== "undefined" && document.body) {
      const ro = new ResizeObserver(() => scheduleRenderMarkers());
      ro.observe(document.body);
    }
    if (typeof MutationObserver !== "undefined" && document.body) {
      const mo = new MutationObserver((records) => {
        for (const rec of records) {
          const t = rec.target;
          if (t === host || t === pageOverlay) continue;
          if (t?.nodeType === 1 && t.closest?.("#artie-comments-root, .acw-page-overlay")) continue;
          scheduleRenderMarkers();
          break;
        }
      });
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden"],
      });
    }
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) loadComments(true);
    });

    // Public API for host pages (optional integration)
    const api = {
      pageSlug: PAGE_SLUG,
      getComments: () => state.comments.slice(),
      commentsForAnchor: (anchorId) => state.comments.filter((c) => c.anchorId === anchorId),
      openNew: (opts) => openNewPopover(opts),
      openComment: (commentId, opts = {}) => {
        const c = state.comments.find((x) => x.id === commentId);
        if (!c) return;
        if (opts.clientX !== undefined || opts.clientY !== undefined) {
          openViewPopover(commentId, opts.clientX, opts.clientY);
        } else {
          focusCommentOnPage(c);
        }
      },
      setCommentMode,
      toggleDrawer: (open) => setDrawerOpen(open === undefined ? !state.drawerOpen : open),
      refreshMarkers: () => renderMarkers(),
      reload: () => loadComments(false),
    };
    window.ArtieComments = api;

    handleAuthErrorParam();
    renderDrawerIdentity();
    loadComments(false);
    setInterval(() => {
      if (!document.hidden) loadComments(true);
    }, POLL_MS);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
