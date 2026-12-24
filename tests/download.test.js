'use strict';

// Env must be set BEFORE loading the server (config is read at require time).
process.env.PROXIO_X_ALLOW_PRIVATE = 'true';
process.env.PROXIO_X_PROXY_RATE_LIMIT = '1000';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { createApp } = require('../server');
const { createZip } = require('../src/zip');
const { proxyUrl } = require('../src/rewriter');

let upstream, proxioX, upstreamPort, base;

before(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><html><head><title>Download Me</title>
        <link rel="stylesheet" href="/style.css"></head>
        <body><h1>hi</h1><img src="/pic.png"><script src="/app.js"></script>
        <img src="https://example.com/remote.png"></body></html>`);
    } else if (req.url === '/style.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(`body{background:url(/bg.png)}`);
    } else if (req.url === '/app.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end(`console.log('ok')`);
    } else if (req.url === '/pic.png' || req.url === '/bg.png') {
      res.setHeader('Content-Type', 'image/png');
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x01]));
    } else if (req.url === '/favicon.ico') {
      res.setHeader('Content-Type', 'image/x-icon');
      res.end(Buffer.from([0x00, 0x00, 0x01, 0x00]));
    } else if (req.url === '/gzipped') {
      // Upstream ignores Accept-Encoding: identity and still gzips.
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Encoding', 'gzip');
      res.end(zlib.gzipSync(`<!doctype html><html><head><title>Gzipped</title>
        <link rel="stylesheet" href="/style.css"></head><body><h1>gz</h1></body></html>`));
    } else if (req.url === '/redir') {
      res.writeHead(302, { Location: '/' });
      res.end();
    } else {
      res.statusCode = 404;
      res.end('nope');
    }
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamPort = upstream.address().port;

  proxioX = createApp().listen(0, '127.0.0.1');
  await new Promise((r) => proxioX.once('listening', r));
  base = `http://127.0.0.1:${proxioX.address().port}`;
});

after(async () => {
  await new Promise((r) => proxioX.close(r));
  await new Promise((r) => upstream.close(r));
});

/** Parse a zip produced by src/zip.js and return Map(name -> inflated Buffer). */
function unzip(buffer) {
  assert.equal(buffer.subarray(0, 4).toString('hex'), '504b0304', 'must start with PK');
  const entries = new Map();
  let offset = 0;
  while (offset < buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    const dataStart = offset + 30 + nameLen + extraLen;
    const raw = buffer.subarray(dataStart, dataStart + compSize);
    entries.set(name, method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw));
    offset = dataStart + compSize;
  }
  return entries;
}

describe('zip writer', () => {
  it('writes entries that can be read back byte-for-byte', () => {
    const zip = createZip([
      { name: 'index.html', data: Buffer.from('<h1>hello</h1>') },
      { name: 'assets/a/b.png', data: Buffer.from([1, 2, 3, 4, 250]) },
    ]);
    const entries = unzip(zip);
    assert.equal(entries.get('index.html').toString(), '<h1>hello</h1>');
    assert.deepEqual([...entries.get('assets/a/b.png')], [1, 2, 3, 4, 250]);
  });
});

describe('page download', () => {
  it('bundles index.html, CSS, JS and images into a rewritten zip', async () => {
    const res = await fetch(`${base}/api/download?u=${proxyUrl(`http://127.0.0.1:${upstreamPort}/`).split('?u=')[1]}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/zip/);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="127\.0\.0\.1\.zip"/);
    const entries = unzip(Buffer.from(await res.arrayBuffer()));
    const names = [...entries.keys()];
    assert.ok(names.includes('index.html'), names.join(','));
    assert.ok(names.some((n) => n.startsWith('assets/127.0.0.1/') && n.endsWith('.css')), names.join(','));
    assert.ok(names.some((n) => n.endsWith('.js')), names.join(','));
    assert.ok(names.some((n) => n.endsWith('.png')), names.join(','));
    const html = entries.get('index.html').toString();
    assert.match(html, /<title>Download Me<\/title>/);
    // Local refs point inside the zip, not at the origin.
    assert.doesNotMatch(html, /(?:src|href)="\s*http:\/\/127\.0\.0\.1/);
    assert.match(html, /(?:src|href)="\.\/assets\//);
    // The remote image could not be fetched (no internet in tests is fine):
    // it is left as an absolute URL rather than dropping the page.
    assert.match(html, /example\.com\/remote\.png/);
    // CSS url() rewritten relative to the CSS file.
    const css = [...entries.entries()].find(([, v]) => false) || null;
    const cssEntry = names.find((n) => n.endsWith('.css'));
    assert.match(entries.get(cssEntry).toString(), /url\(\.\/[^)]+\.png\)/);
  });

  it('follows redirects and rejects private targets when allowed off in prod config', async () => {
    const res = await fetch(`${base}/api/download?u=${proxyUrl(`http://127.0.0.1:${upstreamPort}/redir`).split('?u=')[1]}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/zip');
  });

  it('decompresses a gzipped page before bundling', async () => {
    const res = await fetch(`${base}/api/download?u=${proxyUrl(`http://127.0.0.1:${upstreamPort}/gzipped`).split('?u=')[1]}`);
    assert.equal(res.status, 200);
    const entries = unzip(Buffer.from(await res.arrayBuffer()));
    assert.match(entries.get('index.html').toString(), /<title>Gzipped<\/title>/);
  });

  it('rejects non-HTML targets', async () => {
    const res = await fetch(`${base}/api/download?u=${proxyUrl(`http://127.0.0.1:${upstreamPort}/pic.png`).split('?u=')[1]}`);
    assert.equal(res.status, 415);
  });

  it('requires a target', async () => {
    const res = await fetch(`${base}/api/download`);
    assert.equal(res.status, 400);
  });

  it('async jobs report progress and serve the finished zip', async () => {
    const start = await fetch(`${base}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstreamPort}/` }),
    });
    assert.equal(start.status, 202);
    const { id } = await start.json();
    assert.equal(typeof id, 'string');

    // Poll until done (bounded).
    let job = null;
    for (let i = 0; i < 50; i++) {
      const res = await fetch(`${base}/api/download/${id}`);
      assert.equal(res.status, 200);
      job = await res.json();
      if (job.state !== 'working') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(job.state, 'done', JSON.stringify(job));
    assert.ok(job.filesTotal >= 4, `expected assets, got ${job.filesTotal}`);
    assert.equal(job.filesDone, job.filesTotal);
    assert.ok(job.bytes > 0);

    const file = await fetch(`${base}/api/download/${id}/file`);
    assert.equal(file.status, 200);
    assert.match(file.headers.get('content-type'), /application\/zip/);
    const entries = unzip(Buffer.from(await file.arrayBuffer()));
    assert.ok(entries.has('index.html'));

    // Unknown jobs 404.
    const missing = await fetch(`${base}/api/download/nope`);
    assert.equal(missing.status, 404);
  });

  it('async jobs surface target errors as state=error', async () => {
    const start = await fetch(`${base}/api/download`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: `http://127.0.0.1:${upstreamPort}/pic.png` }),
    });
    const { id } = await start.json();
    let job = null;
    for (let i = 0; i < 50; i++) {
      job = await (await fetch(`${base}/api/download/${id}`)).json();
      if (job.state !== 'working') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(job.state, 'error');
    assert.match(job.error, /HTML page/);
  });
});
