# Proxio-X — Rewriting Engine Blueprint (Render free tier: 512 MB / 0.1 CPU / 100 GB·mo, $0)

Status legend: **[in code]** shipped in this repo today · **[new]** added in this pass · **[rec]** recommended next step.

## 0. Where the engine stands

| Concern | Mechanism | File |
|---|---|---|
| HTML rewrite (buffered ≤ 5 MB) | signature-safe lexical rewriter, raw-text shielding | `src/rewriter.js` `rewriteHtml` |
| HTML rewrite (streaming > 5 MB) | hand-rolled tag/quote-aware state machine, bounded holds | `src/rewriter.js` `HtmlStreamRewriter` |
| CSS rewrite | `url()` / `@import` lexical rewriter | `src/rewriter.js` `rewriteCssUrls` |
| JS rewrite | no-AST lexical scanner + runtime shim, desync-guarded | `src/rewriter.js` `rewriteJsImports`, `src/shim.js` |
| Runtime interception | IDL setter traps, `setAttribute` wrapper, `fetch`/XHR/WS/Worker/EventSource wrappers, rAF-batched MutationObserver | `src/shim.js` |
| Cookies | server-side jar (RFC 6265 domain/path/Max-Age/Secure), memory/SQLite/Redis | `src/cookies.js` |
| WebSocket | `/proxy-ws` raw TCP-pipe upgrade tunnel | `src/proxyHandler.js` |
| SSRF | URL validation, IP-range block, per-request DNS validation + 60 s cache | `src/ssrf.js` |
| Rate limit | 5000 proxy req/min per IP **and** per session (`0` disables) | `server.js` |
| Threat drop | tracker hosts, executable downloads, operator blocklist | `src/threats.js`, `src/proxyHandler.js` |
| **[new]** Storage partitioning | per-origin `localStorage`/`sessionStorage` facade, IndexedDB/CacheStorage prefixes, `document.cookie` virtualization | `src/shim.js` |
| **[new]** Control-plane shield | proxied pages cannot call shell `/api/*` | `src/shim.js` |
| **[new]** TLS profile | Chrome-ordered ciphers/curves on upstream agents | `src/tls.js` |

---

## 1. High-speed, low-memory rewriting pipeline

### Streaming vs buffered vs DOM — the decision matrix

| Approach | Peak RSS per response | CPU | Correctness risk | Verdict on 512 MB |
|---|---|---|---|---|
| Full DOM (`parse5`/`jsdom`) | 5–15× document size | very high (tree build + serialize) | lowest | **no** — 3 concurrent 10 MB pages ≈ OOM |
| Buffered string rewrite | ≈ 2× document size (in + out) | low | medium (regex state) | **yes ≤ 5 MB** (`PROXIO_X_MAX_REWRITE_BYTES`) |
| Chunked streaming state machine | O(tag) — kilobytes | low | medium (chunk-boundary bugs) | **yes > 5 MB** (`HtmlStreamRewriter`) |
| `htmlrewriter` (Cloudflare WASM) | O(tag), fastest | lowest | low | **[rec]** only if WASM RSS (~15 MB) + perf justify it; API is fetch-transform, not Node-stream — adapter work |

Rules that keep memory strictly bounded (already in code):

- **Every holdback has a cap**: incomplete tags hold ≤ 64 KB, `<style>` bodies ≤ 1 MB, script/textarea/title bodies stream verbatim with a 16-byte closing-tag holdback. A malformed document cannot buffer without bound.
- **Decompress → rewrite → recompress is async zlib** (`gunzipAsync`/`gzipAsync`), never sync; upstream is asked for `identity`, so the rewrite input is already plain text and only the outbound copy compresses.
- **Only rewritten kinds touch memory.** Images/video/fonts stream through with zero buffering; HTML/CSS/JS above their caps fail fast with an error page instead of buffering.
- **[new] JS cap is 128 MB, not 1 GB.** A 512 MB box OOMs long before a 1 GB buffer completes; `PROXIO_X_MAX_JS_REWRITE_BYTES` can raise it per deployment.

### JS rewriting without AST — the layered strategy

Full AST parse (Acorn/Babel) of a 4 MB webpack bundle costs ~300–600 ms and 30–60 MB heap *per response* on 0.1 CPU — that is the OOM/latency path. Proxio-X instead splits the problem by *who produces the URL*:

1. **Server, deterministic lexical scan** (`rewriteJsImports`): finds only `import(...)` / `import.meta` / bare chunk-specifier shapes, with a signature state machine tracking strings/comments/regex/template nesting (the `iV=1/0` desync class is covered by tests on the real 4.4 MB bloxd bundle). Dynamic expressions can't be resolved here — by design.
2. **Runtime shim, computed URLs**: `__proxioXImport(bundleBase, ref)` resolves webpack's runtime-computed refs (bare chunk names, re-rooted public paths) with no parsing at all.
3. **Property interception instead of code rewriting**: IDL setter traps (`HTMLImageElement.src`, `HTMLLinkElement.href`, …), a `setAttribute` wrapper, and rAF-batched MutationObserver sweeps rewrite whatever the scan can't see — game engines' texture loaders, dynamically injected tags. This is the "Proxy trap" layer done on concrete DOM objects: no global `window` Proxy (which breaks every feature-detecting library) and no `eval`/`Function` rewriting (which corrupts).
4. **Location identity, not rewriting**: `location.ancestorOrigins`/page URL markers satisfy origin checks; service workers are refused *on purpose* (a SW at the proxy origin intercepts the whole proxy).

