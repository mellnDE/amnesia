import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowDownWideNarrow,
  Check,
  ChevronDown,
  Download,
  Eye,
  Folder,
  FolderInput,
  FolderPlus,
  FolderOpen,
  HardDrive,
  LayoutGrid,
  List,
  ListChecks,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Save,
  Search,
  SquarePen,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { t, tn, type AiLibraryFile, type AiLibraryPage, type AiLibrarySort, type AiLibrarySource, type AiLibraryType, type AiLibraryUsage } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { updateSettings, useSettings } from '../../../lib/settings';
import { toast, toastError } from '../../../lib/store';
import { download } from '../../../lib/util';
import { confirm, EmptyState, LoadFailed, openMenu, prompt, Skeleton, useMenuOpen as useMenuOpenState, type MenuEntry } from '../../../components/ui';
import { useAi } from '../store';
import { imageModels, openGenerateImage, openLightbox, openSaveImage } from '../images/ui';
import { forgetBlob, useAttachmentUrl } from '../images/urls';
import { FileIcon } from '../preview/FileIcon';
import { formatOf, typeLabel } from '../preview/kinds';
import { openPreview, previewKey, usePreview } from '../preview/store';
import { chipIcon } from './chips';
import { LIBRARY_CHIPS, SORT_LABELS, asAttachment, chatName, formatBytes, libraryDate, limitText, toggled, usageText } from './logic';
import { FolderCrumbs, FolderTiles, FolderTreeView, FolderViewSwitch, LIBRARY_DRAG, folderLabel, moveTargets, newFolder, useLibraryFolders, type FolderActions } from './LibraryFolders';

/** Opens a file: pictures in the large view (with the other pictures of the list), the rest in the preview. */
function openFile(f: AiLibraryFile, list: AiLibraryFile[]) {
  if (f.kind === 'image' || f.type === 'image') {
    const pics = list.filter((x) => x.kind === 'image' || x.type === 'image');
    openLightbox(
      pics.map((x) => ({ id: x.id, name: x.name, plain: !x.image })),
      Math.max(0, pics.findIndex((x) => x.id === f.id)),
    );
    return;
  }
  openPreview({ source: 'file', id: f.id, name: f.name, size: f.size, mime: f.mime, kind: f.kind });
}

/** The folder open on the page (2.32, D): kept while the app runs, like the place in a file manager. */
let openFolder: string | null = null;

/** "Bild · 1,8 MB" under a name. */
const metaOf = (f: AiLibraryFile) => `${typeLabel(f)} · ${formatBytes(f.size)}`;

/** Formats whose tile shows a page in miniature (server thumbnail, 2.23); the others keep the type icon. */
const MINI = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'markdown', 'code', 'text']);

/** Thumbnails loaded once per page view (object URLs; null: there is none, the icon stays). */
const thumbCache = new Map<string, Promise<string | null>>();

/** The page in miniature of a tile, loaded when the tile comes near the screen (with the session, also in the apps). */
function useThumb(id: string, on: boolean): { ref: (el: HTMLElement | null) => void; url: string | null; failed: boolean } {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [near, setNear] = useState(false);
  const [state, setState] = useState<{ url: string | null; failed: boolean }>({ url: null, failed: false });
  useEffect(() => {
    if (!on || !el || near) return;
    if (typeof IntersectionObserver === 'undefined') return setNear(true);
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '300px' });
    io.observe(el);
    return () => io.disconnect();
  }, [on, el, near]);
  useEffect(() => {
    if (!on || !near) return;
    let alive = true;
    const path = api.aiFileThumbPath(id);
    let p = thumbCache.get(path);
    if (!p) {
      p = api.blob(path).then(
        ({ blob }) => URL.createObjectURL(blob),
        () => null,
      );
      thumbCache.set(path, p);
    }
    void p.then((url) => alive && setState({ url, failed: !url }));
    return () => {
      alive = false;
    };
  }, [id, on, near]);
  return { ref: setEl, ...state };
}

