'use strict';

/* "Download page" (Ctrl+S style): fetch a page plus its assets through the
   SSRF-guarded fetcher, rewrite local references to files inside the zip,
   and return a single .zip download:
     index.html
     assets/<host>/<name>-<hash><ext>
   Only assets the server actually fetched are bundled; anything that
   failed is left as its original absolute URL in the HTML. */

const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const config = require('./config');
const { ProxyError, validatedLookup, validateAndResolve } = require('./ssrf');
const { createZip } = require('./zip');
const { fromBase64Url } = require('./rewriter');

const MAX_FILES = intEnv('PROXIO_DOWNLOAD_MAX_FILES', 200);
const MAX_TOTAL_BYTES = intEnv('PROXIO_DOWNLOAD_MAX_BYTES', 50 * 1024 * 1024);
const CONCURRENCY = 6;

function intEnv(name, fallback) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function decodeTarget(req) {
  const raw = req.query.u || req.query.url;
  if (!raw || typeof raw !== 'string') throw new ProxyError('Missing target URL.', 400);
  try {
    const decoded = fromBase64Url(raw);
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(decoded)) return decoded;
  } catch {}
  return raw;
}

function fetchRaw(targetUrl, { method = 'GET', maxBytes = MAX_TOTAL_BYTES } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(targetUrl); } catch { reject(new ProxyError('Invalid URL.', 400)); return; }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(new ProxyError('Only http:// and https:// can be downloaded.', 400));
      return;
    }
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname + target.search,
        method,
        headers: {
          host: target.host,
          'user-agent': config.userAgentOverride || 'Mozilla/5.0 (compatible; Proxio/1.0)',
          'accept-encoding': 'identity',
          'accept': '*/*',
        },
        lookup: validatedLookup,
        timeout: config.timeoutMs,
      },
      (upstream) => {
        const chunks = [];
        let size = 0;
        upstream.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            upstream.destroy();
            reject(new ProxyError(`Response from ${target.host} is too large to download.`, 413));
            return;
          }
          chunks.push(chunk);
        });
        upstream.on('end', () => {
          let body = Buffer.concat(chunks);
          // Upstreams may ignore `Accept-Encoding: identity` and still
          // compress; store the decompressed bytes (and drop the header
          // so downstream CSS/HTML handling sees plain text).
          const encoding = String(upstream.headers['content-encoding'] || '').toLowerCase();
          try {
            if (encoding === 'gzip' || encoding === 'x-gzip') body = zlib.gunzipSync(body);
            else if (encoding === 'deflate') body = zlib.inflateSync(body);
            else if (encoding === 'br') body = zlib.brotliDecompressSync(body);
            else if (encoding && encoding !== 'identity') {
              reject(new ProxyError(`Unsupported content-encoding “${encoding}” from ${target.host}.`, 502));
              return;
            }
          } catch (err) {
            reject(err instanceof ProxyError ? err : new ProxyError(`Could not decompress response from ${target.host}.`, 502));
            return;
          }
          const headers = { ...upstream.headers };
          delete headers['content-encoding'];
          delete headers['content-length'];
          resolve({ status: upstream.statusCode, headers, body });
        });
        upstream.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new ProxyError(`Upstream took longer than ${config.timeoutMs}ms.`, 504)));
    req.on('error', (err) => reject(err instanceof ProxyError ? err : new ProxyError(`Could not reach ${target.host}: ${err.message}`, 502)));
    req.end();
  });
}

async function fetchFollowingRedirects(url, opts) {
  let current = url;
  for (let hop = 0; hop < 5; hop++) {
    // Validate each hop (SSRF), then fetch by absolute URL.
    await validateAndResolve(current, { allowPrivate: config.allowPrivate });
    const res = await fetchRaw(current, opts);
    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      current = new URL(res.headers.location, current).href;
      continue;
    }
    return { ...res, finalUrl: current };
  }
  throw new ProxyError('Too many redirects.', 502);
}

function localPathFor(url) {
  const u = new URL(url);
  const hash = crypto.createHash('sha1').update(url).digest('hex').slice(0, 10);
  const rawName = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || 'file');
  const safe = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'file';
  const dot = safe.lastIndexOf('.');
  const name = dot > 0 ? `${safe.slice(0, dot)}-${hash}${safe.slice(dot)}` : `${safe}-${hash}`;
  return `assets/${u.hostname}/${name}`;
}

