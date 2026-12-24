'use strict';

// Configuration moved from PROXIO_* to PROXIO_X_* with the rename to
// Proxio-X. Read the new name first, then fall back to the legacy
// name so an existing deployment's environment keeps working.
function pickEnv(name) {
  if (process.env[name] !== undefined && process.env[name] !== '') return process.env[name];
  const legacy = name.replace(/^PROXIO_X_/, 'PROXIO_');
  if (legacy !== name && process.env[legacy] !== undefined && process.env[legacy] !== '') return process.env[legacy];
  return undefined;
}

function intEnv(name, fallback) {
  const raw = pickEnv(name);
  if (raw === undefined || raw === '') return fallback;
  const v = parseInt(raw, 10);
  if (!Number.isFinite(v) || v <= 0) {
    console.warn(
      `[Proxio-X] WARNING: ${name}=${JSON.stringify(raw)} is not a positive integer; using the default ${fallback}.`,
    );
    return fallback;
  }
  return v;
}
function boolEnv(name, fallback = false) {
  const v = pickEnv(name);
  if (v === undefined || v === '') return fallback;
  if (/^(1|true|yes|on)$/i.test(v.trim())) return true;
  if (/^(0|false|no|off)$/i.test(v.trim())) return false;
  console.warn(
    `[Proxio-X] WARNING: ${name}=${JSON.stringify(v)} is not a recognised boolean; using the default ${fallback}.`,
  );
  return fallback;
}
/** Like intEnv, but 0 / 'unlimited' means "no limit" (returns 0). */
function rateEnv(name, fallback) {
  const raw = pickEnv(name);
  if (raw === undefined || raw === '') return fallback;
  if (/^(0|unlimited)$/i.test(raw.trim())) return 0;
  const v = parseInt(raw, 10);
  if (!Number.isFinite(v) || v < 0) {
    console.warn(
      `[Proxio-X] WARNING: ${name}=${JSON.stringify(raw)} is not a non-negative integer; using the default ${fallback}.`,
    );
    return fallback;
  }
  return v;
}
function strEnv(name, fallback = '') {
  const v = pickEnv(name);
  return v === undefined || v === '' ? fallback : v;
}
/** Comma-separated list env var → array of trimmed, non-empty entries. */
function listEnv(name) {
  const raw = pickEnv(name);
  return raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [];
}

