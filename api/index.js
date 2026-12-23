'use strict';
// Vercel serverless entry point (HTTP browsing only — no WebSocket upgrades,
// in-memory cookie jar resets between invocations). Prefer a Node host.
// server.js exports the Express app instance by default (plus createApp).
const server = require('../server');
const app = typeof server === 'function' ? server : server.createApp();
module.exports = app;
