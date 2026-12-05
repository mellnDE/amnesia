import { useCallback, useEffect, useState, type DragEvent, type ReactNode } from 'react';
import { ChevronRight, Folder, FolderInput, FolderPlus, FolderTree, HardDrive, LayoutGrid, MessageSquare, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { libraryFolderPath, t, tn, type AiLibraryFolder } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toastError } from '../../../lib/store';
import { confirm, openMenu, prompt, type MenuEntry } from '../../../components/ui';

/**
 * Folders of the page "Dateien" (2.32, Paket D): crumbs, tiles above the files or a tree beside them (the user's
 * choice, kept in the settings; phones always tiles), drag files onto a folder, "Verschieben nach …".
 */

/** The drag type of library files (their ids, newline-separated). */
export const LIBRARY_DRAG = 'application/x-vault-library-files';

export function useLibraryFolders() {
  const [folders, setFolders] = useState<AiLibraryFolder[] | null>(null);
  const reload = useCallback(
    () =>
      api.aiLibraryFolders().then(
        (list) => setFolders(list),
        () => setFolders((cur) => cur ?? []),
      ),
    [],
  );
  useEffect(() => void reload(), [reload]);
  return { folders, reload };
}

const childrenOf = (folders: AiLibraryFolder[], parentId: string | null) => folders.filter((f) => f.parentId === parentId);

/** "Homelab › Netzpläne" of a folder (root: "Alle Dateien"). */
export const folderLabel = (folders: AiLibraryFolder[], id: string | null) => (id ? libraryFolderPath(folders, id).map((p) => p.name).join(' › ') : t('Alle Dateien'));

/** Asks for a name and makes a folder in `parentId`; resolves to it (null: cancelled or failed). */
export async function newFolder(parentId: string | null): Promise<AiLibraryFolder | null> {
  const name = await prompt({ title: t('Neuer Ordner'), label: t('Name'), okLabel: t('Anlegen'), maxLength: 100 });
  if (!name?.trim()) return null;
  try {
    return await api.createAiLibraryFolder(name.trim(), parentId);
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** Entries of "Verschieben nach …": the root, then every folder by its path (`except`: the ones not allowed). */
export function moveTargets(folders: AiLibraryFolder[], current: string | null | undefined, onPick: (id: string | null) => void, opts: { except?: Set<string>; onNew?: () => void } = {}): MenuEntry[] {
  const sorted = [...folders].sort((a, b) => folderLabel(folders, a.id).localeCompare(folderLabel(folders, b.id), 'de', { numeric: true }));
  return [
    { label: t('Alle Dateien'), icon: <HardDrive size={14} />, checked: current === null, disabled: current === null, onClick: () => onPick(null) },
    ...sorted.filter((f) => !opts.except?.has(f.id)).map((f) => ({ label: folderLabel(folders, f.id), icon: <Folder size={14} />, checked: current === f.id, disabled: current === f.id, onClick: () => onPick(f.id) })),
    ...(opts.onNew ? (['separator', { label: t('Neuer Ordner …'), icon: <FolderPlus size={14} />, onClick: opts.onNew }] as MenuEntry[]) : []),
  ];
}

/** A folder and everything below it (never a target for moving the folder itself). */
function subtree(folders: AiLibraryFolder[], id: string): Set<string> {
  const out = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders) if (f.parentId && out.has(f.parentId) && !out.has(f.id)) (out.add(f.id), (grew = true));
  }
  return out;
}

/** Drop target for dragged library files: highlighted while they are over it. */
function useDrop(onDrop: (ids: string[]) => void) {
  const [over, setOver] = useState(false);
  const accepts = (e: DragEvent) => e.dataTransfer.types.includes(LIBRARY_DRAG);
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!accepts(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        if (!accepts(e)) return;
        e.preventDefault();
        const ids = e.dataTransfer.getData(LIBRARY_DRAG).split('\n').filter(Boolean);
        if (ids.length) onDrop(ids);
      },
    },
  };
}

export interface FolderActions {
  folders: AiLibraryFolder[];
  current: string | null;
  open: (id: string | null) => void;
  /** Files dropped on a folder. */
  moveFiles: (ids: string[], folderId: string | null) => void;
  /** Folders changed (made, renamed, moved, deleted). */
  changed: () => void;
}

