import { useEffect, useRef, useState } from 'react';
import { t } from '@vault/shared';
import { useReportUnsaved } from './settings-ui';

/**
 * The one CSS editor of the app (2.18.1, W-19): personal CSS skins (Einstellungen → CSS-Skins) and vault snippets
 * (Vault-Einstellungen → CSS-Snippets). Edits stay a draft until "Speichern" (or Mod+S); "Verwerfen" goes back to the
 * stored text, a size counter shows the limit, and a pending draft is reported via `useReportUnsaved` so the dialog
 * asks before it is closed.
 */
export function CssEditor({
  label,
  value,
  onSave,
  maxBytes = 65_536,
}: {
  /** Accessible name of the text area, e.g. "CSS von Rahmen". */
  label: string;
  /** The stored CSS. A new value replaces the draft unless it has unsaved edits. */
  value: string;
  /** `true` once stored; `false` or a rejection keep the draft (the caller shows the error). */
  onSave: (css: string) => boolean | Promise<boolean>;
  maxBytes?: number;
}) {
  const [draft, setDraft] = useState(value);
  // The stored text the draft is compared with; after a save it is the saved draft until the new value arrives.
  const [base, setBase] = useState(value);
  const [busy, setBusy] = useState(false);
  const latest = useRef({ draft, base });
  latest.current = { draft, base };
  useEffect(() => {
    // Saved here or changed elsewhere (another device, the server cleaned the CSS): an untouched draft follows.
    if (latest.current.draft === latest.current.base) setDraft(value);
    setBase(value);
  }, [value]);
  const dirty = draft !== base;
  useReportUnsaved(dirty);
  const bytes = new TextEncoder().encode(draft).length;
  const tooBig = bytes > maxBytes;
  const save = async () => {
    if (!dirty || tooBig || busy) return;
    const sent = draft;
    setBusy(true);
    try {
      if (await onSave(sent)) setBase(sent);
    } catch {
      /* the caller reports the error; the draft stays */
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="css-editor-wrap">
      <textarea
        className="input css-editor"
        aria-label={label}
        spellCheck={false}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 's') {
            e.preventDefault();
            e.stopPropagation();
            void save();
          }
        }}
      />
      <div className="row css-editor-bar">
        <span className={`faint css-editor-size${tooBig ? ' over' : ''}`}>{t('{size} / {max} KB', { size: Math.ceil(bytes / 1024), max: Math.round(maxBytes / 1024) })}</span>
        <span className="spacer" />
        <button type="button" className="btn small ghost" disabled={!dirty || busy} onClick={() => setDraft(base)}>
          {t('Verwerfen')}
        </button>
        <button type="button" className="btn small primary" aria-busy={busy || undefined} disabled={!dirty || tooBig || busy} onClick={() => void save()}>
          {t('Speichern')}
        </button>
      </div>
    </div>
  );
}
