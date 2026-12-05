// Example module "Dashboard" (2.36): vaults, recently opened notes and the learning state at a glance.
// Everything goes through the SDK (`vault`, from /api/v1/module-sdk/v1.js); the page itself has no network.
// Sub-address: #/m/dashboard/vault/<id> shows only that vault's notes (vault.navigate / vault.onRoute).

const TEXT = {
  de: {
    hello: ['Guten Morgen', 'Guten Tag', 'Guten Abend'],
    compact: 'Kompakt',
    learn: 'Lernen',
    due: 'fällig',
    streak: 'Tage in Folge',
    today: 'XP heute',
    noCards: 'Noch keine Lernkarten.',
    vaults: 'Vaults',
    noVaults: 'Keine Vaults.',
    course: 'Kurs',
    recent: 'Zuletzt geöffnet',
    recentIn: (v) => `Zuletzt geöffnet in ${v}`,
    noRecent: 'Noch nichts geöffnet.',
    all: 'Alle',
    noRight: 'Dieses Recht wurde dem Modul nicht gegeben.',
    failed: 'Konnte nicht geladen werden.',
    ago: (n, u) => `vor ${n} ${u}`,
    units: { m: ['Minute', 'Minuten'], h: ['Stunde', 'Stunden'], d: ['Tag', 'Tagen'] },
    now: 'gerade eben',
  },
  en: {
    hello: ['Good morning', 'Good afternoon', 'Good evening'],
    compact: 'Compact',
    learn: 'Learning',
    due: 'due',
    streak: 'day streak',
    today: 'XP today',
    noCards: 'No flashcards yet.',
    vaults: 'Vaults',
    noVaults: 'No vaults.',
    course: 'Course',
    recent: 'Recently opened',
    recentIn: (v) => `Recently opened in ${v}`,
    noRecent: 'Nothing opened yet.',
    all: 'All',
    noRight: 'The module was not given this right.',
    failed: 'Could not be loaded.',
    ago: (n, u) => `${n} ${u} ago`,
    units: { m: ['minute', 'minutes'], h: ['hour', 'hours'], d: ['day', 'days'] },
    now: 'just now',
  },
};

const $ = (id) => document.getElementById(id);
let T = TEXT.de;
let lang = 'de';
let vaults = [];
let recent = [];
let filter = null; // vault id from the sub-address

/** Builds an element with text only (never innerHTML: names and paths come from users). */
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function ago(iso) {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(s)) return '';
  if (s < 60) return T.now;
  const [n, u] = s < 3600 ? [Math.floor(s / 60), 'm'] : s < 86400 ? [Math.floor(s / 3600), 'h'] : [Math.floor(s / 86400), 'd'];
  return T.ago(n, T.units[u][n === 1 ? 0 : 1]);
}

function problem(list, err) {
  list.replaceChildren(el(list.tagName === 'UL' ? 'li' : 'p', 'error', err && err.code === 'module_permission' ? T.noRight : T.failed));
}

function renderTexts() {
  const h = new Date().getHours();
  $('hello').textContent = T.hello[h < 11 ? 0 : h < 18 ? 1 : 2];
  $('today').textContent = new Date().toLocaleDateString(lang, { weekday: 'long', day: 'numeric', month: 'long' });
  $('compact').textContent = T.compact;
  $('learn-title').textContent = T.learn;
  $('vaults-title').textContent = T.vaults;
}

function renderLearn(st) {
  const box = $('learn-stats');
  if (!st.items) {
    box.replaceChildren(el('p', 'empty', T.noCards));
    return;
  }
  const stat = (value, label, cls) => {
    const d = el('div', 'stat' + (cls ? ' ' + cls : ''));
    d.append(el('b', '', String(value)), el('span', '', label));
    return d;
  };
  box.replaceChildren(stat(st.due, T.due, st.due > 0 ? 'is-due' : ''), stat(st.streak, T.streak), stat(st.today, T.today));
}

