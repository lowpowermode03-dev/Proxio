'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const zlib = require('node:zlib');

const config = require('./config');
const { ProxyError, validatedLookup, validateAndResolve } = require('./ssrf');
const { CookieJar } = require('./cookies');
const { fromBase64Url, proxyUrl, contentTypeKind, rewriteBody } = require('./rewriter');

const jar = new CookieJar();
setInterval(() => jar.prune(), 60_000).unref?.();

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'cookie',
  'set-cookie',
  'content-length',
]);

function getSessionId(req, res) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_sid=([^;]+)/);
  if (match) return decodeURIComponent(match[1]);
  const id = crypto.randomBytes(16).toString('hex');
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `proxio_sid=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${secure}`);
  return id;
}

function decodeTarget(req) {
  const raw = req.query.u || req.query.url;
  if (!raw || typeof raw !== 'string') {
    throw new ProxyError('Missing target URL. Use /proxy?u=<base64url-encoded URL>.', 400);
  }
  let decoded;
  try {
    decoded = fromBase64Url(raw);
    // Accept any scheme-looking decode (so file://, ftp:// etc. reach the
    // protocol allowlist and are rejected there); plain-URL fallback otherwise.
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(decoded)) decoded = raw;
  } catch {
    decoded = raw;
  }
  return decoded;
}

function checkAccessToken(req) {
  if (!config.accessToken) return;
  const supplied = req.query.t || req.headers['x-proxio-token'];
  if (supplied !== config.accessToken) {
    throw new ProxyError(
      'This Proxio instance requires an access token. Open it with ?t=<your token> once.',
      403,
    );
  }
}

