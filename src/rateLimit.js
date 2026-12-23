'use strict';

const config = require('./config');

/**
 * Fixed-window in-memory rate limiter (per client IP).
 * Suitable for a single Proxio instance; use a shared store (Redis) if you
 * run multiple instances behind a load balancer.
 */
function createRateLimiter({ limit, windowMs }) {
  const hits = new Map(); // ip -> { windowStart, count }
  return function rateLimit(req, res, next) {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    let entry = hits.get(ip);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
      hits.set(ip, entry);
    }
    entry.count += 1;
    if (entry.count > limit) {
      res.set('Retry-After', String(Math.ceil((windowMs - (now - entry.windowStart)) / 1000)));
      return res.status(429).json({
        error: 'Too many proxy requests. Please wait a moment and try again.',
      });
    }
    // Opportunistic cleanup so the Map cannot grow without bound.
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (now - v.windowStart >= windowMs) hits.delete(k);
    }
    next();
  };
}

const proxyRateLimit = createRateLimiter({
  limit: config.proxyRateLimit,
  windowMs: config.rateWindowMs,
});

module.exports = { createRateLimiter, proxyRateLimit };
