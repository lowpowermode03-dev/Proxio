'use strict';

/* Proxio-X frontend. Pages load ONLY through the Proxio-X server
   (/proxy?u=…), never as direct iframes pointing at the destination.
   Compact, monochrome UI inspired by IProxy's layout. */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const icon = (name, cls = '') => `<svg class="ic ${cls}"><use href="#i-${name}"/></svg>`;
const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ENGINES = {
  google:     { label: 'Google',       url: 'https://www.google.com/search?q=' },
  duckduckgo: { label: 'DuckDuckGo',   url: 'https://duckduckgo.com/?q=' },
  bing:       { label: 'Bing',         url: 'https://www.bing.com/search?q=' },
  brave:      { label: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  yahoo:      { label: 'Yahoo',        url: 'https://search.yahoo.com/search?p=' },
  yandex:     { label: 'Yandex',       url: 'https://yandex.com/search?text=' },
  ecosia:     { label: 'Ecosia',       url: 'https://www.ecosia.org/search?q=' },
};
// Built-in home-screen tiles: a broad starter set of popular sites.
// Users can remove any tile (it is then hidden), edit its name/URL, or
// add their own with the "Add" tile — custom entries live in
// localStorage under proxio-x.shortcuts and are merged in on top.
const SHORTCUTS = [
  ['YouTube', 'https://www.youtube.com/'],
  ['Google', 'https://www.google.com/'],
  ['Reddit', 'https://www.reddit.com/'],
  ['Wikipedia', 'https://en.wikipedia.org/'],
  ['GitHub', 'https://github.com/'],
  ['X', 'https://x.com/'],
  ['Facebook', 'https://www.facebook.com/'],
  ['Instagram', 'https://www.instagram.com/'],
  ['Twitch', 'https://www.twitch.tv/'],
  ['Netflix', 'https://www.netflix.com/'],
  ['TikTok', 'https://www.tiktok.com/'],
  ['Discord', 'https://discord.com/'],
  ['Gmail', 'https://mail.google.com/'],
  ['Google Drive', 'https://drive.google.com/'],
  ['ChatGPT', 'https://chat.openai.com/'],
  ['Claude', 'https://claude.ai/'],
  ['Google Gemini', 'https://gemini.google.com/'],
  ['Perplexity', 'https://www.perplexity.ai/'],
  ['Amazon', 'https://www.amazon.com/'],
  ['eBay', 'https://www.ebay.com/'],
  ['Walmart', 'https://www.walmart.com/'],
  ['Etsy', 'https://www.etsy.com/'],
  ['Steam', 'https://store.steampowered.com/'],
  ['Roblox', 'https://www.roblox.com/'],
  ['Minecraft', 'https://www.minecraft.net/'],
  ['Chess.com', 'https://www.chess.com/'],
  ['Spotify', 'https://open.spotify.com/'],
  ['BBC News', 'https://www.bbc.com/news'],
  ['CNN', 'https://www.cnn.com/'],
  ['The Guardian', 'https://www.theguardian.com/'],
  ['Reuters', 'https://www.reuters.com/'],
  ['ESPN', 'https://www.espn.com/'],
  ['IMDb', 'https://www.imdb.com/'],
  ['Stack Overflow', 'https://stackoverflow.com/'],
  ['MDN', 'https://developer.mozilla.org/'],
  ['Hacker News', 'https://news.ycombinator.com/'],
  ['GitLab', 'https://gitlab.com/'],
  ['CodePen', 'https://codepen.io/'],
  ['npm', 'https://www.npmjs.com/'],
  ['Docker Hub', 'https://hub.docker.com/'],
  ['Replit', 'https://replit.com/'],
  ['VS Code', 'https://code.visualstudio.com/'],
  ['OpenStreetMap', 'https://www.openstreetmap.org/'],
  ['Google Maps', 'https://maps.google.com/'],
  ['Booking.com', 'https://www.booking.com/'],
  ['Expedia', 'https://www.expedia.com/'],
  ['Airbnb', 'https://www.airbnb.com/'],
  ['Uber', 'https://www.uber.com/'],
  ['Khan Academy', 'https://www.khanacademy.org/'],
  ['Coursera', 'https://www.coursera.org/'],
  ['Duolingo', 'https://www.duolingo.com/'],
  ['Quizlet', 'https://quizlet.com/'],
  ['PayPal', 'https://www.paypal.com/'],
  ['Coinbase', 'https://www.coinbase.com/'],
  ['Wise', 'https://wise.com/'],
  ['Notion', 'https://www.notion.so/'],
  ['Slack', 'https://slack.com/'],
  ['Zoom', 'https://zoom.us/'],
  ['Outlook', 'https://outlook.live.com/'],
  ['Dropbox', 'https://www.dropbox.com/'],
  ['Telegram', 'https://web.telegram.org/'],
  ['Pinterest', 'https://www.pinterest.com/'],
  ['LinkedIn', 'https://www.linkedin.com/'],
  ['Vimeo', 'https://vimeo.com/'],
  ['SoundCloud', 'https://soundcloud.com/'],
  ['Archive.org', 'https://archive.org/'],
  ['NASA', 'https://www.nasa.gov/'],
  ['PlayStation', 'https://www.playstation.com/'],
  ['Xbox', 'https://www.xbox.com/'],
  ['DuckDuckGo', 'https://duckduckgo.com/'],
  ['Bing', 'https://www.bing.com/'],
  ['Example', 'https://example.org/'],
];
// Background presets: id -> CSS background value ('' = plain theme bg)
const BACKGROUNDS = [
  ['black', 'Black', ''],
  ['ink', 'Ink', '#111111'],
  ['dots', 'Dots', 'radial-gradient(circle at 1px 1px, rgba(128,134,139,.3) 1px, transparent 0) 0 0 / 22px 22px'],
  ['paper', 'Paper', '#e8e6e1'],
];

const DEFAULT_SETTINGS = {
  accent: 'emerald', engine: 'duckduckgo', animations: true,
  history: true, rememberTabs: true, background: 'black',
  backgroundColor: '', backgroundImage: '', gameMode: false,
  forceEnglish: true,
  // Safety: always upgrade http → https, warn before risky sites,
  // and block script-triggered pop-ups in proxied pages.
  httpsOnly: true, virusProtection: true, blockPopups: true,
};

// Feature inventory (documentation only — the UI deliberately does not
// enumerate these; keep the list honest: every entry is implemented).
const FEATURES = [
  ['Tabbed browsing', 'Multiple tabs, pinned tabs, Ctrl+1–9, wheel switching'],
  ['Bookmarks', 'Bookmark bar, Ctrl+D, import & export'],
  ['History', 'Day-grouped history with search and per-item delete'],
  ['Private browsing', 'Incognito sessions that save nothing (Ctrl+Shift+N)'],
  ['Game mode', 'Key relay into the page for WASD / arrow controls'],
  ['Find in page', 'Ctrl+F with in-place highlighting'],
  ['Per-tab zoom', 'Ctrl + / − / 0, remembered per tab'],
  ['Fullscreen', 'F11 fullscreen browsing'],
  ['Download as .zip', 'Ctrl+S saves the page and its assets'],
  ['Search engines', 'Google, DuckDuckGo, Bing, Brave, Yahoo, Yandex, Ecosia'],
  ['Forced English', 'Accept-Language pinning fixes French Google'],
  ['Backgrounds & accents', 'Custom backgrounds and accent colours'],
  ['Site data manager', 'View and clear per-site cookies from the lock icon'],
  ['WebSocket proxying', '/proxy-ws tunnels for chat and game servers'],
  ['Worker proxying', 'Web Workers load through the proxy (blob bootstrap)'],
  ['Session restore', 'Restore open tabs on start'],
  ['Reopen closed tab', 'Ctrl+Shift+T'],
  ['New-tab speed dial', 'Draggable shortcut tiles, add / edit / remove'],
  ['Extensions', 'CSS themes, URL rewrites and blocklists from a gallery'],
  ['Virus protection', 'Risk scoring, warnings, executable-download blocking'],
  ['Ad & tracker blocking', 'Known ad/analytics hosts dropped server-side'],
  ['HTTPS enforcement', 'http:// upgrades to https:// automatically'],
  ['Command palette', 'Ctrl+K to jump to tabs, bookmarks, history and actions'],
  ['Reader view', 'Clean article reading mode for any page'],
  ['Developer tools', 'Console, network, elements, storage and performance inspectors for proxied pages'],
  ['CAPTCHA escape hatch', 'Detects domain-locked CAPTCHAs and opens the page without the proxy'],
  ['Background tasks', 'Server-side WebSocket & keep-alive tasks that stay online when Proxio-X is closed'],
];
let settings = { ...DEFAULT_SETTINGS };
try { settings = { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('proxio-x.settings') || '{}') }; } catch {}

let privateMode = false;
let gameMode = false;
let tabSeq = 0;
let tabs = [];
let closedTabs = []; // stack of { url, title } for Ctrl+Shift+T
let activeTabId = null;
let saveTabsTimer = null;
let dragUrl = null;

try {
  const t = new URLSearchParams(location.search).get('t');
  if (t) {
    sessionStorage.setItem('proxio_x_token', t);
    history.replaceState(null, '', location.pathname + location.hash);
  }
} catch {}