Anti-corruption invariant: every scanner change runs against real bundles (bloxd) in the suite — exactly one wrap, no stray literals.

### **[rec] Next pipeline steps (ordered by value)**
1. Port the buffered HTML path to `HtmlStreamRewriter` for **all** sizes (removes the 2× buffer entirely; the state machine already passes byte-identical tests vs the buffered output).
2. Add an LRU (not clear-all) eviction to `proxCache` to avoid periodic GC spikes.
3. If a site needs streaming JS, rewrite only the first N bytes + tail (import maps/prefetch live there) and pass the body through.

---

## 2. Complete origin, cookie & WebSocket isolation

### Storage — **[new] per-origin partitioning** (`src/shim.js`)

All proxied sites share the shell origin, so unguarded storage collides and leaks. The shim now virtualizes:

- `localStorage` / `sessionStorage` → facade whose keys live under `proxio-x.page:<target-origin>:` in the real store. `getItem/setItem/removeItem/key/length/clear` are all namespace-scoped; `clear()` deletes **only** that namespace. The shell's own keys (`proxio-x.settings`, `proxio-x.token`, tab/session data) are invisible to pages; the shim's internal reads (popup gate, access token) capture the **raw** store before wrapping.
- `IndexedDB` → `indexedDB.open/deleteDatabase` prefix database names; `databases()` filters and un-prefixes.
- `CacheStorage` → `open/has/delete` prefix; `keys()` filters.
- `document.cookie` → **virtualized**: get `''`, set swallowed. Cookies live in the server-side jar (per session + per target domain, RFC 6265 semantics in `src/cookies.js`); without this, page JS could read the shell's `proxio_x_sid` and client-side cookie writes would bleed across every proxied site.

Tests: `tests/shim.test.js` — namespace placement, shell-key invisibility, scoped `clear()`, cross-origin separation.

### Cookies — **[in code]**
Only `proxio_x_sid` ever reaches the browser; every upstream `Set-Cookie` is intercepted, normalized (Domain/Path/Max-Age/Expires/Secure, `__Host-`/`__Secure-` rules), and stored per session+domain. `SameSite` becomes moot because cross-site context is emulated, not real.

### WebSocket / SSE — **[in code]**
- `new WebSocket()` is rewritten to `/proxy-ws?u=<base64url>`; the server performs the upstream upgrade itself and pipes raw frames both ways (handshake cookies injected from the jar). Heartbeats/keep-alive are upstream concerns; the pipe is protocol-agnostic.
- `EventSource` is URL-rewritten and streams over the normal HTTP path (chunked, no buffering).
- Background tasks (`src/bgTasks.js`) own **server-side** WebSockets that outlive the client, with SSRF-checked DNS, exponential reconnect, and a bounded 300-message ring.

### **[rec] Remaining isolation work**
1. `localStorage` quota: the facade could enforce a per-origin byte budget (e.g. 1 MB) so one site can't exhaust the shared 5 MB store.
2. BroadcastChannel/SharedWorker name-prefixing (same collision class as IndexedDB).
3. Consider `postMessage` origin-tagging so cross-frame messaging between two proxied sites can't impersonate the shell.

---

## 3. Datacenter IP & TLS fingerprinting ($0, self-contained)

### What a JS-only fix can and cannot do — **[new] partial** (`src/tls.js`)

JA3/JA4 hash the ClientHello: cipher list + order, curves, extensions, ALPN. `src/tls.js` switches the upstream `https.Agent` from OpenSSL defaults to Chrome's client order (TLS 1.3 suites first, X25519 first, TLS 1.2 floor). That defeats the *loose* classifiers most sites run. It **cannot** produce a byte-exact Chrome JA3: Node's OpenSSL has no GREASE, different extension order, and no HTTP/2 on `https.Agent`. Honest tiers:

| Tier | Tooling | Cost | JA3 fidelity |
|---|---|---|---|
| **[in code]** cipher/curve ordering | `src/tls.js` (pure JS, 0 deps) | $0 | partial — kills lazy fingerprinting |
| Header + HTTP/2 fingerprint | `got-scraping` (header-generator, h2) | +~3 MB deps | medium; TLS still Node |
| Exact JA3/JA4 + h2 settings | `curl-impersonate` binary or `impit` (napi) | Docker build | exact |
| IP rotation | Tor SOCKS5 (free) / WARP userspace | $0 | exits datacenter IP blocklists |

Note: Egress IP rotation was deliberately reverted from this codebase (commit `af6e119`) — do not re-add per-request rotation without an operator opt-in flag; sticky per-session exits (one Tor circuit per `proxio_x_sid`, rotated hourly) are the correct design if reintroduced.

