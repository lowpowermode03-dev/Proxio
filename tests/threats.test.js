'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  isTrackerDomain,
  isExecutableDownload,
  scoreUrlRisk,
  isBlockedDomain,
} = require('../src/threats');

describe('isTrackerDomain', () => {
  it('matches known ad/analytics hosts and subdomains', () => {
    assert.equal(isTrackerDomain('doubleclick.net'), true);
    assert.equal(isTrackerDomain('www.google-analytics.com'), true);
    assert.equal(isTrackerDomain('ads.pubmatic.com'), true);
    assert.equal(isTrackerDomain('pagead2.googlesyndication.com'), true);
  });
  it('does not match look-alike or unrelated hosts', () => {
    assert.equal(isTrackerDomain('example.com'), false);
    assert.equal(isTrackerDomain('notdoubleclick.net'), false);
    assert.equal(isTrackerDomain('google.com'), false);
    assert.equal(isTrackerDomain(''), false);
    assert.equal(isTrackerDomain(null), false);
  });
});

describe('isExecutableDownload', () => {
  it('flags executables and installers', () => {
    for (const u of [
      'https://example.com/setup.exe',
      'https://example.com/app.msi?dl=1',
      'https://cdn.example.net/game.apk',
      'https://example.com/script.bat',
      'https://example.com/payload.jar',
      'https://example.com/install.dmg',
    ]) assert.equal(isExecutableDownload(u), true, u);
  });
  it('leaves web assets alone', () => {
    for (const u of [
      'https://example.com/app.js',
      'https://example.com/main.css',
      'https://example.com/page.html',
      'https://example.com/image.png',
      'https://example.com/archive.zip',
      'https://example.com/download?file=setup.exe', // extension in query, not path
    ]) assert.equal(isExecutableDownload(u), false, u);
  });
});

describe('scoreUrlRisk', () => {
  it('rates a normal HTTPS site as safe', () => {
    const r = scoreUrlRisk('https://en.wikipedia.org/wiki/Web_proxy');
    assert.equal(r.level, 'safe');
    assert.equal(r.score, 0);
  });
  it('flags IP-literal hosts and punycode', () => {
    assert.equal(scoreUrlRisk('http://192.168.1.1:8080/').level, 'danger');
    assert.match(scoreUrlRisk('http://192.168.1.1/').reasons.join(' '), /IP address/);
    assert.equal(scoreUrlRisk('https://xn--paypa1-4ce.com/login').level, 'danger');
  });
  it('flags credential-harvest paths', () => {
    const r = scoreUrlRisk('https://example.com/login-verify-secure-account');
    assert.equal(r.level, 'caution');
    assert.match(r.reasons.join(' '), /Credential-harvest/);
  });
  it('tolerates bad input', () => {
    assert.equal(scoreUrlRisk('not a url').level, 'safe');
    assert.equal(scoreUrlRisk('').level, 'safe');
  });
});

describe('isBlockedDomain', () => {
  it('matches exact hosts and subdomains', () => {
    const entries = ['ads.example.com', '*.spam.example'];
    assert.equal(isBlockedDomain('ads.example.com', entries), true);
    assert.equal(isBlockedDomain('sub.ads.example.com', entries), true);
    assert.equal(isBlockedDomain('x.spam.example', entries), true);
    assert.equal(isBlockedDomain('spam.example', entries), false); // wildcard needs a subdomain
    assert.equal(isBlockedDomain('good.example.com', entries), false);
  });
  it('handles empty inputs', () => {
    assert.equal(isBlockedDomain('example.com', []), false);
    assert.equal(isBlockedDomain('example.com', null), false);
    assert.equal(isBlockedDomain('', ['example.com']), false);
  });
});