function proxyUrl(target) {
  const b64 = btoa(unescape(encodeURIComponent(target))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  let token = '';
  try { token = sessionStorage.getItem('proxio_x_token') || ''; } catch {}
  return `/proxy?u=${b64}${token ? '&t=' + encodeURIComponent(token) : ''}`;
}
function faviconFor(url) { try { return proxyUrl(new URL(url).origin + '/favicon.ico'); } catch { return ''; } }
function hostOf(url) { try { return new URL(url).hostname; } catch { return url; } }
function saveSettings() { try { localStorage.setItem('proxio-x.settings', JSON.stringify(settings)); } catch {} }
// The server reads this cookie on every /proxy request to decide
// whether to force `Accept-Language: en-US` upstream (Google would
// otherwise localize by the browser's language).
function syncLanguageCookie() {
  try {
    document.cookie = `proxio_x_lang=${settings.forceEnglish ? 'en' : 'auto'}; Path=/; Max-Age=${365 * 24 * 3600}; SameSite=Lax`;
  } catch {}
}

/* ── Settings / background ── */
function applySettings() {
  document.documentElement.dataset.accent = settings.accent || 'emerald';
  document.body.classList.toggle('no-animations', !settings.animations);
  gameMode = settings.gameMode === true;
  document.body.classList.toggle('game-mode', gameMode);
  $('#btnGame')?.classList.toggle('on', gameMode);
  $('#btnGame')?.setAttribute('aria-pressed', String(gameMode));
  $$('#accentSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.accentVal === (settings.accent || 'emerald'))));
  $('#setEngine').value = settings.engine;
  $('#setAnimations').checked = settings.animations;
  $('#setForceEnglish').checked = settings.forceEnglish;
  syncLanguageCookie();
  $('#setHistory').checked = settings.history;
  $('#setRememberTabs').checked = settings.rememberTabs;
  $('#setHttpsOnly').checked = settings.httpsOnly !== false;
  $('#setVirusProtection').checked = settings.virusProtection !== false;
  $('#setBlockPopups').checked = settings.blockPopups !== false;
  $('#bgColor').value = settings.backgroundColor || '#0a0a0a';
  renderBgSwatches();
  applyBackground();
}
function applyBackground() {
  const bg = $('#bg');
  if (settings.backgroundImage) bg.style.background = `url(${settings.backgroundImage}) center / cover no-repeat`;
  else if (settings.backgroundColor) bg.style.background = settings.backgroundColor;
  else bg.style.background = BACKGROUNDS.find(([id]) => id === settings.background)?.[2] || '';
}
function renderBgSwatches() {
  $('#bgSwatches').innerHTML = BACKGROUNDS.map(([id, name, css]) =>
    `<button class="sw ${settings.background === id && !settings.backgroundImage && !settings.backgroundColor ? 'selected' : ''}" title="${name}" data-bg="${id}" style="background:${css || '#0a0a0a'}" aria-label="${name}"></button>`).join('');
}
/* ── Toast ── */
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

/* ── Shortcuts: defaults + custom, with order and hiding ── */
function loadCustomShortcuts() { try { return JSON.parse(localStorage.getItem('proxio-x.shortcuts') || '[]'); } catch { return []; } }
function saveCustomShortcuts(list) { try { localStorage.setItem('proxio-x.shortcuts', JSON.stringify(list)); } catch {} }
function loadHiddenTiles() { try { return JSON.parse(localStorage.getItem('proxio-x.hiddenTiles') || '[]'); } catch { return []; } }
function loadTileOrder() { try { return JSON.parse(localStorage.getItem('proxio-x.tileOrder') || '[]'); } catch { return []; } }
function visibleShortcuts() {
  const hidden = new Set(loadHiddenTiles());
  const order = loadTileOrder();
  // A custom entry with the same URL as a built-in overrides it (name
  // edits stick); other customs append after the built-ins.
  const customs = loadCustomShortcuts();
  const customByUrl = new Map(customs.map((s) => [s.url, s]));
  const all = SHORTCUTS.map(([n, u]) => {
    const c = customByUrl.get(u);
    return c ? [c.name, c.url] : [n, u];
  });
  for (const s of customs) {
    if (!SHORTCUTS.some(([, u]) => u === s.url)) all.push([s.name, s.url]);
  }
  const seen = new Set();
  const uniq = all.filter(([n, u]) => hidden.has(u) ? false : (!seen.has(u) && seen.add(u)));
  uniq.sort((a, b) => {
    const ia = order.indexOf(a[1]), ib = order.indexOf(b[1]);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return 0;
  });
  return uniq;
}
function normalizeUrl(raw) {
  raw = String(raw || '').trim();
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
  // HTTPS enforcement: upgrade plain http unless the user turned it off.
  if (settings.httpsOnly && /^http:\/\//i.test(withScheme)) return withScheme.replace(/^http:\/\//i, 'https://');
  return withScheme;
}

/* ── Safety: user blocklist + URL risk scoring ── */
function loadBlocklist() { try { return JSON.parse(localStorage.getItem('proxio-x.blocklist') || '[]'); } catch { return []; } }
function saveBlocklist(list) { try { localStorage.setItem('proxio-x.blocklist', JSON.stringify(list)); } catch {} }
function isBlockedHost(host, entries) {
  if (!host) return false;
  const h = host.toLowerCase().replace(/\.$/, '');
  return (entries || []).some((e) => {
    const entry = String(e).toLowerCase().trim();
    if (!entry) return false;
    return entry.startsWith('*.') ? (h.endsWith(entry.slice(1)) && h !== entry.slice(2)) : (h === entry || h.endsWith('.' + entry));
  });
}
// Client-side mirror of src/threats.js scoreUrlRisk (kept heuristic
// and instant — no network needed before navigation).
function urlRisk(rawUrl) {
  const reasons = [];
  let score = 0;
  let url;
  try { url = new URL(rawUrl); } catch { return { level: 'safe', score: 0, reasons }; }
  const host = url.hostname.toLowerCase();
  const path = (url.pathname + url.search).toLowerCase();
  if (url.protocol === 'http:') { score += 1; reasons.push('Unencrypted HTTP'); }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) { score += 2; reasons.push('IP address instead of a domain name'); }
  if (host.startsWith('xn--') || host.includes('.xn--')) { score += 2; reasons.push('Punycode domain (look-alike letters)'); }
  if (host.split('.').length >= 5) { score += 1; reasons.push('Excessive subdomains'); }
  if (/^\/?(login|signin|verify|secure|account|wallet|update|confirm|recover|reset)([-_./]|$)/.test(path)) { score += 2; reasons.push('Credential-harvest style path'); }
  if (/free[-_]?(money|bitcoin|crypto|prize|iphone|gift|robux|v-bucks)/.test(path)) { score += 2; reasons.push('Too-good-to-be-true offer'); }
  if (/\.top$|\.xyz$|\.buzz$|\.club$|\.click$|\.loan$|\.win$/.test(host)) { score += 1; reasons.push('High-risk top-level domain'); }
  if (url.username || url.password) { score += 2; reasons.push('Embedded credentials in URL'); }
  return { level: score >= 4 ? 'danger' : score >= 2 ? 'caution' : 'safe', score, reasons };
}

/* ── Extensions ──
   Extensions are stored in localStorage. Types:
   - css: applied to the Proxio-X shell via one <style> tag.
   - rewrite: one `pattern|replacement` rule per line, applied to
     navigation inputs (e.g. stripping utm_ tracking parameters).
   - block: one domain per line, merged into the blocklist. */
const EXTENSION_GALLERY = [
  { id: 'clean-theme', name: 'Clean monochrome', desc: 'Sharper hairlines, no shadows, airier spacing.', type: 'css', enabled: true,
    payload: ':root{--shadow:none!important}.tab,.tile,.box{border-color:rgba(128,128,128,.35)!important}.home{padding-top:40px}' },
  { id: 'compact-tabs', name: 'Compact tabs', desc: 'Shorter tab strip for many open tabs.', type: 'css', enabled: true,
    payload: '.tab{height:26px!important;font-size:11.5px!important}.tabs{padding-top:3px!important}' },
  { id: 'strip-tracking', name: 'Strip tracking parameters', desc: 'Removes utm_* and tracking query parameters.', type: 'rewrite', enabled: true,
    payload: '[?&](utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid)=[^&#]*& ==> &\n[?&](utm_[a-z]+|fbclid|gclid|mc_cid|mc_eid)=[^&#]*(?=#|$) ==>\n\\?& ==> ?\n\\?(&|$) ==>' },
  { id: 'no-trackers', name: 'Block tracker domains', desc: 'Blocks common analytics and ad domains.', type: 'block', enabled: true,
    payload: 'doubleclick.net\ngooglesyndication.com\ngoogle-analytics.com\nhotjar.io\nfacebook.net\nscorecardresearch.com\nquantserve.com' },
  { id: 'wide-search', name: 'Wide search', desc: 'A wider home search box.', type: 'css', enabled: true,
    payload: '.box.big{max-width:680px!important}' },
  { id: 'focus-mode', name: 'Focus mode', desc: 'Hides the bookmarks bar and keeps the chrome minimal.', type: 'css', enabled: true,
    payload: '.marks{display:none!important}#privateBanner,#gameHint{display:none!important}' },
];
function loadExtensions() {
  try {
    const raw = JSON.parse(localStorage.getItem('proxio-x.extensions') || 'null');
    if (Array.isArray(raw)) return raw;
  } catch {}
  return [];
}
function saveExtensions(list) { try { localStorage.setItem('proxio-x.extensions', JSON.stringify(list)); } catch {} }
function galleryExtension(id) { return EXTENSION_GALLERY.find((e) => e.id === id); }
function extensionInstalled(id) { return loadExtensions().some((e) => e.id === id); }
function applyExtensions() {
  // CSS: one combined <style> from every enabled CSS extension.
  let style = document.getElementById('ext-css');
  const css = loadExtensions().filter((e) => e.enabled && e.type === 'css').map((e) => e.payload).join('\n');
  if (css) {
    if (!style) { style = document.createElement('style'); style.id = 'ext-css'; document.head.appendChild(style); }
    style.textContent = css;
  } else if (style) style.remove();
  const count = loadExtensions().filter((e) => e.enabled).length;
  const el = $('#extCount'); if (el) el.textContent = `${count} extension${count === 1 ? '' : 's'} enabled`;
}
function extensionRewrite(input) {
  let out = input;
  for (const ext of loadExtensions()) {
    if (!ext.enabled || ext.type !== 'rewrite') continue;
    for (const line of String(ext.payload || '').split('\n')) {
      const rule = line.trim();
      if (!rule || !rule.includes('==>')) continue;
      const [pattern, replacement = ''] = rule.split('==>').map((s) => s.trim());
      try { out = out.replace(new RegExp(pattern, 'gi'), replacement); } catch {}
    }
  }
  return out;
}
function effectiveBlocklist() {
  const domains = [...loadBlocklist()];
  for (const ext of loadExtensions()) {
    if (ext.enabled && ext.type === 'block') domains.push(...String(ext.payload || '').split('\n').map((s) => s.trim()).filter(Boolean));
  }
  return domains;
}

/* ── Bookmarks (local storage only) ── */
function loadBookmarks() {
  try {
    const raw = localStorage.getItem('proxio-x.bookmarks');
    if (raw === null) {
      const seed = [
        { name: 'Wikipedia', url: 'https://en.wikipedia.org/' },
        { name: 'GitHub', url: 'https://github.com/' },
        { name: 'MDN', url: 'https://developer.mozilla.org/' },
      ];
      localStorage.setItem('proxio-x.bookmarks', JSON.stringify(seed));
      return seed;
    }
    return JSON.parse(raw);
  } catch { return []; }
}
function saveBookmarks(list) { try { localStorage.setItem('proxio-x.bookmarks', JSON.stringify(list)); } catch {} }
function isBookmarked(url) { return loadBookmarks().some((b) => b.url === url); }
function toggleBookmark(tab) {
  if (!tab?.url) return;
  const list = loadBookmarks();
  const i = list.findIndex((b) => b.url === tab.url);
  if (i >= 0) { list.splice(i, 1); toast('Bookmark removed'); }
  else { list.unshift({ name: tab.title || hostOf(tab.url), url: tab.url }); toast('Bookmarked'); }
  saveBookmarks(list);
  renderBookmarks();
  syncToolbar();
}

/* ── History (local storage only, opt-in) ── */
function loadHistory() { try { return JSON.parse(localStorage.getItem('proxio-x.history') || '[]'); } catch { return []; } }
function recordHistory(url, title) {
  if (!settings.history || privateMode) return;
  try {
    const list = loadHistory().filter((h) => h.url !== url);
    list.unshift({ url, title: title || url, at: Date.now() });
    localStorage.setItem('proxio-x.history', JSON.stringify(list.slice(0, 200)));
  } catch {}
}
function clearHistory() { localStorage.removeItem('proxio-x.history'); renderHistory(); toast('History cleared'); }

/* ── Tabs ── */
function activeTab() { return tabs.find((t) => t.id === activeTabId) || tabs[0]; }
function createTab(url) {
  const tab = { id: ++tabSeq, history: [], index: -1, title: 'New Tab', favicon: '', url: null, loading: false, pane: null, iframe: null, progressTimer: null, pinned: false, zoom: 1, find: null };
  tabs.push(tab);
  tab.pane = document.createElement('div');
  tab.pane.className = 'pane';
  tab.pane.dataset.tabId = tab.id;
  $('#viewport').appendChild(tab.pane);
  renderTabs();
  activateTab(tab.id);
  if (url) navigate(tab, url); else showHome(tab);
  scheduleSaveTabs();
  return tab;
}
function activateTab(id) {
  activeTabId = id;
  const tab = activeTab();
  tabs.forEach((t) => t.pane?.classList.toggle('active', t.id === id));
  $$('.tab').forEach((el) => el.classList.toggle('active', Number(el.dataset.tabId) === id));
  syncFindBar();
  syncToolbar();
  if (tab) {
    $('#addressBar').value = tab.url || '';
    $('#btnClearAddress').classList.toggle('hidden', !tab.url);
  }
}
function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const [tab] = tabs.splice(idx, 1);
  clearInterval(tab.progressTimer);
  clearTimeout(tab.loadTimer);
  if (tab.url) closedTabs.push({ url: tab.url, title: tab.title });
  if (closedTabs.length > 20) closedTabs.shift();
  tab.pane?.remove();
  if (!tabs.length) { createTab(); return; }
  // Re-render unconditionally: activateTab() only toggles classes, so
  // closing the *active* tab used to leave its tab element behind.
  if (activeTabId === id) activateTab(tabs[Math.max(0, idx - 1)].id);
  renderTabs();
  scheduleSaveTabs();
}
let lastTabSignature = '';
function renderTabs() {
  // Rebuilding the strip (innerHTML + re-attaching every listener)
  // on each navigation, load event, title update and favicon probe
  // was the main shell jank. Only rebuild when something visible
  // actually changed.
  const signature = tabs.map((t) => [t.id, t.id === activeTabId ? 1 : 0, t.pinned ? 1 : 0, t.loading ? 1 : 0, t.title, t.favicon || ''].join(':')).join('|');
  if (signature === lastTabSignature) { syncToolbar(); return; }
  lastTabSignature = signature;
  // Pinned tabs stay at the front (stable within each group).
  const ordered = [...tabs].sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0));
  $('#tabs').innerHTML = ordered.map((t) => `
    <div class="tab ${t.id === activeTabId ? 'active' : ''} ${t.pinned ? 'pinned' : ''}" data-tab-id="${t.id}" role="tab" title="${escapeHtml(t.title)}">
      <span class="tab-favicon">${icon('globe')}${t.favicon ? `<img src="${escapeHtml(t.favicon)}" alt="" onerror="this.remove()">` : ''}</span>
      ${t.pinned ? icon('pin', 'tab-pin') : ''}
      ${t.loading ? '<span class="tab-spinner"></span>' : ''}
      <span class="tab-title">${escapeHtml(t.title)}</span>
      <button class="tab-close" data-close="${t.id}" aria-label="Close tab">${icon('x')}</button>
    </div>`).join('');
  $$('#tabs .tab').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-close]')) closeTab(Number(e.target.closest('[data-close]').dataset.close));
      else activateTab(Number(el.dataset.tabId));
    });
    el.addEventListener('auxclick', (e) => { if (e.button === 1) closeTab(Number(el.dataset.tabId)); });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const i = tabs.findIndex((t) => t.id === Number(el.dataset.tabId));
      activateTab(tabs[(i + (e.deltaY > 0 ? 1 : -1) + tabs.length) % tabs.length].id);
    }, { passive: false });
    el.addEventListener('dblclick', () => {
      const t = tabs.find((x) => x.id === Number(el.dataset.tabId));
      if (t) { const name = prompt('Rename tab', t.title); if (name) t.title = name; renderTabs(); }
    });
  });
  syncToolbar();
}
function scheduleSaveTabs() {
  clearTimeout(saveTabsTimer);
  saveTabsTimer = setTimeout(() => {
    // Tab restore is independent of history saving: users may want
    // sessions restored without keeping a visit record.
    if (!settings.rememberTabs || privateMode) return;
    try { localStorage.setItem('proxio-x.tabs', JSON.stringify(tabs.filter((t) => t.url).map((t) => ({ url: t.url, title: t.title, pinned: Boolean(t.pinned), zoom: t.zoom || 1 })))); } catch {}
  }, 300);
}

/* ── Find in page (Ctrl+F) ──
   The iframe is same-origin (allow-same-origin), so Proxio-X can search
   the proxied document directly and highlight matches in place.
   Matches live inside the tab's own DOM, so they survive tab switches;
   they die with the document on navigation. Shadow DOM / closed
   roots are not searched (documented limitation). */
const FIND_CSS = '.proxio-x-find{background:#f5c542;color:#111 !important;outline:1px solid #111}.proxio-x-find-current{background:#f59e0b;color:#111 !important;outline:2px solid #111}';

function findDoc(tab) {
  try { return tab?.iframe?.contentDocument || null; } catch { return null; }
}

function clearFindMarks(tab) {
  const doc = findDoc(tab);
  if (!doc) return;
  doc.querySelectorAll('.proxio-x-find').forEach((m) => m.replaceWith(...m.childNodes));
  const style = doc.getElementById('proxio-x-find-style');
  if (style) style.remove();
}

function runFind(tab, query, { keepIndex = false } = {}) {
  const doc = findDoc(tab);
  const bar = $('#findBar');
  if (!doc || !doc.body) {
    if (tab) tab.find = null;
    $('#findCount').textContent = query ? 'No results' : '';
    return;
  }
  clearFindMarks(tab);
  const q = String(query || '').trim();
  if (!q) {
    tab.find = null;
    $('#findCount').textContent = '';
    return;
  }
  const needle = q.toLowerCase();
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentNode;
      if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/.test(parent.tagName || '')) return NodeFilter.FILTER_REJECT;
      return node.nodeValue && node.nodeValue.toLowerCase().includes(needle) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });
  const marks = [];
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  const MAX = 5000;
  for (const node of nodes) {
    if (marks.length >= MAX) break;
    const text = node.nodeValue;
    const lower = text.toLowerCase();
    const frag = doc.createDocumentFragment();
    let pos = 0;
    let found = false;
    for (;;) {
      const at = lower.indexOf(needle, pos);
      if (at === -1) break;
      found = true;
      if (at > pos) frag.appendChild(doc.createTextNode(text.slice(pos, at)));
      const mark = doc.createElement('mark');
      mark.className = 'proxio-x-find';
      mark.textContent = text.slice(at, at + q.length);
      frag.appendChild(mark);
      marks.push(mark);
      pos = at + q.length;
      if (marks.length >= MAX) break;
    }
    if (!found) continue;
    if (pos < text.length) frag.appendChild(doc.createTextNode(text.slice(pos)));
    node.replaceWith(frag);
  }
  if (!marks.length) {
    tab.find = null;
    $('#findCount').textContent = 'No results';
    return;
  }
  if (!doc.getElementById('proxio-x-find-style')) {
    const style = doc.createElement('style');
    style.id = 'proxio-x-find-style';
    style.textContent = FIND_CSS;
    (doc.head || doc.body).appendChild(style);
  }
  const prevIndex = keepIndex && tab.find ? tab.find.index : 0;
  tab.find = { query: q, marks, index: Math.min(prevIndex, marks.length - 1) };
  focusFindMatch(tab);
}

