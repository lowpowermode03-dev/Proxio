'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const gunzipAsync = promisify(zlib.gunzip);
const inflateAsync = promisify(zlib.inflate);
const brotliDecompressAsync = promisify(zlib.brotliDecompress);
const gzipAsync = promisify(zlib.gzip);

const config = require('./config');
const { ProxyError, validatedLookup, validateAndResolve } = require('./ssrf');
const { CookieJar } = require('./cookies');
const { getRedisClient } = require('./redis');
const { logError } = require('./logger');
const { fromBase64Url, proxyUrl, contentTypeKind, rewriteBody, HtmlStreamRewriter } = require('./rewriter');

const jar = new CookieJar({
  store: config.cookieStore,
  path: config.cookieStorePath,
  redis: getRedisClient(),
});
setInterval(() => jar.prune(), 60_000).unref?.();

// Reuse upstream connections: a page makes dozens of sub-resource
// requests; a fresh TLS handshake per request is the slowest part of
// proxying. Connections are only ever opened after DNS validation, so
// reuse does not weaken the SSRF check.
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, keepAliveTimeout: 5000 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, keepAliveTimeout: 5000 });

// ── Upstream proxy (egress rotation) ───────────────────────────────────
// When config.upstreamProxies is set, proxied traffic leaves through
// those proxies instead of the server's own IP, round-robin per
// request, so sites see a rotating egress IP instead of one flagged
// datacenter address. http/https proxies are used as CONNECT tunnels;
// socks5 proxies get a minimal no-auth handshake implemented here
// (no extra dependency). The target is still SSRF-validated locally
// before chaining; the upstream proxy does its own resolution.
let proxyRotationIndex = 0;
function nextProxies() {
  const list = config.upstreamProxies;
  if (!list.length) return [null, null]; // direct, with the historical one retry
  const start = proxyRotationIndex % list.length;
  proxyRotationIndex += 1;
  return Array.from({ length: list.length }, (_, i) => list[(start + i) % list.length]);
}

function tunnelViaHttpProxy(proxy, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const proxyPort = Number(proxy.port || (proxy.protocol === 'https:' ? 443 : 80));
    const sock = proxy.protocol === 'https:'
      ? tls.connect({ host: proxy.hostname, port: proxyPort, servername: proxy.hostname })
      : net.connect({ host: proxy.hostname, port: proxyPort });
    let settled = false;
    const fail = (err) => { if (settled) return; settled = true; sock.destroy(); reject(err); };
    const onClose = () => fail(new Error('Upstream proxy closed the connection before completing the CONNECT.'));
    sock.once('error', fail);
    // A proxy that drops the connection without an error event must
    // still fail the tunnel instead of hanging the request forever.
    sock.once('close', onClose);
    const sendConnect = () => {
      const lines = [`CONNECT ${targetHost}:${targetPort} HTTP/1.1`, `Host: ${targetHost}:${targetPort}`, 'Proxy-Connection: Keep-Alive'];
      if (proxy.username) {
        const creds = Buffer.from(`${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password || '')}`).toString('base64');
        lines.push(`Proxy-Authorization: Basic ${creds}`);
      }
      lines.push('', '');
      sock.write(lines.join('\r\n'));
    };
    if (proxy.protocol === 'https:') sock.once('secureConnect', sendConnect);
    else sock.once('connect', sendConnect);
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) {
        if (buf.length > 65536) fail(new Error('Upstream proxy sent an oversized CONNECT response.'));
        return;
      }
      const head = buf.subarray(0, idx).toString('latin1');
      if (!/^HTTP\/1\.[01] 200/.test(head)) return fail(new Error(`Upstream proxy refused the tunnel (${head.split('\r\n')[0]}).`));
      const leftover = buf.subarray(idx + 4);
      settled = true;
      sock.removeListener('data', onData);
      sock.removeListener('error', fail);
      sock.removeListener('close', onClose);
      if (leftover.length) sock.unshift(leftover); // first tunneled bytes
      resolve(sock);
    };
    sock.on('data', onData);
  });
}

