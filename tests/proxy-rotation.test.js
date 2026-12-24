'use strict';

// Egress rotation tests: with PROXIO_X_UPSTREAM_PROXIES set, proxied
// requests leave through those proxies (round-robin, failover), and
// WebSocket upgrades use the same tunnels. Fake CONNECT / SOCKS5
// servers stand in for real proxy services.
process.env.PROXIO_X_ALLOW_PRIVATE = 'true';
process.env.PROXIO_X_PROXY_RATE_LIMIT = '1000';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');

let upstream, proxyA, proxyB, proxioX, base, upstreamPort;
const counts = { A: 0, B: 0 };
let flakyA = false; // when true, proxy A destroys sockets on sight

const proxySockets = new Set(); // every socket a fake proxy owns, for teardown
function makeConnectProxy(port, key) {
  return net.createServer((client) => {
    proxySockets.add(client);
    client.on('close', () => proxySockets.delete(client));
    if (flakyA && key === 'A') { client.destroy(); return; }
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      client.removeListener('data', onData);
      const firstLine = buf.subarray(0, idx).toString('latin1').split('\r\n')[0];
      const m = /^CONNECT ([^:\s]+):(\d+) HTTP\/1\.[01]$/.exec(firstLine);
      if (!m) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
      counts[key] += 1;
      const target = net.connect(Number(m[2]), m[1], () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        target.pipe(client);
        client.pipe(target);
      });
      proxySockets.add(target);
      target.on('close', () => proxySockets.delete(target));
      target.on('error', () => client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
      client.on('error', () => target.destroy());
    };
    client.on('data', onData);
  }).listen(port, '127.0.0.1');
}