function focusFindMatch(tab, dir = 0) {
  if (!tab?.find) return;
  const { marks } = tab.find;
  tab.find.index = (tab.find.index + dir + marks.length) % marks.length;
  marks.forEach((m) => m.classList.remove('proxio-x-find-current'));
  const current = marks[tab.find.index];
  current.classList.add('proxio-x-find-current');
  try { current.scrollIntoView({ block: 'center' }); } catch {}
  $('#findCount').textContent = `${tab.find.index + 1} of ${marks.length}`;
}

function syncFindBar() {
  const tab = activeTab();
  const bar = $('#findBar');
  if (!bar) return;
  if (tab?.find) {
    bar.hidden = false;
    const input = $('#findInput');
    if (input.value !== tab.find.query) input.value = tab.find.query;
    $('#findCount').textContent = `${tab.find.index + 1} of ${tab.find.marks.length}`;
  } else {
    bar.hidden = true;
    $('#findCount').textContent = '';
  }
}

function openFind() {
  const tab = activeTab();
  if (!tab?.iframe) { toast('Load a page first'); return; }
  $('#findBar').hidden = false;
  const input = $('#findInput');
  input.focus();
  input.select();
}

/* ── Zoom (Ctrl + / Ctrl − / Ctrl+0), per tab ── */
function setZoom(tab, next) {
  if (!tab) return;
  tab.zoom = Math.min(3, Math.max(0.25, Math.round((next + Number.EPSILON) * 10) / 10));
  if (tab.iframe) tab.iframe.style.zoom = tab.zoom;
  toast(`Zoom ${Math.round(tab.zoom * 100)}%`);
  scheduleSaveTabs();
}

/* ── Pinned tabs (Ctrl+Shift+P) ── */
function togglePin(tab) {
  if (!tab) return;
  tab.pinned = !tab.pinned;
  renderTabs();
  scheduleSaveTabs();
  toast(tab.pinned ? 'Tab pinned' : 'Tab unpinned');
}

/* ── Fullscreen (F11 / menu) ── */
function toggleFullscreen() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else {
    document.getElementById('viewport')?.requestFullscreen?.().catch(() => toast('Fullscreen is not available'));
  }
}

/* ── Site data (page-info panel) ──
   Cookie metadata for the current site's host, from the server-side
   jar. Values are never shown — only what the site holds. */
async function loadSiteData(tab) {
  const sub = $('#piSiteDataSub');
  const list = $('#piCookieList');
  if (!tab?.url) return;
  let host;
  try { host = new URL(tab.url).hostname; } catch { host = ''; }
  if (!host) return;
  sub.textContent = `Cookies for ${host}:`;
  list.innerHTML = '<li class="pi-loading">Loading…</li>';
  try {
    const res = await fetch(`/api/site-data?host=${encodeURIComponent(host)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed');
    if (!data.cookies?.length) {
      list.innerHTML = '<li class="pi-empty">No cookies stored for this site.</li>';
      return;
    }
    list.innerHTML = data.cookies.map((c) => `
      <li>
        <span class="pi-name">${escapeHtml(c.name)}</span>
        <span class="pi-meta">${escapeHtml(c.domain)} · ${escapeHtml(c.path)}${c.secure ? ' · Secure' : ''}${c.expires ? '' : ' · session'}</span>
      </li>`).join('');
  } catch {
    list.innerHTML = '<li class="pi-empty">Could not load site data.</li>';
  }
}

/* ── Download page as .zip (Ctrl+S style) ──
   Async: start a job, poll its progress, then fetch the finished zip.
   Falls back to the synchronous GET if the job API is unavailable. */
async function downloadPage(url) {
  const target = url || activeTab()?.url;
  if (!target) return;
  toast('Preparing download…');
  try {
    const start = await fetch('/api/download', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: target }),
    });
    if (!start.ok) throw new Error(`start failed (${start.status})`);
    const { id } = await start.json();
    for (;;) {
      await new Promise((r) => setTimeout(r, 500));
      const poll = await fetch(`/api/download/${id}`);
      if (!poll.ok) throw new Error(`status failed (${poll.status})`);
      const job = await poll.json();
      if (job.state === 'done') {
        toast(job.filesCount ? `Downloaded ${job.filesCount} files` : 'Download ready');
        const a = document.createElement('a');
        a.href = `/api/download/${id}/file`;
        a.download = job.filename || '';
        document.body.appendChild(a);
        a.click();
        a.remove();
        return;
      }
      if (job.state === 'error') { toast(job.error || 'Download failed'); return; }
      toast(`Downloading… ${job.filesDone}/${job.filesTotal || '?'} files`);
    }
  } catch {
    // Legacy synchronous path.
    const a = document.createElement('a');
    a.href = `/api/download?u=${btoa(unescape(encodeURIComponent(target))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
}
function downloadCurrentPage() {
  const tab = activeTab();
  if (tab?.url) { downloadPage(tab.url); return; }
  const raw = prompt('Enter a web address to download as .zip');
  if (raw) downloadPage(normalizeUrl(raw));
}

/* ── Navigation ── */
function isUrlLike(input) {
  if (/\s/.test(input)) return false;
  // localhost / IP literals (with optional port and path) are addresses,
  // not search queries — dev servers live here.
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/\S*)?$/i.test(input)) return true;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(input);
}
function parseInput(input) {
  input = String(input || '').trim();
  if (!input) return null;
  if (/^https?:\/\//i.test(input)) {
    // HTTPS enforcement on explicit http:// addresses too.
    return settings.httpsOnly && /^http:\/\//i.test(input) ? input.replace(/^http:\/\//i, 'https://') : input;
  }
  if (isUrlLike(input)) return 'https://' + input;
  // Google search localizes by Accept-Language; pin hl=en when English
  // is forced so results stay English even with a saved French cookie.
  if (settings.forceEnglish && settings.engine === 'google') {
    return 'https://www.google.com/search?hl=en&q=' + encodeURIComponent(input);
  }
  return (ENGINES[settings.engine]?.url || ENGINES.duckduckgo.url) + encodeURIComponent(input);
}
function navigate(tab, input) {
  // Extensions rewrite navigation inputs first (e.g. strip trackers).
  const target = parseInput(extensionRewrite(String(input || '')));
  if (!target) return;
  // Blocklist (user entries + enabled block extensions) — checked
  // before anything loads.
  try {
    const host = new URL(target).hostname;
    if (isBlockedHost(host, effectiveBlocklist())) {
      toast(`Blocked by your blocklist: ${host}`);
      return;
    }
  } catch {}
  // Virus protection: warn (with the reasons) before risky sites.
  if (settings.virusProtection) {
    const risk = urlRisk(target);
    if (risk.level === 'danger') {
      if (!confirm(`This site looks risky:\n\n${risk.reasons.join('\n')}\n\nContinue anyway?`)) return;
    }
  }
  tab.history = tab.history.slice(0, tab.index + 1);
  tab.history.push(target);
  tab.index = tab.history.length - 1;
  loadUrl(tab, target);
}
function loadUrl(tab, target) {
  tab.url = target;
  tab.title = hostOf(target);
  tab.loading = true;
  renderTabs();
  startProgress(tab);
  tab.pane.innerHTML = '';
  const iframe = document.createElement('iframe');
  iframe.src = proxyUrl(target);
  iframe.setAttribute('allow', 'camera; microphone; geolocation; clipboard-write; autoplay; encrypted-media; fullscreen');
  // allow-pointer-lock / allow-orientation-lock are required for
  // mouse-look and mobile games; without them the browser blocks them.
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-presentation allow-pointer-lock allow-orientation-lock');
  iframe.title = tab.title;
  iframe.style.zoom = tab.zoom || 1;
  // A fresh document: any find highlights belonged to the old one.
  tab.find = null;
  if (tab.id === activeTabId) $('#findBar').hidden = true;
  tab.iframe = iframe;
  iframe.addEventListener('load', () => onIframeLoad(tab));
  tab.pane.appendChild(iframe);
  // If the page never signals load (hanging upstream, stalled stream),
  // surface a "not responding" state with a reload affordance instead
  // of an endless spinner.
  clearTimeout(tab.loadTimer);
  tab.loadTimer = setTimeout(() => {
    if (!tab.loading) return;
    tab.stuck = true;
    if (!tab.pane.querySelector('.stuck-overlay')) {
      const overlay = document.createElement('div');
      overlay.className = 'stuck-overlay';
      overlay.innerHTML = `<div class="stuck-box">
        <p class="stuck-title">This page isn’t responding</p>
        <p class="stuck-sub">The site may be slow, blocking the proxy, or stalled.</p>
        <button class="btn primary" type="button">Reload page</button>
      </div>`;
      overlay.querySelector('button').addEventListener('click', () => {
        tab.stuck = false;
        loadUrl(tab, tab.history[tab.index] || tab.url);
      });
      tab.pane.appendChild(overlay);
    }
  }, 30000);
  if (tab.id === activeTabId) {
    $('#addressBar').value = target;
    $('#btnClearAddress').classList.remove('hidden');
  }
  syncToolbar();
}
function onIframeLoad(tab) {
  clearTimeout(tab.loadTimer);
  tab.stuck = false;
  tab.pane?.querySelector('.stuck-overlay')?.remove();
  stopProgress(tab);
  tab.loading = false;
  renderTabs();
  syncToolbar();
  setTimeout(() => {
    try {
      const doc = tab.iframe?.contentDocument;
      if (!doc) return;
      if (doc.title) tab.title = doc.title;
      const finalUrl = tab.iframe.contentWindow?.__PROXIO_X_PAGE_URL__;
      if (finalUrl && finalUrl !== tab.url) {
        tab.history = tab.history.slice(0, tab.index + 1);
        tab.history.push(finalUrl);
        tab.index = tab.history.length - 1;
        tab.url = finalUrl;
        if (tab.id === activeTabId) $('#addressBar').value = finalUrl;
      }
      recordHistory(tab.url, tab.title);
      detectFavicon(tab);
      renderTabs();
      scheduleSaveTabs();
      checkCaptchaNotice(tab);
    } catch {}
  }, 60);
}
/* CAPTCHAs bound to the site's own domain (Google reCAPTCHA among them)
   always fail their domain check inside the proxy: the widget reads
   window.location, which here is the Proxio-X origin, and the site key
   only allows the site's own domains. Detect that dead end and offer
   the one thing that works: opening the page directly, where the
   user's real browser and domain pass the check. */
const CAPTCHA_URL_RE = /^https?:\/\/(?:www\.)?google\.[a-z.]+\/sorry\//i;
function pageHasLockedCaptcha(doc) {
  if (!doc) return false;
  for (const f of doc.querySelectorAll('iframe')) {
    const src = f.getAttribute('src') || '';
    if (/recaptcha/i.test(src)) return true;
    const m = src.match(/[?&]u=([^&#]+)/); // proxied iframe: decode the target
    if (m) {
      try {
        const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (m[1].length % 4)) % 4);
        if (/recaptcha/i.test(atob(b64))) return true;
      } catch {}
    }
  }
  return Boolean(doc.querySelector('[data-sitekey], .g-recaptcha'));
}
function checkCaptchaNotice(tab) {
  const notice = $('#captchaNotice');
  if (!notice) return;
  const flagged = CAPTCHA_URL_RE.test(tab.url || '') || pageHasLockedCaptcha(tab.iframe?.contentDocument);
  if (flagged && tab.captchaFlaggedFor !== tab.url) {
    tab.captchaFlaggedFor = tab.url;
    notice.classList.remove('hidden');
  }
}
function openWithoutProxy() {
  const tab = activeTab();
  if (!tab?.url) { toast('No page open'); return; }
  window.open(tab.url, '_blank', 'noopener');
  toast('Opened the page without the proxy');
}
function detectFavicon(tab) {
  const fav = faviconFor(tab.url);
  if (!fav || tab.faviconProbedFor === fav) return; // already probed for this URL
  tab.faviconProbedFor = fav;
  try {
    const img = new Image();
    img.onload = () => { if (img.naturalWidth > 0 && tab.favicon !== fav) { tab.favicon = fav; renderTabs(); } };
    img.src = fav;
  } catch {}
}
function showHome(tab) {
  tab.url = null; tab.title = 'New Tab'; tab.loading = false; tab.iframe = null; tab.find = null;
  clearInterval(tab.progressTimer);
  clearTimeout(tab.loadTimer);
  tab.pane.innerHTML = homeHtml(tab);
  wireHome(tab);
  renderTabs();
  syncToolbar();
  if (tab.id === activeTabId) {
    $('#addressBar').value = '';
    $('#btnClearAddress').classList.add('hidden');
    $('#loadingBar').className = '';
    $('#findBar').hidden = true;
  }
}
function engineFavicon(engineKey) {
  try { return faviconFor(new URL(ENGINES[engineKey].url).origin + '/'); } catch { return ''; }
}
function homeHtml(tab) {
  const recent = [];
  const seen = new Set();
  if (settings.history && !privateMode) {
    for (const h of loadHistory()) {
      const host = hostOf(h.url);
      if (seen.has(host)) continue;
      seen.add(host); recent.push(h);
      if (recent.length >= 4) break;
    }
  }
  return `
  <div class="home">
    <div class="home-brand"><img class="brand-logo" src="/logo.png" alt="Proxio-X" width="56" height="56"></div>
    <form class="home-search" data-home-search>
      <label class="box big">
        <span class="engine">
          <button type="button" class="eng-btn" data-eng-btn aria-haspopup="menu" aria-expanded="false" title="Choose search engine">
            <img src="${engineFavicon(settings.engine)}" alt="" onerror="this.remove()"><span class="nm">${ENGINES[settings.engine].label}</span>${icon('chev')}
          </button>
          <span class="eng-menu" data-eng-menu role="menu" aria-label="Search engine" hidden>
            ${Object.entries(ENGINES).map(([key, eng]) =>
              `<button type="button" role="menuitemradio" data-engine="${key}" aria-checked="${key === settings.engine}"><img src="${engineFavicon(key)}" alt="" onerror="this.remove()"><span>${eng.label}</span></button>`).join('')}
          </span>
        </span>
        <span class="search-ic">${icon('search')}</span>
        <input type="text" placeholder="Search or enter a web address" aria-label="Search or enter a web address">
      </label>
    </form>
    <div class="tiles" data-tiles>
      ${visibleShortcuts().slice(0, tab?.showAllTiles ? undefined : 8).map(([name, url]) => `
        <div class="tile" data-url="${escapeHtml(url)}" tabindex="0" role="link" draggable="true" title="${escapeHtml(name)}">
          <div class="ico"><span class="letter">${escapeHtml(name[0]?.toUpperCase() || '·')}</span><img src="${faviconFor(url)}" alt="" loading="lazy" decoding="async" onload="this.naturalWidth>0 && this.parentNode.classList.add('has-img')" onerror="this.remove()"></div>
          <div class="name">${escapeHtml(name)}</div>
          <div class="actions">
            <button data-edit-tile aria-label="Edit shortcut">${icon('pencil')}</button>
            <button data-del-tile aria-label="Remove shortcut">${icon('x')}</button>
          </div>
        </div>`).join('')}
      ${visibleShortcuts().length > 8 ? `<button class="tile add-tile" data-toggle-tiles>
        <div class="ico">${icon(tab?.showAllTiles ? 'chev' : 'plus')}</div><div class="name">${tab?.showAllTiles ? 'Fewer' : 'All sites'}</div>
      </button>` : ''}
      <button class="tile add-tile" data-add-shortcut>
        <div class="ico">${icon('plus')}</div><div class="name">Add</div>
      </button>
    </div>
    ${recent.length ? `<div class="recent"><h3>Recently visited</h3>${recent.map((h) =>
      `<button class="recent-item" data-shortcut="${escapeHtml(h.url)}"><img src="${faviconFor(h.url)}" alt="" onerror="this.remove()"><span class="r-main"><span class="r-title">${escapeHtml(h.title || h.url)}</span><br><span class="r-host">${escapeHtml(hostOf(h.url))}</span></span></button>`).join('')}</div>` : ''}
    <p class="home-foot">Sites with strict anti-bot checks, passkeys, or DRM video may not load.</p>
  </div>`;
}
function wireHome(tab) {
  const form = tab.pane.querySelector('[data-home-search]');
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    navigate(tab, form.querySelector('input').value);
  });
  form?.querySelector('input')?.focus();

  // Search-engine dropdown (inside the home search box)
  const engBtn = form?.querySelector('[data-eng-btn]');
  const engMenu = form?.querySelector('[data-eng-menu]');
  engBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    const open = engMenu.hidden;
    engMenu.hidden = !open;
    engBtn.setAttribute('aria-expanded', String(open));
  });
  engMenu?.querySelectorAll('[data-engine]').forEach((btn) => btn.addEventListener('click', () => {
    settings.engine = btn.dataset.engine;
    saveSettings();
    engMenu.hidden = true;
    engBtn.setAttribute('aria-expanded', 'false');
    showHome(tab); // refresh selector label + checkmarks
    toast(`Search engine: ${ENGINES[settings.engine].label}`);
  }));

  tab.pane.querySelectorAll('.tile[data-url]').forEach((tile) => {
    tile.addEventListener('click', (e) => {
      if (e.target.closest('[data-edit-tile]') || e.target.closest('[data-del-tile]')) return;
      navigate(tab, tile.dataset.url);
    });
    tile.addEventListener('keydown', (e) => { if (e.key === 'Enter') navigate(tab, tile.dataset.url); });
    tile.querySelector('[data-edit-tile]')?.addEventListener('click', () => {
      const current = visibleShortcuts().find(([, u]) => u === tile.dataset.url);
      if (current) openShortcutDialog({ name: current[0], url: current[1], editUrl: current[1] });
    });
    tile.querySelector('[data-del-tile]')?.addEventListener('click', () => {
      removeShortcut(tile.dataset.url);
      showHome(tab);
    });
    // Drag to reorder
    tile.addEventListener('dragstart', () => { dragUrl = tile.dataset.url; tile.classList.add('dragging'); });
    tile.addEventListener('dragend', () => { tile.classList.remove('dragging'); $$('.tile.drag-over').forEach((el) => el.classList.remove('drag-over')); });
    tile.addEventListener('dragover', (e) => { e.preventDefault(); tile.classList.add('drag-over'); });
    tile.addEventListener('dragleave', () => tile.classList.remove('drag-over'));
    tile.addEventListener('drop', (e) => {
      e.preventDefault();
      if (!dragUrl || dragUrl === tile.dataset.url) return;
      const order = visibleShortcuts().map(([, u]) => u);
      order.splice(order.indexOf(dragUrl), 1);
      order.splice(order.indexOf(tile.dataset.url), 0, dragUrl);
      try { localStorage.setItem('proxio-x.tileOrder', JSON.stringify(order)); } catch {}
      showHome(tab);
    });
  });
  tab.pane.querySelector('[data-add-shortcut]')?.addEventListener('click', () => openShortcutDialog({}));
  tab.pane.querySelector('[data-toggle-tiles]')?.addEventListener('click', () => { tab.showAllTiles = !tab.showAllTiles; showHome(tab); });
  tab.pane.querySelectorAll('[data-shortcut]').forEach((btn) =>
    btn.addEventListener('click', () => navigate(tab, btn.dataset.shortcut)));
}
function removeShortcut(url) {
  const custom = loadCustomShortcuts().filter((s) => s.url !== url);
  saveCustomShortcuts(custom);
  if (custom.length !== loadCustomShortcuts().length || !SHORTCUTS.some(([, u]) => u === url)) return;
  // Built-in: hide it rather than deleting the default.
  const hidden = loadHiddenTiles();
  if (!hidden.includes(url)) try { localStorage.setItem('proxio-x.hiddenTiles', JSON.stringify([...hidden, url])); } catch {}
}
function goBack() { const tab = activeTab(); if (tab.index > 0) { tab.index -= 1; loadUrl(tab, tab.history[tab.index]); } }
function goForward() { const tab = activeTab(); if (tab.index < tab.history.length - 1) { tab.index += 1; loadUrl(tab, tab.history[tab.index]); } }
function refresh() {
  const tab = activeTab();
  if (!tab.url) { showHome(tab); return; }
  loadUrl(tab, tab.history[tab.index] || tab.url);
}
function stopLoading() {
  const tab = activeTab();
  if (!tab?.loading) return;
  stopProgress(tab);
  tab.loading = false;
  if (tab.iframe) tab.iframe.src = 'about:blank';
  renderTabs(); syncToolbar();
}
function startProgress(tab) {
  if (tab.id !== activeTabId) return;
  const bar = $('#loadingBar');
  bar.classList.add('active');
  let pct = 12;
  bar.querySelector('span').style.width = pct + '%';
  clearInterval(tab.progressTimer);
  tab.progressTimer = setInterval(() => {
    pct = Math.min(85, pct + Math.random() * 14);
    bar.querySelector('span').style.width = pct + '%';
  }, 260);
}
function stopProgress(tab) {
  clearInterval(tab.progressTimer);
  if (tab.id === activeTabId) { $('#loadingBar').classList.remove('active'); $('#loadingBar span').style.width = '0'; }
}
function syncToolbar() {
  const tab = activeTab();
  $('#btnBack').disabled = !tab || tab.index <= 0;
  $('#btnForward').disabled = !tab || tab.index >= tab.history.length - 1;
  $('#btnReload').innerHTML = icon(tab?.loading ? 'stop' : 'reload');
  $('#btnReload').title = tab?.loading ? 'Stop loading (Esc)' : 'Reload (Ctrl+R)';
  const isHome = !tab?.url;
  $('#addrIcon').innerHTML = icon(isHome ? 'search' : (/^https:/i.test(tab.url) ? 'lock' : 'globe'));
  // Shield badge: visible when the current site trips the risk heuristics.
  const badge = $('#shieldBadge');
  if (badge && tab?.url) {
    const risk = urlRisk(tab.url);
    badge.classList.toggle('hidden', risk.level === 'safe');
    badge.classList.toggle('warn', risk.level === 'caution');
    badge.classList.toggle('danger', risk.level === 'danger');
    badge.title = risk.level === 'safe' ? 'Site risk' : `Risk: ${risk.reasons.join(', ')}`;
  } else if (badge) {
    badge.classList.add('hidden');
  }
}

