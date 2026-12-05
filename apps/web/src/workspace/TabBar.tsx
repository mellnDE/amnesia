import { useRef, useState } from 'react';
import { NotificationBell } from '../components/Notifications';
import { ChevronLeft, ChevronRight, Edit3, File, FileText, FolderTree, Image as ImageIcon, ListChecks, ListTree, Lock, Menu, Network, PanelRight, Pin, PinOff, Plus, Table2, X, XCircle } from 'lucide-react';
import { IMAGE_EXTENSIONS } from '@vault/markdown';
import { extname, isMarkdown } from '@vault/shared';
import { openMenu } from '../components/ui';
import { keptPress, type PressHandlers } from '../lib/kept-press';
import { useWorkspace, useWorkspaceStore } from './store';
import { InlineRename } from './InlineRename';
import { tabKeyTarget } from './tree-keys';
import { revealInTree } from './tree-reveal';
import { entryKind, displayName } from './tree-rename';
import { tabRange } from './tab-order';
import { useReorder } from '../lib/reorder';
import { useSettings } from '../lib/settings';

import { t as tr } from '@vault/shared';

import { hotkeyLabelNow } from '../lib/hotkeys';
import { copyLinkMenu } from './copy-link';
import { bookmarkMenuEntry } from './BookmarksPanel';
import { GRAPH_VIEW, INDEX_VIEW, isViewPath, viewTitle } from './view-tabs';

/** Icon of a pinned tab (it shows no title, 2.19). */
function tabIcon(path: string) {
  if (path === GRAPH_VIEW) return <Network size={15} />;
  if (path === INDEX_VIEW) return <ListTree size={15} />;
  if (isViewPath(path)) return <ListChecks size={15} />;
  if (isMarkdown(path)) return <FileText size={15} />;
  if (extname(path) === 'base') return <Table2 size={15} />;
  if (IMAGE_EXTENSIONS.includes(extname(path))) return <ImageIcon size={15} />;
  return <File size={15} />;
}

