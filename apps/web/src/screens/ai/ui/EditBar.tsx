import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, WandSparkles } from 'lucide-react';
import { t, type AiAppVersionsInfo } from '@vault/shared';

/** Versions as the bar needs them (a block of an answer or an app of "Meine Apps"). */
export type EditVersions = AiAppVersionsInfo;

/** The label of the version switcher (2.23: "Version 2 von 3" instead of "v1 v2 v3"). */
export const versionLabel = (current: number, count: number) => t('Version {n} von {m}', { n: current + 1, m: count });

/**
 * "Bearbeiten lassen" (2.20 extra 4, 2.23 also in "Meine Apps"): the field "Was soll anders werden?" and the versions of
 * a view as "‹ Version x von y ›" with the way back to the original. Shown under the card's head while open (`open`) or
 * when there are versions. The caller does the requests (`onEdit` true: done, the field closes).
 */
export function EditBar({
  versions,
  open,
  onClose,
  onEdit,
  onVersion,
}: {
  versions: EditVersions | null | undefined;
  open: boolean;
  onClose: () => void;
  onEdit: (ask: string) => Promise<boolean>;
  onVersion: (index: number) => void;
}) {
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (open) field.current?.focus();
  }, [open]);
  const has = !!versions && versions.count >= 2;
  if (!has && !open) return null;
  const count = versions?.count ?? 1;
  const current = versions ? Math.min(versions.current, count - 1) : 0;
  const what = current > 0 ? versions?.asks[current - 1] : undefined;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = ask.trim();
    if (!text || busy) return;
    setBusy(true);
    const ok = await onEdit(text);
    setBusy(false);
    if (ok) {
      setAsk('');
      onClose();
    }
  };

  return (
    <div className="iu-edit">
      {has && (
        <div className="iu-versions">
          <div className="iu-vnav" role="group" aria-label={t('Versionen')}>
            <button type="button" className="icon-btn small" title={t('Vorherige Version')} aria-label={t('Vorherige Version')} disabled={busy || current <= 0} onClick={() => onVersion(current - 1)}>
              <ChevronLeft size={14} />
            </button>
            <span className="iu-vnav-label" aria-live="polite">
              {versionLabel(current, count)}
            </span>
            <button type="button" className="icon-btn small" title={t('Nächste Version')} aria-label={t('Nächste Version')} disabled={busy || current >= count - 1} onClick={() => onVersion(current + 1)}>
              <ChevronRight size={14} />
            </button>
          </div>
          <span className="iu-edit-what" title={what ? t('Geändert: {ask}', { ask: what }) : undefined}>
            {what ? t('Geändert: {ask}', { ask: what }) : t('Original')}
          </span>
          {current > 0 && (
            <button type="button" className="btn ghost small iu-reset" disabled={busy} onClick={() => onVersion(0)}>
              <RotateCcw size={13} /> {t('Zurücksetzen auf Original')}
            </button>
          )}
        </div>
      )}
      {open && (
        <form className="iu-edit-form" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && !busy && (e.stopPropagation(), onClose())}>
          <WandSparkles size={14} aria-hidden="true" />
          <input
            ref={field}
            className="input"
            value={ask}
            placeholder={t('Was soll anders werden?')}
            aria-label={t('Was soll anders werden?')}
            maxLength={2000}
            disabled={busy}
            onChange={(e) => setAsk(e.target.value)}
          />
          <button type="submit" className="btn small primary" disabled={busy || !ask.trim()} aria-busy={busy}>
            {busy ? t('Wird geändert …') : `${t('Ändern')} ↗`}
          </button>
          <button type="button" className="btn small ghost" disabled={busy} onClick={onClose}>
            {t('Abbrechen')}
          </button>
        </form>
      )}
    </div>
  );
}
