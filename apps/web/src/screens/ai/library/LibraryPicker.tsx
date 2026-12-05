import { useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { t, type AiAttachment, type AiLibraryFile, type AiLibraryPage, type AiLibraryType } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toastError } from '../../../lib/store';
import { EmptyState, Modal } from '../../../components/ui';
import { useAttachmentUrl } from '../images/urls';
import { FileIcon } from '../preview/FileIcon';
import { typeLabel } from '../preview/kinds';
import { chipIcon } from './chips';
import { LIBRARY_CHIPS, asAttachment, chatName, formatBytes, libraryDate, toggled } from './logic';

function Thumb({ f }: { f: AiLibraryFile }) {
  const url = useAttachmentUrl(f.kind === 'image' ? f.id : '');
  if (f.kind === 'image') return <span className="ai-lib-thumb">{url ? <img src={url} alt="" /> : null}</span>;
  return <FileIcon file={f} />;
}

/**
 * "Aus Dateien …" of the chat input (2.23): files of the library with search, type chips and check boxes; "Hinzufügen"
 * attaches them like uploads (nothing is uploaded again; the server checks they are the user's).
 */
export function LibraryPicker({ exclude, onPick, onClose }: { exclude: ReadonlySet<string>; onPick: (files: AiAttachment[]) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [type, setType] = useState<AiLibraryType | ''>('');
  const [page, setPage] = useState<AiLibraryPage | null>(null);
  const [picked, setPicked] = useState<Map<string, AiLibraryFile>>(new Map());
  const seq = useRef(0);
  const load = async (more = false) => {
    const n = ++seq.current;
    try {
      const next = await api.aiLibrary({ q: q.trim() || undefined, type: type || undefined, limit: 100, cursor: more ? (page?.next ?? undefined) : undefined });
      if (n !== seq.current) return;
      setPage((cur) => (more && cur ? { ...next, files: [...cur.files, ...next.files] } : next));
    } catch (e) {
      toastError(e);
    }
  };
  useEffect(() => {
    const id = setTimeout(() => void load(false), q ? 250 : 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, type]);
  const files = (page?.files ?? []).filter((f) => !exclude.has(f.id));
  const size = [...picked.values()].reduce((n, f) => n + f.size, 0);
  const toggle = (f: AiLibraryFile) =>
    setPicked((cur) => {
      const ids = toggled(new Set(cur.keys()), f.id);
      return new Map([...ids].map((id) => [id, cur.get(id) ?? f]));
    });
  return (
    <Modal
      title={t('Dateien auswählen')}
      onClose={onClose}
      className="ai-lib-picker"
      footer={
        <>
          <span className="ai-lib-pickcount">
            <b>{t('{n} ausgewählt', { n: picked.size })}</b>
            {picked.size > 0 && ` · ${formatBytes(size)}`}
          </span>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!picked.size}
            onClick={() => {
              onPick([...picked.values()].map(asAttachment));
              onClose();
            }}
          >
            {t('Hinzufügen')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <label className="ai-picker-search">
          <Search size={14} />
          <input className="input" value={q} placeholder={t('Dateien durchsuchen')} aria-label={t('Dateien durchsuchen')} onChange={(e) => setQ(e.target.value)} autoFocus />
        </label>
        <div className="ai-lib-chips is-compact" role="tablist" aria-label={t('Dateityp')}>
          {LIBRARY_CHIPS.map((c) => (
            <button key={c.type} type="button" role="tab" aria-selected={type === c.type} className={`ai-chip ${type === c.type ? 'is-on' : ''}`} onClick={() => setType(c.type)}>
              {chipIcon(c.type)}
              <span>{c.label()}</span>
            </button>
          ))}
        </div>
        {page && !files.length ? (
          <EmptyState compact icon={<Search size={20} />} title={q || type ? t('Keine Dateien gefunden.') : t('Noch keine Dateien.')} />
        ) : (
          <div className="ai-lib-picklist" role="group" aria-label={t('Dateien')}>
            {files.map((f) => {
              const on = picked.has(f.id);
              return (
                <label key={f.id} className={`ai-lib-pickrow ${on ? 'is-on' : ''}`}>
                  <input type="checkbox" checked={on} aria-label={f.name} onChange={() => toggle(f)} />
                  <Thumb f={f} />
                  <span className="ai-lib-rowtext">
                    <span className="ai-lib-rowtitle">{f.name}</span>
                    <span className="ai-lib-rowsub">{[typeLabel(f), formatBytes(f.size), f.chats[0] ? chatName(f.chats[0].title) : ''].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="ai-lib-pickdate faint">{libraryDate(f.createdAt)}</span>
                </label>
              );
            })}
            {page?.next && (
              <button type="button" className="link-btn small ai-lib-pickmore" onClick={() => void load(true)}>
                {t('Mehr laden')}
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