/* ── Bookmarks chips ── */
function renderBookmarks() {
  const bar = $('#bookmarksBar');
  const list = loadBookmarks();
  bar.classList.toggle('has', list.length > 0);
  bar.hidden = list.length === 0;
  bar.innerHTML = list.map((b) => `
    <span class="chip">
      <button class="bookmark-open" data-bookmark="${escapeHtml(b.url)}">
        <img src="${faviconFor(b.url)}" alt="" onerror="this.outerHTML='<span class=&quot;fallback&quot;>${escapeHtml(b.name[0]?.toUpperCase() || '·')}</span>'">
        <span>${escapeHtml(b.name)}</span>
      </button>
      <button class="x" data-remove-bookmark="${escapeHtml(b.url)}" aria-label="Remove bookmark">×</button>
    </span>`).join('');
  bar.querySelectorAll('[data-bookmark]').forEach((b) =>
    b.addEventListener('click', () => navigate(activeTab(), b.dataset.bookmark)));
  bar.querySelectorAll('[data-remove-bookmark]').forEach((x) => x.addEventListener('click', () => {
    saveBookmarks(loadBookmarks().filter((b) => b.url !== x.dataset.removeBookmark));
    renderBookmarks(); syncToolbar();
  }));
}

/* ── History panel (slim) ── */
function dayLabel(at) {
  const d = new Date(at), today = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  if (start(d) === start(today)) return 'Today';
  if (start(today) - start(d) === 86400000) return 'Yesterday';
  return d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' });
}
function renderHistory() {
  const list = $('#historyList');
  const query = ($('#historySearch')?.value || '').toLowerCase().trim();
  let items = loadHistory();
  if (query) items = items.filter((h) => `${h.title || ''} ${h.url}`.toLowerCase().includes(query));
  if (!items.length) {
    list.innerHTML = `<p class="empty-note">${settings.history ? 'No history yet. Pages you visit will appear here.' : 'History saving is off. Turn it on in the customize popover to keep a record of visits.'}</p>`;
    return;
  }
  let html = '', lastDay = '';
  items.forEach((h, i) => {
    const day = dayLabel(h.at);
    if (day !== lastDay) { html += `<div class="hist-day">${day}</div>`; lastDay = day; }
    html += `<button class="history-item" data-hist="${escapeHtml(h.url)}">
      <img src="${faviconFor(h.url)}" alt="" onerror="this.remove()">
      <span class="h-main"><span class="h-title">${escapeHtml(h.title || h.url)}</span><br><span class="h-url">${escapeHtml(h.url)}</span></span>
      <span class="h-time">${new Date(h.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</span>
      <span class="hist-del" data-del-hist="${i}" title="Remove">${icon('x')}</span>
    </button>`;
  });
  list.innerHTML = html;
  list.querySelectorAll('[data-hist]').forEach((btn) => btn.addEventListener('click', (e) => {
    if (e.target.closest('[data-del-hist]')) return;
    closeHistory(); navigate(activeTab(), btn.dataset.hist);
  }));
  list.querySelectorAll('[data-del-hist]').forEach((btn) => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    const list = loadHistory();
    list.splice(Number(btn.dataset.delHist), 1);
    localStorage.setItem('proxio-x.history', JSON.stringify(list));
    renderHistory();
  }));
}
/* Drawers are exclusive: opening one closes the others, and the
   shared scrim shows while any drawer is open. */
function syncScrim() {
  const open = !$('#pop').hidden || !$('#historyPanel').hidden || !$('#extPanel').hidden || !$('#taskPanel').hidden;
  $('#scrim').hidden = !open;
}
function closeAllDrawers() { closePop(); closeHistory(); closeExtensions(); closeTasks(); closeDevtools(); }
function openHistory() { closePop(); closeExtensions(); closeTasks(); closeDevtools(); $('#historyPanel').hidden = false; renderHistory(); syncScrim(); }
function closeHistory() { $('#historyPanel').hidden = true; syncScrim(); }

/* ── Settings drawer & menu ── */
function openPop() {
  closeHistory(); closeExtensions(); closeTasks(); closeDevtools();
  $('#pop').hidden = false;
  syncScrim();
}
function closePop() {
  $('#pop').hidden = true;
  syncScrim();
}
function openMenu() { $('#menu').hidden = false; $('#btnMenu').setAttribute('aria-expanded', 'true'); }
function closeMenu() { $('#menu').hidden = true; $('#btnMenu').setAttribute('aria-expanded', 'false'); }
function toggleMenu() { $('#menu').hidden ? openMenu() : closeMenu(); }

/* ── Shortcut dialog ── */
function openShortcutDialog({ name = '', url = '', editUrl = null } = {}) {
  const dlg = $('#shortcutDialog');
  $('#dlgTitle').textContent = editUrl ? 'Edit shortcut' : 'Add shortcut';
  $('#dlgSubmit').textContent = editUrl ? 'Save' : 'Add';
  $('#dlgName').value = name;
  $('#dlgUrl').value = url;
  dlg.dataset.editUrl = editUrl || '';
  dlg.showModal();
  setTimeout(() => $('#dlgName').focus(), 30);
}
function submitShortcutDialog() {
  const dlg = $('#shortcutDialog');
  const name = $('#dlgName').value.trim();
  const url = normalizeUrl($('#dlgUrl').value);
  if (!name || !url) return false;
  const editUrl = dlg.dataset.editUrl;
  let custom = loadCustomShortcuts();
  if (editUrl) {
    const isDefault = SHORTCUTS.some(([, u]) => u === editUrl);
    if (isDefault) {
      // Editing a built-in: unhide it, store a custom override, drop hidden.
      const hidden = loadHiddenTiles().filter((u) => u !== editUrl);
      try { localStorage.setItem('proxio-x.hiddenTiles', JSON.stringify(hidden)); } catch {}
      custom = custom.filter((s) => s.url !== editUrl);
      custom.push({ name, url });
    } else {
      custom = custom.map((s) => (s.url === editUrl ? { name, url } : s));
    }
  } else if (!custom.some((s) => s.url === url)) {
    custom.push({ name, url });
  }
  saveCustomShortcuts(custom);
  const tab = activeTab();
  if (tab?.url === null) showHome(tab);
  toast(editUrl ? 'Shortcut updated' : 'Shortcut added');
  return true;
}

