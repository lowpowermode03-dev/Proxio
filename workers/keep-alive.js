// Proxio-X keep-alive Worker (Cloudflare).
//
// Render free web services spin down after ~15 minutes without inbound
// HTTP traffic. This Worker pings the Render health endpoint on a
// cron trigger (every 10 minutes) so the service stays awake.
//
// Deploy from the Cloudflare dashboard (no CLI needed):
//   1. Workers & Pages -> Create -> Worker -> name it (e.g. proxio-x-keepalive)
//   2. Edit code -> paste this file -> Deploy
//   3. Settings -> Triggers -> Cron Triggers -> Add trigger:  */10 * * * *
//   4. Settings -> Variables -> add HEALTH_URL = https://<your-render-host>/api/health
//
// Visiting the Worker's URL manually pings once (handy for testing).
// Keep the cron interval at 10 minutes or less; Render spins down
// after ~15 minutes of inactivity.

export default {
  async scheduled(event, env, ctx) {
    const url = env.HEALTH_URL || 'https://proxio-x.onrender.com/api/health';
    ctx.waitUntil(fetch(url).catch(() => {}));
  },

  async fetch(request, env) {
    const url = env.HEALTH_URL || 'https://proxio-x.onrender.com/api/health';
    try {
      const res = await fetch(url);
      return new Response(`Pinged ${url} -> HTTP ${res.status}`);
    } catch (err) {
      return new Response(`Ping failed: ${err.message}`, { status: 502 });
    }
  },
};
