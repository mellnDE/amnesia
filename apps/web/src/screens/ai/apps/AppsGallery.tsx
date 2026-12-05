import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AppWindow,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpDown,
  BookOpen,
  Calculator,
  Calendar,
  ChartColumn,
  ChevronDown,
  CircleCheck,
  ClipboardCopy,
  ClipboardList,
  Clock,
  Code,
  Copy,
  CopyPlus,
  FileCode2,
  FileImage,
  FilePlus2,
  FileQuestion,
  FolderInput,
  GripVertical,
  Heart,
  Home,
  ImageDown,
  LayoutGrid,
  List,
  Map as MapIcon,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  Pencil,
  PiggyBank,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Table,
  Target,
  Trash2,
  WandSparkles,
} from 'lucide-react';
import { AI_APP_CATEGORY_NAME_MAX, AI_APP_TITLE_MAX, fenced, locale, t, tx, type AiAppCategoryDTO, type AiAppDTO, type WidgetConfig } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { toast, toastError } from '../../../lib/store';
import { updateSettings, useSettings } from '../../../lib/settings';
import { relativeTime } from '../../../lib/util';
import { fullDateTime, toInstant } from '../../../lib/date-format';
import { confirm, EmptyState, Modal, openMenu, prompt, type MenuEntry } from '../../../components/ui';
import { copyText } from '../../../workspace/EditorMenu';
import { flipReorder, useReorder } from '../../../lib/reorder';
import { withAiAppWidget } from '../../overview/widget-logic';
import { AiMarkdown } from '../Markdown';
import {
  APP_SORTS,
  appIcon,
  appSections,
  appSortLabel,
  categoryCounts,
  dropOrder,
  filterApps,
  keyMove,
  kindLabel,
  onHome,
  sortApps,
  type AppCategoryFilter,
  type AppDropTarget,
  type AppKindFilter,
  type AppSort,
} from './apps-logic';
import { dropAppFromHome, forgetPinned } from '../ui/gallery-actions';
import { EditBar } from '../ui/EditBar';
import { exportBlockHtml } from '../ui/export-html';
import { blockNoteMarkdown, blockNoteName } from '../ui/note-markdown';
import { openBlockNoteDialog } from '../ui/note-save';
import { copyCardImage, hasChart, saveCardPng, saveCardSvg } from '../ui/export-image';

const AiAppBody = lazy(() => import('./AiAppView'));

const ICONS: Record<string, (size: number) => ReactNode> = {
  calculator: (s) => <Calculator size={s} />,
  chart: (s) => <ChartColumn size={s} />,
  list: (s) => <List size={s} />,
  check: (s) => <CircleCheck size={s} />,
  calendar: (s) => <Calendar size={s} />,
  map: (s) => <MapIcon size={s} />,
  quiz: (s) => <FileQuestion size={s} />,
  table: (s) => <Table size={s} />,
  clock: (s) => <Clock size={s} />,
  money: (s) => <PiggyBank size={s} />,
  heart: (s) => <Heart size={s} />,
  book: (s) => <BookOpen size={s} />,
  target: (s) => <Target size={s} />,
  sparkles: (s) => <Sparkles size={s} />,
  form: (s) => <ClipboardList size={s} />,
};

export function AppIcon({ app, size = 15 }: { app: Pick<AiAppDTO, 'kind' | 'source'>; size?: number }) {
  if (app.kind === 'app') return <AppWindow size={size} />;
  const name = appIcon(app);
  return <>{(name && ICONS[name]?.(size)) ?? <Sparkles size={size} />}</>;
}

const MAX_WIDGETS = 30;
const homeWidgets = () => useSettings.getState().settings.home.widgets;

/** Puts the app on the start page, or takes it off again. */
function toggleHome(app: AiAppDTO) {
  const widgets = homeWidgets();
  if (onHome(widgets, app.id)) {
    updateSettings({ home: { widgets: widgets.filter((w) => !(w.type === 'aiApp' && (w.config as WidgetConfig<'aiApp'>).appId === app.id)) } });
    toast(t('Von der Startseite genommen'), 'success');
    return;
  }
  if (widgets.length >= MAX_WIDGETS) return toast(t('Die Startseite hat schon {n} Widgets.', { n: MAX_WIDGETS }), 'error');
  const next = withAiAppWidget(widgets, app.id);
  if (next) updateSettings({ home: { widgets: next } });
  toast(t('Auf die Startseite gelegt'), 'success', 6000, { label: t('Zur Startseite'), run: () => navigate({ name: 'home' }) });
}

/* The sort order is a per-viewer convenience (2.23): kept in the browser, the gallery works without it. */
const SORT_KEY = 'vault.ai.apps.sort';
function readSort(): AppSort {
  try {
    const v = localStorage.getItem(SORT_KEY) as AppSort | null;
    return v && APP_SORTS.includes(v) ? v : 'custom';
  } catch {
    return 'custom';
  }
}
function writeSort(s: AppSort) {
  try {
    localStorage.setItem(SORT_KEY, s);
  } catch {
    // private mode: only for this visit
  }
}