/* ── Game mode ──
   Captures every key at the Proxio-X level and relays it into the active
   tab's website, so game controls (WASD, arrows, space, …) work even
   when focus is on Proxio-X's chrome instead of the page. Proxio-X
   shortcuts (Ctrl/Meta/Alt) and typing in inputs are never relayed.
   Note: relayed events are synthetic (isTrusted === false), so games
   that refuse untrusted input still need the iframe focused. */
let gameHintShown = false;
function setGameMode(on) {
  gameMode = on !== undefined ? on : !gameMode;
  settings.gameMode = gameMode;
  saveSettings();
  gameHintShown = false;
  document.body.classList.toggle('game-mode', gameMode);
  $('#btnGame')?.classList.toggle('on', gameMode);
  $('#btnGame')?.setAttribute('aria-pressed', String(gameMode));
  $('#gameHint')?.classList.toggle('hidden', !gameMode);
  toast(gameMode ? 'Game mode on — all keys are relayed to the website' : 'Game mode off');
  if (gameMode) { try { activeTab()?.iframe?.focus(); } catch {} }
}
function relayKeyEvent(e) {
  if (!gameMode) return;
  const t = document.activeElement;
  if ((t && /INPUT|TEXTAREA|SELECT/.test(t.tagName || '')) || t?.isContentEditable) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const tab = activeTab();
  const win = tab?.iframe?.contentWindow;
  if (!win) return;
  // Relayed events are synthetic (isTrusted === false). If the iframe
  // is not focused, many games ignore them entirely — surface the
  // click-to-focus fallback instead of silently doing nothing.
  if (document.activeElement !== tab.iframe) {
    if (!gameHintShown) {
      gameHintShown = true;
      $('#gameHint')?.classList.remove('hidden');
    }
  } else {
    $('#gameHint')?.classList.add('hidden');
  }
  e.preventDefault();
  e.stopPropagation();
  try {
    const ev = new KeyboardEvent(e.type, {
      key: e.key, code: e.code, location: e.location, repeat: e.repeat,
      shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey,
      bubbles: true, cancelable: true, composed: true,
    });
    Object.defineProperty(ev, 'keyCode', { value: e.keyCode });
    Object.defineProperty(ev, 'which', { value: e.which });
    win.dispatchEvent(ev);
  } catch {}
}

/* ── Private mode ── */
function togglePrivate(force) {
  privateMode = force !== undefined ? force : !privateMode;
  $('#privateBanner').classList.toggle('hidden', !privateMode);
  syncToolbar();
  toast(privateMode ? 'Private browsing on — history and tabs won’t be saved' : 'Private browsing off');
}

/* ── Events ── */
function wireEvents() {
  $('#btnNewTab').addEventListener('click', () => createTab());
  $('#btnBack').addEventListener('click', goBack);
  $('#btnForward').addEventListener('click', goForward);
  $('#btnReload').addEventListener('click', () => { activeTab()?.loading ? stopLoading() : refresh(); });
  $('#btnPrivateOff').addEventListener('click', () => togglePrivate(false));
  // Page info: the lock/globe icon shows the actual upstream address
  // (the address bar may show a search query or a stale value).
  $('#addrIcon').addEventListener('click', () => {
    const panel = $('#pageInfo');
    if (!panel.hidden) { panel.hidden = true; return; }
    const tab = activeTab();
    if (!tab?.url) { toast('No page loaded yet'); return; }
    $('#piUrl').textContent = tab.url;
    $('#piOrigin').textContent = (() => { try { return new URL(tab.url).origin; } catch { return '—'; } })();
    panel.hidden = false;
    loadSiteData(tab);
  });
  $('#btnClearSiteData').addEventListener('click', async () => {
    const tab = activeTab();
    if (!tab?.url) return;
    let host;
    try { host = new URL(tab.url).hostname; } catch { return; }
    try {
      const res = await fetch('/api/site-data/clear', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ host }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed');
      toast(data.cleared ? `${data.cleared} cookie${data.cleared === 1 ? '' : 's'} cleared for ${host}` : `No cookies stored for ${host}`);
      loadSiteData(tab);
    } catch {
      toast('Could not clear site data');
    }
  });

  // Find in page
  $('#findInput').addEventListener('input', (e) => {
    const tab = activeTab();
    if (tab) runFind(tab, e.target.value);
  });
  $('#findInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      focusFindMatch(activeTab(), e.shiftKey ? -1 : 1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      focusFindMatch(activeTab(), 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      focusFindMatch(activeTab(), -1);
    }
  });
  $('#findNext').addEventListener('click', () => focusFindMatch(activeTab(), 1));
  $('#findPrev').addEventListener('click', () => focusFindMatch(activeTab(), -1));
  $('#findClose').addEventListener('click', () => {
    const tab = activeTab();
    if (tab) { clearFindMarks(tab); tab.find = null; }
    $('#findBar').hidden = true;
    $('#findInput').value = '';
    $('#findCount').textContent = '';
  });
  $('#btnCopyUrl').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#piUrl').textContent); toast('Site address copied'); }
    catch { toast('Copy failed'); }
  });
  // Clicking the viewport in game mode hands focus to the website.
  $('#viewport').addEventListener('pointerdown', () => {
    if (gameMode) { try { activeTab()?.iframe?.focus(); } catch {} }
    $('#gameHint')?.classList.add('hidden');
  });
  $('#btnGameHintOff').addEventListener('click', () => $('#gameHint')?.classList.add('hidden'));
  $('#captchaOpenDirect').addEventListener('click', openWithoutProxy);
  $('#captchaDismiss').addEventListener('click', () => $('#captchaNotice')?.classList.add('hidden'));
  // Always installed; no-ops unless game mode is on.
  ['keydown', 'keyup', 'keypress'].forEach((type) => document.addEventListener(type, relayKeyEvent, true));
  $('[data-close-history]').addEventListener('click', closeHistory);
  $('[data-close-extensions]').addEventListener('click', closeExtensions);
  $('[data-close-settings]').addEventListener('click', closePop);
  $('[data-close-tasks]').addEventListener('click', closeTasks);
  $('[data-close-devtools]').addEventListener('click', closeDevtools);
  $('#devRefresh').addEventListener('click', refreshDevtools);
  $('#devClear').addEventListener('click', () => {
    devState.logs.length = 0;
    devState.net.length = 0;
    devState.detailId = null;
    devState.unread.console = 0;
    devState.unread.network = 0;
    updateDevBadges();
    renderDevConsole();
    renderDevNet();
  });
  $$('#devPanel [data-devtab]').forEach((b) => b.addEventListener('click', () => switchDevTab(b.dataset.devtab)));
  $('#devEvalForm').addEventListener('submit', submitDevEval);
  $$('#devLevelSeg button').forEach((b) => b.addEventListener('click', () => {
    devState.level = b.dataset.level;
    $$('#devLevelSeg button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
    renderDevConsole();
  }));
  $('#devConsoleFilter').addEventListener('input', (e) => { devState.logFilter = e.target.value; renderDevConsole(); });
  $('#devNetFilter').addEventListener('input', (e) => { devState.netFilter = e.target.value; renderDevNet(); });
  $('#devNet').addEventListener('click', (e) => {
    const row = e.target.closest('[data-net-id]');
    if (!row) return;
    devState.detailId = row.dataset.netId === devState.detailId ? null : row.dataset.netId;
    renderDevNet();
  });
  $('#devElemSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); devElemSearchSubmit(); }
  });
  $('#devStore').addEventListener('click', (e) => {
    const del = e.target.closest('[data-store-del]');
    if (!del) return;
    const [kind, ...rest] = del.dataset.storeDel.split(':');
    const key = rest.join(':');
    try { devPageWin()?.[kind === 'local' ? 'localStorage' : 'sessionStorage']?.removeItem(key); } catch {}
    renderDevStorage();
  });
  $('#btnNewTask').addEventListener('click', openTaskDialog);
  $('#btnOpenTasks').addEventListener('click', openTasks);
  $('#taskForm').addEventListener('submit', submitTaskDialog);
  $('#taskCancel').addEventListener('click', () => $('#taskDialog').close());
  $('#taskViewerClose').addEventListener('click', closeTaskViewer);
  $('#taskSendForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#taskSendInput');
    const data = input.value.trim();
    if (!data || !viewerTaskId) return;
    try {
      const res = await fetch(`/api/tasks/${viewerTaskId}/send`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data }),
      });
      if (!res.ok) throw new Error('send failed');
      input.value = '';
    } catch { toast('Could not send — task may not be connected'); }
  });
  $$('#accentSeg button').forEach((b) => b.addEventListener('click', () => {
    settings.accent = b.dataset.accentVal; saveSettings(); applySettings();
  }));
  $('#scrim').addEventListener('click', closeAllDrawers);
  $('#historySearch').addEventListener('input', renderHistory);
  $('#paletteInput').addEventListener('input', () => { paletteIndex = 0; renderPalette(); });
  $('#paletteInput').addEventListener('keydown', (e) => {
    const items = paletteItems($('#paletteInput').value);
    if (e.key === 'ArrowDown') { e.preventDefault(); paletteIndex = Math.min(items.length - 1, paletteIndex + 1); renderPalette(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); paletteIndex = Math.max(0, paletteIndex - 1); renderPalette(); }
    else if (e.key === 'Enter') { e.preventDefault(); const item = items[paletteIndex]; closePalette(); item?.run(); }
    else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#palette') && !e.target.closest('#menu') && !e.target.closest('#btnMenu')) closePalette();
  });
  $('#btnMenu').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#menu') && !e.target.closest('#btnMenu')) closeMenu();
    if (!e.target.closest('#pop')) closePop();
    if (!e.target.closest('#pageInfo') && !e.target.closest('#addrIcon')) $('#pageInfo').hidden = true;
    if (!e.target.closest('[data-eng-menu]') && !e.target.closest('[data-eng-btn]')) {
      $$('[data-eng-menu]').forEach((m) => m.hidden = true);
      $$('[data-eng-btn]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
    }
  });

  $$('#menu [data-menu]').forEach((btn) => btn.addEventListener('click', () => {
    const action = btn.dataset.menu;
    closeMenu();
    const tab = activeTab();
    if (action === 'new-tab') createTab();
    if (action === 'private-tab') { togglePrivate(true); createTab(); }
    if (action === 'game-mode') setGameMode();
    if (action === 'reader') openReader(tab);
    if (action === 'bookmark') toggleBookmark(tab);
    if (action === 'bookmarks-export') exportBookmarks();
    if (action === 'bookmarks-import') $('#bookmarkImport').click();
    if (action === 'pin') togglePin(tab);
    if (action === 'fullscreen') toggleFullscreen();
    if (action === 'zoom-in') setZoom(tab, (tab?.zoom || 1) + 0.1);
    if (action === 'zoom-out') setZoom(tab, (tab?.zoom || 1) - 0.1);
    if (action === 'zoom-reset') setZoom(tab, 1);
    if (action === 'download') downloadPage(tab?.url);
    if (action === 'extensions') openExtensions();
    if (action === 'background-task') openTaskDialog();
    if (action === 'tasks') openTasks();
    if (action === 'open-direct') openWithoutProxy();
    if (action === 'devtools') openDevtools();
    if (action === 'palette') openPalette();
    if (action === 'history') openHistory();
    if (action === 'settings' || action === 'about') openPop();
    if (action === 'clear') clearAllData();
  }));

  $('#btnClearAddress').addEventListener('click', () => {
    $('#addressBar').value = ''; $('#btnClearAddress').classList.add('hidden'); $('#addressBar').focus();
  });
  $('#addressForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const tab = activeTab();
    if (!tab) return;
    const value = $('#addressBar').value.trim();
    if (!value) { tab.history = []; tab.index = -1; showHome(tab); return; }
    navigate(tab, value);
  });
  $('#addressBar').addEventListener('input', (e) =>
    $('#btnClearAddress').classList.toggle('hidden', !e.target.value));
  $('#addressBar').addEventListener('focus', (e) => e.target.select());

  $('#setEngine').addEventListener('change', (e) => {
    settings.engine = e.target.value; saveSettings(); applySettings();
    toast(`Search engine: ${ENGINES[settings.engine].label}`);
  });
  $('#setAnimations').addEventListener('change', (e) => { settings.animations = e.target.checked; saveSettings(); applySettings(); });
  $('#setForceEnglish').addEventListener('change', (e) => {
    settings.forceEnglish = e.target.checked;
    saveSettings();
    syncLanguageCookie();
    toast(settings.forceEnglish ? 'English forced for websites' : 'Browser language is used again');
  });
  $('#setHistory').addEventListener('change', (e) => {
    settings.history = e.target.checked; saveSettings();
    if (!settings.history) localStorage.removeItem('proxio-x.history');
    applySettings();
    toast(settings.history ? 'History saving on' : 'History saving off — stored history cleared');
  });
  $('#setRememberTabs').addEventListener('change', (e) => {
    settings.rememberTabs = e.target.checked; saveSettings();
    if (!settings.rememberTabs) localStorage.removeItem('proxio-x.tabs');
  });
  // Safety toggles
  $('#setHttpsOnly').addEventListener('change', (e) => { settings.httpsOnly = e.target.checked; saveSettings(); toast(e.target.checked ? 'HTTPS enforcement on' : 'HTTPS enforcement off'); });
  $('#setVirusProtection').addEventListener('change', (e) => { settings.virusProtection = e.target.checked; saveSettings(); });
  $('#setBlockPopups').addEventListener('change', (e) => { settings.blockPopups = e.target.checked; saveSettings(); });
  // Blocklist manager
  $('#btnAddBlocklist').addEventListener('click', () => {
    const input = $('#blocklistInput');
    const value = input.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!value) return;
    const list = loadBlocklist();
    if (!list.includes(value)) { list.push(value); saveBlocklist(list); }
    input.value = '';
    renderBlocklist();
  });
  $('#blocklistInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#btnAddBlocklist').click(); } });
  // Extensions drawer + privacy dashboard
  $('#btnOpenExtensions').addEventListener('click', openExtensions);
  $('#btnExtExport').addEventListener('click', exportExtensions);
  $('#btnExtImport').addEventListener('click', () => $('#extImportFile').click());
  $('#extImportFile').addEventListener('change', (e) => importExtensionsFile(e.target.files?.[0]));
  $('#bookmarkImport').addEventListener('change', (e) => importBookmarksFile(e.target.files?.[0]));
  $('#extForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('#extName').value.trim();
    const payload = $('#extPayload').value;
    if (!name || !payload.trim()) return;
    const list = loadExtensions();
    list.push({ id: 'custom-' + Date.now(), name, desc: 'Custom extension', type: $('#extType').value, payload, enabled: true });
    saveExtensions(list);
    $('#extForm').reset();
    applyExtensions(); renderExtensions(); syncSafetyStats();
    toast(`Extension “${name}” installed`);
  });
  renderBlocklist();
  syncSafetyStats();
  $('#bgSwatches').addEventListener('click', (e) => {
    const sw = e.target.closest('[data-bg]'); if (!sw) return;
    settings.background = sw.dataset.bg; settings.backgroundImage = ''; settings.backgroundColor = '';
    saveSettings(); applySettings();
    $('#bgMsg').textContent = '';
  });
  $('#bgColor').addEventListener('input', (e) => {
    settings.backgroundColor = e.target.value; settings.backgroundImage = '';
    saveSettings(); applyBackground(); renderBgSwatches();
  });
  $('#bgUpload').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { $('#bgMsg').textContent = 'Image too large (max 2 MB).'; return; }
    const reader = new FileReader();
    reader.onload = () => {
      settings.backgroundImage = String(reader.result);
      settings.backgroundColor = '';
      try { localStorage.setItem('proxio-x.settings', JSON.stringify(settings)); }
      catch { $('#bgMsg').textContent = 'Image too large to store.'; return; }
      applySettings(); $('#bgMsg').textContent = 'Background updated.';
    };
    reader.readAsDataURL(file);
  });

  async function clearAllData() {
    if (!confirm('Clear history, bookmarks, saved tabs, settings and Proxio-X proxy cookies?')) return;
    ['proxio-x.history', 'proxio-x.bookmarks', 'proxio-x.tabs', 'proxio-x.settings', 'proxio-x.shortcuts', 'proxio-x.hiddenTiles', 'proxio-x.tileOrder', 'proxio-x.extensions', 'proxio-x.blocklist']
      .forEach((k) => localStorage.removeItem(k));
    try { await fetch('/api/cookies/clear', { method: 'POST' }); } catch {}
    settings = { ...DEFAULT_SETTINGS };
    saveSettings(); applySettings(); renderBookmarks(); renderHistory();
    const tab = activeTab();
    if (tab) showHome(tab);
    toast('Browsing data cleared');
  }
  $('#btnClearHistory').addEventListener('click', clearHistory);
  $('#btnClearHistory2').addEventListener('click', clearHistory);
  $('#btnClearAll').addEventListener('click', clearAllData);

  // Shortcut dialog
  $('#dlgCancel').addEventListener('click', () => $('#shortcutDialog').close());
  $('#shortcutForm').addEventListener('submit', (e) => {
    e.preventDefault();
    if (submitShortcutDialog()) $('#shortcutDialog').close();
  });

  document.addEventListener('keydown', (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '');
    if (e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'i')) {
      e.preventDefault();
      if (devState.open) closeDevtools(); else openDevtools();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      $('#palette').hidden ? openPalette() : closePalette();
    }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      if (!$('#findBar').hidden && document.activeElement?.id === 'findInput') return;
      openFind();
    }
    else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); setZoom(activeTab(), (activeTab()?.zoom || 1) + 0.1); }
    else if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); setZoom(activeTab(), (activeTab()?.zoom || 1) - 0.1); }
    else if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); setZoom(activeTab(), 1); }
    else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') { e.preventDefault(); togglePin(activeTab()); }
    else if (e.key === 'F11') { e.preventDefault(); toggleFullscreen(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 't') { e.preventDefault(); createTab(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') { e.preventDefault(); if (tabs.length > 1) closeTab(activeTabId); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') { e.preventDefault(); $('#addressBar').focus(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') { e.preventDefault(); refresh(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); toggleBookmark(activeTab()); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); downloadCurrentPage(); }
    else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'n') { e.preventDefault(); togglePrivate(); }
    else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'g') { e.preventDefault(); setGameMode(); }
    else if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 't') {
      e.preventDefault();
      const last = closedTabs.pop();
      if (last) createTab(last.url);
    }
    else if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key)) {
      e.preventDefault();
      const idx = Number(e.key) - 1;
      if (idx < tabs.length) activateTab(tabs[idx].id);
    }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') { e.preventDefault(); openHistory(); }
    else if (e.key === 'F5') { e.preventDefault(); refresh(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'Tab') {
      e.preventDefault();
      const i = tabs.findIndex((t) => t.id === activeTabId);
      activateTab(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id);
    }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
    else if (e.altKey && e.key.toLowerCase() === 'h') { e.preventDefault(); const t = activeTab(); t.history = []; t.index = -1; showHome(t); }
    else if (e.key === 'Escape') {
      if (!$('#findBar').hidden) {
        const tab = activeTab();
        if (tab) { clearFindMarks(tab); tab.find = null; }
        $('#findBar').hidden = true;
        $('#findInput').value = '';
        $('#findCount').textContent = '';
      } else if (typing) document.activeElement.blur();
      else { stopLoading(); closeHistory(); closePop(); closeMenu(); }
    }
  });
}

