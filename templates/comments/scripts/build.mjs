#!/usr/bin/env node
/**
 * Build script for scratch-pages / Artie static deployments on Vercel.
 *
 * 1. Scans static files and outputs them into `dist/` (hardlinking unchanged
 *    assets for speed, streaming huge HTML files safely).
 * 2. Automatically injects `<script src="/comments-widget.js" defer></script>`
 *    into every HTML page unless opted out (`data-comments="off"`,
 *    `<meta name="artie-comments" content="off">`, or `data-artie-audience="public"`).
 * 3. Builds `api/_generated/page-authors.mjs` mapping every page slug to its
 *    canonical URL path, title, and author(s) (combining HTML `<meta>` tags,
 *    git history, and optional `page-authors.seed.json` for shallow clones).
 *
 * Run with `--seed` locally (with full git history) to refresh `page-authors.seed.json`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const HAS_PUBLIC_DIR = Boolean(fs.statSync(PUBLIC_DIR, { throwIfNoEntry: false })?.isDirectory());
const STATIC_ROOT = HAS_PUBLIC_DIR ? PUBLIC_DIR : ROOT;
const DIST_DIR = path.join(ROOT, "dist");
const SEED_PATH = path.join(ROOT, "page-authors.seed.json");
const PEOPLE_PATH = path.join(ROOT, "people.json");
const EMOJIS_PATH = path.join(ROOT, "emojis.json");
const GENERATED_DIR = path.join(ROOT, "api", "_generated");
const GENERATED_AUTHORS_PATH = path.join(GENERATED_DIR, "page-authors.mjs");
const GENERATED_PEOPLE_PATH = path.join(GENERATED_DIR, "people.mjs");
const GENERATED_EMOJIS_PATH = path.join(GENERATED_DIR, "emojis.mjs");
const WIDGET_TAG = '<script src="/comments-widget.js" defer></script>';

const SLICE_BYTES = 32 * 1024;
const SMALL_HTML_LIMIT = 256 * 1024;
const COPY_CHUNK_BYTES = 1024 * 1024;

const IGNORED_TOP_LEVEL = new Set([
  "node_modules",
  "dist",
  "api",
  "scripts",
  "docs",
  "test",
  "tests",
  "package.json",
  "package-lock.json",
  "vercel.json",
  "page-authors.seed.json",
  "people.json",
  "people.example.json",
  "emojis.json",
  "README.md",
]);

const WRITE_SEED = process.argv.includes("--seed");
const SKIP_DIST = process.argv.includes("--authors-only");

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function slugifyPage(raw) {
  const slug = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  return /^[a-z0-9][a-z0-9-]{0,100}$/.test(slug) ? slug : null;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, n) => {
      const cp = Number(n);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function extractMetaContent(html, metaName) {
  const re1 = new RegExp(
    `<meta\\b[^>]*\\bname\\s*=\\s*(?:["']${metaName}["']|${metaName}(?=[\\s/>]))[^>]*\\bcontent\\s*=\\s*(?:["']([^"']*)["']|([^\\s"'>]+))[^>]*>`,
    "i",
  );
  const re2 = new RegExp(
    `<meta\\b[^>]*\\bcontent\\s*=\\s*(?:["']([^"']*)["']|([^\\s"'>]+))[^>]*\\bname\\s*=\\s*(?:["']${metaName}["']|${metaName}(?=[\\s/>]))[^>]*>`,
    "i",
  );
  const m = html.match(re1) || html.match(re2);
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? "") : "";
}

function inspectHtmlSlices(headText, tailText) {
  const combined = headText === tailText ? headText : `${headText}\n${tailText}`;
  const artieComments = extractMetaContent(headText, "artie-comments").toLowerCase();
  const scratchComments = extractMetaContent(headText, "scratch-comments").toLowerCase();
  const optedOut =
    /<(?:html|body|script)\b[^>]*\bdata-comments\s*=\s*(?:["']off["']|off(?=[\s/>]))/i.test(
      combined,
    ) ||
    artieComments === "off" ||
    scratchComments === "off" ||
    /<aside\b[^>]*\bdata-artie-audience\s*=\s*(?:["']public["']|public(?=[\s/>]))/i.test(
      combined,
    );

  const hasWidget = /<script\b[^>]*\bsrc\s*=\s*["']?[^"'\s>]*comments-widget\.js/i.test(combined);

  const titleMatch = headText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1]).slice(0, 140) : "";

  const metaAuthorName = extractMetaContent(headText, "artie-author");
  const metaAuthorEmail = extractMetaContent(headText, "artie-author-email");
  const metaAuthorSlack = extractMetaContent(headText, "artie-author-slack");

  const metaPage = extractMetaContent(headText, "comment-page");
  const dataPageMatch = headText.match(/\bdata-comment-page\s*=\s*["']([^"']+)["']/i);
  const explicitPage = (metaPage || dataPageMatch?.[1] || "").trim();

  return {
    optedOut,
    hasWidget,
    title,
    explicitPage,
    metaAuthor:
      metaAuthorName || metaAuthorEmail || metaAuthorSlack
        ? {
            name: metaAuthorName || "",
            email: metaAuthorEmail || null,
            slackUserId: metaAuthorSlack || null,
          }
        : null,
  };
}

function injectIntoTailString(tailStr) {
  const bodyIdx = tailStr.toLowerCase().lastIndexOf("</body>");
  if (bodyIdx !== -1) {
    return `${tailStr.slice(0, bodyIdx)}${WIDGET_TAG}\n${tailStr.slice(bodyIdx)}`;
  }
  const htmlIdx = tailStr.toLowerCase().lastIndexOf("</html>");
  if (htmlIdx !== -1) {
    return `${tailStr.slice(0, htmlIdx)}${WIDGET_TAG}\n${tailStr.slice(htmlIdx)}`;
  }
  return `${tailStr}\n${WIDGET_TAG}\n`;
}

function linkOrCopy(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.linkSync(src, dest);
  } catch {
    fs.copyFileSync(src, dest);
  }
}

function readHeadAndTail(filePath, size) {
  if (size <= SMALL_HTML_LIMIT) {
    const full = fs.readFileSync(filePath, "utf8");
    return { isSmall: true, full, headText: full, tailText: full, tailStart: 0 };
  }
  const fd = fs.openSync(filePath, "r");
  try {
    const headLen = Math.min(SLICE_BYTES, size);
    const headBuf = Buffer.allocUnsafe(headLen);
    fs.readSync(fd, headBuf, 0, headLen, 0);

    const tailLen = Math.min(SLICE_BYTES, size);
    let tailStart = size - tailLen;
    let tailBuf = Buffer.allocUnsafe(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, tailStart);

    // Advance past any leading UTF-8 continuation bytes (10xxxxxx) so tailStart
    // always begins on a clean character boundary when splicing huge files.
    let skip = 0;
    while (skip < Math.min(4, tailBuf.length) && (tailBuf[skip] & 0xc0) === 0x80) {
      skip += 1;
    }
    if (skip > 0) {
      tailStart += skip;
      tailBuf = tailBuf.subarray(skip);
    }

    return {
      isSmall: false,
      full: null,
      headText: headBuf.toString("utf8"),
      tailText: tailBuf.toString("utf8"),
      tailStart,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function writeInjectedLargeFile(srcPath, destPath, tailStart, newTailStr) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const inFd = fs.openSync(srcPath, "r");
  const outFd = fs.openSync(destPath, "w");
  try {
    const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
    let offset = 0;
    while (offset < tailStart) {
      const toRead = Math.min(COPY_CHUNK_BYTES, tailStart - offset);
      const bytesRead = fs.readSync(inFd, buf, 0, toRead, offset);
      if (bytesRead <= 0) break;
      fs.writeSync(outFd, buf, 0, bytesRead);
      offset += bytesRead;
    }
    const tailBuf = Buffer.from(newTailStr, "utf8");
    fs.writeSync(outFd, tailBuf, 0, tailBuf.length);
  } finally {
    fs.closeSync(inFd);
    fs.closeSync(outFd);
  }
}

function loadGitAuthors() {
  const byFile = new Map(); // relPath -> { creator, latest, sawAdd }
  let isShallow = false;
  try {
    const shallowOut = execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    isShallow = shallowOut === "true";
  } catch {
    return { byFile, isShallow: true };
  }

  try {
    const out = execFileSync(
      "git",
      [
        "-c",
        "core.quotepath=false",
        "log",
        "--no-renames",
        "--name-status",
        "--diff-filter=AM",
        "--format=__COMMIT__\t%an\t%ae",
        "--",
        "*.html",
        "**/*.html",
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );

    let current = null;
    for (const rawLine of out.split("\n")) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("__COMMIT__\t")) {
        const parts = line.split("\t");
        current = {
          name: (parts[1] || "").trim(),
          email: (parts[2] || "").trim().toLowerCase() || null,
        };
        continue;
      }
      if (!current) continue;
      const tabIdx = line.indexOf("\t");
      if (tabIdx === -1) continue;
      const status = line.slice(0, tabIdx).trim();
      const relPath = line.slice(tabIdx + 1).trim();
      if (!relPath.toLowerCase().endsWith(".html")) continue;

      let entry = byFile.get(relPath);
      if (!entry) {
        entry = { creator: current, latest: current, sawAdd: status.startsWith("A") };
        byFile.set(relPath, entry);
      } else {
        // git log outputs newest -> oldest, so later entries are older creators
        entry.creator = current;
        if (status.startsWith("A")) entry.sawAdd = true;
      }
    }
  } catch (err) {
    console.warn("git log author scan skipped:", err?.message || err);
  }
  return { byFile, isShallow };
}

