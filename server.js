'use strict';

const path = require('node:path');
const express = require('express');
const config = require('./src/config');
const { handleProxy, clearCookies, getSiteData, clearSiteData, attachWebSocket, getStats } = require('./src/proxyHandler');
const { handleDownload, startDownloadJob, downloadJobStatus, downloadJobFile } = require('./src/download');
const { proxyRateLimit } = require('./src/rateLimit');
const { listTasks, createTask, deleteTask, taskMessages, sendTaskMessage } = require('./src/bgTasks');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Trust a single reverse proxy hop (Render / Fly / Railway / nginx) so
  // req.ip and req.protocol reflect the real client.
  app.set('trust proxy', 1);

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, name: 'Proxio-X', version: '1.0.0', uptime: process.uptime() });
  });

  app.post('/api/cookies/clear', express.json({ limit: '10kb' }), clearCookies);

  // Protection counters for the privacy dashboard.
  app.get('/api/stats', (req, res) => res.json(getStats()));

  // Per-site cookie metadata / clearing for the page-info panel.
  app.get('/api/site-data', getSiteData);
  app.post('/api/site-data/clear', express.json({ limit: '10kb' }), clearSiteData);

  // Background tasks: server-side WebSocket / keep-alive jobs that keep
  // running after the Proxio-X page or browser tab is closed.
  app.get('/api/tasks', listTasks);
  app.post('/api/tasks', express.json({ limit: '10kb' }), createTask);
  app.delete('/api/tasks/:id', deleteTask);
  app.get('/api/tasks/:id/messages', taskMessages);
  app.post('/api/tasks/:id/send', express.json({ limit: '64kb' }), sendTaskMessage);

  // The proxy. Rate-limited, SSRF-guarded, server-side rewriting.
  // (Not express.json — bodies are forwarded raw in the handler.)
  app.all('/proxy', proxyRateLimit, handleProxy);

  // Download a page + its assets as a .zip (Ctrl+S style).
  app.get('/api/download', proxyRateLimit, handleDownload);
  // Async variant with progress: POST a job, poll its status, then
  // fetch the finished zip from /api/download/:id/file.
  app.post('/api/download', proxyRateLimit, express.json({ limit: '10kb' }), startDownloadJob);
  app.get('/api/download/:id', proxyRateLimit, downloadJobStatus);
  app.get('/api/download/:id/file', proxyRateLimit, downloadJobFile);

  // WebSocket self-test: opens a /proxy-ws connection to a public
  // echo server and reports the result in the page. For mobile
  // browsers (no DevTools) verifying upgrade support on the host.
  app.get('/ws-test', (req, res) => res.sendFile(path.join(__dirname, 'public', 'ws-test.html')));

  // Static Proxio-X UI (public/). Index, styles, app.js, favicon.
  app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0,
    setHeaders(res, filePath) {
      // Never serve a stale UI — the app is a small static bundle.
      if (/\.(html|js|css|svg)$/.test(filePath)) res.set('Cache-Control', 'no-cache');
      // Proxio-X's own shell only: keep it out of third-party frames and
      // prevent MIME-sniffing. /proxy responses are handled separately.
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('X-Frame-Options', 'DENY');
    },
  }));

  // Friendly 404 for unknown API routes; everything else serves the SPA.
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || req.path === '/proxy') {
      return res.status(404).json({ error: 'Not found' });
    }
    next();
  });
  app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

  // Last-resort error handler: never let a stray throw (e.g. a missing
  // static file in a serverless bundle) crash the function invocation.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('[Proxio-X] unhandled error:', err);
    if (res.headersSent) return;
    res.status(500).type('text/plain').send('Internal Proxio-X error. Please try again.');
  });

  return app;
}

function start() {
  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    // eslint-disable-next-line no-console
    console.log(`\n  ◈ PROXIO_X — Your Web. Your Freedom.\n  ➜  http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}\n`);
  });
  attachWebSocket(server);
  return server;
}

if (require.main === module) start();

// Export the app instance itself as the default export. Vercel's Express
// preset builds a serverless entry from server.js and expects
// `module.exports` to be an Express app; exporting only { createApp }
// made every invocation fail with FUNCTION_INVOCATION_FAILED.
// Named exports are kept for tests / api/index.js.
const app = createApp();
module.exports = app;
module.exports.createApp = createApp;
module.exports.start = start;