function Thumb({ f, big }: { f: AiLibraryFile; big?: boolean }) {
  const url = useAttachmentUrl(f.kind === 'image' ? f.id : '');
  const mini = useThumb(f.id, !!big && f.kind !== 'image' && MINI.has(formatOf(f)));
  if (big) {
    if (f.kind === 'image') return <span className="ai-lib-pic">{url ? <img src={url} alt="" loading="lazy" /> : null}</span>;
    if (mini.url) return <span className="ai-lib-pic is-mini"><img src={mini.url} alt="" loading="lazy" onError={() => thumbCache.delete(api.aiFileThumbPath(f.id))} /></span>;
    return (
      <span className="ai-lib-pic is-icon" ref={mini.ref}>
        <FileIcon file={f} big />
      </span>
    );
  }
  if (f.kind === 'image') return <span className="ai-lib-thumb">{url ? <img src={url} alt="" loading="lazy" /> : null}</span>;
  return <FileIcon file={f} />;
}

/** Where a file is used: its newest chat, "+n" for the others; files of a folder's knowledge name the folder. */
function UsedIn({ f }: { f: AiLibraryFile }) {
  const first = f.chats[0];
  if (!first && f.folders.length)
    return (
      <span className="ai-lib-chat" title={t('Ordner-Wissen')}>
        <Folder size={12} />
        <span>{t('Ordner-Wissen: {name}', { name: f.folders[0].title })}</span>
      </span>
    );
  if (!first) return null;
  const more = f.chatCount - 1;
  return (
    <span className="ai-lib-chat">
      <MessageSquare size={12} />
      <span>{chatName(first.title)}</span>
      {more > 0 && (
        <span className="ai-lib-more-chats" title={t('Auch in: {chats}', { chats: f.chats.slice(1).map((c) => chatName(c.title)).join(', ') })}>
          +{more}
        </span>
      )}
    </span>
  );
}

/**
 * The page "Dateien" (2.23, Paket D; was the gallery of pictures): the user's uploads, pictures of the AI and files it
 * showed under answers – searchable, by type and source, sorted, as tiles or a list; one or several deleted at once.
 */
