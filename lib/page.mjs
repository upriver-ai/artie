import { createHash } from 'node:crypto';

export const markerFile = 'artie-check.txt';
export const marker = (audience) => `Artie: ${audience}\n`;
export const audienceLabel = (audience) => audience === 'team' ? 'Team only' : 'Public · noindex';

const securityHeaders = [{
  source: '/(.*)',
  headers: [
    { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
    { key: 'Referrer-Policy', value: 'no-referrer' },
    { key: 'X-Content-Type-Options', value: 'nosniff' },
  ],
}];

export const hostingConfig = JSON.stringify({
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: null,
  buildCommand: null,
  installCommand: null,
  outputDirectory: 'public',
  cleanUrls: true,
  headers: securityHeaders,
}, null, 2) + '\n';

export const commentsHostingConfig = JSON.stringify({
  $schema: 'https://openapi.vercel.sh/vercel.json',
  framework: null,
  buildCommand: 'node scripts/build.mjs',
  installCommand: 'npm install',
  outputDirectory: 'dist',
  cleanUrls: true,
  headers: securityHeaders,
}, null, 2) + '\n';

export function allowedHostingConfigs(audience) {
  return audience === 'team' ? [hostingConfig, commentsHostingConfig] : [hostingConfig];
}

export function isAllowedHostingConfig(raw, audience) {
  return allowedHostingConfigs(audience).includes(raw);
}

export function isAllowedHostingConfigSha(sha, audience) {
  return allowedHostingConfigs(audience).some((cfg) => gitBlob(Buffer.from(cfg)) === sha);
}

export function slugFor(text) {
  const slug = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug || slug.length > 100) throw new Error('Use a slug with 1–100 letters, digits, or hyphens.');
  return slug;
}

