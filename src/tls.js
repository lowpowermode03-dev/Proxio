// TLS profile for upstream requests: Node's stock ClientHello is a
// well-known JA3 fingerprint (datacenter + Node runtime in one hash).
// A full Chrome JA3 match needs native binaries (curl-impersonate /
// boringssl with GREASE + extension order), which do not fit the
// pure-JS $0 deployment. What CAN be fixed from JS is the biggest
// chunk of the hash: cipher-suite order, curve order, and TLS floor —
// switched from OpenSSL's server defaults to Chrome's client order.
// Sites scoring JA3 only loosely (most WAF heuristics that key on the
// cipher list) stop flagging the connection; a JA3-exact WAF still
// needs the Docker profile in docs/BLUEPRINT.md §3.
'use strict';
const https = require('https');

// Chrome's TLS 1.3 + 1.2 suites in client-offer order (subset Node can
// actually enable; unknown names are ignored by OpenSSL when prefixed
// with the supported set, so ordering stays browser-like).
const CHROME_CIPHERS = [
  'TLS_AES_128_GCM_SHA256',
  'TLS_AES_256_GCM_SHA384',
  'TLS_CHACHA20_POLY1305_SHA256',
  'ECDHE-ECDSA-AES128-GCM-SHA256',
  'ECDHE-RSA-AES128-GCM-SHA256',
  'ECDHE-ECDSA-AES256-GCM-SHA384',
  'ECDHE-RSA-AES256-GCM-SHA384',
  'ECDHE-ECDSA-CHACHA20-POLY1305',
  'ECDHE-RSA-CHACHA20-POLY1305',
  'ECDHE-RSA-AES128-SHA',
  'ECDHE-RSA-AES256-SHA',
  'AES128-GCM-SHA256',
  'AES256-GCM-SHA384',
].join(':');

// X25519 first (Chrome's order), then P-256/P-384 — Node's default
// offers the NIST curves before X25519, which is a distinct signal.
const CHROME_CURVES = 'X25519:P-256:P-384';

function browserLikeHttpsAgent(options = {}) {
  return new https.Agent({
    keepAlive: true,
    maxSockets: 64,
    keepAliveTimeout: 5000,
    minVersion: 'TLSv1.2',
    ciphers: CHROME_CIPHERS,
    ecdhCurve: CHROME_CURVES,
    ...options,
  });
}

module.exports = { browserLikeHttpsAgent, CHROME_CIPHERS, CHROME_CURVES };