export function TabBar() {
  const tabs = useWorkspace((s) => s.tabs);
  const active = useWorkspace((s) => s.active);
  const setActive = useWorkspace((s) => s.setActive);
  const closeTab = useWorkspace((s) => s.closeTab);
  const leftOpen = useWorkspace((s) => s.leftOpen);
  const rightOpen = useWorkspace((s) => s.rightOpen);
  const showShell = useSettings((s) => s.settings.appearance.showShellInWorkspace);
  const setLeft = useWorkspace((s) => s.setLeft);
  const setRight = useWorkspace((s) => s.setRight);
  const setModal = useWorkspace((s) => s.setModal);
  const entries = useWorkspace((s) => s.entries);
  const store = useWorkspaceStore();
  useWorkspace((s) => s.protections);
  /** Path of the tab whose title is being edited inline (double-click or context menu). */
  const [renaming, setRenaming] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  // The tab at `i`; without tabs (the last one closed) the "Datei öffnen" button keeps the focus (B-6).
  const focusTab = (i: number) => (bar.current?.querySelectorAll<HTMLElement>('[role="tab"]')[i] ?? addButton.current)?.focus();
  /**
   * Dragging a tab (2.19, 2.24 variant A): it lifts and follows the pointer, the others slide aside; pinned tabs stay in
   * front (a tab moves only among its kind). Mouse after a few pixels, touch after holding still for 250 ms (a quick
   * swipe scrolls the bar, holding longer without moving opens the menu).
   */
  const reorder = useReorder({
    axis: 'x',
    enabled: !renaming,
    group: (i) => !!store.getState().tabs[i]?.pinned,
    onReorder: (from, to) => store.getState().moveTab(from, to),
  });
  const setBar = (el: HTMLDivElement | null) => {
    bar.current = el;
    reorder.ref(el);
  };

  const tabMenu = (i: number) => (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }) => {
    // A tab being dragged opens no menu (the long press timer or the browser's contextmenu while dragging by touch).
    if (reorder.isDragging()) return void e.preventDefault?.();
    // A long press opens the menu: no drag from it.
    reorder.cancel();
    const st = store.getState();
    const t = st.tabs[i];
    if (!t) return;
    const pinned = !!t.pinned;
    const [lo, hi] = tabRange(st.tabs, i);
    openMenu(e, [
      { label: tr('Schließen'), icon: <X size={15} />, hint: hotkeyLabelNow('tab.close') || undefined, onClick: () => st.closeTab(i) },
      // Pinned tabs stay (2.19, like Obsidian).
      { label: tr('Andere Tabs schließen'), icon: <XCircle size={15} />, disabled: !st.tabs.some((x, j) => j !== i && !x.pinned), onClick: () => st.closeTabs('others', i) },
      { label: tr('Tabs rechts schließen'), disabled: !st.tabs.some((x, j) => j > i && !x.pinned), onClick: () => st.closeTabs('right', i) },
      { label: tr('Alle Tabs schließen'), disabled: !st.tabs.some((x) => !x.pinned), onClick: () => st.closeTabs('all', i) },
      'separator',
      { label: pinned ? tr('Lösen') : tr('Anheften'), icon: pinned ? <PinOff size={15} /> : <Pin size={15} />, onClick: () => st.togglePin(i) },
      { label: tr('Tab nach links verschieben'), icon: <ChevronLeft size={15} />, disabled: i <= lo, onClick: () => reorder.animate(() => st.moveTab(i, i - 1)) },
      { label: tr('Tab nach rechts verschieben'), icon: <ChevronRight size={15} />, disabled: i >= hi, onClick: () => reorder.animate(() => st.moveTab(i, i + 1)) },
      'separator',
      // A view tab (2.19, task overview) is no file: nothing to show in the tree, link or rename.
      !isViewPath(t.path) && {
        label: tr('Im Dateibaum zeigen'),
        icon: <FolderTree size={15} />,
        // Opens the folders above it, scrolls to it and marks it (Q-19).
        onClick: () => {
          st.setActive(i);
          revealInTree(store, t.path);
        },
      },
      // Same submenu as in the file tree and the note header (Q-81).
      !isViewPath(t.path) && copyLinkMenu(store, t.path),
      // Bookmark of the tab's file (2.19).
      !isViewPath(t.path) && bookmarkMenuEntry(store, { type: 'file', path: t.path }),
      st.perms.write &&
        !pinned &&
        !isViewPath(t.path) && {
          label: tr('Umbenennen'),
          icon: <Edit3 size={15} />,
          disabled: st.lockOf(t.path).write,
          onClick: () => {
            setActive(i);
            setRenaming(t.path);
          },
        },
    ]);
  };

  /**
   * Long-press handlers per tab position, kept across renders: a render during the press (the drag mark) must not
   * replace them, or the move that starts a drag would no longer cancel the menu's timer.
   */
  const tabMenuNow = useRef(tabMenu);
  tabMenuNow.current = tabMenu;
  const pressHandlers = useRef(new Map<number, PressHandlers>());
  const pressRun = useRef((i: number, pos: { clientX: number; clientY: number }) => tabMenuNow.current(i)(pos));
  const tabLongPress = (i: number) => keptPress(pressHandlers.current, i, pressRun);

  return (
    <div className="tabbar">
      <button className="icon-btn mobile-only" style={{ alignSelf: 'center', margin: '0 4px', flex: 'none' }} onClick={() => setLeft(!leftOpen)} aria-label={tr('Dateien')}>
        <Menu size={18} />
      </button>
      <div className="tabbar-scroll" role="tablist" aria-label={tr('Geöffnete Dateien')} ref={setBar}>
        {tabs.map((t, i) => {
          // The same file may be open twice: a stable key per path and occurrence (the moved tab keeps its element).
          const key = `${t.path}#${tabs.slice(0, i).filter((x) => x.path === t.path).length}`;
          const locked = store.getState().lockOf(t.path).write;
          const name = isViewPath(t.path) ? viewTitle(t.path) : displayName(t.path, entryKind(t.path, entries.get(t.path)?.type));
          return (
            <div
              key={key}
              data-reorder-key={key}
              role="tab"
              aria-selected={i === active}
              className={`tab ${i === active ? 'active' : ''} ${t.pinned ? 'pinned' : ''}`}
              title={t.pinned ? tr('{path} (angeheftet)', { path: isViewPath(t.path) ? name : t.path }) : isViewPath(t.path) ? name : t.path}
              // One tab stop (Q-25): ←/→, Pos1/Ende move between tabs, Enter/Space open, Entf closes (not a pinned one).
              tabIndex={i === active ? 0 : -1}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                const to = tabKeyTarget(e.key, i, tabs.length);
                if (to !== null) {
                  e.preventDefault();
                  focusTab(to);
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setActive(i);
                } else if (e.key === 'Delete' && !t.pinned) {
                  e.preventDefault();
                  closeTab(i);
                  requestAnimationFrame(() => focusTab(Math.max(0, Math.min(i, tabs.length - 2))));
                }
              }}
              onClick={() => setActive(i)}
              // Pinned tabs do not close by middle click (like Obsidian).
              onAuxClick={(e) => e.button === 1 && !t.pinned && closeTab(i)}
              onContextMenu={tabMenu(i)}
              {...tabLongPress(i)}
            >
              {t.pinned ? (
                <>
                  {locked ? <Lock size={13} aria-hidden /> : tabIcon(t.path)}
                  <span className="sr-only">{name}</span>
                </>
              ) : (
                <>
                  {locked && <Lock size={11} className="faint" aria-label={tr('Geschützt')} />}
                  {t.path === GRAPH_VIEW ? <Network size={13} aria-hidden /> : t.path === INDEX_VIEW ? <ListTree size={13} aria-hidden /> : isViewPath(t.path) && <ListChecks size={13} aria-hidden />}
                  <InlineRename path={t.path} className="tab-title" activateOn="dblclick" interactive={false} editing={renaming === t.path} onEditingChange={(on) => setRenaming(on ? t.path : null)} />
                  <button
                    className="icon-btn"
                    tabIndex={-1}
                    aria-label={tr('Tab schließen')}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(i);
                    }}
                  >
                    <X size={14} />
                  </button>
                </>
              )}
            </div>
          );
        })}
        <button ref={addButton} className="icon-btn" style={{ alignSelf: 'center', margin: '0 4px', flex: 'none' }} onClick={() => setModal('switcher')} aria-label={tr('Datei öffnen')} title={tr('Datei öffnen')}>
          <Plus size={16} />
        </button>
      </div>
      {/* With the app bar above, its bell is the one; without it the tab bar carries it. */}
      {!showShell && <NotificationBell className="tabbar-bell" />}
      <button
        className={`icon-btn ${rightOpen ? 'active' : ''}`}
        style={{ alignSelf: 'center', margin: '0 6px', flex: 'none' }}
        onClick={() => setRight(!rightOpen)}
        aria-label={tr('Seitenleiste rechts')}
        aria-pressed={rightOpen}
        title={rightOpen ? tr('Rechte Seitenleiste schließen') : tr('Rechte Seitenleiste öffnen')}
      >
        <PanelRight size={17} />
      </button>
    </div>
  );
}
