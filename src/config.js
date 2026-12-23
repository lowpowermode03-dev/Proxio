'use strict';

function intEnv(name, fallback) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
function boolEnv(name, fallback = false) {
  const v = process.env[name];
  if (v === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(v.trim());
}

const config = {
  port: intEnv('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',
  timeoutMs: intEnv('PROXIO_TIMEOUT_MS', 15000),
  maxRedirects: intEnv('PROXIO_MAX_REDIRECTS', 10),
  maxRewriteBytes: intEnv('PROXIO_MAX_REWRITE_BYTES', 5 * 1024 * 1024),
  maxBodyBytes: intEnv('PROXIO_MAX_BODY_BYTES', 10 * 1024 * 1024),
  // Generous enough for games that poll through /proxy; still bounded
  // so a single IP cannot flood the upstream. Tune via env.
  proxyRateLimit: intEnv('PROXIO_PROXY_RATE_LIMIT', 600),
  rateWindowMs: intEnv('PROXIO_RATE_WINDOW_MS', 60000),
  accessToken: process.env.PROXIO_ACCESS_TOKEN || '',
  // Force `Accept-Language: en-US,en;q=0.9` upstream so sites (Google
  // in particular) don't localize by the browser's language. The UI
  // toggle sets a `proxio_lang` cookie that overrides this per browser.
  forceEnglish: boolEnv('PROXIO_FORCE_ENGLISH', true),
  allowPrivate: boolEnv('PROXIO_ALLOW_PRIVATE', false),
  userAgentOverride: process.env.PROXIO_USER_AGENT || '',
};

if (config.allowPrivate) {
  // eslint-disable-next-line no-console
  console.warn(
    '[Proxio] WARNING: PROXIO_ALLOW_PRIVATE=true — SSRF private-IP blocking is DISABLED. Local testing only, never use in production.',
  );
}

module.exports = config;