function socks5Connect(proxy, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(proxy.port || 1080), proxy.hostname);
    let settled = false;
    const fail = (err) => { if (settled) return; settled = true; sock.destroy(); reject(err); };
    const onClose = () => fail(new Error('SOCKS5 proxy closed the connection during the handshake.'));
    sock.once('error', fail);
    sock.once('close', onClose);
    sock.write(Buffer.from([5, 1, 0])); // VER=5, one method: no auth
    let stage = 0;
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (stage === 0) {
        if (buf.length < 2) return;
        if (buf[0] !== 5 || buf[1] !== 0) return fail(new Error('SOCKS5 proxy rejected the no-auth method.'));
        stage = 1;
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(targetPort, 0);
        const fam = net.isIP(targetHost);
        let addr;
        if (fam === 4) addr = Buffer.from(targetHost.split('.').map(Number));
        else if (fam === 6) addr = Buffer.from(targetHost.split(':').flatMap((h) => [parseInt(h, 16) >> 8, parseInt(h, 16) & 255]));
        else addr = Buffer.concat([Buffer.from([targetHost.length]), Buffer.from(targetHost, 'ascii')]);
        const atyp = fam === 4 ? 1 : fam === 6 ? 4 : 3;
        sock.write(Buffer.concat([Buffer.from([5, 1, 0, atyp]), addr, portBuf])); // CONNECT
        return;
      }
      if (buf.length < 4) return;
      if (buf[1] !== 0) return fail(new Error(`SOCKS5 proxy refused the connection (reply code ${buf[1]}).`));
      const headerLen = 4 + (buf[3] === 1 ? 4 : buf[3] === 4 ? 16 : buf[4]) + 2;
      if (buf.length < headerLen) return;
      settled = true;
      sock.removeListener('data', onData);
      sock.removeListener('error', fail);
      sock.removeListener('close', onClose);
      if (buf.length > headerLen) sock.unshift(buf.subarray(headerLen));
      resolve(sock);
    };
    sock.on('data', onData);
  });
}

/** Open a plain (target.secure=false) or TLS-wrapped socket to a target via an upstream proxy. */
async function connectThroughProxy(proxy, target) {
  const base = proxy.protocol === 'socks5:'
    ? await socks5Connect(proxy, target.hostname, target.port)
    : await tunnelViaHttpProxy(proxy, target.hostname, target.port);
  if (!target.secure) return base;
  return new Promise((resolve, reject) => {
    const tlsSock = tls.connect({ socket: base, servername: target.hostname });
    tlsSock.once('secureConnect', () => resolve(tlsSock));
    tlsSock.once('error', reject);
  });
}

const proxyAgentCache = new Map();
function getProxyAgent(proxy, lib) {
  const key = `${proxy.href}|${lib === https ? 'https' : 'http'}`;
  let agent = proxyAgentCache.get(key);
  if (!agent) {
    agent = new (lib === https ? https.Agent : http.Agent)({
      keepAlive: true,
      maxSockets: 64,
      keepAliveTimeout: 5000,
    });
    // The Agent constructor overwrites a createConnection passed via
    // options with its default, so it must be assigned afterwards.
    agent.createConnection = (options, callback) => {
      connectThroughProxy(proxy, {
        hostname: options.host,
        port: Number(options.port || (options.secureEndpoint ? 443 : 80)),
        secure: Boolean(options.secureEndpoint),
      }).then((socket) => callback(null, socket), callback);
    };
    proxyAgentCache.set(key, agent);
  }
  return agent;
}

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
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_x_sid=([^;]+)/);
  if (match) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      // Malformed cookie value — fall through and issue a fresh id.
    }
  }
  const id = crypto.randomBytes(16).toString('hex');
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `proxio_x_sid=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}${secure}`);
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
  const supplied = req.query.t || req.headers['x-proxio-x-token'];
  if (supplied !== config.accessToken) {
    throw new ProxyError(
      'This Proxio-X instance requires an access token. Open it with ?t=<your token> once.',
      403,
    );
  }
}

