'use strict';

// Persistence for the cookie jar: SQLite write-through across
// "restarts" (new CookieJar on the same file), plus the memory default.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CookieJar } = require('../src/cookies');

function tmpDb() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'proxio-x-cookies-')), 'cookies.db');
}

describe('CookieJar persistence', () => {
  it('memory store (default) does not survive a new jar', () => {
    const jar1 = new CookieJar();
    jar1.setFromHeaders('s1', 'example.com', '/', ['sid=abc; Path=/; Max-Age=3600']);
    assert.equal(jar1.getHeader('s1', 'example.com', '/'), 'sid=abc');
    const jar2 = new CookieJar();
    assert.equal(jar2.getHeader('s1', 'example.com', '/'), undefined);
  });

  it('sqlite store survives a new jar on the same file', () => {
    const file = tmpDb();
    const jar1 = new CookieJar({ store: 'sqlite', path: file });
    jar1.setFromHeaders('s1', 'example.com', '/', [
      'sid=abc; Path=/; Max-Age=3600',
      'pref=dark; Domain=.example.com; Path=/; Max-Age=3600',
    ]);
    assert.ok(fs.existsSync(file));

    const jar2 = new CookieJar({ store: 'sqlite', path: file });
    assert.equal(jar2.getHeader('s1', 'example.com', '/'), 'sid=abc; pref=dark');
    // Domain cookie reaches subdomains after reload too.
    assert.equal(jar2.getHeader('s1', 'sub.example.com', '/'), 'pref=dark');
  });

  it('sqlite store drops expired cookies on load', () => {
    const file = tmpDb();
    const jar1 = new CookieJar({ store: 'sqlite', path: file });
    jar1.setFromHeaders('s1', 'example.com', '/', [
      'gone=1; Path=/; Max-Age=1', // expires almost immediately
      'keep=2; Path=/; Max-Age=3600',
    ]);
    const jar2 = new CookieJar({ store: 'sqlite', path: file });
    assert.deepEqual(
      new Set(jar2.getHeader('s1', 'example.com', '/').split('; ')),
      new Set(['gone=1', 'keep=2']),
    );
    // After expiry, the loaded copy must not resurrect the cookie.
    jar1.setFromHeaders('s1', 'example.com', '/', ['gone=1; Path=/; Max-Age=0']);
    const jar3 = new CookieJar({ store: 'sqlite', path: file });
    assert.equal(jar3.getHeader('s1', 'example.com', '/'), 'keep=2');
  });

  it('clearSession removes persisted cookies', () => {
    const file = tmpDb();
    const jar1 = new CookieJar({ store: 'sqlite', path: file });
    jar1.setFromHeaders('s1', 'example.com', '/', ['sid=abc; Path=/; Max-Age=3600']);
    jar1.clearSession('s1');
    const jar2 = new CookieJar({ store: 'sqlite', path: file });
    assert.equal(jar2.getHeader('s1', 'example.com', '/'), undefined);
  });

  it('unknown store names fall back to memory', () => {
    const jar = new CookieJar({ store: 'nope' });
    assert.equal(jar.store, 'memory');
  });
});