### **[rec] Dockerfile architecture (Render native-Docker runtime, free plan)**

```dockerfile
FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends curl-obfs4 tor && rm -rf /var/lib/apt/lists/*
# curl-impersonate: static build, used as an external fetch process for
# hard-flagged hosts only (env PROXIO_X_IMPERSONATE_BIN)
ADD https://github.com/lwthiker/curl-impersonate/releases/download/v0.6.1/curl-impersonate-v0.6.1.x86_64-linux-gnu.tar.gz /usr/local/share/ci.tgz
RUN tar xzf /usr/local/share/ci.tgz -C /usr/local/bin && chmod +x /usr/local/bin/curl_chrome116
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
# Tor as SOCKS5 on 127.0.0.1:9050 with IsolateClientAddr; circuits rotate
# per session (SocksPort policy), not per request (see note above).
COPY torrc /etc/tor/torrc
ENV PROXIO_X_SOCKS_PROXY=socks5h://127.0.0.1:9050
CMD tor & exec node server.js
```

`torrc` essentials: `SocksPort 127.0.0.1:9050 IsolateDestAddr`, `NumEntryGuards 3`. The proxy adds a `socks-proxy-agent` hop only when `PROXIO_X_SOCKS_PROXY` is set (dependency is tiny; keep it optional). WARP (Cloudflare `wgcf`) is the alternative egress: register once, run a userspace WireGuard, route upstream traffic through it — better latency than Tor, but the IP is still a known Cloudflare range; Tor better for blocklisted targets, WARP better for everything else. Tor on Render free is CPU-light (0.1 CPU is the constraint — Tor idle ≈ 2–4% CPU).

### **[rec] Where to integrate**
- `src/proxyHandler.js` request build: choose transport per target — plain agent (default) → TLS-profiled agent (current) → impersonate binary (per-host flag/`PROXIO_X_IMPERSONATE_HOSTS`) → SOCKS (per-session). Cache the choice in the validated-DNS cache entry.

---

## 4. Security hardening & anti-abuse

### XSS / sandbox escape surface — **[new] two holes closed**

The shell and proxied pages are same-origin by design (that's what makes find-in-page, reader view, DevTools possible). The escape risks and their state:

| Vector | Status |
|---|---|
| Page JS calls shell `/api/*` with the user's session | **[new] closed** — shim fetch/XHR guard rejects absolute shell-origin `/api/*`; relative `/api/*` correctly re-roots upstream (site APIs keep working); server additionally rejects proxy round-trips to its own origin (`validateTargetUrl` selfOrigin block) |
| Page JS reads/cross-writes storage | **[new] closed** — per-origin facades (§2) |
| Page JS reads `proxio_x_sid` via `document.cookie` | **[new] closed** — cookie virtualized |
| Page JS reads/writes shell DOM | impossible — iframe DOM isolation |
| Page JS navigates top window | blocked — iframe `sandbox` lacks `allow-top-navigation*` |
| Page JS reads shell state via `window.parent` | **[rec] residual risk**: same-origin means `parent.document` is readable by page JS. Mitigation options: (a) serve the shell from a second Render service on a different subdomain (free, two services, ~720h/mo budget allows exactly one always-on + occasional) so the iframe is genuinely cross-origin — then route find-in-page/DevTools through `postMessage` RPC; (b) accept, given the audience. (a) is the single highest-value security upgrade available at $0. |
| Malicious page iframes the shell UI | `X-Frame-Options`/CSP `frame-ancestors` on shell routes **[rec] add** — one line in `server.js` for non-proxy routes |
| Shim itself as attack surface | shim runs in *every* proxied page — keep it free of `eval` of page data (it is; devtools eval is user-initiated only) |

### Bandwidth budget (100 GB/mo ≈ 3.3 GB/day)

- **Compression**: rewritten bodies re-gzip > 1 KB **[in code]**; **[rec]** add Brotli for HTML/CSS/JS (`zlib.brotliCompress` is streaming-capable, ~20% smaller than gzip on CSS — worth it on the 100 GB cap; keep gzip fallback).
- **Range requests**: pass through untouched — media streams raw (never buffered), `Range`/`206` preserved end-to-end **[in code]**; video seeking works and only requested byte ranges cross the wire.
- **Rate limiting**: 5000 req/min per IP+session **[in code]**; **[rec]** add a per-IP daily response-byte counter (single `Map<ip, bytes>` + hourly flush) and shed with `429` past ~2 GB/day; render.yaml health check is exempt.
- **Abuse fingerprinting**: access-token gate (`?t=` + sessionStorage token) already binds proxy URLs to a session; **[rec]** require it for non-GET, and add a lightweight HEAD-first probe for >50 MB responses.

### **[rec] Priority order for the next pass**
1. Second-service shell split (kills the whole same-origin escape class).
2. `frame-ancestors 'none'` on shell routes + Brotli.
3. Daily byte-shed counter.
4. Per-session sticky Tor/WARP egress behind an explicit operator flag.
