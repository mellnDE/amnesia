import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AlignLeft,
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  BookOpen,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  FolderInput,
  GripVertical,
  LayoutGrid,
  LayoutList,
  LogOut,
  MoreHorizontal,
  Pencil,
  Plus,
  Rows3,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Users,
  GraduationCap,
} from 'lucide-react';
import { t, type VaultDTO, type VaultGroupDTO, type VaultLayout, type VaultSort } from '@vault/shared';
import { navigate } from '../../lib/router';
import { toast, useApp } from '../../lib/store';
import { relativeTime } from '../../lib/util';
import { longPress, openMenu, type MenuEntry } from '../../components/ui';
import { VaultIcon } from '../../components/VaultIcon';
import { useReorder } from '../../lib/reorder';

/** Selectable layouts ("folder" from 1.1.0 is shown as tiles). */
type Layout = Exclude<VaultLayout, 'folder'>;
export const LAYOUT_LABELS: Record<Layout, string> = { get grid() {
    return t('Kacheln');
  }, get list() {
    return t('Liste');
  }, get compact() {
    return t('Kompakt');
  } };
const LAYOUT_ICONS: Record<Layout, typeof LayoutGrid> = { grid: LayoutGrid, list: LayoutList, compact: Rows3 };

/**
 * The sections on screen (2.24): a vault dragged out of its list asks here where it may land (group, order, its list).
 * Keyed by the section id (`data-section`).
 */
const sectionsShown = new Map<string, { groupId: string | null; list: VaultDTO[]; manual: boolean }>();

export const SORT_LABELS: Record<VaultSort, string> = {
  get manual() {
    return t('Eigene Reihenfolge');
  },
  get 'name-asc'() {
    return t('Name (A–Z)');
  },
  get 'name-desc'() {
    return t('Name (Z–A)');
  },
  get updated() {
    return t('Zuletzt bearbeitet');
  },
  get opened() {
    return t('Zuletzt geöffnet');
  },
  get created() {
    return t('Zuletzt erstellt');
  },
};

const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
const time = (s: string | null | undefined) => (s ? new Date(s).getTime() : 0);

export function sortVaults(list: VaultDTO[], sort: VaultSort): VaultDTO[] {
  const byName = (a: VaultDTO, b: VaultDTO) => collator.compare(a.name, b.name);
  const out = [...list];
  switch (sort) {
    case 'name-asc':
      return out.sort(byName);
    case 'name-desc':
      return out.sort((a, b) => byName(b, a));
    case 'updated':
      return out.sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || byName(a, b));
    case 'opened':
      return out.sort((a, b) => time(b.lastOpenedAt) - time(a.lastOpenedAt) || byName(a, b));
    case 'created':
      return out.sort((a, b) => time(b.createdAt) - time(a.createdAt) || byName(a, b));
    default:
      // Manual: positions first (set by drag & drop), the rest alphabetically after them.
      return out.sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity) || byName(a, b));
  }
}

export interface VaultActions {
  open(v: VaultDTO): void;
  moveTo(v: VaultDTO, groupId: string | null): void;
  moveBy(v: VaultDTO, delta: number, list: VaultDTO[]): void;
  archive(v: VaultDTO, archived: boolean): void;
  leave(v: VaultDTO): void;
  /** Owner only: new name / description / full settings. */
  rename(v: VaultDTO): void;
  editDescription(v: VaultDTO): void;
  editSettings(v: VaultDTO): void;
  /** Drop of a dragged vault onto this section (before `before`, or at the end). */
  drop(vaultId: string, groupId: string | null, before: VaultDTO | null, list: VaultDTO[]): void;
}

