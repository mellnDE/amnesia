import { useEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { Bookmark, BookmarkMinus, BookmarkPlus, ChevronRight, Edit3, ExternalLink, FileText, Folder, FolderInput, FolderOpen, FolderPlus, Globe, Hash, Pilcrow, Search, Trash2, Waypoints, FileQuestion } from 'lucide-react';
import { bookmarkKey as itemKey, flattenBookmarks, t, type BookmarkItem, type NewBookmark } from '@vault/shared';
import { newBlockId, noteOutline } from '@vault/markdown';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import { formatShortcut } from '../lib/util';
import { hotkeyNow } from '../lib/hotkeys';
import { longPress, openMenu, prompt, type MenuEntry } from '../components/ui';
import { useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';
import { animateDrop, landOn, startDragGhost } from '../lib/drag-ghost';
import { headingAt } from './copy-link';
import {
  addBookmarkAt,
  bookmarkDropTarget,
  bookmarkKeyAction,
  bookmarkKind,
  bookmarkLabel,
  bookmarkMissing,
  bookmarkRows,
  focusInLeftTabs,
  focusTreeIfLost,
  changeBookmarks,
  groupId,
  hasBookmark,
  loadBookmarks,
  loadBookmarksFirst,
  leftTabsShown,
  loadCollapsed,
  openBookmark,
  restoreLeftTab,
  saveCollapsed,
  toggleBookmark,
  useBookmarks,
  useLeftTab,
  type BookmarkRow,
  type BookmarkTarget,
} from './bookmarks';

/*
 * Bookmarks in the left sidebar (2.19, preview section 5 A): two small tabs "Dateien | Lesezeichen" above the tree,
 * the list with groups (collapsible), an icon per kind, context menu, dragging to reorder and from the file tree.
 */

const BM_MIME = 'application/x-vault-bookmark';

/** Keeps the list of the open vault current: on opening, after changes elsewhere (bookmarksVersion) and unlocking. */
export function useBookmarkSync() {
  const store = useWorkspaceStore();
  useEffect(() => {
    restoreLeftTab();
    const vaultId = store.getState().vault.id;
    const stopFirst = loadBookmarksFirst(vaultId);
    let version: number | null = null;
    let connected = store.getState().sync.status === 'connected';
    const unsub = store.getState().sync.subscribe(() => {
      const sync = store.getState().sync;
      const v = Number(sync.config?.get('bookmarksVersion')) || 0;
      const nowConnected = sync.status === 'connected';
      // Changed elsewhere, or back online (changes meanwhile are not announced again).
      if ((version !== null && v !== version) || (nowConnected && !connected)) void loadBookmarks(vaultId);
      if (sync.treeSynced) version = v;
      connected = nowConnected;
    });
    // Unlocked or locked again: items in read-protected paths show or go.
    const lockSig = (s: ReturnType<WorkspaceStore['getState']>) => JSON.stringify(s.protections.map((p) => [p.id, p.lockRead, p.unlocked]));
    let sig = lockSig(store.getState());
    const unsubStore = store.subscribe((s) => {
      const next = lockSig(s);
      if (next === sig) return;
      sig = next;
      void loadBookmarks(vaultId);
    });
    return () => {
      stopFirst();
      unsub();
      unsubStore();
    };
  }, [store]);
}

/** "Dateien | Lesezeichen" above the tree, like Obsidian's tab headers. */
export function LeftSidebarTabs() {
  const tab = useLeftTab((s) => s.tab);
  const setTab = useLeftTab((s) => s.set);
  const canWrite = useWorkspace((s) => s.perms.write);
  const store = useWorkspaceStore();
  const switchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const vaultId = useWorkspace((s) => s.vault.id);
  const shown = useBookmarks((s) => leftTabsShown(s, vaultId));
  const wasShown = useRef(shown);
  // While rendering, before the commit: afterwards the row is gone and the focus has fallen to the page.
  const hadFocus = useRef(false);
  if (wasShown.current && !shown) hadFocus.current = focusInLeftTabs(document);
  useEffect(() => {
    if (wasShown.current && !shown && hadFocus.current) focusTreeIfLost(document);
    wasShown.current = shown;
  }, [shown]);
  // No bookmarks: only "Dateien" would be left, so the whole row goes (B-15).
  if (!shown) return null;
  const tabs = [
    { id: 'files' as const, label: t('Dateien'), icon: <Folder size={16} /> },
    { id: 'bookmarks' as const, label: t('Lesezeichen'), icon: <Bookmark size={16} /> },
  ];
  return (
    <div className="left-tabs" role="tablist" aria-label={t('Seitenleiste')}>
      {tabs.map((x) => (
        <button
          key={x.id}
          type="button"
          role="tab"
          id={`left-tab-${x.id}`}
          aria-selected={tab === x.id}
          // Only the shown panel is in the page (the list is mounted while its tab is active).
          aria-controls={tab === x.id ? `left-panel-${x.id}` : undefined}
          tabIndex={tab === x.id ? 0 : -1}
          className={`icon-btn ${tab === x.id ? 'active' : ''}`}
          title={x.label}
          aria-label={x.label}
          onClick={() => setTab(x.id)}
          // Dragging from the file tree (like Obsidian): resting on "Lesezeichen" opens the list to drop at a place,
          // dropping on the tab adds at the end.
          {...(x.id === 'bookmarks' && canWrite
            ? {
                onDragOver: (e: React.DragEvent) => {
                  if (!e.dataTransfer.types.includes('application/x-vault-path')) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'link';
                  if (tab !== 'bookmarks' && !switchTimer.current) switchTimer.current = setTimeout(() => setTab('bookmarks'), 450);
                },
                onDragLeave: () => {
                  if (switchTimer.current) clearTimeout(switchTimer.current);
                  switchTimer.current = null;
                },
                onDrop: (e: React.DragEvent) => {
                  if (switchTimer.current) clearTimeout(switchTimer.current);
                  switchTimer.current = null;
                  if (!e.dataTransfer.types.includes('application/x-vault-path')) return;
                  e.preventDefault();
                  void addTreeDrop(store, e.dataTransfer, []);
                },
              }
            : {})}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            const next = tabs[(tabs.findIndex((y) => y.id === x.id) + 1) % tabs.length]!;
            setTab(next.id);
            document.getElementById(`left-tab-${next.id}`)?.focus();
          }}
        >
          {x.icon}
        </button>
      ))}
      <div style={{ flex: 1 }} />
      {tab === 'bookmarks' && canWrite && (
        <button type="button" className="icon-btn" title={t('Neue Gruppe')} aria-label={t('Neue Gruppe')} onClick={() => void newGroup(store, [])}>
          <FolderPlus size={16} />
        </button>
      )}
    </div>
  );
}

