'use strict';

// Background tasks: server-side WebSocket / keep-alive jobs that keep
// running after the Proxio-X page is closed. The manager owns the
// upstream connection; clients only view / send.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { TaskManager } = require('../src/bgTasks');

let upstream;
let upstreamPort;

before(async () => {
  upstream = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    res.end('ok');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = upstream.address().port;
});

after(async () => {
  upstream.close();
});

const waitFor = async (fn, timeout = 3000) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('waitFor timed out');
};

describe('background tasks: ping', () => {
  it('goes online and records a ping message', async () => {
    const m = new TaskManager();
    const t = await m.create(
      { type: 'ping', url: `http://127.0.0.1:${upstreamPort}/`, intervalMs: 60_000 },
      { skipDns: true },
    );
    const online = await waitFor(() => t.status === 'online');
    assert.equal(online, true);
    assert.ok(t.messages.length >= 1);
    assert.match(t.messages[0].data, /HTTP 200/);
    assert.ok(t.lastSeen > 0);
    m.stop(t.id);
  });

  it('rejects a WebSocket URL for a ping task and a bad protocol', async () => {
    const m = new TaskManager();
    await assert.rejects(() => m.create({ type: 'ping', url: 'ws://example.com/' }, { skipDns: true }));
    await assert.rejects(() => m.create({ type: 'ws', url: 'https://example.com/' }, { skipDns: true }));
    await assert.rejects(() => m.create({ type: 'ws', url: 'not a url' }, { skipDns: true }));
  });

  it('dedupes by type+URL and restarts a stopped task', async () => {
    const m = new TaskManager();
    const def = { type: 'ping', url: `http://127.0.0.1:${upstreamPort}/dedupe`, intervalMs: 60_000 };
    const a = await m.create(def, { skipDns: true });
    const b = await m.create(def, { skipDns: true });
    assert.equal(a.id, b.id);
    assert.equal(m.tasks.size, 1);
    m.stop(a.id);
    assert.equal(m.tasks.size, 0);
    // After a stop the task is gone; starting again creates a fresh one.
    const c = await m.create(def, { skipDns: true });
    assert.notEqual(c.id, a.id);
    assert.equal(c.status, 'connecting');
    m.stop(c.id);
  });
});

describe('background tasks: WebSocket (fake client)', () => {
  it('buffers incoming messages and relays sent ones', async () => {
    const instances = [];
    class FakeWebSocket {
      static OPEN = 1;
      constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.sent = [];
        this.listeners = {};
        instances.push(this);
        setTimeout(() => {
          this.readyState = 1;
          this._emit('open');
        }, 5);
      }
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
      _emit(ev, ...args) { (this.listeners[ev] || []).forEach((fn) => fn(...args)); }
      send(data) { this.sent.push(data); }
      close() { this.readyState = 3; this._emit('close'); }
    }
    const original = global.WebSocket;
    global.WebSocket = FakeWebSocket;
    try {
      const m = new TaskManager();
      const t = await m.create({ type: 'ws', url: 'wss://example.com/socket', name: 'Test socket' }, { skipDns: true });
      await waitFor(() => t.status === 'online');
      instances[0]._emit('message', { data: 'hello from server' });
      assert.equal(t.messages.at(-1).data, 'hello from server');
      assert.equal(t.messages.at(-1).dir, 'in');

      m.send(t.id, 'hello from client');
      assert.deepEqual(instances[0].sent, ['hello from client']);
      assert.equal(t.messages.at(-1).dir, 'out');
      assert.equal(m.messages(t.id, 1).length, 1); // since=1 excludes first

      m.stop(t.id);
      assert.equal(m.tasks.size, 0);
    } finally {
      global.WebSocket = original;
    }
  });

  it('schedules a reconnect after the upstream closes', async () => {
    const instances = [];
    class FakeWebSocket {
      static OPEN = 1;
      constructor(url) {
        this.url = url;
        this.readyState = 0;
        this.listeners = {};
        instances.push(this);
        setTimeout(() => { this.readyState = 1; this._emit('open'); }, 5);
      }
      addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
      _emit(ev, ...args) { (this.listeners[ev] || []).forEach((fn) => fn(...args)); }
      close() { this.readyState = 3; this._emit('close'); }
    }
    const original = global.WebSocket;
    global.WebSocket = FakeWebSocket;
    try {
      const m = new TaskManager();
      const t = await m.create({ type: 'ws', url: 'wss://example.com/reconnect' }, { skipDns: true });
      await waitFor(() => t.status === 'online');
      instances[0].readyState = 3;
      instances[0]._emit('close');
      assert.equal(t.status, 'reconnecting');
      // Backoff starts at 1s; a new socket appears within a few seconds.
      await waitFor(() => instances.length >= 2, 4000);
      m.stop(t.id);
    } finally {
      global.WebSocket = original;
    }
  });
});
