'use strict';

/**
 * Script injected into every proxied HTML document (as early as possible,
 * inside <head>). It makes JavaScript-powered pages keep working through
 * the proxy without rewriting every JS bundle:
 *
 *  - fetch() / XMLHttpRequest are routed through /proxy
 *  - relative URLs are resolved against the ORIGINAL page URL (the browser
 *    only sees the Proxio-X origin, so native resolution would be wrong)
 *  - WebSocket connects via /proxy-ws
 *  - Worker / SharedWorker scripts are loaded through a proxied blob
 *    bootstrap that reroutes fetch/XHR/importScripts inside the worker
 *    (workers have their own global scope and never see this shim)
 *  - dynamically-created anchors / forms / window.open() are rewritten
 *  - a MutationObserver rewrites src/href on elements added by scripts
 *  - service worker registration is refused: a worker running against
 *    the Proxio-X origin would intercept fetch below this shim and break
 *    the proxy for the whole page
 *
 * Everything is best-effort and wrapped in try/catch so a shim failure can
 * never blank the page. This shim does not remove any security policy — it
 * only changes where this page's own requests are sent.
 *
 * Debugging: set `window.__proxioXDebug = true` (before or after load) to
 * have caught errors logged instead of swallowed — a typo in one override
 * would otherwise fail silently, with only "that one thing quietly does
 * not get proxied" as a symptom.
 */
