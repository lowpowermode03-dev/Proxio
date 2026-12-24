'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const config = require('./config');

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home', '.corp', '.intranet'];

class ProxyError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** True for IPv4 ranges that must never be proxied from a public proxy. */
function isBlockedIPv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  const [a, b] = p;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10/8 private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12 private
  if (a === 192 && b === 168) return true; // 192.168/16 private
  if (a === 192 && b === 0 && p[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && p[2] === 2) return true; // 192.0.2.0/24 documentation
  if (a === 192 && b === 31 && p[2] === 196) return true; // 192.31.196.0/24 AS112
  if (a === 192 && b === 88 && p[2] === 99) return true; // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 175 && p[2] === 48) return true; // 192.175.48.0/24 direct delegation
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18/15 benchmarking
  if (a === 198 && b === 51 && p[2] === 100) return true; // 198.51.100.0/24 documentation
  if (a === 203 && b === 0 && p[2] === 113) return true; // 203.0.113.0/24 documentation
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 CGNAT
  if (a >= 224) return true; // multicast + reserved (incl. 240.0.0.0/4)
  if (a === 255 && b === 255 && p[2] === 255 && p[3] === 255) return true;
  return false;
}

function ipv4FromMapped(ipv6) {
  // ::ffff:192.168.1.1 or ::ffff:c0a8:0101
  const m = ipv6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (m) return m[1];
  const m2 = ipv6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (!m2) return null;
  const hi = parseInt(m2[1], 16);
  const lo = parseInt(m2[2], 16);
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

function isBlockedIPv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true; // unspecified / loopback
  const mapped = ipv4FromMapped(lower);
  if (mapped) return isBlockedIPv4(mapped);
  if (/^fe[89ab][0-9a-f]*:/.test(lower)) return true; // fe80::/10 link-local
  if (/^f[cd][0-9a-f]*:/.test(lower)) return true; // fc00::/7 ULA
  if (/^ff[0-9a-f]*:/.test(lower)) return true; // ff00::/8 multicast
  if (/^2001:db8:/.test(lower)) return true; // documentation
  const hextets = lower.split(':');
  if (hextets[0] === '2001' && (hextets[1] === '' || /^0+$/.test(hextets[1] || ''))) {
    return true; // 2001::/32 Teredo (embeds IPv4) — compressed or expanded form
  }
  if (hextets[0] === '2002') return true; // 2002::/16 6to4 (embeds IPv4)
  if (/^::ffff:0:0:/.test(lower)) return true; // IPv4-translate
  return false;
}

function isBlockedIP(ip) {
  const fam = net.isIP(ip);
  if (fam === 4) return isBlockedIPv4(ip);
  if (fam === 6) return isBlockedIPv6(ip);
  return true; // unparseable => block
}

// Short-TTL cache of *validated* address sets. A proxied page makes
// dozens of sub-resource requests, and both validateAndResolve and the
// socket lookup used to resolve DNS twice per request — each lookup
// costs tens of milliseconds. Only results that passed the range
// checks are cached, failures are never cached, and every hit re-runs
// the IP checks so a poisoned entry can never slip through. The TTL
// bounds any DNS-rebinding window to the same order as a normal
// resolver cache.
const DNS_CACHE_TTL_MS = 60_000;
const DNS_CACHE_MAX = 2000;
const dnsCache = new Map(); // hostname -> { addresses, expires }

function dnsCacheGet(hostname) {
  const entry = dnsCache.get(hostname);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    dnsCache.delete(hostname);
    return null;
  }
  return entry.addresses;
}

function dnsCacheSet(hostname, addresses) {
  if (dnsCache.size >= DNS_CACHE_MAX) dnsCache.clear();
  dnsCache.set(hostname, { addresses, expires: Date.now() + DNS_CACHE_TTL_MS });
}

function clearDnsCache() {
  dnsCache.clear();
}

/**
 * Resolve a hostname and reject if *any* address is private/reserved.
 * Rejecting on any (not just the first) address reduces DNS-rebinding risk.
 * Returns validated [{address, family}].
 */
