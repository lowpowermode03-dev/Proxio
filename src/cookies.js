'use strict';

/**
 * Server-side cookie jar, keyed by Proxio session (proxio_sid cookie) and then
 * by target origin (scheme://host:port).
 *
 * Why server-side? Proxied pages all share the Proxio origin in the browser,
 * so browser cookies would collide between every site (one cookie name from
 * example.com would overwrite example.net). Keeping jars server-side keeps
 * each origin's cookies isolated — the same isolation model real browsers
 * use. Cookies are never forwarded to the browser except the session id.
 *
 * Limitation: the jar is in-memory. Restarting Proxio clears sessions.
 * Do not store or log cookie values.
 */
class CookieJar {
  constructor() {
    this.sessions = new Map(); // sessionId -> Map(originKey -> Map(name -> {value, path, expires}))
  }

  _originMap(sessionId, originKey, create = false) {
    let sess = this.sessions.get(sessionId);
    if (!sess) {
      if (!create) return undefined;
      sess = new Map();
      this.sessions.set(sessionId, sess);
    }
    let map = sess.get(originKey);
    if (!map && create) {
      map = new Map();
      sess.set(originKey, map);
    }
    return map;
  }

  setFromHeaders(sessionId, originKey, setCookieHeaders) {
    if (!setCookieHeaders?.length) return;
    const map = this._originMap(sessionId, originKey, true);
    for (const header of setCookieHeaders) {
      const [pair, ...attrs] = String(header).split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let path = '/';
      let expires = null;
      for (const attr of attrs) {
        const [k, v] = attr.split('=', 2).map((s) => s.trim());
        if (k.toLowerCase() === 'path') path = v || '/';
        if (k.toLowerCase() === 'max-age') {
          const secs = parseInt(v, 10);
          if (Number.isFinite(secs)) expires = secs <= 0 ? 0 : Date.now() + secs * 1000;
        } else if (k.toLowerCase() === 'expires') {
          const t = Date.parse(v);
          if (!Number.isNaN(t)) expires = t;
        }
      }
      if (expires !== null && expires <= Date.now()) {
        map.delete(name);
      } else {
        map.set(name, { value, path, expires });
      }
    }
  }

  getHeader(sessionId, originKey, requestPath = '/') {
    const map = this._originMap(sessionId, originKey);
    if (!map || map.size === 0) return undefined;
    const now = Date.now();
    const parts = [];
    for (const [name, c] of map) {
      if (c.expires && c.expires <= now) {
        map.delete(name);
        continue;
      }
      if (requestPath.startsWith(c.path || '/')) parts.push(`${name}=${c.value}`);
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
      for (const [origin, map] of sess) {
        for (const [name, c] of map) if (c.expires && c.expires <= now) map.delete(name);
        if (map.size === 0) sess.delete(origin);
      }
      if (sess.size === 0) this.sessions.delete(sid);
    }
  }
}

module.exports = { CookieJar };