const SHIM = `
(function () {
  try {
    // Defined first so the outer catch can always use it.
    function dbg(e) {
      try { if (window.__proxioXDebug) console.warn('[Proxio-X shim]', e); } catch (x) {}
    }
    /* DevTools bridge: the shell's DevTools panel sets window.__proxioXDev
       while it is open; the shim then streams console/error/network events
       to the parent frame. Closed panel = a boolean check, no overhead. */
    function devEmit(kind, data) {
      try {
        if (!window.__proxioXDev || !window.parent || window.parent === window) return;
        data.kind = kind;
        data.source = 'proxio-x-devtools';
        data.page = PAGE;
        data.t = Date.now();
        window.parent.postMessage(data, '*');
      } catch (x) {}
    }
    function devVal(v, depth) {
      try {
        depth = depth || 0;
        if (v === undefined) return 'undefined';
        if (v === null) return 'null';
        var t = typeof v;
        if (t === 'string') return v;
        if (t === 'number' || t === 'boolean') return String(v);
        if (t === 'function') return 'ƒ ' + (v.name || 'anonymous') + '()';
        if (v instanceof Error) return v.name + ': ' + v.message;
        if (typeof Element !== 'undefined' && v instanceof Element) return '<' + String(v.tagName).toLowerCase() + (v.id ? '#' + v.id : '') + '>';
        if (depth > 2) return Array.isArray(v) ? '[…]' : '{…}';
        if (Array.isArray(v)) return '[' + v.slice(0, 20).map(function (x) { return devVal(x, depth + 1); }).join(', ') + ']';
        var parts = [];
        for (var k in v) {
          if (Object.prototype.hasOwnProperty.call(v, k) && parts.length < 20) parts.push(k + ': ' + devVal(v[k], depth + 1));
        }
        return '{' + parts.join(', ') + '}';
      } catch (x) { return '[unserializable]'; }
    }
    /* Console values with expandable structure: text for the row plus a
       shallow entries list the panel can render as a collapsible tree. */
    function devEmitVal(v) {
      var out = { text: devVal(v, 0) };
      try {
        if (v && (typeof v === 'object' || typeof v === 'function') && !(v instanceof Error) && !(typeof Element !== 'undefined' && v instanceof Element)) {
          var keys = Array.isArray(v) ? v.map(function (_, i) { return String(i); }) : Object.keys(v);
          out.truncated = keys.length > 20;
          out.entries = keys.slice(0, 20).map(function (k) { return [k, devVal(v[k], 1)]; });
        }
      } catch (x) {}
      return out;
    }
    /* Flat header list for the network panel. Secrets are redacted here,
       before anything leaves the page. */
    function devHeaders(h) {
      try {
        if (!h) return [];
        var out = [];
        if (typeof h.forEach === 'function') h.forEach(function (v, k) { out.push([k, v]); });
        else if (Array.isArray(h)) out = h.slice();
        else for (var k in h) { if (Object.prototype.hasOwnProperty.call(h, k)) out.push([k, h[k]]); }
        return out.slice(0, 20).map(function (p) {
          var name = String(p[0]);
          var val = /cookie|authorization|token|secret|password/i.test(name) ? '(hidden)' : String(p[1]).slice(0, 300);
          return [name, val];
        });
      } catch (x) { return []; }
    }
    var DEV_TEXTY = new RegExp('text/|application/(json|javascript|xml|xhtml|html|urlencoded)|[+]json|[+]xml', 'i');
    function devWantBody(type) { return DEV_TEXTY.test(String(type || '')); }
    var PAGE = window.__PROXIO_X_PAGE_URL__ || location.href;
    function b64url(str) {
      var b = btoa(unescape(encodeURIComponent(str)));
      return b.replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    }
    function skip(u) {
      return !u || /^(data|blob|javascript|mailto|tel|sms|about):/i.test(u) || u.charAt(0) === '#';
    }
    function accessToken() {
      try { return rawSession.getItem('proxio_x_token') || ''; } catch (e) { return ''; }
    }
    // Token-less prox() results are cached: game loops re-issue the
    // same texture/script URLs thousands of times, and re-parsing +
    // re-encoding each one was a steady CPU drain. The cache is only
    // used when no access token is set, so a token appearing later
    // always bypasses it instead of serving stale token-less URLs.
    var proxCache = null; // Map<string, string>
    function proxUncached(u, t) {
      var abs = new URL(u, PAGE);
      if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return u;
      if (abs.origin === location.origin) {
        // A URL built from the proxied page's own address, e.g.
        // new URL('textures/x.png', location.href) or
        // location.href + 'x': the browser resolved it against
        // /proxy?u=… so it landed on the Proxio-X origin. Re-root it
        // on the target origin, unless it is a Proxio-X internal path.
        if (/^\\/(proxy|proxy-ws|api)(\\?|\\/|$)/.test(abs.pathname)) return u;
        abs = new URL(abs.pathname + abs.search + abs.hash, PAGE);
      }
      return '/proxy?u=' + b64url(abs.href) + (t ? '&t=' + encodeURIComponent(t) : '');
    }
    function prox(u) {
      try {
        if (skip(u)) return u;
        // Already proxied, or an absolute URL pointing at the Proxio-X
        // origin itself: leave it alone. (Relative /proxy?u=… values
        // must NOT be re-resolved against the page URL.)
        if (typeof u === 'string' && (u.indexOf('/proxy?') === 0 || u.indexOf('/proxy-ws?') === 0)) return u;
        var t = accessToken();
        if (typeof u === 'string' && !t) {
          if (!proxCache) proxCache = new Map();
          var hit = proxCache.get(u);
          if (hit !== undefined) return hit;
          var result = proxUncached(u, t);
          if (proxCache.size >= 1024) proxCache.clear();
          proxCache.set(u, result);
          return result;
        }
        return proxUncached(u, t);
      } catch (e) { dbg(e); return u; }
    }
    // CAPTCHA API scripts (Turnstile, reCAPTCHA) detect themselves by
    // their real host in the script tag's src and refuse to initialise
    // when it has been rewritten to /proxy?u=… — which blocks the
    // site's verification (e.g. bloxd.io's join check). Load those
    // scripts directly; everything else still goes through the proxy.
    function isCaptchaScript(u) {
      try {
        var abs = new URL(u, PAGE);
        if (abs.protocol !== 'https:') return false;
        if (abs.hostname === 'challenges.cloudflare.com' && abs.pathname.indexOf('/turnstile/') === 0) return true;
        if ((abs.hostname === 'www.google.com' || abs.hostname === 'www.recaptcha.net')
            && /^\\/recaptcha\\/(api2|enterprise)\\//.test(abs.pathname)) return true;
        if (abs.hostname === 'www.gstatic.com' && /^\\/recaptcha\\/(releases\\/|api\\.js)/.test(abs.pathname)) return true;
        return false;
      } catch (e) { return false; }
    }
    function proxScript(u) { return isCaptchaScript(u) ? u : prox(u); }
    function proxWs(u) {
      try {
        if (!u || typeof u !== 'string') return u;
        if (u.indexOf('/proxy-ws?') === 0 || u.indexOf('/proxy?') === 0) return u;
        var abs = new URL(u, PAGE);
        if (abs.protocol !== 'ws:' && abs.protocol !== 'wss:') return u;
        if (abs.host === location.host) return u; // already the Proxio-X host
        var t = accessToken();
        return '/proxy-ws?u=' + b64url(abs.href) + (t ? '&t=' + encodeURIComponent(t) : '');
      } catch (e) { dbg(e); return u; }
    }
    window.__proxioXProxy = prox;
    window.__proxioXProxyWs = proxWs;

    // __proxioXImport(base, ref): called by rewritten dynamic import()
    // calls. Webpack chunk URLs are computed at runtime (p + u(id)),
    // so the server cannot rewrite them as literals; the helper
    // resolves the computed ref against the bundle's target base and
    // returns a /proxy URL. Bare specifiers ('three') pass through so
    // import maps still work.
    // __proxioXImport(base, ref): called by rewritten dynamic import()
    // calls. Webpack chunk URLs are computed at runtime (p + u(id)),
    // so the server cannot rewrite them as literals; the helper
    // resolves the computed ref against the bundle's target base and
    // returns a /proxy URL. Bare specifiers ('three') pass through so
    // import maps still work. Two webpack shapes need care:
    //  - bare filenames ('teh2lt.258....chunk.js') resolve against the
    //    importing bundle's directory;
    //  - absolute URLs on the Proxio-X origin (auto public path was
    //    derived from the /proxy URL) are re-rooted: '/dir/file.js'
    //    becomes an absolute path on the target origin, '/file.js'
    //    becomes a file in the bundle's directory.
    function proxioXImport(base, ref) {
      try {
        if (typeof ref === 'string' && ref.indexOf('/proxy?u=') === 0) return ref;
        var isPath = typeof ref === 'string' && /^(?:\\.{1,2}\\/|\\/\\/|https?:\\/\\/|\\/)/.test(ref);
        if (!isPath && typeof ref === 'string' && /^[A-Za-z0-9_@.~-]+[^A-Za-z0-9_@.~-]/.test(ref)) {
          // 'dir/file.js': a root-relative public path like 'static/js/'
          // — resolve against the site root, not the bundle directory.
          var root = new URL(base).origin + '/' + ref;
          return '/proxy?u=' + b64url(root) + (accessToken() ? '&t=' + encodeURIComponent(accessToken()) : '');
        }
        if (!isPath && typeof ref === 'string' && /\\.(?:js|mjs|cjs|wasm)(?:[?#].*)?$/.test(ref)) isPath = true;
        if (!isPath) return ref; // bare specifier: import maps handle it
        var abs = new URL(ref, base);
        if (abs.origin === location.origin) {
          var parts = abs.pathname.split('/').filter(Boolean);
          abs = parts.length > 1
            ? new URL(abs.pathname + abs.search + abs.hash, new URL(base).origin)
            : new URL(parts[0] + abs.search + abs.hash, base);
        }
        if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return String(ref);
        var t = accessToken();
        return '/proxy?u=' + b64url(abs.href) + (t ? '&t=' + encodeURIComponent(t) : '');
      } catch (e) { dbg(e); return String(ref); }
    }
    window.__proxioXImport = proxioXImport;

    // location.ancestorOrigins reports the chain of embedding origins.
    // Through the proxy it would be empty (the page is top-level in the
    // browser, even though the site thinks it is framed), which breaks
    // sites that detect embedding. Report the target origin instead.
    try {
      if (window.Location && window.Location.prototype) {
        Object.defineProperty(window.Location.prototype, 'ancestorOrigins', {
          configurable: true,
          get: function () {
            var list = { length: 1, 0: new URL(PAGE).origin, item: function (i) { return i === 0 ? new URL(PAGE).origin : null; } };
            return list;
          },
        });
      }
    } catch (e) { dbg(e); }

    // Element .src setters: Three.js texture loaders, game engines and
    // dynamic script/media insertion set img.src = '/textures/x.png'
    // directly. The MutationObserver only sees DOM insertion, and the
    // fetch starts before its microtask runs — so wrap the IDL setters
    // themselves. Parsed HTML is already rewritten server-side; prox()
    // is idempotent for /proxy?u= values, so no double-proxying.
    function overrideProp(proto, name, rewrite) {
      try {
        var desc = Object.getOwnPropertyDescriptor(proto, name);
        if (!desc || !desc.set || !desc.get) return;
        Object.defineProperty(proto, name, {
          configurable: true,
          enumerable: desc.enumerable,
          get: desc.get,
          set: function (v) { desc.set.call(this, typeof v === 'string' ? rewrite(v) : v); },
        });
      } catch (e) { dbg(e); }
    }
    function proxSrcset(v) {
      try {
        if (!v || v.indexOf('data:') === 0) return v;
        return v.split(',').map(function (entry) {
          // Double backslash: this is a template literal, so \\s in
          // the source becomes \s in the shim's regex.
          var parts = entry.trim().split(/\\s+/);
          if (!parts[0]) return entry;
          return [prox(parts[0])].concat(parts.slice(1)).join(' ');
        }).join(', ');
      } catch (e) { dbg(e); return v; }
    }
    try {
      if (window.HTMLImageElement) {
        overrideProp(window.HTMLImageElement.prototype, 'src', prox);
        overrideProp(window.HTMLImageElement.prototype, 'srcset', proxSrcset);
      }
      if (window.HTMLMediaElement) overrideProp(window.HTMLMediaElement.prototype, 'src', prox);
      if (window.HTMLSourceElement) overrideProp(window.HTMLSourceElement.prototype, 'src', prox);
      if (window.HTMLScriptElement) overrideProp(window.HTMLScriptElement.prototype, 'src', proxScript);
      if (window.HTMLLinkElement) overrideProp(window.HTMLLinkElement.prototype, 'href', prox);
    } catch (e) { dbg(e); }

    // integrity/crossorigin are meaningless on proxied resources (the
    // rewritten URL is same-origin; the proxy may modify the bytes, so
    // an SRI hash would always fail and block the resource). Dropping
    // them here also stops pages from racing a doomed fetch: React sets
    // integrity before src, and once the load starts, removing the
    // attribute cannot re-trigger it.
    function scrubResourceAttrs(el) {
      try {
        var tag = el && el.tagName;
        if (tag !== 'SCRIPT' && tag !== 'LINK') return;
        if (el.hasAttribute && el.hasAttribute('integrity')) el.removeAttribute('integrity');
        if (el.hasAttribute && el.hasAttribute('crossorigin')) el.removeAttribute('crossorigin');
      } catch (e) { dbg(e); }
    }

    /* ── Per-origin storage partitioning ──
       All proxied sites share the Proxio-X origin, so raw localStorage /
       IndexedDB / CacheStorage would collide: two sites writing the same
       key overwrite each other and every site can read every other
       site's data. Virtualize each API behind a per-target-origin
       namespace. The shim's own needs (popup-block settings, access
       token) use the RAW stores captured below — the shell wrote them
       un-prefixed and they must stay visible here but invisible to
       pages, which only ever see the namespaced facade. */
    var rawLocal = window.localStorage;
    var rawSession = window.sessionStorage;
    var PAGE_ORIGIN = (function () { try { return new URL(PAGE).origin; } catch (e) { return 'unknown'; } })();
    var STORE_PREFIX = 'proxio-x.page:' + PAGE_ORIGIN + ':';
    function nsStorage(backing) {
      if (!backing) return backing;
      var facade = {
        getItem: function (k) { return backing.getItem(STORE_PREFIX + String(k)); },
        setItem: function (k, v) { backing.setItem(STORE_PREFIX + String(k), String(v)); },
        removeItem: function (k) { backing.removeItem(STORE_PREFIX + String(k)); },
        clear: function () {
          var kill = [];
          for (var i = 0; i < backing.length; i++) {
            var k = backing.key(i);
            if (k !== null && k.indexOf(STORE_PREFIX) === 0) kill.push(k);
          }
          for (var j = 0; j < kill.length; j++) backing.removeItem(kill[j]);
        },
        key: function (i) {
          var found = -1;
          for (var n = 0; n < backing.length; n++) {
            var k = backing.key(n);
            if (k !== null && k.indexOf(STORE_PREFIX) === 0 && ++found === i) return k.slice(STORE_PREFIX.length);
          }
          return null;
        },
      };
      Object.defineProperty(facade, 'length', { get: function () {
        var n = 0;
        for (var i = 0; i < backing.length; i++) {
          var k = backing.key(i);
          if (k !== null && k.indexOf(STORE_PREFIX) === 0) n++;
        }
        return n;
      } });
      return facade;
    }
    try {
      var nsLocal = nsStorage(rawLocal);
      var nsSession = nsStorage(rawSession);
      Object.defineProperty(window, 'localStorage', { configurable: true, get: function () { return nsLocal; } });
      Object.defineProperty(window, 'sessionStorage', { configurable: true, get: function () { return nsSession; } });
    } catch (e) { dbg(e); }

    // IndexedDB: prefix database names per target origin; deleteDatabase
    // and (when present) databases() are filtered to match.
    try {
      if (window.indexedDB) {
        var origOpen = window.indexedDB.open.bind(window.indexedDB);
        var origDelete = window.indexedDB.deleteDatabase.bind(window.indexedDB);
        var prefixDb = function (name) { return STORE_PREFIX + String(name); };
        window.indexedDB.open = function (name) { return origOpen(prefixDb(name), arguments.length > 1 ? arguments[1] : undefined); };
        window.indexedDB.deleteDatabase = function (name) { return origDelete(prefixDb(name)); };
        if (typeof window.indexedDB.databases === 'function') {
          var origDatabases = window.indexedDB.databases.bind(window.indexedDB);
          window.indexedDB.databases = function () {
            return origDatabases().then(function (list) {
              return (list || []).filter(function (d) { return d && String(d.name).indexOf(STORE_PREFIX) === 0; })
                .map(function (d) { return { name: String(d.name).slice(STORE_PREFIX.length), version: d.version }; });
            });
          };
        }
      }
    } catch (e) { dbg(e); }

    // CacheStorage (used by PWAs and some SPAs without service workers):
    // same per-origin prefixing.
    try {
      if (window.caches) {
        var c = window.caches;
        ['open', 'has', 'delete'].forEach(function (m) {
          if (typeof c[m] !== 'function') return;
          var orig = c[m].bind(c);
          c[m] = function (name) { return orig(STORE_PREFIX + String(name)); };
        });
        if (typeof c.keys === 'function') {
          var origKeys = c.keys.bind(c);
          c.keys = function () {
            return origKeys().then(function (names) {
              return (names || []).filter(function (n) { return String(n).indexOf(STORE_PREFIX) === 0; })
                .map(function (n) { return String(n).slice(STORE_PREFIX.length); });
            });
          };
        }
      }
    } catch (e) { dbg(e); }

    // document.cookie: cookies live in the server-side jar, not in the
    // browser. Without this guard, page JS could read the shell's own
    // session cookie (proxio_x_sid) because everything is same-origin,
    // and client-side cookie writes would leak across all proxied sites.
    // Sites that set+read their own client cookies lose them (rare);
    // the jar handles every server-visible cookie correctly.
    try {
      if (window.Document && window.Document.prototype) {
        Object.defineProperty(window.Document.prototype, 'cookie', {
          configurable: true,
          get: function () { return ''; },
          set: function () { /* swallowed: no cross-site cookie leakage */ },
        });
      }
    } catch (e) { dbg(e); }

    // Shell-API shield: proxied pages are same-origin with the shell, so
    // without this a page's JS could call /api/* (task CRUD, site-data
    // clearing, stats) with the user's session. Pages may only use the
    // proxy endpoints; the control plane stays shell-only.
    function isShellApi(u) {
      try {
        // Only ABSOLUTE URLs on the real shell origin are the control
        // plane. Relative paths must stay proxied upstream: sites
        // legitimately use their own /api/* routes, and prox()
        // re-roots relative paths onto the target origin. Absolute
        // shell-origin URLs (page JS building location.origin +
        // '/api/…') are what would reach the user's session APIs.
        var str = String(u);
        if (str.indexOf('http:') !== 0 && str.indexOf('https:') !== 0) return false;
        var abs = new URL(str);
        return abs.origin === location.origin && (abs.pathname === '/api' || abs.pathname.indexOf('/api/') === 0);
      } catch (e) { return false; }
    }
    function guardShellApi(u) {
      if (isShellApi(u)) throw new TypeError('Proxio-X: shell APIs are not callable from proxied pages');
      return u;
    }
    try {
      if (window.Element && Element.prototype.setAttribute) {
        var origSetAttribute2 = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function (name, value) {
          try {
            var lower = typeof name === 'string' ? name.toLowerCase() : '';
            if ((lower === 'integrity' || lower === 'crossorigin') && this && (this.tagName === 'SCRIPT' || this.tagName === 'LINK')) return undefined;
          } catch (e) { dbg(e); }
          return origSetAttribute2.apply(this, arguments);
        };
      }
    } catch (e) { dbg(e); }

    // setAttribute bypass: webpack's script-tag chunk loader (and many
    // game engines) set src/href via setAttribute, which never touches
    // the IDL setters wrapped above — the load starts immediately, so
    // the MutationObserver is too late. Proxy src/href/srcset here too.
    try {
      if (window.Element && Element.prototype.setAttribute) {
        var origSetAttribute = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function (name, value) {
          try {
            if (typeof name === 'string' && typeof value === 'string') {
              var lower = name.toLowerCase();
              if (lower === 'src') value = proxScript(value);
              else if (lower === 'href') value = prox(value);
              else if (lower === 'srcset') value = proxSrcset(value);
            }
          } catch (e) { dbg(e); }
          return origSetAttribute.call(this, name, value);
        };
      }
    } catch (e) { dbg(e); }

    // fetch
    if (window.fetch) {
      var origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        var raw = typeof input === 'string' ? input : (input && input.url) || '';
        try { guardShellApi(raw); } catch (e) { return Promise.reject(e); }
        var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();
        var t0 = Date.now();
        var id = t0.toString(36) + Math.random().toString(36).slice(2, 6);
        var reqHeaders = devHeaders(init && init.headers);
        try { if (!reqHeaders.length && input && input.headers) reqHeaders = devHeaders(input.headers); } catch (e) { dbg(e); }
        try {
          if (typeof input === 'string') input = prox(input);
          else if (input instanceof URL) input = prox(String(input));
          else if (input && input.url) input = new Request(prox(input.url), input);
        } catch (e) { dbg(e); }
        var p = origFetch(input, init);
        try {
          p.then(function (res) {
            var type = '';
            try { type = (res && res.headers && res.headers.get && res.headers.get('content-type')) || ''; } catch (e) {}
            devEmit('network', { id: id, method: method, url: String(raw), status: res ? res.status : 0, ms: Date.now() - t0, type: type, reqHeaders: reqHeaders, resHeaders: res ? devHeaders(res.headers) : [] });
            if (window.__proxioXDev && res && res.clone && devWantBody(type)) {
              res.clone().text().then(function (body) {
                devEmit('netbody', { id: id, body: String(body).slice(0, 50000), truncated: body.length > 50000 });
              }).catch(function () {});
            }
          }).catch(function (err) {
            devEmit('network', { id: id, method: method, url: String(raw), status: 0, ms: Date.now() - t0, error: String((err && err.message) || err), reqHeaders: reqHeaders });
          });
        } catch (e) { dbg(e); }
        return p;
      };
    }

    // XMLHttpRequest
    if (window.XMLHttpRequest && XMLHttpRequest.prototype.open) {
      var origOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function () {
        // Shell-API guard runs OUTSIDE the try below: its TypeError must
        // reach the page, not be swallowed by the rewrite error handler.
        guardShellApi(arguments[1] || '');
        try {
          if (arguments[1]) {
            var raw = String(arguments[1]);
            var xhrMethod = String(arguments[0] || 'GET').toUpperCase();
            arguments[1] = prox(raw);
            if (window.__proxioXDev) {
              var t0 = Date.now(), id = t0.toString(36) + Math.random().toString(36).slice(2, 6), xhr = this;
              this.addEventListener('loadend', function () {
                var type = '';
                var resHeaders = [];
                try {
                  type = (xhr.getResponseHeader && xhr.getResponseHeader('content-type')) || '';
                  var all = (xhr.getAllResponseHeaders && xhr.getAllResponseHeaders() || '').trim();
                  if (all) resHeaders = devHeaders(all.split(/\\r?\\n/).map(function (l) { var i = l.indexOf(':'); return i > 0 ? [l.slice(0, i), l.slice(i + 1).trim()] : null; }).filter(Boolean));
                } catch (e) {}
                var body = null, truncated = false;
                try {
                  if (devWantBody(type) && (xhr.responseType === '' || xhr.responseType === 'text') && typeof xhr.responseText === 'string') {
                    body = xhr.responseText.slice(0, 50000);
                    truncated = xhr.responseText.length > 50000;
                  }
                } catch (e) {}
                devEmit('network', { id: id, method: xhrMethod, url: raw, status: xhr.status, ms: Date.now() - t0, type: type, reqHeaders: [], resHeaders: resHeaders });
                if (body !== null) devEmit('netbody', { id: id, body: body, truncated: truncated });
              });
            }
          }
        } catch (e) { dbg(e); }
        return origOpen.apply(this, arguments);
      };
    }

    // WebSocket: route through /proxy-ws (handshake + raw pipe). The
    // proxed URL is relative to the Proxio-X origin, which is exactly
    // where the browser is.
    if (window.WebSocket) {
      var OrigWS = window.WebSocket;
      window.WebSocket = function (url, protocols) {
        var raw = String(url);
        var t0 = Date.now();
        var id = t0.toString(36) + Math.random().toString(36).slice(2, 6);
        try { url = proxWs(url); } catch (e) { dbg(e); }
        var ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
        try {
          ws.addEventListener('open', function () { devEmit('network', { id: id, method: 'WS', url: raw, status: 101, ms: Date.now() - t0, type: 'websocket', reqHeaders: [] }); });
          ws.addEventListener('close', function () { devEmit('network', { id: id, method: 'WS', url: raw, status: 'closed', ms: Date.now() - t0, type: 'websocket' }); });
          ws.addEventListener('error', function () { devEmit('network', { id: id, method: 'WS', url: raw, status: 0, ms: Date.now() - t0, error: 'connection error', type: 'websocket' }); });
          if (window.__proxioXDev) {
            var origSend = ws.send;
            ws.send = function (data) {
              if (typeof data === 'string') devEmit('netframe', { id: id, dir: 'out', text: data.slice(0, 2000) });
              return origSend.apply(ws, arguments);
            };
            ws.addEventListener('message', function (e) {
              if (typeof e.data === 'string') devEmit('netframe', { id: id, dir: 'in', text: e.data.slice(0, 2000) });
            });
          }
        } catch (e) { dbg(e); }
        return ws;
      };
      try {
        window.WebSocket.prototype = OrigWS.prototype;
        window.WebSocket.CONNECTING = 0; window.WebSocket.OPEN = 1;
        window.WebSocket.CLOSING = 2; window.WebSocket.CLOSED = 3;
      } catch (e) { dbg(e); }
    }

    // Service workers: refuse registration. A service worker installed
    // against the Proxio-X origin intercepts fetch below this shim, so
    // proxied requests could bypass /proxy entirely and offline caches
    // would key on the wrong origin. Sites that only use SW for
    // offline/PWA niceties still work; SW-driven fetch interception is
    // the part that must not run here.
    try {
      if (navigator && navigator.serviceWorker && typeof navigator.serviceWorker.register === 'function') {
        navigator.serviceWorker.register = function () {
          dbg(new Error('Proxio-X: service worker registration blocked in proxied pages'));
          return Promise.reject(new Error('[Proxio-X] Service workers are disabled in proxied pages.'));
        };
        // ready never resolves without an active worker, which hangs
        // pages that await navigator.serviceWorker.ready before
        // starting. Resolve immediately with no registration instead.
        Object.defineProperty(navigator.serviceWorker, 'ready', {
          configurable: true,
          get: function () { return Promise.resolve(null); },
        });
      }
    } catch (e) { dbg(e); }

    // Workers: the shim never runs inside a worker's global scope, so
    // without this, worker fetch/XHR/importScripts would hit the real
    // target directly. Wrap the real constructor with a blob bootstrap
    // that (a) reroutes worker fetch/XHR/importScripts through /proxy
    // and (b) loads the real worker script, proxied. WebAssembly
    // fetched from inside the worker then works for free, because
    // fetch() is proxied there too.
    function workerBootstrap(proxiedScriptUrl, isModule) {
      // Built with string concatenation: no template literals inside
      // this outer template literal. __prox returns an ABSOLUTE proxied
      // URL because inside a worker, relative URLs resolve against the
      // worker's own (blob:) script URL, not the page.
      var lines = [
        '// Proxio-X worker bootstrap: routes worker fetch/XHR/importScripts',
        '// through /proxy, then loads the real worker script.',
        'var __PAGE__ = ' + JSON.stringify(PAGE) + ';',
        'function __b64url(s){var b=btoa(unescape(encodeURIComponent(s)));return b.replace(/\\+/g,"-").replace(/\\//g,"_").replace(/=+$/,"");}',
        'function __prox(u){',
        '  try{',
        '    if(!u||/^(data|blob|javascript|mailto|tel|sms|about):/i.test(u)||u.charAt(0)==="#")return u;',
        '    var abs=new URL(u,__PAGE__);',
        '    if(abs.protocol!=="http:"&&abs.protocol!=="https:")return u;',
        '    return self.location.origin+"/proxy?u="+__b64url(abs.href);',
        '  }catch(e){return u;}',
        '}',
        'if(self.fetch){var __of=self.fetch.bind(self);self.fetch=function(i,init){try{if(typeof i==="string")i=__prox(i);else if(i&&i.url)i=new Request(__prox(i.url),i);}catch(e){}return __of(i,init);};}',
        'if(self.XMLHttpRequest&&self.XMLHttpRequest.prototype.open){var __oo=self.XMLHttpRequest.prototype.open;self.XMLHttpRequest.prototype.open=function(){try{if(arguments[1])arguments[1]=__prox(String(arguments[1]));}catch(e){}return __oo.apply(this,arguments);};}',
        '// __proxioXImport(base, ref): rewritten dynamic import() calls',
        '// resolve computed chunk URLs against the bundle target base.',
        'self.__proxioXImport=function(base,ref){try{if(typeof ref==="string"&&ref.indexOf("/proxy?u=")===0)return ref;if(typeof ref==="string"&&/^[A-Za-z0-9_@.~-]+[^A-Za-z0-9_@.~-]/.test(ref)){var root=new URL(base).origin+"/"+ref;return self.location.origin+"/proxy?u="+__b64url(root);}var isPath=typeof ref==="string"&&/^(?:\\\\.{1,2}\\\\/|\\\\/\\\\/|https?:\\\\/\\\\/|\\\\/)/.test(ref);if(!isPath&&typeof ref==="string"&&/\\\\.(?:js|mjs|cjs|wasm)(?:[?#].*)?$/.test(ref))isPath=true;if(!isPath)return ref;var abs=new URL(ref,base);if(abs.origin===self.location.origin){var parts=abs.pathname.split("/").filter(Boolean);abs=parts.length>1?new URL(abs.pathname+abs.search+abs.hash,new URL(base).origin):new URL(parts[0]+abs.search+abs.hash,base);}if(abs.protocol!=="http:"&&abs.protocol!=="https:")return String(ref);return self.location.origin+"/proxy?u="+__b64url(abs.href);}catch(e){return String(ref);}};',
      ];
      if (isModule) {
        // Module workers have no importScripts; dynamic import() loads
        // the proxied entry module. Nested relative imports inside it
        // resolve against the proxied URL and may not work — see the
        // Limitations note in the README.
        return lines.join('\\n') + '\\nimport(' + JSON.stringify(proxiedScriptUrl) + ');\\n';
      }
      lines.push(
        'var __ois=self.importScripts.bind(self);',
        'self.importScripts=function(){for(var i=0;i<arguments.length;i++)arguments[i]=__prox(arguments[i]);return __ois.apply(null,arguments);};',
        'importScripts(' + JSON.stringify(proxiedScriptUrl) + ');',
      );
      return lines.join('\\n') + '\\n';
    }
    function wrapWorker(Orig) {
      return function (scriptUrl, opts) {
        try {
          // Webpack 5 passes a URL object, not a string, to
          // new Worker(new URL('./chunk.js', import.meta.url), ...) —
          // and import.meta.url inside a proxied bundle resolves
          // against /proxy?u=..., so the URL lands on the Proxio-X
          // origin root and the native constructor loads the SPA
          // fallback (text/html) as the worker entry. Stringify URL
          // objects so they go through prox() like plain strings.
          if (scriptUrl && typeof scriptUrl !== 'string') {
            if (typeof URL !== 'undefined' && scriptUrl instanceof URL) scriptUrl = scriptUrl.href;
            else return new Orig(scriptUrl, opts);
          }
          if (typeof scriptUrl !== 'string' || !scriptUrl || /^(blob|data):/i.test(scriptUrl)) {
            return new Orig(scriptUrl, opts);
          }
          var p = prox(scriptUrl);
          if (p === scriptUrl || p.indexOf('/proxy?') !== 0) return new Orig(scriptUrl, opts);
          var isModule = !!(opts && opts.type === 'module');
          var src = workerBootstrap(location.origin + p, isModule);
          var blobUrl = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
          return new Orig(blobUrl, opts);
        } catch (e) { dbg(e); return new Orig(scriptUrl, opts); }
      };
    }
    if (window.Worker) { var OrigWorker = window.Worker; window.Worker = wrapWorker(OrigWorker); }
    if (window.SharedWorker) { var OrigSharedWorker = window.SharedWorker; window.SharedWorker = wrapWorker(OrigSharedWorker); }

    // window.open — proxied, and blocked when the user enabled pop-up
    // blocking and the call is not part of a recent user gesture
    // (click / key). The setting lives in the shell's localStorage,
    // which proxied pages share because they are same-origin.
    var lastGesture = 0;
    try {
      ['pointerdown', 'keydown'].forEach(function (t) {
        document.addEventListener(t, function () { lastGesture = Date.now(); }, true);
      });
    } catch (e) { dbg(e); }
    if (window.open) {
      var origOpenWin = window.open.bind(window);
      window.open = function () {
        try {
          var blocked = false;
          try {
            var parsed = JSON.parse(rawLocal.getItem('proxio-x.settings') || '{}');
            blocked = parsed.blockPopups !== false && Date.now() - lastGesture > 600;
          } catch (x) {}
          if (blocked) return null;
          if (typeof arguments[0] === 'string') arguments[0] = prox(arguments[0]);
        } catch (e) { dbg(e); }
        return origOpenWin.apply(null, arguments);
      };
    }

    // DevTools hooks: console mirroring and error capture (emit only
    // while the shell's DevTools panel is open). Installed early so a
    // later shim failure can never take the panel down with it.
    try {
      if (window.console) {
        ['log', 'info', 'warn', 'error', 'debug'].forEach(function (m) {
          if (typeof window.console[m] !== 'function') return;
          var orig = window.console[m].bind(window.console);
          window.console[m] = function () {
            var parts = [], args = [], hasStructure = false;
            for (var i = 0; i < arguments.length; i++) {
              var val = devEmitVal(arguments[i]);
              parts.push(val.text);
              if (val.entries) hasStructure = true;
              args.push(val);
            }
            var payload = { level: m, text: parts.join(' ') };
            if (hasStructure) payload.args = args;
            devEmit('console', payload);
            return orig.apply(null, arguments);
          };
        });
      }
    } catch (e) { dbg(e); }
    try {
      window.addEventListener('error', function (e) {
        devEmit('console', { level: 'error', text: (e && e.message ? e.message : 'Error') + (e && e.filename ? ' (' + String(e.filename).split('/').pop() + (e.lineno ? ':' + e.lineno : '') + ')' : '') });
      });
      window.addEventListener('unhandledrejection', function (e) {
        devEmit('console', { level: 'error', text: 'Unhandled promise rejection: ' + devVal(e && e.reason, 0) });
      });
    } catch (e) { dbg(e); }

    // Clicks / submits: bubble phase on purpose. The page's own handlers
    // run first; if one already preventDefault()ed (SPA routers, React
    // onSubmit, JS-validated forms), leave it alone. Only intercept
    // unhandled navigations so app behaviour is not hijacked.
    try {
    document.addEventListener('click', function (e) {
      try {
        if (e.defaultPrevented) return;
        var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (!a) return;
        var href = a.getAttribute('href');
        if (!href || href.charAt(0) === '#' || /^(data|blob|javascript|mailto|tel|sms|about):/i.test(href)) return;
        if (href.indexOf('/proxy?') === 0) return; // already proxied (rewritten)
        if (a.hasAttribute('download')) return; // browser downloads via the rewritten href
        var url = prox(href);
        if (url === href || url.indexOf('/proxy?') !== 0) return; // prox() left it alone
        e.preventDefault();
        if ((a.getAttribute('target') || '').toLowerCase() === '_blank') window.open(url);
        else location.href = url;
      } catch (err) { dbg(err); }
    });
    } catch (e) { dbg(e); }
    try {
    document.addEventListener('submit', function (e) {
      try {
        if (e.defaultPrevented) return;
        var f = e.target;
        if (!f || !f.getAttribute || f.getAttribute('data-proxio-x-submitted')) return;
        var action = f.getAttribute('action') || PAGE;
        if (/^(data|blob|javascript|mailto|tel|sms|about):/i.test(action)) return;
        var method = (f.getAttribute('method') || 'get').toLowerCase();
        if (method === 'dialog') return; // dialog forms are not navigations
        e.preventDefault();
        if (method === 'post') {
          // Preserve a real POST (method, enctype, file inputs) through
          // the proxy instead of downgrading to a GET navigation — login
          // forms break if their POST is lost. A hidden clone submits
          // natively; the proxy forwards the body and the browser follows
          // the proxied redirect.
          var clone = f.cloneNode(true);
          clone.setAttribute('action', prox(action));
          clone.setAttribute('method', 'post');
          clone.setAttribute('data-proxio-x-submitted', '1');
          clone.style.display = 'none';
          document.body.appendChild(clone);
          clone.submit();
          clone.remove();
        } else {
          var data = new FormData(f);
          var qs = new URLSearchParams();
          data.forEach(function (v, k) { qs.append(k, v); });
          var url = prox(action);
          location.href = url + (url.indexOf('?') === -1 ? '?' : '&') + qs.toString();
        }
      } catch (err) { dbg(err); }
    });
    } catch (e) { dbg(e); }

    // sendBeacon (analytics / unload pings) and EventSource (SSE).
    if (navigator.sendBeacon) {
      var origBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        try { url = prox(url); } catch (e) { dbg(e); }
        return origBeacon(url, data);
      };
    }
    if (window.EventSource) {
      var OrigES = window.EventSource;
      window.EventSource = function (url, init) {
        try { url = prox(url); } catch (e) { dbg(e); }
        return init !== undefined ? new OrigES(url, init) : new OrigES(url);
      };
      try { window.EventSource.prototype = OrigES.prototype; } catch (e) { dbg(e); }
    }

    // Rewrite src/href on elements added after load. Mutations are
    // coalesced into one pass per animation frame: pages (games
    // especially) churn the DOM constantly, and rewriting every
    // microtask batch synchronously stuttered the main thread. The IDL
    // setters and setAttribute wrapper already catch the loads that
    // race the observer, so deferring this sweep by a frame is safe.
    try {
      var pendingBatches = [];
      var flushScheduled = false;
      var processBatches = function () {
        flushScheduled = false;
        var batches = pendingBatches;
        pendingBatches = [];
        batches.forEach(function (mutations) {
          mutations.forEach(function (m) {
            m.addedNodes.forEach(function (node) {
              if (node.nodeType !== 1) return;
              scrubResourceAttrs(node);
              ['src', 'href', 'action', 'poster', 'data'].forEach(function (attr) {
                try {
                  var v = node.getAttribute && node.getAttribute(attr);
                  // Rewrite relative refs too (resolve against PAGE), not
                  // just absolute ones — relative dynamic srcs must not
                  // load from the Proxio-X origin.
                  if (v) { var p = prox(v); if (p !== v) node.setAttribute(attr, p); }
                } catch (e) { dbg(e); }
              });
              // Leaf elements have no descendants to scan; skip the
              // querySelectorAll call (the expensive part) for them.
              if (node.querySelectorAll && node.children && node.children.length) {
                node.querySelectorAll('script,link').forEach(scrubResourceAttrs);
                node.querySelectorAll('a[href],img[src],script[src],iframe[src],link[href],form[action]').forEach(function (el) {
                  ['src', 'href', 'action'].forEach(function (attr) {
                    try {
                      var v = el.getAttribute(attr);
                      if (v) { var p = prox(v); if (p !== v) el.setAttribute(attr, p); }
                    } catch (e) { dbg(e); }
                  });
                });
              }
            });
          });
        });
      };
      new MutationObserver(function (mutations) {
        pendingBatches.push(mutations);
        if (!flushScheduled) {
          flushScheduled = true;
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(processBatches);
          else processBatches();
        }
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) { dbg(e); }

    // Stylesheet failures are invisible: no console error, nothing in
    // the network panel, just an unstyled page. A single failed CSS
    // fetch (cold upstream, TLS hiccup) costs the whole design. Retry
    // each proxied stylesheet once with a cache-buster before giving up.
    try {
      document.addEventListener('error', function (e) {
        try {
          var el = e.target;
          if (!el || el.tagName !== 'LINK' || !el.getAttribute) return;
          if (String(el.rel || '').toLowerCase().indexOf('stylesheet') === -1) return;
          var href = el.getAttribute('href');
          if (!href || href.indexOf('/proxy?') !== 0) return;
          if (el.__proxioXRetried) return;
          el.__proxioXRetried = true;
          el.setAttribute('href', href + '&r=1');
        } catch (x) {}
      }, true);
    } catch (e) { dbg(e); }
  } catch (e) { dbg(e); /* never break the page */ }
})();`;

module.exports = { SHIM };
