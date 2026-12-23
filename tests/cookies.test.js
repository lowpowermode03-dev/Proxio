'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { CookieJar } = require('../src/cookies');

describe('CookieJar (domain/path/secure aware)', () => {
  it('sends a Domain cookie to sibling subdomains, host-only only to its host', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'accounts.google.com', '/', ['SID=domain-cookie; Domain=.google.com; Path=/']);
    jar.setFromHeaders('s1', 'accounts.google.com', '/', ['HSID=host-cookie; Path=/']);
    const www = jar.getHeader('s1', 'www.google.com', '/', true);
    assert.match(www, /SID=domain-cookie/);
    assert.doesNotMatch(www, /HSID=/);
    const accounts = jar.getHeader('s1', 'accounts.google.com', '/', true);
    assert.match(accounts, /SID=domain-cookie/);
    assert.match(accounts, /HSID=host-cookie/);
    // A Domain cookie must not leak to an unrelated domain.
    assert.equal(jar.getHeader('s1', 'evil-google.com', '/', true), undefined);
    assert.equal(jar.getHeader('s1', 'google.com.evil.com', '/', true), undefined);
  });

  it('rejects cookies set for a foreign domain', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'example.com', '/', ['x=1; Domain=other.com; Path=/']);
    assert.equal(jar.getHeader('s1', 'other.com', '/', true), undefined);
    assert.equal(jar.getHeader('s1', 'example.com', '/', true), undefined);
  });

  it('only sends Secure cookies over https', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'example.com', '/', ['secure1=1; Path=/; Secure']);
    jar.setFromHeaders('s1', 'example.com', '/', ['plain=2; Path=/']);
    assert.match(jar.getHeader('s1', 'example.com', '/', true), /secure1=1/);
    const http = jar.getHeader('s1', 'example.com', '/', false);
    assert.doesNotMatch(http, /secure1=/);
    assert.match(http, /plain=2/);
  });

  it('matches Path with a slash boundary, not a raw prefix', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'example.com', '/app/', ['app=1; Path=/app']);
    assert.match(jar.getHeader('s1', 'example.com', '/app', false), /app=1/);
    assert.match(jar.getHeader('s1', 'example.com', '/app/page', false), /app=1/);
    assert.equal(jar.getHeader('s1', 'example.com', '/apple', false), undefined);
    assert.equal(jar.getHeader('s1', 'example.com', '/', false), undefined);
  });

  it('keeps same-name cookies distinct by path and deletes expired ones', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'example.com', '/', ['n=root; Path=/']);
    jar.setFromHeaders('s1', 'example.com', '/sub/', ['n=sub; Path=/sub']);
    assert.match(jar.getHeader('s1', 'example.com', '/', false), /n=root/);
    const sub = jar.getHeader('s1', 'example.com', '/sub/page', false);
    assert.match(sub, /n=root/);
    assert.match(sub, /n=sub/);
    // Max-Age=0 deletes the cookie with the same name+path (RFC 6265).
    jar.setFromHeaders('s1', 'example.com', '/', ['n=expired; Path=/; Max-Age=0']);
    assert.equal(jar.getHeader('s1', 'example.com', '/', false), undefined);
    assert.match(jar.getHeader('s1', 'example.com', '/sub/page', false), /n=sub/);
  });

  it('enforces __Host- and __Secure- prefix rules', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'example.com', '/', [
      '__Host-good=1; Path=/; Secure',
      '__Host-bad=2; Path=/', // missing Secure -> rejected
      '__Secure-bad=3; Path=/', // missing Secure -> rejected
      '__Secure-good=4; Path=/; Secure',
    ]);
    const header = jar.getHeader('s1', 'example.com', '/', true);
    assert.match(header, /__Host-good=1/);
    assert.match(header, /__Secure-good=4/);
    assert.doesNotMatch(header, /__Host-bad/);
    assert.doesNotMatch(header, /__Secure-bad/);
  });

  it('isolates sessions and supports clearing', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('a', 'example.com', '/', ['x=1; Path=/']);
    assert.equal(jar.getHeader('b', 'example.com', '/', false), undefined);
    jar.clearSession('a');
    assert.equal(jar.getHeader('a', 'example.com', '/', false), undefined);
  });

  it('listForHost reports metadata without values, scoped by domain', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'accounts.google.com', '/', [
      'SID=secret-value; Domain=.google.com; Path=/',
      'HSID=host-secret; Path=/',
    ]);
    jar.setFromHeaders('s1', 'example.com', '/', ['x=1; Path=/']);
    const www = jar.listForHost('s1', 'www.google.com');
    assert.equal(www.length, 1, 'only the Domain cookie applies to www');
    assert.equal(www[0].name, 'SID');
    assert.equal(www[0].domain, 'google.com');
    assert.equal(www[0].value, undefined, 'values never leak to the UI');
    const accounts = jar.listForHost('s1', 'accounts.google.com');
    assert.equal(accounts.length, 2);
    assert.deepEqual(jar.listForHost('s1', 'unrelated.test'), []);
    assert.deepEqual(jar.listForHost('no-such-session', 'example.com'), []);
  });

  it('clearForHost removes only the cookies that apply to the host', () => {
    const jar = new CookieJar();
    jar.setFromHeaders('s1', 'accounts.google.com', '/', [
      'SID=1; Domain=.google.com; Path=/',
      'HSID=2; Path=/',
    ]);
    jar.setFromHeaders('s1', 'example.com', '/', ['x=1; Path=/']);
    assert.equal(jar.clearForHost('s1', 'www.google.com'), 1);
    assert.equal(jar.listForHost('s1', 'accounts.google.com').length, 1, 'host-only cookie survives');
    assert.equal(jar.clearForHost('s1', 'accounts.google.com'), 1);
    assert.equal(jar.getHeader('s1', 'example.com', '/', false), 'x=1', 'other hosts untouched');
  });
});
