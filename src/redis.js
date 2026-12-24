'use strict';

const net = require('node:net');
const tls = require('node:tls');
const { log } = require('./logger');

/**
 * Minimal RESP2 client — just enough for Proxio-X's rate limiter and
 * cookie store (PING, INCR, PEXPIRE, EXPIRE, HSET, HGETALL, DEL, SET,
 * GET). No dependency; speaks the wire protocol directly.
 *
 * This is intentionally tiny and single-connection. A Redis failure
 * must never take Proxio-X down: callers fall back to in-memory state
 * when `isAvailable()` is false or a command rejects.
 */
class RedisClient {
  constructor(url) {
    const parsed = new URL(url);
    this.url = url;
    this.host = parsed.hostname;
    this.port = Number(parsed.port || (parsed.protocol === 'rediss:' ? 6380 : 6379));
    this.secure = parsed.protocol === 'rediss:';
    this.auth = parsed.password ? decodeURIComponent(parsed.password) : '';
    this.db = parsed.pathname && parsed.pathname !== '/' ? Number(parsed.pathname.slice(1)) || 0 : 0;
    this.socket = null;
    this.buffer = Buffer.alloc(0);
    this.pending = []; // queue of { resolve, reject }
    this.connected = false;
    this.connecting = null;
    this.warned = false;
  }

  isAvailable() {
    return this.connected;
  }

  connect() {
    if (this.connected) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const socket = this.secure
        ? tls.connect({ host: this.host, port: this.port, servername: this.host })
        : net.connect({ host: this.host, port: this.port });
      socket.setTimeout(5000);
      socket.once('error', (err) => {
        this.connecting = null;
        this.warnOnce('Redis connection error', err);
        reject(err);
      });
      socket.once('connect', () => {
        this.socket = socket;
        socket.removeAllListeners('error');
        socket.on('error', () => this._drop());
        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => this._drop());
        socket.setTimeout(0);
        this.connected = true;
        // Auth + select DB first, then resolve.
        const init = [];
        if (this.auth) init.push(['AUTH', this.auth]);
        if (this.db) init.push(['SELECT', String(this.db)]);
        if (!init.length) {
          this.connecting = null;
          resolve();
          return;
        }
        Promise.all(init.map(([cmd, ...args]) => this.command(cmd, ...args)))
          .then(() => {
            this.connecting = null;
            resolve();
          })
          .catch((err) => {
            this.connecting = null;
            reject(err);
          });
      });
    });
    return this.connecting;
  }

  /** Close the connection and reject anything still pending. */
  destroy() {
    try { this.socket?.destroy(); } catch {}
    this._drop();
  }

  warnOnce(msg, err) {
    if (this.warned) return;
    this.warned = true;
    log('warn', 'redis_unavailable', { message: msg, error: err });
  }

  _drop() {
    this.connected = false;
    this.socket = null;
    const pending = this.pending.splice(0);
    for (const p of pending) p.reject(new Error('Redis connection dropped'));
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const parsed = parseReply(this.buffer, 0);
      if (!parsed) break; // incomplete reply: wait for more data
      this.buffer = this.buffer.subarray(parsed.next);
      const waiter = this.pending.shift();
      if (!waiter) continue;
      if (parsed.value instanceof Error) waiter.reject(parsed.value);
      else waiter.resolve(parsed.value);
    }
  }

  command(...args) {
    return new Promise((resolve, reject) => {
      const encode = (arg) => {
        const buf = Buffer.from(String(arg), 'utf8');
        return Buffer.concat([Buffer.from(`$${buf.length}\r\n`), buf, Buffer.from('\r\n')]);
      };
      const payload = Buffer.concat([
        Buffer.from(`*${args.length}\r\n`),
        ...args.map(encode),
      ]);
      const attempt = () => {
        if (!this.connected || !this.socket) {
          this.connect().then(() => attempt()).catch(reject);
          return;
        }
        this.pending.push({ resolve, reject });
        this.socket.write(payload);
        // Command timeout: a hung Redis must not stall the proxy.
        setTimeout(() => {
          const idx = this.pending.findIndex((p) => p.resolve === resolve);
          if (idx !== -1) {
            this.pending.splice(idx, 1);
            reject(new Error('Redis command timeout'));
          }
        }, 2000).unref?.();
      };
      attempt();
    });
  }
}

/** Parse one RESP2 reply starting at `offset`. Returns
    { value, next } on success, or null if more bytes are needed. */
function parseReply(buf, offset) {
  if (offset >= buf.length) return null;
  const type = String.fromCharCode(buf[offset]);
  const crlf = buf.indexOf('\r\n', offset);
  if (crlf === -1) return null;
  const line = buf.subarray(offset + 1, crlf).toString();
  const afterLine = crlf + 2;
  switch (type) {
    case '+':
      return { value: line, next: afterLine };
    case ':':
      return { value: Number(line), next: afterLine };
    case '-':
      return { value: new Error(line), next: afterLine };
    case '$': {
      const len = Number(line);
      if (len === -1) return { value: null, next: afterLine };
      if (buf.length < afterLine + len + 2) return null;
      return { value: buf.subarray(afterLine, afterLine + len).toString(), next: afterLine + len + 2 };
    }
    case '*': {
      const count = Number(line);
      if (count === -1) return { value: null, next: afterLine };
      const items = [];
      let pos = afterLine;
      for (let i = 0; i < count; i++) {
        const item = parseReply(buf, pos);
        if (!item) return null;
        items.push(item.value);
        pos = item.next;
      }
      return { value: items, next: pos };
    }
    default:
      return { value: new Error(`Unknown RESP type ${type}`), next: afterLine };
  }
}

let singleton = null;
function getRedisClient() {
  const config = require('./config');
  if (!config.redisUrl) return null;
  if (!singleton) singleton = new RedisClient(config.redisUrl);
  return singleton;
}

module.exports = { RedisClient, getRedisClient };