export interface SectionProps {
  id: string;
  title: string;
  /** null = default section ("Meine Vaults" / "Mit mir geteilt"). */
  group: VaultGroupDTO | null;
  groupId: string | null;
  layout: VaultLayout;
  sort: VaultSort;
  collapsed: boolean;
  vaults: VaultDTO[];
  groups: VaultGroupDTO[];
  actions: VaultActions;
  empty?: ReactNode;
  onChange(patch: { layout?: VaultLayout; sort?: VaultSort; collapsed?: boolean }): void;
  onCreate?(): void;
  onRename?(): void;
  onDelete?(): void;
  onMove?(delta: number): void;
  /** The group can be dragged by its header (2.25.1: `useReorder` of the list of sections, see VaultListScreen). */
  movable?: boolean;
  /** Of that drag: a long press opens no menu while dragging, and a menu that opens ends the press. */
  dragging?: () => boolean;
  cancelDrag?: () => void;
  archiveMode?: boolean;
  /** Kanäle (2.35 P4b v2): the main channel grid – no header, pages of `cols × 3` places, a visible "+" place. */
  channel?: ChannelGrid;
}

export interface ChannelGrid {
  cols: number;
  onCreate?: () => void;
  /** Shown above the grid when the main list is empty (no right to create, or all own vaults sit in groups). */
  hint?: string;
}

/** One group of the overview with its own layout and sort order. Accepts dropped vaults. */
export function VaultSection(p: SectionProps) {
  const list = sortVaults(p.vaults, p.sort);
  const layout: Layout = p.layout === 'folder' ? 'grid' : p.layout;
  const LayoutIcon = LAYOUT_ICONS[layout];
  const manual = p.sort === 'manual';
  sectionsShown.set(p.id, { groupId: p.groupId, list, manual });
  useEffect(() => () => void sectionsShown.delete(p.id), [p.id]);

  const optionsMenu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }) => {
    if (p.dragging?.()) return void e.preventDefault?.();
    p.cancelDrag?.();
    openMenu(e, [
      p.onCreate && { label: t('Neuer Vault …'), icon: <Plus size={15} />, onClick: p.onCreate },
      p.onCreate && 'separator',
      { label: t('Darstellung'), icon: <LayoutIcon size={15} />, items: (Object.keys(LAYOUT_LABELS) as Layout[]).map((l) => ({ label: (l === layout ? '✓ ' : '') + LAYOUT_LABELS[l], onClick: () => p.onChange({ layout: l }) })) },
      { label: t('Sortierung'), icon: <ArrowDownUp size={15} />, items: (Object.keys(SORT_LABELS) as VaultSort[]).map((s) => ({ label: (s === p.sort ? '✓ ' : '') + SORT_LABELS[s], onClick: () => p.onChange({ sort: s }) })) },
      p.onMove && 'separator',
      p.onMove && { label: t('Gruppe nach oben'), icon: <ArrowUp size={15} />, onClick: () => p.onMove!(-1) },
      p.onMove && { label: t('Gruppe nach unten'), icon: <ArrowDown size={15} />, onClick: () => p.onMove!(1) },
      p.onRename && 'separator',
      p.onRename && { label: t('Gruppe umbenennen'), icon: <Pencil size={15} />, onClick: p.onRename },
      p.onDelete && { label: t('Gruppe löschen'), icon: <Trash2 size={15} />, danger: true, onClick: p.onDelete },
    ]);
  };

  const items = (
    <VaultItems
      sectionId={p.id}
      layout={p.channel ? 'grid' : layout}
      list={list}
      manual={manual}
      groups={p.groups}
      actions={p.actions}
      archiveMode={p.archiveMode}
      channel={p.channel}
      onOptions={optionsMenu}
    />
  );

  // Kanäle: the main grid has no header (the page has the title row); its options sit next to the page dots.
  if (p.channel)
    return (
      <section className="vault-section channel-main" data-section={p.id} aria-label={p.title}>
        {items}
      </section>
    );

  return (
    <section className="vault-section" data-section={p.id} data-reorder-key={p.id} aria-label={p.title}>
      <div
        className="vault-section-head"
        // Right-click / long press on the header = the same menu as the three dots.
        onContextMenu={optionsMenu}
        {...longPress(optionsMenu)}
        data-drag-handle={p.group && p.movable ? '' : undefined}
      >
        {p.group && p.movable && <GripVertical size={14} className="vault-section-grip faint" aria-hidden="true" />}
        <button className="vault-section-toggle" onClick={() => p.onChange({ collapsed: !p.collapsed })} aria-expanded={!p.collapsed}>
          {p.collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
          <h2>{p.title}</h2>
          <span className="faint vault-section-count">{p.vaults.length}</span>
        </button>
        <span className="spacer" />
        <button className="icon-btn small" onClick={optionsMenu} title={t('Darstellung & Sortierung')} aria-label={t('Optionen für {title}', { title: p.title })}>
          <MoreHorizontal size={16} />
        </button>
      </div>
      {!p.collapsed &&
        (list.length === 0 ? (
          <div className="vault-section-empty faint">{p.empty ?? t('Leer – ziehe Vaults hierher oder nutze „Verschieben nach …“.')}</div>
        ) : (
          items
        ))}
    </section>
  );
}