function unproxyHeaderValue(value) {
  // Referer / Origin sent by the proxied page points at the Proxio-X origin.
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

function shouldForceEnglish(req) {
  // The UI toggle writes a `proxio_x_lang` cookie on the Proxio-X origin;
  // it wins over the server default so each browser can opt out.
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_x_lang=([^;]+)/);
  if (match) {
    try {
      return decodeURIComponent(match[1]) !== 'auto';
    } catch {
      return true;
    }
  }
  return config.forceEnglish;
}

let uaRotationIndex = 0;
function buildUpstreamHeaders(req, target, selfOrigin) {
  const headers = {};
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP.has(lower) || lower.startsWith('sec-fetch-') || lower === 'accept-encoding') continue;
    if (lower === 'referer' || lower === 'origin') {
      const unproxied = unproxyHeaderValue(value);
      // A bare Proxio-X-origin referer/origin is not the real page: drop it
      // rather than leak the proxy origin to the upstream (sign-in flows
      // commonly reject mismatched Origin). A real external referer is kept.
      if (unproxied && !isSelfUrl(unproxied, selfOrigin)) headers[key] = unproxied;
      continue;
    }
    headers[key] = value;
  }
  // Without this, Google (and other sites) localize by the browser's
  // language — e.g. a French browser language makes Google open in
  // French. Force English unless the user opted out in the UI.
  if (shouldForceEnglish(req)) headers['accept-language'] = 'en-US,en;q=0.9';
  headers.host = target.host;
  // A browser submitting a form / fetch to the target would send the
  // target's own origin. Mirror that so auth endpoints do not see a
  // cross-origin POST coming from the proxy.
  if (req.method !== 'GET' && req.method !== 'HEAD') headers.origin = target.origin;
  // Request uncompressed bodies so buffered responses can be rewritten
  // reliably. Simpler and safer than re-encoding gzip/br on the way back.
  headers['accept-encoding'] = 'identity';
  if (config.userAgentOverride) headers['user-agent'] = config.userAgentOverride;
  else if (config.userAgents.length) {
    // Round-robin UA pool (opt-in): another fingerprint knob alongside
    // egress rotation. Off by default — see config.js.
    headers['user-agent'] = config.userAgents[uaRotationIndex++ % config.userAgents.length];
  }
  // Global Privacy Control + Do Not Track: signal non-consent to
  // tracking upstream. Set (not merged) so a browser that sends neither
  // still sends the opt-out.
  if (config.privacyHeaders) {
    headers['sec-gpc'] = '1';
    headers.dnt = '1';
  }
  return headers;
}

async function decodeBuffered(buffer, encoding) {
  // Upstream may ignore `Accept-Encoding: identity` and still send a
  // compressed body; decompress before rewriting instead of corrupting it.
  // Async on purpose: the *Sync variants block the whole event loop for
  // tens of ms on multi-MB bundles, stalling every other proxied request.
  switch (String(encoding || '').toLowerCase()) {
    case '':
    case 'identity':
      return buffer;
    case 'gzip':
    case 'x-gzip':
      return gunzipAsync(buffer);
    case 'deflate':
      return inflateAsync(buffer);
    case 'br':
      return brotliDecompressAsync(buffer);
    default:
      // Unknown encoding (e.g. zstd): serving the raw bytes as text would
      // corrupt the page, so fail loudly instead.
      throw new Error(`Unsupported content-encoding “${encoding}”.`);
  }
}

