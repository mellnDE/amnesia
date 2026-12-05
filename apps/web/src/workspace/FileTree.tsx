import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, MoreHorizontal, SquareCheckBig, X, ChevronsDownUp, ChevronsUpDown, Plus, ClipboardCopy, ClipboardPaste, Copy, CopyPlus, Download, Edit3, File, FilePlus, FileText, FolderInput, FolderPlus, History, Image as ImageIcon, ListRestart, Lock, LockOpen, Paintbrush, PanelLeftClose, Table2, Trash2, Upload, FolderOpen, Folder, ArrowLeft, FolderCog } from 'lucide-react';
import { basename, dirname, extname, isMarkdown, isTextFile, joinPath, noteTitle, type TreeEntry, t, tn } from '@vault/shared';
import { countFiles, countFoldersDative } from '../lib/counts';
import { IMAGE_EXTENSIONS } from '@vault/markdown';
import { api } from '../lib/connection';
import { navigate } from '../lib/router';
import { toast, toastError } from '../lib/store';
import { download, formatShortcut, isMac } from '../lib/util';
import { takeReveal } from '../lib/vault-links';
import { confirm, longPress, openMenu, prompt, type MenuEntry } from '../components/ui';
import { VaultIcon } from '../components/VaultIcon';
import { uniquePath, useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';
import { InlineRename, requestTitleEdit } from './InlineRename';
import { holdTreeRename } from './title-focus';
import { movePrefix, refocusRow, renameRefusal, treeRowClick, treeRowRename } from './tree-rename';
import { copiedText, copyProblem, copyRefusal, lockedFolderHint, rememberCopied, treePasteSource } from './paste-files';
import { allTreeFolders, ancestorsOf, anyFolderOpen, dropFolderFor, focusAfterDelete, moveRefusal, tabStop, topLevelKey, treeKeyAction, unlockKey, visibleRows } from './tree-keys';
import { collapseTree, expandTree, onTreeCommand, setTreeAnyOpen, useTreeAnyOpen } from './tree-reveal';
import { placeDropped, takeDropped, type Dropped } from './drop-files';
import { fileLinkIn, imageSourcesToFiles, readClipboard, type ClipboardLike } from '@vault/editor';
import { aiAvailable } from '../lib/ai';
import { openImageEditor } from '../screens/ai/images/ui';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import { copyLinkMenu } from './copy-link';
import { bookmarkMenuEntry } from './BookmarksPanel';
import { keptPress, type PressHandlers } from '../lib/kept-press';
import { animateDrop, landOn, startDragGhost } from '../lib/drag-ghost';
import { clickSelect, keySelect, loadTreeSort, NO_SELECTION, pruneSelection, targetsOf, topLevelPaths, treeSortLabel, TREE_SORTS, type TreeSelection, type TreeSort } from './tree-select';
import { setTreeSort, useTreeSort, useVaultTree, type TreeBuildNode } from './tree-build';

type Node = TreeBuildNode;

/** Names of a folder's children in the current display order. */
function childNames(tree: Node[], folder: string): string[] {
  if (!folder) return tree.map((n) => n.name);
  const find = (list: Node[]): Node | null => {
    for (const n of list) {
      if (n.entry.path === folder) return n;
      if (folder.startsWith(n.entry.path + '/')) return find(n.children);
    }
    return null;
  };
  return find(tree)?.children.map((n) => n.name) ?? [];
}

/**
 * Organize MD: puts `paths` (one entry, or several selected ones – 2.19) before/after `target`, moving them into
 * target's folder if needed.
 */
async function reorder(store: WorkspaceStore, tree: Node[], paths: string[], target: string, where: 'before' | 'after') {
  const st = store.getState();
  const folder = dirname(target);
  // In the order the tree shows them, not alphabetically.
  const shown = treeOrder(tree);
  const list = topLevelPaths(paths)
    .filter((p) => p !== target)
    .sort((a, b) => (shown.get(a) ?? 0) - (shown.get(b) ?? 0));
  if (!list.length) return;
  const outside = list.filter((p) => dirname(p) !== folder);
  if (outside.some((p) => folder === p || folder.startsWith(p + '/'))) return;
  if (outside.length === 1) {
    const path = outside[0]!;
    if (st.entries.has(joinPath(folder, basename(path)))) return toast(t('Im Zielordner gibt es bereits einen Eintrag mit diesem Namen'), 'error');
    // The same checks as "Verschieben" and dragging onto a folder (K-3).
    const refused = moveRefusal((p) => st.lockOf(p), st.protections, path, folder);
    if (refused) return toast(refused, 'error');
    try {
      await api.moveEntry(st.vault.id, path, joinPath(folder, basename(path)));
    } catch (e) {
      return toastError(e);
    }
  } else if (outside.length > 1 && (await st.moveMany(outside, folder)).length !== outside.length) return;
  const moved = list.map((p) => basename(p));
  const names = childNames(tree, folder).filter((n) => !moved.includes(n));
  const at = names.indexOf(basename(target));
  names.splice(where === 'before' ? at : at + 1, 0, ...moved);
  await saveOrder(store, folder, names);
}

/** Position of every entry in the tree's display order (all levels, open or not). */
function treeOrder(tree: Node[]): Map<string, number> {
  const at = new Map<string, number>();
  const walk = (list: Node[]) => list.forEach((n) => (at.set(n.entry.path, at.size), walk(n.children)));
  walk(tree);
  return at;
}

/** Entries dragged out of the tree: the selected ones (2.19) or the one row. */
function draggedPaths(data: DataTransfer): string[] {
  try {
    const many = JSON.parse(data.getData('application/x-vault-paths') || '[]');
    if (Array.isArray(many) && many.length && many.every((p) => typeof p === 'string')) return many;
  } catch {
    /* not ours */
  }
  const one = data.getData('application/x-vault-path');
  return one ? [one] : [];
}

async function saveOrder(store: WorkspaceStore, folder: string, names: string[]) {
  const st = store.getState();
  st.setOrder({ ...st.order, [folder]: names });
  try {
    st.setOrder(await api.setFileOrder(st.vault.id, folder, names));
  } catch (e) {
    toastError(e);
  }
}

/**
 * "Neue Base" like Obsidian: an empty "Unbenannt.base" (empty = one table "Sicht" with the file name) in the
 * given folder or where new notes go, opened with its title ready for renaming.
 */
export async function createBase(store: WorkspaceStore, folder?: string) {
  const ws = store.getState();
  const path = uniquePath(new Set(ws.entries.keys()), joinPath(folder ?? ws.newNoteFolder(), 'Unbenannt.base'));
  try {
    const entry = await api.createEntry(ws.vault.id, path, 'file', '');
    // Like a new note: a tree update still on its way must not close the new tab again.
    ws.adoptCreated(entry);
    requestTitleEdit(entry.path);
    ws.openFile(entry.path, { newTab: true });
  } catch (e) {
    toastError(e);
  }
}

/** "Neue Base einfügen" like Obsidian: an empty base where new notes go, embedded at the cursor. */
export async function insertBase(store: WorkspaceStore, view: import('@codemirror/view').EditorView, _notePath: string) {
  const ws = store.getState();
  const path = uniquePath(new Set(ws.entries.keys()), joinPath(ws.newNoteFolder(), 'Unbenannt.base'));
  try {
    const entry = await api.createEntry(ws.vault.id, path, 'file', '');
    const { from, to } = view.state.selection.main;
    const line = view.state.doc.lineAt(from);
    // In the vault's link format (the new base is not in the tree yet; the editor's linkFor counts it in).
    const embed = fileLinkIn(view.state, entry.path, true);
    const insert = from > line.from ? `\n${embed}\n` : `${embed}\n`;
    // Behind the embed (after the line break put in front of it, if any).
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.indexOf(embed) + embed.length } });
    view.focus();
  } catch (e) {
    toastError(e);
  }
}

