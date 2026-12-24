'use strict';

// Redis client + rate limiter tests against a fake RESP server — no
// real Redis needed. The fake speaks just enough RESP to exercise the
// client's framing, parsing, and the rate limiter's INCR/PEXPIRE flow.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { RedisClient } = require('../src/redis');
const { createRateLimiter } = require('../src/rateLimit');

let server, port, counters, hashes;

function encodeInt(n) { return `:${n}\r\n`; }
function encodeBulk(s) { return `$${Buffer.byteLength(s)}\r\n${s}\r\n`; }
function encodeArray(items) { return `*${items.length}\r\n` + items.map(encodeBulk).join(''); }

function handleCommand(args, socket) {
  const cmd = String(args[0] || '').toUpperCase();
  switch (cmd) {
    case 'PING': socket.write('+PONG\r\n'); break;
    case 'AUTH':
    case 'SELECT': socket.write('+OK\r\n'); break;
    case 'INCR': {
      const key = String(args[1]);
      counters.set(key, (counters.get(key) || 0) + 1);
      socket.write(encodeInt(counters.get(key)));
      break;
    }
    case 'PEXPIRE':
    case 'EXPIRE': socket.write(encodeInt(1)); break;
    case 'HSET': {
      const key = String(args[1]);
      if (!hashes.has(key)) hashes.set(key, new Map());
      let added = 0;
      for (let i = 2; i + 1 < args.length; i += 2) {
        if (!hashes.get(key).has(String(args[i]))) added++;
        hashes.get(key).set(String(args[i]), String(args[i + 1]));
      }
      socket.write(encodeInt(added));
      break;
    }
    case 'HGETALL': {
      const h = hashes.get(String(args[1]));
      if (!h) { socket.write('*0\r\n'); break; }
      const items = [];
      for (const [f, v] of h) items.push(f, v);
      socket.write(encodeArray(items));
      break;
    }
    case 'DEL':
      counters.delete(String(args[1]));
      hashes.delete(String(args[1]));
      socket.write(encodeInt(1));
      break;
    default:
      socket.write('-ERR unknown command\r\n');
  }
}

function parseCommands(buf, onCmd) {
  // Returns the unconsumed tail.
  let pos = 0;
  for (;;) {
    if (pos >= buf.length) return buf.subarray(pos);
    const headerEnd = buf.indexOf('\r\n', pos);
    if (headerEnd === -1) return buf.subarray(pos);
    const header = buf.subarray(pos, headerEnd).toString();
    if (!header.startsWith('*')) return buf.subarray(pos);
    const count = Number(header.slice(1));
    let p = headerEnd + 2;
    const args = [];
    for (let i = 0; i < count; i++) {
      const lenEnd = buf.indexOf('\r\n', p);
      if (lenEnd === -1) return buf.subarray(pos);
      const len = Number(buf.subarray(p, lenEnd).toString().slice(1));
      if (buf.length < lenEnd + 2 + len + 2) return buf.subarray(pos);
      args.push(buf.subarray(lenEnd + 2, lenEnd + 2 + len).toString());
      p = lenEnd + 2 + len + 2;
    }
    pos = p;
    onCmd(args);
  }
}

before(async () => {
  counters = new Map();
  hashes = new Map();
  server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      buf = parseCommands(buf, (args) => handleCommand(args, socket));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});

after(async () => {
  await new Promise((r) => server.close(r));
});

describe('RedisClient (fake RESP server)', () => {
  it('speaks RESP: ping, incr, hash round-trip', async () => {
    const redis = new RedisClient(`redis://127.0.0.1:${port}`);
    try {
      assert.equal(await redis.command('PING'), 'PONG');
      assert.equal(await redis.command('INCR', 'k'), 1);
      assert.equal(await redis.command('INCR', 'k'), 2);
      assert.equal(await redis.command('PEXPIRE', 'k', 60000), 1);
      await redis.command('HSET', 'h', 'f1', 'v1', 'f2', 'v2');
      const flat = await redis.command('HGETALL', 'h');
      assert.deepEqual(new Map(zip(flat)), new Map([['f1', 'v1'], ['f2', 'v2']]));
      assert.equal(redis.isAvailable(), true);
    } finally {
      redis.destroy();
    }
  });
});

function zip(flat) {
  const pairs = [];
  for (let i = 0; i + 1 < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
  return pairs;
}

describe('Redis-backed rate limiting', () => {
  function fakeRes() {
    const res = {
      statusCode: null,
      body: null,
      headers: {},
      set(k, v) { this.headers[k] = v; return this; },
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    return res;
  }
  function fakeReq(ip, cookie) {
    return { ip, headers: cookie ? { cookie } : {}, socket: { remoteAddress: ip } };
  }

  it('enforces the IP limit across requests', async () => {
    const redis = new RedisClient(`redis://127.0.0.1:${port}`);
    try {
    const limiter = createRateLimiter({ limit: 2, windowMs: 60000, redis });
    for (let i = 0; i < 2; i++) {
      const res = fakeRes();
      let nexted = false;
      await limiter(fakeReq('10.0.0.1'), res, () => { nexted = true; });
      assert.equal(nexted, true, `request ${i} should pass`);
    }
    const res = fakeRes();
    let nexted = false;
    await limiter(fakeReq('10.0.0.1'), res, () => { nexted = true; });
    assert.equal(nexted, false);
    assert.equal(res.statusCode, 429);
    assert.ok(res.headers['Retry-After']);
    } finally { redis.destroy(); }
  });

  it('enforces a per-session limit independently of the IP', async () => {
    const redis = new RedisClient(`redis://127.0.0.1:${port}`);
    try {
    const limiter = createRateLimiter({ limit: 10, windowMs: 60000, sessionLimit: 1, redis });
    const res1 = fakeRes();
    await limiter(fakeReq('10.0.0.2', 'proxio_x_sid=session-a'), res1, () => {});
    assert.equal(res1.statusCode, null, 'first session request passes');
    const res2 = fakeRes();
    await limiter(fakeReq('10.0.0.3', 'proxio_x_sid=session-a'), res2, () => {});
    assert.equal(res2.statusCode, 429, 'second request from the same session (different IP) is limited');
    } finally { redis.destroy(); }
  });

  it('limit 0 means unlimited (no 429s)', async () => {
    const limiter = createRateLimiter({ limit: 0, windowMs: 60000, sessionLimit: 0 });
    for (let i = 0; i < 20; i++) {
      const res = fakeRes();
      let nexted = false;
      await limiter(fakeReq('10.0.0.20'), res, () => { nexted = true; });
      assert.equal(nexted, true, `request ${i} should pass with unlimited limits`);
      assert.equal(res.statusCode, null);
    }
  });

  it('falls back to in-memory counters when Redis is unreachable', async () => {
    const redis = new RedisClient('redis://127.0.0.1:1'); // nothing listening
    try {
    const limiter = createRateLimiter({ limit: 1, windowMs: 60000, redis });
    const res1 = fakeRes();
    let nexted1 = false;
    await limiter(fakeReq('10.0.0.9'), res1, () => { nexted1 = true; });
    assert.equal(nexted1, true, 'first request passes via fallback');
    const res2 = fakeRes();
    let nexted2 = false;
    await limiter(fakeReq('10.0.0.9'), res2, () => { nexted2 = true; });
    assert.equal(nexted2, false, 'fallback still rate-limits');
    assert.equal(res2.statusCode, 429);
    } finally { redis.destroy(); }
  });
});
