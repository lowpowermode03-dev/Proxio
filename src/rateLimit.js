'use strict';

const config = require('./config');
const { getRedisClient } = require('./redis');

/**
 * Fixed-window rate limiting, two independent keys per request:
 *  - client IP (config.proxyRateLimit)
 *  - Proxio-X session (proxio_x_sid cookie, config.proxySessionRateLimit)
 * The session key matters behind NAT / school networks, where many
 * users share one IP and one abusive session would otherwise starve
 * everyone else sharing it.
 *
 * Storage: in-memory Maps by default. When PROXIO_X_REDIS_URL is set,
 * counters live in Redis (INCR + PEXPIRE) so limits hold across
 * instances; a Redis outage falls back to in-memory counting rather
 * than failing requests open or closed.
 */
function sessionIdFrom(req) {
  const m = (req.headers.cookie || '').match(/(?:^|;\s*)proxio_x_sid=([^;]+)/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return null;
  }
}

function createRateLimiter({ limit, windowMs, sessionLimit = 0, redis = null }) {
  const ipHits = new Map(); // ip -> { windowStart, count }
  const sessionHits = new Map(); // sessionId -> { windowStart, count }

  function memoryCheck(store, key, lim) {
    const now = Date.now();
    let entry = store.get(key);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
      store.set(key, entry);
    }
    entry.count += 1;
    const allowed = entry.count <= lim;
    // Opportunistic cleanup so the Maps cannot grow without bound.
    if (store.size > 5000) {
      for (const [k, v] of store) if (now - v.windowStart >= windowMs) store.delete(k);
    }
    return { allowed, retryAfterMs: windowMs - (now - entry.windowStart) };
  }

  async function redisCheck(key, redisLimit) {
    const count = await redis.command('INCR', key);
    if (count === 1) await redis.command('PEXPIRE', key, windowMs);
    return { allowed: count <= redisLimit, retryAfterMs: windowMs };
  }

  return async function rateLimit(req, res, next) {
    // 0 means unlimited for that key (see config.rateEnv).
    if (limit <= 0 && sessionLimit <= 0) return next();
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    try {
      if (redis) {
        if (limit > 0) {
          const ipResult = await redisCheck(`proxio-x:rl:ip:${ip}`, limit);
          if (!ipResult.allowed) return tooMany(res, ipResult.retryAfterMs);
        }
        const sid = sessionIdFrom(req);
        if (sid && sessionLimit > 0) {
          const sessResult = await redisCheck(`proxio-x:rl:sess:${sid}`, sessionLimit);
          if (!sessResult.allowed) return tooMany(res, sessResult.retryAfterMs);
        }
        return next();
      }
    } catch {
      // Redis down: fall through to the in-memory counters below.
    }
    if (limit > 0) {
      const ipResult = memoryCheck(ipHits, ip, limit);
      if (!ipResult.allowed) return tooMany(res, ipResult.retryAfterMs);
    }
    const sid = sessionIdFrom(req);
    if (sid && sessionLimit > 0) {
      const sessResult = memoryCheck(sessionHits, sid, sessionLimit);
      if (!sessResult.allowed) return tooMany(res, sessResult.retryAfterMs);
    }
    next();
  };
}

function tooMany(res, retryAfterMs) {
  res.set('Retry-After', String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
  return res.status(429).json({
    error: 'Too many proxy requests. Please wait a moment and try again.',
  });
}

const proxyRateLimit = createRateLimiter({
  limit: config.proxyRateLimit,
  windowMs: config.rateWindowMs,
  sessionLimit: config.proxySessionRateLimit,
  redis: getRedisClient(),
});

module.exports = { createRateLimiter, proxyRateLimit, sessionIdFrom };
