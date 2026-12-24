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

## 2. Keep it awake (your existing Cloudflare Worker)

Cloudflare Workers have no persistent loop, so the keep-alive needs a
**Cron Trigger** (scheduled event), not `setInterval`. Point your
existing Worker at:

- **Cron trigger:** `*/10 * * * *` (every 10 minutes — Render spins
  down after ~15 minutes of inactivity)
- **Ping target:** `https://<your-render-host>/api/health`

A `scheduled` handler that does `fetch(env.HEALTH_URL)` (or the URL
directly) is enough. Test manually by visiting the Worker's URL or
checking its logs after a trigger fires.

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
