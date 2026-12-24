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
  theme: 'dark', engine: 'duckduckgo', animations: true,
  history: true, rememberTabs: true, background: 'black',
  backgroundColor: '', backgroundImage: '', gameMode: false,
  forceEnglish: true,
};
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
function effectiveTheme() {
  if (settings.theme === 'system') return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  return settings.theme === 'light' ? 'light' : 'dark';
}
function applySettings() {
  document.documentElement.dataset.theme = effectiveTheme();
  document.body.classList.toggle('no-animations', !settings.animations);
  gameMode = settings.gameMode === true;
  document.body.classList.toggle('game-mode', gameMode);
  $('#btnGame')?.classList.toggle('on', gameMode);
  $('#btnGame')?.setAttribute('aria-pressed', String(gameMode));
  $$('#themeSeg button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.themeVal === settings.theme)));
  $('#setEngine').value = settings.engine;
  $('#setAnimations').checked = settings.animations;
  $('#setForceEnglish').checked = settings.forceEnglish;
  syncLanguageCookie();
  $('#setHistory').checked = settings.history;
  $('#setRememberTabs').checked = settings.rememberTabs;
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
matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', () => {
  if (settings.theme === 'system') applySettings();
});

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
  return /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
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
  if (/^https?:\/\//i.test(input)) return input;
  if (isUrlLike(input)) return 'https://' + input;
  // Google search localizes by Accept-Language; pin hl=en when English
  // is forced so results stay English even with a saved French cookie.
  if (settings.forceEnglish && settings.engine === 'google') {
    return 'https://www.google.com/search?hl=en&q=' + encodeURIComponent(input);
  }
  return (ENGINES[settings.engine]?.url || ENGINES.duckduckgo.url) + encodeURIComponent(input);
}
function navigate(tab, input) {
  const target = parseInput(input);
  if (!target) return;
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
    } catch {}
  }, 60);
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
  tab.pane.innerHTML = homeHtml();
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
function homeHtml() {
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
    <div class="home-brand"><svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#111111"/><g fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round"><path d="M20 20h24a6 6 0 0 1 6 6v6a10 10 0 0 1-10 10H28a8 8 0 0 1-8-8v-8a8 8 0 0 1 8-8h4"/><circle cx="44" cy="42" r="5" fill="#fff" stroke="none"/></g></svg>Proxio-X</div>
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
      ${visibleShortcuts().map(([name, url], i) => `
        <div class="tile" data-url="${escapeHtml(url)}" tabindex="0" role="link" draggable="true" title="${escapeHtml(name)}" style="animation-delay:${i * 35}ms">
          <div class="ico"><span class="letter">${escapeHtml(name[0]?.toUpperCase() || '·')}</span><img src="${faviconFor(url)}" alt="" loading="lazy" decoding="async" onload="this.naturalWidth>0 && this.parentNode.classList.add('has-img')" onerror="this.remove()"></div>
          <div class="name">${escapeHtml(name)}</div>
          <div class="actions">
            <button data-edit-tile aria-label="Edit shortcut">${icon('pencil')}</button>
            <button data-del-tile aria-label="Remove shortcut">${icon('x')}</button>
          </div>
        </div>`).join('')}
      <button class="tile add-tile" data-add-shortcut>
        <div class="ico">${icon('plus')}</div><div class="name">Add</div>
      </button>
    </div>
    ${recent.length ? `<div class="recent"><h3>Recently visited</h3>${recent.map((h) =>
      `<button class="recent-item" data-shortcut="${escapeHtml(h.url)}"><img src="${faviconFor(h.url)}" alt="" onerror="this.remove()"><span class="r-main"><span class="r-title">${escapeHtml(h.title || h.url)}</span><br><span class="r-host">${escapeHtml(hostOf(h.url))}</span></span></button>`).join('')}</div>` : ''}
    <p class="home-foot">Pages load through the Proxio-X server, so sites that block<br>direct embedding can still open here. Not every site will work.</p>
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
  if (tab.id === activeTabId) $('#loadingBar span').style.width = '0';
}
function syncToolbar() {
  const tab = activeTab();
  $('#btnBack').disabled = !tab || tab.index <= 0;
  $('#btnForward').disabled = !tab || tab.index >= tab.history.length - 1;
  $('#btnReload').innerHTML = icon(tab?.loading ? 'stop' : 'reload');
  $('#btnReload').title = tab?.loading ? 'Stop loading (Esc)' : 'Reload (Ctrl+R)';
  const isHome = !tab?.url;
  $('#addrIcon').innerHTML = icon(isHome ? 'search' : (/^https:/i.test(tab.url) ? 'lock' : 'globe'));
  const bookmarked = Boolean(tab?.url && isBookmarked(tab.url));
  $('#btnStar').classList.toggle('on', bookmarked);
  $('#btnStar').innerHTML = icon(bookmarked ? 'star-fill' : 'star');
  $('#btnStar').title = bookmarked ? 'Remove bookmark' : 'Bookmark this page';
  $('#btnPrivate').classList.toggle('on', privateMode);
  // Pencil FAB only on the new-tab page, like IProxy.
  $('#penBtn').classList.toggle('hidden', !isHome);
  $('#penBtn').setAttribute('aria-expanded', String(!$('#pop').hidden));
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
  const items = loadHistory();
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
function openHistory() { $('#historyPanel').hidden = false; renderHistory(); }
function closeHistory() { $('#historyPanel').hidden = true; }

/* ── Popover & menu ── */
function openPop() {
  $('#pop').hidden = false;
  $('#penBtn').setAttribute('aria-expanded', 'true');
}
function closePop() {
  $('#pop').hidden = true;
  $('#penBtn').setAttribute('aria-expanded', 'false');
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
  $('#btnHome').addEventListener('click', () => { const t = activeTab(); t.history = []; t.index = -1; showHome(t); });
  $('#btnReload').addEventListener('click', () => { activeTab()?.loading ? stopLoading() : refresh(); });
  $('#btnPrivate').addEventListener('click', () => togglePrivate());
  $('#btnPrivateOff').addEventListener('click', () => togglePrivate(false));
  $('#btnGame').addEventListener('click', () => setGameMode());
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
  // Always installed; no-ops unless game mode is on.
  ['keydown', 'keyup', 'keypress'].forEach((type) => document.addEventListener(type, relayKeyEvent, true));
  $('#btnHistory').addEventListener('click', openHistory);
  $('[data-close-history]').addEventListener('click', closeHistory);
  $('#btnStar').addEventListener('click', () => toggleBookmark(activeTab()));
  $('#btnMenu').addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#menu') && !e.target.closest('#btnMenu')) closeMenu();
    if (!e.target.closest('#pop') && !e.target.closest('#penBtn')) closePop();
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
    if (action === 'bookmark') toggleBookmark(tab);
    if (action === 'pin') togglePin(tab);
    if (action === 'fullscreen') toggleFullscreen();
    if (action === 'zoom-in') setZoom(tab, (tab?.zoom || 1) + 0.1);
    if (action === 'zoom-out') setZoom(tab, (tab?.zoom || 1) - 0.1);
    if (action === 'zoom-reset') setZoom(tab, 1);
    if (action === 'download') downloadPage(tab?.url);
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

  // Pencil FAB + popover
  $('#penBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#pop').hidden ? openPop() : closePop(); });
  $$('#themeSeg button').forEach((b) => b.addEventListener('click', () => {
    settings.theme = b.dataset.themeVal; saveSettings(); applySettings();
  }));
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
    ['proxio-x.history', 'proxio-x.bookmarks', 'proxio-x.tabs', 'proxio-x.settings', 'proxio-x.shortcuts', 'proxio-x.hiddenTiles', 'proxio-x.tileOrder']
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
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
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

/* ── Boot ── */
function init() {
  applySettings();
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
  dismissSplash();
}

/* Splash: shown on every load, then fades out (or disappears at once
   when animations are off). Never blocks the UI for long. */
function dismissSplash() {
  const splash = $('#splash');
  if (!splash) return;
  const hide = () => {
    if (!settings.animations) { splash.remove(); return; }
    splash.classList.add('hide');
    setTimeout(() => splash.remove(), 420);
  };
  if (document.readyState === 'complete') hide();
  else window.addEventListener('load', hide, { once: true });
  setTimeout(hide, 1600); // safety net: never trap the user behind it
  splash.addEventListener('click', hide, { once: true });
}

init();