export function LibraryPage() {
  const config = useAi((s) => s.config);
  const view = useSettings((s) => s.settings.ai.libraryView);
  const folderView = useSettings((s) => s.settings.ai.libraryFolders) ?? 'tiles';
  const { folders: folderList, reload: reloadFolders } = useLibraryFolders();
  const folders = folderList ?? [];
  const [folder, setFolderState] = useState<string | null>(openFolder);
  const setFolder = (id: string | null) => {
    openFolder = id;
    setFolderState(id);
  };
  const models = useMemo(() => imageModels(config?.models), [config?.models]);
  const filesOn = !!config?.files.enabled;
  const [q, setQ] = useState('');
  const [type, setType] = useState<AiLibraryType | ''>('');
  const [source, setSource] = useState<AiLibrarySource | ''>('');
  const [sort, setSort] = useState<AiLibrarySort>('new');
  const [page, setPage] = useState<AiLibraryPage | null>(null);
  const [usage, setUsage] = useState<AiLibraryUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const active = usePreview((s) => previewKey(s.target));
  const upload = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  // Old bookmarks of the picture gallery lead here.
  useEffect(() => {
    if (location.hash.startsWith('#/ai/bilder')) navigate({ name: 'ai', chatId: null, gallery: true }, true);
  }, []);

  const load = useCallback(
    async (more = false) => {
      const n = ++seq.current;
      setLoading(true);
      try {
        // 2.32 (D): the open folder's files; a search goes over every folder.
        const next = await api.aiLibrary({ q: q.trim() || undefined, type: type || undefined, source: source || undefined, sort, cursor: more ? (page?.next ?? undefined) : undefined, folder: q.trim() ? undefined : (folder ?? 'root') });
        if (n !== seq.current) return;
        setPage((cur) => (more && cur ? { ...next, files: [...cur.files, ...next.files] } : next));
        setFailed(false);
      } catch (e) {
        if (n === seq.current) setFailed(true);
        toastError(e);
      } finally {
        if (n === seq.current) setLoading(false);
      }
    },
    [q, type, source, sort, page?.next, folder],
  );
  const loadUsage = () =>
    api
      .aiLibraryUsage()
      .then(setUsage)
      .catch(() => undefined);
  const reload = () => {
    void load(false);
    void loadUsage();
    void reloadFolders();
  };
  // Search as you type (a moment after the last key).
  useEffect(() => {
    const id = setTimeout(() => void load(false), q ? 250 : 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, type, source, sort, folder]);
  // The folder open last was deleted meanwhile (another tab): back to the root.
  useEffect(() => {
    if (folderList && folder && !folderList.some((f) => f.id === folder)) setFolder(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderList]);
  useEffect(() => void loadUsage(), []);
  // Pictures deleted in the large view or made by "Neues Bild" show at once.
  useEffect(() => {
    const onChange = () => reload();
    window.addEventListener('vault:ai-image-deleted', onChange);
    window.addEventListener('vault:ai-image-made', onChange);
    return () => {
      window.removeEventListener('vault:ai-image-deleted', onChange);
      window.removeEventListener('vault:ai-image-made', onChange);
    };
  });

  const files = page?.files ?? [];
  const counts = page?.counts;
  const filtered = !!q.trim() || !!type || !!source;

  const setView = (v: 'grid' | 'list') => updateSettings({ ai: { libraryView: v } });
  const searching = !!q.trim();
  const moveFiles = async (ids: string[], to: string | null) => {
    try {
      const n = await api.moveAiLibraryFiles(ids, to);
      if (n) toast(tn(n, '{n} Datei verschoben nach „{to}“', '{n} Dateien verschoben nach „{to}“', { to: folderLabel(folders, to) }), 'success');
      if (selecting) stopSelecting();
      reload();
    } catch (e) {
      toastError(e);
    }
  };
  const folderActions: FolderActions = { folders, current: folder, open: setFolder, moveFiles: (ids, to) => void moveFiles(ids, to), changed: () => reload() };
  /** "Verschieben nach …" for these files (a new folder made from the menu takes them at once). */
  const moveMenu = (ids: string[], current?: string | null) =>
    moveTargets(folders, current, (to) => void moveFiles(ids, to), {
      onNew: async () => {
        const made = await newFolder(folder);
        if (made) void moveFiles(ids, made.id);
      },
    });
  /** Dragging a file (or the selection it is part of) onto a folder moves it there. */
  const dragProps = (f: AiLibraryFile) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      const ids = selecting && selected.has(f.id) ? [...selected] : [f.id];
      e.dataTransfer.setData(LIBRARY_DRAG, ids.join('\n'));
      e.dataTransfer.effectAllowed = 'move';
    },
  });
  const whereOf = (f: AiLibraryFile) => (searching && f.folderId ? folderLabel(folders, f.folderId) : null);
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const uploadFiles = async (list: File[]) => {
    for (const f of list) {
      try {
        await api.uploadAiLibraryFile(f.name, f);
      } catch (e) {
        toastError(e);
      }
    }
    reload();
  };

  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    let uses: Awaited<ReturnType<typeof api.aiLibraryUses>>;
    try {
      uses = await api.aiLibraryUses(ids);
    } catch (e) {
      toastError(e);
      return;
    }
    const one = ids.length === 1 ? files.find((f) => f.id === ids[0]) : undefined;
    const title = one
      ? uses.chatCount
        ? tn(uses.chatCount, 'Datei löschen? Sie wird auch aus {n} Chat entfernt.', 'Datei löschen? Sie wird auch aus {n} Chats entfernt.')
        : t('Datei löschen?')
      : t('{n} Dateien löschen?', { n: ids.length });
    const message = (
      <>
        {one ? (
          uses.chatCount > 0 && (
            <>
              <p className="ai-lib-confirm">{tn(uses.chatCount, '„{name}“ wird auch aus {n} Chat entfernt:', '„{name}“ wird auch aus {n} Chats entfernt:', { name: one.name })}</p>
              <ul className="ai-lib-confirm-list">
                {uses.chats.map((c) => (
                  <li key={c.id}>
                    <MessageSquare size={14} />
                    {chatName(c.title)}
                  </li>
                ))}
                {uses.chatCount > uses.chats.length && <li>{t('… und {n} weitere', { n: uses.chatCount - uses.chats.length })}</li>}
              </ul>
            </>
          )
        ) : uses.chatCount > 0 ? (
          <p className="ai-lib-confirm">{tn(uses.chatCount, 'Die {count} Dateien werden auch aus {n} Chat entfernt.', 'Die {count} Dateien werden auch aus {n} Chats entfernt.', { count: ids.length })}</p>
        ) : null}
        {uses.folders.length > 0 && (
          <p className="ai-lib-confirm">{t('Auch aus dem Ordner-Wissen von {folders}.', { folders: uses.folders.map((f) => `„${f.title}“`).join(', ') })}</p>
        )}
        <p className="ai-lib-confirm faint">
          {uses.chatCount > 0 ? `${t('In den Antworten steht dann „Datei gelöscht“.')} ` : ''}
          {t('Das lässt sich nicht rückgängig machen.')}
        </p>
      </>
    );
    if (!(await confirm({ title, message, okLabel: t('Löschen'), danger: true }))) return;
    try {
      const gone = await api.deleteAiLibraryFiles(ids);
      for (const id of gone) {
        forgetBlob(api.aiFilePath(id));
        // Open chats drop the attachment (store), the preview of it closes.
        window.dispatchEvent(new CustomEvent('vault:ai-library-deleted', { detail: id }));
      }
      if (usePreview.getState().target && gone.some((id) => previewKey(usePreview.getState().target) === `f:${id}`)) usePreview.setState({ target: null });
      setSelected((s) => new Set([...s].filter((id) => !gone.includes(id))));
      if (selecting && gone.length === selected.size) stopSelecting();
      reload();
    } catch (e) {
      toastError(e);
    }
  };

  const rename = async (f: AiLibraryFile) => {
    const name = await prompt({ title: t('Umbenennen'), label: t('Dateiname'), value: f.name, selectBase: true, okLabel: t('Umbenennen'), maxLength: 200 });
    if (!name?.trim() || name.trim() === f.name) return;
    try {
      const file = await api.renameAiLibraryFile(f.id, name.trim());
      setPage((p) => p && { ...p, files: p.files.map((x) => (x.id === f.id ? file : x)) });
    } catch (e) {
      toastError(e);
    }
  };

  const useInNewChat = (f: AiLibraryFile) => {
    useAi.setState({ draftFiles: [asAttachment(f)] });
    navigate({ name: 'ai', chatId: null });
  };

  const downloadMany = async (ids: string[]) => {
    try {
      if (ids.length === 1) {
        const f = files.find((x) => x.id === ids[0]);
        await download(api.aiFilePath(ids[0]), f?.name ?? 'datei');
      } else await download(api.aiLibraryZipPath(ids), 'Dateien.zip');
    } catch (e) {
      toastError(e);
    }
  };

  const fileMenu = (f: AiLibraryFile): MenuEntry[] => [
    { label: t('Vorschau'), icon: <Eye size={14} />, onClick: () => openFile(f, files) },
    { label: t('Herunterladen'), icon: <Download size={14} />, onClick: () => void download(api.aiFilePath(f.id), f.name).catch(toastError) },
    { label: t('In Vault speichern …'), icon: <Save size={14} />, onClick: () => openSaveImage({ fileId: f.id, name: f.name }) },
    { label: t('Umbenennen'), icon: <Pencil size={14} />, onClick: () => void rename(f) },
    { label: t('Verschieben nach …'), icon: <FolderInput size={14} />, items: moveMenu([f.id], f.folderId) },
    filesOn && { label: t('In neuem Chat verwenden'), icon: <SquarePen size={14} />, onClick: () => useInNewChat(f) },
    f.chats.length > 0 && {
      label: t('Verwendet in'),
      icon: <MessageSquare size={14} />,
      items: [
        ...f.chats.map((c) => ({ label: chatName(c.title), icon: <MessageSquare size={14} />, onClick: () => navigate({ name: 'ai', chatId: c.id }) })),
        f.chatCount > f.chats.length && { label: t('… und {n} weitere', { n: f.chatCount - f.chats.length }), disabled: true },
      ],
    },
    'separator',
    { label: t('Löschen'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove([f.id]) },
  ];
  const showMenu = (e: React.MouseEvent, f: AiLibraryFile) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setMenuFor(f.id);
    openMenu({ clientX: r.right, clientY: r.bottom + 4, align: 'end' }, fileMenu(f));
  };
  // The "…" of a tile stays visible while its menu is open.
  const menuOpen = useMenuGone(() => setMenuFor(null), menuFor);

  const sortMenu = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu(
      { clientX: r.right, clientY: r.bottom + 4, align: 'end' },
      (Object.keys(SORT_LABELS) as AiLibrarySort[]).map((s) => ({ label: SORT_LABELS[s](), checked: sort === s, onClick: () => setSort(s) })),
    );
  };

  const click = (f: AiLibraryFile) => (selecting ? setSelected((s) => toggled(s, f.id)) : openFile(f, files));
  const sourceLabel = (f: AiLibraryFile) => (f.source === 'ai' ? t('Von der KI erstellt') : t('Hochgeladen'));

  const head = (
    <div className="ai-gallery-head">
      <h1>
        <FolderOpen size={20} className="accent-icon" /> {t('Dateien')}
        {usage && usage.limit ? (
          <span className="ai-apps-count ai-lib-usage has-limit" title={t('Uploads, Bilder der KI und gezeigte Dateien, inklusive Originale')}>
            <HardDrive size={13} />
            <span>{limitText(usage.bytes, usage.limit)}</span>
            <span
              className={`ai-lib-quota ${usage.bytes >= usage.limit * 0.9 ? 'is-full' : ''}`}
              role="meter"
              aria-label={t('Speicherplatz für Dateien')}
              aria-valuemin={0}
              aria-valuemax={usage.limit}
              aria-valuenow={Math.min(usage.bytes, usage.limit)}
              aria-valuetext={limitText(usage.bytes, usage.limit)}
            >
              <span style={{ width: `${Math.min(100, (usage.bytes / usage.limit) * 100)}%` }} />
            </span>
          </span>
        ) : (
          usage &&
          usage.count > 0 && (
            <span className="ai-apps-count ai-lib-usage" title={t('Uploads, Bilder der KI und gezeigte Dateien, inklusive Originale')}>
              <HardDrive size={13} />
              {usageText(usage.bytes, usage.count)}
            </span>
          )
        )}
      </h1>
      <div className="ai-gallery-tools">
        {/* Its place is kept until the config is known (BV-06c: the head grew when it came, 8 px, on a phone 34 px). */}
        {config === null ? (
          <span className="btn ai-lib-tool-pending" aria-hidden="true">
            <Upload size={15} /> {t('Hochladen')}
          </span>
        ) : (
          filesOn && (
            <button className="btn" onClick={() => upload.current?.click()}>
              <Upload size={15} /> {t('Hochladen')}
            </button>
          )
        )}
        {config?.imageGen && models.length > 0 && (
          <button className="btn primary" onClick={() => openGenerateImage({ prompt: '' })}>
            <Plus size={15} /> {t('Neues Bild')}
          </button>
        )}
        <input
          ref={upload}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            void uploadFiles([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );

  // The first page not there yet: the head and placeholders, not the toolbar of a full library that then turns into
  // the empty state (BV-06c). A failed first load ends them.
  if (!page)
    return (
      <div className="ai-gallery ai-lib">
        {head}
        {failed ? <LoadFailed onRetry={reload} /> : <Skeleton variant="rows" count={3} height={44} className="ai-lib-skel" />}
      </div>
    );

  // Nothing at all yet (not just nothing found).
  if (page && !files.length && !filtered && !(counts?.all ?? 0) && !folder && folderList !== null && !folders.length)
    return (
      <div className="ai-gallery ai-lib">
        {head}
        <EmptyState
          compact={false}
          icon={<FolderOpen size={22} />}
          title={t('Noch keine Dateien.')}
          hint={t('Hier sammeln sich Dateien, die du in Chats hochlädst, Bilder der KI und Dateien, die sie dir unter einer Antwort zeigt. Sie bleiben, auch wenn du den Chat löschst.')}
          action={
            filesOn ? (
              <button className="btn" onClick={() => upload.current?.click()}>
                <Upload size={15} /> {t('Datei hochladen')}
              </button>
            ) : undefined
          }
        />
      </div>
    );

  const tree = folderView === 'tree';
  return (
    <div className={`ai-gallery ai-lib ${tree ? 'has-tree' : ''}`}>
      {head}
      {/* 2.32 (D): where the open files lie; a search shows every folder's files with their place. */}
      {!searching && (
        <FolderCrumbs
          a={folderActions}
          tools={
            <>
              <button
                type="button"
                className="btn small"
                onClick={async () => {
                  if (await newFolder(folder)) reload();
                }}
              >
                <FolderPlus size={14} /> <span className="hide-mobile">{t('Neuer Ordner')}</span>
              </button>
              <FolderViewSwitch value={folderView} onChange={(v) => updateSettings({ ai: { libraryFolders: v } })} />
            </>
          }
        />
      )}
      <div className={tree ? 'ai-lib-split' : 'ai-lib-flow'}>
      {tree && !searching && <FolderTreeView a={folderActions} total={null} />}
      <div className="ai-lib-main">
      {!searching && <div className={tree ? 'ai-lib-mobile-only' : undefined}>{folderList !== null && <FolderTiles a={folderActions} />}</div>}
      <div className="ai-lib-bar">
        <label className="ai-gallery-search">
          <Search size={14} />
          <input className="input" type="search" value={q} placeholder={t('Dateien durchsuchen')} aria-label={t('Dateien durchsuchen')} onChange={(e) => setQ(e.target.value)} />
        </label>
        <div className="segmented ai-lib-source" role="radiogroup" aria-label={t('Quelle')}>
          {(
            [
              ['', t('Alle'), null],
              ['uploaded', t('Hochgeladen'), null],
              ['ai', t('Von der KI'), <span key="ai">
                <span className="hide-mobile">{t('Von der')} </span>
                {t('KI')}
              </span>],
            ] as const
          ).map(([v, label, node]) => (
            <button key={v} type="button" role="radio" aria-checked={source === v} aria-label={node ? label : undefined} className={source === v ? 'active' : ''} onClick={() => setSource(v)}>
              {node ?? label}
            </button>
          ))}
        </div>
        <span className="grow" />
        <button type="button" className="btn ghost small ai-lib-sort" aria-haspopup="menu" onClick={sortMenu}>
          <ArrowDownWideNarrow size={14} />
          <span>{SORT_LABELS[sort]()}</span>
          <ChevronDown size={14} className="faint" />
        </button>
        <button type="button" className={`icon-btn ${selecting ? 'active' : ''}`} title={t('Auswählen')} aria-label={t('Auswählen')} aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
          <ListChecks size={17} />
        </button>
        <div className="segmented ai-lib-view" role="radiogroup" aria-label={t('Ansicht')}>
          <button type="button" role="radio" aria-checked={view === 'grid'} className={view === 'grid' ? 'active' : ''} title={t('Raster')} aria-label={t('Raster')} onClick={() => setView('grid')}>
            <LayoutGrid size={15} />
          </button>
          <button type="button" role="radio" aria-checked={view === 'list'} className={view === 'list' ? 'active' : ''} title={t('Liste')} aria-label={t('Liste')} onClick={() => setView('list')}>
            <List size={15} />
          </button>
        </div>
      </div>
      <div className="ai-lib-chips" role="tablist" aria-label={t('Dateityp')}>
        {LIBRARY_CHIPS.map((c) => (
          <button key={c.type} type="button" role="tab" aria-selected={type === c.type} className={`ai-chip ${type === c.type ? 'is-on' : ''}`} onClick={() => setType(c.type)}>
            {chipIcon(c.type)}
            <span>{c.label()}</span>
            {counts && <span className="ai-lib-count">{counts[c.type || 'all']}</span>}
          </button>
        ))}
      </div>
      {page && !files.length && !filtered ? (
        <EmptyState
          compact
          icon={<FolderOpen size={22} />}
          title={folder ? t('Dieser Ordner ist leer.') : t('Keine Dateien direkt in „Alle Dateien“.')}
          hint={t('Zieh Dateien auf einen Ordner oder nutze „Verschieben nach …“ im Menü einer Datei.')}
        />
      ) : page && !files.length ? (
        <EmptyState
          icon={<Search size={22} />}
          title={t('Keine Dateien gefunden.')}
          hint={type ? t('Andere Suchwörter versuchen oder den Filter „{type}“ aufheben.', { type: LIBRARY_CHIPS.find((c) => c.type === type)!.label() }) : t('Andere Suchwörter versuchen.')}
          action={
            <button
              className="btn small"
              onClick={() => {
                setQ('');
                setType('');
                setSource('');
              }}
            >
              {t('Filter zurücksetzen')}
            </button>
          }
        />
      ) : view === 'list' ? (
        <div className="ai-lib-tablewrap" aria-busy={loading}>
          <table className="ai-lib-table">
            <thead>
              <tr>
                {selecting && (
                  <th className="ai-lib-td-check">
                    <span className="sr-only">{t('Auswahl')}</span>
                  </th>
                )}
                <th className={`ai-lib-td-name ${sort === 'name' ? 'is-sorted' : ''}`}>{t('Name')}</th>
                <th className="ai-lib-td-type">{t('Typ')}</th>
                <th className={`ai-lib-td-size ${sort === 'size' ? 'is-sorted' : ''}`}>{t('Größe')}</th>
                <th className="ai-lib-td-src">{t('Quelle')}</th>
                <th className="ai-lib-td-used">{t('Verwendet in')}</th>
                <th className={`ai-lib-td-date ${sort === 'new' || sort === 'old' ? 'is-sorted' : ''}`}>
                  {t('Datum')} {sort === 'new' && <ArrowDown size={12} />}
                </th>
                <th className="ai-lib-td-more">
                  <span className="sr-only">{t('Aktionen')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {files.map((f) => (
                <tr key={f.id} className={selected.has(f.id) ? 'is-selected' : ''} {...dragProps(f)}>
                  {selecting && (
                    <td className="ai-lib-td-check">
                      <input type="checkbox" checked={selected.has(f.id)} aria-label={t('{name} auswählen', { name: f.name })} onChange={() => setSelected((s) => toggled(s, f.id))} />
                    </td>
                  )}
                  <td className="ai-lib-td-name">
                    <button type="button" className="ai-lib-rowname ai-lib-rowbtn" title={f.name} aria-label={t('Vorschau: {name}', { name: f.name })} onClick={() => click(f)}>
                      <Thumb f={f} />
                      <span className="ai-lib-rowtext">
                        <span className="ai-lib-rowtitle">{f.name}</span>
                        <span className="ai-lib-rowsub">
                          {metaOf(f)}
                          {f.source === 'ai' ? ` · ${t('KI')}` : ''}
                          {whereOf(f) ? ` · ${whereOf(f)}` : ''}
                        </span>
                      </span>
                    </button>
                  </td>
                  <td className="ai-lib-td-type">{typeLabel(f)}</td>
                  <td className="ai-lib-td-size">{formatBytes(f.size)}</td>
                  <td className="ai-lib-td-src">{f.source === 'ai' ? <span className="iu-badge">{t('KI')}</span> : <span className="faint">{t('Hochgeladen')}</span>}</td>
                  <td className="ai-lib-td-used">
                    {f.chats[0] ? (
                      <>
                        <a href={`#/ai/${f.chats[0].id}`} className="ai-lib-chatlink">
                          {chatName(f.chats[0].title)}
                        </a>
                        {f.chatCount > 1 && (
                          <span className="ai-lib-more-chats" title={f.chats.slice(1).map((c) => chatName(c.title)).join(', ')}>
                            +{f.chatCount - 1}
                          </span>
                        )}
                      </>
                    ) : f.folders.length ? (
                      <span className="faint">{t('Ordner-Wissen: {name}', { name: f.folders[0].title })}</span>
                    ) : (
                      <span className="faint">–</span>
                    )}
                  </td>
                  <td className="ai-lib-td-date">{libraryDate(f.createdAt)}</td>
                  <td className="ai-lib-td-more">
                    <button type="button" className="icon-btn small" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={(e) => showMenu(e, f)}>
                      <MoreHorizontal size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ai-lib-grid" aria-busy={loading}>
          {files.map((f) => {
            const on = selected.has(f.id);
            return (
              <div key={f.id} className={`ai-lib-card ${on ? 'is-selected' : ''} ${active === `f:${f.id}` ? 'is-active' : ''} ${menuOpen && menuFor === f.id ? 'has-menu' : ''}`} {...dragProps(f)}>
                <button type="button" className="ai-lib-open" title={f.name} aria-label={selecting ? t('{name} auswählen', { name: f.name }) : t('Vorschau: {name}', { name: f.name })} aria-pressed={selecting ? on : undefined} onClick={() => click(f)}>
                  <Thumb f={f} big />
                  {f.source === 'ai' && (
                    <span className="iu-badge ai-lib-src" title={sourceLabel(f)}>
                      {t('KI')}
                    </span>
                  )}
                  <span className="ai-lib-cap">
                    <span className="ai-lib-name">
                      <FileIcon file={f} small />
                      <span>{f.name}</span>
                    </span>
                    <span className="ai-lib-meta">{metaOf(f)}</span>
                    {whereOf(f) && (
                      <span className="ai-lib-where">
                        <Folder size={11} /> {whereOf(f)}
                      </span>
                    )}
                    <UsedIn f={f} />
                  </span>
                </button>
                {selecting ? (
                  <span className={`ai-lib-check ${on ? 'is-on' : ''}`} aria-hidden="true">
                    {on && <Check size={13} />}
                  </span>
                ) : (
                  <span className="ai-lib-more">
                    <button type="button" className="icon-btn small" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={(e) => showMenu(e, f)}>
                      <MoreHorizontal size={15} />
                    </button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      </div>
      </div>
      {page?.next && (
        <div className="ai-gallery-more">
          <button className="btn" disabled={loading} onClick={() => void load(true)}>
            {t('Mehr laden')}
          </button>
        </div>
      )}
      {selecting && (
        <div className="ai-lib-selbar" role="toolbar" aria-label={t('Auswahl')}>
          <button type="button" className="icon-btn small" title={t('Auswahl beenden')} aria-label={t('Auswahl beenden')} onClick={stopSelecting}>
            <X size={15} />
          </button>
          <strong>{t('{n} ausgewählt', { n: selected.size })}</strong>
          <button type="button" className="link-btn small hide-mobile" onClick={() => setSelected(new Set(files.map((f) => f.id)))}>
            {t('Alle auswählen')}
          </button>
          <span className="grow" />
          <button
            type="button"
            className="btn small"
            aria-label={t('Verschieben nach …')}
            disabled={!selected.size}
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              openMenu({ clientX: r.left, clientY: r.top - 4 }, moveMenu([...selected]));
            }}
          >
            <FolderInput size={14} />
            <span className="hide-mobile">{t('Verschieben')}</span>
          </button>
          <button type="button" className="btn small" aria-label={t('Herunterladen')} disabled={!selected.size} onClick={() => void downloadMany([...selected])}>
            <Download size={14} />
            <span className="hide-mobile">{t('Herunterladen')}</span>
          </button>
          <button
            type="button"
            className="btn small danger"
            disabled={!selected.size}
            onClick={() => {
              if (selected.size > 200) toast(t('Höchstens 200 Dateien auf einmal'), 'error');
              else void remove([...selected]);
            }}
          >
            <Trash2 size={14} />
            <span>{t('Löschen')}</span>
          </button>
        </div>
      )}
    </div>
  );
}

/** True while a context menu is open; `onGone` runs once it closes (the tile drops its "…" then). */
function useMenuGone(onGone: () => void, which: string | null): boolean {
  const open = useMenuOpenState();
  useEffect(() => {
    if (!open && which) onGone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  return open;
}