function kindIcon(item: BookmarkItem, open: boolean) {
  switch (bookmarkKind(item)) {
    case 'file':
      return <FileText size={15} />;
    case 'heading':
      return <Hash size={15} />;
    case 'block':
      return <Pilcrow size={15} />;
    case 'folder':
      return open ? <FolderOpen size={15} /> : <Folder size={15} />;
    case 'search':
      return <Search size={15} />;
    case 'url':
      return <Globe size={15} />;
    case 'graph':
      return <Waypoints size={15} />;
    default:
      return <FileQuestion size={15} />;
  }
}

async function newGroup(store: WorkspaceStore, parent: number[]) {
  const title = await prompt({ title: t('Neue Gruppe'), label: t('Name'), okLabel: t('Erstellen') });
  if (title?.trim()) await changeBookmarks(store, { op: 'add', item: { type: 'group', title: title.trim() }, parent });
}

/**
 * Paths dragged out of the file tree (one row or the selection), each with its kind from the tree – the drag carries
 * the type of the dragged row only, a selection may mix folders and files (M-2).
 */
export function treePaths(data: Pick<DataTransfer, 'getData'>, entries: Map<string, { type: string }>): { path: string; type: 'file' | 'folder' }[] {
  let many: string[] = [];
  try {
    many = JSON.parse(data.getData('application/x-vault-paths') || '[]');
  } catch {
    /* one row */
  }
  const one = data.getData('application/x-vault-path');
  const typeOf = (p: string): 'file' | 'folder' => {
    const known = entries.get(p)?.type;
    if (known) return known === 'folder' ? 'folder' : 'file';
    return p === one && data.getData('application/x-vault-type') === 'folder' ? 'folder' : 'file';
  };
  const paths = Array.isArray(many) && many.length > 1 ? many.filter((p): p is string => typeof p === 'string') : one ? [one] : [];
  return paths.map((p) => ({ path: p, type: typeOf(p) }));
}

/** Entries dragged from the file tree become bookmarks at that place (several: one after the other). */
async function addTreeDrop(store: WorkspaceStore, data: DataTransfer, parent: number[], index?: number) {
  if (data.getData('application/x-vault-id') !== store.getState().vault.id) return;
  // Into a group (index beyond its end): appended one after the other.
  let at = index === Number.MAX_SAFE_INTEGER ? undefined : index;
  for (const p of treePaths(data, store.getState().entries)) {
    const item: NewBookmark = p.type === 'folder' ? { type: 'folder', path: p.path } : { type: 'file', path: p.path };
    await addBookmarkAt(store, item, parent, at);
    if (at !== undefined) at++;
  }
}

