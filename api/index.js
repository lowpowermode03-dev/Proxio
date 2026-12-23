'use strict';
// Vercel serverless entry point (HTTP browsing only — no WebSocket upgrades,
// in-memory cookie jar resets between invocations). Prefer a Node host.
const { createApp } = require('../server');
const app = createApp();
module.exports = app;
