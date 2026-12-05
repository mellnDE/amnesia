const $ = (id) => document.getElementById(id);

const TEXT = {
  de: {
    title: 'Notiz-Helfer',
    subtitle: 'Erzeugt strukturierte Notizvorlagen im Backend und speichert sie direkt in einem Vault.',
    vault: 'Vault',
    path: 'Pfad',
    body: 'Inhalt',
    gen: 'Impuls laden',
    save: 'Notiz anlegen',
    saved: 'Notiz gespeichert.',
    noVault: 'Kein Vault gefunden.',
    failed: 'Aktion fehlgeschlagen.',
  },
  en: {
    title: 'Note helper',
    subtitle: 'Generates structured note templates in the backend and saves them directly to a vault.',
    vault: 'Vault',
    path: 'Path',
    body: 'Content',
    gen: 'Load prompt',
    save: 'Create note',
    saved: 'Note saved.',
    noVault: 'No vault found.',
    failed: 'Action failed.',
  },
};

let T = TEXT.de;

function applyTexts() {
  $('title').textContent = T.title;
  $('subtitle').textContent = T.subtitle;
  $('lbl-vault').textContent = T.vault;
  $('lbl-path').textContent = T.path;
  $('lbl-body').textContent = T.body;
  $('gen-btn').textContent = T.gen;
  $('save-btn').textContent = T.save;
}

async function loadPrompt() {
  const res = await vault.backend.call('prompt', { lang: vault.info?.lang || 'de' });
  if (res && typeof res === 'object' && typeof res.body === 'string') {
    $('note-body').value = res.body;
  }
}

async function start() {
  const info = await vault.ready();
  T = info.lang === 'en' ? TEXT.en : TEXT.de;
  applyTexts();
  vault.onTheme((i) => {
    const next = i.lang === 'en' ? TEXT.en : TEXT.de;
    if (next !== T) {
      T = next;
      applyTexts();
    }
  });

  const select = $('vault-select');
  try {
    const vaults = await vault.vaults.list();
    if (!vaults.length) {
      $('status').textContent = T.noVault;
    } else {
      select.replaceChildren(
        ...vaults.map((v) => {
          const opt = document.createElement('option');
          opt.value = v.id;
          opt.textContent = v.name;
          return opt;
        }),
      );
    }
  } catch {
    $('status').textContent = T.failed;
  }

  $('gen-btn').addEventListener('click', () => {
    loadPrompt().catch(() => {
      $('status').textContent = T.failed;
    });
  });

  $('save-btn').addEventListener('click', async () => {
    const vaultId = select.value;
    const path = $('note-path').value.trim();
    const text = $('note-body').value;
    if (!vaultId || !path) return;
    try {
      await vault.notes.create(vaultId, path, text);
      $('status').textContent = T.saved;
    } catch (err) {
      $('status').textContent = (err && err.message) || T.failed;
    }
  });
}

start();