function loadExpanded(vaultId: string): Set<string> {
  try {
    return new Set(JSON.parse(readUserItem(`vault.expanded.${vaultId}`) ?? '[]'));
  } catch {
    return new Set();
  }
}

/** "Sortieren nach" like Obsidian's "Change sort order": the vault's order (the default) and six personal orders. */
function sortMenu(vaultId: string, customOrder: boolean): MenuEntry[] {
  const now = loadTreeSort(vaultId);
  const item = (s: TreeSort): MenuEntry => ({ label: treeSortLabel(s, customOrder), checked: now === s, onClick: () => setTreeSort(vaultId, s) });
  return [item('vault'), 'separator', ...TREE_SORTS.flatMap((s, i) => [i > 0 && i % 2 === 0 && 'separator', item(s)] as MenuEntry[])];
}

export function SidebarHeader() {
  const store = useWorkspaceStore();
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const createNote = useWorkspace((s) => s.createNote);
  const createFolder = useWorkspace((s) => s.createFolder);
  const upload = useWorkspace((s) => s.upload);
  const setModal = useWorkspace((s) => s.setModal);
  const setLeft = useWorkspace((s) => s.setLeft);
  const input = useRef<HTMLInputElement>(null);
  // "Alle einklappen"/"Alle aufklappen" and "Sortieren nach" (2.24, variant A of the preview): right after the vault
  // name (Tab order = what is seen) in their own reserved place – with a mouse they show on hover/focus, on touch
  // screens and phones always; the name ends with "…". One button toggles: folds all in while a folder is open.
  const anyOpen = useTreeAnyOpen();
  const headerMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void; target?: EventTarget | null }) => {
    if ((e.target as HTMLElement | null)?.closest?.('input')) return;
    openMenu(e, [
      { label: t('Alle einklappen'), icon: <ChevronsDownUp size={15} />, onClick: collapseTree },
      { label: t('Alle aufklappen'), icon: <ChevronsUpDown size={15} />, onClick: expandTree },
      { label: t('Sortieren nach'), icon: <ArrowUpDown size={15} />, items: sortMenu(vault.id, customOrder) },
      { label: t('Vault-Einstellungen'), icon: <FolderCog size={15} />, onClick: () => setModal('settings') },
    ]);
  };
  const customOrder = useWorkspace((s) => s.vaultSettings.structure.sort === 'custom');
  const sort = useTreeSort(vault.id);
  return (
    <div className="sidebar-header" onContextMenu={headerMenu} {...longPress(headerMenu)}>
      <button className="icon-btn mobile-only" onClick={() => navigate({ name: 'home' })} aria-label={t('Zur Startseite')}>
        <ArrowLeft size={17} />
      </button>
      {/* The full name in the tooltip: it is cut off in a narrow sidebar (T5-A). */}
      <button type="button" className="vault-name" title={t('{name} – Vault-Einstellungen', { name: vault.name })} onClick={() => setModal('settings')}>
        <VaultIcon id={vault.icon} size={16} className="vault-name-icon" />
        <span className="vault-name-text">{vault.name}</span>
      </button>
      <button className="icon-btn tree-collapse-all" title={anyOpen ? t('Alle einklappen') : t('Alle aufklappen')} aria-label={anyOpen ? t('Alle einklappen') : t('Alle aufklappen')} onClick={anyOpen ? collapseTree : expandTree}>
        {anyOpen ? <ChevronsDownUp size={17} /> : <ChevronsUpDown size={17} />}
      </button>
      {/* Like Obsidian's "Change sort order" (2.19); shown like "Alle einklappen", on touch in the header's menu. */}
      <button
        className={`icon-btn tree-sort ${sort !== 'vault' ? 'active' : ''}`}
        title={t('Sortieren nach: {order}', { order: treeSortLabel(sort, customOrder) })}
        aria-label={t('Sortieren nach')}
        aria-haspopup="menu"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          openMenu({ clientX: r.left, clientY: r.bottom + 4 }, sortMenu(vault.id, customOrder));
        }}
      >
        <ArrowUpDown size={16} />
      </button>
      {perms.write && (
        <>
          <button className="icon-btn" title={t('Neue Notiz')} aria-label={t('Neue Notiz')} onClick={() => createNote()}>
            <FilePlus size={17} />
          </button>
          {/* 2.24: folder, base and upload behind one "+" (the note keeps its own button). */}
          <button
            className="icon-btn tree-new"
            title={t('Neu: Ordner, Base, Hochladen')}
            aria-label={t('Neu …')}
            aria-haspopup="menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              openMenu({ clientX: r.left, clientY: r.bottom + 4 }, [
                { label: t('Neuer Ordner'), icon: <FolderPlus size={15} />, onClick: () => createFolder() },
                { label: t('Neue Base'), icon: <Table2 size={15} />, onClick: () => void createBase(store) },
                { label: t('Dateien hochladen …'), icon: <Upload size={15} />, onClick: () => input.current?.click() },
              ]);
            }}
          >
            <Plus size={17} />
          </button>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={async (e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              const done = await upload(files);
              if (done.length) toast(tn(done.length, '{n} Datei hochgeladen', '{n} Dateien hochgeladen'), 'success');
            }}
          />
        </>
      )}
      <button className="icon-btn mobile-only" onClick={() => setLeft(false)} aria-label={t('Seitenleiste schließen')}>
        <PanelLeftClose size={17} />
      </button>
    </div>
  );
}

