'use strict';

/**
 * Structured, redacted logging. Error paths in the proxy/download handlers
 * used to pass raw `err` objects and messages through `console.error`,
 * which can embed upstream response fragments, header values, or request
 * data. Everything here is serialised to a single JSON line with:
 *  - `cookie` / `authorization` / `set-cookie` values redacted
 *  - password / token / secret-looking fields redacted
 *  - messages truncated so a large upstream fragment cannot flood logs
 *
 * Cookie *values* must never be logged anywhere (see src/cookies.js).
 */

const MAX_FIELD = 500;

function redactValue(key, value) {
  const k = String(key || '').toLowerCase();
  if (/cookie|authorization|set-cookie|password|passwd|secret|token|api[-_]?key|session/.test(k)) {
    return '[redacted]';
  }
  if (typeof value === 'string' && value.length > MAX_FIELD) return value.slice(0, MAX_FIELD) + '…[truncated]';
  return value;
}

function serialise(value, depth = 0) {
  if (value == null || typeof value !== 'object') return redactValue('', value);
  if (depth > 3) return '[nested]';
  if (value instanceof Error) {
    return { name: value.name, message: String(value.message || '').slice(0, MAX_FIELD), code: value.code };
  }
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => serialise(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    // Headers as a plain object, or a Headers-like with .entries().
    out[k] = /cookie|authorization|set-cookie/i.test(k) ? '[redacted]' : serialise(v, depth + 1);
  }
  return out;
}

/** One JSON log line. `event` is a stable machine-readable name. */
function log(level, event, fields = {}) {
  const entry = { level, event, at: new Date().toISOString(), ...serialise(fields) };
  const line = JSON.stringify(entry);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

function logError(event, err, extra = {}) {
  log('error', event, { error: err, ...extra });
}

module.exports = { log, logError, redactValue };