function loadSeedAuthors() {
  if (!fs.existsSync(SEED_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(SEED_PATH, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function walkStaticFiles(dir, relPrefix = "", out = [], topLevelRoot = true) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    // Skip hidden dotfiles/dotdirs (except .well-known), .env*, people rosters, custom emoji configs, and node_modules at every depth
    if (
      ent.name === "node_modules" ||
      ent.name === "people.json" ||
      ent.name === "people.example.json" ||
      ent.name === "emojis.json"
    ) {
      continue;
    }
    if (ent.name.startsWith(".") && ent.name !== ".well-known") continue;
    if (topLevelRoot && !relPrefix && IGNORED_TOP_LEVEL.has(ent.name)) continue;
    const abs = path.join(dir, ent.name);
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (ent.isDirectory()) {
      walkStaticFiles(abs, rel, out, topLevelRoot);
    } else if (ent.isFile()) {
      out.push({ abs, rel: toPosix(rel) });
    }
  }
  return out;
}

function loadPeopleRoster() {
  if (!fs.existsSync(PEOPLE_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(PEOPLE_PATH, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((p) => p && typeof p === "object")
      .map((p) => ({
        id: String(p.id || "").trim(),
        name: String(p.name || "").trim(),
        emails: Array.isArray(p.emails)
          ? p.emails.map((e) => String(e || "").trim().toLowerCase()).filter(Boolean)
          : [],
        github: Array.isArray(p.github)
          ? p.github.map((g) => String(g || "").trim().toLowerCase()).filter(Boolean)
          : [],
        aliases: Array.isArray(p.aliases)
          ? p.aliases.map((a) => String(a || "").trim()).filter(Boolean)
          : [],
        ...(p.slackUserId ? { slackUserId: String(p.slackUserId).trim().toUpperCase() } : {}),
      }))
      .filter((p) => p.id || p.name || p.emails.length > 0 || p.slackUserId);
  } catch (err) {
    console.warn("Invalid people.json roster:", err?.message || err);
    return [];
  }
}

function loadStaticEmojis() {
  if (!fs.existsSync(EMOJIS_PATH)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(EMOJIS_PATH, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      const code = String(k || "").trim().toLowerCase().replace(/^:+|:+$/g, "");
      const url = typeof v === "string" ? v.trim() : "";
      if (!/^[a-z0-9][a-z0-9_+-]{0,48}$/.test(code)) continue;
      if (!/^https:\/\//i.test(url) || url.length > 500) continue;
      out[`:${code}:`] = url;
    }
    return out;
  } catch (err) {
    console.warn("Invalid emojis.json:", err?.message || err);
    return {};
  }
}

function computeSlugsAndPath(rel, explicitPage) {
  const normalizedRel = rel.replace(/^public\//i, "");
  const lower = normalizedRel.toLowerCase();
  const isIndex = lower === "index.html" || lower.endsWith("/index.html");
  let canonicalPath;
  if (lower === "index.html") {
    canonicalPath = "/";
  } else if (lower.endsWith("/index.html")) {
    canonicalPath = `/${normalizedRel.slice(0, -"/index.html".length)}`;
  } else {
    canonicalPath = `/${normalizedRel.replace(/\.html?$/i, "")}`;
  }

  const slugs = new Set();
  if (explicitPage) {
    const s = slugifyPage(explicitPage);
    if (s) slugs.add(s);
  }
  const stripped = normalizedRel.replace(/^p\//i, "").replace(/\.html?$/i, "");
  const primary = slugifyPage(stripped || "index");
  if (primary) slugs.add(primary);
  if (isIndex && lower !== "index.html") {
    const dirSlug = slugifyPage(normalizedRel.replace(/^p\//i, "").slice(0, -"/index.html".length));
    if (dirSlug) slugs.add(dirSlug);
  }
  return { slugs: Array.from(slugs), canonicalPath };
}

function mergeAuthors(metaAuthor, gitEntry, seedAuthors, isShallow) {
  const authors = [];
  const seen = new Set();
  const push = (a) => {
    if (!a || (!a.name && !a.email && !a.slackUserId)) return;
    const key = `${(a.slackUserId || "").toLowerCase()}|${(a.email || "").toLowerCase()}|${(a.name || "").toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    authors.push({
      name: a.name || "",
      ...(a.email ? { email: a.email } : {}),
      ...(a.slackUserId ? { slackUserId: a.slackUserId } : {}),
    });
  };

  if (metaAuthor) push(metaAuthor);

  if (gitEntry?.sawAdd && gitEntry.creator) {
    push(gitEntry.creator);
  } else if (isShallow && Array.isArray(seedAuthors) && seedAuthors.length > 0) {
    for (const a of seedAuthors) push(a);
  } else if (gitEntry?.creator) {
    push(gitEntry.creator);
  } else if (Array.isArray(seedAuthors) && seedAuthors.length > 0) {
    for (const a of seedAuthors) push(a);
  }

  return authors;
}

function main() {
  const t0 = Date.now();
  const { byFile: gitAuthors, isShallow } = loadGitAuthors();
  const seedMap = loadSeedAuthors();

  if (!SKIP_DIST) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
    fs.mkdirSync(DIST_DIR, { recursive: true });
  }

  const files = walkStaticFiles(STATIC_ROOT, "", [], !HAS_PUBLIC_DIR);
  const pageAuthors = {};
  const nextSeed = { ...seedMap };
  let htmlCount = 0;
  let injectedCount = 0;
  let optedOutCount = 0;

  for (const { abs, rel } of files) {
    const dest = path.join(DIST_DIR, rel);
    const repoRel = HAS_PUBLIC_DIR ? `public/${rel}` : rel;
    if (!rel.toLowerCase().endsWith(".html")) {
      if (!SKIP_DIST) linkOrCopy(abs, dest);
      continue;
    }

    htmlCount += 1;
    const stat = fs.statSync(abs);
    const { isSmall, full, headText, tailText, tailStart } = readHeadAndTail(abs, stat.size);
    const info = inspectHtmlSlices(headText, tailText);

    if (!SKIP_DIST) {
      if (info.optedOut) {
        optedOutCount += 1;
        linkOrCopy(abs, dest);
      } else if (info.hasWidget) {
        linkOrCopy(abs, dest);
      } else {
        injectedCount += 1;
        if (isSmall) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, injectIntoTailString(full), "utf8");
        } else {
          writeInjectedLargeFile(abs, dest, tailStart, injectIntoTailString(tailText));
        }
      }
    }

    const gitEntry = gitAuthors.get(repoRel) || gitAuthors.get(rel) || null;
    const authors = mergeAuthors(info.metaAuthor, gitEntry, seedMap[repoRel] || seedMap[rel], isShallow);
    if (authors.length > 0) {
      nextSeed[repoRel] = authors;
    }

    const { slugs, canonicalPath } = computeSlugsAndPath(rel, info.explicitPage);
    for (const slug of slugs) {
      pageAuthors[slug] = {
        path: canonicalPath,
        title: info.title || slug,
        authors,
      };
    }
  }

  fs.mkdirSync(GENERATED_DIR, { recursive: true });
  const moduleSrc =
    "// Auto-generated by scripts/build.mjs. Do not hand-edit.\n" +
    `export const PAGE_AUTHORS = ${JSON.stringify(pageAuthors, null, 2)};\n`;
  fs.writeFileSync(GENERATED_AUTHORS_PATH, moduleSrc, "utf8");

  const peopleRoster = loadPeopleRoster();
  const peopleSrc =
    "// Auto-generated by scripts/build.mjs. Do not hand-edit.\n" +
    `export const PEOPLE_ROSTER = ${JSON.stringify(peopleRoster, null, 2)};\n`;
  fs.writeFileSync(GENERATED_PEOPLE_PATH, peopleSrc, "utf8");

  const staticEmojis = loadStaticEmojis();
  const emojisSrc =
    "// Auto-generated by scripts/build.mjs. Do not hand-edit.\n" +
    `export const STATIC_EMOJIS = ${JSON.stringify(staticEmojis, null, 2)};\n`;
  fs.writeFileSync(GENERATED_EMOJIS_PATH, emojisSrc, "utf8");

  if (WRITE_SEED) {
    const sortedSeed = {};
    for (const k of Object.keys(nextSeed).sort()) {
      sortedSeed[k] = nextSeed[k];
    }
    fs.writeFileSync(SEED_PATH, `${JSON.stringify(sortedSeed, null, 2)}\n`, "utf8");
  }

  const ms = Date.now() - t0;
  console.log(
    `Build complete in ${ms}ms: ${files.length} files (${htmlCount} HTML, ${injectedCount} auto-injected, ${optedOutCount} opted out), ${Object.keys(pageAuthors).length} page author entries, ${peopleRoster.length} roster entries.`,
  );
}

main();
