import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { t, type VaultDTO } from '@vault/shared';
import { ApiError } from '@vault/api-client';
import { api } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';
import { navigate, parseRoute } from '../../../lib/router';
import { Modal } from '../../../components/ui';
import { nthNotePath } from './note-markdown';

/**
 * The dialog of "Als Notiz speichern" for a view (2.20): vault (only those with write access; the open one first) and
 * path. A taken name gets a number ("Titel 2.md"); the server checks rights and protections as for any new note.
 */
export function openBlockNoteDialog(opts: { title: string; path: string; markdown: string }): void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const close = () => {
    root.unmount();
    host.remove();
  };
  root.render(<BlockNoteDialog {...opts} onClose={close} />);
}

function BlockNoteDialog({ title, path: initial, markdown, onClose }: { title: string; path: string; markdown: string; onClose: () => void }) {
  const [vaults, setVaults] = useState<VaultDTO[] | null>(null);
  const [vaultId, setVaultId] = useState('');
  const [path, setPath] = useState(initial);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api
      .vaults()
      .then((list) => {
        // Courses last (2.30, B): a note mostly belongs into a notes vault; the stable sort keeps the order otherwise.
        const writable = list.filter((v) => v.role !== 'viewer').sort((a, b) => Number(!!a.course) - Number(!!b.course));
        setVaults(writable);
        const route = parseRoute(location.hash);
        const open = route.name === 'vault' ? writable.find((v) => v.id === route.vaultId) : undefined;
        setVaultId(open?.id ?? writable[0]?.id ?? '');
      })
      .catch(toastError);
  }, []);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = path.trim().replace(/^\/+/, '');
    if (!vaultId || !raw) return;
    const target = raw.endsWith('.md') ? raw : `${raw}.md`;
    setSaving(true);
    try {
      for (let n = 1; n <= 50; n++) {
        const p = nthNotePath(target, n);
        try {
          await api.createEntry(vaultId, p, 'file', markdown);
        } catch (err) {
          if (err instanceof ApiError && err.status === 409 && n < 50) continue;
          throw err;
        }
        onClose();
        toast(t('„{title}“ als Notiz gespeichert', { title }), 'success', 8000, { label: t('Öffnen'), run: () => navigate({ name: 'vault', vaultId, path: p }) });
        return;
      }
    } catch (err) {
      toastError(err);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      title={t('Als Notiz speichern')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" type="submit" form="iu-note-form" disabled={saving || !vaultId}>
            {t('Speichern')}
          </button>
        </>
      }
    >
      <form id="iu-note-form" className="modal-body" onSubmit={submit}>
        {vaults && !vaults.length ? (
          <p>{t('Du hast keinen Vault mit Schreibrecht.')}</p>
        ) : (
          <>
            <div className="field">
              <label htmlFor="iu-note-vault">{t('Vault')}</label>
              <select id="iu-note-vault" className="input" value={vaultId} onChange={(e) => setVaultId(e.target.value)}>
                {vaults?.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="iu-note-path">{t('Pfad')}</label>
              <input id="iu-note-path" className="input" value={path} maxLength={400} onChange={(e) => setPath(e.target.value)} />
              <div className="hint">{t('Ist der Name schon vergeben, wird eine Zahl angehängt.')}</div>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