/** "Bearbeiten lassen …" from a tile opens the app with the field open. */
let editOnOpen: string | null = null;

/** The code of an app as Markdown with highlighting (```json / ```html), fenced longer than any run inside. */
function codeMarkdown(app: Pick<AiAppDTO, 'kind' | 'source'>): string {
  const longest = Math.max(2, ...Array.from(app.source.matchAll(/`+/g), (m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${app.kind === 'ui' ? 'json' : 'html'}\n${app.source.replace(/\n+$/, '')}\n${fence}`;
}

/**
 * The gallery "Meine Apps" (2.20 extra 3, 2.23): views ("Karten") and mini apps pinned from answers as tiles. Search,
 * kind filter, sort orders (pinned first in each), own categories as chips and – in the own order – as sections with
 * dragging (also onto a chip) and Alt+↑/↓. Per app: open, rename, pin, start page, "Bearbeiten lassen" with versions,
 * export, as note, code, duplicate, category, its chat, delete. `appId` opens one.
 */
export function AppsGallery({ appId }: { appId: string | null }) {
  const [apps, setApps] = useState<AiAppDTO[] | null>(null);
  const [categories, setCategories] = useState<AiAppCategoryDTO[]>([]);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<AppKindFilter>('all');
  const [cat, setCat] = useState<AppCategoryFilter>('all');
  const [sort, setSortState] = useState<AppSort>(readSort);
  const [code, setCode] = useState<AiAppDTO | null>(null);
  /** Where a dragged app would land outside its own list (a chip, another section or a tile there). */
  const [over, setOver] = useState<AppDropTarget | null>(null);
  const [catMenu, setCatMenu] = useState<string | null>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const galleryRef = useRef<HTMLDivElement>(null);
  const widgets = useSettings((s) => s.settings.home.widgets);
  const load = useCallback(async () => {
    try {
      const [list, cats] = await Promise.all([api.aiApps(), api.aiAppCategories()]);
      setApps(list);
      setCategories(cats);
    } catch (e) {
      toastError(e);
      setApps((cur) => cur ?? []);
    }
  }, []);
  // Again when an app is opened or closed: it may have changed elsewhere (its chat deleted, another device).
  useEffect(() => {
    void load();
  }, [load, appId]);
  // A filter of a category that is gone shows all again.
  useEffect(() => {
    if (cat !== 'all' && cat !== 'none' && !categories.some((c) => c.id === cat)) setCat('all');
  }, [categories, cat]);
  const put = useCallback((a: AiAppDTO) => setApps((cur) => cur && cur.map((x) => (x.id === a.id ? a : x))), []);
  const setSort = (s: AppSort) => {
    setSortState(s);
    writeSort(s);
  };
  const custom = sort === 'custom';
  const shown = useMemo(() => filterApps(apps ?? [], q, { kind, category: cat, sort }), [apps, q, kind, cat, sort]);
  const ordered = useMemo(() => sortApps(apps ?? [], 'custom'), [apps]);
  const counts = useMemo(() => categoryCounts(apps ?? [], categories), [apps, categories]);
  // Without search or filter, empty categories stay as a section to drag apps into.
  const filtered = !!q.trim() || kind !== 'all' || cat !== 'all';
  const sections = useMemo(() => (custom ? appSections(shown, categories, !filtered) : null), [custom, shown, categories, filtered]);
  const catName = (id: string | null) => (id ? (categories.find((c) => c.id === id)?.name ?? null) : null);

  /* ---------------- app actions ---------------- */
  const rename = async (app: AiAppDTO) => {
    const title = await prompt({ title: t('Umbenennen'), label: t('Titel'), value: app.title, okLabel: t('Umbenennen'), maxLength: AI_APP_TITLE_MAX });
    if (!title?.trim() || title.trim() === app.title) return;
    try {
      put(await api.updateAiApp(app.id, { title: title.trim() }));
    } catch (e) {
      toastError(e);
    }
  };
  const pin = async (app: AiAppDTO) => {
    try {
      put(await api.updateAiApp(app.id, { pinned: !app.pinned }));
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (app: AiAppDTO) => {
    const ok = await confirm({ title: t('App löschen?'), message: t('„{title}“ wird mit seinem gespeicherten Stand aus „Meine Apps“ gelöscht. Der Chat bleibt erhalten.', { title: app.title }), okLabel: t('Löschen'), danger: true });
    if (!ok) return;
    try {
      await api.deleteAiApp(app.id);
      dropAppFromHome(app.id);
      forgetPinned(app.id);
      setApps((cur) => cur && cur.filter((x) => x.id !== app.id));
      if (appId === app.id) navigate({ name: 'ai', chatId: null, apps: true }, true);
    } catch (e) {
      toastError(e);
    }
  };
  const duplicate = async (app: AiAppDTO) => {
    try {
      const copy = await api.duplicateAiApp(app.id, t('{title} (Kopie)', { title: app.title }).slice(0, AI_APP_TITLE_MAX));
      // The copy sits right after the original in the own order: read the list again.
      await load();
      toast(t('„{title}“ angelegt', { title: copy.title }), 'success', 6000, { label: t('Öffnen'), run: () => open(copy) });
    } catch (e) {
      toastError(e);
    }
  };
  const moveTo = async (app: AiAppDTO, categoryId: string | null) => {
    if ((app.categoryId ?? null) === categoryId) return;
    try {
      put(await api.updateAiApp(app.id, { categoryId }));
    } catch (e) {
      toastError(e);
    }
  };
  const saveAsNote = (app: AiAppDTO) => {
    const markdown = blockNoteMarkdown({
      kind: app.kind,
      source: app.source,
      title: app.title,
      // Mini apps keep theirs as { app } – not part of the HTML; they start fresh in a note.
      state: app.kind === 'ui' ? (app.state ?? undefined) : undefined,
      chat: app.chatTitle ?? '',
      date: new Date().toLocaleDateString(locale()),
    });
    const name = blockNoteName(app.title, app.kind === 'ui' ? t('Ansicht') : t('Mini-App'));
    openBlockNoteDialog({ title: app.title, path: `${t('KI')}/${name}.md`, markdown });
  };
  const copyCode = (app: AiAppDTO) => void copyText(fenced(app.kind, app.source)).then((ok) => ok && toast(t('Kopiert'), 'success'));
  const exportHtml = (app: AiAppDTO) => void exportBlockHtml({ kind: app.kind, title: app.title, source: app.source, state: app.state ?? undefined });
  const editApp = (app: AiAppDTO) => {
    editOnOpen = app.id;
    if (appId === app.id) window.dispatchEvent(new CustomEvent('vault:app-edit', { detail: app.id }));
    else open(app);
  };

  /* ---------------- categories ---------------- */
  const newCategory = async (app?: AiAppDTO) => {
    const name = await prompt({ title: t('Neue Kategorie'), label: t('Name'), okLabel: t('Anlegen'), maxLength: AI_APP_CATEGORY_NAME_MAX });
    if (!name?.trim()) return;
    try {
      const c = await api.createAiAppCategory(name.trim());
      setCategories((cur) => [...cur, c]);
      if (app) await moveTo(app, c.id);
    } catch (e) {
      toastError(e);
    }
  };
  const renameCategory = async (c: AiAppCategoryDTO) => {
    const name = await prompt({ title: t('Kategorie umbenennen'), label: t('Name'), value: c.name, okLabel: t('Umbenennen'), maxLength: AI_APP_CATEGORY_NAME_MAX });
    if (!name?.trim() || name.trim() === c.name) return;
    try {
      const next = await api.updateAiAppCategory(c.id, { name: name.trim() });
      setCategories((cur) => cur.map((x) => (x.id === c.id ? next : x)));
    } catch (e) {
      toastError(e);
    }
  };
  const shiftCategory = async (c: AiAppCategoryDTO, dir: -1 | 1) => {
    const ids = categories.map((x) => x.id);
    const i = ids.indexOf(c.id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    try {
      setCategories(await api.reorderAiAppCategories(ids));
    } catch (e) {
      toastError(e);
    }
  };
  const deleteCategory = async (c: AiAppCategoryDTO) => {
    const n = counts[c.id] ?? 0;
    const ok = await confirm({
      title: t('Kategorie „{name}“ löschen?', { name: c.name }),
      message:
        t('Apps bleiben erhalten (Ohne Kategorie).') +
        (n ? ` ${n === 1 ? t('Die App aus „{name}“ steht danach unter „Ohne Kategorie“.', { name: c.name }) : t('Die {n} Apps aus „{name}“ stehen danach unter „Ohne Kategorie“.', { n, name: c.name })}` : ''),
      okLabel: t('Kategorie löschen'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.deleteAiAppCategory(c.id);
      setCategories((cur) => cur.filter((x) => x.id !== c.id));
      setApps((cur) => cur && cur.map((a) => (a.categoryId === c.id ? { ...a, categoryId: null } : a)));
      if (cat === c.id) setCat('all');
    } catch (e) {
      toastError(e);
    }
  };
  const categoryMenu = (e: React.MouseEvent, c: AiAppCategoryDTO) => {
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const i = categories.findIndex((x) => x.id === c.id);
    setCatMenu(c.id);
    openMenu({ clientX: e.type === 'contextmenu' ? e.clientX : r.left, clientY: e.type === 'contextmenu' ? e.clientY : r.bottom + 4 }, [
      { label: t('Umbenennen'), icon: <Pencil size={14} />, onClick: () => void renameCategory(c) },
      { label: t('Nach links'), icon: <ArrowLeftToLine size={14} />, disabled: i <= 0, onClick: () => void shiftCategory(c, -1) },
      { label: t('Nach rechts'), icon: <ArrowRightToLine size={14} />, disabled: i >= categories.length - 1, onClick: () => void shiftCategory(c, 1) },
      'separator',
      { label: t('Kategorie löschen …'), icon: <Trash2 size={14} />, danger: true, onClick: () => void deleteCategory(c) },
    ]);
  };
  // The "…" of a chip stays while its menu is open.
  useEffect(() => {
    if (!catMenu) return;
    const id = setInterval(() => !document.querySelector('.context-menu') && setCatMenu(null), 200);
    return () => clearInterval(id);
  }, [catMenu]);

  /* ---------------- order ---------------- */
  const applyOrder = async (next: { ids: string[]; categoryId: string | null } | null, id: string) => {
    if (!next || !apps) return;
    // At once on screen, then from the server.
    const pos = new Map(next.ids.map((x, i) => [x, i]));
    setApps(apps.map((a) => ({ ...a, sort: pos.get(a.id) ?? a.sort, categoryId: a.id === id ? next.categoryId : a.categoryId })));
    try {
      setApps(await api.reorderAiApps({ ids: next.ids, move: { id, categoryId: next.categoryId } }));
    } catch (e) {
      toastError(e);
      void load();
    }
  };
  const dropOn = (id: string, target: AppDropTarget) => {
    setOver(null);
    void applyOrder(dropOrder(ordered, id, target), id);
  };
  const onTileKey = (e: React.KeyboardEvent, app: AiAppDTO) => {
    if (!custom || !sections || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const next = keyMove(ordered, sections, app.id, e.key === 'ArrowUp' ? -1 : 1);
    if (!next) return;
    // Slides like a drag (2.24), also into the neighbouring section.
    const run = () => void applyOrder(next, app.id).then(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.ai-app-tile[data-app="${app.id}"] .ai-app-open`)?.focus()));
    if (galleryRef.current) flipReorder(galleryRef.current, run, { deep: true });
    else run();
  };

  const open = (app: AiAppDTO) => navigate({ name: 'ai', chatId: null, apps: true, appId: app.id });
  const toChat = (app: AiAppDTO) => app.origin?.chatId && navigate({ name: 'ai', chatId: app.origin.chatId });
  const menu = (e: React.MouseEvent, app: AiAppDTO, extra: MenuEntry[] = []) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const home = onHome(widgets, app.id);
    const here = app.categoryId ?? null;
    openMenu({ clientX: r.right - 220, clientY: r.bottom + 4 }, [
      ...(appId ? [] : [{ label: t('Öffnen'), icon: <AppWindow size={14} />, onClick: () => open(app) }]),
      { label: t('Umbenennen'), icon: <Pencil size={14} />, onClick: () => void rename(app) },
      { label: app.pinned ? t('Lösen') : t('Anheften'), icon: app.pinned ? <PinOff size={14} /> : <Pin size={14} />, onClick: () => void pin(app) },
      { label: home ? t('Von der Startseite nehmen') : t('Auf die Startseite'), icon: <Home size={14} />, onClick: () => toggleHome(app) },
      'separator',
      ...(app.off ? [] : [{ label: t('Bearbeiten lassen …'), icon: <WandSparkles size={14} />, onClick: () => editApp(app) }]),
      { label: t('Als HTML exportieren'), icon: <FileCode2 size={14} />, onClick: () => exportHtml(app) },
      { label: t('Als Notiz speichern …'), icon: <FilePlus2 size={14} />, onClick: () => saveAsNote(app) },
      { label: t('Code anzeigen'), icon: <Code size={14} />, onClick: () => setCode(app) },
      { label: t('Code kopieren'), icon: <Copy size={14} />, onClick: () => copyCode(app) },
      { label: t('Duplizieren'), icon: <CopyPlus size={14} />, onClick: () => void duplicate(app) },
      {
        label: t('In Kategorie verschieben'),
        icon: <FolderInput size={14} />,
        items: [
          ...categories.map((c) => ({ label: c.name, checked: here === c.id, onClick: () => void moveTo(app, c.id) })),
          { label: t('Ohne Kategorie'), checked: here === null, onClick: () => void moveTo(app, null) },
          'separator' as const,
          { label: t('Neue Kategorie …'), icon: <Plus size={14} />, onClick: () => void newCategory(app) },
        ],
      },
      ...extra,
      'separator',
      ...(app.origin?.chatId ? [{ label: t('Zum Chat'), icon: <MessageSquare size={14} />, onClick: () => toChat(app) }] : []),
      { label: t('Löschen'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(app) },
    ]);
  };
  const sortMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(
      { clientX: r.right, clientY: r.bottom + 4, align: 'end' },
      APP_SORTS.map((s) => ({ label: appSortLabel(s), checked: sort === s, onClick: () => setSort(s) })),
    );
  };

  const codeDialog = code && <CodeDialog app={code} onClose={() => setCode(null)} onExport={() => exportHtml(code)} />;
  const opened = appId ? (apps?.find((a) => a.id === appId) ?? null) : null;
  if (appId) {
    if (!apps) return <div className="ai-gallery" aria-busy="true" />;
    if (!opened)
      return (
        <div className="ai-gallery">
          <EmptyState icon={<LayoutGrid size={22} />} title={t('App nicht mehr vorhanden')} action={<button className="btn" onClick={() => navigate({ name: 'ai', chatId: null, apps: true })}>{t('Zu „Meine Apps“')}</button>} />
        </div>
      );
    return (
      <>
        <OpenedApp
          key={opened.id}
          app={opened}
          category={catName(opened.categoryId)}
          home={onHome(widgets, opened.id)}
          onSaved={put}
          onPin={() => void pin(opened)}
          onHome={() => toggleHome(opened)}
          onChat={() => toChat(opened)}
          onMenu={menu}
        />
        {codeDialog}
      </>
    );
  }

  const dropHint = over && !('id' in over) ? over.categoryId : undefined;
  const chip = (id: AppCategoryFilter, label: string, c?: AiAppCategoryDTO) => {
    const on = cat === id;
    const target: string | null = id === 'none' ? null : id;
    const isTarget = id !== 'all' && dropHint !== undefined && dropHint === target;
    // Every category chip has its "…" (shown on hover/focus, always on touch); its place is kept, so nothing jumps.
    const more = !!c;
    return (
      <span
        key={id}
        className={`ai-cat ${on ? 'is-on' : ''} ${more ? 'has-more' : ''} ${c && catMenu === c.id ? 'is-menu' : ''} ${isTarget ? 'is-drop-target' : ''}`}
        data-cat={id}
      >
        <button type="button" role="tab" aria-selected={on} className={`ai-chip ${on ? 'is-on' : ''}`} onClick={() => setCat(id)} onContextMenu={c ? (e) => categoryMenu(e, c) : undefined}>
          <span>{label}</span>
          <span className="ai-lib-count">{counts[id] ?? 0}</span>
        </button>
        {more && c && (
          <span className="ai-cat-more-anchor">
            <button
              type="button"
              className="ai-cat-more"
              title={t('Kategorie „{name}“: Umbenennen, Löschen', { name: c.name })}
              aria-label={t('Kategorie „{name}“ bearbeiten', { name: c.name })}
              aria-haspopup="menu"
              aria-expanded={catMenu === c.id}
              onClick={(e) => categoryMenu(e, c)}
            >
              <MoreHorizontal size={14} />
            </button>
          </span>
        )}
      </span>
    );
  };
  const hintLeft = (() => {
    if (dropHint === undefined || !chipsRef.current) return 24;
    const el = chipsRef.current.querySelector<HTMLElement>(`.ai-cat[data-cat="${dropHint ?? 'none'}"]`);
    return el ? el.offsetLeft - chipsRef.current.scrollLeft + 12 : 24;
  })();

  const tile = (app: AiAppDTO) => {
    const home = onHome(widgets, app.id);
    const mark = over && 'id' in over && over.id === app.id ? over : null;
    return (
      <div
        key={app.id}
        className={`ai-app-tile ${app.pinned ? 'is-pinned' : ''} ${mark ? (mark.after ? 'is-drop-after' : 'is-drop-before') : ''}`}
        data-app={app.id}
        data-reorder-key={app.id}
        onKeyDown={(e) => onTileKey(e, app)}
      >
        {custom && (
          <span className="ai-app-grip" title={t('Ziehen zum Sortieren (Alt+↑/↓)')} aria-hidden="true">
            <GripVertical size={14} />
          </span>
        )}
        <button
          type="button"
          className="ai-app-open"
          onClick={() => open(app)}
          aria-label={t('„{title}“ öffnen', { title: app.title })}
          aria-keyshortcuts={custom ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
          aria-roledescription={custom ? t('verschiebbar') : undefined}
        >
          <span className="ai-app-thumb" aria-hidden="true">
            <AppIcon app={app} size={26} />
            <span className="iu-badge">{kindLabel(app.kind)}</span>
          </span>
          <span className="ai-app-name">{app.title}</span>
          <span className="ai-app-meta" title={fullDateTime(toInstant(sort === 'created' ? app.createdAt : app.updatedAt))}>
            {relativeTime(sort === 'created' ? app.createdAt : app.updatedAt)}
            {app.chatTitle ? ` · ${app.chatTitle}` : ''}
          </span>
        </button>
        <div className="ai-app-acts">
          <button className="icon-btn small" aria-pressed={app.pinned} title={app.pinned ? t('Lösen') : t('Anheften')} aria-label={app.pinned ? t('Lösen') : t('Anheften')} onClick={() => void pin(app)}>
            <Pin size={14} />
          </button>
          <button className="icon-btn small" aria-pressed={home} title={home ? t('Von der Startseite nehmen') : t('Auf die Startseite')} aria-label={home ? t('Von der Startseite nehmen') : t('Auf die Startseite')} onClick={() => toggleHome(app)}>
            <Home size={14} />
          </button>
          {app.origin?.chatId && (
            <button className="icon-btn small" title={t('Zum Chat')} aria-label={t('Zum Chat')} onClick={() => toChat(app)}>
              <MessageSquare size={14} />
            </button>
          )}
          <span className="grow" />
          <button className="icon-btn small" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={(e) => menu(e, app)}>
            <MoreHorizontal size={15} />
          </button>
        </div>
      </div>
    );
  };

  const section = (s: { category: AiAppCategoryDTO | null; apps: AiAppDTO[] }) => {
    const id = s.category?.id ?? null;
    const zone = !!over && !('id' in over) && over.categoryId === id;
    const name = s.category?.name ?? t('Ohne Kategorie');
    return (
      <section
        key={id ?? 'none'}
        className={`ai-apps-section ${zone ? 'is-drop-zone' : ''}`}
        aria-label={name}
        data-cat-section={id ?? 'none'}
      >
        <h2 className="ai-apps-sec-head">
          <span>{name}</span>
          <span className="ai-apps-sec-count">{s.apps.length}</span>
          {s.category && (
            <button
              type="button"
              className="icon-btn small"
              title={t('Kategorie „{name}“ bearbeiten', { name })}
              aria-label={t('Kategorie „{name}“ bearbeiten', { name })}
              aria-haspopup="menu"
              onClick={(e) => categoryMenu(e, s.category!)}
            >
              <MoreHorizontal size={14} />
            </button>
          )}
        </h2>
        {s.apps.length ? (
          <AppGrid category={id} apps={s.apps} enabled={custom} onMark={setOver} onDrop={dropOn}>
            {s.apps.map(tile)}
          </AppGrid>
        ) : (
          <div className="ai-apps-drop">{t('Hierher ziehen')}</div>
        )}
      </section>
    );
  };

  return (
    <div className="ai-gallery ai-apps" ref={galleryRef}>
      <div className="ai-gallery-head">
        <h1>
          <LayoutGrid size={20} className="accent-icon" /> {t('Meine Apps')}
          {apps && apps.length > 0 && <span className="ai-apps-count">{apps.length === 1 ? t('1 Eintrag') : t('{n} Einträge', { n: apps.length })}</span>}
        </h1>
        {apps && apps.length > 0 && (
          <div className="ai-gallery-tools">
            <label className="ai-gallery-search">
              <Search size={14} />
              <input className="input" type="search" value={q} placeholder={t('Apps durchsuchen')} aria-label={t('Apps durchsuchen')} onChange={(e) => setQ(e.target.value)} />
            </label>
            <div className="segmented" role="radiogroup" aria-label={t('Art')}>
              {(['all', 'ui', 'app'] as const).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
                  {k === 'all' ? t('Alle') : k === 'ui' ? tx('KI-App', 'Karten') : t('Mini-Apps')}
                </button>
              ))}
            </div>
            <button type="button" className="btn ghost small ai-lib-sort" aria-haspopup="menu" aria-label={t('Sortieren: {order}', { order: appSortLabel(sort) })} onClick={sortMenu}>
              <ArrowUpDown size={14} />
              <span>{appSortLabel(sort)}</span>
              <ChevronDown size={13} className="faint" />
            </button>
          </div>
        )}
      </div>
      {apps && apps.length > 0 && (
        <div className="ai-cat-wrap">
          <div className="ai-lib-chips ai-cat-chips" role="tablist" aria-label={t('Kategorien')} ref={chipsRef}>
            {chip('all', t('Alle'))}
            {categories.map((c) => chip(c.id, c.name, c))}
            {categories.length > 0 && chip('none', t('Ohne Kategorie'))}
            <button type="button" className="ai-chip ai-cat-add" onClick={() => void newCategory()}>
              <Plus size={14} />
              <span>{t('Kategorie')}</span>
            </button>
          </div>
          {dropHint !== undefined && (
            <span className="ai-cat-drop-hint" style={{ left: hintLeft }}>
              {t('In „{name}“ verschieben', { name: catName(dropHint) ?? t('Ohne Kategorie') })}
            </span>
          )}
        </div>
      )}
      {apps && !apps.length ? (
        <EmptyState icon={<LayoutGrid size={22} />} title={t('Noch keine Apps.')} hint={t('Öffne im Chat bei einer interaktiven Ansicht oder Mini-App das Menü „…“ und wähle „In ‚Meine Apps‘ anheften“. Sie landet hier mit ihrem Stand.')} />
      ) : apps && !shown.length ? (
        <EmptyState icon={<Search size={22} />} title={t('Keine Apps gefunden.')} />
      ) : sections ? (
        <div aria-busy={!apps}>{sections.map(section)}</div>
      ) : (
        <div className="ai-apps-grid" aria-busy={!apps}>
          {shown.map(tile)}
        </div>
      )}
      {codeDialog}
    </div>
  );
}

/**
 * The tiles of one section in the own order (2.24, variant A like the tabs): dragged by pointer they slide aside within
 * the section (pinned ones stay in front); dropped on a category chip, another section or a tile there the app moves
 * into that category.
 */
function AppGrid({ category, apps, enabled, onMark, onDrop, children }: { category: string | null; apps: AiAppDTO[]; enabled: boolean; onMark: (target: AppDropTarget | null) => void; onDrop: (id: string, target: AppDropTarget) => void; children: ReactNode }) {
  const reorder = useReorder<AppDropTarget>({
    axis: 'grid',
    enabled,
    // The tile's big "open" button is where it is grabbed; its own actions are not.
    ignore: '.ai-app-acts button, input',
    group: (i) => !!apps[i]?.pinned,
    onReorder: (from, to) => apps[from] && apps[to] && onDrop(apps[from].id, { id: apps[to].id, after: to > from }),
    outside: {
      find: (x, y) => {
        const el = document.elementFromPoint(x, y);
        const chip = el?.closest<HTMLElement>('.ai-cat[data-cat]');
        if (chip) {
          const c = chip.getAttribute('data-cat');
          return c === 'all' ? null : { categoryId: c === 'none' ? null : c };
        }
        const sec = el?.closest<HTMLElement>('.ai-apps-section[data-cat-section]')?.getAttribute('data-cat-section');
        if (!sec || (sec === 'none' ? null : sec) === category) return null;
        const tile = el?.closest<HTMLElement>('.ai-app-tile[data-app]');
        if (tile) {
          const r = tile.getBoundingClientRect();
          return { id: tile.getAttribute('data-app')!, after: x > r.left + r.width / 2 };
        }
        return { categoryId: sec === 'none' ? null : sec };
      },
      mark: onMark,
      drop: (from, target) => apps[from] && onDrop(apps[from].id, target),
    },
  });
  return (
    <div className="ai-apps-grid" ref={reorder.ref}>
      {children}
    </div>
  );
}

/** "Code anzeigen" (2.23): the source with highlighting, copy and export. */
function CodeDialog({ app, onClose, onExport }: { app: AiAppDTO; onClose: () => void; onExport: () => void }) {
  const lines = app.source.replace(/\n+$/, '').split('\n').length;
  const meta = [kindLabel(app.kind), app.kind === 'ui' ? 'JSON' : 'HTML', lines === 1 ? t('1 Zeile') : t('{n} Zeilen', { n: lines })];
  if (app.versions) meta.push(t('Version {n}', { n: app.versions.current + 1 }));
  return (
    <Modal
      title={t('Code: {title}', { title: app.title })}
      onClose={onClose}
      wide
      className="ai-code-dialog"
      headerExtra={
        <>
          <span className="faint ai-code-meta hide-mobile">{meta.join(' · ')}</span>
          <button className="btn small" onClick={() => void copyText(fenced(app.kind, app.source)).then((ok) => ok && toast(t('Kopiert'), 'success'))}>
            <Copy size={13} /> {t('Kopieren')}
          </button>
        </>
      }
      footer={
        <>
          <button className="btn ghost" onClick={onExport}>
            <FileCode2 size={14} /> {t('Als HTML exportieren')}
          </button>
          <span className="spacer" />
          <button className="btn primary" onClick={onClose}>
            {t('Fertig')}
          </button>
        </>
      }
    >
      <div className="modal-body">
        <AiMarkdown text={codeMarkdown(app)} />
      </div>
    </Modal>
  );
}

/** One app large, with its own kept state, "Bearbeiten lassen" and its versions. */
function OpenedApp({
  app,
  category,
  home,
  onSaved,
  onPin,
  onHome: toHome,
  onChat,
  onMenu,
}: {
  app: AiAppDTO;
  category: string | null;
  home: boolean;
  onSaved: (a: AiAppDTO) => void;
  onPin: () => void;
  onHome: () => void;
  onChat: () => void;
  onMenu: (e: React.MouseEvent, app: AiAppDTO, extra?: MenuEntry[]) => void;
}) {
  const [generation, setGeneration] = useState(0);
  const [editing, setEditing] = useState(() => {
    const on = editOnOpen === app.id;
    editOnOpen = null;
    return on;
  });
  const [full, setFull] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  // "Bearbeiten lassen …" from the menu of this page.
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== app.id) return;
      editOnOpen = null;
      setEditing(true);
    };
    window.addEventListener('vault:app-edit', on);
    return () => window.removeEventListener('vault:app-edit', on);
  }, [app.id]);
  // Fullscreen ends with Escape (not while a menu or dialog is open).
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.context-menu, .modal-backdrop') && setFull(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);
  const edit = async (ask: string) => {
    try {
      onSaved(await api.editAiApp(app.id, { ask }));
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };
  const version = (index: number) => {
    if (!app.versions || index === app.versions.current || index < 0 || index >= app.versions.count) return;
    api.setAiAppVersion(app.id, index).then(onSaved, toastError);
  };
  const extra = (): MenuEntry[] => {
    const card = cardRef.current;
    return [
      // As a picture: views only – a mini app runs in an opaque sandbox frame that the page cannot draw.
      ...(app.kind === 'ui' && card && !app.off
        ? [
            'separator' as const,
            { label: t('Als PNG speichern'), icon: <ImageDown size={14} />, onClick: () => void saveCardPng(card, app.title) },
            ...(hasChart(card) ? [{ label: t('Als SVG speichern'), icon: <FileImage size={14} />, onClick: () => void saveCardSvg(card, app.title) }] : []),
            { label: t('Bild kopieren'), icon: <ClipboardCopy size={14} />, onClick: () => copyCardImage(card) },
          ]
        : []),
      'separator',
      { label: t('Zurücksetzen'), icon: <RotateCcw size={14} />, onClick: () => setGeneration((g) => g + 1) },
    ];
  };
  return (
    <div className="ai-gallery ai-app-page">
      <div className="ai-app-page-head">
        <button className="btn ghost small" onClick={() => navigate({ name: 'ai', chatId: null, apps: true })}>
          <ArrowLeft size={15} /> {t('Meine Apps')}
        </button>
      </div>
      {full && <div className="iu-big-backdrop" onClick={() => setFull(false)} />}
      <div ref={cardRef} className={`iu-card is-big ai-app-card ${full ? 'is-full' : ''}`} role={full ? 'dialog' : 'group'} aria-modal={full || undefined} aria-label={app.title}>
        <div className="iu-head">
          <AppIcon app={app} />
          <span className="iu-title">{app.title}</span>
          <span className="iu-badge">{kindLabel(app.kind)}</span>
          {category && <span className="iu-badge neutral hide-mobile">{category}</span>}
          <span className="grow" />
          {!app.off && (
            <button className="icon-btn small" aria-pressed={editing} title={t('Bearbeiten lassen')} aria-label={t('Bearbeiten lassen')} onClick={() => setEditing(!editing)}>
              <WandSparkles size={14} />
            </button>
          )}
          <button className="icon-btn small" aria-pressed={app.pinned} title={app.pinned ? t('Lösen') : t('Anheften')} aria-label={app.pinned ? t('Lösen') : t('Anheften')} onClick={onPin}>
            <Pin size={14} />
          </button>
          <button className="icon-btn small hide-mobile" aria-pressed={home} title={home ? t('Von der Startseite nehmen') : t('Auf die Startseite')} aria-label={home ? t('Von der Startseite nehmen') : t('Auf die Startseite')} onClick={toHome}>
            <Home size={14} />
          </button>
          {app.origin?.chatId && (
            <button className="icon-btn small hide-mobile" title={t('Zum Chat')} aria-label={t('Zum Chat')} onClick={onChat}>
              <MessageSquare size={14} />
            </button>
          )}
          <button className="icon-btn small" title={full ? t('Vollbild beenden') : t('Vollbild')} aria-label={full ? t('Vollbild beenden') : t('Vollbild')} aria-pressed={full} onClick={() => setFull(!full)}>
            {full ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
          <button className="icon-btn small" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={(e) => onMenu(e, app, extra())}>
            <MoreHorizontal size={15} />
          </button>
        </div>
        {!app.off && <EditBar versions={app.versions} open={editing} onClose={() => setEditing(false)} onEdit={edit} onVersion={version} />}
        <Suspense fallback={<div className="iu-body" aria-busy="true" />}>
          <AiAppBody app={app} big generation={generation} onSaved={onSaved} />
        </Suspense>
        {app.kind === 'app' && <div className="iu-foot">{t('Läuft abgeschottet im Browser, ohne Internet und ohne Zugriff auf deine Daten')}</div>}
      </div>
      <div className="ai-app-origin faint small">
        {app.chatTitle ? t('Aus dem Chat „{title}“', { title: app.chatTitle }) : t('Der Chat dieser App wurde gelöscht.')} · {t('Angeheftet {when}', { when: relativeTime(app.createdAt) })}
      </div>
    </div>
  );
}
