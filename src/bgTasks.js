'use strict';

/* Background tasks — server-side jobs that keep running even when
   the Proxio-X page (or browser tab) is closed:
     - "ws"   : a persistent WebSocket connection to a target. Messages
                are buffered (ring buffer) so an attaching client can
                replay what it missed. Reconnects with backoff until
                the task is stopped.
     - "ping" : periodic HTTP keep-alive / uptime checks.
   The client only attaches to view / send; the upstream connection
   is owned by the server and survives client disconnects. */

const crypto = require('node:crypto');
const { ProxyError, validateTargetUrl, resolveAndValidate } = require('./ssrf');

const MAX_MESSAGES = 300;
const MAX_BACKOFF_MS = 30_000;

class TaskManager {
  constructor() {
    /** @type {Map<string, object>} */
    this.tasks = new Map();
  }

  async create(input = {}, opts = {}) {
    const type = input.type === 'ws' ? 'ws' : 'ping';
    const rawUrl = String(input.url || '').trim();
    if (!rawUrl) throw new ProxyError('A task URL is required.', 400);
    const name = String(input.name || '').trim().slice(0, 64);
    const intervalMs = Math.min(600_000, Math.max(10_000, Number(input.intervalMs) || 60_000));
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new ProxyError('That is not a valid URL.', 400);
    }
    if (type === 'ws') {
      if (url.protocol !== 'ws:' && url.protocol !== 'wss:') {
        throw new ProxyError('WebSocket tasks need a ws:// or wss:// URL.', 400);
      }
    } else {
      // Reuse the proxy's http/https validation (credentials, blocked hosts).
      url = validateTargetUrl(rawUrl, { allowPrivate: Boolean(opts.skipDns) });
    }
    // SSRF guard for both types: refuse hosts resolving to private /
    // reserved addresses. (skipDns is a test-only escape hatch.)
    if (!opts.skipDns) {
      try {
        await resolveAndValidate(url.hostname);
      } catch (e) {
        throw e instanceof ProxyError ? e : new ProxyError(e.message || 'Host blocked by SSRF protection.', 403);
      }
    }
    // Dedupe: one task per type+URL. Re-creating revives a stopped one.
    for (const t of this.tasks.values()) {
      if (t.type === type && t.url === url.toString()) {
        if (t.status === 'stopped') this.start(t);
        return t;
      }
    }
    const task = {
      id: crypto.randomUUID(),
      type,
      url: url.toString(),
      name: name || url.hostname,
      intervalMs,
      status: 'connecting',
      createdAt: Date.now(),
      lastSeen: null,
      lastError: null,
      seq: 0,
      messages: [],
      skipDns: Boolean(opts.skipDns),
      // runtime state (never serialised)
      ws: null,
      timer: null,
      reconnectTimer: null,
      backoff: 1_000,
      stopping: false,
    };
    this.tasks.set(task.id, task);
    this.start(task);
    return task;
  }

  start(task) {
    task.stopping = false;
    task.status = 'connecting';
    if (task.type === 'ws') this.connectWs(task);
    else this.ping(task);
  }

  async connectWs(task) {
    if (task.stopping) return;
    if (typeof WebSocket === 'undefined') {
      task.status = 'unsupported';
      task.lastError = 'This server runtime has no WebSocket client.';
      return;
    }
    let ws;
    try {
      ws = new WebSocket(task.url);
    } catch (e) {
      task.status = 'offline';
      task.lastError = e.message || 'Could not open WebSocket.';
      this.scheduleReconnect(task);
      return;
    }
    task.ws = ws;
    ws.addEventListener('open', () => {
      if (task.stopping) { try { ws.close(); } catch {} return; }
      task.status = 'online';
      task.lastSeen = Date.now();
      task.lastError = null;
      task.backoff = 1_000;
    });
    ws.addEventListener('message', (ev) => {
      const data = typeof ev.data === 'string' ? ev.data : String(ev.data);
      this.push(task, 'in', data);
      task.lastSeen = Date.now();
    });
    ws.addEventListener('error', () => {
      // 'close' follows an error in practice; handled there.
    });
    ws.addEventListener('close', () => {
      if (task.stopping) return;
      task.status = 'reconnecting';
      this.scheduleReconnect(task);
    });
  }

  scheduleReconnect(task) {
    if (task.stopping || task.reconnectTimer) return;
    const wait = task.backoff;
    task.backoff = Math.min(MAX_BACKOFF_MS, task.backoff * 2);
    task.reconnectTimer = setTimeout(() => {
      task.reconnectTimer = null;
      if (!task.stopping) this.connectWs(task);
    }, wait);
    task.reconnectTimer.unref?.();
  }

  async ping(task) {
    if (task.stopping) return;
    const started = Date.now();
    try {
      const res = await fetch(task.url, {
        method: 'GET',
        signal: AbortSignal.timeout(10_000),
        headers: { 'User-Agent': 'Proxio-X background task' },
      });
      const ms = Date.now() - started;
      task.status = 'online';
      task.lastSeen = Date.now();
      task.lastError = null;
      this.push(task, 'sys', `HTTP ${res.status} · ${ms} ms`);
    } catch (e) {
      task.status = 'offline';
      task.lastError = e.message || 'Ping failed.';
      this.push(task, 'sys', `Ping failed: ${task.lastError}`);
    }
    if (!task.stopping) {
      task.timer = setTimeout(() => this.ping(task), task.intervalMs);
      task.timer.unref?.();
    }
  }

  push(task, dir, data) {
    task.seq += 1;
    task.messages.push({ seq: task.seq, at: Date.now(), dir, data: String(data).slice(0, 4_000) });
    if (task.messages.length > MAX_MESSAGES) task.messages.splice(0, task.messages.length - MAX_MESSAGES);
  }

  list() {
    return [...this.tasks.values()].map((t) => this.publicView(t));
  }

  publicView(t) {
    return {
      id: t.id, type: t.type, url: t.url, name: t.name, intervalMs: t.intervalMs,
      status: t.status, createdAt: t.createdAt, lastSeen: t.lastSeen,
      lastError: t.lastError, messageCount: t.messages.length,
    };
  }

  get(id) {
    return this.tasks.get(id) || null;
  }

  messages(id, since = 0) {
    const t = this.tasks.get(id);
    if (!t) return null;
    return t.messages.filter((m) => m.seq > Number(since || 0));
  }

  send(id, data) {
    const t = this.tasks.get(id);
    if (!t) throw new ProxyError('Background task not found.', 404);
    if (t.type !== 'ws') throw new ProxyError('Only WebSocket tasks accept messages.', 400);
    if (!t.ws || t.ws.readyState !== WebSocket.OPEN) {
      throw new ProxyError('Task is not connected right now.', 409);
    }
    t.ws.send(String(data));
    this.push(t, 'out', String(data));
    t.lastSeen = Date.now();
    return true;
  }

  stop(id) {
    const t = this.tasks.get(id);
    if (!t) return false;
    t.stopping = true;
    clearTimeout(t.timer);
    clearTimeout(t.reconnectTimer);
    try { t.ws?.close(); } catch {}
    this.tasks.delete(id);
    return true;
  }

  stopAll() {
    for (const id of [...this.tasks.keys()]) this.stop(id);
  }
}

