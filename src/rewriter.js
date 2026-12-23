'use strict';

const { SHIM } = require('./shim');

const SKIP_SCHEMES = /^(data|blob|javascript|mailto|tel|sms|about|chrome|chrome-extension|edge|vivaldi|brave):/i;

function toBase64Url(str) {
  return Buffer.from(String(str), 'utf8').toString('base64url');
}
function fromBase64Url(str) {
  return Buffer.from(String(str), 'base64url').toString('utf8');
}

/** Build a /proxy URL for an absolute target URL. */
function proxyUrl(target, token = '') {
  return `/proxy?u=${toBase64Url(target)}${token ? `&t=${encodeURIComponent(token)}` : ''}`;
}

/** Resolve `ref` against `base`; return absolute http(s) URL string or null. */
function resolveTarget(base, ref) {
  if (ref == null) return null;
  const value = String(ref).trim();
  if (!value || value.startsWith('#') || SKIP_SCHEMES.test(value)) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Rewrite one URL reference through the proxy, leaving non-web refs alone. */
function rewriteRef(base, ref, makeProxyUrl = proxyUrl) {
  const resolved = resolveTarget(base, ref);
  return resolved ? makeProxyUrl(resolved) : ref;
}

function rewriteCssUrls(css, base, makeProxyUrl = proxyUrl) {
  return String(css)
    .replace(/url\(\s*(['"]?)([^'")\s]+)\1\s*\)/gi, (m, quote, ref) => {
      const rewritten = rewriteRef(base, ref, makeProxyUrl);
      return `url(${quote}${rewritten}${quote})`;
    })
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, quote, ref) => {
      return `@import ${quote}${rewriteRef(base, ref, makeProxyUrl)}${quote}`;
    });
}

function rewriteSrcset(srcset, base, makeProxyUrl = proxyUrl) {
  if (!srcset || srcset.includes('data:')) return srcset;
  return srcset
    .split(',')
    .map((entry) => {
      const [ref, ...descriptor] = entry.trim().split(/\s+/);
      if (!ref) return entry;
      return [rewriteRef(base, ref, makeProxyUrl), ...descriptor].join(' ');
    })
    .join(', ');
}

const ATTR_NAMES = 'href|src|action|poster|data|cite|background|formaction|longdesc';

/** Rewrite quoted / unquoted URL attributes in a markup fragment. */
function rewriteAttrRefs(text, baseUrl, makeProxyUrl) {
  let out = text;
  out = out.replace(
    new RegExp(`(\\b(?:${ATTR_NAMES})\\s*=\\s*)(["'])([^"']*)\\2`, 'gi'),
    (m, prefix, q, ref) => `${prefix}${q}${rewriteRef(baseUrl, ref, makeProxyUrl)}${q}`,
  );
  // Unquoted URL attributes
  const bt = String.fromCharCode(96); // backtick, kept out of the template literal
  out = out.replace(
    new RegExp(`(\\b(?:${ATTR_NAMES})\\s*=\\s*)([^\\s"'${bt}]+)`, 'gi'),
    (m, prefix, ref) => `${prefix}${rewriteRef(baseUrl, ref, makeProxyUrl)}`,
  );
  return out;
}

/** Rewrite one non-script segment of a document (meta, srcset, style, attrs). */
function rewriteSegment(segment, baseUrl, makeProxyUrl) {
  let out = segment;

  // Meta refresh: content="0; url=https://…"
  out = out.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!/http-equiv\s*=\s*['"]?refresh/i.test(tag)) return tag;
    return tag.replace(/content\s*=\s*(["'])([^"']*)\1/i, (m, q, content) => {
      const match = content.match(/^\s*[\d.]+\s*;\s*url\s*=\s*(.+)$/i);
      if (!match) return m;
      return `content=${q}${match[0].replace(match[1], rewriteRef(baseUrl, match[1].trim(), makeProxyUrl))}${q}`;
    });
  });

  // Open Graph / Twitter meta images use content="…"
  out = out.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (!/(?:property|name)\s*=\s*['"](?:og:|twitter:)/i.test(tag)) return tag;
    return tag.replace(/content\s*=\s*(["'])([^"']*)\1/i, (m, q, ref) => `content=${q}${rewriteRef(baseUrl, ref, makeProxyUrl)}${q}`);
  });

  // srcset
  out = out.replace(/(\bsrcset\s*=\s*)(["'])([^"']*)\2/gi, (m, prefix, q, value) => {
    return `${prefix}${q}${rewriteSrcset(value, baseUrl, makeProxyUrl)}${q}`;
  });

  // Inline style attributes: style="background: url(…)"
  out = out.replace(/(\sstyle\s*=\s*)(["'])([^"']*)\2/gi, (m, prefix, q, value) => {
    return `${prefix}${q}${rewriteCssUrls(value, baseUrl, makeProxyUrl)}${q}`;
  });

  // <style> blocks
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, css) => {
    return m.replace(css, rewriteCssUrls(css, baseUrl, makeProxyUrl));
  });

  return rewriteAttrRefs(out, baseUrl, makeProxyUrl);
}

function rewriteHtml(html, baseUrl, makeProxyUrl = proxyUrl, opts = {}) {
  let out = String(html);

  // A <base> element would make the browser resolve relative URLs against
  // the Proxio origin. Remove it; we rewrite relative refs against the
  // original page URL server-side instead.
  out = out.replace(/<base\b[^>]*>/gi, '');

  // Shield <textarea> and <title> bodies: they are raw text, so anything
  // inside them must pass through byte-for-byte.
  const rawBlocks = [];
  out = out.replace(/<(textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, (m) => {
    rawBlocks.push(m);
    return `\u0001RAW${rawBlocks.length - 1}\u0001`;
  });

  // Shield inline <script> bodies: only the opening tag's attributes are
  // rewritten. Rewriting href=/src= patterns inside JS strings (common
  // in SPAs and JSON blobs) corrupts the script and glitches the page.
  const scriptRe = /(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi;
  let shielded = '';
  let lastIndex = 0;
  let match;
  while ((match = scriptRe.exec(out)) !== null) {
    shielded += rewriteSegment(out.slice(lastIndex, match.index), baseUrl, makeProxyUrl);
    shielded += rewriteAttrRefs(match[1], baseUrl, makeProxyUrl) + match[2] + match[3];
    lastIndex = match.index + match[0].length;
  }
  shielded += rewriteSegment(out.slice(lastIndex), baseUrl, makeProxyUrl);
  out = shielded.replace(/\u0001RAW(\d+)\u0001/g, (m, i) => rawBlocks[Number(i)] ?? m);

  // Inject origin markers + runtime shim as early as possible. Skipped
  // for SVG (no <head>, often an XML prolog — prepending scripts breaks
  // the document; SVG needs no fetch/XHR routing anyway).
  if (opts.injectShim !== false) {
    const marker = `<script>window.__PROXIO_ORIGIN__=${JSON.stringify(new URL(baseUrl).origin)};window.__PROXIO_PAGE_URL__=${JSON.stringify(baseUrl)};</script><script>${SHIM}</script>`;
    if (/<head\b[^>]*>/i.test(out)) {
      out = out.replace(/<head\b[^>]*>/i, (head) => head + marker);
    } else if (/<html\b[^>]*>/i.test(out)) {
      out = out.replace(/<html\b[^>]*>/i, (htmlTag) => `${htmlTag}<head>${marker}</head>`);
    } else {
      out = marker + out;
    }
  }
  return out;
}

function contentTypeKind(contentType = '') {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (ct === 'text/html' || ct === 'application/xhtml+xml') return 'html';
  if (ct === 'text/css') return 'css';
  if (ct === 'image/svg+xml') return 'svg';
  return null; // binary / JS / other: stream through untouched
}

function rewriteBody(kind, body, baseUrl, makeProxyUrl = proxyUrl) {
  if (kind === 'html') return rewriteHtml(body, baseUrl, makeProxyUrl);
  if (kind === 'css') return rewriteCssUrls(body, baseUrl, makeProxyUrl);
  if (kind === 'svg') return rewriteHtml(body, baseUrl, makeProxyUrl, { injectShim: false });
  return body;
}

module.exports = {
  toBase64Url,
  fromBase64Url,
  proxyUrl,
  resolveTarget,
  rewriteRef,
  rewriteCssUrls,
  rewriteSrcset,
  rewriteHtml,
  rewriteBody,
  contentTypeKind,
};
