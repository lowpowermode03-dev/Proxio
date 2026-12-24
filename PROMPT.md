# Proxio-X — build prompt

Paste everything below into an AI agent to have it build Proxio-X from scratch.

---

You are building **Proxio-X** ("Your Web. Your Freedom.") — a real browser-inside-a-browser
web proxy. This is a real proxy-backed browser experience, **not** a fake browser that
only displays an iframe. Sites must be fetched, rewritten, and served by your own
backend, with cookies, sessions, and redirects handled server-side.

## Architecture (non-negotiable)

- Node.js + **Express only** as a dependency. Hand-roll everything else (including the
  ZIP writer). Pages load only through `GET /proxy?u=<base64url(target URL)>`.
- The server fetches the target, rewrites HTML/CSS/SVG/JS, and injects a client shim
  that intercepts JS-driven navigation: `fetch`, XHR, WebSocket, Worker/SharedWorker,
  EventSource, dynamic DOM, IDL setters (`.src`, `.srcset`, `.href`), and `setAttribute`.
- Dynamic `import(...)` calls (including computed webpack chunk URLs like
  `import(p + u(258))`) must be wrapped server-side in `__proxioXImport(bundleBase, expr)`
  and resolved by the shim against the bundle's real base URL. The JS scanner must
  correctly skip strings, template literals (including nested `${...}` templates),
  comments, and regex literals — and must never mistake division (`1/0`) for a regex.
  A scanner desync silently leaves every later `import()` unrewritten.
- Cookies are stored **server-side per session and per cookie domain** (RFC 6265 jar:
  `Domain`, `Path`, `Max-Age`, `Expires`, `Secure`, `__Host-`/`__Secure-` rules).
  The browser holds only an opaque `proxio_x_sid`. Set target-origin `Origin`, drop
  proxy-origin `Referer`s, decompress before rewriting, recompress gzip after.
- HTML/CSS/SVG are rewritten server-side; other content streams through untouched.
  Support streaming HTML rewriting, importmap rewriting, and opt-in COOP/COEP/CORP.

## Security (non-negotiable)

- SSRF defenses: URL validation, HTTP/HTTPS only, blocked host/IP ranges
  (localhost, private, reserved, link-local), DNS validation of **every** resolved
  address, connection pinning to the validated address (`validatedLookup`), and
  re-validation on every redirect.
- Rate limiting per IP and per session (default 5000/min; `0` disables). Access-token
  gate available via env. No unrestricted public relay.
- Never collect passwords or sensitive browsing information. No sensitive logging
  (redact URLs/tokens in logs). Respect website security policies — do not strip
  security headers or bypass site protections.
- Defaults: 15s upstream timeout, 5 MB rewrite cap, 1 GB JS rewrite cap,
  10 MB request-body cap. Config via environment variables (`PROXIO_X_*`).
- Egress rotation (optional): `PROXIO_X_UPSTREAM_PROXIES` takes a
  comma-separated list of `http://`, `https://` (CONNECT tunnels) or
  `socks5://` (no-auth handshake, no extra dependency) proxy URLs.
  Requests round-robin through them (HTTP and `/proxy-ws` alike) with
  failover to the next proxy on pre-response socket errors, so sites
  see rotating IPs instead of one flagged datacenter address. The
  target is still SSRF-validated locally, but the upstream proxy
  resolves DNS itself, making that check best-effort when chaining.
  `PROXIO_X_USER_AGENTS` is an opt-in round-robin User-Agent pool.

## Frontend (compact, monochrome, no gimmicks)

- IProxy-inspired, compact UI: `#0a0a0a` background, `#f5f5f5` ink, `#888` muted,
  hairline borders, translucent blurred bars. No gradients, no glassmorphism, no
  emoji icons, no floating logo, no purple/blue.
- Tabs ~30px, 28px circular icon buttons, 40px home search, 80px tiles. No sidebar.
  Pencil FAB with popover, slim 340px history panel, engine selector inside the home
  search, draggable shortcut tiles. Icons shrunk ~20%; logo is a plain black square
  with a white glyph. System fonts only.
- Browser chrome: address bar with URL-vs-query detection, back/forward/refresh/home,
  loading and stop indicators, **unlimited tabs** (close/switch/rename, remembered
  locally, site titles). Tab closing must work for active **and** non-active tabs.
- Homepage: search with configurable default engine, quick-access shortcuts,
  recent sites when history is enabled.
- **History panel is always closed by default** — it opens only when its button is
  pressed.
- Settings: theme, search engine, animations, browsing data. Privacy: clear history,
  clear local settings, private mode, optional history saving. Find-in-page, per-tab
  zoom, pinned tabs, fullscreen. Page-info panel showing site metadata and that
  site's stored cookies.
- **Download site (Ctrl+S)**: save a website and all its files into a `.zip` via
  `GET /api/download` — HTML only, SSRF-validated, 200 files / 50 MB caps, assets
  under `assets/<host>/…`, references rewritten to local paths. Async job variant
  with progress polling.
- **Gaming support**: WebSocket proxying via `/proxy-ws`, proxied Workers,
  pointer-lock/orientation-lock permitted. Game Mode relays key movement as
  synthetic events (`isTrusted: false`) — document this honestly.
- Forced English by default: `Accept-Language: en-US,en;q=0.9`, overridable via
  `proxio_x_lang`; Google searches use `hl=en`.
- Privacy headers: `Sec-GPC` / `DNT` by default. Per-site data API:
  `GET /api/site-data` (metadata only) and `POST /api/site-data/clear`.

## Deployment

- Local Node (`npm start`), Docker (`Dockerfile`), Vercel (serverless entry —
  HTTP only, no WebSocket upgrades, cookie jar resets), and Wasmer Edge (Node 24
  beta; website/GitHub import only, no CLI login, no `owner` field; WebSockets need
  Proxy mode, not WCGI).
- Document all targets, health endpoints, and limitations in the README.

## Testing & honesty

- Use `node:test`. Ship a test suite covering the rewriter, shim, SSRF guards,
  cookie jar, download, and rate limiting; keep it green (`npm test`).
- Explain limitations honestly: extensions, auth/MFA/passkeys, CORS/CSP, service
  workers, CAPTCHA/anti-bot checks (Turnstile/reCAPTCHA/Firebase 403s), and sites
  that block proxying. **Never claim universal website compatibility.**
- Test only against sites that allow proxying/embedding.