function makeSocks5Server() {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let stage = 0;
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (stage === 0) {
          if (buf.length < 2) return;
          if (buf[0] !== 5) { sock.destroy(); return; }
          sock.write(Buffer.from([5, 0])); // no-auth method
          buf = Buffer.alloc(0); // consume the greeting before parsing the request
          stage = 1;
          return;
        }
        if (buf.length < 4) return;
        const atyp = buf[3];
        const addrLen = atyp === 1 ? 4 : atyp === 4 ? 16 : buf[4];
        if (buf.length < 4 + addrLen + 2) return;
        const host = atyp === 1 ? buf.subarray(4, 8).join('.') : buf.subarray(4, 4 + buf[4]).toString('ascii');
        const port = buf.readUInt16BE(4 + addrLen);
        const target = net.connect(port, host, () => {
          sock.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          target.pipe(sock);
          sock.pipe(target);
        });
        target.on('error', () => sock.destroy());
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// Minimal WebSocket echo server: completes the upgrade, echoes text frames.
function makeWsEchoServer() {
  return new Promise((resolve) => {
    const server = http.createServer();
    server.on('upgrade', (req, socket) => {
      const accept = crypto.createHash('sha1')
        .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
        .digest('base64');
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        for (;;) {
          if (buf.length < 2) return;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let off = 2;
          if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
          if (buf.length < off + (masked ? 4 : 0) + len) return;
          const mask = masked ? buf.subarray(off, off + 4) : null;
          const payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), off + (masked ? 4 : 0) + len));
          if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
          socket.write(Buffer.concat([Buffer.from([0x81, payload.length]), payload]));
          buf = buf.subarray(off + (masked ? 4 : 0) + len);
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

before(async () => {
  upstream = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Connection', 'close');
    res.end('<html><head><title>Upstream</title></head><body><a href="/page2">next</a></body></html>');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = upstream.address().port;
  proxyA = makeConnectProxy(45731, 'A');
  proxyB = makeConnectProxy(45732, 'B');
  // Set env before requiring the app so config picks up the proxy list.
  process.env.PROXIO_X_UPSTREAM_PROXIES = 'http://127.0.0.1:45731,http://127.0.0.1:45732';
  const { createApp } = require('../server');
  const { attachWebSocket } = require('../src/proxyHandler');
  proxioX = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => proxioX.once('listening', r));
  attachWebSocket(proxioX); // start() normally wires this; tests use createApp()
  base = `http://127.0.0.1:${proxioX.address().port}`;
});

after(async () => {
  // Force-close keep-alive sockets: plain close() waits on them forever.
  proxioX.closeAllConnections?.();
  upstream.closeAllConnections?.();
  for (const s of proxySockets) s.destroy();
  await new Promise((r) => proxioX.close(r));
  await new Promise((r) => upstream.close(r));
  await new Promise((r) => proxyA.close(r));
  await new Promise((r) => proxyB.close(r));
});

async function proxied(target) {
  const u = Buffer.from(target).toString('base64url');
  const res = await fetch(`${base}/proxy?u=${u}`, { redirect: 'manual' });
  return { res, text: await res.text() };
}

describe('egress rotation', () => {
  it('round-robins proxied requests between upstream proxies', async () => {
    counts.A = 0; counts.B = 0;
    const target = `http://127.0.0.1:${upstreamPort}/`;
    const first = await proxied(target);
    const second = await proxied(target);
    assert.equal(first.res.status, 200);
    assert.equal(second.res.status, 200);
    assert.match(first.text, /href="\/proxy\?u=/);
    assert.match(second.text, /href="\/proxy\?u=/);
    assert.equal(counts.A, 1, 'first request used one proxy');
    assert.equal(counts.B, 1, 'second request rotated to the other proxy');
  });

  it('fails over to the next proxy when one drops the connection', async () => {
    counts.A = 0; counts.B = 0;
    flakyA = true;
    try {
      const { res, text } = await proxied(`http://127.0.0.1:${upstreamPort}/`);
      assert.equal(res.status, 200);
      assert.match(text, /href="\/proxy\?u=/);
      assert.equal(counts.B, 1, 'request succeeded via the surviving proxy');
    } finally {
      flakyA = false;
    }
  });
});

describe('proxy helpers', () => {
  it('nextProxies cycles through the configured list', () => {
    const { nextProxies } = require('../src/proxyHandler');
    const a = nextProxies(), b = nextProxies(), c = nextProxies();
    assert.equal(a.length, 2);
    assert.notEqual(a[0], a[1]);
    assert.notEqual(a[0], b[0], 'rotation advances');
    assert.equal(a[0], c[0], 'rotation wraps');
  });

  it('connects through a SOCKS5 proxy', async () => {
    const { socks5Connect } = require('../src/proxyHandler');
    const socks = await makeSocks5Server();
    try {
      const sock = await socks5Connect(new URL(`socks5://127.0.0.1:${socks.address().port}`), '127.0.0.1', upstreamPort);
      sock.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1:${upstreamPort}\r\nConnection: close\r\n\r\n`);
      const body = await new Promise((resolve, reject) => {
        let data = '';
        sock.on('data', (c) => { data += c; });
        sock.on('end', () => resolve(data));
        sock.on('error', reject);
      });
      assert.match(body, /<title>Upstream<\/title>/);
    } finally {
      socks.close();
    }
  });
});

describe('WebSocket through an upstream proxy', () => {
  it('upgrades /proxy-ws through a CONNECT tunnel', async () => {
    const echo = await makeWsEchoServer();
    let sock;
    try {
      const wsUrl = `ws://127.0.0.1:${echo.address().port}/chat`;
      const u = Buffer.from(wsUrl).toString('base64url');
      const key = crypto.randomBytes(16).toString('base64');
      sock = net.connect(Number(base.split(':').pop()), '127.0.0.1');
      sock.write(`GET /proxy-ws?u=${u} HTTP/1.1\r\nHost: ${base.slice(7)}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      let buf = Buffer.alloc(0);
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no 101 response')), 5000);
        sock.on('data', function onChunk(chunk) {
          buf = Buffer.concat([buf, chunk]);
          if (buf.indexOf('\r\n\r\n') !== -1) {
            clearTimeout(timer);
            sock.removeListener('data', onChunk);
            assert.match(buf.subarray(0, buf.indexOf('\r\n\r\n')).toString(), /101/);
            resolve();
          }
        });
        sock.on('error', reject);
      });
      // Send a masked "hello" frame and expect the echo back.
      const payload = Buffer.from('hello');
      const mask = crypto.randomBytes(4);
      const masked = Buffer.from(payload.map((b, i) => b ^ mask[i % 4]));
      sock.write(Buffer.concat([Buffer.from([0x81, 0x80 | payload.length]), mask, masked]));
      const echoText = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no echo')), 5000);
        sock.on('data', (chunk) => {
          clearTimeout(timer);
          if (chunk.length >= 2 && (chunk[1] & 0x7f) === payload.length) {
            resolve(chunk.subarray(2).toString());
          }
        });
        sock.on('error', reject);
      });
      assert.equal(echoText, 'hello');
    } finally {
      sock?.destroy();
      echo.close();
    }
  });
});