const config = {
  port: intEnv('PORT', 3000),
  host: strEnv('HOST', '0.0.0.0'),
  timeoutMs: intEnv('PROXIO_X_TIMEOUT_MS', 15000),
  maxRedirects: intEnv('PROXIO_X_MAX_REDIRECTS', 10),
  maxRewriteBytes: intEnv('PROXIO_X_MAX_REWRITE_BYTES', 5 * 1024 * 1024),
  // JS bundles (game webpack main chunks) are rewritten too, so their
  // dynamic import() specifiers resolve through the proxy. Higher cap
  // than HTML because bundles are large.
  maxJsRewriteBytes: intEnv('PROXIO_X_MAX_JS_REWRITE_BYTES', 1024 * 1024 * 1024),
  maxBodyBytes: intEnv('PROXIO_X_MAX_BODY_BYTES', 10 * 1024 * 1024),
  // Generous enough for games that burst hundreds of asset fetches on
  // load (WebGL texture packs, chunked JS). Still bounded so a single
  // IP cannot flood the upstream. Set 0 (or 'unlimited') to disable —
  // only safe on private / single-user deployments.
  proxyRateLimit: rateEnv('PROXIO_X_PROXY_RATE_LIMIT', 5000),
  rateWindowMs: intEnv('PROXIO_X_RATE_WINDOW_MS', 60000),
  // Second, per-session limit so many users behind one NAT IP are not
  // starved by a single abusive session (and vice versa). 0 disables it.
  proxySessionRateLimit: rateEnv('PROXIO_X_PROXY_SESSION_RATE_LIMIT', 5000),
  accessToken: strEnv('PROXIO_X_ACCESS_TOKEN'),
  // Force `Accept-Language: en-US,en;q=0.9` upstream so sites (Google
  // in particular) don't localize by the browser's language. The UI
  // toggle sets a `proxio_x_lang` cookie that overrides this per browser.
  forceEnglish: boolEnv('PROXIO_X_FORCE_ENGLISH', true),
  // Send `Sec-GPC: 1` (Global Privacy Control) and `DNT: 1` upstream so
  // sites know the user does not consent to tracking. On by default;
  // set PROXIO_X_PRIVACY_HEADERS=0 to pass the browser's own headers
  // through untouched.
  privacyHeaders: boolEnv('PROXIO_X_PRIVACY_HEADERS', true),
  allowPrivate: boolEnv('PROXIO_X_ALLOW_PRIVATE', false),
  userAgentOverride: strEnv('PROXIO_X_USER_AGENT'),
  // Egress rotation: without this list, every proxied request leaves
  // from the server's own IP, which sites flag as a proxy/datacenter.
  // With a list of upstream proxies (http://, https:// or socks5://
  // URLs, credentials allowed in the URL), requests round-robin
  // through them — each request then appears to come from a different
  // IP. Unset = direct connections only. The target URL is still
  // SSRF-validated locally first; the upstream proxy performs its own
  // resolution, so that check becomes best-effort when chaining.
  upstreamProxies: (() => {
    const proxies = [];
    for (const raw of listEnv('PROXIO_X_UPSTREAM_PROXIES')) {
      try {
        // socks5h: (remote DNS) is inherent here — we always send the
        // hostname to the proxy, never resolve it locally.
        const u = new URL(raw.replace(/^socks5h:/i, 'socks5:'));
        if (!['http:', 'https:', 'socks5:'].includes(u.protocol) || !u.hostname) {
          console.warn(`[Proxio-X] WARNING: ignoring invalid upstream proxy ${JSON.stringify(raw)} (want http://, https:// or socks5://host:port).`);
          continue;
        }
        proxies.push(u);
      } catch {
        console.warn(`[Proxio-X] WARNING: ignoring invalid upstream proxy ${JSON.stringify(raw)} (want http://, https:// or socks5://host:port).`);
      }
    }
    return proxies;
  })(),
  // Optional round-robin User-Agent pool (comma-separated). Off by
  // default: rotating the UA while session cookies persist can make
  // bot scores worse on some sites. PROXIO_X_USER_AGENT (a single
  // fixed UA) wins when set.
  userAgents: listEnv('PROXIO_X_USER_AGENTS'),
  // Cross-Origin Isolation: when enabled, proxied documents are sent
  // with COOP: same-origin and COEP: require-corp, and every proxied
  // subresource gets Cross-Origin-Resource-Policy: cross-origin, so
  // SharedArrayBuffer / WebGPU-multithreaded pages can become
  // crossOriginIsolated. OFF by default: COEP blocks any subresource
  // that lacks CORP/CORS, which breaks sites that are not ready for it.
  crossOriginIsolation: boolEnv('PROXIO_X_CROSS_ORIGIN_ISOLATION', false),
  // Cookie jar persistence: 'memory' (default, cleared on restart),
  // 'sqlite' (write-through to a local file via node:sqlite), or
  // 'redis' (shared across instances when PROXIO_X_REDIS_URL is set).
  cookieStore: (strEnv('PROXIO_X_COOKIE_STORE', 'memory') || 'memory').toLowerCase(),
  cookieStorePath: strEnv('PROXIO_X_COOKIE_STORE_PATH', './data/proxio-x-cookies.db'),
  // Optional Redis URL (redis:// or rediss://). When set, the rate
  // limiter (and the cookie jar when PROXIO_X_COOKIE_STORE=redis) uses
  // shared state instead of per-process memory. Unset = in-memory.
  redisUrl: strEnv('PROXIO_X_REDIS_URL'),
  // Download-as-zip: retained jobs (progress + zip) before eviction.
  downloadJobsMax: intEnv('PROXIO_X_DOWNLOAD_JOBS_MAX', 8),
  downloadJobTtlMs: intEnv('PROXIO_X_DOWNLOAD_JOB_TTL_MS', 10 * 60 * 1000),
};

if (config.allowPrivate) {
  // eslint-disable-next-line no-console
  console.warn(
    '[Proxio-X] WARNING: PROXIO_X_ALLOW_PRIVATE=true — SSRF private-IP blocking is DISABLED. Local testing only, never use in production.',
  );
}
if (config.redisUrl && !/^rediss?:\/\//.test(config.redisUrl)) {
  console.warn(
    `[Proxio-X] WARNING: PROXIO_X_REDIS_URL=${JSON.stringify(config.redisUrl)} does not look like a redis:// or rediss:// URL; Redis features will be disabled.`,
  );
  config.redisUrl = '';
}
if (!['memory', 'sqlite', 'redis'].includes(config.cookieStore)) {
  console.warn(
    `[Proxio-X] WARNING: PROXIO_X_COOKIE_STORE=${JSON.stringify(config.cookieStore)} is not one of memory|sqlite|redis; using 'memory'.`,
  );
  config.cookieStore = 'memory';
}
if (config.cookieStore === 'redis' && !config.redisUrl) {
  console.warn(
    '[Proxio-X] WARNING: PROXIO_X_COOKIE_STORE=redis but PROXIO_X_REDIS_URL is unset; using the in-memory cookie jar.',
  );
  config.cookieStore = 'memory';
}

module.exports = config;
