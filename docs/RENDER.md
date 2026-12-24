# Deploy Proxio-X on Render (free tier, always-on with a keep-alive)

Proxio-X runs a persistent Node/Express server (WebSocket upgrades
need a real server, not a serverless function), so Render is a good
free fit. The catch: Render free web services **spin down after
~15 minutes without inbound HTTP traffic** and take ~30–60 seconds
to wake. A tiny Cloudflare Worker that pings the health endpoint
every 10 minutes keeps the service awake.

## 1. Deploy on Render

1. Go to https://dashboard.render.com → **New +** → **Blueprint** (or
   **Web Service** if you prefer to set fields by hand).
2. Pick this GitHub repo (`lowpowermode03-dev/Proxio`) and the `main`
   branch. Render detects `render.yaml` and pre-fills:
   build `npm install`, start `npm start`, health check `/api/health`,
   plan `free`, `NODE_ENV=production`.
3. Click **Apply / Create**. Render builds and starts the service;
   you get a URL like `https://proxio-x-xxxx.onrender.com`.
4. Verify: open `<your-url>/api/health` — it should return
   `{"ok":true,...}`.

Optional environment variables (see `.env.example`):
`PROXIO_X_ACCESS_TOKEN` (shared token gate), `PROXIO_X_ADBLOCK`,
`PROXIO_X_BLOCK_EXECUTABLES`, `PROXIO_X_BLOCKED_DOMAINS`,
`PROXIO_X_COOKIE_STORE=sqlite` (persists cookies across restarts;
`PROXIO_X_COOKIE_STORE_PATH` defaults to a local file).

> The app listens on `process.env.PORT`, which Render sets. Do not
> hard-code a port.

## 2. Keep it awake with a Cloudflare Worker

Cloudflare Workers have no persistent loop, so the keep-alive uses a
**Cron Trigger** (scheduled event), not `setInterval`. The ready-made
Worker is in `workers/keep-alive.js`.

Dashboard steps (works from a phone — no CLI, no payment method):

1. Cloudflare dashboard → **Workers & Pages** → **Create** → **Worker**.
2. Name it (e.g. `proxio-x-keepalive`) → **Deploy**.
3. **Edit code** → paste the contents of `workers/keep-alive.js` →
   **Deploy** again.
4. **Settings → Triggers → Cron Triggers → Add trigger**:
   `*/10 * * * *` (every 10 minutes).
5. **Settings → Variables and Secrets** → add
   `HEALTH_URL` = `https://<your-render-host>/api/health`
   (e.g. `https://proxio-x-xxxx.onrender.com/api/health`).
6. Test manually: visit the Worker's URL — it pings once and shows
   the HTTP status.

CLI alternative (`npx wrangler`):

```toml
# workers/wrangler.toml
name = "proxio-x-keepalive"
main = "keep-alive.js"
compatibility_date = "2024-12-01"

[vars]
HEALTH_URL = "https://proxio-x-xxxx.onrender.com/api/health"

[triggers]
crons = ["*/10 * * * *"]
```

```sh
cd workers && npx wrangler deploy
```

## Honest trade-offs

- Always-on costs ~720 instance-hours/month (24 h × 30 days).
  Render free gives **750 instance-hours/month**, so one service
  kept awake fits — with almost no headroom. Two services, or a
  second always-on instance, would exceed it.
- The ping only hits `/api/health`. If Render's health check fails
  for another reason (crash, bad deploy), the ping does not fix it —
  check the service's Logs tab.
- This is the standard keep-alive pattern for Render free, not a
  guarantee: Render may still spin down briefly during deploys or
  restarts. First request after a cold start takes ~30–60 s.
- WebSockets work on Render because it runs a persistent Node
  process (unlike Vercel/Cloudflare Pages). Verify with
  `<your-url>/ws-test` after deploying.
