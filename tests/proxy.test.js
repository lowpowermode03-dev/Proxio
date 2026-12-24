'use strict';

// Env must be set BEFORE loading the server (config is read at require time).
// Only these tests set ALLOW_PRIVATE so a local mock upstream on
// 127.0.0.1 can be proxied.
process.env.PROXIO_X_ALLOW_PRIVATE = 'true';
process.env.PROXIO_X_PROXY_RATE_LIMIT = '1000';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { createApp } = require('../server');
const { proxyUrl, fromBase64Url, rewriteHtml, rewriteCssUrls, rewriteBody, rewriteJsImports } = require('../src/rewriter');
const { isBlockedIP } = require('../src/ssrf');

let upstream, proxioX, upstreamPort, base;

before(async () => {
  upstream = http.createServer((req, res) => {
    if (req.url === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Set-Cookie', 'session=abc123; Path=/');
      res.end(`<!doctype html><html><head><title>Mock Site</title>
        <link rel="stylesheet" href="/style.css"></head>
        <body><h1>hello</h1><a href="/page2">next</a>
        <img src="/img.png"><img src="https://example.com/x.png">
        <script src="/app.js"></script></body></html>`);
    } else if (req.url === '/style.css') {
      res.setHeader('Content-Type', 'text/css');
      res.end(`body{background:url(/bg.png)} @import "theme.css";`);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/final' });
      res.end();
    } else if (req.url === '/final') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<title>Final</title><p>landed</p>');
    } else if (req.url === '/echo-cookie') {
      res.setHeader('Content-Type', 'text/plain');
      res.end(req.headers.cookie || '');
    } else if (req.url === '/echo-post') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('Content-Type', 'text/plain');
        res.end(`${req.method}:${body}`);
      });
    } else if (req.url === '/echo-headers') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({
        origin: req.headers.origin || null,
        referer: req.headers.referer || null,
        cookie: req.headers.cookie || null,
        acceptLanguage: req.headers['accept-language'] || null,
        secGpc: req.headers['sec-gpc'] || null,
        dnt: req.headers.dnt || null,
      }));
    } else if (req.url === '/gzip-html') {
      // Upstream ignores Accept-Encoding: identity and still gzips.
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Content-Encoding', 'gzip');
      res.end(zlib.gzipSync('<title>Zipped</title><a href="/page2">next</a>'));
    } else if (req.url === '/not-modified') {
      res.writeHead(304, { 'Content-Type': 'text/html' });
      res.end();
    } else if (req.url === '/latin1') {
      // windows-1252 body: "Café" is the byte 0xE9, not UTF-8.
      res.setHeader('Content-Type', 'text/html; charset=windows-1252');
      res.end(Buffer.concat([Buffer.from('<title>Caf'), Buffer.from([0xe9]), Buffer.from('</title><a href="/page2">next</a>')]));
    } else if (req.url === '/client.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end("import('./chunk.js');\nimport { boot } from '/lib/boot.js';\nconsole.log('client');");
    } else if (req.url === '/static/js/main.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end("import('./chunk.js');\nimport { boot } from '/lib/boot.js';\nconsole.log('main');");
    } else if (req.url === '/static/js/chunk.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end("import('./nested.js');\nconsole.log('chunk');");
    } else if (req.url === '/static/js/nested.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end("export const ready = true;");
    } else if (req.url === '/static/js/webpack.js') {
      // Computed chunk URLs, exactly as bloxd.io builds them: p + u(id),
      // one with a ?cache-bust= suffix.
      res.setHeader('Content-Type', 'text/javascript');
      res.end("import(FV.p+FV.u(258));import(FV.p+FV.u(106)+\"?cache-bust=\"+Date.now());");
    } else if (req.url === '/lib/boot.js') {
      res.setHeader('Content-Type', 'text/javascript');
      res.end("export function boot() { return 1; }");
    } else if (req.url === '/large') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><html><head><title>Large</title></head><body>
        <p>${'lorem ipsum dolor sit amet '.repeat(60)}</p>
        <a href="/page2">next</a></body></html>`);
    } else if (req.url === '/img.png') {
      res.setHeader('Content-Type', 'image/png');
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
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

async function get(path, opts) {
  const res = await fetch(base + path, { redirect: 'manual', ...opts });
  return { res, text: await res.text() };
}

describe('proxy engine', () => {
  it('health endpoint works', async () => {
    const { res, text } = await get('/api/health');
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(text).name, 'Proxio-X');
  });

  it('rewrites HTML through the proxy and strips framing headers', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/`;
    const { res, text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), null);
    assert.match(text, /href="\/proxy\?u=/);
    assert.match(text, /src="\/proxy\?u=/);
    assert.match(text, /__PROXIO_X_ORIGIN__/);
    assert.match(text, /<title>Mock Site<\/title>/);
    // Some rewritten href must point at the upstream /page2
    const decoded = [...text.matchAll(/href="\/proxy\?u=([^"]+)"/g)].map((m) => fromBase64Url(m[1]));
    assert.ok(decoded.includes(`http://127.0.0.1:${upstreamPort}/page2`), decoded.join(', '));
  });

  it('rewrites CSS urls and @import', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/style.css`;
    const { text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.match(text, /url\(\/proxy\?u=/);
    assert.match(text, /@import "\/proxy\?u=/);
    assert.ok(!text.includes('url(/bg.png)'));
  });

  it('follows redirects by returning a proxied Location', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/redirect`;
    const { res } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 302);
    const loc = res.headers.get('location');
    assert.match(loc, /^\/proxy\?u=/);
    assert.equal(fromBase64Url(loc.split('?u=')[1]), `http://127.0.0.1:${upstreamPort}/final`);
  });

  it('isolates cookies server-side', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/`;
    const { res } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    // set-cookie from upstream must not leak to the browser
    assert.equal(res.headers.get('set-cookie')?.includes('session='), false);
    const sid = res.headers.get('set-cookie');
    const echo = await fetch(base + '/proxy?u=' + proxyUrl(`http://127.0.0.1:${upstreamPort}/echo-cookie`).split('?u=')[1], {
      headers: { cookie: sid.split(';')[0] },
    });
    assert.match(await echo.text(), /session=abc123/);
  });

  it('forwards POST bodies', async () => {
    const res = await fetch(base + '/proxy?u=' + proxyUrl(`http://127.0.0.1:${upstreamPort}/echo-post`).split('?u=')[1], {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'hello-form',
      redirect: 'manual',
    });
    assert.equal(await res.text(), 'POST:hello-form');
  });

  it('rewrites Origin to the target and drops a proxy-origin Referer on POST', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/echo-headers`;
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1], {
      method: 'POST',
      headers: {
        'content-type': 'text/plain',
        // What a browser inside the proxied page actually sends.
        origin: base,
        referer: `${base}/proxy?u=Zm9v`,
      },
      body: 'x=1',
      redirect: 'manual',
    });
    const seen = JSON.parse(await res.text());
    assert.equal(seen.origin, `http://127.0.0.1:${upstreamPort}`);
    assert.equal(seen.referer, null);
  });

  it('decompresses gzipped HTML before rewriting', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/gzip-html`;
    // Identity accept-encoding: the rewritten page is sent uncompressed
    // (fetch's default gzip acceptance is covered by the test below).
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1], {
      headers: { 'accept-encoding': 'identity' },
    });
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), null);
    assert.match(text, /<title>Zipped<\/title>/);
    assert.match(text, /href="\/proxy\?u=/);
  });

  it('rewrites JS import specifiers through the proxy', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/client.js`;
    const { text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    // Dynamic import() is wrapped: the argument is resolved at runtime
    // by __proxioXImport against the bundle's target base (webpack chunk
    // URLs are computed, not literals), so the ref itself stays as-is.
    assert.match(text, /import\(__proxioXImport\("http:\/\/127\.0\.0\.1:\d+\/client\.js", '\.\/chunk\.js'\)\)/);
    const from = text.match(/from '([^']+)'/)[1];
    assert.equal(fromBase64Url(from.split('?u=')[1]), `http://127.0.0.1:${upstreamPort}/lib/boot.js`);
  });

  it('wraps computed webpack chunk URLs in __proxioXImport', async () => {
    // The exact bloxd.io failure: chunk URLs are built at runtime as
    // p + u(id) with a ?cache-bust= suffix, never as string literals,
    // so they must be wrapped and resolved against the bundle base.
    const target = `http://127.0.0.1:${upstreamPort}/static/js/webpack.js`;
    const { text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.match(text, /import\(__proxioXImport\("[^"]+", FV\.p\+FV\.u\(258\)\)\)/);
    assert.match(text, /import\(__proxioXImport\("[^"]+", FV\.p\+FV\.u\(106\)\+"[?].*cache-bust.*\+Date\.now\(\)\)\)/);
    assert.ok(!/import\(FV\.p/.test(text), 'no bare computed import remains');
  });

  it('webpack chain: chunk imports are rewritten recursively through the proxy', async () => {
    const base = `http://127.0.0.1:${upstreamPort}`;
    const fetchProxied = async (targetUrl) => {
      const { text } = await get('/proxy?u=' + proxyUrl(targetUrl).split('?u=')[1]);
      return text;
    };
    const decode = (proxyRef) => fromBase64Url(proxyRef.split('?u=')[1]);

    // Main bundle: dynamic imports are wrapped in __proxioXImport with
    // the bundle's target base; static `from` imports are rewritten
    // server-side to /proxy?u=<target>.
    const main = await fetchProxied(`${base}/static/js/main.js`);
    const wrap = main.match(/import\(__proxioXImport\("([^"]+)", '([^']+)'\)\)/);
    assert.equal(wrap[1], `${base}/static/js/main.js`);
    assert.equal(wrap[2], './chunk.js');
    assert.equal(decode(main.match(/from '([^']+)'/)[1]), `${base}/lib/boot.js`);

    // Resolve the wrapped ref against the baked base (what the shim's
    // __proxioXImport does at runtime) and fetch the chunk: its own
    // imports are wrapped the same way.
    const chunk = await fetchProxied(new URL(wrap[2], wrap[1]).href);
    const nestedWrap = chunk.match(/import\(__proxioXImport\("([^"]+)", '([^']+)'\)\)/);
    assert.equal(nestedWrap[1], `${base}/static/js/chunk.js`);
    assert.equal(await fetchProxied(new URL(nestedWrap[2], nestedWrap[1]).href), 'export const ready = true;');
  });

  it('re-gzips rewritten pages for clients that accept gzip', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/large`;
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-encoding'), 'gzip');
    // fetch decodes transparently; the body must still be rewritten.
    const text = await res.text();
    assert.match(text, /href="\/proxy\?u=/);
  });

  it('forces Accept-Language to English upstream (no French Google)', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/echo-headers`;
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1], {
      headers: { 'accept-language': 'fr-FR,fr;q=0.9,en;q=0.8' },
      redirect: 'manual',
    });
    const seen = JSON.parse(await res.text());
    assert.equal(seen.acceptLanguage, 'en-US,en;q=0.9');
  });

  it('sends Sec-GPC and DNT upstream', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/echo-headers`;
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1], { redirect: 'manual' });
    const seen = JSON.parse(await res.text());
    assert.equal(seen.secGpc, '1');
    assert.equal(seen.dnt, '1');
  });

  it('site-data lists (without values) and clears cookies per host', async () => {
    // Fetch the mock root: it sets session=abc123, and the response
    // carries the proxio_x_sid cookie the API calls need.
    const target = `http://127.0.0.1:${upstreamPort}/`;
    const first = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1], { redirect: 'manual' });
    await first.text();
    const setCookie = first.headers.get('set-cookie') || '';
    const sid = setCookie.split(';')[0];
    assert.match(sid, /^proxio_x_sid=/);

    const listed = await fetch(`${base}/api/site-data?host=127.0.0.1`, { headers: { cookie: sid } });
    assert.equal(listed.status, 200);
    const data = await listed.json();
    assert.equal(data.cookies.length, 1);
    assert.equal(data.cookies[0].name, 'session');
    assert.equal('value' in data.cookies[0], false, 'values must never be exposed');

    const bad = await fetch(`${base}/api/site-data?host=not%20a%20host`, { headers: { cookie: sid } });
    assert.equal(bad.status, 400);

    const cleared = await fetch(`${base}/api/site-data/clear`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sid },
      body: JSON.stringify({ host: '127.0.0.1' }),
    });
    assert.deepEqual(await cleared.json(), { ok: true, cleared: 1 });

    const after = await fetch(`${base}/api/site-data?host=127.0.0.1`, { headers: { cookie: sid } });
    assert.deepEqual((await after.json()).cookies, []);
  });

  it('honours the proxio_x_lang=auto opt-out cookie', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/echo-headers`;
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1], {
      headers: { 'accept-language': 'fr-FR,fr;q=0.9', cookie: 'proxio_x_lang=auto' },
      redirect: 'manual',
    });
    const seen = JSON.parse(await res.text());
    assert.equal(seen.acceptLanguage, 'fr-FR,fr;q=0.9');
  });

  it('decodes non-UTF-8 pages by their declared charset', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/latin1`;
    const { res, text } = await get('/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 200);
    assert.match(text, /<title>Café<\/title>/);
    assert.match(text, /href="\/proxy\?u=/);
  });

  it('passes 304 responses through without buffering', async () => {
    const target = `http://127.0.0.1:${upstreamPort}/not-modified`;
    const res = await fetch(base + '/proxy?u=' + proxyUrl(target).split('?u=')[1]);
    assert.equal(res.status, 304);
    assert.equal(await res.text(), '');
  });

  it('streams binary assets untouched', async () => {
    const res = await fetch(base + '/proxy?u=' + proxyUrl(`http://127.0.0.1:${upstreamPort}/img.png`).split('?u=')[1]);
    assert.equal(res.status, 200);
    assert.deepEqual([...Buffer.from(await res.arrayBuffer())], [0x89, 0x50, 0x4e, 0x47]);
  });

  it('rejects non-http(s) protocols', async () => {
    const { res, text } = await get('/proxy?u=' + proxyUrl('file:///etc/passwd').split('?u=')[1]);
    assert.equal(res.status, 400);
    assert.match(text, /not allowed/);
  });

  it('rejects missing target', async () => {
    const { res } = await get('/proxy');
    assert.equal(res.status, 400);
  });
});

