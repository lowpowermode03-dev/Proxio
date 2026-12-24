'use strict';

/**
 * Server-side cookie jar, keyed by Proxio-X session (proxio_x_sid cookie) and
 * then by cookie domain.
 *
 * Why server-side? Proxied pages all share the Proxio-X origin in the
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
 * Persistence is opt-in: by default the jar is in-memory and restarting
 * Proxio-X clears sessions. PROXIO_X_COOKIE_STORE=sqlite keeps a local
 * write-through file; =redis (with PROXIO_X_REDIS_URL) shares the jar
 * across instances. Cookie values are never logged.
 */

const MAX_COOKIES_PER_DOMAIN = 100;
const SESSION_TTL_SEC = 30 * 24 * 3600; // matches the proxio_x_sid cookie Max-Age

function warnFallback(msg, err) {
  try {
    console.warn(`[Proxio-X] ${msg}`, err ? (err.code || err.message || String(err)) : '');
  } catch {}
}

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
  /**
   * @param {object} [opts]
   * @param {'memory'|'sqlite'|'redis'} [opts.store] persistence backend
   * @param {string} [opts.path] SQLite file (store: 'sqlite')
   * @param {object} [opts.redis] RedisClient (store: 'redis')
   * Default is in-memory: restarting Proxio-X clears sessions, exactly as
   * documented. 'sqlite' loads every stored cookie at boot and writes
   * through on every change; 'redis' loads a session lazily on first
   * use and writes through, so the jar survives restarts and is shared
   * across instances. Cookie values are never logged.
   */
  constructor(opts = {}) {
    this.store = opts.store || 'memory';
    if (!['memory', 'sqlite', 'redis'].includes(this.store)) {
      warnFallback(`Unknown PROXIO_X_COOKIE_STORE=${JSON.stringify(this.store)}; using 'memory'.`);
      this.store = 'memory';
    }
    this.sessions = new Map(); // sessionId -> Map(domain -> Map("name\npath" -> cookie))
    this.loadedSessions = new Set(); // redis: sessions already rehydrated
    this.db = null;
    this.redis = opts.redis || null;
    if (this.store === 'sqlite') this._openSqlite(opts.path);
    if (this.store === 'redis' && !this.redis) {
      warnFallback('PROXIO_X_COOKIE_STORE=redis but no Redis client; using the in-memory cookie jar.');
      this.store = 'memory';
    }
  }

  _openSqlite(filePath) {
    try {
      // node:sqlite is built into Node >= 22.5; unavailable on some
      // serverless runtimes, in which case we stay in-memory.
      const { DatabaseSync } = require('node:sqlite');
      const fs = require('node:fs');
      const path = require('node:path');
      const resolved = path.resolve(filePath || './data/proxio-x-cookies.db');
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      this.db = new DatabaseSync(resolved);
      this.db.exec(
        'CREATE TABLE IF NOT EXISTS proxio_x_cookies (' +
          'session_id TEXT NOT NULL, domain TEXT NOT NULL, cookie_key TEXT NOT NULL, ' +
          'data TEXT NOT NULL, PRIMARY KEY (session_id, domain, cookie_key))',
      );
      const rows = this.db
        .prepare('SELECT session_id, domain, cookie_key, data FROM proxio_x_cookies')
        .all();
      for (const row of rows) {
        try {
          const c = JSON.parse(row.data);
          if (c.expires !== null && c.expires <= Date.now()) continue;
          const map = this._domainMap(row.session_id, row.domain, true);
          map.set(row.cookie_key, c);
        } catch {}
      }
    } catch (err) {
      warnFallback('Cookie store: SQLite unavailable, using the in-memory cookie jar.', err);
      this.store = 'memory';
      this.db = null;
    }
  }

  /** Rehydrate one session from Redis (no-op for memory/sqlite). */
  async ensureLoaded(sessionId) {
    if (this.store !== 'redis' || !this.redis || this.loadedSessions.has(sessionId)) return;
    this.loadedSessions.add(sessionId);
    try {
      const flat = await this.redis.command('HGETALL', `proxio-x:cookies:${sessionId}`);
      if (!Array.isArray(flat)) return;
      for (let i = 0; i + 1 < flat.length; i += 2) {
        const sep = flat[i].indexOf('\n');
        if (sep === -1) continue;
        try {
          const c = JSON.parse(flat[i + 1]);
          if (c.expires !== null && c.expires <= Date.now()) continue;
          this._domainMap(sessionId, flat[i].slice(0, sep), true).set(flat[i].slice(sep + 1), c);
        } catch {}
      }
    } catch {}
  }

  _persistSession(sessionId) {
    if (this.store === 'sqlite' && this.db) {
      try {
        this.db.prepare('DELETE FROM proxio_x_cookies WHERE session_id = ?').run(sessionId);
        const sess = this.sessions.get(sessionId);
        if (!sess) return;
        const insert = this.db.prepare(
          'INSERT INTO proxio_x_cookies (session_id, domain, cookie_key, data) VALUES (?, ?, ?, ?)',
        );
        for (const [domain, map] of sess) {
          for (const [key, c] of map) insert.run(sessionId, domain, key, JSON.stringify(c));
        }
      } catch {}
      return;
    }
    if (this.store === 'redis' && this.redis) {
      // Best-effort, fire-and-forget: a Redis hiccup must not fail the
      // proxied request. The in-memory jar keeps serving this process.
      (async () => {
        try {
          const key = `proxio-x:cookies:${sessionId}`;
          const sess = this.sessions.get(sessionId);
          await this.redis.command('DEL', key);
          if (!sess) return;
          const fields = [];
          for (const [domain, map] of sess) {
            for (const [cookieKey, c] of map) fields.push(`${domain}\n${cookieKey}`, JSON.stringify(c));
          }
          if (fields.length) {
            await this.redis.command('HSET', key, ...fields);
            await this.redis.command('EXPIRE', key, SESSION_TTL_SEC);
          }
        } catch {}
      })();
    }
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
    this._persistSession(sessionId);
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
    this.loadedSessions.delete(sessionId);
    this._persistSession(sessionId);
  }

  /**
   * Metadata for every stored cookie that applies to `host` (by domain
   * match, regardless of path). Values are deliberately omitted: the
   * site-data UI shows what a site holds, not the secrets themselves.
   */
  listForHost(sessionId, host) {
    const h = String(host || '').toLowerCase();
    const sess = this.sessions.get(sessionId);
    if (!sess || !h) return [];
    const now = Date.now();
    const out = [];
    for (const [domain, map] of sess) {
      for (const [key, c] of map) {
        if (c.expires !== null && c.expires <= now) {
          map.delete(key);
          continue;
        }
        if (!domainMatches(h, domain, c.hostOnly)) continue;
        out.push({
          name: c.name,
          domain: c.domain,
          hostOnly: c.hostOnly,
          path: c.path,
          secure: c.secure,
          expires: c.expires,
        });
      }
      if (map.size === 0) sess.delete(domain);
    }
    return out;
  }

  /** Drop every cookie that applies to `host`; returns how many went. */
  clearForHost(sessionId, host) {
    const h = String(host || '').toLowerCase();
    const sess = this.sessions.get(sessionId);
    if (!sess || !h) return 0;
    let removed = 0;
    for (const [domain, map] of sess) {
      for (const [key, c] of [...map]) {
        if (domainMatches(h, c.domain, c.hostOnly)) {
          map.delete(key);
          removed += 1;
        }
      }
      if (map.size === 0) sess.delete(domain);
    }
    this._persistSession(sessionId);
    return removed;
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