const manager = new TaskManager();

/* ── Express handlers ── */
function listTasks(req, res) {
  res.json({ tasks: manager.list() });
}

async function createTask(req, res) {
  try {
    const task = await manager.create(req.body || {});
    res.status(201).json({ task: manager.publicView(task) });
  } catch (e) {
    if (e instanceof ProxyError) return res.status(e.status || 400).json({ error: e.message });
    res.status(500).json({ error: 'Could not start background task.' });
  }
}

function deleteTask(req, res) {
  if (!manager.stop(req.params.id)) return res.status(404).json({ error: 'Background task not found.' });
  res.status(204).end();
}

function taskMessages(req, res) {
  const msgs = manager.messages(req.params.id, req.query.since);
  if (!msgs) return res.status(404).json({ error: 'Background task not found.' });
  res.json({ messages: msgs });
}

function sendTaskMessage(req, res) {
  try {
    manager.send(req.params.id, req.body?.data ?? '');
    res.json({ ok: true });
  } catch (e) {
    if (e instanceof ProxyError) return res.status(e.status || 400).json({ error: e.message });
    res.status(500).json({ error: 'Could not send message.' });
  }
}

module.exports = {
  TaskManager,
  manager,
  listTasks,
  createTask,
  deleteTask,
  taskMessages,
  sendTaskMessage,
};
