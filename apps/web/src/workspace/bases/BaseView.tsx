import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  ExternalLink,
  Filter,
  Group as GroupIcon,
  Layers2,
  LayoutGrid,
  List as ListIcon,
  Map as MapIcon,
  Plus,
  Search,
  Settings2,
  SquareKanban,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import {
  BaseContext,
  VIEW_TYPES,
  availableProperties,
  editBase,
  fromPropertyId,
  frontmatterBlock,
  groupValueFor,
  newItemDefaults,
  parseBase,
  parsePropertyId,
  propLabel,
  runView,
  cellWrite,
  editAddView,
  editDeleteView,
  editDuplicateView,
  editGlobalFilters,
  editGroupBy,
  editGroupOrder,
  formulaWidgets,
  propertyWidgets,
  editMoveView,
  editRemoveFormula,
  editRenameView,
  editSort,
  editSortList,
  editViewOption,
  renameViewLinks,
  uniqueViewName,
  viewNameError,
  toFrontmatter,
  type BaseFile,
  type FilterNode,
  type ResultGroup,
  type RowContext,
  type SortSpec,
  type Value,
} from '@vault/bases';
import { joinPath, t, tn } from '@vault/shared';
import { countFiles, countLinks } from '../../lib/counts';
import { parse as parseYaml } from 'yaml';
import { api } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';
import { readUserItem, userKey, writeUserItem } from '../../lib/user-storage';
import { openMenu, prompt, updateMenu, type MenuEntry } from '../../components/ui';
import { moveIndex } from '../../lib/reorder';
import { usePopover } from '../../lib/use-popover';
import { inferType, usePropertyTypes } from '../Properties';
import { uniquePath, useWorkspace, useWorkspaceStore } from '../store';
import { requestTitleEdit } from '../InlineRename';
import { CardsView, ListView } from './CardsView';
import { FilterEditor } from './FilterEditor';
import { useCollapsedGroups } from './groups';
import { KanbanView } from './KanbanView';
import { GroupPanel, PropertiesPanel, ResultsPanel, ViewSettings } from './panels';
import { NoteEditor, VIEW_LABELS, exportTable, sortToYaml, toCSV, toHtmlTable, toMarkdownTable, toTSV, type LayoutProps } from './shared';
import { TableView } from './TableView';

const MapView = lazy(() => import('./MapView'));

const VIEW_ICONS: Record<string, typeof Table2> = { table: Table2, cards: LayoutGrid, list: ListIcon, kanban: SquareKanban, map: MapIcon };

/* ---------------- data ---------------- */

interface DataCache {
  files: BaseFile[];
  at: number;
  promise: Promise<BaseFile[]> | null;
  listeners: Set<(f: BaseFile[]) => void>;
}
const caches = new Map<string, DataCache>();

function cacheFor(vaultId: string): DataCache {
  let c = caches.get(vaultId);
  if (!c) caches.set(vaultId, (c = { files: [], at: 0, promise: null, listeners: new Set() }));
  return c;
}

function reload(vaultId: string, maxAgeMs: number): Promise<BaseFile[]> {
  const c = cacheFor(vaultId);
  if (c.promise) return c.promise;
  if (c.at && Date.now() - c.at < maxAgeMs) return Promise.resolve(c.files);
  c.promise = api
    .baseData(vaultId)
    .then((files) => {
      c.files = files;
      c.at = Date.now();
      for (const l of c.listeners) l(files);
      return files;
    })
    .finally(() => (c.promise = null));
  return c.promise;
}

/** All files with properties; refreshed after edits (the server index follows the saved files). */
function useBaseFiles(): [BaseFile[], boolean, (path: string, patch: (props: Record<string, unknown>) => Record<string, unknown>) => void] {
  const vaultId = useWorkspace((s) => s.vault.id);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const entries = useWorkspace((s) => s.entries);
  const [files, setFiles] = useState<BaseFile[]>(() => cacheFor(vaultId).files);
  const [loaded, setLoaded] = useState(() => cacheFor(vaultId).at > 0);
  useEffect(() => {
    const c = cacheFor(vaultId);
    const l = (f: BaseFile[]) => {
      setFiles(f);
      setLoaded(true);
    };
    c.listeners.add(l);
    void reload(vaultId, 2000).then(l, toastError);
    return () => {
      c.listeners.delete(l);
    };
  }, [vaultId]);
  // Saved notes reach the index after the store debounce – reload a little later.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => void reload(vaultId, 0).catch(() => {}), 2500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contentVersion, entries, vaultId]);
  const patch = useCallback(
    (path: string, fn: (props: Record<string, unknown>) => Record<string, unknown>) => {
      const c = cacheFor(vaultId);
      c.files = c.files.map((f) => (f.path === path ? { ...f, props: fn({ ...(f.props ?? {}) }) } : f));
      for (const l of c.listeners) l(c.files);
    },
    [vaultId],
  );
  return [files, loaded, patch];
}