async function resolveAndValidate(hostname, { allowPrivate = false } = {}) {
  const fam = net.isIP(hostname);
  if (fam) {
    // IP literals skip DNS entirely — they must still pass the range check.
    if (!allowPrivate && isBlockedIP(hostname)) {
      const err = new ProxyError(`Blocked: ${hostname} is a private or reserved address.`, 403);
      throw err;
    }
    return [{ address: hostname, family: fam }];
  }
  if (!allowPrivate) {
    const cached = dnsCacheGet(hostname.toLowerCase());
    if (cached) {
      // Re-check every cached address before trusting it.
      for (const { address } of cached) {
        if (isBlockedIP(address)) {
          dnsCache.delete(hostname.toLowerCase());
          throw new ProxyError(`Blocked: “${hostname}” resolves to a private or reserved address (${address}).`, 403);
        }
      }
      return cached;
    }
  }
  let addresses;
  try {
    addresses = await dns.lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new ProxyError(`Could not resolve host “${hostname}”.`, 502);
  }
  if (!addresses.length) throw new ProxyError(`Could not resolve host “${hostname}”.`, 502);
  if (!allowPrivate) {
    for (const { address } of addresses) {
      if (isBlockedIP(address)) {
        throw new ProxyError(
          `Blocked: “${hostname}” resolves to a private or reserved address (${address}). Proxio-X refuses to fetch internal networks.`,
          403,
        );
      }
    }
    dnsCacheSet(hostname.toLowerCase(), addresses);
  }
  return addresses;
}

/**
 * http/https `lookup` callback that resolves through resolveAndValidate and
 * hands the validated address to Node — the connection then uses exactly the
 * IP we checked instead of re-resolving (TOCTOU / rebinding mitigation).
 */
function validatedLookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options;
    options = {};
  }
  resolveAndValidate(hostname, { allowPrivate: config.allowPrivate })
    .then((addresses) => {
      // Node >= 20 (Happy Eyeballs) calls lookup with options.all and
      // expects an array of { address, family } instead of a single address.
      if (options && options.all) callback(null, addresses);
      else callback(null, addresses[0].address, addresses[0].family);
    })
    .catch((err) => callback(err instanceof ProxyError ? new Error(err.message) : err));
}

function validateTargetUrl(raw, { allowPrivate = false, selfOrigin = null } = {}) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new ProxyError('That is not a valid URL.', 400);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProxyError(`Protocol “${url.protocol}” is not allowed. Only http:// and https:// can be proxied.`, 400);
  }
  if (url.username || url.password) {
    throw new ProxyError('URLs containing embedded credentials (user:pass@host) are not allowed.', 400);
  }
  if (!url.hostname) throw new ProxyError('The URL has no host.', 400);
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)) || host === 'broadcasthost') {
    throw new ProxyError(`Host “${host}” is blocked by Proxio-X's SSRF protection.`, 403);
  }
  if (selfOrigin) {
    // Prevent proxying Proxio-X itself (infinite /proxy loops) — the exact
    // same origin (host + effective port). A different port on the same
    // host is a different service (e.g. a local site on :8080 while
    // Proxio-X runs on :3000) and must stay reachable.
    try {
      const self = new URL(selfOrigin);
      const effectivePort = (u) => Number(u.port || (u.protocol === 'https:' ? 443 : 80));
      if (host === self.hostname.toLowerCase() && effectivePort(url) === effectivePort(self)) {
        throw new ProxyError('Proxio-X cannot proxy itself.', 400);
      }
    } catch (e) {
      if (e instanceof ProxyError) throw e;
    }
  }
  if (!allowPrivate) {
    // Fast path for IP literals — async DNS check happens in validateAndResolve.
    if (net.isIP(host) && isBlockedIP(host)) {
      throw new ProxyError(`Blocked: ${host} is a private or reserved address.`, 403);
    }
  }
  return url;
}

/** Validate + DNS-check a target URL (async). Returns { url, addresses }. */
async function validateAndResolve(raw, opts = {}) {
  const url = validateTargetUrl(raw, opts);
  if (opts.allowPrivate) {
    // Local-testing escape hatch only: skip IP checks entirely.
    return { url, addresses: null };
  }
  const addresses = await resolveAndValidate(url.hostname);
  return { url, addresses };
}

module.exports = {
  ProxyError,
  isBlockedIP,
  isBlockedIPv4,
  isBlockedIPv6,
  resolveAndValidate,
  clearDnsCache,
  validatedLookup,
  validateTargetUrl,
  validateAndResolve,
};