function folderMenu(a: FolderActions, f: AiLibraryFolder): MenuEntry[] {
  return [
    {
      label: t('Umbenennen'),
      icon: <Pencil size={14} />,
      onClick: async () => {
        const name = await prompt({ title: t('Ordner umbenennen'), label: t('Name'), value: f.name, okLabel: t('Umbenennen'), maxLength: 100 });
        if (!name?.trim() || name.trim() === f.name) return;
        await api.updateAiLibraryFolder(f.id, { name: name.trim() }).then(a.changed, toastError);
      },
    },
    {
      label: t('Verschieben nach …'),
      icon: <FolderInput size={14} />,
      items: moveTargets(a.folders, f.parentId, (parentId) => void api.updateAiLibraryFolder(f.id, { parentId }).then(a.changed, toastError), { except: subtree(a.folders, f.id) }),
    },
    'separator',
    {
      label: t('Löschen'),
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: async () => {
        const ok = await confirm({
          title: t('Ordner „{name}“ löschen?', { name: f.name }),
          message: f.files ? tn(f.files, 'Die {n} Datei darin kommt in den übergeordneten Ordner. Gelöscht wird keine Datei.', 'Die {n} Dateien darin kommen in den übergeordneten Ordner. Gelöscht wird keine Datei.') : t('Unterordner kommen in den übergeordneten Ordner. Gelöscht wird keine Datei.'),
          okLabel: t('Löschen'),
          danger: true,
        });
        if (!ok) return;
        await api.deleteAiLibraryFolder(f.id).then(() => {
          if (a.current && subtree(a.folders, f.id).has(a.current)) a.open(f.parentId);
          a.changed();
        }, toastError);
      },
    },
  ];
}

const showMenu = (e: React.MouseEvent, items: MenuEntry[]) => {
  e.stopPropagation();
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  openMenu({ clientX: r.right, clientY: r.bottom + 4, align: 'end' }, items);
};

/** "Alle Dateien › Homelab › Netzpläne": each part opens that level and takes dropped files. */
export function FolderCrumbs({ a, tools }: { a: FolderActions; tools?: ReactNode }) {
  const path = libraryFolderPath(a.folders, a.current);
  return (
    <nav className="ai-lib-crumbs" aria-label={t('Ordnerpfad')}>
      <Crumb a={a} id={null} label={t('Alle Dateien')} last={!path.length} />
      {path.map((p, i) => (
        <span key={p.id} className="ai-lib-crumb-part">
          <ChevronRight size={14} className="faint" aria-hidden />
          <Crumb a={a} id={p.id} label={p.name} last={i === path.length - 1} />
        </span>
      ))}
      <span className="grow" />
      {tools}
    </nav>
  );
}

function Crumb({ a, id, label, last }: { a: FolderActions; id: string | null; label: string; last: boolean }) {
  const drop = useDrop((ids) => a.moveFiles(ids, id));
  return last ? (
    <strong className={`ai-lib-crumb is-current ${drop.over ? 'is-drop' : ''}`} aria-current="page" {...drop.props}>
      {label}
    </strong>
  ) : (
    <button type="button" className={`ai-lib-crumb ${drop.over ? 'is-drop' : ''}`} onClick={() => a.open(id)} {...drop.props}>
      {label}
    </button>
  );
}

/** Folders as tiles above the files: the subfolders of the open folder, a dashed tile for a new one. */
export function FolderTiles({ a }: { a: FolderActions }) {
  const list = childrenOf(a.folders, a.current);
  return (
    <div className="ai-lib-folders" role="list" aria-label={t('Ordner')}>
      {list.map((f) => (
        <FolderTile key={f.id} a={a} f={f} />
      ))}
      <button
        type="button"
        className="ai-lib-folder is-new"
        onClick={async () => {
          if (await newFolder(a.current)) a.changed();
        }}
      >
        <FolderPlus size={18} />
        <span className="ai-lib-folder-name">{t('Neuer Ordner')}</span>
      </button>
    </div>
  );
}

