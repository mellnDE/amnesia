import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileText, Folder, Lock } from 'lucide-react';
import { t, tn, type AiHelperDTO, type AiNotePick } from '@vault/shared';
import { useSettings } from '../../lib/settings';
import { HelperIcon, helperTone } from './HelperIcon';
import { HelperCardBody } from './HelperCard';

/** The card of the selected helper next to the menu (2.32, F-18): right of it, else left, else above; none where nothing fits. */
function SideCard({ helper, menu }: { helper: AiHelperDTO; menu: React.RefObject<HTMLDivElement | null> }) {
  const card = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const m = menu.current?.getBoundingClientRect();
    const c = card.current;
    if (!m || !c) return;
    const w = c.offsetWidth;
    const h = c.offsetHeight;
    const top = Math.max(8, Math.min(m.top, window.innerHeight - h - 8));
    if (m.right + 8 + w <= window.innerWidth - 8) setPos({ left: m.right + 8, top });
    else if (m.left - 8 - w >= 8) setPos({ left: m.left - 8 - w, top });
    else if (m.top - 8 - h >= 8) setPos({ left: Math.max(8, m.right - w), top: m.top - 8 - h });
    else setPos(null);
  }, [helper.id, menu]);
  return createPortal(
    <div ref={card} className="ai-hc-pop ai-hc-side" aria-hidden style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: 0, visibility: 'hidden' }}>
      <HelperCardBody name={helper.name} helper={helper} />
    </div>,
    document.body,
  );
}

/**
 * The note menu of the chat input (2.19, K1): `@` or `[[` opens it, typing filters (the server searches the names in
 * the user's vaults, the panel's vault first), ↑/↓ move, Enter or Tab take the note or folder as a chip, Esc closes.
 * Read-protected entries show a lock and cannot be taken. Looks like the /-menu (`.ai-slash`).
 */
export function NoteMenu({
  items,
  sel,
  query,
  loading,
  onPick,
  onHover,
  helpers = [],
  onPickHelper,
}: {
  items: AiNotePick[];
  sel: number;
  query: string;
  loading: boolean;
  onPick: (i: AiNotePick) => void;
  onHover: (i: number) => void;
  /** 2.32 (F): helpers matching an `@` query – a group of their own above the notes; `sel` counts them first. */
  helpers?: AiHelperDTO[];
  onPickHelper?: (h: AiHelperDTO) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const q = query.trim().toLowerCase();
  const mark = (name: string) => {
    const at = q ? name.toLowerCase().indexOf(q) : -1;
    return at < 0 ? (
      name
    ) : (
      <>
        {name.slice(0, at)}
        <b>{name.slice(at, at + q.length)}</b>
        {name.slice(at + q.length)}
      </>
    );
  };
  const group = (i: AiNotePick) => (i.kind === 'folder' ? t('Ordner') : t('Notizen'));
  const cardMode = useSettings((s) => s.settings.ai.helperCard ?? 'full');
  const selHelper = cardMode !== 'off' && sel < helpers.length ? helpers[sel] : undefined;
  return (
    <>
      <div ref={list} className="ai-slash ai-note-menu" id="ai-note-menu" role="listbox" aria-label={t('Notizen als Kontext')}>
        {helpers.length > 0 && <div className="ai-slash-group">{t('Helfer')}</div>}
        {helpers.map((h, i) => (
          <div
            key={`helper:${h.id}`}
            id={`ai-note-${i}`}
            role="option"
            aria-selected={i === sel}
            className={`ai-slash-item ai-helper-item ${helperTone(h.color)} ${i === sel ? 'is-selected' : ''}`}
            onMouseEnter={() => onHover(i)}
            onMouseDown={(e) => {
              e.preventDefault();
              onPickHelper?.(h);
            }}
          >
            <HelperIcon icon={h.icon} size={15} />
            <div className="ai-slash-text">
              <div className="ai-slash-name">@{mark(h.name)}</div>
              <div className="ai-slash-desc">{[h.modelName, h.description].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
        ))}
        {items.length === 0 ? (
          helpers.length > 0 && !loading ? null : <div className="ai-slash-empty">{loading ? t('Sucht …') : q ? t('Keine Notiz passt zu „{q}“', { q: query }) : t('Tippe den Namen einer Notiz oder eines Ordners.')}</div>
        ) : (
          items.map((item, j) => {
            const i = j + helpers.length;
            const where = [item.vaultName, item.path.includes('/') ? item.path.slice(0, item.path.lastIndexOf('/')) : ''].filter(Boolean).join(' · ');
            return (
              <div key={`${item.vaultId}:${item.kind}:${item.path}`}>
                {(j === 0 || group(items[j - 1]) !== group(item)) && <div className="ai-slash-group">{group(item)}</div>}
                <div
                  id={`ai-note-${i}`}
                  role="option"
                  aria-selected={i === sel}
                  aria-disabled={item.locked || undefined}
                  className={`ai-slash-item ${i === sel ? 'is-selected' : ''} ${item.locked ? 'is-locked' : ''}`}
                  title={item.locked ? t('Geschützt – geht nie an die KI') : `${item.vaultName}/${item.path}`}
                  onMouseEnter={() => onHover(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    if (!item.locked) onPick(item);
                  }}
                >
                  {item.locked ? <Lock size={15} /> : item.kind === 'folder' ? <Folder size={15} /> : <FileText size={15} />}
                  <div className="ai-slash-text">
                    <div className="ai-slash-name ai-note-name">{mark(item.title)}</div>
                    <div className="ai-slash-desc">{item.locked ? t('{where} · kann nicht angehängt werden', { where }) : where}</div>
                  </div>
                  {item.locked ? (
                    <span className="ai-slash-badge">{t('geschützt')}</span>
                  ) : item.kind === 'folder' && item.count !== undefined ? (
                    <span className="ai-slash-badge">{tn(item.count, '1 Notiz', '{n} Notizen')}</span>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>
      {/* After the menu: its ref is set before the card measures it. */}
      {selHelper && <SideCard key={selHelper.id} helper={selHelper} menu={list} />}
    </>
  );
}