export function FileTree() {
  const entries = useWorkspace((s) => s.entries);
  const vaultId = useWorkspace((s) => s.vault.id);
  const synced = useWorkspace((s) => s.sync.treeSynced);
  const structure = useWorkspace((s) => s.vaultSettings.structure);
  // Sorted like the index view (2.21): the vault's order, or a personal sort order (then no reordering by dragging).
  const { tree, organize } = useVaultTree();
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(vaultId));
  const store = useWorkspaceStore();
  const perms = useWorkspace((s) => s.perms);
  const protections = useWorkspace((s) => s.protections);
  const activePath = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  // Where a drag would drop (Q-17): a folder path, '' = the vault root (the whole tree is outlined), null = nowhere.
  const [dropAt, setDropAt] = useState<string | null>(null);
  const drop: TreeDrop = { at: dropAt, set: setDropAt };
  // Keyboard (Q-25): the row with the tab stop (roving tabindex); it follows the focus.
  const [cursor, setCursor] = useState<string | null>(null);
  // A read-locked folder shows a hint row "Gesperrt – entsperren" when opened (Q-29).
  const lockedHere = (folder: string) => store.getState().lockOf(folder).applying.some((p) => p.path === folder && p.lockRead && !p.unlocked);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rows = useMemo(() => visibleRows(tree, expanded, lockedHere), [tree, expanded, protections]);
  const stop = tabStop(rows, cursor, activePath);
  // Multiple selection (2.19): Alt/Opt+click, Shift+click, Shift+↑/↓; on touch "Auswählen" in the long-press menu.
  const [selRaw, setSel] = useState<TreeSelection>(NO_SELECTION);
  const [selecting, setSelecting] = useState(false);
  // Long-press handlers per path, kept across renders (each press opens that row's current menu).
  const pressCache = useRef(new Map<string, PressHandlers>());
  const rowMenus = useRef(new Map<string, (pos: { clientX: number; clientY: number }) => void>());
  const pressRun = useRef((path: string, pos: { clientX: number; clientY: number }) => rowMenus.current.get(path)?.(pos));
  useEffect(() => {
    for (const p of pressCache.current.keys()) if (!entries.has(p)) (pressCache.current.delete(p), rowMenus.current.delete(p));
  }, [entries]);
  // A click arriving right after the mode started (a lifted finger, Q-204) must not toggle the row again.
  const selectingSince = useRef(0);
  const sel = useMemo(() => pruneSelection(selRaw, rows), [selRaw, rows]);
  // What actions on the selection act on (entries inside a selected folder go with it); the count says the same.
  const selTop = useMemo(() => topLevelPaths(sel.paths), [sel.paths]);
  const clearSelection = () => {
    setSel(NO_SELECTION);
    setSelecting(false);
  };
  useEffect(() => {
    if (selecting && !sel.paths.size) setSelecting(false);
  }, [selecting, sel]);
  const treeRef = useRef<HTMLDivElement>(null);
  const expandedNow = useRef(expanded);
  expandedNow.current = expanded;
  const treeNow = useRef(tree);
  treeNow.current = tree;
  // The header's toggle follows whether a folder shows open (2.24).
  const anyOpen = useMemo(() => anyFolderOpen(tree, expanded), [tree, expanded]);
  useEffect(() => setTreeAnyOpen(anyOpen), [anyOpen]);
  const rowEl = (key: string) => [...(treeRef.current?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find((el) => el.dataset.key === key) ?? null;
  const focusRow = (key: string) => {
    setCursor(key);
    rowEl(key)?.focus();
  };
  // Entry renamed right in its row (double click, F2, context menu; 2.18.2).
  const [renaming, setRenaming] = useState<string | null>(null);
  // Mod+V pressed on the tree: the folder it goes into, until the paste event (or the fallback) takes it.
  const pasteArmed = useRef<string | null>(null);
  const renameEntry = (path: string) => {
    const st = store.getState();
    if (!st.entries.has(path)) return;
    // Locked: a hint instead of silence (Q-115).
    const refused = renameRefusal({ canWrite: st.perms.write, locked: st.lockOf(path).write });
    if (refused) return void toast(refused, 'error');
    if (st.perms.write) setRenaming(path);
  };
  useEffect(() => {
    if (renaming && !entries.has(renaming)) setRenaming(null);
  }, [renaming, entries]);
  useEffect(() => {
    if (!renaming) return;
    holdTreeRename(renaming, true);
    return () => holdTreeRename(renaming, false);
  }, [renaming]);
  // After Enter/Escape the row (new or old path) takes the focus back once it is there – unless the focus went
  // elsewhere meanwhile (the editor of the renamed note takes it anyway).
  const focusAfter = useRef<{ path: string; until: number } | null>(null);
  const tryFocusRow = () => {
    const want = focusAfter.current;
    if (!want) return;
    const active = document.activeElement;
    const where = !active || active === document.body ? 'none' : active.closest('[role="tree"]') ? 'tree' : 'elsewhere';
    if (Date.now() > want.until || !refocusRow('enter', where)) return void (focusAfter.current = null);
    const row = document.querySelector<HTMLElement>(`.tree-item[data-path="${CSS.escape(want.path)}"]`);
    if (!row) return;
    focusAfter.current = null;
    row.focus({ preventScroll: true });
  };
  useEffect(tryFocusRow);

  const toggle = (path: string, open?: boolean) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open ?? !next.has(path)) next.add(path);
      else next.delete(path);
      try {
        writeUserItem(`vault.expanded.${vaultId}`, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  // Coming from the vault graph: the clicked folder is unfolded (see openFolder) and is marked and scrolled to.
  useEffect(() => {
    if (!synced) return;
    const path = takeReveal(vaultId);
    if (!path) return;
    requestAnimationFrame(() => {
      const el = document.querySelector<HTMLElement>(`.tree-item[data-path="${CSS.escape(path)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: 'center' });
      el.classList.add('revealed');
      setTimeout(() => el.classList.remove('revealed'), 2200);
    });
  }, [synced, vaultId]);

  // "Im Dateibaum zeigen" (Q-19): open the parents, then – once the row is rendered – scroll to it, mark and focus it.
  // "Alle einklappen" (Q-27): every folder closes (toggle keeps the stored state up to date); "Alle aufklappen" (2.24)
  // opens all of them.
  // The entry may not be in the tree yet (just restored or created): it is waited for a moment.
  const revealing = useRef<{ path: string; until: number } | null>(null);
  const [, setRevealTick] = useState(0);
  useEffect(
    () =>
      onTreeCommand((c) => {
        if (c.kind === 'expand') {
          // Every folder opens, nested ones too, and stays open (stored like a single toggle).
          setExpanded((prev) => {
            const next = new Set([...prev, ...allTreeFolders(treeNow.current)]);
            try {
              writeUserItem(`vault.expanded.${vaultId}`, JSON.stringify([...next]));
            } catch {
              /* ignore */
            }
            return next;
          });
          return;
        }
        if (c.kind === 'collapse') {
          // A row inside a folder had the focus: its top-level row takes it (B-6), not the page.
          const active = document.activeElement as HTMLElement | null;
          const key = active && treeRef.current?.contains(active) ? active.closest<HTMLElement>('[data-key]')?.dataset.key : undefined;
          setExpanded(() => {
            const next = new Set<string>();
            try {
              writeUserItem(`vault.expanded.${vaultId}`, '[]');
            } catch {
              /* ignore */
            }
            return next;
          });
          if (key) requestAnimationFrame(() => focusRow(topLevelKey(key)));
          else setCursor((k) => (k ? topLevelKey(k) : k));
          return;
        }
        for (const folder of ancestorsOf(c.path)) if (!expandedNow.current.has(folder)) toggle(folder, true);
        revealing.current = { path: c.path, until: Date.now() + 3000 };
        setCursor(c.path);
        setRevealTick((n) => n + 1);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vaultId],
  );
  useEffect(() => {
    const want = revealing.current;
    if (!want || !synced) return;
    if (!entries.has(want.path)) {
      if (Date.now() > want.until) revealing.current = null;
      return;
    }
    // The sidebar may just be opening (display: none until the next frame).
    const frame = requestAnimationFrame(() => {
      const el = rowEl(want.path);
      if (!el || revealing.current !== want) return;
      revealing.current = null;
      el.scrollIntoView({ block: 'center' });
      el.focus({ preventScroll: true });
      el.classList.remove('revealed');
      void el.offsetWidth;
      el.classList.add('revealed');
      setTimeout(() => el.classList.remove('revealed'), 2200);
    });
    return () => cancelAnimationFrame(frame);
  });

  const rename: TreeRename = {
    path: renaming,
    start: renameEntry,
    end: (closed) => {
      setRenaming(null);
      if (!closed) return;
      // A renamed folder stays open, with its open subfolders (expanded is keyed by path).
      if (closed.to !== closed.from) {
        setExpanded((prev) => {
          if (![...prev].some((p) => p === closed.from || p.startsWith(closed.from + '/'))) return prev;
          const next = movePrefix(prev, closed.from, closed.to);
          try {
            writeUserItem(`vault.expanded.${vaultId}`, JSON.stringify([...next]));
          } catch {
            /* ignore */
          }
          return next;
        });
      }
      if (!refocusRow(closed.how, 'none')) return;
      focusAfter.current = { path: closed.to, until: Date.now() + 3000 };
      // The tree may already show the new path (its update came before the answer): then no render follows.
      requestAnimationFrame(tryFocusRow);
    },
  };

  const select: TreeSelect = {
    sel,
    selecting,
    click: (path, e) => {
      // In the touch selection mode a tap toggles (the chevron still opens a folder).
      if (selecting && !(e.target as Element | null)?.closest?.('.tree-chevron')) {
        if (Date.now() - selectingSince.current < 600) return true;
        setSel((s) => clickSelect(pruneSelection(s, rows), rows, path, 'toggle'));
        return true;
      }
      if (e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
        // Like Obsidian: only what is clicked – the open file is not taken in silently (selected rows look different).
        setSel((s) => clickSelect(pruneSelection(s, rows), rows, path, 'toggle'));
        return true;
      }
      if (e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
        setSel((s) => clickSelect(pruneSelection(s, rows), rows, path, 'range', activePath ?? cursor));
        return true;
      }
      if (sel.paths.size) setSel(NO_SELECTION);
      return false;
    },
    startTouch: (path) => {
      selectingSince.current = Date.now();
      setSelecting(true);
      setSel({ paths: new Set([path]), anchor: path });
    },
    menu: (paths, e) => openMenu(e, selectionMenu(store, paths, clearSelection)),
    press: (path, open) => {
      rowMenus.current.set(path, open);
      return keptPress(pressCache.current, path, pressRun);
    },
    outside: (path) => {
      if (sel.paths.size && !sel.paths.has(path)) setSel(NO_SELECTION);
    },
  };

  const runKey = async (a: NonNullable<ReturnType<typeof treeKeyAction>>) => {
    const ws = store.getState();
    if (a.kind === 'focus') return focusRow(a.key);
    if (a.kind === 'expand' || a.kind === 'collapse') return toggle(a.path, a.kind === 'expand');
    if (a.kind === 'toggle') return toggle(a.path);
    if (a.kind === 'unlock') return void ws.unlock(a.path);
    if (a.kind === 'open') return ws.openFile(a.path, { newTab: a.newTab });
    // Delete (with confirmation): afterwards the row below (or above) takes the focus.
    if (!ws.perms.write) return;
    // The row is part of a multiple selection: all of it, with one confirmation (2.19).
    const targets = targetsOf(sel, a.path);
    if (targets.length > 1) {
      const outside = (r: { path: string }) => !targets.some((p) => r.path === p || r.path.startsWith(p + '/'));
      const i = rows.findIndex((r) => r.key === a.path);
      const next = rows.slice(i + 1).find(outside)?.key ?? rows.slice(0, i).reverse().find(outside)?.key ?? null;
      if (!(await ws.removeMany(targets))) return;
      clearSelection();
      requestAnimationFrame(() => next && rowEl(next) && focusRow(next));
      return;
    }
    if (ws.lockOf(a.path).write) return void toast(t('Gesperrt – zum Löschen bitte zuerst entsperren.'), 'error');
    const after = focusAfterDelete(rows, a.path);
    if (!(await ws.remove(a.path, { confirm: true }))) return;
    // The tree update may come after the answer: wait for the row to go (at most 3 s).
    await new Promise<void>((done) => {
      if (!store.getState().entries.has(a.path)) return done();
      const timer = setTimeout(() => (off(), done()), 3000);
      const off = store.subscribe((st) => {
        if (st.entries.has(a.path)) return;
        clearTimeout(timer);
        off();
        done();
      });
    });
    requestAnimationFrame(() => {
      if (after && rowEl(after)) return focusRow(after);
      // The last entry is gone: the "Erste Notiz" button of the empty vault, else the vault name.
      document.querySelector<HTMLElement>('.sidebar.left .sidebar-body button, .sidebar.left .vault-name')?.focus();
    });
  };

  if (!synced) return <div className="faint" style={{ padding: 10 }}>{t('Dateien werden geladen …')}</div>;
  if (tree.length === 0)
    return (
      <div className="faint" style={{ padding: 12, fontSize: 13 }}>
        {t('Dieser Vault ist leer.')}
        {perms.write && (
          <div style={{ marginTop: 8 }}>
            <button className="btn small" onClick={() => store.getState().createNote()}>
              <FilePlus size={14} /> {t('Erste Notiz')}
            </button>
          </div>
        )}
      </div>
    );

  return (
    <>
    <div
      ref={treeRef}
      role="tree"
      aria-label={t('Dateien')}
      aria-multiselectable="true"
      className={sel.paths.size ? 'has-selection' : undefined}
      style={{ minHeight: '100%', paddingBottom: 40, outline: dropAt === '' ? '2px dashed var(--accent)' : undefined, outlineOffset: -2, borderRadius: 'calc(6px * var(--rs))' }}
      onDragOver={(e) => {
        if (!perms.write) return;
        e.preventDefault();
        setDropAt('');
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Element | null)) setDropAt(null);
      }}
      onFocus={(e) => {
        const key = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key;
        if (key && key !== cursor) setCursor(key);
      }}
      onKeyDown={(e) => {
        // Arrows, Home/End, Enter/Space, Delete on a row (Q-25) – not in the rename field.
        const rowKey = (e.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key ?? null;
        if (!renaming && !(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) {
          // Shift+↑/↓ extend the selection, Escape ends it (2.19).
          const extended = keySelect(e, sel, rows, rowKey ?? stop);
          if (extended) {
            e.preventDefault();
            setSel(extended.sel);
            focusRow(extended.focus);
            return;
          }
          if (e.key === 'Escape' && (sel.paths.size || selecting)) {
            e.preventDefault();
            clearSelection();
            return;
          }
          const action = treeKeyAction(e, rows, rowKey ?? stop, isMac());
          if (action) {
            e.preventDefault();
            void runKey(action);
            return;
          }
        }
        // F2 on a row (rows take the focus when clicked): rename it in place.
        if (e.key === 'F2' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          const path = (e.target as HTMLElement).closest<HTMLElement>('.tree-item')?.dataset.path;
          if (!path) return;
          e.preventDefault();
          renameEntry(path);
        }
        // Mod+C / Mod+V on a row (A-4) – not while renaming: in the name field they copy and paste text.
        const key = e.key.toLowerCase();
        if ((isMac() ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && (key === 'c' || key === 'v') && !renaming && !(e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) {
          if (key === 'c') {
            const path = (e.target as HTMLElement).closest<HTMLElement>('.tree-item')?.dataset.path;
            // Readers cannot paste anywhere; the path is in "Link kopieren" (Q-118).
            if (!path || !perms.write) return;
            e.preventDefault();
            copyEntry(store, targetsOf(sel, path));
            return;
          }
          if (!perms.write) return;
          // The browser fires "paste" on the focused row (Chrome); WKWebView/Safari often do not without a text field – then read the clipboard.
          const folder = pasteFolder(store, e.target);
          const treeEl = e.currentTarget as HTMLElement;
          pasteArmed.current = folder;
          setTimeout(() => {
            if (pasteArmed.current !== folder) return;
            pasteArmed.current = null;
            // Meanwhile the focus may have left the tree or gone into a rename field.
            const active = document.activeElement;
            if (!active || !treeEl.contains(active) || active.closest('input, textarea, [contenteditable="true"]')) return;
            void readClipboard().then((data) => pasteIntoTree(store, folder, data));
          }, 150);
        }
      }}
      onPaste={(e) => {
        if (renaming || (e.target as HTMLElement).closest('input, textarea, [contenteditable="true"]')) return;
        const folder = pasteArmed.current ?? pasteFolder(store, e.target);
        pasteArmed.current = null;
        if (!pasteIntoTree(store, folder, e.clipboardData)) return;
        e.preventDefault();
        if (folder) toggle(folder, true);
      }}
      onDrop={(e) => {
        setDropAt(null);
        if (!perms.write) return;
        e.preventDefault();
        dropIntoFolder(e, '', store);
      }}
      onContextMenu={(e) => {
        if (e.target !== e.currentTarget || !perms.write) return;
        openMenu(e, [
          { label: t('Neue Notiz'), icon: <FilePlus size={15} />, onClick: () => store.getState().createNote() },
          { label: t('Neuer Ordner'), icon: <FolderPlus size={15} />, onClick: () => store.getState().createFolder() },
          { label: t('Neue Base'), icon: <Table2 size={15} />, onClick: () => void createBase(store) },
          { label: t('Einfügen'), icon: <ClipboardPaste size={15} />, hint: formatShortcut('Mod+V'), onClick: () => void pasteFromMenu(store, '') },
          'separator',
          { label: t('Sortieren nach'), icon: <ArrowUpDown size={15} />, items: sortMenu(vaultId, structure.sort === 'custom') },
          organize && store.getState().order[''] && 'separator',
          organize && store.getState().order[''] && { label: t('Reihenfolge zurücksetzen (alphabetisch)'), icon: <ListRestart size={15} />, onClick: () => void saveOrder(store, '', []) },
        ]);
      }}
    >
      {tree.map((n) => (
        <TreeNode key={n.entry.path} node={n} depth={0} expanded={expanded} toggle={toggle} tree={tree} organize={organize} rename={rename} drop={drop} stop={stop} select={select} />
      ))}
    </div>
    {/* Below the rows (sticky at the bottom): showing it never shifts the row under a finger or the pointer. */}
    {sel.paths.size > 0 && (selecting || sel.paths.size > 1) && <SelectionBar store={store} paths={selTop} clear={clearSelection} />}
    {/* Mounted before anything is selected, so that the first change is announced too. */}
    <div className="sr-only" aria-live="polite">
      {sel.paths.size ? t('{n} ausgewählt', { n: selTop.length }) : ''}
    </div>
    </>
  );
}

/** Folder a paste on `el` goes into: the folder row itself, the folder of a file row, the vault root elsewhere. */
function pasteFolder(store: WorkspaceStore, el: EventTarget | null): string {
  const path = (el as HTMLElement | null)?.closest?.<HTMLElement>('.tree-item')?.dataset.path;
  if (!path) return '';
  return store.getState().entries.get(path)?.type === 'folder' ? path : dirname(path);
}

/**
 * Mod+C / "Kopieren" on a row: remember the entry (or the selected entries, 2.19) for pasting into a folder; the paths
 * go to the clipboard as text.
 */
function copyEntry(store: WorkspaceStore, paths: string | string[]) {
  const st = store.getState();
  const list = typeof paths === 'string' ? [paths] : paths;
  for (const path of list) {
    // Locked: a hint, and the entry copied before is forgotten (Q-115).
    const refused = copyRefusal({ exists: st.entries.has(path), lockedRead: st.lockOf(path).read });
    if (refused !== null) return void (refused && toast(list.length > 1 ? `${basename(path)}: ${refused}` : refused, 'error'));
  }
  rememberCopied(list, false);
  navigator.clipboard
    ?.writeText(copiedText(list))
    .then(() => rememberCopied(list, true))
    .catch(() => {});
  toast(list.length === 1 ? t('„{name}“ kopiert', { name: basename(list[0]!) }) : tn(list.length, '{n} Element kopiert', '{n} Elemente kopiert'), 'success');
}

/** Pastes several copied entries into `folder`: all are checked first (no half copies, Q-3), then copied one by one. */
async function pasteMany(store: WorkspaceStore, folder: string, paths: string[]): Promise<string[]> {
  const st = store.getState();
  const locks = { read: (p: string) => st.lockOf(p).read, write: (p: string) => st.lockOf(p).write };
  for (const p of paths) {
    const problem = copyProblem(st.entries, st.protections, p, folder, locks);
    if (problem) return toast(`${basename(p)}: ${problem}`, 'error'), [];
  }
  const done: string[] = [];
  for (const p of paths) done.push(...(await store.getState().pasteIntoFolder(folder, { path: p })));
  return done;
}

/**
 * Paste into `folder` (A-4): clipboard files are uploaded, an entry copied in the tree is duplicated.
 * Returns synchronously whether there was something to paste (the caller then prevents the default).
 */
function pasteIntoTree(store: WorkspaceStore, folder: string, data: ClipboardLike | null): boolean {
  const st = store.getState();
  if (!st.perms.write) return false;
  // A locked target folder: a hint instead of silence (Q-115).
  if (folder && st.lockOf(folder).write) return toast(lockedFolderHint(), 'error'), true;
  // Locks and protections of a copied entry are checked by pasteIntoFolder (with a hint instead of silence).
  const src = treePasteSource(data, (p) => st.entries.has(p));
  if (!src) return false;
  void (async () => {
    const what = 'srcs' in src ? { files: await imageSourcesToFiles(src.srcs) } : src;
    if ('files' in what && !what.files.length) return;
    // Only new files count, and only when everything worked (pasteIntoFolder returns [] on refusal or error).
    const done = 'paths' in what ? await pasteMany(store, folder, what.paths) : await store.getState().pasteIntoFolder(folder, what);
    if (done.length) toast(done.length === 1 ? t('„{name}“ eingefügt', { name: basename(done[0]) }) : t('{n} Dateien eingefügt', { n: done.length }), 'success');
  })();
  return true;
}

/** "Einfügen" from a menu (no paste event): read the clipboard with the Clipboard API. */
async function pasteFromMenu(store: WorkspaceStore, folder: string) {
  const data = await readClipboard();
  if (pasteIntoTree(store, folder, data)) return;
  toast(data ? t('Die Zwischenablage enthält keine Datei.') : t('Einfügen aus dem Menü wurde vom Browser blockiert – bitte {k} verwenden.', { k: formatShortcut('Mod+V') }), 'info');
}

/** `handleDrop` with the rows sliding to their places and the moved entry lighting up (2.25.1, Paket A). */
function dropIntoFolder(e: React.DragEvent, folder: string, store: ReturnType<typeof useWorkspaceStore>) {
  const moved = e.dataTransfer.getData('application/x-vault-path');
  const root = (e.currentTarget as HTMLElement).closest('[role="tree"]');
  animateDrop(root, () => handleDrop(e, folder, store), moved ? { dropped: joinPath(folder, basename(moved)) } : {});
}

/** A drop into `folder`: an entry of the tree moves there; files and folders from the Finder/Explorer are uploaded (Q-17). */
function handleDrop(e: React.DragEvent, folder: string, store: ReturnType<typeof useWorkspaceStore>) {
  // Several selected entries dragged together (2.19).
  const many = draggedPaths(e.dataTransfer);
  if (many.length > 1) return void store.getState().moveMany(many, folder);
  const moved = e.dataTransfer.getData('application/x-vault-path');
  if (moved) return void store.getState().move(moved, folder);
  if (!e.dataTransfer.files.length) return;
  // Taken right now: the browser empties the DataTransfer after the event.
  void takeDropped(e.dataTransfer).then((d) => uploadDropped(store, folder, d), toastError);
}

/** Uploads dropped files with the dropped folders' structure; a dropped folder never merges into an existing one. */
async function uploadDropped(store: WorkspaceStore, folder: string, d: Dropped) {
  if (!d.files.length && !d.folders.length) return;
  // A whole folder tree can be a lot: ask before uploading more than 100 files.
  if (d.files.length > 100 && !(await confirm({ title: t('Dateien hochladen?'), message: t('{files} aus {folders} hochladen?', { files: countFiles(d.files.length), folders: countFoldersDative(d.folders.length) }), okLabel: t('Hochladen') }))) return;
  const st = store.getState();
  const plan = placeDropped(d, folder, st.entries.keys());
  for (const f of plan.folders) {
    try {
      await api.createEntry(st.vault.id, f, 'folder');
    } catch (e) {
      return toastError(e);
    }
  }
  const byFolder = new Map<string, File[]>();
  for (const f of plan.files) byFolder.set(f.folder, [...(byFolder.get(f.folder) ?? []), f.file]);
  let done = 0;
  for (const [dir, files] of byFolder) done += (await store.getState().upload(files, dir)).length;
  if (done) toast(tn(done, '{n} Datei hochgeladen', '{n} Dateien hochgeladen'), 'success');
  else if (plan.folders.length) toast(t('Ordner „{name}“ angelegt', { name: basename(plan.folders[0]!) }), 'success');
}

function fileIcon(path: string) {
  if (isMarkdown(path)) return <FileText size={15} />;
  if (extname(path) === 'base') return <Table2 size={15} />;
  if (IMAGE_EXTENSIONS.includes(extname(path))) return <ImageIcon size={15} />;
  return <File size={15} />;
}

/** Drop target shared by all rows (Q-17): a file row marks its folder, the vault root outlines the whole tree. */
interface TreeDrop {
  at: string | null;
  set: (folder: string | null) => void;
}

interface TreeRename {
  /** Path whose row shows the rename field. */
  path: string | null;
  start: (path: string) => void;
  /** The field closed (`closed`: how, and the path afterwards) or was ended by the tree. */
  end: (closed?: { how: 'enter' | 'escape' | 'blur'; from: string; to: string }) => void;
}

/** Multiple selection shared by all rows (2.19). */
interface TreeSelect {
  sel: TreeSelection;
  /** Touch selection mode (started by "Auswählen" in the long-press menu): taps toggle rows. */
  selecting: boolean;
  /** A click on a row: true when it changed the selection (Alt/Opt, Shift, a tap in the selection mode) instead of opening. */
  click: (path: string, e: { altKey: boolean; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; target: EventTarget | null }) => boolean;
  /** "Auswählen" in a row's menu (touch): the selection mode starts with it. */
  startTouch: (path: string) => void;
  /** Long-press handlers of a row, kept across renders; a press calls the latest `open` given for that path. */
  press: (path: string, open: (pos: { clientX: number; clientY: number }) => void) => PressHandlers;
  /** The context menu of several selected entries. */
  menu: (paths: string[], e: { clientX: number; clientY: number; preventDefault?: () => void }) => void;
  /** A menu or action on a row outside the selection: the selection goes (it acts on that row alone). */
  outside: (path: string) => void;
}

/** Context menu of a multiple selection (2.19): open, copy, move, delete – each for all of them. */
function selectionMenu(store: WorkspaceStore, paths: string[], done: () => void): MenuEntry[] {
  const ws = store.getState();
  const n = paths.length;
  const files = paths.filter((p) => ws.entries.get(p)?.type === 'file');
  const lockedWrite = paths.some((p) => ws.lockOf(p).write);
  const lockedRead = paths.some((p) => ws.lockOf(p).read);
  return [
    files.length > 0 && { label: tn(files.length, 'In neuem Tab öffnen', '{n} Dateien in neuen Tabs öffnen'), icon: <FolderOpen size={15} />, onClick: () => files.forEach((f) => ws.openFile(f, { newTab: true })) },
    ws.perms.write && { label: t('Kopieren'), icon: <ClipboardCopy size={15} />, hint: formatShortcut('Mod+C'), disabled: lockedRead, onClick: () => copyEntry(store, paths) },
    ws.perms.write && 'separator',
    ws.perms.write && { label: tn(n, '{n} Element verschieben nach …', '{n} Elemente verschieben nach …'), icon: <FolderInput size={15} />, disabled: lockedWrite, onClick: () => ws.setModal('move', paths.join('\n')) },
    ws.perms.write && { label: tn(n, '{n} Element löschen', '{n} Elemente löschen'), icon: <Trash2 size={15} />, danger: true, disabled: lockedWrite, onClick: () => void ws.removeMany(paths).then((ok) => ok && done()) },
    'separator',
    { label: t('Auswahl aufheben'), icon: <X size={15} />, onClick: done },
  ];
}

/** Bar above the tree while several entries are selected or the touch selection mode is on (2.19). */
function SelectionBar({ store, paths, clear }: { store: WorkspaceStore; paths: string[]; clear: () => void }) {
  const perms = useWorkspace((s) => s.perms);
  const more = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const pos = { clientX: r.left, clientY: r.bottom + 4 };
    // One entry: the row's own menu (rename, export …), which the row opens on its context menu event.
    const row = paths.length === 1 ? document.querySelector<HTMLElement>(`.tree-item[data-path="${CSS.escape(paths[0]!)}"]`) : null;
    if (row) return void row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...pos }));
    openMenu(pos, selectionMenu(store, paths, clear));
  };
  return (
    <div className="tree-selection-bar" role="toolbar" aria-label={t('Ausgewählte Einträge')}>
      <span className="tree-selection-count">{t('{n} ausgewählt', { n: paths.length })}</span>
      {perms.write && (
        <>
          <button className="icon-btn" title={t('Verschieben nach …')} aria-label={t('Verschieben nach …')} onClick={() => store.getState().setModal('move', paths.join('\n'))}>
            <FolderInput size={16} />
          </button>
          <button className="icon-btn" title={t('Löschen')} aria-label={t('Löschen')} onClick={() => void store.getState().removeMany(paths).then((ok) => ok && clear())}>
            <Trash2 size={16} />
          </button>
        </>
      )}
      <button className="icon-btn" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={more}>
        <MoreHorizontal size={16} />
      </button>
      <button className="icon-btn" title={t('Auswahl aufheben')} aria-label={t('Auswahl aufheben')} onClick={clear}>
        <X size={16} />
      </button>
    </div>
  );
}

function TreeNode({ node, depth, expanded, toggle, tree, organize, rename, drop, stop, select }: { node: Node; depth: number; expanded: Set<string>; toggle: (p: string, open?: boolean) => void; tree: Node[]; organize: boolean; rename: TreeRename; drop: TreeDrop; stop: string | null; select: TreeSelect }) {
  const store = useWorkspaceStore();
  const activePath = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  const perms = useWorkspace((s) => s.perms);
  const vaultId = useWorkspace((s) => s.vault.id);
  useWorkspace((s) => s.protections);
  const [zone, setZone] = useState<'before' | 'after' | null>(null);
  // Last pointer on this row: a touch tap neither waits for nor renames on a double tap.
  const touch = useRef(false);
  const { entry } = node;
  const isFolder = entry.type === 'folder';
  const renaming = rename.path === entry.path;
  const open = expanded.has(entry.path);
  const ws = store.getState();

  const lock = ws.lockOf(entry.path);
  const isProtectedHere = lock.applying.some((p) => p.path === entry.path);
  // Its own read protection is locked: an open folder shows the hint row "Gesperrt – entsperren" (Q-29).
  const lockedHere = isFolder && lock.applying.some((p) => p.path === entry.path && p.lockRead && !p.unlocked);
  const dropping = drop.at === entry.path && isFolder;
  const textFile = !isFolder && isTextFile(entry.path);
  const selected = select.sel.paths.has(entry.path);

  const menu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, viaTouch = false) => {
    // Part of a multiple selection: the menu acts on all of it (2.19); outside it the selection goes.
    const targets = targetsOf(select.sel, entry.path);
    if (targets.length > 1) return select.menu(targets, e);
    select.outside(entry.path);
    const items: MenuEntry[] = [];
    // Touch (2.19): the long press opens this menu like in Obsidian mobile; "Auswählen" starts the selection mode.
    if (viaTouch && !select.selecting) items.push({ label: t('Auswählen'), icon: <SquareCheckBig size={15} />, onClick: () => select.startTouch(entry.path) }, 'separator');
    if (isFolder) {
      if (perms.write) {
        items.push({ label: t('Neue Notiz'), icon: <FilePlus size={15} />, disabled: lock.write, onClick: () => (toggle(entry.path, true), ws.createNote(entry.path)) });
        items.push({ label: t('Neuer Ordner'), icon: <FolderPlus size={15} />, disabled: lock.write, onClick: () => (toggle(entry.path, true), ws.createFolder(entry.path)) });
        items.push({ label: t('Neue Base'), icon: <Table2 size={15} />, disabled: lock.write, onClick: () => (toggle(entry.path, true), void createBase(store, entry.path)) });
        items.push({ label: t('Einfügen'), icon: <ClipboardPaste size={15} />, hint: formatShortcut('Mod+V'), disabled: lock.write, onClick: () => (toggle(entry.path, true), void pasteFromMenu(store, entry.path)) });
        if (organize && ws.order[entry.path]) items.push({ label: t('Reihenfolge im Ordner zurücksetzen'), icon: <ListRestart size={15} />, onClick: () => void saveOrder(store, entry.path, []) });
        items.push('separator');
      }
      items.push({
        label: t('Ordner exportieren'),
        icon: <Download size={15} />,
        items: [
          { label: t('Als Website (HTML, ZIP)'), onClick: () => download(api.exportPath(vaultId, { scope: 'folder', path: entry.path, format: 'zip-html' })).catch(toastError) },
          { label: t('Als Markdown (ZIP)'), onClick: () => download(api.exportPath(vaultId, { scope: 'folder', path: entry.path, format: 'zip-md' })).catch(toastError) },
          { label: t('Als PDF'), onClick: () => download(api.exportPath(vaultId, { scope: 'folder', path: entry.path, format: 'pdf' })).catch(toastError) },
        ],
      });
    } else {
      items.push({ label: t('In neuem Tab öffnen'), icon: <FolderOpen size={15} />, onClick: () => ws.openFile(entry.path, { newTab: true }) });
      if (isMarkdown(entry.path)) {
        items.push({
          label: t('Exportieren'),
          icon: <Download size={15} />,
          disabled: lock.read,
          items: [
            { label: 'PDF', onClick: () => download(api.exportPath(vaultId, { scope: 'page', path: entry.path, format: 'pdf' })).catch(toastError) },
            { label: 'HTML', onClick: () => download(api.exportPath(vaultId, { scope: 'page', path: entry.path, format: 'html' })).catch(toastError) },
            { label: t('Markdown'), onClick: () => download(api.exportPath(vaultId, { scope: 'page', path: entry.path, format: 'md' })).catch(toastError) },
          ],
        });
        items.push({ label: t('Versionsverlauf'), icon: <History size={15} />, disabled: lock.read, onClick: () => ws.setModal('history', entry.path) });
      } else {
        items.push({ label: t('Herunterladen'), icon: <Download size={15} />, disabled: lock.read, onClick: () => download(api.rawPath(vaultId, entry.path) + '&download=1').catch(toastError) });
      }
    }
    // Only where it can be pasted (Q-118): readers find the path under "Link kopieren".
    if (perms.write) items.push({ label: t('Kopieren'), icon: <ClipboardCopy size={15} />, hint: formatShortcut('Mod+C'), disabled: lock.read, onClick: () => copyEntry(store, entry.path) });
    // Path, internal link and app link in one submenu, like on tabs and in the note header (Q-81).
    items.push(copyLinkMenu(store, entry.path, { folder: isFolder }));
    // Like Obsidian's "Bookmark" (2.19): set or removed again.
    items.push(bookmarkMenuEntry(store, { type: isFolder ? 'folder' : 'file', path: entry.path }));
    // Password protection
    if (perms.settings && (isFolder || textFile) && !isProtectedHere) {
      items.push('separator', { label: t('Kennwortschutz …'), icon: <Lock size={15} />, onClick: () => ws.setModal('protect', entry.path) });
    }
    if (lock.applying.length) {
      items.push(
        perms.settings && !isProtectedHere ? 'separator' : null,
        lock.write
          ? { label: t('Entsperren'), icon: <LockOpen size={15} />, onClick: () => void ws.unlock(entry.path) }
          : { label: t('Wieder sperren'), icon: <Lock size={15} />, onClick: () => void ws.lockAgain() },
      );
    }
    if (perms.write && organize) {
      const siblings = childNames(tree, dirname(entry.path));
      const i = siblings.indexOf(node.name);
      const moveBy = (d: number) => {
        const next = siblings.filter((n) => n !== node.name);
        next.splice(Math.max(0, Math.min(next.length, i + d)), 0, node.name);
        // Slides like a drag (Gegenprüfung A, AV-04): the rows glide to their places, the moved one lights up.
        const tree = document.querySelector(`.tree-item[data-path="${CSS.escape(entry.path)}"]`)?.closest('[role="tree"]');
        animateDrop(tree, () => void saveOrder(store, dirname(entry.path), next), { dropped: entry.path });
      };
      items.push('separator', { label: t('Nach oben'), icon: <ArrowUp size={15} />, disabled: i <= 0, onClick: () => moveBy(-1) }, { label: t('Nach unten'), icon: <ArrowDown size={15} />, disabled: i >= siblings.length - 1, onClick: () => moveBy(1) });
    }
    // A picture of the vault: edit it with an image model (2.17.0; the result is a new file next to it).
    if (perms.write && !isFolder && /\.(png|jpe?g|webp)$/i.test(entry.path) && aiAvailable()) {
      items.push('separator', { label: t('Mit KI bearbeiten …'), icon: <Paintbrush size={15} />, disabled: lock.read, onClick: () => openImageEditor({ kind: 'vault', vaultId: ws.vault.id, path: entry.path }) });
    }
    if (perms.write) {
      items.push('separator');
      if (textFile) items.push({ label: t('Duplizieren'), icon: <CopyPlus size={15} />, disabled: lock.read, onClick: () => void ws.duplicate(entry.path) });
      items.push({ label: t('Verschieben nach …'), icon: <FolderInput size={15} />, disabled: lock.write, onClick: () => ws.setModal('move', entry.path) });
      items.push({ label: t('Umbenennen'), icon: <Edit3 size={15} />, disabled: lock.write, onClick: () => rename.start(entry.path) });
      items.push({ label: t('Löschen'), icon: <Trash2 size={15} />, danger: true, disabled: lock.write, onClick: () => ws.remove(entry.path) });
    }
    openMenu(e, items);
  };

  return (
    <>
      <div
        role="treeitem"
        aria-expanded={isFolder ? open : undefined}
        aria-selected={select.sel.paths.size ? selected : activePath === entry.path}
        aria-level={depth + 1}
        className={`tree-item ${activePath === entry.path ? 'active' : ''} ${selected ? 'selected' : ''} ${dropping ? 'drop-target' : ''} ${zone ? 'drop-' + zone : ''}`}
        style={{ paddingLeft: 6 + depth * 14 }}
        draggable={perms.write && !renaming}
        tabIndex={stop === entry.path ? 0 : -1}
        title={renaming ? undefined : entry.path}
        data-path={entry.path}
        data-key={entry.path}
        // 2.25.1 (Paket A): rows slide to their new places after a drop (FLIP), a dropped-on folder lights up.
        data-reorder-key={entry.path}
        data-drop-target={isFolder ? '' : undefined}
        onPointerDown={(e) => {
          touch.current = e.pointerType === 'touch';
        }}
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-vault-path', entry.path);
          e.dataTransfer.setData('application/x-vault-type', entry.type);
          e.dataTransfer.setData('application/x-vault-id', vaultId);
          // A selected row takes the whole selection along (2.19).
          const targets = targetsOf(select.sel, entry.path);
          if (targets.length > 1) e.dataTransfer.setData('application/x-vault-paths', JSON.stringify(targets));
          e.dataTransfer.effectAllowed = 'move';
          // A lifted copy of the row instead of the browser's picture (2.25.1, Paket A; still a native drag, so notes
          // go into the editor, tabs and the AI panel as before).
          startDragGhost(e, e.currentTarget, { count: targets.length });
        }}
        onDragOver={(e) => {
          if (!perms.write) return;
          // Organize MD: upper/lower part of a row = reorder, middle of a folder = move into it.
          if (organize && e.dataTransfer.types.includes('application/x-vault-path')) {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const y = (e.clientY - r.top) / r.height;
            const z = isFolder ? (y < 0.28 ? 'before' : y > 0.72 ? 'after' : null) : y < 0.5 ? 'before' : 'after';
            e.preventDefault();
            e.stopPropagation();
            setZone(z);
            drop.set(z ? null : isFolder ? entry.path : dropFolderFor(entry.path, false));
            return;
          }
          // A file row: the drop goes into its folder, which is marked (the vault root: the whole tree).
          e.preventDefault();
          e.stopPropagation();
          drop.set(dropFolderFor(entry.path, isFolder));
        }}
        onDragLeave={() => setZone(null)}
        onDragEnd={() => drop.set(null)}
        onDrop={(e) => {
          if (!perms.write) return;
          const moved = e.dataTransfer.getData('application/x-vault-path');
          if (organize && moved && zone) {
            e.preventDefault();
            e.stopPropagation();
            setZone(null);
            drop.set(null);
            // Between two rows: the copy fades, the moved row lights up in its new place.
            landOn(null);
            const paths = draggedPaths(e.dataTransfer);
            animateDrop(e.currentTarget.parentElement, () => void reorder(store, tree, paths, entry.path, zone), { dropped: moved });
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          drop.set(null);
          setZone(null);
          const folder = dropFolderFor(entry.path, isFolder);
          if (folder) toggle(folder, true);
          // Onto a note: the copy goes to its folder's row (the one that was marked), if it is shown.
          if (!isFolder) landOn(folder ? (e.currentTarget.parentElement?.querySelector(`[data-path="${CSS.escape(folder)}"]`) ?? null) : null);
          dropIntoFolder(e, folder, store);
        }}
        onClick={(e) => {
          if (select.click(entry.path, e)) return;
          const action = treeRowClick({ isFolder, detail: e.detail, touch: touch.current });
          if (action === 'toggle') toggle(entry.path);
          else if (action === 'open') ws.openFile(entry.path, { newTab: e.metaKey || e.ctrlKey });
        }}
        onDoubleClick={(e) => {
          if (renaming) return;
          // A selection click (2.19), not a rename.
          if (e.altKey || e.shiftKey || select.selecting) return;
          // Locked: a hint instead of silence (Q-115); not on touch (a double tap is no rename there).
          const refused = !touch.current && renameRefusal({ canWrite: perms.write, locked: lock.write });
          if (refused) return void toast(refused, 'error');
          if (!treeRowRename({ canWrite: perms.write, locked: lock.write, touch: touch.current })) return;
          e.preventDefault();
          rename.start(entry.path);
        }}
        onAuxClick={(e) => e.button === 1 && !isFolder && ws.openFile(entry.path, { newTab: true })}
        // Android Chrome sends its own contextmenu during the long press: from a finger it is the touch menu as well.
        onContextMenu={renaming ? undefined : (e) => menu(e, touch.current || (e.nativeEvent as PointerEvent).pointerType === 'touch')}
        // Touch: a long press opens the menu – with "Auswählen" on top, in the selection mode the selection's menu (2.19).
        {...(renaming ? {} : select.press(entry.path, (pos) => menu(pos, true)))}
      >
        {isFolder ? <ChevronRight size={14} className={`tree-chevron ${open ? 'open' : ''}`} /> : <span style={{ width: 14 }} />}
        {isFolder ? open ? <FolderOpen size={15} /> : <Folder size={15} /> : fileIcon(entry.path)}
        {renaming ? (
          <InlineRename path={entry.path} className="name" editing onEditingChange={(on) => !on && rename.end()} onClose={rename.end} />
        ) : (
          <span className="name">{isFolder || !isMarkdown(entry.path) ? node.name : noteTitle(entry.path)}</span>
        )}
        {entry.protection && (lock.write ? <Lock size={12} className="tree-lock" aria-label={t('Kennwortgeschützt')} /> : <LockOpen size={12} className="tree-lock unlocked" aria-label={t('Entsperrt')} />)}
        {!isFolder && !isMarkdown(entry.path) && <span className="ext">{extname(entry.path)}</span>}
      </div>
      {isFolder && open && lockedHere && (
        <div
          role="treeitem"
          aria-level={depth + 2}
          className="tree-item tree-unlock"
          style={{ paddingLeft: 6 + (depth + 1) * 14 }}
          tabIndex={stop === unlockKey(entry.path) ? 0 : -1}
          data-key={unlockKey(entry.path)}
          onClick={() => void ws.unlock(entry.path)}
        >
          <span style={{ width: 14 }} />
          <Lock size={14} />
          <span className="name">{t('Gesperrt – entsperren')}</span>
        </div>
      )}
      {isFolder && open && node.children.map((c) => <TreeNode key={c.entry.path} node={c} depth={depth + 1} expanded={expanded} toggle={toggle} tree={tree} organize={organize} rename={rename} drop={drop} stop={stop} select={select} />)}
    </>
  );
}

