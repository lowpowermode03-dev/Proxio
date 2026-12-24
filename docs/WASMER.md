# Proxio-X on Wasmer Edge — deploy from the website only

This is the **no-CLI** path: no `wasmer` install, no `wasmer login`,
no owner/username to type anywhere. Everything happens in the
Wasmer dashboard, and every future merge to `main` redeploys
automatically.

## Deploy (website only)

1. Sign in at <https://wasmer.io> (browser sign-in only).
2. **Merge the open PR into `main` first** — the dashboard deploys
   from the `main` branch, so `main` must contain the latest code.
3. Go to <https://wasmer.io/new> and choose **Deploy / Import from
   GitHub**.
4. Authorize the Wasmer GitHub app and grant it access to this
   repository (granting just this repo is enough).
5. Pick `lowpowermode03-dev/Proxio` and set the production branch to
   **`main`**.
6. Leave the build settings empty. Wasmer reads `app.yaml` from the
   repo (app name `proxio-x`, a single pinned region, and an
   `/api/health` health check) and detects Node from `package.json`
   (`npm start`). There is no `owner` field to fill in — the app is
   created under your signed-in account.
7. Click **Deploy**. You get `https://proxio-x.wasmer.app`, or
   `https://proxio-x-<your-username>.wasmer.app` if the plain name is
   taken by someone else.

After that, merging a PR into `main` redeploys automatically. No
tokens, no local commands, nothing to configure in git.

> Fallback: if the dashboard only offers "connect Git to an existing
> app" instead of creating one from a repo, a one-time CLI deploy
> (`npm run deploy:wasmer`) is needed first, then connect Git in the
> app's Settings. The create-from-repo path above should work for a
> fresh app and needs no CLI.

## Deploy from an iPhone (Safari)

Everything above is browser-based, so it works on iPhone — no PC and
no CLI needed.

1. Open **Safari** and go to <https://wasmer.io>. Sign in with your
   browser account.
2. Go to <https://wasmer.io/new> → **Deploy / Import from GitHub**.
3. Authorize the Wasmer GitHub app and grant access to this
   repository. If the GitHub authorization opens in a pop-up that
   gets blocked, enable pop-ups for wasmer.io in
   Settings → Safari → Allow Pop-ups, or tap the "Request Desktop
   Website" option in the share sheet and retry.
4. Pick `lowpowermode03-dev/Proxio`, production branch **`main`**.
   Leave build settings empty (as on PC).
5. Tap **Deploy** and wait for the build to finish. If `proxio-x` is
   already taken by an earlier deployment, you'll get
   `proxio-x-<your-username>.wasmer.app` instead — that's fine.

