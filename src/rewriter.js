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
// CAPTCHA providers self-detect their API script by scanning the DOM
// for a <script src> whose URL is their real host. Rewriting it to
// /proxy?u=… makes Turnstile/reCAPTCHA refuse to initialise ("Could
// not find … valid script tag"), which breaks site verification
// flows (e.g. bloxd.io's join check). Leave those script URLs direct:
// the widget then runs exactly as it would on the site itself. Only
// `src` is exempted — other attributes on the same hosts stay proxied.
function isCaptchaScriptUrl(ref, baseUrl) {
  let resolved;
  try { resolved = new URL(ref, baseUrl); } catch { return false; }
  if (resolved.protocol !== 'https:') return false;
  if (resolved.hostname === 'challenges.cloudflare.com' && resolved.pathname.startsWith('/turnstile/')) return true;
  if ((resolved.hostname === 'www.google.com' || resolved.hostname === 'www.recaptcha.net')
      && /^\/recaptcha\/(api2|enterprise)\//.test(resolved.pathname)) return true;
  if (resolved.hostname === 'www.gstatic.com' && /^\/recaptcha\/(releases\/|api\.js)/.test(resolved.pathname)) return true;
  return false;
}

function stripResourceLockAttrs(attrs) {
  // SRI hashes and CORS mode are meaningless — and integrity harmful —
  // once the URL is rewritten. The proxy may modify the resource bytes
  // (CSS url() rewriting), which breaks the hash, and the rewritten URL
  // is same-origin so CORS mode gains nothing. GitHub ships crossorigin
  // on every stylesheet/script; with it, browsers fetch these as
  // CORS-mode requests, the one structural difference from the plain
  // <img> loads that work everywhere. Strip both on script/link.
  return attrs
    .replace(/\s+integrity\b\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s+crossorigin\b(\s*=\s*("[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
}

function rewriteAttrRefs(text, baseUrl, makeProxyUrl) {
  let out = text;
  // Strip SRI/CORS attributes from script/link open tags (script tags
  // reach this path directly — their bodies are shielded separately —
  // so the segment-level strip below never sees them).
  out = out.replace(/<(script|link)\b([^>]*)>/gi, (m, tag, attrs) => `<${tag}${stripResourceLockAttrs(attrs)}>`);
  out = out.replace(
    new RegExp(`(\\b(?:${ATTR_NAMES})\\s*=\\s*)(["'])([^"']*)\\2`, 'gi'),
    (m, prefix, q, ref) => {
      const attr = /^([a-z-]+)/i.exec(prefix)?.[1].toLowerCase();
      if (attr === 'src' && isCaptchaScriptUrl(ref, baseUrl)) return `${prefix}${q}${ref}${q}`;
      return `${prefix}${q}${rewriteRef(baseUrl, ref, makeProxyUrl)}${q}`;
    },
  );
  // Unquoted URL attributes
  const bt = String.fromCharCode(96); // backtick, kept out of the template literal
  out = out.replace(
    new RegExp(`(\\b(?:${ATTR_NAMES})\\s*=\\s*)([^\\s"'${bt}]+)`, 'gi'),
    (m, prefix, ref) => {
      const attr = /^([a-z-]+)/i.exec(prefix)?.[1].toLowerCase();
      if (attr === 'src' && isCaptchaScriptUrl(ref, baseUrl)) return `${prefix}${ref}`;
      return `${prefix}${rewriteRef(baseUrl, ref, makeProxyUrl)}`;
    },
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
  // the Proxio-X origin. Remove it; we rewrite relative refs against the
  // original page URL server-side instead.
  out = out.replace(/<base\b[^>]*>/gi, '');

  // Import maps: rewrite the URL *values* inside the JSON so
  // "three" -> "https://cdn/…/three.module.js" resolves through the
  // proxy instead of the Proxio-X origin. Keys are bare specifiers and
  // are left alone; nested `scopes` objects are walked too.
  out = out.replace(
    /<script\b[^>]*type\s*=\s*["']importmap["'][^>]*>([\s\S]*?)<\/script\s*>/gi,
    (m, json) => {
      try {
        const map = JSON.parse(json);
        const walk = (obj) => {
          if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return;
          for (const key of Object.keys(obj)) {
            const v = obj[key];
            if (typeof v === 'string' && /(?:^https?:)?\/|^\.\//.test(v)) {
              obj[key] = rewriteRef(baseUrl, v, makeProxyUrl);
            } else if (v && typeof v === 'object') {
              walk(v);
            }
          }
        };
        walk(map);
        return m.replace(json, JSON.stringify(map));
      } catch {
        return m; // malformed import map: pass through untouched
      }
    },
  );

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
    const marker = `<script>window.__PROXIO_X_ORIGIN__=${JSON.stringify(new URL(baseUrl).origin)};window.__PROXIO_X_PAGE_URL__=${JSON.stringify(baseUrl)};</script><script>${SHIM}</script>`;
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

// ── Streaming HTML rewriter ──────────────────────────────────────────────
// For documents larger than the rewrite buffer, pages stream through
// this state machine instead of being rejected. Only an incomplete
// construct is ever held back: complete tags are rewritten as they
// complete, and raw-text element bodies (<script>, <style>, <textarea>,
// <title>) are held until their closing tag arrives so script bodies
// are never rewritten. Holdback is a fixed few bytes around closing
// tags, so a `</script>` split across chunk boundaries still matches.
const RAW_TAGS = new Set(['script', 'style', 'textarea', 'title']);

class HtmlStreamRewriter {
  constructor(baseUrl, makeProxyUrl = proxyUrl) {
    this.base = baseUrl;
    this.makeProxyUrl = makeProxyUrl;
    this.pending = '';
    this.rawTag = null; // current raw-text element, or null in markup mode
    this.shimPending = true;
    this.htmlHeld = false; // a leading <html> tag held while waiting for <head>
    this.held = []; // output held until the shim injection point is decided
    this.done = false;
  }

  _emit(out) {
    if (this.shimPending) {
      this.held.push(out);
      return '';
    }
    return out;
  }

  _flushHeld() {
    const out = this.held.join('');
    this.held = [];
    return out;
  }

  /** Find the index of the `>` ending a tag, respecting quotes. -1 if incomplete. */
  static _tagEnd(s) {
    let quote = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>') return i;
    }
    return -1;
  }

  // Decide where the shim markers go, matching rewriteHtml: after
  // <head> when there is one. A leading <html> tag is held for one
  // tag so a following <head> still gets the injection; anything else
  // gets the markers prepended before it.
  _maybeInject(tag, isOpening) {
    if (!this.shimPending || !isOpening) return null;
    const name = tag.slice(1).match(/^[a-zA-Z][a-zA-Z0-9-]*/)?.[0].toLowerCase();
    if (!name || name.startsWith('!') || name.startsWith('?')) return null;
    const marker = `<script>window.__PROXIO_X_ORIGIN__=${JSON.stringify(new URL(this.base).origin)};window.__PROXIO_X_PAGE_URL__=${JSON.stringify(this.base)};</script><script>${SHIM}</script>`;
    if (name === 'head') {
      this.shimPending = false;
      return { mode: 'after', marker };
    }
    if (name === 'html' && !this.htmlHeld) {
      this.htmlHeld = true;
      return { mode: 'hold' };
    }
    this.shimPending = false;
    return { mode: 'before', marker };
  }

  write(chunk) {
    if (this.done) return '';
    this.pending += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    let out = '';
    for (;;) {
      if (this.rawTag) {
        const closeRe = new RegExp(`</${this.rawTag}\\s*>`, 'i');
        const m = this.pending.match(closeRe);
        if (!m) {
          if (this.rawTag === 'style') {
            // <style> bodies must be collected whole before
            // rewriteCssUrls runs; emitting early would bypass it.
            // Cap the hold so a malformed document cannot buffer
            // without bound.
            if (this.pending.length > 1024 * 1024) {
              out += this._emit(this.pending);
              this.pending = '';
              this.rawTag = null;
            }
            break;
          }
          // Not closed yet: emit everything except a holdback long
          // enough to catch a closing tag straddling the next chunk.
          // (Script/textarea/title bodies are verbatim, so early
          // emission is safe.)
          const hold = Math.min(16, this.pending.length);
          out += this._emit(this.pending.slice(0, this.pending.length - hold));
          this.pending = this.pending.slice(this.pending.length - hold);
          break;
        }
        const body = this.pending.slice(0, m.index);
        const closing = m[0];
        const isStyle = this.rawTag === 'style';
        this.rawTag = null;
        out += this._emit(isStyle ? rewriteCssUrls(body, this.base, this.makeProxyUrl) : body);
        out += this._emit(closing);
        this.pending = this.pending.slice(m.index + closing.length);
        continue;
      }

      const lt = this.pending.indexOf('<');
      if (lt === -1) {
        out += this._emit(this.pending);
        this.pending = '';
        break;
      }
      if (lt > 0) {
        out += this._emit(this.pending.slice(0, lt));
        this.pending = this.pending.slice(lt);
        continue;
      }
      // pending starts with '<'
      if (this.pending.startsWith('<!--')) {
        const end = this.pending.indexOf('-->');
        if (end === -1) break; // wait for the rest of the comment
        out += this._emit(this.pending.slice(0, end + 3));
        this.pending = this.pending.slice(end + 3);
        continue;
      }
      if (this.pending.length < 2) break; // need more bytes to classify
      const c2 = this.pending[1];
      if (c2 === '!' || c2 === '?') {
        // Doctype / declaration / PI: emit verbatim once complete.
        const end = HtmlStreamRewriter._tagEnd(this.pending);
        if (end === -1) break;
        out += this._emit(this.pending.slice(0, end + 1));
        this.pending = this.pending.slice(end + 1);
        continue;
      }
      const nameMatch = this.pending.match(/^<\/?([a-zA-Z][a-zA-Z0-9-]*)/);
      if (!nameMatch) break; // stray '<' — wait for more
      const tagName = nameMatch[1].toLowerCase();
      const end = HtmlStreamRewriter._tagEnd(this.pending);
      if (end === -1) {
        if (this.pending.length > 65536) {
          // Malformed/unclosed tag: emit as-is rather than hold forever.
          out += this._emit(this.pending);
          this.pending = '';
          break;
        }
        break;
      }
      const tag = this.pending.slice(0, end + 1);
      this.pending = this.pending.slice(end + 1);
      const isOpening = c2 !== '/';
      if (RAW_TAGS.has(tagName) && isOpening && !/\/\s*>$/.test(tag)) {
        // Rewrite only the opening tag's attributes, then switch to
        // raw mode for the body (verbatim, except <style> CSS).
        const rewritten = rewriteAttrRefs(tag, this.base, this.makeProxyUrl);
        const inj = this._maybeInject(rewritten, true);
        if (inj && inj.mode === 'hold') {
          this.held.push(rewritten);
        } else if (inj) {
          out += this._flushHeld();
          if (inj.mode === 'before') out += inj.marker;
          out += this._emit(rewritten) + (inj.mode === 'after' ? inj.marker : '');
        } else {
          out += this._emit(rewritten);
        }
        this.rawTag = tagName;
        continue;
      }
      const rewritten = rewriteSegment(tag, this.base, this.makeProxyUrl);
      const inj = this._maybeInject(rewritten, isOpening);
      if (inj && inj.mode === 'hold') {
        this.held.push(rewritten);
      } else if (inj) {
        out += this._flushHeld();
        if (inj.mode === 'before') out += inj.marker;
        out += this._emit(rewritten) + (inj.mode === 'after' ? inj.marker : '');
      } else {
        out += this._emit(rewritten);
      }
    }
    return out;
  }

  end() {
    this.done = true;
    let rest = this.pending;
    this.pending = '';
    if (this.rawTag) {
      // Unterminated raw element: pass the remainder through verbatim.
      rest = rest;
    } else if (rest) {
      rest = rewriteSegment(rest, this.base, this.makeProxyUrl);
    }
    if (this.shimPending) {
      // No <head>/<html> and no other opening tag ever arrived (or a
      // bare fragment): prepend the shim markers to whatever we have.
      const marker = `<script>window.__PROXIO_X_ORIGIN__=${JSON.stringify(new URL(this.base).origin)};window.__PROXIO_X_PAGE_URL__=${JSON.stringify(this.base)};</script><script>${SHIM}</script>`;
      return marker + this._flushHeld() + rest;
    }
    return this._flushHeld() + rest;
  }
}

function contentTypeKind(contentType = '', urlPath = '') {
  const ct = contentType.toLowerCase().split(';')[0].trim();
  if (ct === 'text/html' || ct === 'application/xhtml+xml') return 'html';
  if (ct === 'text/css') return 'css';
  if (ct === 'image/svg+xml') return 'svg';
  if (ct === 'text/javascript' || ct === 'application/javascript' || ct === 'application/x-javascript' ||
      ct === 'text/ecmascript' || ct === 'application/ecmascript' || ct === 'text/jscript' || ct === 'application/jscript') return 'js';
  // Extension-first fallback: some CDNs/static hosts serve .js bundles
  // as application/octet-stream, text/plain, or with no content-type
  // at all. Such bundles still need import rewriting, or their lazy
  // chunks resolve against the proxy URL instead of through /proxy.
  // Only a known non-script type (media, documents, JSON, …) opts out.
  if (/\.(?:js|mjs|cjs)(?:[?#].*)?$/i.test(urlPath)) {
    const nonScript = /^(image|audio|video|font)\//.test(ct) ||
      ['application/json', 'application/pdf', 'application/xml', 'text/xml', 'application/msword', 'application/vnd.ms-excel'].includes(ct);
    if (!nonScript) return 'js';
  }
  return null; // binary / other: stream through untouched
}

/**
 * Rewrite module import specifiers in a JS bundle so dynamic `import()`
 * and `export ... from` resolve through the proxy. Webpack/Vite lazy
 * chunks load this way; without rewriting, `./chunk.js` resolves
 * against the /proxy URL and 404s. String literals and comments are
 * shielded first so a string containing "import('x')" is not rewritten.
 * Only relative / absolute-path / http(s) specifiers are rewritten;
 * bare specifiers (`three`, `react`) resolve via import maps.
 */
// Skip over a string/template literal starting at index i, honouring
// escapes and nested templates inside ${...}. Returns the index just
// past the closing quote/backtick (or end of input if unterminated).
function skipStringLiteral(s, i) {
  const q = s[i];
  let j = i + 1;
  while (j < s.length) {
    if (s[j] === '\\') j += 2;
    else if (s[j] === q) return j + 1;
    else j += 1;
  }
  return j;
}
function skipTemplateLiteral(s, i) {
  let j = i + 1; // past the opening backtick
  while (j < s.length) {
    if (s[j] === '\\') { j += 2; continue; }
    if (s[j] === '`') return j + 1;
    if (s[j] === '$' && s[j + 1] === '{') { j = skipTemplateExpr(s, j + 2); continue; }
    j += 1;
  }
  return j;
}
function skipTemplateExpr(s, j) {
  // j is just after '${'. Returns the index just past the matching '}'.
  let depth = 1;
  while (j < s.length && depth > 0) {
    const c = s[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '`') { j = skipTemplateLiteral(s, j); continue; }
    if (c === '"' || c === "'") { j = skipStringLiteral(s, j); continue; }
    if (c === '/' && s[j + 1] === '/') { const k = s.indexOf('\n', j); j = k === -1 ? s.length : k; continue; }
    if (c === '/' && s[j + 1] === '*') { const k = s.indexOf('*/', j + 2); j = k === -1 ? s.length : k + 2; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    j += 1;
  }
  return j;
}

function rewriteJsImports(js, baseUrl, makeProxyUrl = proxyUrl) {
  const source = String(js);
  // Char-class lookup tables for the per-character hot loop: regex
  // .test() calls on every byte of a multi-MB bundle were the
  // dominant cost. Codes >= 256 fall back to the regexes (JS source
  // is almost entirely ASCII, so the fallback is nearly never hit).
  const WORD_CODES = new Uint8Array(256);
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_$') WORD_CODES[ch.charCodeAt(0)] = 1;
  const SPACE_CODES = new Uint8Array(256);
  for (const ch of '\t\n\v\f\r \u00a0') SPACE_CODES[ch.charCodeAt(0)] = 1;
  const isWordChar = (c) => { const code = c.charCodeAt(0); return code < 256 ? WORD_CODES[code] === 1 : /[A-Za-z0-9_$]/.test(c); };
  const isSpaceChar = (c) => { const code = c.charCodeAt(0); return code < 256 ? SPACE_CODES[code] === 1 : /\s/.test(c); };
  const isRelative = (spec) => /^(?:\.{1,2}\/|https?:\/\/|\/)/.test(spec);
  const swap = (spec) => (isRelative(spec) ? rewriteRef(baseUrl, spec, makeProxyUrl) : spec);
  const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'yield', 'await', 'do', 'else', 'instanceof']);

  let out = '';
  let i = 0;
  let word = '';
  let lastWord = ''; // last completed identifier, survives whitespace
  let prevSig = ''; // last significant token: punctuation, keyword, 'ident', 'str', or 'regex'
  let lastNonSpace = ''; // last non-whitespace char before the current word
  let wordPrev = ''; // char preceding the current word (member-access check)
  // Dynamic import() handling: webpack chunk URLs are computed at
  // runtime (e.g. `import(p + u(258))`), so literal rewriting alone
  // cannot catch them — the browser then resolves them against the
  // /proxy URL and gets the SPA fallback HTML instead of JS. Every
  // import(...) argument is therefore wrapped in
  // __proxioXImport("<this bundle's target URL>", <expr>), which the
  // shim resolves against the baked-in base and proxies. Static
  // `from` / bare `import 'x'` literals are still rewritten directly.
  let importArg = null; // non-null while capturing an import(...) argument
  let importDepth = 0;
  let argPrev = '('; // last significant token inside an import(...) argument
  const emit = (text) => { if (importArg !== null) importArg += text; else out += text; };
  const flushWord = () => {
    if (word) {
      lastWord = word;
      // Keep import/from visible as prevSig so the next string literal
      // can be recognised as an import specifier.
      prevSig = REGEX_KEYWORDS.has(word) || word === 'import' || word === 'from' ? word : 'ident';
      word = '';
    }
  };
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1] || '';
    if (c === '/' && next === '/') {
      let j = source.indexOf('\n', i);
      if (j === -1) j = source.length;
      emit(source.slice(i, j));
      i = j;
      continue;
    }
    if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const j = end === -1 ? source.length : end + 2;
      emit(source.slice(i, j));
      i = j;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < source.length) {
        if (source[j] === '\\') j += 2;
        else if (source[j] === c) { j += 1; break; }
        else j += 1;
      }
      const literal = source.slice(i, j);
      // Strings in `from` / bare-import position are static specifiers:
      // rewrite them directly. (Dynamic import() arguments are captured
      // whole by the importArg mechanism below.)
      const isSpecifier = importArg === null && (prevSig === 'from' || prevSig === 'import');
      if (isSpecifier && literal.length >= 2) {
        emit(c + swap(literal.slice(1, -1)) + c);
      } else {
        emit(literal);
      }
      i = j;
      flushWord();
      prevSig = 'str';
      argPrev = 'str';
      continue;
    }
    if (c === '`') {
      // Template literal: pass through whole, honouring nested
      // templates inside ${...} — a naive depth counter swallows the
      // rest of the file as one "template" on nested ${`...${}...`} and
      // then misses every import() after it (the real bloxd.io
      // bundle desynced this way).
      let j = skipTemplateLiteral(source, i);
      emit(source.slice(i, j));
      i = j;
      flushWord();
      prevSig = 'str';
      argPrev = 'str';
      continue;
    }
    // Regex vs. division: prevSig is only updated when a word is
    // flushed, so while a word is still accumulating (e.g. the `1`
    // in `iV = 1/0`) prevSig is stale (still `=`) and would wrongly
    // flag division as a regex — the real bloxd.io bundle desynced
    // here, swallowing ~680 chars of code as one "regex". A pending
    // non-keyword word (identifier or number) therefore means
    // division; a pending regex keyword (return/typeof/...) or an
    // empty word with a regex-allowed prevSig means a regex literal.
    // The regex test only matters when this char is '/', so run it
    // lazily: testing every character of a multi-MB bundle wasted a
    // regex evaluation per byte for a branch that almost never fires.
    if (c === '/' && (REGEX_KEYWORDS.has(word) ||
        (word === '' && /^(?:$|\(|,|=|:|\[|!|&|\||\?|{|}|;|return|typeof|case|in|of|new|delete|void|yield|await|do|else|instanceof)$/.test(importArg !== null ? argPrev : prevSig)))) {
      // Regex literal: pass through until the closing slash (outside []).
      let j = i + 1;
      let inClass = false;
      while (j < source.length) {
        if (source[j] === '\\') j += 2;
        else if (source[j] === '[') { inClass = true; j += 1; }
        else if (source[j] === ']') { inClass = false; j += 1; }
        else if (source[j] === '/' && !inClass) {
          j += 1;
          while (j < source.length && /[a-z]/i.test(source[j])) j += 1;
          break;
        } else j += 1;
      }
      emit(source.slice(i, j));
      i = j;
      flushWord();
      prevSig = 'regex';
      argPrev = 'regex';
      continue;
    }
    if (importArg !== null) {
      // Capturing an import(...) argument: track paren depth only on
      // bare chars (strings/templates/comments/regexes were consumed
      // whole above, so their parens cannot close the call early).
      // argPrev tracks the last significant token so `/` inside the
      // argument is still recognised as a regex vs. division.
      if (c === '(') {
        importDepth += 1;
        importArg += c;
        argPrev = '(';
      } else if (c === ')') {
        importDepth -= 1;
        if (importDepth === 0) {
          out += importArg + '))';
          importArg = null;
        } else {
          importArg += c;
        }
        argPrev = ')';
      } else if (isWordChar(c)) {
        importArg += c;
        argPrev = 'ident';
      } else if (!isSpaceChar(c)) {
        importArg += c;
        argPrev = c;
      } else {
        importArg += c;
      }
      i += 1;
      continue;
    }
    if (isWordChar(c)) {
      if (!word) wordPrev = lastNonSpace;
      word += c;
      out += c;
    } else {
      flushWord();
      if (!isSpaceChar(c)) {
        if (c === '(' && lastWord === 'import' && wordPrev !== '.') {
          // Begin capturing: emit the wrapper prefix now (the `import`
          // word itself was already emitted), the argument (and its
          // closing paren) when the call closes.
          out += '(__proxioXImport(' + JSON.stringify(baseUrl) + ', ';
          importArg = '';
          importDepth = 1;
          lastWord = '';
          prevSig = '(';
          i += 1;
          continue;
        }
        if (c !== '(') lastWord = '';
        lastNonSpace = c;
        prevSig = c;
      }
      out += c;
    }
    i += 1;
  }
  if (importArg !== null) {
    // Unterminated import( (malformed input): flush what we captured
    // verbatim rather than dropping code.
    out += importArg;
  }
  return out;
}

function rewriteBody(kind, body, baseUrl, makeProxyUrl = proxyUrl) {
  if (kind === 'html') return rewriteHtml(body, baseUrl, makeProxyUrl);
  if (kind === 'css') return rewriteCssUrls(body, baseUrl, makeProxyUrl);
  if (kind === 'js') return rewriteJsImports(body, baseUrl, makeProxyUrl);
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
  rewriteJsImports,
  rewriteBody,
  contentTypeKind,
  HtmlStreamRewriter,
};
