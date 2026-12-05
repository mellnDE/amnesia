import { useState } from 'react';
import { Lock } from 'lucide-react';
import type { ArchiveLock, OverviewDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';

import { t } from '@vault/shared';

/** Unlock form for the protected archive (account password or PIN). */
export function ArchiveUnlock({ mode, onUnlocked, title = 'Archiv gesperrt' }: { mode: ArchiveLock; onUnlocked: (o: OverviewDTO) => void; title?: string }) {
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const isPin = mode === 'pin';
  return (
    <form
      className="archive-unlock card"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!secret) return;
        setBusy(true);
        try {
          onUnlocked(await api.unlockArchive(secret));
        } catch (err) {
          toastError(err);
          setSecret('');
        } finally {
          setBusy(false);
        }
      }}
    >
      <Lock size={28} className="faint" />
      <h2>{title}</h2>
      <p className="sub">{isPin ? t('Gib deine Archiv-PIN ein.') : t('Bestätige mit deinem Kontopasswort.')} {t('Die Entsperrung gilt 15 Minuten auf diesem Gerät.')}</p>
      <input
        className="input"
        type="password"
        inputMode={isPin ? 'numeric' : undefined}
        autoComplete={isPin ? 'off' : 'current-password'}
        autoFocus
        value={secret}
        onChange={(e) => setSecret(isPin ? e.target.value.replace(/\D/g, '').slice(0, 8) : e.target.value)}
        aria-label={isPin ? 'PIN' : t('Passwort')}
        placeholder={isPin ? 'PIN' : t('Passwort')}
      />
      <button className="btn primary" disabled={!secret || busy}>
        {t('Entsperren')}
      </button>
    </form>
  );
}