const SKIP = /^(data|blob|javascript|mailto|tel|sms|about):/i;
function resolveRef(base, ref) {
  if (!ref || ref.startsWith('#') || SKIP.test(ref)) return null;
  try {
    const u = new URL(ref, base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.href;
  } catch { return null; }
}

function collectFromHtml(html, base) {
  const urls = new Set();
  const add = (ref) => { const resolved = resolveRef(base, ref); if (resolved) urls.add(resolved); };
  for (const m of html.matchAll(/\b(?:src|href|poster|data|cite|background)\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  for (const m of html.matchAll(/\bsrcset\s*=\s*["']([^"']+)["']/gi)) {
    if (!m[1].includes('data:')) m[1].split(',').forEach((e) => add(e.trim().split(/\s+/)[0]));
  }
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) collectFromCss(m[1], base, urls);
  for (const m of html.matchAll(/\sstyle\s*=\s*["']([^"']*)["']/gi)) collectFromCss(m[1], base, urls);
  return urls;
}
function collectFromCss(css, base, urls) {
  for (const m of css.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi)) {
    const resolved = resolveRef(base, m[1]); if (resolved) urls.add(resolved);
  }
  for (const m of css.matchAll(/@import\s+['"]([^'"]+)['"]/gi)) {
    const resolved = resolveRef(base, m[1]); if (resolved) urls.add(resolved);
  }
}

/** Rewrite refs in `text` (HTML or CSS) to local zip paths. `toLocal` maps
    absolute URL -> zip path (or null when not bundled). Paths are made
    relative to the file that contains the reference. */
function rewriteWithMap(text, base, fromPath, toLocal, isCss) {
  const rel = (zipPath) => {
    const fromDir = fromPath.split('/').slice(0, -1).join('/');
    const relPath = require('node:path').posix.relative(fromDir || '.', zipPath);
    return relPath.startsWith('.') ? relPath : './' + relPath;
  };
  const swap = (ref) => {
    const resolved = resolveRef(base, ref);
    if (!resolved) return ref;
    const local = toLocal(resolved);
    return local ? rel(local) : ref;
  };
  if (isCss) {
    return String(text)
      .replace(/url\(\s*(['"]?)([^'")\s]+)\1\s*\)/gi, (m, q, ref) => `url(${q}${swap(ref)}${q})`)
      .replace(/@import\s+(['"])([^'"]+)\1/gi, (m, q, ref) => `@import ${q}${swap(ref)}${q}`);
  }
  let out = String(text);
  out = out.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(/(\b(?:src|href|poster|data|cite|background)\s*=\s*)(["'])([^"']*)\2/gi,
    (m, prefix, q, ref) => `${prefix}${q}${swap(ref)}${q}`);
  out = out.replace(/(\bsrcset\s*=\s*)(["'])([^"']*)\2/gi, (m, prefix, q, value) => {
    if (value.includes('data:')) return m;
    return `${prefix}${q}${value.split(',').map((e) => {
      const [ref, ...d] = e.trim().split(/\s+/);
      return ref ? [swap(ref), ...d].join(' ') : e;
    }).join(', ')}${q}`;
  });
  out = out.replace(/(\sstyle\s*=\s*)(["'])([^"']*)\2/gi,
    (m, prefix, q, value) => `${prefix}${q}${rewriteWithMap(value, base, fromPath, toLocal, true)}${q}`);
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi,
    (m, css) => m.replace(css, rewriteWithMap(css, base, fromPath, toLocal, true)));
  return out;
}

async function runPool(items, size, fn) {
  const results = [];
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]);
    }
  }));
  return results;
}

async function handleDownload(req, res) {
  try {
    if (config.accessToken && req.query.t !== config.accessToken) {
      return res.status(403).json({ error: 'This Proxio instance requires an access token (?t=…).' });
    }
    const raw = decodeTarget(req);
    const selfOrigin = `${req.protocol}://${req.get('host')}`;
    const { url: target } = await validateAndResolve(raw, { allowPrivate: config.allowPrivate, selfOrigin });

    const page = await fetchFollowingRedirects(target.href, { maxBytes: MAX_TOTAL_BYTES });
    const contentType = String(page.headers['content-type'] || '');
    if (!/text\/html|application\/xhtml\+xml/i.test(contentType)) {
      return res.status(415).json({ error: 'That URL does not return an HTML page to download.' });
    }
    if (page.status >= 400) {
      return res.status(502).json({ error: `The site returned HTTP ${page.status}.` });
    }

    const baseUrl = page.finalUrl;
    let assetUrls = [...collectFromHtml(page.body.toString('utf8'), baseUrl)];
    // Also bundle the page favicon, when the site has one.
    const faviconUrl = new URL('/favicon.ico', baseUrl).href;
    if (!assetUrls.includes(faviconUrl)) assetUrls.push(faviconUrl);

    const files = new Map(); // zipPath -> { data, url, type }
    const fetched = new Map(); // absolute url -> zipPath
    let totalBytes = page.body.length;

    // Pass 1: fetch HTML-referenced assets. Pass 2: fetch CSS-referenced
    // assets found in the CSS we just downloaded (one extra round).
    const fetchedCss = [];
    for (let pass = 0; pass < 2 && assetUrls.length; pass++) {
      const todo = assetUrls.filter((u) => !fetched.has(u));
      if (!todo.length) break;
      assetUrls = [];
      const outcomes = await runPool(todo.slice(0, MAX_FILES), CONCURRENCY, async (url) => {
        try {
          const res = await fetchFollowingRedirects(url, { maxBytes: 10 * 1024 * 1024 });
          if (res.status >= 400) return null;
          return { requested: url, url: res.finalUrl, data: res.body, type: String(res.headers['content-type'] || '') };
        } catch { return null; } // missing assets stay as original URLs
      });
      for (const outcome of outcomes) {
        if (!outcome) continue;
        if (totalBytes + outcome.data.length > MAX_TOTAL_BYTES) continue;
        totalBytes += outcome.data.length;
        const path = localPathFor(outcome.url);
        files.set(path, outcome);
        // Map both the requested URL and the final (redirected) URL.
        fetched.set(outcome.url, path);
        if (outcome.requested) fetched.set(outcome.requested, path);
        if (/text\/css/i.test(outcome.type)) fetchedCss.push({ url: outcome.url, body: outcome.data.toString('utf8') });
      }
      if (pass === 0) {
        for (const css of fetchedCss) {
          const found = new Set();
          collectFromCss(css.body, css.url, found);
          assetUrls.push(...found);
        }
      }
    }

    const toLocal = (url) => {
      const u = new URL(url);
      // Map by exact URL, then by origin+pathname (redirected fetches).
      if (fetched.has(url)) return fetched.get(url);
      for (const [fetchedUrl, path] of fetched) {
        try { if (new URL(fetchedUrl).pathname === u.pathname && new URL(fetchedUrl).origin === u.origin) return path; } catch {}
      }
      return null;
    };

    const rewrittenHtml = rewriteWithMap(page.body.toString('utf8'), baseUrl, 'index.html', toLocal, false);
    const entries = [{ name: 'index.html', data: Buffer.from(rewrittenHtml, 'utf8') }];
    for (const [path, outcome] of files) {
      const data = /text\/css/i.test(outcome.type)
        ? Buffer.from(rewriteWithMap(outcome.data.toString('utf8'), outcome.url, path, toLocal, true), 'utf8')
        : outcome.data;
      entries.push({ name: path, data });
    }
    const zip = createZip(entries);
    const host = new URL(baseUrl).hostname.replace(/[^a-zA-Z0-9._-]/g, '_') || 'site';
    res.set({
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${host}.zip"`,
      'X-Proxio-Downloaded-Files': String(entries.length),
      'X-Proxio-Proxy': '1',
    });
    res.end(zip);
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (err instanceof ProxyError) return res.status(err.status).json({ error: err.message });
    console.error('[Proxio] download error:', err);
    return res.status(502).json({ error: err.message || 'Download failed.' });
  }
}

module.exports = { handleDownload };
