import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { Search, X } from 'lucide-react';
import { t, type VaultDTO } from '@vault/shared';
import { api } from '../lib/connection';
import { useRoute } from '../lib/router';
import { useSettings } from '../lib/settings';
import { usePresence } from '../lib/presence';
import { useHotkey } from '../lib/hotkeys';
import { ariaShortcut } from '../lib/util';
import { SearchResults } from '../screens/VaultListScreen';
import { askFromSearch, AskAiRow, useSearchAi } from '../screens/ai/search-ask';
import { closeMenu } from './ui';
import { useAiAvailable } from '../lib/ai';
import { firstResult, useResultNav } from '../lib/result-nav';
import { moduleIcon } from '../modules/icons';
import { moduleCommands } from '../modules/registry';
import { refreshModules, useModuleList } from '../modules/store';

/**
 * Search as an overlay ("Spotlight"): vaults and text across all vaults. Lies above the page and moves
 * nothing. Opened by the global shortcut from anywhere (the start page has its own inline search).
 */
export const useSpotlight = create<{ open: boolean; query: string; sending: boolean; handoff: boolean }>(() => ({ open: false, query: '', sending: false, handoff: false }));

export const openSpotlight = () => {
  // An open context menu of the page would otherwise stay above the overlay.
  closeMenu();
  // Keys typed before the field has the focus must not land in the note behind (R2-U: "K" of "Kompass" in the editor).
  if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.cm-content, [contenteditable="true"], input, textarea')) document.activeElement.blur();
  useSpotlight.setState({ open: true, handoff: false });
};
export const closeSpotlight = () => useSpotlight.setState({ open: false, query: '' });

export function SpotlightSearch() {
  const { open, query, sending, handoff } = useSpotlight();
  const ai = useSearchAi();
  const aiOn = useAiAvailable();
  const box = useRef<HTMLDivElement>(null);
  const route = useRoute();
  const placement = useSettings((s) => s.settings.spotlight.position);
  const chats = useSettings((s) => s.settings.spotlight.searchChats) && aiOn;
  const presence = usePresence(open, 180);
  const [vaults, setVaults] = useState<VaultDTO[] | null>(null);
  const modules = useModuleList();
  const input = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const spec = useHotkey('home.search');
  // Arrow keys through the results (2.24, N-02): the focus stays in the input, the result is highlighted.
  const nav = useResultNav(t('Suchergebnisse'), open && !!query.trim(), query.trim());

  // Leaving the page (a result was opened) closes the overlay.
  const hash = route.name === 'vault' ? `${route.vaultId}/${route.path ?? ''}` : route.name;
  const lastHash = useRef(hash);
  // The address when it opened: opened right after a navigation (Ctrl+Shift+K on the way home from the AI mode), the
  // route of that navigation arrives later and must not close it again (2.25.1, pack230 wobble).
  const openedAt = useRef<string | null>(null);
  useEffect(() => {
    openedAt.current = open ? location.hash : null;
  }, [open]);
  useEffect(() => {
    if (lastHash.current !== hash && useSpotlight.getState().open && location.hash !== openedAt.current) closeSpotlight();
    lastHash.current = hash;
  }, [hash]);

  useEffect(() => {
    if (!open) return;
    void refreshModules({ ifOlder: true });
    api
      .vaults()
      .then(setVaults)
      .catch(() => setVaults([]));
  }, [open]);

  // The field takes the focus as soon as it is in the page (before the next key), not a frame later.
  useLayoutEffect(() => {
    if (open && presence.mounted) input.current?.focus();
  }, [open, presence.mounted]);

  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => input.current?.focus());
    // Esc closes it even when the focus is not (yet) inside the panel.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-backdrop, .context-menu')) return;
      e.preventDefault();
      closeSpotlight();
      input.current?.blur();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Handed over to the chat: the chat input takes the place of the field, the overlay simply disappears.
  if (handoff || !presence.mounted) return null;
  const showResults = !!query.trim();
  const state = presence.state;
  const close = () => {
    closeSpotlight();
    input.current?.blur();
  };

  /** Enter: the question goes to the AI; the field glides into the chat input. */
  const askAi = async () => {
    if (!query.trim() || sending) return;
    useSpotlight.setState({ sending: true });
    if (await askFromSearch(query, box.current)) {
      useSpotlight.setState({ open: false, query: '', sending: false, handoff: true });
      input.current?.blur();
    } else useSpotlight.setState({ sending: false });
  };
  const aiRow = ai.offered && showResults && <AskAiRow query={query} sending={sending} enterHint={ai.enterAsks} onAsk={() => void askAi()} />;
  const trimmed = query.trim();
  const needle = trimmed.toLocaleLowerCase('de');
  const modCmds = showResults ? moduleCommands(modules, { scope: 'global' }).filter((c) => c.name.toLocaleLowerCase('de').includes(needle)) : [];
  const cmdBlock = showResults && modCmds.length > 0 && (
    <div className="overview-search-results spotlight-module-commands">
      <h3>{t('Modul-Befehle')}</h3>
      <div className="vault-rows" role="listbox" aria-label={t('Modul-Befehle')}>
        {modCmds.map((c) => {
          const Icon = moduleIcon(c.icon);
          return (
            <button
              key={c.id}
              type="button"
              className="vault-row spotlight-module-cmd"
              role="option"
              tabIndex={-1}
              onClick={() => {
                close();
                c.run();
              }}
            >
              <Icon size={16} className="vault-icon" />
              <span className="vault-row-name">{c.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  /** Esc closes; in the input the arrow keys walk through the results, Enter opens the highlighted one. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.target !== input.current) return;
    if (query.trim() && nav.onKey(e)) return;
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && query.trim()) {
      e.preventDefault();
      if (ai.enterAsks) void askAi();
      else firstResult(panel.current)?.click();
    }
  };

  return (
    <>
      {state !== 'closed' && <div className={`spotlight-backdrop is-${state}`} onMouseDown={close} />}
      <div
        ref={panel}
        className={`spotlight spotlight-${placement} is-${state} expanded`}
        role="dialog"
        aria-modal
        aria-label={t('Suche')}
        onKeyDown={onKeyDown}
      >
        {placement === 'bottom' && showResults && (
          <div className="spotlight-results" {...nav.listProps}>
            <SearchResults query={query.trim()} vaults={vaults ?? []} chats={chats} />
            {cmdBlock}
            {aiRow}
          </div>
        )}
        <div ref={box} className={`spotlight-input overview-search ${sending ? 'is-sending' : ''}`}>
          <Search size={18} className="overview-search-icon" />
          <input
            ref={input}
            type="search"
            value={query}
            placeholder={ai.enterAsks ? t('Suchen oder die KI fragen …') : t('Vaults und Inhalte durchsuchen …')}
            readOnly={sending}
            aria-label={t('Vaults durchsuchen')}
            {...nav.inputProps}
            aria-keyshortcuts={spec ? ariaShortcut(spec) : undefined}
            onChange={(e) => useSpotlight.setState({ query: e.target.value, open: true })}
          />
          {query ? (
            <button className="icon-btn small" onMouseDown={(e) => e.preventDefault()} onClick={close} aria-label={t('Suche leeren')}>
              <X size={15} />
            </button>
          ) : (
            spec && <kbd className="overview-search-kbd hide-mobile">{t('Esc')}</kbd>
          )}
        </div>
        {placement !== 'bottom' && showResults && (
          <div className="spotlight-results" {...nav.listProps}>
            {aiRow}
            <SearchResults query={query.trim()} vaults={vaults ?? []} chats={chats} />
            {cmdBlock}
          </div>
        )}
      </div>
    </>
  );
}