/** Where a vault dragged out of its list lands: another section, before one of its vaults (own order) or at its end. */
interface VaultDropTarget {
  section: string;
  before: string | null;
}

function VaultItems({
  sectionId,
  layout,
  list: all,
  manual,
  groups,
  actions,
  archiveMode,
  channel,
  onOptions,
}: {
  sectionId: string;
  layout: Layout;
  list: VaultDTO[];
  manual: boolean;
  groups: VaultGroupDTO[];
  actions: VaultActions;
  archiveMode?: boolean;
  channel?: ChannelGrid;
  onOptions?: (e: { clientX: number; clientY: number }) => void;
}) {
  const cls = layout === 'list' ? 'vault-rows' : layout === 'compact' ? 'vault-compact' : 'vault-grid';
  // Kanäle main grid: pages of 4 × 3 places (2 × 4 on phones; P4b v2, like the channel menu), the last one filled with grooves.
  const size = channel ? channelPageSize(channel.cols) : 0;
  const pages = channel ? channelPages(all.length, size, !!channel.onCreate) : 1;
  const [page, setPage] = useState(0);
  const [dir, setDir] = useState<'next' | 'prev' | null>(null);
  const current = Math.min(page, pages - 1);
  const pager = useRef<HTMLDivElement>(null);
  // Keep the stored page in range (a deleted vault must not bring back an old page later) and start over when the
  // number of places per page changes (phone ↔ desktop).
  useEffect(() => {
    if (page > current) setPage(current);
  }, [page, current]);
  useEffect(() => setPage(0), [size]);
  const offset = channel ? current * size : 0;
  const list = channel ? all.slice(offset, offset + size) : all;
  const go = (d: number) => {
    const to = Math.max(0, Math.min(pages - 1, current + d));
    if (to === current) return;
    setDir(d > 0 ? 'next' : 'prev');
    setPage(to);
    // The grid remounts per page: keep the focus inside the pager (an arrow that hides at the end hands it over too).
    const active = document.activeElement;
    if (active && pager.current?.contains(active) && !active.closest('.channel-dots')) {
      const arrow = active.closest('.channel-arrow');
      if (!arrow || to === 0 || to === pages - 1) pager.current.focus({ preventScroll: true });
    }
  };
  // Grooves are always rendered in a card grid; CSS shows them only where Kanäle applies (the root or a space, P4b-02).
  const grooves = channel ? size - list.length : cls === 'vault-grid' && !archiveMode ? channelGrooves(list.length) : 0;
  const plusAt = channel?.onCreate && current === pages - 1 && grooves > 0 ? 0 : -1;
  /** A quick horizontal swipe turns the page; a long press (drag to reorder) never does. */
  const touch = useRef<{ x: number; y: number; t: number; dragged: boolean } | null>(null);
  const marked = useRef<Element | null>(null);
  /**
   * Dragging a vault (2.24, variant A like the tabs): within its section in the own order the others slide aside; into
   * another section (a group) it moves there – before the vault under the pointer if that section has the own order.
   */
  const reorder = useReorder<VaultDropTarget>({
    axis: 'grid',
    enabled: !archiveMode,
    sortable: manual,
    onReorder: (from, to) => list[from] && actions.moveBy(list[from], to - from, all),
    outside: {
      find: (x, y) => {
        const el = document.elementFromPoint(x, y);
        const section = el?.closest<HTMLElement>('section[data-section]');
        const id = section?.getAttribute('data-section');
        const info = id ? sectionsShown.get(id) : undefined;
        if (!section || !id || !info || id === sectionId) return null;
        const card = info.manual ? el?.closest<HTMLElement>('[data-vault]') : null;
        return { section: id, before: card && section.contains(card) ? card.getAttribute('data-vault') : null };
      },
      mark: (target) => {
        marked.current?.removeAttribute('data-drop-over');
        marked.current = target ? document.querySelector(`section[data-section="${CSS.escape(target.section)}"]`) : null;
        marked.current?.setAttribute('data-drop-over', '');
      },
      drop: (from, target) => {
        const info = sectionsShown.get(target.section);
        const v = list[from];
        if (!info || !v) return;
        actions.drop(v.id, info.groupId, info.list.find((x) => x.id === target.before) ?? null, info.list);
      },
    },
  });
  const grid = (
    <div className={cls} ref={reorder.ref} key={channel ? `page-${current}` : undefined} data-page-in={channel && dir ? dir : undefined}>
      {list.map((v, i) => (
        <VaultItem
          key={v.id}
          vault={v}
          layout={layout}
          index={i + offset}
          list={all}
          manual={manual}
          groups={groups}
          actions={actions}
          archiveMode={archiveMode}
          dragging={reorder.isDragging}
          cancelDrag={reorder.cancel}
          animate={reorder.animate}
        />
      ))}
      {grooves > 0 &&
        Array.from({ length: grooves }, (_, i) =>
          i === plusAt ? (
            <button key="slot-plus" type="button" className="channel-slot channel-slot-plus" onClick={channel!.onCreate} title={t('Neuer Vault')} aria-label={t('Neuer Vault')}>
              <Plus size={28} aria-hidden />
            </button>
          ) : (
            <i key={`slot-${i}`} className="channel-slot" aria-hidden="true" />
          ),
        )}
    </div>
  );
  if (!channel) return grid;
  return (
    <div
      className="channel-pager"
      ref={pager}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (pages < 2 || e.altKey || e.ctrlKey || e.metaKey) return;
        if (e.key === 'PageDown' && current < pages - 1) (e.preventDefault(), go(1));
        else if (e.key === 'PageUp' && current > 0) (e.preventDefault(), go(-1));
      }}
      onTouchStart={(e) => (touch.current = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now(), dragged: false } : null)}
      onTouchMove={() => {
        if (touch.current && (reorder.isDragging() || document.documentElement.hasAttribute('data-reorder-active'))) touch.current.dragged = true;
      }}
      onTouchEnd={(e) => {
        const s = touch.current;
        touch.current = null;
        if (!s || s.dragged || Date.now() - s.t > 450 || reorder.isDragging()) return;
        const dx = e.changedTouches[0].clientX - s.x;
        const dy = e.changedTouches[0].clientY - s.y;
        if (Math.abs(dx) > 60 && Math.abs(dy) < 40) go(dx < 0 ? 1 : -1);
      }}
    >
      {channel.hint && list.length === 0 && <p className="channel-hint">{channel.hint}</p>}
      {pages > 1 && (
        <button type="button" className="channel-arrow is-prev" onClick={() => go(-1)} aria-disabled={current === 0} tabIndex={current === 0 ? -1 : undefined} aria-label={t('Vorherige Seite')} title={t('Vorherige Seite')}>
          <ChevronLeft size={22} />
        </button>
      )}
      {grid}
      {pages > 1 && (
        <button type="button" className="channel-arrow is-next" onClick={() => go(1)} aria-disabled={current === pages - 1} tabIndex={current === pages - 1 ? -1 : undefined} aria-label={t('Nächste Seite')} title={t('Nächste Seite')}>
          <ChevronRight size={22} />
        </button>
      )}
      <div className="channel-pager-foot">
        {pages > 1 && (
          <div className="channel-dots" role="group" aria-label={t('Seiten')}>
            {Array.from({ length: pages }, (_, i) => (
              <button
                key={i}
                type="button"
                aria-current={i === current ? 'true' : undefined}
                aria-label={t('Seite {n} von {total}', { n: i + 1, total: pages })}
                onClick={() => go(i - current)}
              />
            ))}
          </div>
        )}
        {onOptions && (
          <button type="button" className="icon-btn small channel-options" onClick={onOptions} title={t('Darstellung & Sortierung')} aria-label={t('Darstellung & Sortierung')}>
            <MoreHorizontal size={16} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Kanäle (2.35 P4b): in a group below the main grid, free places up to the end of the last row of four. */
export function channelGrooves(count: number): number {
  return count > 0 ? (4 - (count % 4)) % 4 : 0;
}

/** Kanäle (P4b v2): places per page – 3 rows of 4, on phones 4 rows of 2. */
export function channelPageSize(cols: number): number {
  return cols * (cols <= 2 ? 4 : 3);
}

/** Kanäle (P4b v2): pages of `size` places for `count` vaults; the "+" place needs room too (at least one page). */
export function channelPages(count: number, size: number, plus: boolean): number {
  return Math.max(1, Math.ceil((count + (plus ? 1 : 0)) / size));
}

/** Own vaults need no badge; shared ones show the access level. */
function roleBadge(v: VaultDTO) {
  return v.role === 'owner' ? null : v.role === 'editor' ? <span className="badge">{t('Bearbeiten')}</span> : <span className="badge">{t('Nur lesen')}</span>;
}

export function vaultMenu(v: VaultDTO, ctx: { index: number; list: VaultDTO[]; manual: boolean; groups: VaultGroupDTO[]; actions: VaultActions; archiveMode?: boolean }): MenuEntry[] {
  const { actions } = ctx;
  return [
    { label: t('Öffnen'), icon: <BookOpen size={15} />, onClick: () => actions.open(v) },
    // 2.26 (T5): any vault as a course (chapters, lessons, own progress) – a course vault opens like that anyway.
    !ctx.archiveMode && { label: t('Als Kurs öffnen'), icon: <GraduationCap size={15} />, onClick: () => navigate({ name: 'course', vaultId: v.id, path: null }) },
    {
      label: t('Link kopieren'),
      icon: <Copy size={15} />,
      onClick: () => navigator.clipboard?.writeText(`${location.origin}${location.pathname}#/vault/${v.id}`).then(() => toast(t('Link kopiert'), 'success')),
    },
    'separator',
    v.role === 'owner' && !ctx.archiveMode && { label: t('Vault bearbeiten …'), icon: <SlidersHorizontal size={15} />, onClick: () => actions.editSettings(v) },
    v.role === 'owner' && {
      label: t('Vault verwalten'),
      icon: <Settings2 size={15} />,
      items: [
        { label: t('Umbenennen …'), icon: <Pencil size={15} />, onClick: () => actions.rename(v) },
        { label: t('Beschreibung ändern …'), icon: <AlignLeft size={15} />, onClick: () => actions.editDescription(v) },
      ],
    },
    !ctx.archiveMode && {
      label: t('Verschieben nach …'),
      icon: <FolderInput size={15} />,
      items: [
        { label: (v.groupId ? '' : '✓ ') + t('Keine Gruppe'), onClick: () => actions.moveTo(v, null) },
        ...(ctx.groups.length ? (['separator'] as MenuEntry[]) : []),
        ...ctx.groups.map((g) => ({ label: (v.groupId === g.id ? '✓ ' : '') + g.name, onClick: () => actions.moveTo(v, g.id) })),
      ],
    },
    !ctx.archiveMode && ctx.manual && ctx.index > 0 && { label: t('Nach oben'), icon: <ArrowUp size={15} />, onClick: () => actions.moveBy(v, -1, ctx.list) },
    !ctx.archiveMode && ctx.manual && ctx.index < ctx.list.length - 1 && { label: t('Nach unten'), icon: <ArrowDown size={15} />, onClick: () => actions.moveBy(v, 1, ctx.list) },
    ctx.archiveMode
      ? { label: t('Aus dem Archiv holen'), icon: <ArchiveRestore size={15} />, onClick: () => actions.archive(v, false) }
      : { label: t('Archivieren'), icon: <Archive size={15} />, onClick: () => actions.archive(v, true) },
    v.role !== 'owner' && 'separator',
    v.role !== 'owner' && { label: t('Vault verlassen'), icon: <LogOut size={15} />, danger: true, onClick: () => actions.leave(v) },
  ];
}

function VaultItem({
  vault: v,
  layout,
  index,
  list,
  manual,
  groups,
  actions,
  archiveMode,
  dragging,
  cancelDrag,
  animate,
}: {
  vault: VaultDTO;
  layout: Layout;
  index: number;
  list: VaultDTO[];
  manual: boolean;
  groups: VaultGroupDTO[];
  actions: VaultActions;
  archiveMode?: boolean;
  dragging: () => boolean;
  cancelDrag: () => void;
  animate: (change: () => void) => void;
}) {
  const me = useApp((s) => s.user);
  // "Nach oben/unten" slides like a drag; a vault being dragged opens no menu (long press), a menu ends the press.
  const sliding: VaultActions = { ...actions, moveBy: (x, delta, l) => animate(() => actions.moveBy(x, delta, l)) };
  const menu = (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }) => {
    if (dragging()) return void e.preventDefault?.();
    cancelDrag();
    openMenu(e, vaultMenu(v, { index, list, manual, groups, actions: sliding, archiveMode }));
  };
  const common = {
    role: 'button',
    tabIndex: 0,
    'data-vault': v.id,
    'data-reorder-key': v.id,
    'aria-label': v.name,
    onClick: () => actions.open(v),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') actions.open(v);
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        menu({ clientX: r.left + 20, clientY: r.top + 20, preventDefault: () => e.preventDefault() });
      }
    },
    onContextMenu: menu,
    ...longPress(menu),
  };
  const shared = v.role !== 'owner' && me ? <span>{t('von {name}', { name: v.owner.displayName })}</span> : null;

  if (layout === 'list')
    return (
      <div className="vault-row" {...common}>
        <VaultIcon id={v.icon} size={16} className="vault-icon" />
        <span className="vault-row-name">{v.name}</span>
        <span className="vault-row-desc faint">{v.description}</span>
        {shared}
        {roleBadge(v)}
        <span className="faint vault-row-time">{relativeTime(v.updatedAt)}</span>
      </div>
    );
  if (layout === 'compact')
    return (
      <div className="vault-tile" {...common} title={v.description || v.name}>
        <span className="vault-tile-initial">{v.icon ? <VaultIcon id={v.icon} size={16} /> : v.name.slice(0, 1).toUpperCase()}</span>
        <span className="vault-tile-name">{v.name}</span>
      </div>
    );
  return (
    <div className="vault-card" {...common}>
      <h3>
        <VaultIcon id={v.icon} size={17} className="vault-icon" />
        <span className="vault-card-name">{v.name}</span>
      </h3>
      <p>{v.description || <span className="faint">{t('Keine Beschreibung')}</span>}</p>
      <div className="meta">
        {roleBadge(v)}
        {shared}
        {v.memberCount > 1 && (
          <span className="row" style={{ gap: 3 }}>
            <Users size={12} /> {v.memberCount}
          </span>
        )}
        <span className="spacer" />
        <span>{relativeTime(v.updatedAt)}</span>
      </div>
    </div>
  );
}

/** Opens a vault – a course vault straight as a course (2.27: no workspace in between). */
export function openVault(v: Pick<VaultDTO, 'id' | 'course'>) {
  navigate(v.course ? { name: 'course', vaultId: v.id, path: null } : { name: 'vault', vaultId: v.id, path: null });
}