describe('rewriter unit', () => {
  it('rewriteHtml leaves data: / fragment refs alone', () => {
    const out = rewriteHtml('<a href="#top">x</a><img src="data:image/png;base64,AAA">', 'https://example.com/');
    assert.match(out, /href="#top"/);
    assert.match(out, /data:image\/png/);
  });

  it('rewrites a script src but leaves inline script code untouched', () => {
    const out = rewriteHtml(
      `<script src="/app.js"></script><script>var tpl = '<a href="https://example.com/inner">x</a>';</script><a href="https://example.com/real">y</a>`,
      'https://example.com/',
    );
    assert.match(out, /<script src="\/proxy\?u=/);
    assert.ok(out.includes(`var tpl = '<a href="https://example.com/inner">x</a>'`), 'script body must pass through verbatim');
    assert.ok(!out.includes('href="https://example.com/real"'), 'real link must be proxied');
    assert.match(out, /href="\/proxy\?u=/);
  });

  it('leaves CAPTCHA provider scripts and frames direct', () => {
    const out = rewriteHtml(
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoaded"></script>' +
        '<iframe src="https://challenges.cloudflare.com/turnstile/v0/b/frame"></iframe>' +
        '<script src="https://www.google.com/recaptcha/api2/api.js?render=explicit"></script>' +
        '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>' +
        '<script src="/app.js"></script>',
      'https://bloxd.io/',
    );
    assert.ok(out.includes('<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoaded"></script>'), 'Turnstile script stays direct');
    assert.ok(out.includes('<iframe src="https://challenges.cloudflare.com/turnstile/v0/b/frame"></iframe>'), 'Turnstile frame stays direct');
    assert.ok(out.includes('<script src="https://www.google.com/recaptcha/api2/api.js?render=explicit"></script>'), 'reCAPTCHA script stays direct');
    assert.ok(out.includes('<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>'), 'reCAPTCHA frame stays direct');
    assert.match(out, /<script src="\/proxy\?u=/, 'normal script still proxied');
  });

  it('leaves textarea / title raw text untouched', () => {
    const out = rewriteHtml(
      '<title>a href="https://example.com/t"</title><textarea><a href="https://example.com/inner">x</a></textarea><a href="https://example.com/real">y</a>',
      'https://example.com/',
    );
    assert.ok(out.includes('<title>a href="https://example.com/t"</title>'), 'title body must be verbatim');
    assert.ok(out.includes('<a href="https://example.com/inner">x</a>'), 'textarea body must be verbatim');
    assert.ok(!out.includes('href="https://example.com/real"'), 'real link must be proxied');
  });

  it('rewrites importmap URL values', () => {
    const out = rewriteHtml(
      `<script type="importmap">{"imports":{"three":"https://cdn.example/three.module.js","./local":"./lib.js"},"scopes":{"/app/":{"x":"/x.js"}}}</script>`,
      'https://example.com/',
    );
    const m = out.match(/<script type="importmap">([\s\S]*?)<\/script>/);
    const map = JSON.parse(m[1]);
    assert.equal(fromBase64Url(map.imports.three.split('?u=')[1]), 'https://cdn.example/three.module.js');
    assert.equal(fromBase64Url(map.imports['./local'].split('?u=')[1]), 'https://example.com/lib.js');
    assert.equal(fromBase64Url(map.scopes['/app/'].x.split('?u=')[1]), 'https://example.com/x.js');
    // Bare specifier keys are not rewritten.
    assert.ok(map.imports.three.startsWith('/proxy?u='));
  });

  it('leaves a malformed importmap untouched', () => {
    const out = rewriteHtml('<script type="importmap">{not json</script>', 'https://example.com/');
    assert.ok(out.includes('{not json'));
  });

  it('does not inject the shim into SVG documents', () => {
    const out = rewriteBody('svg', '<svg xmlns="http://www.w3.org/2000/svg"><a href="https://example.com/pic"><text>hi</text></a></svg>', 'https://example.com/');
    assert.ok(!out.includes('__PROXIO_X_ORIGIN__'), 'no shim markers in SVG');
    assert.match(out, /href="\/proxy\?u=/);
  });
  it('rewriteJsImports proxies dynamic and static import specifiers', () => {
    const out = rewriteJsImports(
      "import('./chunk-42.js');\nimport { x } from '../lib/util.js';\nexport * from '/static/js/api.js';\nimport 'three';\nconst s = \"import('./not-an-import.js')\"; // import('./also-not.js')\n",
      'https://bloxd.io/static/js/main.js',
    );
    // Dynamic import() is wrapped with the bundle's target base; the
    // runtime shim resolves the ref against it.
    assert.ok(out.includes(`import(__proxioXImport("https://bloxd.io/static/js/main.js", './chunk-42.js'))`));
    const rel = out.match(/from\s*'([^']+)'/)[1];
    assert.equal(fromBase64Url(rel.split('?u=')[1]), 'https://bloxd.io/static/lib/util.js');
    const abs = out.match(/from\s*'([^']+)'/g);
    assert.equal(fromBase64Url(abs[1].match(/'([^']+)'/)[1].split('?u=')[1]), 'https://bloxd.io/static/js/api.js');
    // Bare specifiers and strings/comments are left alone.
    assert.ok(out.includes("import 'three'"));
    assert.ok(out.includes('import(\'./not-an-import.js\')'), 'string literal untouched');
    assert.ok(out.includes("// import('./also-not.js')"), 'comment untouched');
  });

  it('rewriteJsImports wraps computed webpack chunk URLs', () => {
    // The real bloxd.io pattern from the console: FV.p + FV.u(id),
    // with a ?cache-bust= suffix on one chunk.
    const out = rewriteJsImports(
      'import(FV.p+FV.u(258));import(FV.p+FV.u(106)+"?cache-bust="+Date.now());',
      'https://bloxd.io/static/js/teh2lt.main.de3f7299.js',
    );
    assert.ok(out.includes('import(__proxioXImport("https://bloxd.io/static/js/teh2lt.main.de3f7299.js", FV.p+FV.u(258)))'));
    assert.ok(out.includes('import(__proxioXImport("https://bloxd.io/static/js/teh2lt.main.de3f7299.js", FV.p+FV.u(106)+"?cache-bust="+Date.now()))'));
    assert.ok(!out.includes('import(FV.p'), 'computed import must be wrapped, not left bare');
  });

  it('rewriteJsImports leaves regex literals alone', () => {
    // Valid regex literals only: an unescaped / inside the pattern
    // would terminate the literal in real JS too.
    const out = rewriteJsImports(
      "const re = /import\\('([^']+)'\\)/g; function f() { return /a\\/b/.test(s); } import('./real.js');",
      'https://example.com/app/main.js',
    );
    assert.ok(out.includes("/import\\('([^']+)'\\)/g"), 'regex literal untouched');
    assert.ok(out.includes(`import(__proxioXImport("https://example.com/app/main.js", './real.js'))`));
  });

  it('rewriteJsImports wraps the real bloxd.io webpack loader after division and regexes', () => {
    // Regression: the real 4.4 MB main bundle (teh2lt.main.de3f7299.js)
    // was passed through byte-identical because `iV=1/0` (division)
    // was mis-scanned as a regex literal — prevSig was stale while the
    // digit was still accumulating — swallowing ~680 chars of code,
    // desyncing string scanning, and hiding the bundle's only
    // dynamic import() from the rewriter. This fixture pairs the
    // division with the actual loader snippet from that bundle.
    const out = rewriteJsImports(
      'let{timeoutMs:FV=KV,maxAgeMs:iV=1/0}=GV;FV.f.j=(kV,iV)=>{var lV=FV.o(VV,kV)?VV[kV]:void 0;if(0!==lV)if(lV)iV.push(lV[1]);else if(/^70[678]$/.test(kV))VV[kV]=0;else{var fV=import("../../" + FV.u(kV)).then(GV,(GV=>{throw 0!==VV[kV]&&(VV[kV]=void 0),GV}));fV=Promise.race([fV,new Promise((GV=>lV=VV[kV]=[GV]))]);iV.push(lV[1]=fV)}}',
      'https://bloxd.io/static/js/teh2lt.main.de3f7299.js',
    );
    assert.ok(
      out.includes('import(__proxioXImport("https://bloxd.io/static/js/teh2lt.main.de3f7299.js", "../../" + FV.u(kV)))'),
      'webpack loader import must be wrapped in __proxioXImport',
    );
    assert.ok(!out.includes('import("../../"'), 'no bare import( left');
    // Division and the regex literal survive verbatim.
    assert.ok(out.includes('iV=1/0'), 'division preserved');
    assert.ok(out.includes('/^70[678]$/'), 'regex literal preserved');
  });

  it('rewriteJsImports wraps imports after nested template literals', () => {
    // A naive ${} depth counter swallows the rest of the file as one
    // "template" when a nested template contains its own ${...}.
    const out = rewriteJsImports(
      'const s = `a${`b${x}c`}d`; import("./chunk.js");',
      'https://example.com/app/main.js',
    );
    assert.ok(out.includes('import(__proxioXImport("https://example.com/app/main.js", "./chunk.js"))'));
  });

  it('rewriteCssUrls resolves relative urls', () => {
    const out = rewriteCssUrls('.a{background:url(img.png)}', 'https://example.com/css/main.css');
    const m = out.match(/url\(([^)]+)\)/);
    assert.equal(fromBase64Url(m[1].split('?u=')[1]), 'https://example.com/css/img.png');
  });
});

describe('ssrf guards', () => {
  it('blocks private and reserved IPs', () => {
    for (const ip of ['127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', '::1', 'fe80::1', 'fc00::1', '0.0.0.0']) {
      assert.equal(isBlockedIP(ip), true, ip);
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700:4700::1111']) {
      assert.equal(isBlockedIP(ip), false, ip);
    }
  });
});

describe('server export (Vercel Express preset)', () => {
  it('exports an Express app instance by default', () => {
    const server = require('../server');
    // Vercel's Express preset imports server.js and expects an app, not
    // just named helpers — exporting an object caused FUNCTION_INVOCATION_FAILED.
    assert.equal(typeof server, 'function');
    assert.equal(typeof server.createApp, 'function');
    assert.equal(typeof server.start, 'function');
  });
});
