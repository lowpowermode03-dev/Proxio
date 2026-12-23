# Proxio on Wasmer Edge

Proxio can run on [Wasmer Edge](https://wasmer.io/edge) as a normal
Node.js HTTP app: `app.yaml` declares the app, `wasmer deploy` builds
and publishes it, and Wasmer forwards HTTP traffic to `npm start`
(`node server.js`) on the port from `$PORT`. No `wasmer.toml`, no
build step, and no code changes are needed — the same codebase that
runs locally and in Docker also runs here.

## Compatibility assessment (read this first)

Wasmer Edge Node.js support is **beta**, powered by
[Edge.js](https://wasmer.io/posts/edgejs-safe-nodejs-using-wasm-sandbox)
on QuickJS. As of this writing:

- **Node 24.x only**, QuickJS only (V8 still in testing). Proxio
  works on Node 22 locally, so `package.json` declares `>=22`; Node 24
  satisfies it. Proxio does not use `node:cluster`, which is the one
  Node module Wasmer flags as unavailable.
- **DNS and TLS are well covered.** Edge.js reports `node:dns` 18/18,
  `node:tls` 195/195 and `node:crypto` 150/150 in its Node test-suite
  run, which is a good basis for Proxio's SSRF-validated DNS lookups
  and upstream HTTPS. This still needs an on-platform test (see
  [Verify](#verify)).
- **The cookie jar is in-memory and per-instance.** Wasmer instances
  are stateless/ephemeral: they are spun up on demand and shut down
  when idle. Proxio's server-side cookies therefore survive only while
  an instance stays warm and is not rescaled. `app.yaml` pins a single
  region to keep traffic on one set of instances, which helps, but do
  not treat Wasmer as a session-persistent host. A long-lived Node
  host (Render, Fly.io, VPS, Docker) is still the best fit for
  logins and sessions.
- **WebSockets are unproven on Wasmer.** The Wasmer gateway supports
  WebSocket upgrades, and Proxio attaches its upgrade handler to the
  HTTP server, but this has not been verified on Wasmer Edge. Test it
  after deploying (see [Verify](#verify)); sites that rely on
  proxied WebSockets may fail until this is confirmed.
- **QuickJS is an interpreter, not a JIT.** HTML/CSS rewriting is
  CPU-bound, so expect noticeably slower responses than native Node,
  especially on cold starts. Functionally the same; just slower.

In short: HTTP browsing, rewriting, downloads, and the download-as-zip
feature should work; sessions and WebSockets are best-effort on
Wasmer. Verify before relying on them.

## Prerequisites

1. Install the Wasmer CLI:

   ```bash
   curl -fsSL https://wasmer.io/install | sh
   ```

2. Authenticate (opens a browser sign-in):

   ```bash
   wasmer login
   ```

3. Install dependencies and smoke-test locally:

   ```bash
   npm install
   npm start          # http://localhost:3000
   curl http://localhost:3000/api/health   # -> {"ok":true,...}
   ```

## Configure

Nothing to edit. `app.yaml` deliberately has **no `owner` field** —
`wasmer deploy` uses the account from `wasmer login` and asks once,
defaulting to your username (press Enter to accept). The deploy
wrapper (`scripts/deploy-wasmer.sh`) strips any `owner`/`app_id`
lines the CLI appends, so the committed manifest stays account-free.

Optional hardening: set `PROXIO_ACCESS_TOKEN` in the Wasmer dashboard
under your app's environment variables so the proxy requires the
token. Never put it in `app.yaml` — that file is committed to git.
Leave `PORT` unset; Wasmer injects it.

## Deploy

```bash
npm run deploy:wasmer
# equivalent: wasmer deploy --build-remote --no-persist-id
```

`--build-remote` builds the Node app on Wasmer's builders instead of
on your machine, so you do not need a local Node build toolchain for
the deploy itself. Wasmer prints the live URL (a `*.wasmer.app`
subdomain) when the deployment finishes. The health check in
`app.yaml` (`GET /api/health`, expecting `"ok":true`) gates the
deployment becoming healthy.

Sign-in note: Wasmer Edge IPs are datacenter IPs, and sites like
Google commonly challenge sign-ins from them (CAPTCHA, "browser may
not be secure"). Proxio forwards your real browser User-Agent and
keeps cookies server-side per domain, which helps, but it cannot
defeat those anti-abuse checks — see the Limitations section of the
README.

## Verify

After the first deploy, check each of these before trusting the
deployment:

1. `https://<your-app>.wasmer.app/` loads the Proxio UI.
2. `https://<your-app>.wasmer.app/api/health` returns `{"ok":true,...}`.
3. Browse a friendly, proxy-friendly site (e.g. `https://example.com`)
   through the proxy — the page renders through `/proxy`.
4. Open a site that sets cookies and reload it: the login state should
   persist while the instance stays warm, and may reset after idle
   shutdown or rescaling (expected, see above).
5. Try a WebSocket-backed site. If the proxied connection never opens,
   that is the known unverified limitation, not a misconfiguration.

Run the local test suite before every deploy: `npm test`.

## Troubleshooting

- **`wasmer deploy` says the owner/namespace is invalid** — `owner`
  in `app.yaml` must match your Wasmer username exactly.
- **Health check fails / deployment goes unhealthy** — hit
  `/api/health` directly; a 5xx means the process crashed on start.
  Check the deploy/build logs in the dashboard.
- **Cookies or logins keep disappearing** — expected on ephemeral
  instances. Keep the single-region pin, and prefer a long-lived
  Node host if persistent sessions matter.
- **Cold starts are slow** — expected with QuickJS + on-demand
  provisioning. Subsequent requests are faster.

## What is not Wasmer-specific

`app.yaml` and this guide are the only Wasmer artifacts. The server,
proxy, rewriter, and UI are unchanged, so local runs, Docker, and
Vercel (`api/index.js`) keep working exactly as before.