Then run the [Verify](#verify) steps: `/api/health` should return
`{"ok":true,...}`, and the DevTools WS filter should show `101`
for `/proxy-ws` connections.

## Compatibility assessment (read this first)

Wasmer Edge Node.js support is **beta**, powered by
[Edge.js](https://wasmer.io/posts/edgejs-safe-nodejs-using-wasm-sandbox)
on QuickJS. As of this writing:

- **Node 24.x only**, QuickJS only (V8 still in testing). Proxio-X
  works on Node 22 locally, so `package.json` declares `>=22`; Node 24
  satisfies it. Proxio-X does not use `node:cluster`, which is the one
  Node module Wasmer flags as unavailable.
- **DNS and TLS are well covered.** Edge.js reports `node:dns` 18/18,
  `node:tls` 195/195 and `node:crypto` 150/150 in its Node test-suite
  run, which is a good basis for Proxio-X's SSRF-validated DNS lookups
  and upstream HTTPS. This still needs an on-platform test (see
  [Verify](#verify)).
- **The cookie jar is in-memory and per-instance.** Wasmer instances
  are stateless/ephemeral: they are spun up on demand and shut down
  when idle. Proxio-X's server-side cookies therefore survive only
  while an instance stays warm and is not rescaled. `app.yaml` pins a
  single region to keep traffic on one set of instances, which
  helps, but do not treat Wasmer as a session-persistent host. A
  long-lived Node host (Render, Fly.io, VPS, Docker) is still the
  best fit for logins and sessions.
- **WebSockets require Proxy mode, not WCGI.** Wasmer Edge has two
  deployment modes: *Proxy* mode runs a persistent server listening
  on a port and forwards traffic (including HTTP/1.1 `Upgrade`
  requests) to the running instance, while *WCGI* mode starts a fresh
  instance per request and cannot carry upgrades. Node apps run via
  `npm start` listening on `$PORT` — the persistent model — and this
  repo has no `wasmer.toml`/WCGI runner, so the deployment is not in
  WCGI mode. Proxio-X attaches its `/proxy-ws` upgrade handler to the
  HTTP server, so WebSockets should work while an instance is warm;
  verify with the [Verify](#verify) steps. If they fail, first
  confirm the app is still running as a persistent server and not
  behind a WCGI runner.
- **QuickJS is an interpreter, not a JIT.** HTML/CSS rewriting is
  CPU-bound, so expect noticeably slower responses than native Node,
  especially on cold starts. Functionally the same; just slower.

In short: HTTP browsing, rewriting, downloads, and the download-as-zip
feature should work; sessions and WebSockets are best-effort on
Wasmer. Verify before relying on them.

Sign-in note: Wasmer Edge IPs are datacenter IPs, and sites like
Google commonly challenge sign-ins from them (CAPTCHA, "browser may
not be secure"). Proxio-X forwards your real browser User-Agent and
keeps cookies server-side per domain, which helps, but it cannot
defeat those anti-abuse checks — see the Limitations section of the
README.

## Verify

After the first deploy, check each of these before trusting the
deployment:

1. `https://<your-app>.wasmer.app/` loads the Proxio-X UI.
2. `https://<your-app>.wasmer.app/api/health` returns `{"ok":true,...}`.
3. Browse a friendly, proxy-friendly site (e.g. `https://example.com`)
   through the proxy — the page renders through `/proxy`.
4. Open a site that sets cookies and reload it: the login state should
   persist while the instance stays warm, and may reset after idle
   shutdown or rescaling (expected, see above).
5. Try a WebSocket-backed site (e.g. bloxd.io). In DevTools →
   Network → WS filter, the `/proxy-ws` entries should show status
   **101** and stay open. If they fail immediately, confirm the app
   is running as a persistent server (Proxy mode) and not behind a
   WCGI runner — see the WebSockets note above.
   **On iPhone there is no DevTools**, so instead open
   `https://<your-app>.wasmer.app/ws-test` and tap **Run proxy
   test**: it opens a WebSocket through `/proxy-ws` to a public
   echo server and prints the result on the page. **OPEN** +
   **ECHO OK** means upgrades work; **ERROR during handshake** /
   **TIMEOUT** means they don't. Use **Run direct control** to
   confirm the echo server itself is reachable.

Run the local test suite before merging: `npm test`.

## Troubleshooting

- **Deploy button / import not found** — use the **Deploy / Import
  from GitHub** entry at <https://wasmer.io/new>, not "New App"
  blank templates.
- **The build shows the wrong files or no Node detection** — make
  sure the production branch is `main` and that `main` actually
  contains `package.json` and `app.yaml` (i.e. the PR was merged).
- **Health check failing / deployment goes unhealthy** — hit
  `/api/health` directly; a 5xx means the process crashed on start.
  Check the build/deploy logs in the dashboard.
- **Cookies or logins keep disappearing** — expected on ephemeral
  instances. Keep the single-region pin, and prefer a long-lived
  Node host if persistent sessions matter.
- **Cold starts are slow** — expected with QuickJS + on-demand
  provisioning. Subsequent requests are faster.

## What is not Wasmer-specific

`app.yaml` and this guide are the only Wasmer artifacts. The server,
proxy, rewriter, and UI are unchanged, so local runs, Docker, and
Vercel (`api/index.js`) keep working exactly as before.
