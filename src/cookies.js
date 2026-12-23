'use strict';

/**
 * Server-side cookie jar, keyed by Proxio session (proxio_sid cookie) and
 * then by cookie domain.
 *
 * Why server-side? Proxied pages all share the Proxio origin in the
 * browser, so browser cookies would collide between every site (one
 * cookie name from example.com would overwrite example.net). Keeping
 * jars server-side keeps each domain's cookies isolated — the same
 * isolation model real browsers use. Cookies are never forwarded to
 * the browser except the session id.
 *
 * Behaviour mirrors RFC 6265 where it matters for sign-in flows:
 *  - `Domain` cookies are shared with subdomains (e.g. a
 *    `Domain=.google.com` cookie set by accounts.google.com is sent
 *    to www.google.com), while host-only cookies stay on one host.
 *  - `Path` is matched properly (prefix + '/' boundary, not a raw
 *    startsWith, so `/foo` does not match `/foobar`).
 *  - `Secure` cookies are only sent over https targets.
 *  - `__Host-` / `__Secure-` prefix rules are enforced on receipt.
 *  - A cookie whose Domain does not cover the setting host is dropped.
 *
 * Limitation: the jar is in-memory. Restarting Proxio clears sessions.
 * Do not store or log cookie values.
 */

const MAX_COOKIES_PER_DOMAIN = 100;

function domainMatches(host, domain, hostOnly) {
  if (hostOnly) return host === domain;
  return host === domain || host.endsWith('.' + domain);
}

function pathMatches(requestPath, cookiePath) {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath.charAt(cookiePath.length) === '/';
}

function defaultPath(requestPath) {
  if (!requestPath || requestPath === '/') return '/';
  const idx = requestPath.lastIndexOf('/');
  return idx <= 0 ? '/' : requestPath.slice(0, idx);
}

/** Parse one Set-Cookie header; return null if it must be rejected. */
function parseSetCookie(header, requestHost, requestPath) {
  const parts = String(header).split(';');
  const pair = parts.shift() || '';
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const name = pair.slice(0, eq).trim();
  const value = pair.slice(eq + 1).trim();
  if (!name) return null;

  const host = String(requestHost || '').toLowerCase();
  let domain = host;
  let hostOnly = true;
  let path = defaultPath(requestPath || '/');
  let secure = false;
  let expires = null; // null = session cookie
  let sawMaxAge = false;

  for (const attr of parts) {
    const idx = attr.indexOf('=');
    const key = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
    const val = idx === -1 ? '' : attr.slice(idx + 1).trim();
    if (key === 'domain' && val) {
      const d = val.replace(/^\./, '').toLowerCase();
      if (!d || !domainMatches(host, d, false)) return null; // foreign domain
      domain = d;
      hostOnly = false;
    } else if (key === 'path' && val.startsWith('/')) {
      path = val;
    } else if (key === 'secure') {
      secure = true;
    } else if (key === 'max-age') {
      const secs = parseInt(val, 10);
      if (Number.isFinite(secs)) {
        sawMaxAge = true;
        expires = secs <= 0 ? 0 : Date.now() + secs * 1000;
      }
    } else if (key === 'expires' && !sawMaxAge) {
      const t = Date.parse(val);
      if (!Number.isNaN(t)) expires = t;
    }
  }

  // Prefix rules: __Host- needs Secure + Path=/ + no Domain;
  // __Secure- needs Secure. Reject violations instead of storing a
  // cookie a real browser would refuse.
  if (name.startsWith('__Host-') && (!secure || path !== '/' || !hostOnly)) return null;
  if (name.startsWith('__Secure-') && !secure) return null;

  return { name, value, domain, hostOnly, path, secure, expires, key: `${name}\n${path}` };
}

class CookieJar {
  constructor() {
    this.sessions = new Map(); // sessionId -> Map(domain -> Map("name\npath" -> cookie))
  }

  _domainMap(sessionId, domain, create = false) {
    let sess = this.sessions.get(sessionId);
    if (!sess) {
      if (!create) return undefined;
      sess = new Map();
      this.sessions.set(sessionId, sess);
    }
    let map = sess.get(domain);
    if (!map && create) {
      map = new Map();
      sess.set(domain, map);
    }
    return map;
  }

  setFromHeaders(sessionId, requestHost, requestPath, setCookieHeaders) {
    if (!setCookieHeaders?.length) return;
    for (const header of setCookieHeaders) {
      const parsed = parseSetCookie(header, requestHost, requestPath);
      if (!parsed) continue;
      const map = this._domainMap(sessionId, parsed.domain, true);
      if (parsed.expires !== null && parsed.expires <= Date.now()) {
        map.delete(parsed.key);
        continue;
      }
      // Bound the jar: evict the oldest entry rather than growing forever.
      if (!map.has(parsed.key) && map.size >= MAX_COOKIES_PER_DOMAIN) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(parsed.key, parsed);
    }
  }

  getHeader(sessionId, requestHost, requestPath = '/', isSecure = false) {
    const host = String(requestHost || '').toLowerCase();
    const sess = this.sessions.get(sessionId);
    if (!sess) return undefined;
    const now = Date.now();
    const parts = [];
    for (const [domain, map] of sess) {
      for (const [key, c] of map) {
        if (c.expires !== null && c.expires <= now) {
          map.delete(key);
          continue;
        }
        if (c.secure && !isSecure) continue;
        if (!domainMatches(host, domain, c.hostOnly)) continue;
        if (!pathMatches(requestPath || '/', c.path)) continue;
        parts.push(`${c.name}=${c.value}`);
      }
      if (map.size === 0) sess.delete(domain);
    }
    return parts.length ? parts.join('; ') : undefined;
  }

  clearSession(sessionId) {
    this.sessions.delete(sessionId);
  }

  prune() {
    // Periodic janitor: drop empty sessions / expired cookies.
    const now = Date.now();
    for (const [sid, sess] of this.sessions) {
      for (const [domain, map] of sess) {
        for (const [key, c] of map) {
          if (c.expires !== null && c.expires <= now) map.delete(key);
        }
        if (map.size === 0) sess.delete(domain);
      }
      if (sess.size === 0) this.sessions.delete(sid);
    }
  }
}

module.exports = { CookieJar };
