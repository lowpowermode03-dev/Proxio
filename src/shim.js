'use strict';

/**
 * Script injected into every proxied HTML document (as early as possible,
 * inside <head>). It makes JavaScript-powered pages keep working through
 * the proxy without rewriting every JS bundle:
 *
 *  - fetch() / XMLHttpRequest are routed through /proxy
 *  - relative URLs are resolved against the ORIGINAL page URL (the browser
 *    only sees the Proxio origin, so native resolution would be wrong)
 *  - WebSocket connects via /proxy-ws
 *  - dynamically-created anchors / forms / window.open() are rewritten
 *  - a MutationObserver rewrites src/href on elements added by scripts
 *
 * Everything is best-effort and wrapped in try/catch so a shim failure can
 * never blank the page. This shim does not remove any security policy —
 * it only changes where this page's own requests are sent.
 */
const SHIM = `
(function () {
  try {
    var ORIGIN = window.__PROXIO_ORIGIN__ || '';
    var PAGE = window.__PROXIO_PAGE_URL__ || location.href;
    function b64url(str) {
      var b = btoa(unescape(encodeURIComponent(str)));
      return b.replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
    }
    function isExternal(u) {
      return /^https?:\\/\\//i.test(u) || /^\\/\\//.test(u);
    }
    function skip(u) {
      return !u || /^(data|blob|javascript|mailto|tel|sms|about):/i.test(u) || u.charAt(0) === '#';
    }
    function prox(u) {
      try {
        if (skip(u)) return u;
        var abs = new URL(u, PAGE);
        if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return u;
        if (abs.origin === ORIGIN) return u;
        var t = '';
        try { t = sessionStorage.getItem('proxio_token') || ''; } catch (e) {}
        return '/proxy?u=' + b64url(abs.href) + (t ? '&t=' + encodeURIComponent(t) : '');
      } catch (e) { return u; }
    }
    window.__proxioProxy = prox;

    // fetch
    if (window.fetch) {
      var origFetch = window.fetch.bind(window);
      window.fetch = function (input, init) {
        try {
          if (typeof input === 'string') input = prox(input);
          else if (input && input.url) input = new Request(prox(input.url), input);
        } catch (e) {}
        return origFetch(input, init);
      };
    }

    // XMLHttpRequest
    if (window.XMLHttpRequest && XMLHttpRequest.prototype.open) {
      var origOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function () {
        try { if (typeof arguments[1] === 'string') arguments[1] = prox(arguments[1]); } catch (e) {}
        return origOpen.apply(this, arguments);
      };
    }

    // WebSocket
    if (window.WebSocket) {
      var OrigWS = window.WebSocket;
      window.WebSocket = function (url, protocols) {
        try {
          var u = new URL(url, PAGE);
          if ((u.protocol === 'ws:' || u.protocol === 'wss:') && u.origin !== ORIGIN) {
            url = '/proxy-ws?u=' + b64url(u.href);
          }
        } catch (e) {}
        return protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
      };
      try {
        window.WebSocket.prototype = OrigWS.prototype;
        window.WebSocket.CONNECTING = 0; window.WebSocket.OPEN = 1;
        window.WebSocket.CLOSING = 2; window.WebSocket.CLOSED = 3;
      } catch (e) {}
    }

    // window.open
    if (window.open) {
      var origOpenWin = window.open.bind(window);
      window.open = function () {
        try { if (typeof arguments[0] === 'string') arguments[0] = prox(arguments[0]); } catch (e) {}
        return origOpenWin.apply(null, arguments);
      };
    }

    // Clicks / submits on dynamically injected content (capture phase).
    document.addEventListener('click', function (e) {
      try {
        var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
        if (a && a.getAttribute('href') && isExternal(a.getAttribute('href'))) {
          e.preventDefault();
          location.href = prox(a.getAttribute('href'));
        }
      } catch (err) {}
    }, true);
    document.addEventListener('submit', function (e) {
      try {
        var f = e.target;
        if (!f || !f.getAttribute || f.getAttribute('data-proxio-submitted')) return;
        var action = f.getAttribute('action') || PAGE;
        if (/^(data|blob|javascript|mailto|tel|sms|about):/i.test(action)) return;
        e.preventDefault();
        var method = (f.getAttribute('method') || 'get').toLowerCase();
        if (method === 'post') {
          // Preserve a real POST (method, enctype, file inputs) through
          // the proxy instead of downgrading to a GET navigation — login
          // forms break if their POST is lost. A hidden clone submits
          // natively; the proxy forwards the body and the browser follows
          // the proxied redirect.
          var clone = f.cloneNode(true);
          clone.setAttribute('action', prox(action));
          clone.setAttribute('method', 'post');
          clone.setAttribute('data-proxio-submitted', '1');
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
      } catch (err) {}
    }, true);

    // sendBeacon (analytics / unload pings) and EventSource (SSE).
    if (navigator.sendBeacon) {
      var origBeacon = navigator.sendBeacon.bind(navigator);
      navigator.sendBeacon = function (url, data) {
        try { url = prox(url); } catch (e) {}
        return origBeacon(url, data);
      };
    }
    if (window.EventSource) {
      var OrigES = window.EventSource;
      window.EventSource = function (url, init) {
        try { url = prox(url); } catch (e) {}
        return init !== undefined ? new OrigES(url, init) : new OrigES(url);
      };
      try { window.EventSource.prototype = OrigES.prototype; } catch (e) {}
    }

    // Rewrite src/href on elements added after load.
    try {
      new MutationObserver(function (mutations) {
        mutations.forEach(function (m) {
          m.addedNodes.forEach(function (node) {
            if (node.nodeType !== 1) return;
            ['src', 'href', 'action', 'poster', 'data'].forEach(function (attr) {
              try {
                var v = node.getAttribute && node.getAttribute(attr);
                if (v && isExternal(v)) node.setAttribute(attr, prox(v));
              } catch (e) {}
            });
            if (node.querySelectorAll) {
              node.querySelectorAll('a[href],img[src],script[src],iframe[src],link[href],form[action]').forEach(function (el) {
                ['src', 'href', 'action'].forEach(function (attr) {
                  try {
                    var v = el.getAttribute(attr);
                    if (v && isExternal(v)) el.setAttribute(attr, prox(v));
                  } catch (e) {}
                });
              });
            }
          });
        });
      }).observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  } catch (e) { /* never break the page */ }
})();`;

module.exports = { SHIM };
