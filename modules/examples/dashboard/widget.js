// Compact start-page widget for the Dashboard example module (2.37).
const TEXT = {
  de: { learn: 'Lernen', recent: 'Zuletzt geöffnet', due: 'fällig', streak: 'Serie', today: 'XP heute', empty: 'Noch keine Notizen.', denied: 'Recht fehlt.', failed: 'Laden fehlgeschlagen.' },
  en: { learn: 'Learning', recent: 'Recently opened', due: 'due', streak: 'streak', today: 'XP today', empty: 'No notes yet.', denied: 'Permission missing.', failed: 'Could not load.' },
};

const $ = (id) => document.getElementById(id);
let T = TEXT.de;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function renderLabels() {
  $('w-learn-title').textContent = T.learn;
  $('w-recent-title').textContent = T.recent;
}

async function start() {
  const info = await vault.ready();
  T = info.lang === 'en' ? TEXT.en : TEXT.de;
  renderLabels();
  vault.onTheme((i) => {
    const next = i.lang === 'en' ? TEXT.en : TEXT.de;
    if (next !== T) {
      T = next;
      renderLabels();
    }
  });

  const [learnRes, recentRes] = await Promise.allSettled([vault.learn.stats(), vault.notes.recent(4)]);
  const learnBox = $('w-learn');
  if (learnRes.status === 'fulfilled') {
    const s = learnRes.value;
    const mk = (v, l, cls) => {
      const d = el('div', 'stat' + (cls ? ' ' + cls : ''));
      d.append(el('b', '', String(v)), el('span', '', l));
      return d;
    };
    learnBox.replaceChildren(mk(s.due, T.due, s.due > 0 ? 'is-due' : ''), mk(s.streak, T.streak), mk(s.today, T.today));
  } else {
    learnBox.replaceChildren(el('p', 'error', learnRes.reason?.code === 'module_permission' ? T.denied : T.failed));
  }

  const recentList = $('w-recent');
  if (recentRes.status === 'fulfilled') {
    const rows = recentRes.value;
    if (!rows.length) recentList.replaceChildren(el('li', 'empty', T.empty));
    else {
      recentList.replaceChildren(
        ...rows.map((r) => {
          const li = el('li');
          const name = r.path.split('/').pop().replace(/\.md$/i, '');
          const btn = el('button', 'btn', name);
          btn.type = 'button';
          btn.addEventListener('click', () => vault.navigate(`vault/${encodeURIComponent(r.vaultId)}`).catch(() => undefined));
          li.append(btn, el('span', 'where', r.vaultName));
          return li;
        }),
      );
    }
  } else {
    recentList.replaceChildren(el('li', 'error', recentRes.reason?.code === 'module_permission' ? T.denied : T.failed));
  }
}

start().finally(() => {
  document.querySelector('main')?.setAttribute('aria-busy', 'false');
});
