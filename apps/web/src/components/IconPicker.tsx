import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Search } from 'lucide-react';
import { Modal } from './ui';
import { ICON_KEYWORDS } from './icon-keywords';
import { VAULT_ICON_COMPONENTS, loadAllIcons, type IconEntry } from './VaultIcon';
import { isIconComponent } from './icon-component';

import { t } from '@vault/shared';

/** A broken icon must never take down the dialog (or the page behind it). */
class IconGridBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? <p className="faint">{t('Diese Symbole können nicht angezeigt werden – bitte die Suche ändern.')}</p> : this.props.children;
  }
}

/** Maximum number of icons rendered at once (refine the search for more). */
const LIMIT = 600;

/** Searchable picker over all icons (German keywords and English icon names). */
export function IconPicker({ value, onPick, onClose }: { value: string | null; onPick: (id: string) => void; onClose: () => void }) {
  const [all, setAll] = useState<IconEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    void loadAllIcons().then((map) => {
      if (!alive) return;
      // Quick-pick ids (with their German labels) first, then the full set alphabetically.
      const quick = Object.entries(VAULT_ICON_COMPONENTS).map(([id, v]) => ({ id, icon: v.icon }));
      const rest = [...map.entries()].filter(([id]) => !VAULT_ICON_COMPONENTS[id]).map(([id, icon]) => ({ id, icon }));
      setAll([...quick, ...rest].filter((e) => isIconComponent(e.icon)));
    });
    return () => {
      alive = false;
    };
  }, []);

  const results = useMemo(() => {
    if (!all) return [];
    const words = query.toLocaleLowerCase('de').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return all;
    const score = (e: IconEntry) => {
      const hay = `${e.id.replace(/-/g, ' ')} ${ICON_KEYWORDS[e.id] ?? ''} ${VAULT_ICON_COMPONENTS[e.id]?.label.toLocaleLowerCase('de') ?? ''}`;
      if (!words.every((w) => hay.includes(w))) return -1;
      // Exact name or keyword matches first.
      return words.some((w) => e.id === w || (ICON_KEYWORDS[e.id] ?? '').split(' ').includes(w)) ? 2 : 1;
    };
    return all
      .map((e) => [e, score(e)] as const)
      .filter(([, s]) => s > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([e]) => e);
  }, [all, query]);

  /** Arrow keys move through the grid, Enter picks. */
  const onGridKey = (e: React.KeyboardEvent) => {
    const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const cols = getComputedStyle(grid.current!).gridTemplateColumns.split(' ').length;
    const next = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + cols, ArrowUp: i - cols }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
  };

  return createPortal(
    <Modal title={t('Symbol wählen')} onClose={onClose} wide className="icon-picker-modal">
      <div className="modal-body">
        <div className="icon-search">
          <Search size={16} className="faint" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                grid.current?.querySelector('button')?.focus();
              }
              if (e.key === 'Enter' && results[0]) onPick(results[0].id);
            }}
            placeholder={t('Symbole suchen, z. B. Rakete, Geld, Hund …')}
            aria-label={t('Symbole suchen')}
          />
          {all && <span className="faint">{results.length} {t('Symbole')}</span>}
        </div>
        {!all ? (
          <p className="faint">{t('Symbole werden geladen …')}</p>
        ) : results.length === 0 ? (
          <p className="faint">{t('Kein Symbol gefunden. Tipp: Auch englische Begriffe funktionieren (z. B. „rocket“).')}</p>
        ) : (
          <IconGridBoundary key={query}>
          <div className="icon-picker icon-picker-all" ref={grid} role="listbox" aria-label={t('Symbole')} onKeyDown={onGridKey}>
            {results.slice(0, LIMIT).map(({ id, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="option"
                aria-selected={value === id}
                className={`icon-picker-item ${value === id ? 'active' : ''}`}
                title={VAULT_ICON_COMPONENTS[id]?.label ?? id}
                aria-label={VAULT_ICON_COMPONENTS[id]?.label ?? id}
                onClick={() => onPick(id)}
              >
                <Icon size={20} />
              </button>
            ))}
          </div>
          </IconGridBoundary>
        )}
        {results.length > LIMIT && <p className="hint">{t('Es werden die ersten')} {LIMIT} {t('Treffer angezeigt – verfeinere die Suche.')}</p>}
      </div>
    </Modal>,
    document.body,
  );
}
