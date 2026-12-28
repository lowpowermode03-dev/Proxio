'use strict';

// Runtime tests for the injected shim (src/shim.js). The shim is a string
// of browser code; here it runs inside a vm context with minimal browser
// stubs so we can assert that fetch / WebSocket / Worker / etc. really
// get rewritten — a ReferenceError inside a try/catch (like the old
// `ORIGIN` bug) would otherwise fail silently and never show up in a test.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { SHIM } = require('../src/shim');
const { fromBase64Url } = require('../src/rewriter');

function makeContext() {
  // Shared raw store: Storage-like plain object so keys surface as own
  // properties exactly like real browser localStorage.
  const localStore = {
    _m: {},
    getItem(k) { return Object.prototype.hasOwnProperty.call(this._m, k) ? this._m[k] : null; },
    setItem(k, v) { this._m[k] = String(v); },
    removeItem(k) { delete this._m[k]; },
    clear() { this._m = {}; },
    key(i) { return Object.keys(this._m)[i] ?? null; },
    get length() { return Object.keys(this._m).length; },
  };
  const state = {
    localStore,
    fetchCalls: [],
    wsCalls: [],
    workerCalls: [],
    sharedWorkerCalls: [],
    esCalls: [],
    openCalls: [],
    beaconCalls: [],
    xhrOpenCalls: [],
    blobs: [],
    warnings: [],
    handlers: {},
  };

  function FakeWebSocket() {
    state.wsCalls.push([...arguments]);
    return { fake: true };
  }
  function FakeWorker(url, opts) {
    state.workerCalls.push([url, opts]);
    return { fake: true };
  }
  function FakeSharedWorker(url, opts) {
    state.sharedWorkerCalls.push([url, opts]);
    return { fake: true };
  }
  function FakeEventSource(url, init) {
    state.esCalls.push([url, init]);
    return { fake: true };
  }
  function FakeRequest(url) {
    this.url = String(url);
  }
  function FakeBlob(parts, opts) {
    const blob = { parts: [...parts], type: opts && opts.type };
    state.blobs.push(blob);
    return blob;
  }
  function FakeXHR() {}
  FakeXHR.prototype.open = function () {
    state.xhrOpenCalls.push([...arguments]);
  };
  function FakeMutationObserver() {
    this.observe = () => {};
  }
  // Element classes with IDL-style src/srcset/href accessors on their
  // prototypes, so the shim's descriptor wrapping can be exercised.
  class FakeElement {
    setAttribute(name, value) { (this._attrs ||= {})[name] = value; }
    getAttribute(name) { return (this._attrs || {})[name]; }
  }
  class FakeImageEl extends FakeElement {
    get src() { return this._src; }
    set src(v) { this._src = v; }
    get srcset() { return this._srcset; }
    set srcset(v) { this._srcset = v; }
  }
  class FakeMediaEl extends FakeElement {
    get src() { return this._src; }
    set src(v) { this._src = v; }
  }
  class FakeScriptEl extends FakeElement {
    get src() { return this._src; }
    set src(v) { this._src = v; }
  }
  class FakeLinkEl extends FakeElement {
    get href() { return this._href; }
    set href(v) { this._href = v; }
  }

  const sandbox = {
    console: { warn: (...args) => state.warnings.push(args) },
    setTimeout,
    clearTimeout,
    Location: class Location {},
    Element: FakeElement,
    URL: class extends URL {
      static createObjectURL(blob) {
        return `blob:mock-${state.blobs.length}`;
      }
    },
    Request: FakeRequest,
    Blob: FakeBlob,
    MutationObserver: FakeMutationObserver,
    XMLHttpRequest: FakeXHR,
    HTMLImageElement: FakeImageEl,
    HTMLMediaElement: FakeMediaEl,
    HTMLScriptElement: FakeScriptEl,
    HTMLLinkElement: FakeLinkEl,
    HTMLSourceElement: FakeMediaEl,
    WebSocket: FakeWebSocket,
    Worker: FakeWorker,
    SharedWorker: FakeSharedWorker,
    EventSource: FakeEventSource,
    sessionStorage: { getItem: () => null },
    location: {
      href: 'http://proxio-x.test/proxy?u=abc',
      origin: 'http://proxio-x.test',
      host: 'proxio-x.test',
    },
    document: {
      addEventListener: (type, fn) => { (state.handlers[type] ||= []).push(fn); },
      documentElement: {},
      body: { appendChild() {} },
    },
    navigator: {
      sendBeacon: (url, data) => { state.beaconCalls.push([url, data]); return true; },
      serviceWorker: { register: () => Promise.resolve({}) },
    },
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    // Matches the legacy unescape() byte mapping the shim relies on.
    unescape: (s) => s.replace(/%([0-9A-Fa-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
    encodeURIComponent,
    decodeURIComponent,
    FormData: class {},
    URLSearchParams,
    Promise,
    Error,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.localStorage = localStore;
  localStore.setItem('proxio-x.settings', '{"blockPopups":false}');
  sandbox.__PROXIO_X_PAGE_URL__ = 'https://example.com/page';
  sandbox.__PROXIO_X_ORIGIN__ = 'https://example.com';

  sandbox.fetch = (input, init) => {
    state.fetchCalls.push([input, init]);
    return Promise.resolve({ ok: true });
  };
  sandbox.open = (url, ...rest) => {
    state.openCalls.push([url, ...rest]);
    return null;
  };

  vm.createContext(sandbox);
  vm.runInContext(SHIM, sandbox, { filename: 'shim.js' });
  return { sandbox, state };
}

function decodeProxyUrl(u) {
  const m = String(u).match(/\?u=([A-Za-z0-9_-]+)/);
  assert.ok(m, `not a proxied URL: ${u}`);
  return fromBase64Url(m[1]);
}

describe('shim runtime', () => {
  it('rewrites fetch() through /proxy', async () => {
    const { sandbox, state } = makeContext();
    await sandbox.fetch('/api/data');
    assert.match(String(state.fetchCalls[0][0]), /^\/proxy\?u=/);
    assert.equal(decodeProxyUrl(state.fetchCalls[0][0]), 'https://example.com/api/data');

    await sandbox.fetch('https://other.example/x?q=1');
    assert.equal(decodeProxyUrl(state.fetchCalls[1][0]), 'https://other.example/x?q=1');
  });

  it('rewrites Request objects in fetch()', async () => {
    const { sandbox, state } = makeContext();
    await sandbox.fetch(new sandbox.Request('/abs'));
    assert.equal(decodeProxyUrl(state.fetchCalls[0][0].url), 'https://example.com/abs');
  });

  it('rewrites URL objects in fetch()', async () => {
    const { sandbox, state } = makeContext();
    await sandbox.fetch(new sandbox.URL('/textures/atlas.png', 'https://example.com/'));
    assert.equal(decodeProxyUrl(state.fetchCalls[0][0]), 'https://example.com/textures/atlas.png');
  });

  it('partitions localStorage per target origin', () => {
    const { sandbox, state } = makeContext();
    // The shell wrote its own settings un-prefixed before the shim ran.
    state.localStore.setItem('proxio-x.settings', '{"blockPopups":false}');
    sandbox.localStorage.setItem('user', 'ada');
    sandbox.localStorage.setItem('cfg', '1');
    // Page keys land under the per-origin namespace in the shared store.
    assert.equal(state.localStore.getItem('proxio-x.page:https://example.com:user'), 'ada');
    // The page cannot see the shell's own keys (or other sites' data).
    assert.equal(sandbox.localStorage.getItem('proxio-x.settings'), null);
    assert.equal(sandbox.localStorage.getItem('user'), 'ada');
    assert.equal(sandbox.localStorage.length, 2);
    assert.equal(sandbox.localStorage.key(0), 'user');
    // clear() removes only the page's namespace.
    state.localStore.setItem('proxio-x.page:https://example.com:tmp', 'x');
    sandbox.localStorage.clear();
    assert.equal(state.localStore.getItem('proxio-x.page:https://example.com:tmp'), null);
    assert.equal(state.localStore.getItem('proxio-x.settings'), '{"blockPopups":false}');
    assert.equal(sandbox.localStorage.getItem('user'), null);
  });

  it('guards shell APIs from proxied page JS', async () => {
    const { sandbox, state } = makeContext();
    await assert.rejects(sandbox.fetch('http://proxio-x.test/api/tasks'), /shell APIs/);
    assert.equal(state.fetchCalls.length, 0);
    // XHR is guarded too.
    const xhr = new sandbox.XMLHttpRequest();
    assert.throws(() => xhr.open('GET', 'http://proxio-x.test/api/site-data'), /shell APIs/);
  });

  it('rewrites location.ancestorOrigins to the target origin', () => {
    const { sandbox } = makeContext();
    const list = Object.getOwnPropertyDescriptor(sandbox.Location.prototype, 'ancestorOrigins')?.get.call();
    assert.ok(list, 'ancestorOrigins getter installed');
    assert.equal(list.length, 1);
    assert.equal(list[0], 'https://example.com');
    assert.equal(list.item(0), 'https://example.com');
    assert.equal(list.item(1), null);
  });

  it('re-roots URLs built from the proxied page address', async () => {
    const { sandbox, state } = makeContext();
    // new URL('x.png', location.href) lands on the Proxio-X origin —
    // it must be re-rooted on the target origin, not requested as-is.
    await sandbox.fetch('http://proxio-x.test/textures/atlas.png');
    assert.equal(decodeProxyUrl(state.fetchCalls[0][0]), 'https://example.com/textures/atlas.png');
    // Proxio-X internal paths stay untouched.
    await sandbox.fetch('/proxy?u=abc');
    assert.equal(state.fetchCalls[1][0], '/proxy?u=abc');
    // The shell control plane is not callable from proxied pages:
    // absolute shell-origin /api/* URLs are rejected by the shim guard.
    await assert.rejects(sandbox.fetch('http://proxio-x.test/api/health'), /shell APIs/);
    await assert.rejects(sandbox.fetch('http://proxio-x.test/api/tasks'), /shell APIs/);
    // Site-relative /api/* paths are the site's own routes: re-rooted upstream.
    await sandbox.fetch('/api/data');
    assert.equal(decodeProxyUrl(state.fetchCalls[2][0]), 'https://example.com/api/data');
  });

  it('rewrites XHR open()', () => {
    const { sandbox, state } = makeContext();
    new sandbox.XMLHttpRequest().open('GET', '/api');
    assert.equal(decodeProxyUrl(state.xhrOpenCalls[0][1]), 'https://example.com/api');
  });

  it('rewrites WebSocket to /proxy-ws (the ORIGIN ReferenceError bug)', () => {
    const { sandbox, state } = makeContext();
    new sandbox.WebSocket('wss://game.example/chat');
    assert.equal(state.wsCalls.length, 1);
    assert.match(state.wsCalls[0][0], /^\/proxy-ws\?u=/);
    assert.equal(decodeProxyUrl(state.wsCalls[0][0]), 'wss://game.example/chat');

    new sandbox.WebSocket('ws://example.com/socket', ['json']);
    assert.equal(decodeProxyUrl(state.wsCalls[1][0]), 'ws://example.com/socket');
    assert.deepEqual(state.wsCalls[1][1], ['json']);

    // Static constants survive the override.
    assert.equal(sandbox.WebSocket.OPEN, 1);
  });

  it('rewrites EventSource and sendBeacon', () => {
    const { sandbox, state } = makeContext();
    new sandbox.EventSource('/events');
    assert.equal(decodeProxyUrl(state.esCalls[0][0]), 'https://example.com/events');
    sandbox.navigator.sendBeacon('/ping', 'x');
    assert.equal(decodeProxyUrl(state.beaconCalls[0][0]), 'https://example.com/ping');
  });

  it('rewrites window.open', () => {
    const { sandbox, state } = makeContext();
    sandbox.open('https://example.com/new');
    assert.equal(decodeProxyUrl(state.openCalls[0][0]), 'https://example.com/new');
  });

  it('blocks service worker registration', async () => {
    const { sandbox } = makeContext();
    await assert.rejects(() => sandbox.navigator.serviceWorker.register('/sw.js'), /disabled in proxied pages/);
  });

  it('wraps Worker with a blob bootstrap that loads the proxied script', () => {
    const { sandbox, state } = makeContext();
    new sandbox.Worker('/worker.js');
    assert.equal(state.workerCalls.length, 1);
    assert.match(state.workerCalls[0][0], /^blob:/, 'worker must not load the original path directly');
    const src = state.blobs[0].parts.join('');
    assert.match(src, /self\.fetch/, 'bootstrap overrides worker fetch');
    assert.match(src, /self\.importScripts/, 'bootstrap overrides importScripts');
    const m = src.match(/importScripts\("(https?:\/\/[^"]+)"\)/);
    assert.ok(m, 'bootstrap importScripts()s the proxied script');
    assert.equal(decodeProxyUrl(m[1]), 'https://example.com/worker.js');
    assert.match(src, /__PAGE__\s*=\s*"https:\/\/example\.com\/page"/);
  });

  it('__proxioXImport resolves computed webpack chunk URLs against the bundle base', () => {
    // The bloxd.io failure: chunk URLs are computed at runtime
    // (FV.p + FV.u(id)), so the server wraps import() calls and the
    // shim resolves the computed ref. The harness page is
    // http://proxio-x.test/proxy?u=abc with target https://example.com.
    const { sandbox } = makeContext();
    const base = 'https://bloxd.io/static/js/teh2lt.main.de3f7299.js';
    const proxied = (ref) => decodeProxyUrl(sandbox.__proxioXImport(base, ref));

    // Bare filename -> bundle directory.
    assert.equal(proxied('teh2lt.258.5c8f3b1a.chunk.js'), 'https://bloxd.io/static/js/teh2lt.258.5c8f3b1a.chunk.js');
    // Root-relative public path 'static/js/' -> site root.
    assert.equal(proxied('static/js/teh2lt.106.7ed68a9e.chunk.js'), 'https://bloxd.io/static/js/teh2lt.106.7ed68a9e.chunk.js');
    // Absolute path on the Proxio-X origin (auto public path derived from
    // the /proxy URL) -> target origin, same directory shape.
    assert.equal(proxied('http://proxio-x.test/static/js/teh2lt.106.7ed68a9e.chunk.js'), 'https://bloxd.io/static/js/teh2lt.106.7ed68a9e.chunk.js');
    // Cache-bust suffix preserved.
    assert.equal(proxied('static/js/teh2lt.106.7ed68a9e.chunk.js?cache-bust=1735689600000'), 'https://bloxd.io/static/js/teh2lt.106.7ed68a9e.chunk.js?cache-bust=1735689600000');
    // Relative and absolute refs resolve normally.
    assert.equal(proxied('./nested.js'), 'https://bloxd.io/static/js/nested.js');
    assert.equal(proxied('/static/js/api.js'), 'https://bloxd.io/static/js/api.js');
    // Bare specifiers pass through for import maps.
    assert.equal(sandbox.__proxioXImport(base, 'three'), 'three');
    // Already-proxied refs are left alone.
    const once = sandbox.__proxioXImport(base, './chunk.js');
    assert.equal(sandbox.__proxioXImport(base, once), once);
  });

  it('worker bootstrap defines __proxioXImport for module workers', () => {
    const { sandbox, state } = makeContext();
    new sandbox.Worker('/worker.js', { type: 'module' });
    assert.match(state.blobs[0].parts.join(''), /self\.__proxioXImport=function/);
  });

  it('proxies setAttribute src/href for dynamically created elements', () => {
    // Webpack's script-tag chunk loader (and many game engines) use
    // setAttribute, bypassing the IDL setters — the load starts
    // immediately, so the MutationObserver is too late.
    const { sandbox } = makeContext();
    const script = new sandbox.HTMLScriptElement();
    script.setAttribute('src', '/static/js/teh2lt.258.12a8a467.chunk.js');
    assert.equal(decodeProxyUrl(script.getAttribute('src')), 'https://example.com/static/js/teh2lt.258.12a8a467.chunk.js');
    const img = new sandbox.HTMLImageElement();
    img.setAttribute('src', 'textures/x.png');
    assert.equal(decodeProxyUrl(img.getAttribute('src')), 'https://example.com/textures/x.png');
    script.setAttribute('type', 'module');
    assert.equal(script.getAttribute('type'), 'module');
  });

  it('loads Turnstile / reCAPTCHA scripts directly, not through the proxy', () => {
    // The game injects these via script.src / setAttribute; proxying
    // them breaks their host self-detection and the join check.
    const { sandbox } = makeContext();
    const script = new sandbox.HTMLScriptElement();
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoaded';
    assert.equal(script.src, 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoaded');
    script.setAttribute('src', 'https://www.google.com/recaptcha/api2/api.js?render=explicit');
    assert.equal(script.getAttribute('src'), 'https://www.google.com/recaptcha/api2/api.js?render=explicit');
    // Normal scripts still go through the proxy.
    const other = new sandbox.HTMLScriptElement();
    other.src = '/static/js/main.js';
    assert.equal(decodeProxyUrl(other.src), 'https://example.com/static/js/main.js');
  });

  it('module workers get a dynamic-import bootstrap', () => {
    const { sandbox, state } = makeContext();
    new sandbox.Worker('/mod.js', { type: 'module' });
    assert.match(state.workerCalls[0][0], /^blob:/);
    const src = state.blobs[0].parts.join('');
    assert.match(src, /import\("https?:\/\//, 'module bootstrap dynamic-imports the proxied script');
    assert.ok(!src.includes('importScripts('), 'module workers have no importScripts');
  });

  it('passes blob: worker URLs through untouched', () => {
    const { sandbox, state } = makeContext();
    new sandbox.Worker('blob:http://proxio-x.test/abc');
    assert.equal(state.workerCalls[0][0], 'blob:http://proxio-x.test/abc');
    assert.equal(state.blobs.length, 0);
  });

  it('wraps Worker given a URL object (webpack new URL(..., import.meta.url))', () => {
    const { sandbox, state } = makeContext();
    // Webpack passes a URL object, resolved against import.meta.url —
    // which inside a proxied bundle is /proxy?u=..., so the URL lands
    // on the Proxio-X origin root. It must be re-rooted and proxied,
    // not passed to the native constructor (which would load the
    // SPA fallback text/html as the worker entry).
    new sandbox.Worker(
      new sandbox.URL('./static/js/worldgenWorker.chunk.js', 'http://proxio-x.test/proxy?u=abc'),
      { type: 'module' },
    );
    assert.match(state.workerCalls[0][0], /^blob:/, 'URL-object workers must be proxied');
    assert.equal(state.workerCalls[0][1].type, 'module');
    const src = state.blobs[0].parts.join('');
    assert.match(src, /import\("http:\/\/proxio-x\.test\/proxy\?u=/, 'bootstrap imports the re-rooted proxied script');
  });

  it('wraps SharedWorker the same way', () => {
    const { sandbox, state } = makeContext();
    new sandbox.SharedWorker('/shared.js', { name: 'shared' });
    assert.match(state.sharedWorkerCalls[0][0], /^blob:/);
    assert.equal(state.sharedWorkerCalls[0][1].name, 'shared');
  });

  it('logs caught errors only when __proxioXDebug is set', () => {
    const { sandbox, state } = makeContext();
    // A URL that makes `new URL` throw inside proxWs.
    new sandbox.WebSocket('http://exa mple');
    assert.equal(state.warnings.length, 0, 'quiet by default');
    sandbox.__proxioXDebug = true;
    new sandbox.WebSocket('http://exa mple');
    assert.ok(state.warnings.length > 0, 'debug flag surfaces swallowed errors');
  });

  it('proxies programmatic .src assignments (textures, scripts, media)', () => {
    const { sandbox } = makeContext();
    // Three.js TextureLoader pattern: new Image(), then set .src.
    const img = new sandbox.HTMLImageElement();
    img.src = '/textures/grass.png';
    assert.equal(decodeProxyUrl(img.src), 'https://example.com/textures/grass.png');

    const video = new sandbox.HTMLMediaElement();
    video.src = 'https://cdn.example/movie.mp4';
    assert.equal(decodeProxyUrl(video.src), 'https://cdn.example/movie.mp4');

    const script = new sandbox.HTMLScriptElement();
    script.src = './chunk-42.js';
    assert.equal(decodeProxyUrl(script.src), 'https://example.com/chunk-42.js');

    const link = new sandbox.HTMLLinkElement();
    link.href = '/late.css';
    assert.equal(decodeProxyUrl(link.href), 'https://example.com/late.css');

    // Already-proxied values are not re-wrapped.
    const again = new sandbox.HTMLImageElement();
    again.src = img.src;
    assert.equal(again.src, img.src);

    // data: URLs pass through untouched.
    const dataImg = new sandbox.HTMLImageElement();
    dataImg.src = 'data:image/png;base64,AAA';
    assert.equal(dataImg.src, 'data:image/png;base64,AAA');
  });

  it('proxies srcset entries', () => {
    const { sandbox } = makeContext();
    const img = new sandbox.HTMLImageElement();
    img.srcset = '/small.png 1x, https://cdn.example/big.png 2x';
    const [a, b] = img.srcset.split(', ');
    assert.equal(decodeProxyUrl(a.split(' ')[0]), 'https://example.com/small.png');
    assert.equal(decodeProxyUrl(b.split(' ')[0]), 'https://cdn.example/big.png');
    assert.match(a, / 1x$/);
    assert.match(b, / 2x$/);
  });

  it('leaves data: and fragment URLs alone', async () => {
    const { sandbox, state } = makeContext();
    await sandbox.fetch('data:text/plain,hi');
    assert.equal(state.fetchCalls[0][0], 'data:text/plain,hi');
    await sandbox.fetch('#frag');
    assert.equal(state.fetchCalls[1][0], '#frag');
  });
});
