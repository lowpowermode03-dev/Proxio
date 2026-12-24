# ◈ Proxio-X — Your Web. Your Freedom.

A modern, proxy-backed web browser that runs inside your browser. Proxio-X is
**not** an `<iframe>` pointed at the destination site: every page is fetched,
URL-rewritten and delivered by a Node.js / Express proxy server, so sites
that refuse direct embedding (`X-Frame-Options`, CSP `frame-ancestors`) can
still be displayed when they permit proxied access.

> **Honest scope.** Proxio-X does not bypass browser extensions, paywalls,
> captchas, DRM, WebAuthn, or a site's legal/access controls. It helps when
> a site is reachable but direct embedding is blocked, and when you want a
> clean, private browsing surface. Some sites will not work reliably — see
> [Limitations](#limitations).

## Features

### Browser
- **Real server-side proxy** — HTML, CSS and SVG are URL-rewritten; a runtime
  shim routes `fetch`, `XMLHttpRequest`, `WebSocket`, `window.open`,
  dynamic links/forms and injected elements through the proxy — including
  programmatic `img.src` / `video.src` / `script.src` / `link.href`
  assignments (Three.js texture loaders and dynamic asset insertion).
  JS bundles are rewritten too: `export ... from` / side-effect `import`
  specifiers are re-pointed through `/proxy` server-side, and every
  `import(...)` call is wrapped in `__proxioXImport(bundle, expr)` — the
  shim resolves computed chunk URLs (webpack builds them at runtime as
  `publicPath + chunkFile(id)`, never as literals) against the bundle's
  target base, so lazy chunks load recursively instead of hitting the
  proxy origin with the SPA fallback HTML.
  **Web Workers and SharedWorkers are proxied too**: the shim wraps worker
  construction with a blob bootstrap that reroutes worker `fetch` / XHR /
  `importScripts` through `/proxy`, so WebGL/WebGPU games doing chunk
  meshing or asset decoding in workers keep working — and WebAssembly
  fetched from inside a worker works for free.
- Back / Forward / Reload (becomes Stop while loading), loading progress bar,
  address bar with lock/globe/search state (click the icon for page
  information: upstream address and origin), bookmarks bar, 3-dot menu
- **Download page as .zip** (`Ctrl+S` or the 3-dot menu): fetches the page
  and its CSS/JS/images, rewrites them to local files, and downloads a zip
  with `index.html` + `assets/` — with a progress readout while it runs
- Unlimited tabs (device permitting): switch, close, rename (double-click),
  middle-click to close, scroll to switch, per-tab history, favicons,
  optional restore on reload; a tab that never responds shows a
  “not responding” state with a reload button instead of an endless spinner
- Compact monochrome chrome (IProxy-inspired): translucent blurred bars over
  a customizable background, 12px tabs, bordered circular icon buttons
- Homepage: engine selector inside the search pill, draggable favicon
  shortcut tiles (add/edit/remove — renaming a built-in tile sticks),
  recently-visited, pencil popover for appearance, search and privacy
- Search: Google, Bing, DuckDuckGo, Brave — automatic URL vs. query detection
- Keyboard: `Ctrl+T` new tab · `Ctrl+W` close · `Ctrl+L` address bar ·
  `Ctrl+R` refresh · `Ctrl+Shift+N` private · `Ctrl+Tab` cycle · `Alt+←/→` history
- Find in page (`Ctrl+F`, highlighted matches, next/prev), per-tab zoom
  (`Ctrl +` / `Ctrl −` / `Ctrl+0`), pinned tabs (`Ctrl+Shift+P`), fullscreen
  (`F11`), and a page-info panel with per-site cookie data (view / clear)

### Privacy & settings
- Private browsing mode (history + tab restore off for the session)
- Opt-in history (local storage only), clear history / all data, clear proxy cookies
- `Sec-GPC: 1` + `DNT: 1` sent upstream by default (disable with
  `PROXIO_X_PRIVACY_HEADERS=0`); per-site cookie view/clear in page info
- Dark / light themes, accent colours, animation toggle, search engine,
  homepage background

### Server security
- SSRF protection: protocol allowlist (`http`/`https` only), DNS resolution
  with private / loopback / link-local / CGNAT / metadata-IP blocking,
  validated-IP connection pinning, redirect re-validation, no embedded
  credentials, no proxying Proxio-X itself
- Server-side, per-origin cookie isolation (cookies never leak to the browser).
  In-memory by default; `PROXIO_X_COOKIE_STORE=sqlite` keeps a local
  write-through file, and `=redis` (with `PROXIO_X_REDIS_URL`) shares the jar
  across instances
- Rate limiting per client IP **and** per Proxio-X session (Redis-backed when
  `PROXIO_X_REDIS_URL` is set), request timeouts, body / rewrite size limits
- Optional shared access token (`PROXIO_X_ACCESS_TOKEN`)
- Oversized HTML documents stream through a chunk-boundary-safe rewriter
  instead of erroring; rewritten bodies are re-gzipped when the client
  accepts gzip; `PROXIO_X_CROSS_ORIGIN_ISOLATION=true` opts into
  COOP/COEP/CORP headers so SharedArrayBuffer / multithreaded WebGPU pages
  can become cross-origin isolated (off by default — COEP blocks
  subresources that are not CORP/CORS-ready)

## Quick start

```bash
npm install
npm run dev        # http://localhost:3000  (or: npm start)
```

Test the engine (spins up a local mock upstream):

```bash
npm test
```

## Configuration

Copy `.env.example` to `.env` (real environment variables take precedence):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listen address |
| `PROXIO_X_TIMEOUT_MS` | `15000` | Upstream timeout |
| `PROXIO_X_MAX_REDIRECTS` | `10` | (Browser-followed proxied redirects) |
| `PROXIO_X_MAX_REWRITE_BYTES` | `5242880` | Max buffered/rewritten response |
| `PROXIO_X_MAX_JS_REWRITE_BYTES` | `1073741824` | Max buffered/rewritten JS bundle (lazy-chunk import rewriting) |
| `PROXIO_X_MAX_BODY_BYTES` | `10485760` | Max proxied request body |
| `PROXIO_X_PROXY_RATE_LIMIT` | `5000` | Proxy requests / window / IP (`0` = unlimited, private use only) |
| `PROXIO_X_PROXY_SESSION_RATE_LIMIT` | `5000` | Proxy requests / window / Proxio-X session (`0` disables) |
| `PROXIO_X_RATE_WINDOW_MS` | `60000` | Rate-limit window |
| `PROXIO_X_FORCE_ENGLISH` | `true` | Force `Accept-Language: en-US` upstream (prevents French Google) |
| `PROXIO_X_CROSS_ORIGIN_ISOLATION` | `false` | Serve COOP/COEP/CORP for SharedArrayBuffer / multithreaded WebGPU |
| `PROXIO_X_COOKIE_STORE` | `memory` | `memory` · `sqlite` · `redis` cookie-jar persistence |
| `PROXIO_X_COOKIE_STORE_PATH` | `./data/proxio-x-cookies.db` | SQLite file (when `PROXIO_X_COOKIE_STORE=sqlite`) |
| `PROXIO_X_REDIS_URL` | _(empty)_ | Shared Redis for rate limiting / cookie jar (`redis://` or `rediss://`) |
| `PROXIO_X_ACCESS_TOKEN` | _(empty)_ | Optional shared token (`?t=…` once) |
| `PROXIO_X_ALLOW_PRIVATE` | `false` | **Local testing only** — disables SSRF IP blocking |
| `PROXIO_X_UPSTREAM_PROXIES` | _(empty)_ | Comma-separated egress proxies (`http://`, `https://`, `socks5://`, credentials allowed) — round-robin per request, see below |
| `PROXIO_X_USER_AGENTS` | _(empty)_ | Comma-separated User-Agent pool, rotated round-robin (off by default) |
| `PROXIO_X_USER_AGENT` | _(empty)_ | Single fixed User-Agent (wins over the pool) |

Invalid values (e.g. `PROXIO_X_TIMEOUT_MS=abc`) fall back to the default and
print a warning at boot instead of failing silently.

### Rotating egress IPs

By default every proxied request leaves from your server's own IP, so
sites see one fixed datacenter address — exactly what proxy/bot
detection flags. Proxio-X cannot change its host's IP, but it can
chain through other proxies. Set `PROXIO_X_UPSTREAM_PROXIES` to a
comma-separated list of proxy URLs and each request (HTTP and
WebSocket upgrades alike) goes through the next proxy in the list:

```
PROXIO_X_UPSTREAM_PROXIES=http://user:pass@proxy1.example:8080,socks5://proxy2.example:1080,https://proxy3.example:8443
```

- `http://` / `https://` proxies are used as CONNECT tunnels; `socks5://`
  proxies get a no-auth handshake (the hostname is always sent to the
  proxy, so remote DNS is inherent).
- Rotation is round-robin per request. If a proxy drops the connection
  before a response, the request retries on the next proxy (GET/HEAD
  only).
- The target URL is still SSRF-validated locally first, but the
  upstream proxy performs its own DNS resolution, so that check becomes
  best-effort when chaining.
- Use proxies you are authorised to use (e.g. a residential/datacenter
  pool from a provider). Free public proxy lists are unreliable and
  often compromised. Tor would work as an exit source, but it needs a
  Tor daemon on the host — Wasmer/Vercel-style hosts don't run one.

`PROXIO_X_USER_AGENTS` rotates a User-Agent pool the same way (opt-in,
off by default — rotating UAs while session cookies persist can make
bot scores worse on some sites).

## How it works

```
Browser ──► Proxio-X UI (public/) ──► /proxy?u=<base64url(target)>
                                     │
                                     ▼
                        SSRF validation + DNS pinning
                                     │
                                     ▼
                        fetch upstream (cookies held
                        server-side, per origin)
                                     │
                                     ▼
                        rewrite HTML/CSS/SVG + inject shim
                                     │
                                     ▼
                        proxied document (same origin)
```

- Proxy URLs are `/proxy?u=<base64url>`; legacy `?url=<plain>` also works.
- WebSockets use `/proxy-ws?u=<base64url(ws://…)>` (raw handshake + pipe).
- Redirects are returned as proxied `Location` headers, so every hop is
  re-validated and the address bar follows (read back via
  `window.__PROXIO_X_PAGE_URL__`).
- The cookie jar is keyed by Proxio-X session (`proxio_x_sid`, HttpOnly).
  In-memory by default, so restarting the server clears sessions;
  `PROXIO_X_COOKIE_STORE=sqlite` or `=redis` persists it (see Configuration).
  Cookies are never logged.
- WebSocket handshakes go through `/proxy-ws` and inherit the session's
  target cookies. Workers load through a proxied blob bootstrap (see
  Features); service worker *registration* is refused in proxied pages
  because a worker on the Proxio-X origin would intercept `fetch` below
  the shim. Set `window.__proxioXDebug = true` in a proxied page to surface
  shim errors that are otherwise swallowed for safety.

## Project structure

```
server.js              Express app factory + entry point
src/config.js          Environment configuration
src/ssrf.js            URL validation, IP blocking, DNS pinning
src/proxyHandler.js    Fetch, redirect, cookie, rewrite, WebSocket proxy
src/rewriter.js        HTML / CSS / SVG URL rewriting
src/shim.js            Runtime shim injected into proxied pages
src/cookies.js         Server-side per-origin cookie jar (memory/SQLite/Redis)
src/rateLimit.js       Fixed-window rate limiter (per-IP + per-session, optional Redis)
src/redis.js           Minimal dependency-free RESP client
src/logger.js          Structured, redacted error logging
src/download.js        "Download page as .zip" (sync + async jobs with progress)
src/zip.js             Dependency-free ZIP writer
public/index.html      Browser UI shell
public/styles.css      Monochrome dark/light theme, translucent chrome
public/app.js          Tabs, navigation, history, settings
tests/proxy.test.js    Integration + unit tests
api/index.js           Vercel serverless entry (best-effort, see below)
Dockerfile             Container image
app.yaml               Wasmer Edge app manifest (see docs/WASMER.md)
```

## Deployment

Proxio-X needs a Node.js host that can run a long-lived process (WebSocket
upgrades, in-memory cookie jar). Recommended: **Render, Railway, Fly.io,
VPS, or Docker**.

```bash
# Docker
docker build -t proxio-x . && docker run -p 3000:3000 proxio-x

# Render / Railway / Fly: set PORT and run `npm start`.
```

Put it behind HTTPS and, if it is public, set `PROXIO_X_ACCESS_TOKEN` and/or
host it privately. The rate limiter and cookie jar are per-process — run a
single instance, or front multiple instances with shared auth.

**Vercel:** `api/index.js` exposes the Express app as a serverless function
for HTTP browsing, but serverless platforms time out long requests, do not
support WebSocket upgrades, and reset the in-memory cookie jar — prefer a
Node host for the full experience.

**Wasmer Edge:** deploy from the website only — sign in at
wasmer.io, Import from GitHub, pick this repo + `main` (see
`docs/WASMER.md`). No CLI, no login command, no owner entry.
Wasmer Edge runs Node 24 (beta, QuickJS), so HTTP browsing,
rewriting, and downloads work, but the in-memory cookie jar is
per-instance and WebSocket behavior must be verified after deploy —
treat it as a supported-but-beta target, not a replacement for a
long-lived Node host.

## Limitations

Proxio-X is broad, not universal. Expect issues with:

- **Framing/security headers.** Proxio-X strips `X-Frame-Options` / CSP only
  from documents the user explicitly navigates to through its own proxy —
  it never disables a third-party policy for other purposes. Pages that
  *detect* proxying and refuse to render will still refuse.
- **Authentication / signing in (including Google).** Proxio-X does its
  best for sign-in flows: it forwards your real browser User-Agent,
  keeps cookies server-side per domain (so `Domain=.google.com`
  cookies set by `accounts.google.com` reach `www.google.com`),
  rewrites `Referer`/`Origin` to the target, and preserves POST form
  submissions. But Google and similar services may still refuse
  sign-in through *any* third-party proxy — datacenter IP reputation,
  reCAPTCHA/bot checks, TLS fingerprinting, and IP/device binding are
  site-side anti-abuse policies that Proxio-X intentionally does not
  defeat. If Google shows "This browser may not be secure" or loops
  you through CAPTCHAs, that is the site blocking proxies, not a
  Proxio-X bug. Hosts with residential IPs fare better than cloud
  platforms; nothing is guaranteed.
- **Authentication.** Cookies/sessions work server-side, but OAuth flows,
  MFA, WebAuthn/passkeys and sites that bind sessions to the client IP or
  fingerprint will often fail.
- **CORS / CSP in the page itself.** Same-origin proxies largely sidestep
  CORS, but pages with strict CSP, or code that reads `window.location` /
  `document.referrer` see the Proxio-X origin (the shim exposes the real
  origin via `__PROXIO_X_ORIGIN__`). Service worker *registration* is
  refused in proxied pages: a worker on the Proxio-X origin would intercept
  `fetch` below the shim and bypass the proxy, so PWA/offline features
  that depend on a service worker will not work here.
- **WebSockets and workers.** WebSockets are proxied via `/proxy-ws`
  (handshake + raw pipe, with the session's cookies). Classic and module
  workers load through a proxied blob bootstrap, so worker `fetch`, XHR
  and `importScripts` stay proxied. Module workers that nest relative
  imports resolve those against the proxied URL, which can fail — use
  absolute or import-mapped URLs. Import maps (`<script
  type="importmap">`) and `<script type="module">` sources are rewritten;
  a bare `import('relative/path')` inside a module script is resolved
  against the Proxio-X origin and will not work. WebGPU itself makes no
  network requests, but OffscreenCanvas workers fetch through the same
  proxied bootstrap; `PROXIO_X_CROSS_ORIGIN_ISOLATION` is required for
  `crossOriginIsolated` / SharedArrayBuffer, and is off by default
  because COEP blocks subresources that lack CORP/CORS.
- **DRM & media.** Widevine/FairPlay video (YouTube Premium, Netflix, etc.),
  signed URLs that expire, and download managers are unreliable.
- **Anti-bot systems** (Cloudflare Turnstile, DataDome, …) may challenge
  proxied traffic. Proxio-X does not solve captchas.
- **Extensions.** Proxio-X only helps for sites your *browser* cannot embed;
  extensions that block the Proxio-X server itself will still interfere.

Test against sites that explicitly allow embedding/proxying first, and
always respect a site's terms and access restrictions.

## License

MIT
