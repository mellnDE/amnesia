import { useEffect, useState } from 'react';
import { Lock, LockOpen, ShieldCheck, Trash2, KeyRound } from 'lucide-react';
import { locale, noteTitle, t } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { relativeTime } from '../lib/util';
import { EmptyState, Modal, confirm, prompt } from '../components/ui';
import { ToggleSetting } from '../components/settings-ui';
import { fillNodes } from '../components/fill-nodes';
import { useWorkspace, useWorkspaceStore } from './store';

/** Re-render when protections change (lockOf is derived from them). */
export function usePathLock(path: string | null) {
  const protections = useWorkspace((s) => s.protections);
  const lockOf = useWorkspace((s) => s.lockOf);
  void protections;
  return path ? lockOf(path) : { applying: [], write: false, read: false, next: null };
}

/** Full-page placeholder for read-locked notes. */
export function LockedView({ path }: { path: string }) {
  const store = useWorkspaceStore();
  return (
    <div className="welcome locked-view">
      <Lock size={44} style={{ opacity: 0.5 }} />
      <div>
        {fillNodes(t('{name} ist kennwortgeschützt.'), { name: <strong>{noteTitle(path)}</strong> })}
      </div>
      <div className="hint">{t('Der Inhalt wird erst nach Eingabe des Kennworts angezeigt.')}</div>
      <button className="btn primary" onClick={() => void store.getState().unlock(path)}>
        <LockOpen size={15} /> {t('Entsperren')}
      </button>
    </div>
  );
}

/** Compact indicator in the view header for edit-locked or unlocked notes. */
export function LockIndicator({ path }: { path: string }) {
  const store = useWorkspaceStore();
  const lock = usePathLock(path);
  if (!lock.applying.length) return null;
  if (lock.write) {
    return (
      <button className="btn small lock-btn" onClick={() => void store.getState().unlock(path)} title={t('Bearbeiten erst nach Eingabe des Kennworts')}>
        <Lock size={13} /> {t('Geschützt – entsperren')}
      </button>
    );
  }
  const until = lock.applying.map((p) => p.unlockedUntil).filter(Boolean).sort()[0];
  return (
    <button className="btn small ghost lock-btn unlocked" onClick={() => void store.getState().lockAgain()} title={until ? t('Entsperrt bis {toLocaleTimeString} – klicken zum Sperren', { toLocaleTimeString: new Date(until).toLocaleTimeString(locale()) }) : t('Sperren')}>
      <LockOpen size={13} /> {t('Entsperrt')}
    </button>
  );
}