/* ---------------- component ---------------- */

export interface BaseViewProps {
  source: string;
  /** Saves a changed definition; null = read-only (no write permission). */
  onSourceChange: ((next: string) => void) | null;
  /** File the base is shown for (`this`): the base itself, or the note it is embedded in. */
  thisPath: string | null;
  /** The .base file itself (null for ```base blocks). */
  basePath: string | null;
  viewName?: string;
  embedded?: boolean;
  /** Key for remembering the selected view. */
  stateKey: string;
}

interface Change {
  path: string;
  key: string;
  before: unknown;
  after: unknown;
}

const findKeyIn = (obj: Record<string, unknown>, key: string) => Object.keys(obj).find((k) => k === key) ?? Object.keys(obj).find((k) => k.toLowerCase() === key.toLowerCase()) ?? key;

export function BaseView({ source, onSourceChange, thisPath, basePath, viewName, embedded, stateKey }: BaseViewProps) {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const canWrite = useWorkspace((s) => s.perms.write);
  const [files, loaded, patchLocal] = useBaseFiles();
  const [types, setType] = usePropertyTypes(vaultId);
  const { config, error } = useMemo(() => parseBase(source), [source]);
  const [viewIdx, setViewIdx] = useState(() => {
    // Per user (Q-10): the key names the base and the note.
    const saved = Number(readUserItem(`vault.base.view.${stateKey}`));
    return Number.isInteger(saved) && saved >= 0 ? saved : 0;
  });
  const namedIndex = viewName ? config.views.findIndex((v) => v.name === viewName) : -1;
  const index = viewName && namedIndex >= 0 && viewIdx === -1 ? namedIndex : Math.min(Math.max(0, viewIdx), config.views.length - 1);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const result = useMemo(() => runView(config, index, files, { types, thisPath, search }), [config, index, files, types, thisPath, search]);
  const view = result.view;
  const writable = !!onSourceChange;
  const undo = useRef<{ done: Change[][]; undone: Change[][] }>({ done: [], undone: [] });

  // An embed names its view (![[x.base#View]]); show it first.
  useEffect(() => {
    if (viewName) setViewIdx(-1);
  }, [viewName]);

  const selectView = (i: number) => {
    setViewIdx(i);
    writeUserItem(`vault.base.view.${stateKey}`, String(i));
  };

  // Edits build on the newest text, also when several follow each other before a re-render.
  const latest = useRef({ prop: source, text: source });
  if (latest.current.prop !== source) latest.current = { prop: source, text: source };
  const edit = (fn: Parameters<typeof editBase>[1]) => {
    if (!onSourceChange) return;
    try {
      const next = editBase(latest.current.text, fn);
      latest.current.text = next;
      onSourceChange(next);
    } catch (e) {
      toastError(e);
    }
  };
  /** Applies a text change (edits.ts) on top of the newest text. */
  const apply = (fn: (text: string) => string) => {
    if (!onSourceChange) return;
    try {
      const next = fn(latest.current.text);
      latest.current.text = next;
      onSourceChange(next);
    } catch (e) {
      toastError(e);
    }
  };
  const setView = (key: string, value: unknown) => apply((text) => editViewOption(text, index, key, value));

  const allProps = useMemo(() => availableProperties(config, files), [config, files]);
  /** Property types like Obsidian's type manager: types.json, otherwise inferred from the first value. */
  const effectiveTypes = useMemo(() => {
    const out: Record<string, string> = {};
    for (const f of files)
      for (const [k, v] of Object.entries(f.props ?? {})) if (!(k in out) && v !== null && v !== undefined && v !== '') out[k] = inferType(k, v, types);
    return { ...out, ...types };
  }, [files, types]);
  /** Widgets for the filter editor exactly like Obsidian's type manager (formulas: their result type). */
  const filterWidgets = useMemo(() => {
    const w = propertyWidgets(files, types);
    return { ...w, ...formulaWidgets(config.formulas, w, files) };
  }, [files, types, config.formulas]);
  const label = useCallback((id: string) => propLabel(config, id), [config]);
  const propOptions = useMemo(() => allProps.map((id) => ({ id, label: label(id) })), [allProps, label]);

  /* ----- sorting & grouping (Obsidian semantics) ----- */

  const setSort = (prop: string, dir: 'ASC' | 'DESC' | 'NONE' | 'TOGGLE') => apply((text) => editSort(text, index, prop, dir));
  const setGroupBy = (g: SortSpec | null) => apply((text) => editGroupBy(text, index, g));
  const setGroupOrder = (keys: Value[] | null) => apply((text) => editGroupOrder(text, index, keys === null ? null : keys.map((k) => toFrontmatter(k, result.context, basePath ?? ''))));
  const removeFormula = (name: string) => apply((text) => editRemoveFormula(text, name));
  const renameView = (name: string): string | null => {
    const n = name.trim();
    const err = viewNameError(config.views.map((v) => v.name), n, view.name);
    if (err === 'empty') return t('Der Ansichtsname darf nicht leer sein.');
    if (err === 'invalid') return t('Name einer Sicht darf nicht enthalten: {chars}', { chars: '# : | ^ %% [[ ]]' });
    if (err === 'duplicate') return t('Der Ansichtsname existiert bereits.');
    const old = view.name;
    apply((text) => editRenameView(text, index, n));
    // Like Obsidian: links/embeds "x.base#Old" in other notes follow the new name.
    if (basePath) void updateViewLinks(basePath, old, n);
    return null;
  };
  const updateViewLinks = async (base: string, oldName: string, newName: string) => {
    // Fresh index data: the cached list may miss links written moments ago.
    const all = await reload(vaultId, 0).catch(() => files);
    const ctx = new BaseContext(all);
    const isTheBase = (linkpath: string, source: string) => ctx.resolveFile(linkpath, source)?.path === base;
    let count = 0;
    let notes = 0;
    for (const f of all) {
      if (!f.refs?.some((r) => r.link.includes('#'))) continue;
      try {
        const text = await api.readText(vaultId, f.path);
        const next = renameViewLinks(text ?? '', (lp) => isTheBase(lp, f.path), oldName, newName);
        if (next === null) continue;
        await api.writeText(vaultId, f.path, next);
        notes++;
        count += (text!.match(new RegExp(`#${oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'gi')) ?? []).length;
      } catch (e) {
        toastError(e);
      }
    }
    if (notes) toast(t('{links} in {files} aktualisiert', { links: countLinks(count), files: countFiles(notes) }));
  };

  /* ----- toolbar menus ----- */

  /**
   * The views menu. Since 2.25.1 (Gegenprüfung A, AV-05) the views can be dragged in it like the vault cards, and
   * "Sicht nach oben/unten" keeps the menu open: the entries slide to their new places (FLIP) and the moved one lights up.
   */
  const viewMenu = (e: React.MouseEvent) => {
    // The menu outlives renders while it is open: it keeps its own copy of the order and of the current view.
    let views = config.views;
    let cur = index;
    const move = (from: number, to: number, slide: boolean) => {
      if (from === to || to < 0 || to >= views.length) return;
      const name = views[cur]?.name;
      apply((text) => editMoveView(text, from, to));
      views = moveIndex(views, from, to);
      cur = Math.max(0, views.findIndex((v) => v.name === name));
      selectView(cur);
      updateMenu(build(), slide ? views[to].name : undefined);
    };
    const build = (): MenuEntry[] => [
      ...views.map((v, i) => {
        const Icon = VIEW_ICONS[v.type] ?? Table2;
        return { label: (i === cur ? '✓ ' : '') + v.name, icon: <Icon size={15} />, reorderKey: writable ? v.name : undefined, onClick: () => selectView(i) };
      }),
      ...(writable
        ? ([
            'separator',
            {
              label: t('Sicht hinzufügen'),
              icon: <Plus size={15} />,
              // Like Obsidian: a table named "Sicht" ("Sicht 2" …), then its settings to pick the layout.
              onClick: () => {
                apply((text) => editAddView(text, 'table', uniqueViewName(views.map((v) => v.name), t('Sicht'))));
                selectView(views.length);
                setPanel('settings');
              },
            },
            {
              label: t('Sicht duplizieren'),
              icon: <Copy size={15} />,
              onClick: () => {
                apply((text) => editDuplicateView(text, cur, uniqueViewName(views.map((v) => v.name), views[cur].name)));
                selectView(views.length);
              },
            },
            cur > 0 && {
              label: t('Standardansicht'),
              icon: <Layers2 size={15} />,
              onClick: () => {
                apply((text) => editMoveView(text, cur, 0));
                selectView(0);
              },
            },
            cur > 0 && { label: t('Sicht nach oben'), icon: <ArrowUp size={15} />, keepOpen: true, onClick: () => move(cur, cur - 1, true) },
            cur < views.length - 1 && { label: t('Sicht nach unten'), icon: <ArrowDown size={15} />, keepOpen: true, onClick: () => move(cur, cur + 1, true) },
            views.length > 1 && {
              label: t('Sicht löschen'),
              icon: <Trash2 size={15} />,
              danger: true,
              onClick: () => {
                apply((text) => editDeleteView(text, cur));
                selectView(Math.max(0, cur - 1));
              },
            },
          ] as MenuEntry[])
        : []),
    ];
    openMenu(e, build(), writable ? { onReorder: (from, to) => move(from, to, false) } : {});
  };

  const sortMenu = (e: React.MouseEvent) => {
    const sorts = view.sort ?? [];
    openMenu(e, [
      ...sorts.map((s, i) => ({
        label: `${label(s.property)} ${s.direction === 'DESC' ? '↓' : '↑'}`,
        icon: s.direction === 'DESC' ? <ArrowDown size={15} /> : <ArrowUp size={15} />,
        items: [
          { label: t('Aufsteigend'), onClick: () => apply((text) => editSortList(text, index, sorts.map((x, j) => (j === i ? { ...x, direction: 'ASC' as const } : x)))) },
          { label: t('Absteigend'), onClick: () => apply((text) => editSortList(text, index, sorts.map((x, j) => (j === i ? { ...x, direction: 'DESC' as const } : x)))) },
          i > 0 && { label: t('Nach oben'), onClick: () => apply((text) => editSortList(text, index, swap(sorts, i, i - 1))) },
          i < sorts.length - 1 && { label: t('Nach unten'), onClick: () => apply((text) => editSortList(text, index, swap(sorts, i, i + 1))) },
          { label: t('Entfernen'), danger: true, onClick: () => setView('sort', sorts.length > 1 ? sortToYaml(sorts.filter((_, j) => j !== i)) : undefined) },
        ] as MenuEntry[],
      })),
      sorts.length > 0 && 'separator',
      {
        label: t('Sortierung hinzufügen'),
        icon: <Plus size={15} />,
        items: propOptions.filter((p) => !sorts.some((s) => s.property === p.id)).map((p) => ({ label: p.label, onClick: () => apply((text) => editSortList(text, index, [...sorts, { property: p.id, direction: 'ASC' }])) })),
      },
      sorts.length > 0 && { label: t('Sortierung entfernen'), danger: true, onClick: () => setView('sort', undefined) },
    ]);
  };

  const [panel, setPanel] = useState<'filter' | 'props' | 'settings' | 'group' | 'results' | null>(null);
  const [focusFormula, setFocusFormula] = useState<string | null>(null);
  // Like Obsidian: the toolbar badge counts this view's filters.
  const filterCount = countConditions(view.filters);
  const globalCount = countConditions(config.filters);

  /* ----- new notes (like Obsidian's "New" button) ----- */
  const [newNote, setNewNote] = useState<{ path: string; fileId: string; props: Record<string, unknown> } | null>(null);
  /** Whether a note with these properties would show up in the view (ignoring manual groups and the limit). */
  const matchesFilters = (path: string, props: Record<string, unknown>) => {
    const plain = { ...config, views: config.views.map((v, i) => (i === index ? { ...v, groupOrder: undefined, limit: undefined } : v)) };
    const probe = runView(plain, index, [...files.filter((f) => f.path !== path), { path, size: 0, ctime: Date.now(), mtime: Date.now(), props, tags: tagsOf(props), links: [] }], { types, thisPath });
    return probe.rows.some((r) => r.file.path === path);
  };
  // The popover shows the warning live, from the note's current properties.
  const newNoteFile = newNote ? files.find((f) => f.path === newNote.path) : undefined;
  const newNoteFiltered = newNote ? !matchesFilters(newNote.path, newNoteFile?.props ?? newNote.props) : false;
  const newItem = async (extra: { props?: Record<string, unknown>; folder?: string; title?: string } = {}) => {
    const ctx = new BaseContext(files, { formulas: config.formulas, thisPath });
    const defaults = newItemDefaults(config, view, ctx, effectiveTypes);
    let fm: Record<string, unknown> = defaults.frontmatter;
    let folder = config.newItemFolder ?? '';
    if (config.newItemTemplate) {
      const tpl = files.find((f) => f.path === config.newItemTemplate) ?? ctx.resolveFile(config.newItemTemplate, basePath ?? '');
      if (tpl) {
        if (!folder) folder = tpl.path.includes('/') ? tpl.path.slice(0, tpl.path.lastIndexOf('/')) : '';
        try {
          const text = await api.readText(vaultId, tpl.path);
          const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text ?? '');
          fm = (m ? (parseYaml(m[1]) as Record<string, unknown>) : null) ?? {};
        } catch {
          fm = { ...(tpl.props ?? {}) };
        }
      }
    }
    if (!folder) folder = defaults.folder;
    if (extra.folder !== undefined) folder = extra.folder;
    if (!folder && basePath && basePath.includes('/')) folder = basePath.slice(0, basePath.lastIndexOf('/'));
    if (!folder && thisPath && thisPath.includes('/')) folder = thisPath.slice(0, thisPath.lastIndexOf('/'));
    // Like Obsidian: "Unbenannt" right away, opened with the title ready for renaming.
    const props: Record<string, unknown> = { ...fm, ...extra.props };
    const dir = folder.replace(/^\/+|\/+$/g, '');
    const path = uniquePath(new Set([...store.getState().entries.keys(), ...files.map((f) => f.path)]), joinPath(dir, `${t('Unbenannt')}.md`));
    try {
      const entry = await api.createEntry(vaultId, path, 'file', frontmatterBlock(props));
      // Like Obsidian: warn when the new note does not match the filters.
      void reload(vaultId, 0);
      requestTitleEdit(entry.path);
      store.setState((st) => ({ readMode: { ...st.readMode, [entry.path]: false } }));
      // Like Obsidian: desktop edits the new note in a popover at the base, phones open it in a tab.
      if (entry.id && NoteEditor && !window.matchMedia('(max-width: 820px)').matches) setNewNote({ path: entry.path, fileId: entry.id, props });
      else {
        if (!matchesFilters(entry.path, props)) toast(t('Diese Notiz wird herausgefiltert, da sie nicht deinen Kriterien entspricht'));
        store.getState().openFile(entry.path, { newTab: true });
      }
    } catch (e) {
      toastError(e);
    }
  };

  /* ----- editing note properties (with undo/redo like Obsidian) ----- */
  /** Writes one property: undefined removes the key, null keeps it empty ("key:"). */
  const writeProps = async (path: string, key: string, value: unknown) => {
    patchLocal(path, (p) => {
      const k = findKeyIn(p, key);
      if (value === undefined) delete p[k];
      else p[k] = value;
      return p;
    });
    try {
      // Like Obsidian (processFrontMatter): the frontmatter is written anew.
      if (value === undefined) await api.patchProperties(vaultId, path, {}, [key], true);
      else await api.patchProperties(vaultId, path, { [key]: value }, [], true);
    } catch (e) {
      toastError(e);
      void reload(vaultId, 0);
    }
  };
  /**
   * Like Obsidian's updateProperty: an empty value ("" or []) keeps the key empty, a missing key stays
   * missing; `removeEmpty` deletes the key instead (moving a kanban card to "None").
   */
  const setCell = (row: RowContext, id: string, value: unknown, removeEmpty = false) => {
    const { key, before, after } = cellWrite(row.file.props ?? {}, parsePropertyId(id).name, value, removeEmpty);
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    undo.current.done.push([{ path: row.file.path, key, before, after }]);
    undo.current.undone = [];
    void writeProps(row.file.path, key, after);
  };
  const applyChanges = (changes: Change[], dir: 'before' | 'after') => {
    for (const c of changes) void writeProps(c.path, c.key, c[dir]);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Mod+Z undoes, Mod+Shift+Z and Ctrl+Y (Windows/Linux) redo. Text fields keep their own undo; a checkbox (just
    // toggled, so it has the focus) does not (bugfix after 2.25).
    const key = e.key.toLowerCase();
    const redo = (key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey);
    if (!(e.metaKey || e.ctrlKey) || e.altKey || (key !== 'z' && !redo)) return;
    // Only fields of the base itself: embedded in a note (![[x.base]]) the note's editor around it is contenteditable too
    // and swallowed every undo of the base (2.25.1, Prüfbericht 3-A1).
    const field = (e.target as HTMLElement).closest('textarea, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"]):not([type="radio"]):not([type="button"])');
    if (field && e.currentTarget.contains(field)) return;
    const u = undo.current;
    const batch = redo ? u.undone.pop() : u.done.pop();
    if (!batch) return;
    e.preventDefault();
    (redo ? u.done : u.undone).push(batch);
    applyChanges(batch, redo ? 'after' : 'before');
  };

  /* ----- kanban ----- */
  const collapse = useCollapsedGroups(userKey(stateKey), view.name);
  const groupProp = view.groupBy?.property;
  const isFolderGroup = groupProp === 'file.folder';
  const folderOf = (g: ResultGroup) => {
    const f = g.key.toString();
    return f === '/' || f === 'null' ? '' : f;
  };
  const moveCard = async (row: RowContext, to: ResultGroup) => {
    if (!groupProp) return;
    if (isFolderGroup) {
      await store.getState().move(row.file.path, folderOf(to));
      void reload(vaultId, 0);
      return;
    }
    if (!row.file.path.toLowerCase().endsWith('.md')) return toastError(new Error(t('Nur Notizen (.md) lassen sich verschieben')));
    setCell(row, groupProp, groupValueFor(to.key, groupProp, result.context, row.file.path, effectiveTypes), true);
  };
  const newCard = (g: ResultGroup) => {
    if (isFolderGroup) return void newItem({ folder: folderOf(g), title: t('Neue Notiz in „{label}“', { label: g.label }) });
    const value = groupValueFor(g.key, groupProp!, result.context, '', effectiveTypes);
    return void newItem({ props: value === null ? {} : { [parsePropertyId(groupProp!).name]: value }, title: t('Neue Notiz in „{label}“', { label: g.label }) });
  };

  /* ----- copy / export ----- */
  const copyTable = async () => {
    const table = exportTable(result, label);
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': new Blob([toTSV(table)], { type: 'text/plain' }), 'text/html': new Blob([toHtmlTable(table)], { type: 'text/html' }) })]);
      } else await navigator.clipboard.writeText(toMarkdownTable(table));
      toast(t('Kopiert'));
    } catch {
      toastError(new Error(t('Kopieren fehlgeschlagen')));
    }
  };
  const exportCsv = () => {
    const blob = new Blob([toCSV(exportTable(result, label))], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${view.name}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  // Commands from the palette for the open .base file.
  const switchRef = useRef<HTMLButtonElement>(null);
  const handlers = useRef<Record<string, () => void>>({});
  handlers.current = {
    copy: () => void copyTable(),
    changeView: () => {
      const r = switchRef.current?.getBoundingClientRect();
      if (r) viewMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {}, stopPropagation: () => {} } as unknown as React.MouseEvent);
    },
    addView: () => {
      const r = switchRef.current?.getBoundingClientRect();
      if (r) viewMenu({ clientX: r.left, clientY: r.bottom + 4, preventDefault: () => {}, stopPropagation: () => {} } as unknown as React.MouseEvent);
    },
    addItem: () => void newItem(),
  };
  useEffect(() => {
    if (embedded || !basePath) return;
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ path: string; cmd: string }>).detail;
      if (d?.path === basePath) handlers.current[d.cmd]?.();
    };
    window.addEventListener('vault:base-command', on);
    return () => window.removeEventListener('vault:base-command', on);
  }, [embedded, basePath]);

  const layout: LayoutProps = {
    result,
    config,
    label,
    writable,
    canWrite,
    types,
    setType,
    embedded: !!embedded,
    collapse,
    setView,
    edit,
    apply,
    setCell,
    setSort,
    setGroupBy,
    setGroupOrder,
    newItem: (o) => void newItem(o),
    openGroupEditor: () => setPanel('group'),
    editFormula: (name) => {
      setFocusFormula(name);
      setPanel('props');
    },
  };

  const Icon = VIEW_ICONS[view.type] ?? Table2;
  const notFound = viewName && namedIndex < 0;
  let body: ReactNode;
  if (error) body = null;
  else if (notFound) body = <div className="base-message error-text">{t('Sicht „{view}“ nicht gefunden', { view: viewName })}</div>;
  else if (!loaded) body = <div className="base-empty faint">{t('Daten werden geladen …')}</div>;
  else if (!VIEW_ICONS[view.type]) body = <div className="base-message error-text">{t('Base wurde mit einem unbekannten Layout konfiguriert: {viewtype}', { viewtype: view.type })}</div>;
  else if (view.type === 'cards') body = <CardsView {...layout} />;
  else if (view.type === 'list') body = <ListView {...layout} />;
  else if (view.type === 'kanban')
    body = (
      <KanbanView
        {...layout}
        onMoveCard={(row, g) => void moveCard(row, g)}
        onNewCard={newCard}
        propOptions={propOptions.filter((p) => !['file.file', 'file.path', 'file.ctime', 'file.mtime', 'file.name', 'file.fullname', 'file.basename'].includes(p.id))}
      />
    );
  else if (view.type === 'map')
    body = (
      <Suspense fallback={<div className="base-empty faint">{t('Karte wird geladen …')}</div>}>
        <MapView {...layout} />
      </Suspense>
    );
  else body = <TableView {...layout} />;

  // Like Obsidian: the results button counts before the search (the search box has its own count).
  const shown = view.limit && result.total > view.limit ? view.limit : result.total;
  const limited = shown < result.total;
  return (
    <div className={`base-view ${embedded ? 'embedded' : ''}`} data-view-type={view.type} onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="base-toolbar" role="toolbar" aria-label={t('Base-Werkzeuge')}>
        <button ref={switchRef} className="btn small ghost base-view-switch" onClick={viewMenu} onContextMenu={(e) => (e.preventDefault(), setPanel('settings'))} aria-label={t('Sicht ändern')}>
          <Icon size={15} /> {view.name} <ChevronDown size={13} />
        </button>
        {/* No „0 Ergebnisse“ while the data loads (2.25.1, Prüfbericht P6-d); the place stays. */}
        <button className={`btn small ghost base-count ${limited ? 'active' : ''}`} aria-live="polite" style={loaded ? undefined : { visibility: 'hidden' }} onClick={() => setPanel(panel === 'results' ? null : 'results')} title={t('Ergebnisse')}>
          {tn(shown, '{n} Ergebnis', '{n} Ergebnisse')}
          {limited ? t(' (max. {limit})', { limit: view.limit ?? shown }) : ''}
        </button>
        <span className="spacer" />
        <button className={`icon-btn small ${searchOpen ? 'active' : ''}`} onClick={() => (setSearchOpen(!searchOpen), searchOpen && setSearch(''))} title={t('Suche')} aria-label={t('Suche')} aria-pressed={searchOpen}>
          <Search size={15} />
        </button>
        <button className={`icon-btn small ${view.sort?.length ? 'active' : ''}`} onClick={sortMenu} title={t('Sortieren')} aria-label={t('Sortieren')} disabled={!writable && !view.sort?.length}>
          <ArrowDownUp size={15} />
        </button>
        <button className={`icon-btn small ${filterCount ? 'active' : ''}`} onClick={() => setPanel(panel === 'filter' ? null : 'filter')} title={t('Filter')} aria-label={t('Filter')} aria-pressed={panel === 'filter'}>
          <Filter size={15} />
          {filterCount > 0 && <span className="base-badge">{filterCount}</span>}
        </button>
        <button className={`icon-btn small ${view.groupBy ? 'active' : ''}`} onClick={() => setPanel(panel === 'group' ? null : 'group')} title={t('Gruppe')} aria-label={t('Gruppieren')} aria-pressed={panel === 'group'}>
          <GroupIcon size={15} />
        </button>
        <button className="icon-btn small" onClick={() => setPanel(panel === 'props' ? null : 'props')} title={t('Eigenschaften')} aria-label={t('Eigenschaften')} aria-pressed={panel === 'props'}>
          <Columns3 size={15} />
        </button>
        <button className="icon-btn small" onClick={() => setPanel(panel === 'settings' ? null : 'settings')} title={t('Sicht konfigurieren')} aria-label={t('Sicht konfigurieren')} aria-pressed={panel === 'settings'}>
          <Settings2 size={15} />
        </button>
        {canWrite && (
          <button className="btn small" onClick={() => void newItem()} title={t('Neue Notiz, passend zu den Filtern')}>
            <Plus size={14} /> {t('Neu')}
          </button>
        )}
      </div>
      {searchOpen && (
        <div className="base-search row">
          <Search size={14} className="faint" />
          <input className="input small" autoFocus value={search} placeholder={t('Suchen …')} aria-label={t('In der Base suchen')} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && (setSearch(''), setSearchOpen(false))} />
          {search && <span className="faint">{t('{count} angezeigt', { count: result.searched })}</span>}
          <button className="icon-btn small" aria-label={t('Suche schließen')} onClick={() => (setSearch(''), setSearchOpen(false))}>
            <X size={14} />
          </button>
        </div>
      )}
      {error && (
        <div className="base-message error-text base-parse-error">
          {t('Deine Base-Datei kann nicht aufgelöst werden:')} {error}
        </div>
      )}
      {!error && result.errors.length > 0 && (
        <div className="base-message warn-text" title={result.errors.join('\n')}>
          {result.errors[0]}
          {result.errors.length > 1 ? t(' (+{value} weitere)', { value: result.errors.length - 1 }) : ''}
        </div>
      )}
      {panel && !error && (
        <div className="base-panel">
          <button className="icon-btn small base-panel-close" onClick={() => setPanel(null)} aria-label={t('Schließen')}>
            <X size={14} />
          </button>
          {panel === 'filter' && (
            <>
              {/* Like Obsidian: "Alle Sichten" (folded at first) above "Diese Sicht", each with its count. */}
              <FilterSection label={t('Alle Sichten')} count={globalCount} defaultOpen={false}>
                <FilterEditor value={config.filters} properties={propOptions} types={filterWidgets} onChange={(f) => apply((text) => editGlobalFilters(text, f))} />
              </FilterSection>
              <FilterSection label={t('Diese Sicht')} count={filterCount} defaultOpen>
                <FilterEditor value={view.filters} properties={propOptions} types={filterWidgets} onChange={(f) => setView('filters', f)} />
              </FilterSection>
              {!writable && <p className="hint">{t('Nur lesbar – dir fehlt die Schreibberechtigung.')}</p>}
            </>
          )}
          {panel === 'props' && <PropertiesPanel key={focusFormula ?? ''} config={config} view={view} all={propOptions} label={label} writable={writable} setView={setView} edit={edit} removeFormula={removeFormula} focusFormula={focusFormula} editFormula={layout.editFormula} />}
          {panel === 'group' && <GroupPanel result={result} files={files} props={propOptions} writable={writable} label={label} setGroupBy={setGroupBy} setGroupOrder={setGroupOrder} />}
          {panel === 'results' && <ResultsPanel result={result} writable={writable} setView={setView} onCopy={() => void copyTable()} onExport={exportCsv} />}
          {panel === 'settings' && <ViewSettings config={config} view={view} props={propOptions} writable={writable} embedded={!!embedded} setView={setView} edit={edit} renameView={renameView} />}
        </div>
      )}
      <div className="base-body">{body}</div>
      {newNote && NoteEditor && (
        <NewItemPopover
          path={store.getState().entries.has(newNote.path) ? newNote.path : (files.find((f) => f.path === newNote.path)?.path ?? newNote.path)}
          fileId={newNote.fileId}
          filtered={newNoteFiltered}
          onClose={() => setNewNote(null)}
          onOpenTab={(p) => {
            setNewNote(null);
            store.getState().openFile(p, { newTab: true });
          }}
        />
      )}
    </div>
  );
}

/** Floating editor for a new item (Obsidian's "bases-new-item-popover"). */
function NewItemPopover({ path, fileId, filtered, onClose, onOpenTab }: { path: string; fileId: string; filtered: boolean; onClose: () => void; onOpenTab: (path: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const Editor = NoteEditor!;
  // Follow renames of the new note (the tree entry keeps its id).
  const current = useWorkspace((s) => [...s.entries.values()].find((e) => e.id === fileId)?.path ?? path);
  // Clicks in a context menu, a dialog or an editor tooltip opened from the popover keep it open.
  usePopover(ref, true, onClose, { ignore: '.context-menu, .modal, .cm-tooltip', keepEscapeInInputs: true, passEscape: true });
  return createPortal(
    <div className="bases-new-item-popover" ref={ref} role="dialog" aria-label={t('Neue Notiz')}>
      <div className="bases-new-item-popover-head">
        <span className="faint">{current}</span>
        <span className="spacer" />
        <button className="icon-btn small" title={t('In neuem Tab öffnen')} aria-label={t('In neuem Tab öffnen')} onClick={() => onOpenTab(current)}>
          <ExternalLink size={14} />
        </button>
        <button className="icon-btn small" aria-label={t('Schließen')} onClick={onClose}>
          <X size={14} />
        </button>
      </div>
      {filtered && <div className="bases-filter-query-message">{t('Diese Notiz wird herausgefiltert, da sie nicht deinen Kriterien entspricht')}</div>}
      <div className="bases-new-item-popover-body">
        <Editor key={fileId} path={current} fileId={fileId} />
      </div>
    </div>,
    document.body,
  );
}

function swap<T>(list: T[], a: number, b: number): T[] {
  const next = [...list];
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

function FilterSection({ label, count, defaultOpen, children }: { label: string; count: number; defaultOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className="base-filter-section">
      <button type="button" className="base-group-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />} {label} {count > 0 && <span className="base-badge">{count}</span>}
      </button>
      {open && children}
    </div>
  );
}

/** Filter count like Obsidian's badge: the entries of the top group (a single expression counts 1). */
function countConditions(f: FilterNode | undefined): number {
  if (!f) return 0;
  if (typeof f !== 'object') return 1;
  const list = Object.values(f as Record<string, FilterNode[]>)[0];
  return Array.isArray(list) ? list.length : 1;
}

function tagsOf(props: Record<string, unknown>): string[] {
  const raw = props.tags ?? props.tag;
  return (Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : []).map((x) => String(x).replace(/^#/, ''));
}