function renderVaults() {
  const list = $('vault-list');
  // The chips are built anew: keep the keyboard focus on the same chip (Sonnet E-06).
  const active = document.activeElement;
  const focused = active instanceof HTMLElement && list.contains(active) ? active.dataset.id : undefined;
  if (!vaults.length) {
    list.replaceChildren(el('li', 'empty', T.noVaults));
    return;
  }
  const chip = (id, name, extra) => {
    const li = el('li');
    const b = el('button', 'chip');
    b.type = 'button';
    b.dataset.id = id || '';
    b.setAttribute('aria-pressed', String(filter === id));
    if (id) b.append(el('span', 'ini', (name || '?').trim().charAt(0).toUpperCase()));
    b.append(el('span', 'name', name));
    if (extra) b.append(el('span', 'tag', extra));
    // Its own sub-address: the app keeps it in the address bar and in the history.
    // A refused change (too many in a second) just leaves the view as it is.
    b.addEventListener('click', () => vault.navigate(id && filter !== id ? `vault/${encodeURIComponent(id)}` : '').catch(() => undefined));
    li.append(b);
    return li;
  };
  list.replaceChildren(chip(null, T.all), ...vaults.map((v) => chip(v.id, v.name, v.course ? T.course : '')));
  if (focused !== undefined) [...list.querySelectorAll('button')].find((b) => b.dataset.id === focused)?.focus();
}

function renderRecent() {
  const list = $('recent-list');
  const v = filter && vaults.find((x) => x.id === filter);
  $('recent-title').textContent = v ? T.recentIn(v.name) : T.recent;
  const rows = recent.filter((r) => !filter || r.vaultId === filter);
  if (!rows.length) {
    list.replaceChildren(el('li', 'empty', T.noRecent));
    return;
  }
  list.replaceChildren(
    ...rows.map((r) => {
      const li = el('li');
      const name = r.path.split('/').pop().replace(/\.md$/i, '');
      li.title = `${r.vaultName} / ${r.path}`;
      li.append(el('span', 'title', name), el('span', 'where', r.vaultName), el('span', 'when', ago(r.openedAt)));
      return li;
    }),
  );
}

/** "vault/<id>" → the id (only one the user has), else no filter. */
function routeFilter(path) {
  const m = /^vault\/([^/]+)$/.exec(path || '');
  const id = m ? decodeURIComponent(m[1]) : null;
  return id && (!vaults.length || vaults.some((v) => v.id === id)) ? id : null;
}

async function start() {
  const info = await vault.ready();
  lang = info.lang === 'en' ? 'en' : 'de';
  T = TEXT[lang];
  renderTexts();

  // Results of the three calls (null while loading); each card handles its own error (a missing right, the server away).
  let vs = null;
  let rs = null;
  let ls = null;
  const renderAll = () => {
    if (vs) vs.status === 'fulfilled' ? renderVaults() : problem($('vault-list'), vs.reason);
    if (rs) rs.status === 'fulfilled' ? renderRecent() : problem($('recent-list'), rs.reason);
    if (ls) ls.status === 'fulfilled' ? renderLearn(ls.value) : problem($('learn-stats'), ls.reason);
  };
  // Registered first, so a change of the sub-address while loading is not lost (Sonnet E-07).
  let path = info.path;
  vault.onRoute((p) => {
    path = p;
    filter = routeFilter(p);
    renderAll();
  });
  vault.onTheme((i) => {
    const l = i.lang === 'en' ? 'en' : 'de';
    if (l === lang) return;
    lang = l;
    T = TEXT[l];
    renderTexts();
    renderAll();
  });

  // The module's own store (always granted): the "compact" choice per user.
  const compact = $('compact');
  const setCompact = (on) => {
    document.body.classList.toggle('compact', on);
    compact.setAttribute('aria-pressed', String(on));
  };
  compact.addEventListener('click', () => {
    const on = compact.getAttribute('aria-pressed') !== 'true';
    setCompact(on);
    vault.storage.set('compact', on).catch(() => undefined);
  });

  const [v, r, l, c] = await Promise.allSettled([vault.vaults.list(), vault.notes.recent(12), vault.learn.stats(), vault.storage.get('compact')]);
  setCompact(c.status === 'fulfilled' && c.value === true);
  if (v.status === 'fulfilled') vaults = v.value;
  if (r.status === 'fulfilled') recent = r.value;
  [vs, rs, ls] = [v, r, l];
  filter = routeFilter(path);
  renderAll();
}

start()
  .catch(() => {
    document.querySelector('main').append(el('p', 'error', T.failed));
  })
  .finally(() => {
    document.querySelector('.dash').setAttribute('aria-busy', 'false');
    document.body.dataset.ready = '1';
  });
