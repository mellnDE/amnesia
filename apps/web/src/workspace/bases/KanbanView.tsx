import { useRef, useState } from 'react';
import { flipReorder, makeGhost, reducedMotion, useReorder } from '../../lib/reorder';
import { flashDropped } from '../../lib/drag-ghost';
import { EyeOff, Plus, SquareKanban, StretchHorizontal } from 'lucide-react';
import { NULL, Value, kanbanColumns, parsePropertyId, toPropertyId, type ResultGroup, type RowContext } from '@vault/bases';
import { t } from '@vault/shared';
import { longPress, openMenu } from '../../components/ui';
import { useWorkspaceStore } from '../store';
import { Card } from './CardsView';
import { numOption, type LayoutProps } from './shared';
import { ValueView, fileMenu } from './ValueView';

/** Pixels the pointer has to move before a press becomes a drag. */
const DRAG_THRESHOLD = 5;
/** Touch: how long a finger holds a card before it can be dragged (like `useReorder`). */
const TOUCH_HOLD_MS = 250;

/** A card being dragged (columns move with `useReorder` since 2.25.1). */
interface Drag {
  kind: 'card';
  /** Card path. */
  id: string;
  from: number;
  ghost: HTMLElement;
  source: HTMLElement;
  origin: DOMRect;
  offset: { x: number; y: number };
  over: number | null;
}

export interface KanbanProps extends LayoutProps {
  /** Writes the group value into a note (or moves it into the folder). */
  onMoveCard: (row: RowContext, to: ResultGroup) => void;
  /** New note in a column. */
  onNewCard: (group: ResultGroup) => void;
  /** Property picker for the empty state. */
  propOptions: { id: string; label: string }[];
}

