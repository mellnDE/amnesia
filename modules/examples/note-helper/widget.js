const $ = (id) => document.getElementById(id);

const TEXT = {
  de: { placeholder: 'Titel der Notiz', save: 'Anlegen', open: 'Öffnen', saved: 'Angelegt.', failed: 'Fehler.' },
  en: { placeholder: 'Note title', save: 'Create', open: 'Open', saved: 'Created.', failed: 'Failed.' },
};

let T = TEXT.de;

function render() {
  $('w-title').placeholder = T.placeholder;
  $('w-save').textContent = T.save;
  $('w-open').textContent = T.open;
}

async function start() {
  const info = await vault.ready();
  T = info.lang === 'en' ? TEXT.en : TEXT.de;
  render();
  vault.onTheme((i) => {
    const next = i.lang === 'en' ? TEXT.en : TEXT.de;
    if (next !== T) {
      T = next;
      render();
    }
  });

  const select = $('w-vault');
  try {
    const vaults = await vault.vaults.list();
    select.replaceChildren(
      ...vaults.map((v) => {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.name;
        return opt;
      }),
    );
  } catch {
    $('w-status').textContent = T.failed;
  }

  $('w-open').addEventListener('click', () => {
    vault.navigate('').catch(() => undefined);
  });

  const save = async () => {
    const vaultId = select.value;
    const raw = $('w-title').value.trim();
    if (!vaultId || !raw) return;
    const fileName = raw.replace(/[\\/]/g, '-');
    const path = fileName.endsWith('.md') ? fileName : `${fileName}.md`;
    try {
      const formatted = await vault.backend.call('format', { title: raw });
      const text = formatted && typeof formatted === 'object' && typeof formatted.body === 'string' ? formatted.body : `# ${raw}\n`;
      await vault.notes.create(vaultId, path, text);
      $('w-title').value = '';
      $('w-status').textContent = T.saved;
    } catch (err) {
      $('w-status').textContent = (err && err.message) || T.failed;
    }
  };

  $('w-save').addEventListener('click', () => {
    void save();
  });
  $('w-title').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void save();
    }
  });
}

start();
