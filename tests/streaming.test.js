'use strict';

// Streaming rewrite tests: with a tiny PROXIO_X_MAX_REWRITE_BYTES, HTML
// documents stream through HtmlStreamRewriter instead of erroring.
// Fed one byte at a time (worst-case chunk boundaries) the output must
// match the buffered rewriteHtml exactly.
process.env.PROXIO_X_ALLOW_PRIVATE = 'true';
process.env.PROXIO_X_PROXY_RATE_LIMIT = '1000';
process.env.PROXIO_X_MAX_REWRITE_BYTES = '200';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createApp } = require('../server');
const { proxyUrl, rewriteHtml, HtmlStreamRewriter } = require('../src/rewriter');

let upstream, proxioX, upstreamPort, base;

const DOC = `<!doctype html><html lang="en"><head><title>Stream &amp; Test</title>
<link rel="stylesheet" href="/main.css">
<meta http-equiv="refresh" content="5; url=/landing">
<style>body{background:url(/bg.png)} @import "theme.css";</style>
<script src="/app.js"></script>
<script>var tpl = '<a href="https://example.com/inner">x</a>'; var ws = new WebSocket('wss://example.com/chat');</script>
</head><body><h1>hello</h1><a href="/page2">next</a>
<textarea><a href="https://example.com/inner">raw</a></textarea>
<img src="/img.png" srcset="/a.png 1x, /b.png 2x">
<div style="background:url(/inline.png)"></div>
</body></html>`;

before(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/chunked') {
      res.setHeader('Content-Type', 'text/html');
      // No Content-Length: chunked transfer, sent in awkward pieces
      // (split tags, split </script>, split attribute quotes).
      const pieces = [
        '<!doctype html><html><head><title>Chunked</title>',
        '<script src="/app.js"></scr',
        'ipt><script>var x = "<a href=\\"https://example.com/inner\\">x</a>";</script>',
        '<style>.a{background:url(/bg.png)}</style></head><body>',
        '<a href="/page2">next</a><img src="/img.png">',
        '<textarea><b href="/raw">raw</b></textarea></body></html>',
      ];
      res.writeHead(200);
      for (const p of pieces) res.write(p);
      res.end();
    } else if (req.url === '/declared') {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Length', Buffer.byteLength(DOC));
      res.end(DOC);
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

async function get(path) {
  const res = await fetch(base + path, { redirect: 'manual' });
  return { res, text: await res.text() };
}

describe('HtmlStreamRewriter (unit)', () => {
  it('matches rewriteHtml byte-for-byte when fed one byte at a time', () => {
    const expected = rewriteHtml(DOC, 'https://example.com/');
    const rw = new HtmlStreamRewriter('https://example.com/');
    let out = '';
    for (const ch of DOC) out += rw.write(ch);
    out += rw.end();
    assert.equal(out, expected);
  });

  it('matches rewriteHtml for random chunk splits', () => {
    const expected = rewriteHtml(DOC, 'https://example.com/');
    let seed = 42;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const rw = new HtmlStreamRewriter('https://example.com/');
    let out = '';
    let i = 0;
    while (i < DOC.length) {
      const n = 1 + Math.floor(rand() * 17);
      out += rw.write(DOC.slice(i, i + n));
      i += n;
    }
    out += rw.end();
    assert.equal(out, expected);
  });

  it('injects the shim after <head> and shields script bodies', () => {
    const rw = new HtmlStreamRewriter('https://example.com/');
    const out = rw.write('<html><head><script>var s = "<a href=\\"https://example.com/inner\\">x</a>";</script>') + rw.end();
    assert.match(out, /<head><script>window\.__PROXIO_X_ORIGIN__/);
    assert.ok(out.includes('var s = "<a href=\\"https://example.com/inner\\">x</a>";'), 'script body verbatim');
  });
});

describe('streamed proxying', () => {
  it('streams a chunked document past the rewrite limit', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/chunked`;
    const { res, text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 200);
    assert.match(text, /href="\/proxy\?u=/);
    assert.match(text, /src="\/proxy\?u=/);
    assert.ok(text.includes('var x = "<a href=\\"https://example.com/inner\\">x</a>";'), 'script body verbatim');
    assert.ok(text.includes('<b href="/raw">raw</b>'), 'textarea body verbatim');
    assert.match(text, /__PROXIO_X_ORIGIN__/);
  });

  it('streams when Content-Length declares a document over the limit', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/declared`;
    const { res, text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 200);
    assert.equal(text, rewriteHtml(DOC, target));
  });
});