function decodeText(buffer, contentType) {
  // Honour the declared charset (windows-1252, iso-8859-1, shift_jis, …)
  // instead of always treating bytes as UTF-8, which mangles accents.
  const m = String(contentType || '').match(/charset=([^\s;]+)/i);
  if (m) {
    try {
      return new TextDecoder(m[1].replace(/^["']|["']$/g, '')).decode(buffer);
    } catch {
      // Unknown label — fall through to UTF-8.
    }
  }
  return buffer.toString('utf8');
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
<title>${title} — Proxio-X</title>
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

function fetchUpstream({ method, target, headers, body }) {
  const attempt = (proxy) =>
    new Promise((resolve, reject) => {
      const lib = target.protocol === 'https:' ? https : http;
      let responded = false;
      const req = lib.request(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || undefined,
          path: target.pathname + target.search,
          method,
          headers,
          // Proxied connections are opened by createConnection (CONNECT /
          // SOCKS5 tunnel), so Node never resolves the target itself.
          agent: proxy ? getProxyAgent(proxy, lib) : lib === https ? httpsAgent : httpAgent,
          lookup: proxy ? undefined : validatedLookup,
          timeout: config.timeoutMs,
        },
        (upstream) => {
          responded = true;
          resolve(upstream);
        },
      );
      req.on('timeout', () => req.destroy(new ProxyError(`Upstream took longer than ${config.timeoutMs}ms to respond.`, 504)));
      req.on('error', (err) => {
        if (responded) return;
        if (err instanceof ProxyError) reject(err);
        else reject(err);
      });
      if (body && body.length) req.write(body);
      req.end();
    });

  // Candidates are the configured upstream proxies in round-robin
  // order (each tried once), or [direct, direct] when no proxies are
  // configured — the historical single retry for half-closed pooled
  // sockets. Idempotent requests move to the next candidate on
  // socket-level errors; anything else fails fast as before.
  // Any pre-response failure on an idempotent request is worth one
  // more attempt: a dead pooled socket, a dropped upstream-proxy
  // tunnel, a transient DNS error — all surface as non-ProxyError
  // rejections before any bytes arrive. (Previously only socket
  // codes retried, which left a dropped proxy tunnel unrecoverable.)
  const isRetryable = (err) => (method === 'GET' || method === 'HEAD') && err && !err.status;
  const wrap = (err) =>
    err instanceof ProxyError ? err : new ProxyError(`Could not reach ${target.host}: ${err.message}`, 502);
  return (async () => {
    let lastErr;
    for (const proxy of nextProxies()) {
      try {
        return await attempt(proxy);
      } catch (err) {
        lastErr = err;
        if (!isRetryable(err)) throw wrap(err);
      }
    }
    throw wrap(lastErr);
  })();
}

/** Stream an HTML document through HtmlStreamRewriter (see rewriter.js). */
function streamHtml(res, status, outHeaders, upstream, baseUrl, req) {
  const rw = new HtmlStreamRewriter(baseUrl, (u) => proxyUrl(u, req.query.t || ''));
  // Gzip-stream when the client accepts it (same contract as the
  // buffered path): first paint stays fast, slow connections still get
  // a compressed body instead of raw HTML.
  const gz = /gzip/i.test(String(req.headers['accept-encoding'] || '')) ? zlib.createGzip() : null;
  if (gz) {
    outHeaders['content-encoding'] = 'gzip';
    outHeaders['vary'] = 'Accept-Encoding';
    gz.on('error', () => res.destroy());
    gz.pipe(res);
  }
  const send = (out) => {
    if (!out) return;
    if (gz) gz.write(out);
    else res.write(out);
  };
  res.writeHead(status, outHeaders);
  upstream.on('data', (chunk) => send(rw.write(chunk)));
  upstream.on('end', () => {
    send(rw.end());
    if (gz) gz.end();
    else res.end();
  });
  upstream.on('error', () => res.destroy());
  res.on('close', () => {
    if (!res.writableEnded) upstream.destroy();
    if (gz && !gz.writableEnded) gz.destroy();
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
    await jar.ensureLoaded(sessionId); // rehydrate from Redis if needed
    const body = req.method === 'GET' || req.method === 'HEAD' ? null : await readBody(req);

    const headers = buildUpstreamHeaders(req, target, selfOrigin);
    const cookieHeader = jar.getHeader(sessionId, target.hostname, target.pathname, target.protocol === 'https:');
    if (cookieHeader) headers.cookie = cookieHeader;

    const upstream = await fetchUpstream({ method: req.method, target, headers, body });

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
      res.writeHead(status, { location: nextUrl, 'x-proxio-x-proxy': '1' });
      return res.end();
    }

    const contentType = upstream.headers['content-type'] || '';
    const kind = contentTypeKind(contentType, target.pathname);
    // 1xx / 204 / 304 never carry a body — never buffer them (a 304 with
    // a text/html content-type would otherwise be "rewritten" from an
    // empty body and served with a nonsense payload).
    const noBodyStatus = status === 204 || status === 304 || (status >= 100 && status < 200);
    const shouldBuffer = kind !== null && methodMayHaveBody(req.method) && !noBodyStatus;

    // Clean response headers: drop framing/CSP so proxied documents can be
    // displayed inside Proxio-X (the user explicitly navigated here), drop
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
    outHeaders['x-proxio-x-proxy'] = '1';
    outHeaders['x-proxio-x-origin'] = target.origin;
    outHeaders['x-proxio-x-final-url'] = target.href;

    // Cross-Origin Isolation (opt-in via PROXIO_X_CROSS_ORIGIN_ISOLATION):
    // upstream COOP/COEP/CORP were stripped above so proxied pages can
    // render at all. When enabled, Proxio-X substitutes its own isolation
    // policy instead: documents get COOP same-origin + COEP require-corp
    // (enabling SharedArrayBuffer / multithreaded WebGPU), and every
    // response — documents and subresources alike — gets CORP
    // cross-origin, which is what COEP requires of subresources.
    // Default stays off because COEP blocks subresources without CORP/CORS.
    if (config.crossOriginIsolation) {
      outHeaders['cross-origin-opener-policy'] = 'same-origin';
      outHeaders['cross-origin-embedder-policy'] = 'require-corp';
      outHeaders['cross-origin-resource-policy'] = 'cross-origin';
    }

    if (!shouldBuffer) {
      res.writeHead(status, outHeaders);
      upstream.pipe(res);
      upstream.on('error', () => res.destroy());
      // Client went away mid-stream: stop pulling from upstream too.
      res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
      return;
    }

    // Buffered, rewritable response (HTML / CSS / SVG / JS). Documents
    // that exceed the rewrite buffer stream through HtmlStreamRewriter
    // instead of erroring, so large pages still load progressively.
    // Streaming only applies to uncompressed HTML: compressed bodies
    // are decompressed before rewriting in the buffered path. JS gets
    // a higher cap because game bundles (webpack main chunks) are large
    // and their import specifiers must be rewritten for lazy chunks.
    const enc = String(upstream.headers['content-encoding'] || '').toLowerCase();
    // A declared non-UTF-8 charset (iso-8859-1, shift_jis, …) needs the
    // buffered path's charset-aware decodeText; streaming raw bytes
    // would hand the browser the wrong encoding.
    const charsetMatch = /charset\s*=\s*["']?([^;\s"']+)/i.exec(contentType);
    const nonUtf8Charset = Boolean(charsetMatch && !/^utf-?8$/i.test(charsetMatch[1]));
    const canStream = kind === 'html' && (!enc || enc === 'identity') && !nonUtf8Charset;
    const bufferLimit = kind === 'js' ? config.maxJsRewriteBytes : config.maxRewriteBytes;
    // Stream uncompressed HTML immediately instead of buffering the
    // whole document before sending the first byte. HtmlStreamRewriter
    // output is byte-identical to the buffered rewrite (covered by
    // tests/streaming.test.js), so first paint no longer waits for the
    // full download + rewrite. Compressed bodies still buffer so they
    // can be decompressed before rewriting.
    if (canStream) {
      delete outHeaders['content-length'];
      delete outHeaders['content-encoding'];
      streamHtml(res, status, outHeaders, upstream, target.href, req);
      return;
    }

    const chunks = [];
    let size = 0;
    let tooBig = false;
    let streamed = false;
    const enterStreaming = () => {
      if (streamed) return;
      streamed = true;
      const rw = new HtmlStreamRewriter(target.href, (u) => proxyUrl(u, req.query.t || ''));
      // Headers have not been sent yet (we buffered first), so
      // switching modes here is safe: replay the buffered prefix
      // through the rewriter, then pipe the rest through it.
      delete outHeaders['content-length'];
      delete outHeaders['content-encoding'];
      res.writeHead(status, outHeaders);
      for (const c of chunks) {
        const out = rw.write(c);
        if (out) res.write(out);
      }
      upstream.on('data', (chunk) => {
        const out = rw.write(chunk);
        if (out) res.write(out);
      });
      upstream.once('end', () => {
        const tail = rw.end();
        if (tail) res.write(tail);
        res.end();
      });
      upstream.on('error', () => res.destroy());
      res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
    };
    upstream.on('data', (chunk) => {
      if (streamed || tooBig) return;
      size += chunk.length;
      if (size > bufferLimit) {
        if (canStream) {
          chunks.push(chunk);
          enterStreaming();
        } else {
          tooBig = true;
        }
        return;
      }
      chunks.push(chunk);
    });
    upstream.on('error', (err) => {
      if (streamed) return res.destroy();
      if (!res.headersSent) errorPage(res, 502, 'Connection failed', err.message, { isDocument });
    });
    upstream.on('end', async () => {
      if (streamed || tooBig || res.headersSent || res.writableEnded) return;
      if (tooBig) {
        return errorPage(
          res,
          502,
          'Page too large to rewrite',
          `This response exceeds Proxio-X's ${Math.round(bufferLimit / 1024 / 1024)} MB rewrite limit.`,
          { isDocument },
        );
      }
      let rewritten;
      try {
        const decoded = await decodeBuffered(Buffer.concat(chunks), upstream.headers['content-encoding']);
        const text = decodeText(decoded, contentType);
        rewritten = rewriteBody(kind, text, target.href, (u) => proxyUrl(u, req.query.t || ''));
      } catch (err) {
        return errorPage(res, 502, 'Could not decode page', err.message, { isDocument });
      }
      delete outHeaders['content-length'];
      delete outHeaders['content-encoding'];
      // Re-compress rewritten bodies for clients that accept gzip. The
      // upstream was asked for identity so rewriting is safe; sending
      // the rewritten page back gzipped keeps load times close to the
      // unproxied case on slow connections. Small bodies stay identity.
      let payload = rewritten;
      if (/gzip/i.test(String(req.headers['accept-encoding'] || '')) && Buffer.byteLength(rewritten) > 1024) {
        try {
          payload = await gzipAsync(rewritten);
          outHeaders['content-encoding'] = 'gzip';
          outHeaders['vary'] = 'Accept-Encoding';
        } catch {
          // fall through with the uncompressed body
        }
      }
      res.writeHead(status, outHeaders);
      res.end(payload);
    });
  } catch (err) {
    if (res.headersSent) return res.destroy();
    if (err instanceof ProxyError) {
      return errorPage(res, err.status, err.status >= 500 ? 'Could not load page' : 'Blocked by Proxio-X', err.message, { isDocument });
    }
    // Structured, redacted: never log request/response fragments raw.
    // Deliberately no target URL — query strings can carry auth tokens.
    logError('proxy_error', err, { status: err.status || 502 });
    return errorPage(res, 502, 'Could not load page', err.message || 'Unknown proxy error.', { isDocument });
  }
}

function methodMayHaveBody(method) {
  return !['HEAD'].includes(String(method).toUpperCase());
}

function clearCookies(req, res) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_x_sid=([^;]+)/);
  if (match) {
    try {
      jar.clearSession(decodeURIComponent(match[1]));
    } catch {}
  }
  res.json({ ok: true });
}

// Normalize a host from the site-data API. Anything that is not a bare
// hostname is rejected so the endpoints cannot be used to probe or
// clear cookies for arbitrary strings.
function normalizeHost(value) {
  if (!value || typeof value !== 'string' || value.length > 253) return null;
  try {
    const host = new URL(`http://${value}`).hostname.toLowerCase();
    if (!host || host.includes(' ') || host.includes('/') || host.includes('@')) return null;
    return host;
  } catch {
    return null;
  }
}

function sessionIdFromCookie(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_x_sid=([^;]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

// GET /api/site-data?host=example.com — cookie metadata for one site
// (names/domains/paths only; values stay server-side).
async function getSiteData(req, res) {
  const host = normalizeHost(req.query.host);
  if (!host) return res.status(400).json({ error: 'A valid host is required.' });
  const sessionId = sessionIdFromCookie(req);
  if (!sessionId) return res.json({ host, cookies: [] });
  await jar.ensureLoaded(sessionId); // rehydrate from Redis if needed
  res.json({ host, cookies: jar.listForHost(sessionId, host) });
}

// POST /api/site-data/clear { host } — drop the session's cookies for
// one site (the per-site counterpart of /api/cookies/clear).
async function clearSiteData(req, res) {
  const host = normalizeHost(req.body && req.body.host);
  if (!host) return res.status(400).json({ error: 'A valid host is required.' });
  const sessionId = sessionIdFromCookie(req);
  if (!sessionId) return res.json({ ok: true, cleared: 0 });
  await jar.ensureLoaded(sessionId);
  res.json({ ok: true, cleared: jar.clearForHost(sessionId, host) });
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
        selfOrigin: `${req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${req.headers.host}`,
      });
      if (config.accessToken && parsed.searchParams.get('t') !== config.accessToken) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
      const isSecure = wsUrl.protocol === 'wss:';
      // With upstream proxies configured, the upgrade goes through the
      // same egress rotation as HTTP; connectThroughProxy returns a
      // socket that is already tunneled (and TLS-wrapped for wss:).
      const proxied = config.upstreamProxies.length > 0;
      const upstreamSocket = proxied
        ? await connectThroughProxy(nextProxies()[0], {
            hostname: wsUrl.hostname,
            port: Number(wsUrl.port || (isSecure ? 443 : 80)),
            secure: isSecure,
          })
        : isSecure
          ? tls.connect({ host: wsUrl.hostname, port: Number(wsUrl.port || 443), servername: wsUrl.hostname, lookup: validatedLookup })
          : net.connect({ host: wsUrl.hostname, port: Number(wsUrl.port || 80), lookup: validatedLookup });
      // Fail fast if the upstream never completes the handshake; the
      // timeout is cleared once the handshake is sent so long-lived
      // connections are not cut off.
      const handshakeTimeout = setTimeout(() => upstreamSocket.destroy(), config.timeoutMs);

      // Give the upstream the target's cookies (server-side jar), not the
      // browser's proxio_x_sid, and present the target origin like a real
      // browser connecting to the site directly.
      const sidMatch = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_x_sid=([^;]+)/);
      const wsCookie = sidMatch
        ? jar.getHeader(decodeURIComponent(sidMatch[1]), wsUrl.hostname, wsUrl.pathname, isSecure)
        : undefined;

      let handshakeSent = false;
      const forwardHandshake = () => {
        // tls.connect emits both 'connect' (TCP) and 'secureConnect' (TLS);
        // write the handshake exactly once, after TLS completes.
        if (handshakeSent) return;
        handshakeSent = true;
        clearTimeout(handshakeTimeout);
        const lines = [`GET ${wsUrl.pathname}${wsUrl.search} HTTP/1.1`, `Host: ${wsUrl.host}`, `Origin: ${wsUrl.origin}`];
        for (const [k, v] of Object.entries(req.headers)) {
          const lower = k.toLowerCase();
          // sec-gpc/dnt are set from config below, not passed through.
          if (['host', 'connection', 'content-length', 'cookie', 'origin', 'accept-language', 'sec-gpc', 'dnt'].includes(lower)) continue;
          lines.push(`${k}: ${v}`);
        }
        if (shouldForceEnglish(req)) lines.push('Accept-Language: en-US,en;q=0.9');
        if (config.privacyHeaders) {
          lines.push('Sec-GPC: 1');
          lines.push('DNT: 1');
        }
        // 'connection' was filtered out above; re-add the upgrade
        // markers — without them the upstream treats this as a plain
        // HTTP request instead of a WebSocket upgrade.
        lines.push('Connection: Upgrade', `Upgrade: ${req.headers.upgrade || 'websocket'}`);
        if (wsCookie) lines.push(`Cookie: ${wsCookie}`);
        upstreamSocket.write(lines.join('\r\n') + '\r\n\r\n');
        if (head?.length) upstreamSocket.write(head);
      };
      if (proxied) forwardHandshake(); // tunnel + TLS already established
      else if (isSecure) upstreamSocket.on('secureConnect', forwardHandshake);
      else upstreamSocket.on('connect', forwardHandshake);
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

module.exports = { handleProxy, clearCookies, getSiteData, clearSiteData, attachWebSocket, jar, errorPage, connectThroughProxy, tunnelViaHttpProxy, socks5Connect, nextProxies };
