'use strict';

// No ALLOW_PRIVATE here: these tests assert the production behaviour.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { isBlockedIP, resolveAndValidate, validateTargetUrl, ProxyError } = require('../src/ssrf');

describe('ssrf IP ranges', () => {
  it('blocks documentation, Teredo and 6to4 ranges', () => {
    for (const ip of ['192.0.2.1', '198.51.100.1', '203.0.113.1', '192.31.196.1', '192.175.48.1']) {
      assert.equal(isBlockedIP(ip), true, ip);
    }
    assert.equal(isBlockedIP('2001:db8::1'), true);
    assert.equal(isBlockedIP('2002:a9fe:a9fe::1'), true);
    assert.equal(isBlockedIP('2001::1'), true); // Teredo, compressed
    assert.equal(isBlockedIP('2001:0000::1'), true); // Teredo, expanded
    assert.equal(isBlockedIP('2606:4700:4700::1111'), false);
    assert.equal(isBlockedIP('93.184.216.34'), false);
    assert.equal(isBlockedIP('::ffff:127.0.0.1'), true); // mapped loopback
    assert.equal(isBlockedIP('::ffff:93.184.216.34'), false); // mapped public
  });

  it('resolves public IP literals and rejects private ones', async () => {
    const ok = await resolveAndValidate('93.184.216.34');
    assert.deepEqual(ok, [{ address: '93.184.216.34', family: 4 }]);
    await assert.rejects(() => resolveAndValidate('127.0.0.1'), (e) => e instanceof ProxyError && e.status === 403);
    await assert.rejects(() => resolveAndValidate('169.254.169.254'), (e) => e instanceof ProxyError && e.status === 403);
    await assert.rejects(() => resolveAndValidate('::ffff:127.0.0.1'), (e) => e instanceof ProxyError && e.status === 403);
  });
});

describe('self-proxy guard', () => {
  it('blocks the exact Proxio-X origin but allows another port on the same host', () => {
    assert.throws(
      () => validateTargetUrl('http://127.0.0.1:3000/', { selfOrigin: 'http://127.0.0.1:3000', allowPrivate: true }),
      /cannot proxy itself/,
    );
    assert.doesNotThrow(() =>
      validateTargetUrl('http://127.0.0.1:8080/', { selfOrigin: 'http://127.0.0.1:3000', allowPrivate: true }),
    );
    assert.throws(
      () => validateTargetUrl('https://proxio-x.app/x', { selfOrigin: 'https://proxio-x.app' }),
      /cannot proxy itself/,
    );
  });
});