export function BookmarksPanel() {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const entries = useWorkspace((s) => s.entries);
  const canWrite = useWorkspace((s) => s.perms.write);
  const activePath = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  const { items, broken, unreadable, vaultId: listVault } = useBookmarks();
  const list = listVault === vaultId ? items : [];
  const [collapsed, setCollapsed] = useState(() => loadCollapsed(vaultId));
  const rows = useMemo(() => bookmarkRows(list, collapsed), [list, collapsed]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ key: string; zone: 'before' | 'after' | 'into' } | 'end' | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  useEffect(() => setCollapsed(loadCollapsed(vaultId)), [vaultId]);

  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCollapsed(next);
    saveCollapsed(vaultId, next);
  };
  const stop = rows.some((r) => r.key === cursor) ? cursor : (rows[0]?.key ?? null);
  const focusRow = (key: string) => {
    setCursor(key);
    requestAnimationFrame(() => treeRef.current?.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus());
  };

  const accepts = (e: React.DragEvent) => canWrite && !broken && (e.dataTransfer.types.includes(BM_MIME) || e.dataTransfer.types.includes('application/x-vault-path'));

  const dropAt = async (e: React.DragEvent, parent: number[], index?: number) => {
    if (e.dataTransfer.types.includes(BM_MIME)) {
      const key = e.dataTransfer.getData(BM_MIME);
      const row = rows.find((r) => r.key === key);
      if (!row || index === undefined) return;
      await changeBookmarks(store, { op: 'move', at: row.at, key: itemKey(row.item), parent, index });
      return;
    }
    await addTreeDrop(store, e.dataTransfer, parent, index);
  };

  const rowMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, row: BookmarkRow) => {
    const { item } = row;
    const kind = bookmarkKind(item);
    const isGroup = item.type === 'group';
    const key = itemKey(item);
    const groups = flattenBookmarks(list).filter(({ item: g, at }) => g.type === 'group' && !(at.length >= row.at.length && row.at.every((n, i) => at[i] === n)));
    const moveTo = (parent: number[]) => void changeBookmarks(store, { op: 'move', at: row.at, key, parent, index: Number.MAX_SAFE_INTEGER });
    const opens = kind === 'file' || kind === 'heading' || kind === 'block';
    const items: MenuEntry[] = [
      !isGroup && { label: t('Öffnen'), icon: kindIcon(item, false), onClick: () => openBookmark(store, item) },
      opens && { label: t('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => openBookmark(store, item, { newTab: true }) },
      isGroup && { label: collapsed.has(groupId(list, row.at)) ? t('Aufklappen') : t('Zuklappen'), icon: <ChevronRight size={15} />, onClick: () => toggle(groupId(list, row.at)) },
      ...(canWrite && !broken
        ? [
            'separator' as const,
            {
              label: isGroup ? t('Gruppe umbenennen …') : t('Titel ändern …'),
              icon: <Edit3 size={15} />,
              onClick: async () => {
                const title = await prompt({ title: isGroup ? t('Gruppe umbenennen') : t('Titel des Lesezeichens'), label: isGroup ? t('Name') : t('Titel (leer = Name der Datei)'), value: item.title ?? (isGroup ? '' : bookmarkLabel(item)), okLabel: t('Speichern') });
                if (title !== null && title !== undefined) await changeBookmarks(store, { op: 'rename', at: row.at, key, title });
              },
            },
            {
              label: t('In Gruppe verschieben'),
              icon: <FolderInput size={15} />,
              items: [
                { label: t('Oberste Ebene'), disabled: row.at.length === 1, onClick: () => moveTo([]) },
                ...(groups.length ? ['separator' as const] : []),
                ...groups.map(({ item: g, at }) => ({ label: `${'  '.repeat(at.length - 1)}${g.title ?? ''}`, disabled: at.join('.') === row.at.slice(0, -1).join('.'), onClick: () => moveTo(at) })),
              ],
            },
            { label: isGroup ? t('Neue Gruppe darin …') : t('Neue Gruppe …'), icon: <FolderPlus size={15} />, onClick: () => void newGroup(store, isGroup ? row.at : row.at.slice(0, -1)) },
            'separator' as const,
            { label: isGroup ? t('Gruppe entfernen') : t('Lesezeichen entfernen'), icon: <Trash2 size={15} />, danger: true, onClick: () => void changeBookmarks(store, { op: 'remove', at: row.at, key }) },
          ]
        : []),
    ];
    openMenu(e, items);
  };

  return (
    <div
      className={`bookmarks-panel ${drop === 'end' ? 'bm-drop-end' : ''}`}
      style={{ minHeight: '100%', paddingBottom: 40 }}
      onDragOver={(e) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = e.dataTransfer.types.includes(BM_MIME) ? 'move' : 'link';
        setDrop('end');
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Element | null)) setDrop(null);
      }}
      onDrop={(e) => {
        setDrop(null);
        if (!accepts(e)) return;
        e.preventDefault();
        void dropAt(e, [], list.length);
      }}
      onContextMenu={(e) => {
        if (e.target !== e.currentTarget || !canWrite || broken) return;
        openMenu(e, [{ label: t('Neue Gruppe …'), icon: <FolderPlus size={15} />, onClick: () => void newGroup(store, []) }]);
      }}
    >
      {broken && (
        <div className="bm-broken" role="alert">
          {unreadable ? t('Die Lesezeichen-Datei ist gerade nicht lesbar – bitte gleich noch einmal versuchen') : t('Die Lesezeichen-Datei ist beschädigt – bitte in Obsidian oder per Hand reparieren')}
        </div>
      )}
      {rows.length > 0 && (
        <div
          ref={treeRef}
          role="tree"
          aria-label={t('Lesezeichen')}
          onFocus={(e) => {
            const key = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
            if (key && key !== cursor) setCursor(key);
          }}
          onKeyDown={(e) => {
            const key = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key ?? stop;
            const row = rows.find((r) => r.key === key);
            if ((e.key === 'Delete' || e.key === 'Backspace') && row && canWrite && !broken) {
              e.preventDefault();
              void changeBookmarks(store, { op: 'remove', at: row.at, key: itemKey(row.item) });
              return;
            }
            if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && row) {
              e.preventDefault();
              const r = (e.target as HTMLElement).getBoundingClientRect();
              rowMenu({ clientX: r.left + 16, clientY: r.bottom }, row);
              return;
            }
            const action = bookmarkKeyAction(e, rows, key, collapsed, list);
            if (!action) return;
            e.preventDefault();
            if (action.toggle) toggle(action.toggle);
            if (action.focus) focusRow(action.focus);
            if (action.open) {
              const r = rows.find((x) => x.key === action.open);
              if (r) openBookmark(store, r.item, { newTab: e.metaKey || e.ctrlKey });
            }
          }}
        >
          {rows.map((row) => {
            const { item } = row;
            const isGroup = item.type === 'group';
            const open = isGroup && !collapsed.has(groupId(list, row.at));
            const missing = bookmarkMissing(item, entries);
            const kind = bookmarkKind(item);
            const active = (kind === 'file' && item.path === activePath) || false;
            const zone = drop && drop !== 'end' && drop.key === row.key ? drop.zone : null;
            return (
              <div
                key={row.key}
                role="treeitem"
                aria-level={row.depth + 1}
                aria-expanded={isGroup ? open : undefined}
                aria-selected={active}
                tabIndex={stop === row.key ? 0 : -1}
                data-key={row.key}
                // 2.25.1 (Paket A): rows slide after a drop, a group dropped into lights up.
                data-reorder-key={row.key}
                data-drop-target={isGroup ? '' : undefined}
                className={`tree-item bm-item ${active ? 'active' : ''} ${missing ? 'is-missing' : ''} ${zone === 'into' ? 'drop-target' : zone ? 'drop-' + zone : ''}`}
                style={{ paddingLeft: 6 + row.depth * 14 }}
                title={missing ? t('Nicht gefunden: {path}', { path: item.path ?? '' }) : (item.path ?? item.query ?? item.url ?? undefined)}
                draggable={canWrite && !broken}
                onDragStart={(e) => {
                  e.dataTransfer.setData(BM_MIME, row.key);
                  e.dataTransfer.effectAllowed = 'move';
                  // A lifted copy instead of the browser's picture (2.25.1, Paket A).
                  startDragGhost(e, e.currentTarget);
                }}
                onDragOver={(e) => {
                  if (!accepts(e)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const r = e.currentTarget.getBoundingClientRect();
                  const y = (e.clientY - r.top) / r.height;
                  // A group: top = before it, bottom of a closed one = after it, else into it (at its end).
                  const z = isGroup ? (y < 0.28 ? 'before' : y > 0.72 && !open ? 'after' : 'into') : y < 0.5 ? 'before' : 'after';
                  setDrop({ key: row.key, zone: z });
                }}
                onDragEnd={() => setDrop(null)}
                onDrop={(e) => {
                  e.stopPropagation();
                  setDrop(null);
                  if (!accepts(e) || !zone) return;
                  e.preventDefault();
                  const fromKey = e.dataTransfer.types.includes(BM_MIME) ? e.dataTransfer.getData(BM_MIME) : null;
                  const from = fromKey ? (rows.find((r) => r.key === fromKey)?.at ?? null) : null;
                  const target = bookmarkDropTarget(from, row.at, zone);
                  if (!target) return;
                  // Between two rows the copy fades and the moved row lights up; into a group the group does.
                  if (zone !== 'into') landOn(null);
                  const tree = e.currentTarget.parentElement;
                  animateDrop(tree, () => void dropAt(e, target.parent, target.index), fromKey ? { dropped: fromKey } : {});
                }}
                onClick={(e) => {
                  setCursor(row.key);
                  if (isGroup) toggle(groupId(list, row.at));
                  else openBookmark(store, item, { newTab: e.metaKey || e.ctrlKey });
                }}
                onAuxClick={(e) => e.button === 1 && !isGroup && openBookmark(store, item, { newTab: true })}
                onContextMenu={(e) => rowMenu(e, row)}
                {...longPress((pos) => rowMenu(pos, row))}
              >
                {isGroup ? <ChevronRight size={14} className={`tree-chevron ${open ? 'open' : ''}`} /> : <span style={{ width: 14 }} />}
                {!isGroup && kindIcon(item, false)}
                <span className="name">{isGroup ? item.title || t('Gruppe') : bookmarkLabel(item)}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Menu entries elsewhere (file tree, tab, note header, editor)        */
/* ------------------------------------------------------------------ */

/** "Lesezeichen setzen" / "Lesezeichen entfernen" for a file or folder; null for readers. */
export function bookmarkMenuEntry(store: WorkspaceStore, target: BookmarkTarget): MenuEntry {
  if (!store.getState().perms.write) return null;
  const on = hasBookmark(target);
  const hint = target.subpath ? undefined : formatShortcut(hotkeyNow('bookmark.toggle') ?? '') || undefined;
  return {
    label: on ? t('Lesezeichen entfernen') : t('Lesezeichen setzen'),
    icon: on ? <BookmarkMinus size={15} /> : <BookmarkPlus size={15} />,
    hint: store.getState().activePath() === target.path ? hint : undefined,
    onClick: () => void toggleBookmark(store, target),
  };
}

/**
 * In the editor's context menu, like Obsidian: the heading under the pointer, or the block (a block without an id gets
 * one, as for a block link). `pos` is the document position under the pointer.
 */
export function editorBookmarkEntries(store: WorkspaceStore, view: EditorView, path: string, pos: number, readOnly: boolean): MenuEntry[] {
  if (!store.getState().perms.write) return [];
  const heading = headingAt(view.state, pos);
  if (heading !== null) {
    const target: BookmarkTarget = { type: 'file', path, subpath: `#${heading}` };
    const on = hasBookmark(target);
    return [{ label: on ? t('Lesezeichen der Überschrift entfernen') : t('Überschrift als Lesezeichen'), icon: on ? <BookmarkMinus size={15} /> : <BookmarkPlus size={15} />, onClick: () => void toggleBookmark(store, target) }];
  }
  const line = view.state.doc.lineAt(pos);
  if (!line.text.trim()) return [];
  const outline = noteOutline(view.state.doc.toString());
  const block = outline.blocks.find((b) => b.line <= line.number - 1 && line.number - 1 <= b.end);
  if (!block) return [];
  if (block.id) {
    const target: BookmarkTarget = { type: 'file', path, subpath: `#^${block.id}` };
    const on = hasBookmark(target);
    return [{ label: on ? t('Lesezeichen des Blocks entfernen') : t('Block als Lesezeichen'), icon: on ? <BookmarkMinus size={15} /> : <BookmarkPlus size={15} />, onClick: () => void toggleBookmark(store, target) }];
  }
  if (readOnly) return [];
  return [
    {
      label: t('Block als Lesezeichen'),
      icon: <BookmarkPlus size={15} />,
      onClick: async () => {
        try {
          const taken = outline.blocks.filter((b) => b.id).map((b) => b.id!);
          const id = await api.setBlockId(store.getState().vault.id, path, { line: block.line, text: block.text }, newBlockId(taken));
          await toggleBookmark(store, { type: 'file', path, subpath: `#^${id}` });
        } catch (e) {
          toastError(e);
        }
      },
    },
  ];
}