function unproxyHeaderValue(value) {
  // Referer / Origin sent by the proxied page points at the Proxio origin.
  // Map /proxy?u=… values back to the real origin so upstream sites see a
  // plausible referer instead of the proxy.
  if (!value || typeof value !== 'string') return value;
  const match = value.match(/\/proxy\?u=([^&#]+)/);
  if (!match) return value;
  try {
    const decoded = fromBase64Url(match[1]);
    if (/^https?:\/\//i.test(decoded)) return decoded;
  } catch {}
  return value;
}

function isSelfUrl(value, selfOrigin) {
  return Boolean(selfOrigin) && (value === selfOrigin || value.startsWith(`${selfOrigin}/`));
}

function buildUpstreamHeaders(req, target, selfOrigin) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower.startsWith('sec-fetch-') || lower === 'accept-encoding') continue;
    if (lower === 'referer' || lower === 'origin') {
      const unproxied = unproxyHeaderValue(value);
      // A bare Proxio-origin referer/origin is not the real page: drop it
      // rather than leak the proxy origin to the upstream (sign-in flows
      // commonly reject mismatched Origin). A real external referer is kept.
      if (unproxied && !isSelfUrl(unproxied, selfOrigin)) headers[key] = unproxied;
      continue;
    }
    headers[key] = value;
  }
  headers.host = target.host;
  // A browser submitting a form / fetch to the target would send the
  // target's own origin. Mirror that so auth endpoints do not see a
  // cross-origin POST coming from the proxy.
  if (req.method !== 'GET' && req.method !== 'HEAD') headers.origin = target.origin;
  // Request uncompressed bodies so buffered responses can be rewritten
  // reliably. Simpler and safer than re-encoding gzip/br on the way back.
  headers['accept-encoding'] = 'identity';
  if (config.userAgentOverride) headers['user-agent'] = config.userAgentOverride;
  return headers;
}

function decodeBuffered(buffer, encoding) {
  // Upstream may ignore `Accept-Encoding: identity` and still send a
  // compressed body; decompress before rewriting instead of corrupting it.
  switch (String(encoding || '').toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.gunzipSync(buffer);
    case 'deflate':
      return zlib.inflateSync(buffer);
    case 'br':
      return zlib.brotliDecompressSync(buffer);
    default:
      return buffer;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > config.maxBodyBytes) {
        reject(new ProxyError('Request body is too large to proxy.', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function errorPage(res, status, title, message, { isDocument = true } = {}) {
  if (!isDocument) return res.status(status).type('text/plain').send(`${title}\n\n${message}`);
  // Plain, browser-like error page (Chrome-style: icon, heading, reason, retry).
  res.status(status).type('text/html').send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — Proxio</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#202124;color:#E8EAED;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px}
.wrap{max-width:520px;text-align:center}
.mark{width:44px;height:44px;border-radius:11px;background:#111111;display:inline-grid;place-items:center;color:#fff;font-size:20px}
h1{font-size:22px;font-weight:500;margin:18px 0 8px}
p{color:#9AA0A6;line-height:1.6;margin:0 0 22px}
button{background:#111111;color:#fff;border:0;border-radius:999px;padding:10px 22px;font-size:14px;cursor:pointer}
button:hover{filter:brightness(1.1)}
</style></head>
<body><div class="wrap"><span class="mark">P</span>
<h1>${title}</h1><p>${message}</p>
<button onclick="location.reload()">Reload</button>
<p style="font-size:13px;margin-top:22px">The site may block proxies, require login, or be temporarily down.</p>
</div></body></html>`);
}

function fetchUpstream({ method, target, headers, body, sessionId }) {
  return new Promise((resolve, reject) => {
    const lib = target.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: target.pathname + target.search,
        method,
        headers,
        lookup: validatedLookup,
        timeout: config.timeoutMs,
      },
      (upstream) => resolve(upstream),
    );
    req.on('timeout', () => req.destroy(new ProxyError(`Upstream took longer than ${config.timeoutMs}ms to respond.`, 504)));
    req.on('error', (err) => {
      if (err instanceof ProxyError) reject(err);
      else reject(new ProxyError(`Could not reach ${target.host}: ${err.message}`, 502));
    });
    if (body && body.length) req.write(body);
    req.end();
  });
}

async function handleProxy(req, res) {
  const isDocument =
    req.headers['sec-fetch-dest'] === 'document' ||
    (req.method === 'GET' && String(req.headers.accept || '').includes('text/html'));
  try {
    checkAccessToken(req);
    const decoded = decodeTarget(req);
    const selfOrigin = `${req.protocol}://${req.get('host')}`;
    const { url: target } = await validateAndResolve(decoded, {
      allowPrivate: config.allowPrivate,
      selfOrigin,
    });

    const sessionId = getSessionId(req, res);
    const body = req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req);

    const headers = buildUpstreamHeaders(req, target, selfOrigin);
    const cookieHeader = jar.getHeader(sessionId, target.hostname, target.pathname, target.protocol === 'https:');
    if (cookieHeader) headers.cookie = cookieHeader;

    const upstream = await fetchUpstream({ method: req.method, target, headers, body, sessionId });

    // Store cookies server-side; never forward them to the browser.
    if (upstream.headers['set-cookie']) {
      jar.setFromHeaders(sessionId, target.hostname, target.pathname, upstream.headers['set-cookie']);
    }

    // Redirects: send the browser back through the proxy so relative /
    // protocol-relative targets stay proxied and each hop is re-validated.
    const status = upstream.statusCode;
    if ([301, 302, 303, 307, 308].includes(status) && upstream.headers.location) {
      const next = new URL(upstream.headers.location, target);
      upstream.resume();
      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        return errorPage(res, 502, 'Blocked redirect', `The site redirected to a non-web protocol (${next.protocol}).`, { isDocument });
      }
      // 303 (and 301/302 for POST) must switch to GET in the browser.
      const nextUrl = proxyUrl(next.href, req.query.t || '');
      res.writeHead(status, { location: nextUrl, 'x-proxio-proxy': '1' });
      return res.end();
    }

    const contentType = upstream.headers['content-type'] || '';
    const kind = contentTypeKind(contentType);
    const shouldBuffer = kind !== null && methodMayHaveBody(req.method);

    // Clean response headers: drop framing/CSP so proxied documents can be
    // displayed inside Proxio (the user explicitly navigated here), drop
    // set-cookie (handled server-side), and hop-by-hop headers.
    const outHeaders = {};
    for (const [key, value] of Object.entries(upstream.headers)) {
      const lower = key.toLowerCase();
      if (
        HOP_BY_HOP.has(lower) ||
        lower === 'x-frame-options' ||
        lower === 'content-security-policy' ||
        lower === 'content-security-policy-report-only' ||
        lower === 'cross-origin-embedder-policy' ||
        lower === 'cross-origin-opener-policy' ||
        lower === 'cross-origin-resource-policy'
      ) {
        continue;
      }
      outHeaders[key] = value;
    }
    outHeaders['x-proxio-proxy'] = '1';
    outHeaders['x-proxio-origin'] = target.origin;
    outHeaders['x-proxio-final-url'] = target.href;

    if (!shouldBuffer) {
      res.writeHead(status, outHeaders);
      upstream.pipe(res);
      upstream.on('error', () => res.destroy());
      return;
    }

    // Buffered, rewritable response (HTML / CSS / SVG).
    const chunks = [];
    let size = 0;
    let tooBig = false;
    upstream.on('data', (chunk) => {
      if (tooBig) return;
      size += chunk.length;
      if (size > config.maxRewriteBytes) {
        tooBig = true;
        return;
      }
      chunks.push(chunk);
    });
    upstream.on('error', (err) => {
      if (!res.headersSent) errorPage(res, 502, 'Connection failed', err.message, { isDocument });
    });
    upstream.on('end', () => {
      if (res.headersSent || res.writableEnded) return;
      if (tooBig) {
        // Too large to rewrite safely: stream-style raw passthrough of the
        // headers (body already consumed, so return an explanatory error
        // rather than a truncated document).
        return errorPage(
          res,
          502,
          'Page too large to rewrite',
          `This response exceeds Proxio's ${Math.round(config.maxRewriteBytes / 1024 / 1024)} MB rewrite limit.`,
          { isDocument },
        );
      }
      let rewritten;
      try {
        const text = decodeBuffered(Buffer.concat(chunks), upstream.headers['content-encoding']).toString('utf8');
        rewritten = rewriteBody(kind, text, target.href, (u) => proxyUrl(u, req.query.t || ''));
      } catch (err) {
        return errorPage(res, 502, 'Could not decode page', err.message, { isDocument });
      }
      delete outHeaders['content-length'];
      delete outHeaders['content-encoding'];
      res.writeHead(status, outHeaders);
      res.end(rewritten);
    });
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (err instanceof ProxyError) {
      return errorPage(res, err.status, err.status >= 500 ? 'Could not load page' : 'Blocked by Proxio', err.message, { isDocument });
    }
    console.error('[Proxio] proxy error:', err);
    return errorPage(res, 502, 'Could not load page', err.message || 'Unknown proxy error.', { isDocument });
  }
}

function methodMayHaveBody(method) {
  return !['HEAD'].includes(String(method).toUpperCase());
}

function clearCookies(req, res) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_sid=([^;]+)/);
  if (match) {
    try {
      jar.clearSession(decodeURIComponent(match[1]));
    } catch {}
  }
  res.json({ ok: true });
}

function attachWebSocket(server) {
  server.on('upgrade', async (req, socket, head) => {
    try {
      const parsed = new URL(req.url, `http://${req.headers.host}`);
      if (parsed.pathname !== '/proxy-ws') {
        socket.destroy();
        return;
      }
      const target = decodeTarget({ query: Object.fromEntries(parsed.searchParams) });
      const wsUrl = new URL(target);
      if (wsUrl.protocol !== 'ws:' && wsUrl.protocol !== 'wss:') {
        socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        socket.destroy();
        return;
      }
      await validateAndResolve(wsUrl.href.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:'), {
        allowPrivate: config.allowPrivate,
      });
      if (config.accessToken && parsed.searchParams.get('t') !== config.accessToken) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      const isSecure = wsUrl.protocol === 'wss:';
      const upstreamSocket = isSecure
        ? tls.connect({ host: wsUrl.hostname, port: Number(wsUrl.port || 443), servername: wsUrl.hostname, lookup: validatedLookup })
        : net.connect({ host: wsUrl.hostname, port: Number(wsUrl.port || 80), lookup: validatedLookup });

      // Give the upstream the target's cookies (server-side jar), not the
      // browser's proxio_sid, and present the target origin like a real
      // browser connecting to the site directly.
      const sidMatch = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_sid=([^;]+)/);
      const wsCookie = sidMatch
        ? jar.getHeader(decodeURIComponent(sidMatch[1]), wsUrl.hostname, wsUrl.pathname, isSecure)
        : undefined;

      const forwardHandshake = () => {
        const lines = [`GET ${wsUrl.pathname}${wsUrl.search} HTTP/1.1`, `Host: ${wsUrl.host}`, `Origin: ${wsUrl.origin}`];
        for (const [k, v] of Object.entries(req.headers)) {
          const lower = k.toLowerCase();
          if (['host', 'connection', 'content-length', 'cookie', 'origin'].includes(lower)) continue;
          lines.push(`${k}: ${v}`);
        }
        if (wsCookie) lines.push(`Cookie: ${wsCookie}`);
        upstreamSocket.write(lines.join('\r\n') + '\r\n\r\n');
        if (head?.length) upstreamSocket.write(head);
      };
      upstreamSocket.on('connect', forwardHandshake);
      upstreamSocket.on('secureConnect', forwardHandshake);
      upstreamSocket.on('error', () => socket.destroy());
      socket.on('error', () => upstreamSocket.destroy());
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    } catch (err) {
      socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      socket.destroy();
    }
  });
}

module.exports = { handleProxy, clearCookies, attachWebSocket, jar, errorPage };