export function gitBlob(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

function escapeAttr(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parseTagAttrs(tagText) {
  const attrs = Object.create(null);
  const body = tagText.replace(/^<[a-z0-9:-]+/i, '').replace(/\/?>$/, '');
  const re = /(?:^|\s)([a-z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>/]+)))?/gi;
  let m;
  while ((m = re.exec(body)) !== null) {
    const key = m[1].toLowerCase();
    if (!(key in attrs)) attrs[key] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return attrs;
}

function injectHeadMeta(html, { author, authorEmail, authorSlack, comments = true }) {
  const cleanAuthor = String(author || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const cleanEmail = String(authorEmail || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  const cleanSlack = String(authorSlack || '').replace(/\s+/g, ' ').trim().toUpperCase();
  const wantOptOut = comments === false;
  if (!cleanAuthor && !cleanEmail && !cleanSlack && !wantOptOut) return html;

  const tags = /<!--[^]*?(?:-->|$)|<!doctype[^>]*>|<\/?([a-z][a-z0-9:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  let headOpenEnd = null;
  let htmlOpenEnd = null;
  let doctypeEnd = null;
  let hasAnyAuthorMeta = false;
  let hasOptOutMeta = false;
  let tag;

  while ((tag = tags.exec(html)) !== null) {
    const raw = tag[0];
    if (raw.startsWith('<!--')) continue;
    if (/^<!doctype\b/i.test(raw)) {
      if (doctypeEnd === null) doctypeEnd = tag.index + raw.length;
      continue;
    }
    const name = tag[1]?.toLowerCase();
    const isClose = raw.startsWith('</');
    if (name === 'head' && !isClose && headOpenEnd === null) headOpenEnd = tag.index + raw.length;
    if (name === 'html' && !isClose && htmlOpenEnd === null) htmlOpenEnd = tag.index + raw.length;
    if (name === 'meta' && !isClose) {
      const attrs = parseTagAttrs(raw);
      const mName = (attrs.name || '').toLowerCase();
      const mContent = attrs.content || '';
      if (
        (mName === 'artie-author' || mName === 'artie-author-email' || mName === 'artie-author-slack') &&
        mContent
      ) {
        hasAnyAuthorMeta = true;
      }
      if ((mName === 'artie-comments' || mName === 'scratch-comments') && mContent.toLowerCase() === 'off') {
        hasOptOutMeta = true;
      }
    }
    if (!isClose && (name === 'script' || name === 'style' || name === 'textarea' || name === 'title')) {
      const closing = new RegExp(`</${name}\\s*>`, 'gi');
      closing.lastIndex = tags.lastIndex;
      const rawEnd = closing.exec(html);
      if (!rawEnd) break;
      tags.lastIndex = closing.lastIndex;
    }
  }

  const inserts = [];
  if (!hasAnyAuthorMeta) {
    if (cleanAuthor) {
      inserts.push(`<meta name="artie-author" content="${escapeAttr(cleanAuthor)}">`);
    }
    if (cleanEmail) {
      inserts.push(`<meta name="artie-author-email" content="${escapeAttr(cleanEmail)}">`);
    }
    if (/^[UW][A-Z0-9]+$/.test(cleanSlack)) {
      inserts.push(`<meta name="artie-author-slack" content="${escapeAttr(cleanSlack)}">`);
    }
  }
  if (wantOptOut && !hasOptOutMeta) {
    inserts.push('<meta name="artie-comments" content="off">');
  }
  if (inserts.length === 0) return html;

  const block = inserts.join('\n');
  if (headOpenEnd !== null) {
    return `${html.slice(0, headOpenEnd)}\n${block}${html.slice(headOpenEnd)}`;
  }
  if (htmlOpenEnd !== null) {
    return `${html.slice(0, htmlOpenEnd)}<head>\n${block}\n</head>${html.slice(htmlOpenEnd)}`;
  }
  if (doctypeEnd !== null) {
    return `${html.slice(0, doctypeEnd)}\n<head>\n${block}\n</head>${html.slice(doctypeEnd)}`;
  }
  return `${block}\n${html}`;
}

export function renderPage(source, audience, options = {}) {
  const html = source.replace(/^\uFEFF/, '');
  const banner = `<aside role="note" data-artie-audience="${audience}" style="all:initial;display:block;padding:8px 14px;background:#f3f4f6;color:#172033;font:600 13px/1.4 system-ui,sans-serif;box-sizing:border-box">${audienceLabel(audience)}</aside>`;
  // Match complete tags, including quoted attributes. Skip raw text so an
  // example string inside a script or style cannot be mistaken for the body.
  const tags = /<!--[^]*?(?:-->|$)|<\/?([a-z][a-z0-9:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  let headEnd = null;
  let htmlEnd = null;
  let tag;
  let withBanner = null;
  while ((tag = tags.exec(html)) !== null) {
    const name = tag[1]?.toLowerCase();
    if (name === 'body' && !tag[0].startsWith('</')) {
      const position = tag.index + tag[0].length;
      withBanner = html.slice(0, position) + '\n' + banner + '\n' + html.slice(position);
      break;
    }
    if (name === 'head' && tag[0].startsWith('</')) headEnd = tag.index + tag[0].length;
    if (name === 'html' && !tag[0].startsWith('</')) htmlEnd = tag.index + tag[0].length;
    if (name === 'script' || name === 'style' || name === 'textarea' || name === 'title') {
      if (!tag[0].startsWith('</')) {
        const closing = new RegExp(`</${name}\\s*>`, 'gi');
        closing.lastIndex = tags.lastIndex;
        const rawEnd = closing.exec(html);
        if (!rawEnd) break;
        tags.lastIndex = closing.lastIndex;
      }
    }
  }
  const rendered = withBanner ?? wrapWithBanner(html, banner, headEnd, htmlEnd);
  if (audience !== 'team') return rendered;
  return injectHeadMeta(rendered, options);
}

function extractFragmentTitle(fragment) {
  const tags = /<!--[^]*?(?:-->|$)|<\/?([a-z][a-z0-9:-]*)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  let tag;
  while ((tag = tags.exec(fragment)) !== null) {
    const raw = tag[0];
    if (raw.startsWith('<!--')) continue;
    const name = tag[1]?.toLowerCase();
    const isClose = raw.startsWith('</');
    if (!isClose && name === 'title') {
      const closing = /<\/title\s*>/gi;
      closing.lastIndex = tags.lastIndex;
      const end = closing.exec(fragment);
      if (!end) return { title: '', body: fragment };
      const titleText = fragment.slice(tags.lastIndex, end.index).replace(/\s+/g, ' ').trim();
      const body = (fragment.slice(0, tag.index) + fragment.slice(closing.lastIndex)).replace(/^\s*\n/, '');
      return { title: titleText, body };
    }
    if (!isClose && (name === 'script' || name === 'style' || name === 'textarea')) {
      const closing = new RegExp(`</${name}\\s*>`, 'gi');
      closing.lastIndex = tags.lastIndex;
      const rawEnd = closing.exec(fragment);
      if (!rawEnd) break;
      tags.lastIndex = closing.lastIndex;
    }
  }
  return { title: '', body: fragment };
}

function wrapWithBanner(html, banner, headEnd, htmlEnd) {
  // Retain an existing document's metadata when its body tag is omitted.
  if (headEnd !== null || htmlEnd !== null) {
    const at = headEnd ?? htmlEnd;
    return html.slice(0, at) + '\n' + banner + '\n' + html.slice(at);
  }
  const stripped = html.replace(/^\s*<!doctype[^>]*>/i, '');
  const { title, body } = extractFragmentTitle(stripped);
  const safeTitle = title ? title.replace(/</g, '&lt;').replace(/>/g, '&gt;') : 'Shared artifact';
  return '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n' +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${safeTitle}</title>\n` +
    `</head>\n<body>\n${banner}\n${body}\n</body>\n</html>\n`;
}