/* ── Blocklist manager + privacy dashboard ── */
function renderBlocklist() {
  const el = $('#blocklistList');
  if (!el) return;
  const list = loadBlocklist();
  el.innerHTML = list.length
    ? list.map((d) => `<li><span>${escapeHtml(d)}</span><button type="button" data-unblock="${escapeHtml(d)}" aria-label="Remove ${escapeHtml(d)}">×</button></li>`).join('')
    : '<li class="empty">No blocked sites yet.</li>';
  el.querySelectorAll('[data-unblock]').forEach((btn) => btn.addEventListener('click', () => {
    saveBlocklist(loadBlocklist().filter((d) => d !== btn.dataset.unblock));
    renderBlocklist();
  }));
}
async function syncSafetyStats() {
  try {
    const res = await fetch('/api/stats');
    if (res.ok) {
      const s = await res.json();
      const t = $('#statTrackers'), x = $('#statExecs');
      if (t) t.textContent = s.blockedTrackers ?? 0;
      if (x) x.textContent = s.blockedExecutables ?? 0;
    }
  } catch {}
  const ps = $('#privacyStats');
  if (ps) ps.textContent = `History: ${loadHistory().length} · Bookmarks: ${loadBookmarks().length} · Tabs: ${tabs.length} · Blocked sites: ${loadBlocklist().length}`;
}