/** Kanban layout (Obsidian 1.14): one column per group, drag cards between columns, drag columns to reorder. */
export function KanbanView(props: KanbanProps) {
  const { result, label, writable, canWrite, onMoveCard, onNewCard, setGroupOrder, setGroupBy, openGroupEditor, propOptions } = props;
  const store = useWorkspaceStore();
  const { view } = result;
  const groupBy = view.groupBy;
  const manual = Array.isArray(view.groupOrder);
  const columns = kanbanColumns(result);
  const kind = groupBy ? parsePropertyId(groupBy.property) : null;
  const byFolder = groupBy?.property === 'file.folder';
  const readOnly = !groupBy || kind!.type === 'formula' || (kind!.type === 'file' && !byFolder);
  const canMoveCard = (row: RowContext) => canWrite && !!groupBy && !readOnly && (byFolder || row.file.path.toLowerCase().endsWith('.md'));
  const canEditColumns = writable && !readOnly;
  const imageProp = typeof view.image === 'string' && view.image ? toPropertyId(view.image) : null;
  const ratio = numOption(view, 'imageAspectRatio', 0.5);
  const fit = view.imageFit === 'contain' ? 'contain' : 'cover';
  const width = numOption(view, 'columnWidth', 280);
  const board = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [dragState, setDragState] = useState<{ kind: Drag['kind']; id: string; over: number | null } | null>(null);
  /**
   * Columns move by their head like the vault cards (2.25.1, Gegenprüfung A, AV-02): ghost with shadow, gap with the
   * accent border, the others slide aside, FLIP and a flash on drop. Before: a tilted copy and an insert line.
   */
  const columnReorder = useReorder({
    axis: 'x',
    enabled: canEditColumns,
    handle: '.kanban-column-head',
    onReorder: (from, to) => moveColumn(from, to),
  });

  const moveColumn = (from: number, to: number) => {
    const next = [...columns];
    const [g] = next.splice(from, 1);
    next.splice(to, 0, g);
    if (next.some((x, i) => x !== columns[i])) setGroupOrder(next.map((x) => x.key));
  };
  const hideColumn = (g: ResultGroup) => setGroupOrder(columns.filter((x) => !Value.looseEquals(x.key, g.key)).map((x) => x.key));

  const columnAt = (x: number, y: number): number | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-kanban-col]');
    return el ? Number(el.dataset.kanbanCol) : null;
  };

  /** The press on a card (until it ends): a long-press menu asks whether it became a drag, or ends it. */
  const press = useRef<{ dragging: () => boolean; cancel: () => void } | null>(null);

  const startPress = (e: React.PointerEvent, kind: Drag['kind'], id: string, from: number, allowed: boolean) => {
    if (!allowed || (e.pointerType === 'mouse' && e.button !== 0) || press.current) return;
    // Touch (and pen) like the vault cards (2.25.1, AV-06): a quick swipe scrolls the board, after holding 250 ms the
    // card follows the finger; held still longer, the long-press menu opens instead.
    const touch = e.pointerType !== 'mouse';
    const pointer = e.pointerId;
    let armed = !touch;
    const hold = touch ? setTimeout(() => (armed = true), TOUCH_HOLD_MS) : undefined;
    const source = e.currentTarget as HTMLElement;
    const start = { x: e.clientX, y: e.clientY };
    let active = false;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      if (!active) {
        const d = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
        // Moved before the hold: the board scrolls, no drag.
        if (!armed) return void (d > 8 && up());
        if (d < (touch ? 4 : DRAG_THRESHOLD)) return;
        active = true;
        const r = source.getBoundingClientRect();
        // A lifted copy like the vault cards (2.25.1, AV-02); the card stays as the gap.
        const ghost = makeGhost(source);
        ghost.classList.add('kanban-ghost');
        Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
        document.body.appendChild(ghost);
        source.setAttribute('data-reorder', 'placeholder');
        drag.current = { kind, id, from, ghost, source, origin: r, offset: { x: start.x - r.left, y: start.y - r.top }, over: null };
        document.body.classList.add('kanban-dragging');
        if (touch && navigator.vibrate) navigator.vibrate(10);
      }
      ev.preventDefault();
      const d = drag.current!;
      d.ghost.style.transform = `translate(${ev.clientX - start.x}px, ${ev.clientY - start.y}px)`;
      d.over = columnAt(ev.clientX, ev.clientY);
      setDragState({ kind, id, over: d.over });
    };
    // While a finger drags, the board must not scroll (only a non-passive listener can prevent that).
    const touchMove = (ev: TouchEvent) => armed && ev.cancelable && ev.preventDefault();
    // A dragged card opens no menu (long press).
    const block = (ev: Event) => active && ev.preventDefault();
    const up = (ev?: Event) => {
      if (ev?.type === 'keydown') {
        if ((ev as KeyboardEvent).key !== 'Escape' || !drag.current) return;
        ev.preventDefault();
        ev.stopPropagation();
      }
      if (ev && 'pointerId' in ev && (ev as PointerEvent).pointerId !== pointer) return;
      clearTimeout(hold);
      if (press.current === handle) press.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      window.removeEventListener('keydown', up, true);
      window.removeEventListener('touchmove', touchMove);
      window.removeEventListener('contextmenu', block, true);
      const d = drag.current;
      drag.current = null;
      setDragState(null);
      if (!d) return;
      document.body.classList.remove('kanban-dragging');
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      const row = columns[d.from]?.rows.find((r) => r.file.path === d.id);
      const to = d.over === null || ev?.type !== 'pointerup' ? null : columns[d.over];
      const moves = !!row && !!to && !Value.looseEquals(columns[d.from].key, to.key);
      // The copy glides back into its gap, or into the target column, which lights up; the cards slide (FLIP).
      const col = moves ? board.current?.querySelector<HTMLElement>(`[data-kanban-col="${d.over}"]`) : null;
      const settle = () => {
        d.ghost.remove();
        if (d.source.getAttribute('data-reorder') === 'placeholder') d.source.removeAttribute('data-reorder');
      };
      if (reducedMotion()) settle();
      else {
        d.ghost.classList.add('is-settling');
        if (col) {
          const r = col.querySelector('.kanban-cards')?.getBoundingClientRect() ?? col.getBoundingClientRect();
          d.ghost.classList.add('is-landing');
          d.ghost.style.transformOrigin = 'center top';
          d.ghost.style.transform = `translate(${r.left + (r.width - d.origin.width) / 2 - d.origin.left}px, ${r.top - d.origin.top}px) scale(.6)`;
        } else d.ghost.style.transform = 'translate(0px, 0px)';
        setTimeout(settle, 190);
      }
      if (!moves || !row || !to) return;
      flashDropped(col);
      if (board.current) flipReorder(board.current, () => onMoveCard(row, to), { deep: true, dropped: `card:${d.id}` });
      else onMoveCard(row, to);
    };
    const handle = { dragging: () => active, cancel: () => !active && up() };
    press.current = handle;
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('keydown', up, true);
    window.addEventListener('touchmove', touchMove, { passive: false });
    window.addEventListener('contextmenu', block, true);
  };

  /** Card menu (right click / long press): Obsidian's file menu. */
  const cardMenu = (pos: { clientX: number; clientY: number; preventDefault?: () => void }, row: RowContext) => {
    // Like the vault cards: no menu while the card is dragged; a menu that opens ends the press (no drag from it).
    if (press.current?.dragging()) return void pos.preventDefault?.();
    press.current?.cancel();
    fileMenu(pos, store, row.file.path);
  };

  const columnMenu = (e: React.MouseEvent, g: ResultGroup) => {
    if (readOnly || (e.target as HTMLElement).closest('.kanban-card, button')) return;
    openMenu(e, [
      canWrite && { label: t('Element hinzufügen'), icon: <Plus size={15} />, onClick: () => onNewCard(g) },
      'separator',
      canEditColumns && { label: t('Spalte ausblenden'), icon: <EyeOff size={15} />, onClick: () => hideColumn(g) },
      writable && { label: t('Gruppen bearbeiten …'), icon: <StretchHorizontal size={15} />, onClick: openGroupEditor },
    ]);
  };

  if (!groupBy)
    return (
      <div className="base-empty kanban-setup">
        <SquareKanban size={28} className="faint" />
        <strong>{t('Spalten hinzufügen')}</strong>
        <p>{t('Eigenschaft zum Gruppieren auswählen.')}</p>
        <select className="input small" aria-label={t('Spalten nach Eigenschaft')} disabled={!writable} value="" onChange={(e) => e.target.value && setGroupBy({ property: e.target.value, direction: 'ASC' })}>
          <option value="">{t('Eigenschaft auswählen')}</option>
          {propOptions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>
    );

  return (
    <div
      className="kanban-board"
      ref={(el) => {
        board.current = el;
        columnReorder.ref(el);
      }}
      role="list"
      aria-label={t('Kanban')}
    >
      {columns.map((g, gi) => {
        const over = dragState?.kind === 'card' && dragState.over === gi;
        return (
          <section
            key={gi + ':' + g.label}
            role="listitem"
            className={`kanban-column ${over ? 'drop-target' : ''}`}
            style={{ width, minWidth: width }}
            data-kanban-col={gi}
            data-reorder-key={`col:${g.label}`}
            aria-label={g.label}
            onContextMenu={(e) => columnMenu(e, g)}
          >
            <header
              className={`kanban-column-head ${canEditColumns ? 'reorderable' : ''}`}
              title={readOnly ? t('Bei dieser Gruppierung (Formel oder Datei-Eigenschaft) lassen sich Karten nicht verschieben.') : undefined}
            >
              <strong className="kanban-column-title">{Value.equals(g.key, NULL) ? t('Keine') : <ValueView value={g.key} />}</strong>
              <span className="faint kanban-count">{g.rows.length}</span>
              {!readOnly && canWrite && (
                <button type="button" className="icon-btn small" aria-label={t('Neue Notiz in {label}', { label: g.label })} title={t('Notiz erstellen')} onClick={() => onNewCard(g)}>
                  <Plus size={14} />
                </button>
              )}
            </header>
            <div className="kanban-cards">
              {g.rows.map((row) => {
                const movable = canMoveCard(row);
                const isDragged = dragState?.kind === 'card' && dragState.id === row.file.path;
                return (
                  <div
                    key={row.file.path}
                    className="kanban-card-wrap"
                    data-reorder-key={`card:${row.file.path}`}
                    onPointerDown={(e) => startPress(e, 'card', row.file.path, gi, movable)}
                    // Links and images would start a native drag (and cancel the pointer drag).
                    onDragStart={(e) => e.preventDefault()}
                    onClickCapture={(e) => {
                      if (suppressClick.current) {
                        e.stopPropagation();
                        e.preventDefault();
                      }
                    }}
                    onContextMenu={(e) => {
                      e.stopPropagation();
                      cardMenu(e, row);
                    }}
                    {...longPress((p) => cardMenu(p, row))}
                  >
                    <Card row={row} props={result.properties} imageProp={imageProp} fit={fit} ratio={ratio} label={label} className={`base-card kanban-card ${movable ? 'movable' : ''} ${isDragged ? 'is-dragged' : ''}`} />
                  </div>
                );
              })}
            </div>
            {!readOnly && canWrite && (
              <button type="button" className="btn small ghost kanban-new" onClick={() => onNewCard(g)}>
                <Plus size={14} /> {t('Neu')}
              </button>
            )}
          </section>
        );
      })}
      {manual && columns.length === 0 && (
        <div className="kanban-placeholder base-empty" style={{ width, minWidth: width }}>
          <strong>{t('Keine Spalten')}</strong>
          <p>{t('Gruppen auswählen, die als Spalten angezeigt werden sollen.')}</p>
          <button className="btn small" onClick={openGroupEditor} disabled={!writable}>
            <StretchHorizontal size={14} /> {t('Gruppen bearbeiten …')}
          </button>
        </div>
      )}
    </div>
  );
}