function FolderTile({ a, f }: { a: FolderActions; f: AiLibraryFolder }) {
  const drop = useDrop((ids) => a.moveFiles(ids, f.id));
  return (
    <div role="listitem" className={`ai-lib-folder ${drop.over ? 'is-drop' : ''}`} data-folder={f.id} {...drop.props}>
      <button type="button" className="ai-lib-folder-open" onClick={() => a.open(f.id)} title={f.name}>
        <Folder size={18} className="accent-icon" />
        <span className="ai-lib-folder-text">
          <span className="ai-lib-folder-name">{f.name}</span>
          {f.aiFolder && (
            <span className="ai-lib-folder-link" title={t('Neue Dateien aus den Chats des KI-Ordners „{name}“ landen hier', { name: f.aiFolder.title })}>
              <MessageSquare size={10} /> {t('KI-Ordner „{name}“', { name: f.aiFolder.title })}
            </span>
          )}
        </span>
        <span className="ai-lib-folder-count">{f.files}</span>
      </button>
      <button type="button" className="icon-btn small ai-lib-folder-more" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={(e) => showMenu(e, folderMenu(a, f))}>
        <MoreHorizontal size={15} />
      </button>
    </div>
  );
}

/** Folders as a tree beside the files (all levels open), the root on top. */
export function FolderTreeView({ a, total }: { a: FolderActions; total: number | null }) {
  const rootDrop = useDrop((ids) => a.moveFiles(ids, null));
  const rows = (parentId: string | null, depth: number): ReactNode[] =>
    childrenOf(a.folders, parentId).flatMap((f) => [<TreeRow key={f.id} a={a} f={f} depth={depth} />, ...rows(f.id, depth + 1)]);
  return (
    <nav className="ai-lib-tree" aria-label={t('Ordner')}>
      <button type="button" className={`ai-lib-tree-row ${a.current === null ? 'is-on' : ''} ${rootDrop.over ? 'is-drop' : ''}`} onClick={() => a.open(null)} {...rootDrop.props}>
        <HardDrive size={14} />
        <span className="ai-lib-tree-name">{t('Alle Dateien')}</span>
        {total !== null && <span className="ai-lib-tree-count">{total}</span>}
      </button>
      {rows(null, 1)}
      <button
        type="button"
        className="ai-lib-tree-row is-new"
        onClick={async () => {
          if (await newFolder(a.current)) a.changed();
        }}
      >
        <FolderPlus size={14} />
        <span className="ai-lib-tree-name">{t('Neuer Ordner')}</span>
      </button>
    </nav>
  );
}

function TreeRow({ a, f, depth }: { a: FolderActions; f: AiLibraryFolder; depth: number }) {
  const drop = useDrop((ids) => a.moveFiles(ids, f.id));
  return (
    <div className={`ai-lib-tree-item ${a.current === f.id ? 'is-on' : ''} ${drop.over ? 'is-drop' : ''}`} style={{ paddingLeft: depth * 14 }} data-folder={f.id} {...drop.props}>
      <button type="button" className="ai-lib-tree-row" onClick={() => a.open(f.id)} title={f.aiFolder ? t('KI-Ordner „{name}“', { name: f.aiFolder.title }) : f.name}>
        <Folder size={14} />
        <span className="ai-lib-tree-name">{f.name}</span>
        {f.aiFolder && <MessageSquare size={11} className="faint" aria-label={t('KI-Ordner')} />}
        <span className="ai-lib-tree-count">{f.files}</span>
      </button>
      <button type="button" className="icon-btn small ai-lib-tree-more" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} aria-haspopup="menu" onClick={(e) => showMenu(e, folderMenu(a, f))}>
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}

/** The switch between tiles and tree. */
export function FolderViewSwitch({ value, onChange }: { value: 'tiles' | 'tree'; onChange: (v: 'tiles' | 'tree') => void }) {
  return (
    <div className="segmented ai-lib-folderview hide-mobile" role="radiogroup" aria-label={t('Ordneransicht')}>
      <button type="button" role="radio" aria-checked={value === 'tiles'} className={value === 'tiles' ? 'active' : ''} title={t('Ordner als Kacheln')} aria-label={t('Ordner als Kacheln')} onClick={() => onChange('tiles')}>
        <LayoutGrid size={14} />
      </button>
      <button type="button" role="radio" aria-checked={value === 'tree'} className={value === 'tree' ? 'active' : ''} title={t('Ordner als Baum')} aria-label={t('Ordner als Baum')} onClick={() => onChange('tree')}>
        <FolderTree size={14} />
      </button>
    </div>
  );
}