/* ── Extensions manager ── */
function openExtensions() { closePop(); closeHistory(); closeTasks(); closeDevtools(); renderExtensions(); $('#extPanel').hidden = false; syncScrim(); }
function closeExtensions() { $('#extPanel').hidden = true; syncScrim(); }
function renderExtensions() {
  const installed = loadExtensions();
  const box = $('#extInstalled');
  box.innerHTML = installed.length
    ? installed.map((e) => `
      <div class="ext-item">
        <div class="ext-meta"><b>${escapeHtml(e.name)}</b><span>${escapeHtml(e.desc || e.type)}</span></div>
        <label class="switch"><input type="checkbox" data-ext-toggle="${e.id}" ${e.enabled ? 'checked' : ''} aria-label="Enable ${escapeHtml(e.name)}"><span></span></label>
        <button class="btn small" data-ext-remove="${e.id}" type="button">Remove</button>
      </div>`).join('')
    : '<p class="empty-note">No extensions installed yet. Pick one from the gallery below.</p>';
  box.querySelectorAll('[data-ext-toggle]').forEach((cb) => cb.addEventListener('change', () => {
    saveExtensions(loadExtensions().map((e) => (e.id === cb.dataset.extToggle ? { ...e, enabled: cb.checked } : e)));
    applyExtensions(); syncSafetyStats();
  }));
  box.querySelectorAll('[data-ext-remove]').forEach((btn) => btn.addEventListener('click', () => {
    saveExtensions(loadExtensions().filter((e) => e.id !== btn.dataset.extRemove));
    applyExtensions(); renderExtensions(); syncSafetyStats();
  }));
  const gallery = $('#extGallery');
  gallery.innerHTML = EXTENSION_GALLERY.map((e) => `
    <div class="ext-item">
      <div class="ext-meta"><b>${escapeHtml(e.name)}</b><span>${escapeHtml(e.desc)}</span></div>
      <button class="btn small" data-ext-install="${e.id}" type="button" ${extensionInstalled(e.id) ? 'disabled' : ''}>${extensionInstalled(e.id) ? 'Installed' : 'Install'}</button>
    </div>`).join('');
  gallery.querySelectorAll('[data-ext-install]').forEach((btn) => btn.addEventListener('click', () => {
    const base = galleryExtension(btn.dataset.extInstall);
    if (!base) return;
    const list = loadExtensions();
    list.push({ ...base, enabled: true });
    saveExtensions(list);
    applyExtensions(); renderExtensions(); syncSafetyStats();
    toast(`Extension “${base.name}” installed`);
  }));
}
function exportExtensions() {
  const blob = new Blob([JSON.stringify(loadExtensions(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'proxio-x-extensions.json';
  a.click();
  URL.revokeObjectURL(a.href);
}
function importExtensionsFile(file) {
  if (!file) return;
  file.text().then((text) => {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed.filter((e) => e && e.id && e.name && e.payload) : [];
      if (!list.length) throw new Error('no extensions');
      saveExtensions([...loadExtensions(), ...list.filter((e) => !extensionInstalled(e.id))]);
      applyExtensions(); renderExtensions(); syncSafetyStats();
      toast('Extensions imported');
    } catch { toast('Could not import extensions'); }
  }).catch(() => toast('Could not import extensions'));
}

/* ── Background tasks (server-side; survive closing Proxio-X) ── */
function loadTaskDefs() { try { return JSON.parse(localStorage.getItem('proxio-x.bgTasks') || '[]'); } catch { return []; } }
function saveTaskDefs(defs) { try { localStorage.setItem('proxio-x.bgTasks', JSON.stringify(defs)); } catch {} }
const taskKey = (d) => `${d.type}:${d.url}`;
async function apiTasks() {
  const res = await fetch('/api/tasks');
  if (!res.ok) throw new Error('tasks');
  return (await res.json()).tasks || [];
}
async function createServerTask(def) {
  const res = await fetch('/api/tasks', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(def),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Could not start task');
  }
  return (await res.json()).task;
}
function taskStatusText(t) {
  return { online: 'Online', reconnecting: 'Reconnecting…', connecting: 'Connecting…', offline: 'Offline', unsupported: 'Unsupported' }[t.status] || t.status;
}
function syncTaskCounts(tasks) {
  const running = (tasks || []).filter((t) => ['online', 'reconnecting', 'connecting'].includes(t.status)).length;
  const badge = $('#bgTaskCount');
  if (badge) { badge.hidden = running === 0; badge.textContent = String(running); }
  const hint = $('#taskCount');
  if (hint) hint.textContent = tasks?.length
    ? `${tasks.length} background task${tasks.length === 1 ? '' : 's'} · ${running} running`
    : 'No background tasks running.';
}
function renderTasks(tasks) {
  const list = $('#taskList');
  if (!list) return;
  if (!tasks.length) {
    list.innerHTML = '<p class="empty-note">No background tasks yet. Start one and it will keep running on the server — even when Proxio-X is closed.</p>';
    return;
  }
  list.innerHTML = tasks.map((t) => `
    <div class="task-item">
      <span class="task-dot st-${escapeHtml(t.status || 'unknown')}"></span>
      <div class="task-meta"><b>${escapeHtml(t.name || t.url)}</b>
        <span>${escapeHtml(t.url)}</span>
        <span class="task-sub">${taskStatusText(t)}${t.lastSeen ? ` · last activity ${new Date(t.lastSeen).toLocaleTimeString()}` : ''}${t.lastError ? ` · ${escapeHtml(t.lastError)}` : ''}</span>
      </div>
      <button class="btn small" data-task-view="${t.id}" type="button">View</button>
      <button class="btn small danger" data-task-stop="${t.id}" type="button">Stop</button>
    </div>`).join('');
  list.querySelectorAll('[data-task-view]').forEach((b) => b.addEventListener('click', () => openTaskViewer(b.dataset.taskView)));
  list.querySelectorAll('[data-task-stop]').forEach((b) => b.addEventListener('click', async () => {
    try { await fetch(`/api/tasks/${b.dataset.taskStop}`, { method: 'DELETE' }); } catch {}
    saveTaskDefs(loadTaskDefs().filter((d) => d.id !== b.dataset.taskStop));
    toast('Background task stopped');
    refreshTasks();
  }));
}
async function refreshTasks() {
  try {
    const tasks = await apiTasks();
    renderTasks(tasks);
    syncTaskCounts(tasks);
    return tasks;
  } catch {
    const defs = loadTaskDefs();
    renderTasks(defs.map((d) => ({ ...d, id: d.id || taskKey(d), status: 'unknown', messageCount: 0 })));
    syncTaskCounts(defs.map((d) => ({ ...d, status: 'unknown' })));
    return null;
  }
}
let taskPollTimer = null;
function openTasks() {
  closePop(); closeHistory(); closeExtensions(); closeDevtools();
  $('#taskPanel').hidden = false;
  refreshTasks();
  clearInterval(taskPollTimer);
  taskPollTimer = setInterval(refreshTasks, 10_000);
  syncScrim();
}
function closeTasks() {
  $('#taskPanel').hidden = true;
  clearInterval(taskPollTimer);
  syncScrim();
}
function openTaskDialog() {
  const tab = activeTab();
  const url = tab?.url || '';
  $('#taskType').value = /^https?:\/\//i.test(url) ? 'ping' : 'ws';
  $('#taskUrl').value = url;
  $('#taskName').value = '';
  $('#taskInterval').value = '60';
  $('#taskDialog').showModal();
  setTimeout(() => $('#taskUrl').focus(), 30);
}
async function submitTaskDialog(e) {
  e.preventDefault();
  const def = {
    name: $('#taskName').value.trim(),
    type: $('#taskType').value,
    url: $('#taskUrl').value.trim(),
    intervalMs: Math.max(10_000, Math.min(600_000, (Number($('#taskInterval').value) || 60) * 1000)),
  };
  if (!def.url) return;
  try {
    const task = await createServerTask(def);
    const defs = loadTaskDefs().filter((d) => taskKey(d) !== taskKey(def));
    defs.push({ id: task.id, ...def });
    saveTaskDefs(defs);
    $('#taskDialog').close();
    toast(`Background task started — ${task.name}`);
    refreshTasks();
  } catch (err) {
    toast(err.message || 'Could not start task');
  }
}
let viewerTaskId = null;
let viewerSeq = 0;
let viewerTimer = null;
function closeTaskViewer() {
  clearInterval(viewerTimer);
  viewerTimer = null;
  viewerTaskId = null;
  $('#taskViewer').close();
}
async function openTaskViewer(id) {
  viewerTaskId = id;
  viewerSeq = 0;
  $('#taskLog').innerHTML = '';
  const tasks = await apiTasks().catch(() => []);
  const t = tasks.find((x) => x.id === id);
  $('#taskViewerTitle').textContent = t?.name || 'Background task';
  $('#taskViewerMeta').textContent = t ? `${t.url} · ${taskStatusText(t)}${t.type === 'ws' ? '' : ' · keeps running on the server'}` : '';
  $('#taskSendForm').style.display = t?.type === 'ws' ? '' : 'none';
  $('#taskViewer').showModal();
  const poll = async () => {
    if (!viewerTaskId) return;
    try {
      const res = await fetch(`/api/tasks/${viewerTaskId}/messages?since=${viewerSeq}`);
      if (!res.ok) return;
      const { messages } = await res.json();
      const log = $('#taskLog');
      for (const m of messages) {
        viewerSeq = Math.max(viewerSeq, m.seq);
        const row = document.createElement('div');
        row.className = `task-log-row dir-${m.dir}`;
        const time = new Date(m.at).toLocaleTimeString();
        row.innerHTML = `<span class="task-log-time">${time}</span><span class="task-log-data">${escapeHtml(m.data)}</span>`;
        log.appendChild(row);
      }
      log.scrollTop = log.scrollHeight;
    } catch {}
  };
  poll();
  clearInterval(viewerTimer);
  viewerTimer = setInterval(poll, 1_000);
}

/* ── DevTools (console / network / elements / storage) ── */
const devState = { open: false, tab: 'console', logs: [], net: [], flagTimer: null, level: 'all', logFilter: '', netFilter: '', selNode: null, detailId: null, unread: { console: 0, network: 0, performance: 0 } };
function devPageDoc() { try { return activeTab()?.iframe?.contentDocument || null; } catch { return null; } }
function devPageWin() { try { return activeTab()?.iframe?.contentWindow || null; } catch { return null; } }
function devSetFlag() {
  try { const w = devPageWin(); if (w) w.__proxioXDev = devState.open; } catch {}
}
// Mirror of the shim's devVal for showing eval results.
function devVal(v, depth = 0) {
  try {
    if (v === undefined) return 'undefined';
    if (v === null) return 'null';
    const t = typeof v;
    if (t === 'string') return v;
    if (t === 'number' || t === 'boolean') return String(v);
    if (t === 'function') return `ƒ ${(v.name || 'anonymous')}()`;
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (v instanceof Element) return `<${v.tagName.toLowerCase()}${v.id ? '#' + v.id : ''}>`;
    if (depth > 2) return Array.isArray(v) ? '[…]' : '{…}';
    if (Array.isArray(v)) return `[${v.slice(0, 20).map((x) => devVal(x, depth + 1)).join(', ')}]`;
    const parts = [];
    for (const k in v) {
      if (Object.prototype.hasOwnProperty.call(v, k) && parts.length < 20) parts.push(`${k}: ${devVal(v[k], depth + 1)}`);
    }
    return `{${parts.join(', ')}}`;
  } catch { return '[unserializable]'; }
}
function pushDevLog(level, text, args) {
  devState.logs.push({ level, text, args, t: Date.now() });
  if (devState.logs.length > 500) devState.logs.splice(0, devState.logs.length - 500);
  if (devState.open && devState.tab === 'console') renderDevConsole();
  else bumpDevUnread('console');
}
function pushDevNet(entry) {
  const existing = entry.id && devState.net.find((r) => r.id === entry.id);
  if (existing) Object.assign(existing, entry);
  else devState.net.push(entry);
  if (devState.net.length > 500) devState.net.splice(0, devState.net.length - 500);
  if (devState.open && devState.tab === 'network') renderDevNet();
  else bumpDevUnread('network');
}
function bumpDevUnread(which) {
  if (!devState.open || devState.tab !== which) devState.unread[which] = (devState.unread[which] || 0) + 1;
  updateDevBadges();
}
function updateDevBadges() {
  $$('#devPanel [data-devtab]').forEach((b) => {
    const n = devState.unread[b.dataset.devtab] || 0;
    const el = b.querySelector('.dev-badge');
    if (!el) return;
    el.hidden = !n;
    el.textContent = n > 99 ? '99+' : String(n);
  });
}
function devTime(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function renderDevConsole() {
  const el = $('#devLog');
  if (!el) return;
  const q = devState.logFilter.toLowerCase();
  const rows = devState.logs.filter((l) => {
    if (devState.level === 'error' && l.level !== 'error') return false;
    if (devState.level === 'warn' && l.level !== 'warn') return false;
    if (devState.level === 'log' && (l.level === 'error' || l.level === 'warn')) return false;
    if (q && !l.text.toLowerCase().includes(q)) return false;
    return true;
  });
  el.innerHTML = rows.map((l) => {
    const expand = l.args?.some((a) => a.entries)
      ? `<details class="dev-obj"><summary>▸</summary>${l.args.filter((a) => a.entries).map((a) =>
          `<div class="dev-obj-entries">${a.entries.map(([k, v]) =>
            `<div class="dev-kv"><span class="dev-k">${escapeHtml(k)}:</span> <span class="dev-v">${escapeHtml(v)}</span></div>`).join('')}${a.truncated ? '<div class="dev-kv dev-more">…</div>' : ''}</div>`).join('')}</details>`
      : '';
    return `<div class="dev-row lv-${escapeHtml(l.level)}"><span class="dev-time">${devTime(l.t)}</span><span class="dev-text">${escapeHtml(l.text)}</span>${expand}</div>`;
  }).join('') || '<p class="empty-note">Console is empty. Interact with the page, or evaluate JavaScript below.</p>';
  el.scrollTop = el.scrollHeight;
}
function netStatusCls(s) { return s === 0 ? 'bad' : s === 'closed' ? 'warn' : s >= 400 ? 'bad' : s >= 300 ? 'warn' : 'ok'; }
function renderDevNet() {
  const el = $('#devNet');
  if (!el) return;
  const q = devState.netFilter.toLowerCase();
  const rows = devState.net.filter((r) => !q || `${r.method} ${r.url} ${r.status}`.toLowerCase().includes(q));
  el.innerHTML = rows.map((r) =>
    `<button type="button" class="net-row${r.id === devState.detailId ? ' active' : ''}" data-net-id="${escapeHtml(r.id || '')}" title="${escapeHtml(r.url || '')}"><span class="net-method">${escapeHtml(r.method || 'GET')}</span><span class="net-url">${escapeHtml(r.url || '')}</span>${r.type === 'websocket' ? '<span class="net-type">WS</span>' : ''}<span class="net-status st-${netStatusCls(r.status)}">${escapeHtml(String(r.error ? '✕' : (r.status ?? '')))}</span><span class="net-ms">${r.ms != null ? r.ms + 'ms' : ''}</span></button>`).join('')
    || '<p class="empty-note">No requests captured yet. Requests made while DevTools is open appear here.</p>';
  renderDevNetDetail();
}
function renderDevNetDetail() {
  const el = $('#devNetDetail');
  if (!el) return;
  const r = devState.net.find((x) => x.id === devState.detailId);
  if (!r) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const heads = (label, list) => list?.length
    ? `<h4 class="dev-h4">${label}</h4>${list.map(([k, v]) => `<div class="dev-kv"><span class="dev-k">${escapeHtml(k)}:</span> <span class="dev-v">${escapeHtml(v)}</span></div>`).join('')}`
    : '';
  const frames = r.frames?.length
    ? `<h4 class="dev-h4">WebSocket frames</h4>${r.frames.map((f) =>
        `<div class="net-frame${f.dir === 'out' ? ' dir-out' : ''}"><span class="dev-time">${devTime(f.t)}</span><span class="dev-arrow">${f.dir === 'out' ? '↑' : '↓'}</span><span class="dev-v">${escapeHtml(f.text)}</span></div>`).join('')}`
    : '';
  const body = r.body != null ? `<h4 class="dev-h4">Response body${r.truncated ? ' (truncated)' : ''}</h4><pre class="dev-body">${escapeHtml(r.body)}</pre>` : '';
  el.innerHTML = `
    <div class="dev-net-head"><button type="button" class="icon-btn small" id="devNetClose" aria-label="Close details"><svg class="ic"><use href="#i-x"/></svg></button><b>${escapeHtml(r.method || '')} ${escapeHtml(r.url || '')}</b></div>
    <div class="dev-kv"><span class="dev-k">Status:</span> <span class="net-status st-${netStatusCls(r.status)}">${escapeHtml(r.error ? `${r.status || ''} ${r.error}` : String(r.status ?? ''))}</span></div>
    <div class="dev-kv"><span class="dev-k">Type:</span> <span class="dev-v">${escapeHtml(r.type || '—')}</span></div>
    <div class="dev-kv"><span class="dev-k">Duration:</span> <span class="dev-v">${r.ms != null ? r.ms + 'ms' : '—'}</span></div>
    ${heads('Request headers', r.reqHeaders)}
    ${heads('Response headers', r.resHeaders)}
    ${body}${frames}`;
  $('#devNetClose')?.addEventListener('click', () => { devState.detailId = null; renderDevNet(); });
  el.scrollTop = 0;
}
let devDetails = new Map();
function devNode(el, depth) {
  const isSel = el === devState.selNode;
  const onPath = !!(devState.selNode && !isSel && el.contains(devState.selNode));
  const details = document.createElement('details');
  devDetails.set(el, details);
  details.className = 'dev-el' + (isSel ? ' sel' : '');
  const summary = document.createElement('summary');
  summary.addEventListener('click', () => selectDevNode(el, { fromTree: true }));
  const tag = document.createElement('span');
  tag.className = 'dev-tag';
  const cls = el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : '';
  tag.textContent = `<${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls}>`;
  summary.appendChild(tag);
  const n = el.children.length;
  if (n) {
    const count = document.createElement('span');
    count.className = 'dev-count';
    count.textContent = n;
    summary.appendChild(count);
  } else if (el.textContent?.trim()) {
    const snippet = document.createElement('span');
    snippet.className = 'dev-snippet';
    snippet.textContent = el.textContent.trim().slice(0, 80);
    summary.appendChild(snippet);
  }
  details.appendChild(summary);
  if (n) {
    const kids = document.createElement('div');
    kids.className = 'dev-kids';
    const eager = depth < 2 || onPath || isSel;
    if (eager) {
      details.open = true;
      const childDepth = depth < 2 ? depth + 1 : 0;
      for (const c of el.children) kids.appendChild(devNode(c, childDepth));
    } else {
      // Lazy: grandchildren render the first time the node expands.
      kids.textContent = '…';
      details.addEventListener('toggle', () => {
        if (details.open && kids.dataset.done !== '1') {
          kids.dataset.done = '1';
          kids.textContent = '';
          for (const c of el.children) kids.appendChild(devNode(c, 0));
        }
      }, { once: true });
    }
    details.appendChild(kids);
  }
  return details;
}
function renderDevTree() {
  const el = $('#devTree');
  if (!el) return;
  const doc = devPageDoc();
  if (!doc?.documentElement) { el.innerHTML = '<p class="empty-note">No page loaded in this tab.</p>'; devState.selNode = null; renderDevSel(); return; }
  el.innerHTML = '';
  devDetails = new Map();
  el.appendChild(devNode(doc.documentElement, 0));
  const sel = devDetails.get(devState.selNode);
  sel?.scrollIntoView({ block: 'nearest' });
}
function renderDevSel() {
  const el = $('#devSel');
  if (!el) return;
  const node = devState.selNode;
  if (!node || node.nodeType !== 1) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  const attrs = [...node.attributes].map((a) =>
    `<div class="dev-kv"><span class="dev-k">${escapeHtml(a.name)}</span><span class="dev-v">${escapeHtml(String(a.value).slice(0, 200))}</span></div>`).join('');
  const props = ['display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color', 'font-size', 'font-weight', 'border-radius'];
  let styles = '';
  try {
    const cs = devPageWin().getComputedStyle(node);
    styles = props.map((p) => `<div class="dev-kv"><span class="dev-k">${p}</span><span class="dev-v">${escapeHtml(cs.getPropertyValue(p) || '')}</span></div>`).join('');
  } catch {}
  const cls = node.classList.length ? `.${[...node.classList].slice(0, 3).join('.')}` : '';
  el.innerHTML = `<h4 class="dev-h4">&lt;${escapeHtml(node.tagName.toLowerCase())}${node.id ? '#' + escapeHtml(node.id) : ''}${escapeHtml(cls)}&gt;</h4>
    ${attrs ? `<h5 class="dev-h5">Attributes</h5>${attrs}` : '<p class="empty">No attributes.</p>'}
    <h5 class="dev-h5">Computed styles</h5>${styles}`;
}
function selectDevNode(node, opts = {}) {
  if (!node || node.nodeType !== 1) return false;
  devState.selNode = node;
  if (!opts.fromTree) switchDevTab('elements');
  else {
    $$('#devTree .dev-el.sel').forEach((d) => d.classList.remove('sel'));
    const d = devDetails.get(node);
    if (d) { d.classList.add('sel'); d.scrollIntoView({ block: 'nearest' }); }
  }
  renderDevSel();
  return true;
}
function devElemSearchSubmit() {
  const q = $('#devElemSearch').value.trim();
  if (!q) return;
  const doc = devPageDoc();
  if (!doc) { pushDevLog('error', 'No page loaded in this tab.'); return; }
  try {
    const node = doc.querySelector(q);
    if (!node) { pushDevLog('warn', `No element matches ${q}`); return; }
    pushDevLog('input', `inspect(${q})`);
    selectDevNode(node);
  } catch (err) { pushDevLog('error', String((err && err.message) || err)); }
}
async function renderDevStorage() {
  const el = $('#devStore');
  if (!el) return;
  const tab = activeTab();
  let host = '';
  try { host = tab?.url ? new URL(tab.url).hostname : ''; } catch {}
  const cookies = [];
  if (host) {
    try {
      const res = await fetch(`/api/site-data?host=${encodeURIComponent(host)}`);
      const data = await res.json();
      if (res.ok) cookies.push(...(data.cookies || []));
    } catch {}
  }
  const collect = (kind) => {
    const out = [];
    try {
      const s = devPageWin()?.[kind];
      for (let i = 0; s && i < s.length; i++) {
        const k = s.key(i);
        out.push([k, String(s.getItem(k)).slice(0, 120)]);
      }
    } catch {}
    return out;
  };
  const local = collect('localStorage');
  const session = collect('sessionStorage');
  const section = (label, kind, rows) => `<h4 class="dev-h4">${label}${rows.length ? ` <span class="dev-count-badge">${rows.length}</span>` : ''}</h4>${
    rows.length
      ? rows.map(([k, v]) => `<div class="store-row"><div class="store-line"><span class="store-name">${escapeHtml(k)}</span><button type="button" class="store-del" data-store-del="${kind}:${escapeHtml(k)}" aria-label="Delete ${escapeHtml(k)}">×</button></div><span class="store-value">${escapeHtml(v)}</span></div>`).join('')
      : '<p class="empty">No entries.</p>'}`;
  el.innerHTML = `
    <h4 class="dev-h4">Cookies${host ? ` — ${escapeHtml(host)}` : ''} <button type="button" class="btn small" id="devClearCookies">Clear site cookies</button></h4>
    ${cookies.length
      ? cookies.map((c) => `<div class="store-row"><span class="store-name">${escapeHtml(c.name)}</span><span class="store-value">${escapeHtml(c.domain)} · ${escapeHtml(c.path)}${c.secure ? ' · Secure' : ''}</span></div>`).join('')
      : '<p class="empty">No cookies stored for this site.</p>'}
    ${section('Local storage', 'local', local)}
    ${section('Session storage', 'session', session)}`;
  $('#devClearCookies')?.addEventListener('click', async () => {
    if (!host) { toast('No site loaded'); return; }
    try {
      const res = await fetch('/api/site-data/clear', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ host }) });
      if (!res.ok) throw new Error();
      toast(`Cleared cookies for ${host}`);
      renderDevStorage();
    } catch { toast('Could not clear cookies'); }
  });
}
function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
function renderDevPerf() {
  const el = $('#devPerf');
  if (!el) return;
  const w = devPageWin();
  if (!w?.performance?.getEntriesByType) { el.innerHTML = '<p class="empty-note">Performance data is not available for this page.</p>'; return; }
  let nav = null;
  try { nav = w.performance.getEntriesByType('navigation')[0] || null; } catch {}
  let res = [];
  try { res = w.performance.getEntriesByType('resource') || []; } catch {}
  const mem = w.performance.memory;
  const kb = (ms) => (ms != null ? `${Math.round(ms)}ms` : '—');
  const navRows = nav
    ? [['TTFB', nav.responseStart], ['DOM content loaded', nav.domContentLoadedEventEnd], ['DOM interactive', nav.domInteractive], ['Load event', nav.loadEventEnd]]
        .map(([k, v]) => `<div class="dev-kv"><span class="dev-k">${k}</span><span class="dev-v">${kb(v)}</span></div>`).join('')
    : '';
  const resRows = res.slice().sort((a, b) => (b.duration || 0) - (a.duration || 0)).slice(0, 50).map((r) =>
    `<div class="net-row"><span class="net-method">${escapeHtml(r.initiatorType || '')}</span><span class="net-url" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span><span class="net-ms">${kb(r.duration)}</span><span class="net-ms">${fmtBytes(r.transferSize)}</span></div>`).join('');
  el.innerHTML = `
    <h4 class="dev-h4">Page load</h4>
    ${navRows || '<p class="empty">No navigation timing for this page.</p>'}
    ${mem ? `<h4 class="dev-h4">Memory</h4><div class="dev-kv"><span class="dev-k">JS heap used</span><span class="dev-v">${fmtBytes(mem.usedJSHeapSize)}</span></div><div class="dev-kv"><span class="dev-k">JS heap limit</span><span class="dev-v">${fmtBytes(mem.jsHeapSizeLimit)}</span></div>` : ''}
    <h4 class="dev-h4">Slowest resources <span class="dev-count-badge">${res.length} total</span></h4>
    ${resRows || '<p class="empty">No resource timing entries.</p>'}`;
}
function switchDevTab(name) {
  devState.tab = name;
  devState.unread[name] = 0;
  updateDevBadges();
  $$('#devPanel [data-devtab]').forEach((b) => {
    const on = b.dataset.devtab === name;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#devConsole').hidden = name !== 'console';
  $('#devNetwork').hidden = name !== 'network';
  $('#devElements').hidden = name !== 'elements';
  $('#devStorage').hidden = name !== 'storage';
  $('#devPerformance').hidden = name !== 'performance';
  if (name === 'console') renderDevConsole();
  else if (name === 'network') renderDevNet();
  else if (name === 'elements') renderDevTree();
  else if (name === 'storage') renderDevStorage();
  else if (name === 'performance') renderDevPerf();
}
function refreshDevtools() { switchDevTab(devState.tab); }
function openDevtools() {
  closePop(); closeHistory(); closeExtensions(); closeTasks();
  devState.open = true;
  $('#devPanel').hidden = false;
  devSetFlag();
  clearInterval(devState.flagTimer);
  // Navigations replace the document; keep re-arming the capture flag.
  devState.flagTimer = setInterval(devSetFlag, 1000);
  refreshDevtools();
  syncScrim();
}
function closeDevtools() {
  $('#devPanel').hidden = true;
  devState.open = false;
  clearInterval(devState.flagTimer);
  devSetFlag();
  syncScrim();
}
function submitDevEval(e) {
  e.preventDefault();
  const input = $('#devEvalInput');
  const code = input.value.trim();
  if (!code) return;
  input.value = '';
  pushDevLog('input', `› ${code}`);
  const w = devPageWin();
  if (!w) { pushDevLog('error', 'No page is loaded in this tab.'); return; }
  try {
    // Command-line API, like Chrome DevTools: $, $$, keys, values,
    // copy(text), inspect(el) — plus the page's own globals.
    const fn = new w.Function('$', '$$', 'keys', 'values', 'copy', 'inspect', 'code', 'return eval(code);');
    const result = fn(
      (sel) => w.document.querySelector(sel),
      (sel) => w.document.querySelectorAll(sel),
      (o) => Object.keys(o || {}),
      (o) => Object.values(o || {}),
      (text) => { try { navigator.clipboard?.writeText(String(text)); pushDevLog('log', 'Copied to clipboard.'); } catch { pushDevLog('warn', 'Clipboard unavailable.'); } },
      (el) => { if (!selectDevNode(el)) pushDevLog('warn', 'inspect() needs an element.'); },
      code
    );
    pushDevLog('output', devVal(result));
  } catch (err) { pushDevLog('error', String((err && err.message) || err)); }
}
// Stream console/network events from proxied pages into the panel.
window.addEventListener('message', (e) => {
  const d = e && e.data;
  if (!d || d.source !== 'proxio-x-devtools') return;
  if (d.kind === 'console') pushDevLog(d.level === 'debug' ? 'log' : d.level, String(d.text || ''), d.args);
  else if (d.kind === 'network') pushDevNet(d);
  else if (d.kind === 'netbody') {
    const r = devState.net.find((x) => x.id === d.id);
    if (r) {
      r.body = d.body; r.truncated = d.truncated;
      if (devState.open && devState.tab === 'network' && devState.detailId === d.id) renderDevNetDetail();
    }
  } else if (d.kind === 'netframe') {
    const r = devState.net.find((x) => x.id === d.id);
    if (r) {
      (r.frames ||= []).push({ dir: d.dir, text: d.text, t: d.t });
      if (devState.open && devState.tab === 'network' && devState.detailId === d.id) renderDevNetDetail();
    }
  }
});

/* ── Command palette (Ctrl+K) ── */
let paletteIndex = 0;
function paletteItems(query) {
  const q = query.toLowerCase().trim();
  const match = (s) => !q || String(s).toLowerCase().includes(q);
  const items = [];
  for (const t of tabs) if (match(t.title) || match(t.url || '')) items.push({ label: `Tab: ${t.title || t.url}`, run: () => activateTab(t.id) });
  for (const b of loadBookmarks()) if (match(b.name) || match(b.url)) items.push({ label: `Bookmark: ${b.name}`, run: () => navigate(activeTab(), b.url) });
  for (const h of loadHistory().slice(0, 50)) if (match(h.title) || match(h.url)) items.push({ label: `History: ${h.title || h.url}`, run: () => navigate(activeTab(), h.url) });
  const actions = [
    ['New tab', () => createTab()],
    ['Private tab', () => { togglePrivate(true); createTab(); }],
    ['Game mode', () => setGameMode()],
    ['Find in page', () => openFind()],
    ['Download page as .zip', () => downloadCurrentPage()],
    ['Reader view', () => openReader(activeTab())],
    ['Extensions', () => openExtensions()],
    ['History', () => openHistory()],
    ['Settings', () => openPop()],
    ['Home', () => { const t = activeTab(); t.history = []; t.index = -1; showHome(t); }],
  ];
  for (const [label, run] of actions) if (match(label)) items.push({ label: `Action: ${label}`, run });
  return items.slice(0, 30);
}
function renderPalette() {
  const list = $('#paletteList');
  const items = paletteItems($('#paletteInput').value);
  paletteIndex = Math.min(paletteIndex, Math.max(0, items.length - 1));
  list.innerHTML = items.map((it, i) => `<li data-palette-item="${i}" class="${i === paletteIndex ? 'active' : ''}">${escapeHtml(it.label)}</li>`).join('') || '<li class="empty">No results</li>';
  list.querySelectorAll('[data-palette-item]').forEach((el) => el.addEventListener('click', () => {
    const item = items[Number(el.dataset.paletteItem)];
    closePalette();
    if (item) item.run();
  }));
}
function openPalette() {
  $('#palette').hidden = false;
  $('#paletteInput').value = '';
  paletteIndex = 0;
  renderPalette();
  $('#paletteInput').focus();
}
function closePalette() { $('#palette').hidden = true; }

/* ── Reader view ── */
function openReader(tab) {
  const doc = tab?.iframe?.contentDocument;
  if (!doc || !doc.body) { toast('No page loaded yet'); return; }
  // Pick the container with the most text (article > main > body).
  const candidates = [...doc.querySelectorAll('article, main, [role="article"]')];
  candidates.push(doc.body);
  let best = null, bestLen = 0;
  for (const c of candidates) {
    const text = c.innerText || '';
    if (text.length > bestLen) { bestLen = text.length; best = c; }
  }
  if (!best || bestLen < 200) { toast('No readable article found on this page'); return; }
  const title = doc.title || tab.title || '';
  const paragraphs = [...best.querySelectorAll('p, h1, h2, h3, li')].map((p) => p.innerText?.trim()).filter(Boolean);
  const body = paragraphs.length ? paragraphs : [best.innerText];
  const reader = document.createElement('div');
  reader.className = 'reader';
  reader.innerHTML = `<button class="reader-close" aria-label="Close reader view">${icon('x')}</button>
    <h1>${escapeHtml(title)}</h1>
    ${body.map((p) => `<p>${escapeHtml(p)}</p>`).join('')}`;
  reader.querySelector('.reader-close').addEventListener('click', () => {
    tab.pane.innerHTML = '';
    const iframe = document.createElement('iframe');
    iframe.src = proxyUrl(tab.history[tab.index] || tab.url);
    iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals allow-presentation allow-pointer-lock allow-orientation-lock');
    iframe.setAttribute('allow', 'camera; microphone; geolocation; clipboard-write; autoplay; encrypted-media; fullscreen');
    iframe.addEventListener('load', () => onIframeLoad(tab));
    tab.iframe = iframe;
    tab.pane.appendChild(iframe);
  });
  tab.pane.innerHTML = '';
  tab.pane.appendChild(reader);
  tab.iframe = null;
}

/* ── Bookmark import / export (Netscape HTML) ── */
function exportBookmarks() {
  const items = loadBookmarks().map((b) => `        <DT><A HREF="${b.url}" ADD_DATE="${Math.floor(Date.now() / 1000)}">${escapeHtml(b.name)}</A></DT>`).join('\n');
  const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<!-- This is an Netscape bookmark export file -->\n<HEAD><TITLE>Bookmarks</TITLE></HEAD>\n<BODY>\n<H1>Bookmarks</H1>\n<DL><p>\n${items}\n</DL><p>\n</BODY>\n</HTML>\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  a.download = 'proxio-x-bookmarks.html';
  a.click();
  URL.revokeObjectURL(a.href);
}
function importBookmarksFile(file) {
  if (!file) return;
  file.text().then((text) => {
    const found = [];
    for (const m of text.matchAll(/<A[^>]*HREF="([^"]+)"[^>]*>([^<]*)<\/A>/gi)) {
      if (/^https?:\/\//i.test(m[1])) found.push({ name: m[2].trim() || m[1], url: m[1] });
    }
    if (!found.length) { toast('No bookmarks found in that file'); return; }
    const existing = new Set(loadBookmarks().map((b) => b.url));
    saveBookmarks([...loadBookmarks(), ...found.filter((b) => !existing.has(b.url))]);
    renderBookmarks();
    toast(`Imported ${found.length} bookmark${found.length === 1 ? '' : 's'}`);
  }).catch(() => toast('Could not import bookmarks'));
}

/* ── Boot ── */
function init() {
  applySettings();
  applyExtensions();
  wireEvents();
  renderBookmarks();
  let restored = false;
  if (settings.rememberTabs) {
    try {
      const saved = JSON.parse(localStorage.getItem('proxio-x.tabs') || '[]');
      if (Array.isArray(saved) && saved.length) {
        saved.slice(0, 12).forEach(({ url, title, pinned, zoom }) => {
          const tab = createTab();
          if (url && title) tab.title = title;
          tab.pinned = Boolean(pinned);
          if (zoom) tab.zoom = zoom;
          if (url) navigate(tab, url);
        });
        restored = true;
      }
    } catch {}
  }
  if (!restored) createTab();
  // Re-register saved background tasks so they resume on the server
  // after Proxio-X was closed (the server dedupes by type+URL).
  (async () => {
    for (const def of loadTaskDefs()) {
      try { await createServerTask(def); } catch {}
    }
    refreshTasks();
  })();
}


init();
