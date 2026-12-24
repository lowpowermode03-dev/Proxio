'use strict';

// Threat / tracker detection for Proxio-X's built-in protection.
// Deliberately conservative: the domain lists below are well-known
// advertising / analytics / fingerprinting hosts (not a substitute
// for Google Safe Browsing), and URL "risk" scoring flags heuristic
// patterns (credential-harvest paths, punycode, IP-literal hosts)
// rather than guessing that a site is malicious. Executable file
// downloads are blocked outright — opening them from a browser is
// the classic malware delivery path.

// Well-known ad networks, analytics and fingerprinting domains.
// Subresource requests to these are dropped (204) when ad blocking
// is on; document navigations are never blocked by this list.
const TRACKER_DOMAINS = new Set([
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com',
  'adsystem.com', 'adnxs.com', 'adsrvr.org', 'criteo.com', 'criteo.net',
  'taboola.com', 'outbrain.com', 'revcontent.com', 'mgid.com',
  'moatads.com', 'tynt.com', 'scorecardresearch.com', 'quantserve.com',
  'zedo.com', 'exoclick.com', 'propellerads.com', 'popads.net',
  'adcash.com', 'adsterra.com', 'hilltopads.net', 'clickadu.com',
  'admaven.com', 'pushground.com', 'freesoundonline.com',
  'hotjar.io', 'hotjar.com', 'fullstory.com', 'mouseflow.com',
  'crazyegg.com', 'mixpanel.com', 'segment.com', 'segment.io',
  'amplitude.com', 'heap.io', 'heapanalytics.com', 'clarity.ms',
  'clicktale.net', 'luckyorange.com', 'inspectlet.com',
  'facebook.net', 'connect.facebook.net', 'cdninstagram.com',
  'analytics.twitter.com', 'ads.yahoo.com', 'advertising.yahoo.com',
  'track.adform.net', 'adform.net', 'adsymptotic.com', 'lijit.com',
  'beacon.cdn.optimizely.com', 'cdn.optimizely.com',
  'bat.bing.com', 'adsdk.criteo.com', 'static.criteo.net',
  'ads.pubmatic.com', 'adsrvr.org', 'liadm.com', 'adsymptotic.com',
  'outbrainimg.com', 'cdn.taboola.com', 'assets.criteo.com',
  'rubiconproject.com', 'pubmatic.com', 'openx.net', 'spotxchange.com',
  'smartadserver.com', 'yieldlab.net', 'yieldmanager.com',
  'serving-sys.com', 'serving-sys.net', '2mdn.net', 'rlcdn.com',
  'ads.intergi.com', 'cdn.adsci.net', 'adswizz.com',
  'sharethis.com', 'addthis.com', 'addtoany.com',
  'disquscdn.com', 'widgets.dismisssite.com',
  'g.doubleclick.net', 'pagead2.googlesyndication.com',
  'www.googletagmanager.com', 'googletagmanager.com',
  'google-analytics.com', 'analytics.google.com',
  'stats.g.doubleclick.net', 'www.google-analytics.com',
  'trackcmp.net', 'trk.affiliate.com', 'adtrace.com',
  'monetizationfarm.com', 'adxpand.com', 'adcash.com',
]);

/** True when `hostname` is (a subdomain of) a known tracker/ad host. */
function isTrackerDomain(hostname) {
  if (!hostname) return false;
  let host = String(hostname).toLowerCase().replace(/\.$/, '');
  while (host) {
    if (TRACKER_DOMAINS.has(host)) return true;
    const dot = host.indexOf('.');
    if (dot === -1) return false;
    host = host.slice(dot + 1);
  }
  return false;
}

// File extensions that are executables / installers. Browsers should
// never serve these through a general-purpose proxy without a
// warning — they are the dominant malware delivery vector.
const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'msi', 'msp', 'msix', 'apk', 'bat', 'cmd', 'scr', 'com',
  'ps1', 'vbs', 'jar', 'dmg', 'pkg', 'appimage', 'deb', 'rpm',
  'run', 'sh', 'bin', 'dll', 'sys', 'cpl', 'hta', 'gadget', 'inf',
  'lnk', 'reg', 'vbe', 'wsf', 'wsh', 'pif', 'application',
]);

/** True when `url` points at an executable/installer download. */
function isExecutableDownload(url) {
  try {
    const path = new URL(url).pathname;
    const ext = path.split('.').pop()?.toLowerCase() || '';
    return EXECUTABLE_EXTENSIONS.has(ext);
  } catch {
    return false;
  }
}

// URL risk heuristics. Returns { level, score, reasons } where level
// is 'safe' | 'caution' | 'danger'. Used client-side to warn before
// navigation; server-side only for logging decisions.
function scoreUrlRisk(rawUrl) {
  const reasons = [];
  let score = 0;
  let url;
  try { url = new URL(rawUrl); } catch { return { level: 'safe', score: 0, reasons }; }
  const host = url.hostname.toLowerCase();
  const path = (url.pathname + url.search).toLowerCase();

  if (url.protocol === 'http:') { score += 1; reasons.push('Unencrypted HTTP'); }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    score += 2; reasons.push('IP address instead of a domain name');
    if (url.port) { score += 1; reasons.push('Unusual port'); }
  }
  if (host.startsWith('xn--') || host.includes('.xn--')) {
    score += 2; reasons.push('Punycode domain (look-alike letters)');
  }
  if (host.split('.').length >= 5) { score += 1; reasons.push('Excessive subdomains'); }
  if (/^\/?(login|signin|verify|secure|account|wallet|update|confirm|recover|reset)([-_./]|$)/.test(path) ||
      /(login|signin|verify|secure|account|wallet|update|confirm|recover|reset)[-_]?(verify|secure|confirm|update)/.test(path)) {
    score += 2; reasons.push('Credential-harvest style path');
  }
  if (/free[-_]?(money|bitcoin|crypto|prize|iphone|gift|robux|v-bucks)/.test(path)) {
    score += 2; reasons.push('Too-good-to-be-true offer');
  }
  if (/\.top$|\.xyz$|\.buzz$|\.club$|\.click$|\.loan$|\.win$|\.live$/.test(host)) {
    score += 1; reasons.push('High-risk top-level domain');
  }
  if (url.username || url.password) { score += 2; reasons.push('Embedded credentials in URL'); }
  if (isTrackerDomain(host)) { score += 1; reasons.push('Known ad/tracker host'); }

  const level = score >= 4 ? 'danger' : score >= 2 ? 'caution' : 'safe';
  return { level, score, reasons };
}

/** True when `hostname` matches a user/config blocklist entry (exact or *.suffix). */
function isBlockedDomain(hostname, entries) {
  if (!hostname || !Array.isArray(entries) || !entries.length) return false;
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  for (const entry of entries) {
    if (!entry) continue;
    const e = String(entry).toLowerCase().trim();
    if (e.startsWith('*.')) {
      if (host.endsWith(e.slice(1)) && host !== e.slice(2)) return true;
    } else if (host === e || host.endsWith('.' + e)) return true;
  }
  return false;
}

module.exports = {
  TRACKER_DOMAINS,
  EXECUTABLE_EXTENSIONS,
  isTrackerDomain,
  isExecutableDownload,
  scoreUrlRisk,
  isBlockedDomain,
};
