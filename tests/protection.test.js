'use strict';

// Built-in protection tests: executable downloads are refused and
// protection counters are exposed via /api/stats.
process.env.PROXIO_X_ALLOW_PRIVATE = 'true';
process.env.PROXIO_X_PROXY_RATE_LIMIT = '1000';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../server');

let upstream, proxioX, upstreamPort, base;
let upstreamHits = 0;

before(async () => {
  upstream = http.createServer((req, res) => {
    upstreamHits += 1;
    res.setHeader('Content-Type', 'text/html');
    res.end('<title>Upstream</title><p>ok</p>');
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = upstream.address().port;
  proxioX = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => proxioX.once('listening', r));
  base = `http://127.0.0.1:${proxioX.address().port}`;
});

after(async () => {
  proxioX.closeAllConnections?.();
  upstream.closeAllConnections?.();
  await new Promise((r) => proxioX.close(r));
  await new Promise((r) => upstream.close(r));
});

function proxied(path) {
  const u = Buffer.from(`http://127.0.0.1:${upstreamPort}${path}`).toString('base64url');
  return fetch(`${base}/proxy?u=${u}`, { redirect: 'manual' });
}

describe('executable download blocking', () => {
  it('refuses .exe / .msi / .apk downloads before fetching upstream', async () => {
    const beforeHits = upstreamHits;
    for (const path of ['/setup.exe', '/app.msi?dl=1', '/game.apk']) {
      const res = await proxied(path);
      assert.equal(res.status, 403, path);
      assert.match(await res.text(), /Executable download blocked/);
    }
    assert.equal(upstreamHits, beforeHits, 'blocked downloads must never reach the upstream');
  });

  it('still serves normal pages and JS bundles', async () => {
    const res = await proxied('/page.html');
    assert.equal(res.status, 200);
    const res2 = await proxied('/main.js');
    assert.equal(res2.status, 200);
  });
});

describe('protection stats', () => {
  it('exposes blocked counters', async () => {
    const res = await fetch(`${base}/api/stats`);
    assert.equal(res.status, 200);
    const stats = await res.json();
    assert.ok(Number.isInteger(stats.blockedExecutables));
    assert.ok(stats.blockedExecutables >= 3, 'previous test recorded blocks');
    assert.ok(Number.isInteger(stats.blockedTrackers));
    assert.ok(Number.isInteger(stats.blockedDomains));
  });
});