/** Owner: set a password protection on a note or folder. */
export function ProtectDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const store = useWorkspaceStore();
  const isFolder = useWorkspace((s) => s.entries.get(path)?.type === 'folder');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [lockRead, setLockRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const mismatch = pw2.length > 0 && pw !== pw2;
  return (
    <Modal title={t('Kennwortschutz für „{value}“', { value: isFolder ? path + '/' : noteTitle(path) })} onClose={onClose} dirty={!busy && !!(pw || pw2)}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (pw !== pw2) return;
          setBusy(true);
          try {
            await api.protect(store.getState().vault.id, path, pw, lockRead);
            await store.getState().loadProtections();
            toast(t('Kennwortschutz eingerichtet'), 'success');
            onClose();
          } catch (err) {
            toastError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="modal-body">
          <p className="muted flush-top">
            {isFolder ? t('Gilt für alle Notizen in diesem Ordner. ') : ''}{t('Bearbeiten ist danach für alle – auch dich – erst nach Eingabe des Kennworts möglich (30 Minuten pro Anmeldung).')}
          </p>
          <div className="field">
            <label htmlFor="pp1">{t('Kennwort')}</label>
            <input id="pp1" className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
          </div>
          <div className="field">
            <label htmlFor="pp2">{t('Kennwort wiederholen')}</label>
            <input id="pp2" className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
            {mismatch && <span className="error-text">{t('Kennwörter stimmen nicht überein')}</span>}
          </div>
          <ToggleSetting name={t('Auch Lesen sperren')} desc={t('Inhalt, Suche und Export sind dann verborgen.')} checked={lockRead} onChange={setLockRead} />
          <p className="hint">{t('Hinweis: Der Schutz gilt in der App und der API. Auf der Server-Festplatte bzw. per SMB bleibt die Datei normales Markdown.')}</p>
        </div>
        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || pw.length < 4 || pw !== pw2}>
            <ShieldCheck size={15} /> {t('Schützen')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Vault settings tab listing all protections. */
export function ProtectionSettings() {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const perms = useWorkspace((s) => s.perms);
  const protections = useWorkspace((s) => s.protections);
  useEffect(() => {
    void store.getState().loadProtections();
  }, [store]);
  const owner = perms.settings;

  if (!protections.length) {
    return <EmptyState icon={<ShieldCheck size={22} />} title={t('Keine geschützten Notizen oder Ordner.')} hint={owner ? t('Rechtsklick auf eine Notiz oder einen Ordner → „Kennwortschutz …“.') : undefined} />;
  }
  return (
    <div>
      <div className="row admin-intro">
        <p className="hint flex-fill">
          {t('Entsperrungen gelten pro Anmeldung für 30 Minuten.')}
        </p>
        <button className="btn small" onClick={() => void store.getState().lockAgain()}>
          <Lock size={14} /> {t('Alle wieder sperren')}
        </button>
      </div>
      {protections.map((p) => (
        <div key={p.id} className="list-item">
          {p.unlocked ? <LockOpen size={16} className="faint" /> : <Lock size={16} />}
          <div className="flex-fill">
            <div>
              {p.isFolder ? `${p.path}/` : p.path} {p.lockRead ? <span className="badge danger">{t('Lesen gesperrt')}</span> : <span className="badge">{t('Bearbeiten gesperrt')}</span>}
            </div>
            <div className="hint">{p.unlocked && p.unlockedUntil ? t('Entsperrt bis {toLocaleTimeString}', { toLocaleTimeString: new Date(p.unlockedUntil).toLocaleTimeString(locale()) }) : t('Geschützt {relativeTime}', { relativeTime: relativeTime(p.createdAt) })}</div>
          </div>
          {!p.unlocked && (
            <button className="btn small" onClick={() => void store.getState().unlock(p.path)}>
              {t('Entsperren')}
            </button>
          )}
          {owner && (
            <>
              <button
                className="icon-btn"
                title={t('Kennwort ändern')}
                aria-label={t('Kennwort für {path} ändern', { path: p.path })}
                onClick={async () => {
                  const current = await prompt({ title: t('Kennwort ändern'), label: t('Aktuelles Kennwort'), password: true, okLabel: t('Weiter') });
                  if (!current) return;
                  const next = await prompt({ title: t('Kennwort ändern'), label: t('Neues Kennwort (min. 4 Zeichen)'), password: true, okLabel: t('Ändern') });
                  if (!next) return;
                  try {
                    // Through the store: copies of notes locked again go, other tabs hear it (S-66).
                    store.getState().setProtections(await api.updateProtection(vaultId, p.id, current, { newPassword: next }));
                    toast(t('Kennwort geändert'), 'success');
                  } catch (e) {
                    toastError(e);
                  }
                }}
              >
                <KeyRound size={15} />
              </button>
              <button
                className="icon-btn"
                title={t('Schutz aufheben')}
                aria-label={t('Schutz für {path} aufheben', { path: p.path })}
                onClick={async () => {
                  if (!(await confirm({ title: t('Kennwortschutz aufheben?'), message: t('„{path}“ ist danach wieder für alle Mitglieder bearbeitbar.', { path: p.path }), okLabel: t('Weiter'), danger: true }))) return;
                  const pw = await prompt({ title: t('Schutz aufheben'), label: t('Kennwort'), password: true, okLabel: t('Aufheben') });
                  if (!pw) return;
                  try {
                    store.getState().setProtections(await api.removeProtection(vaultId, p.id, pw));
                    toast(t('Kennwortschutz aufgehoben'), 'success');
                  } catch (e) {
                    toastError(e);
                  }
                }}
              >
                <Trash2 size={15} />
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
