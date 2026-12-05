import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { moveIndex, reducedMotion, useReorder } from '../../lib/reorder';
import { COLUMN_SLIDE, columnCells, columnDragCss, columnFlipCss } from './column-shift';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Eraser, EyeOff, FunctionSquare, Group as GroupIcon, Pencil, Sigma } from 'lucide-react';
import { editDisplayName, editOrder, editSummary, fromPropertyId, parsePropertyId, summaryLabel, summaryOptions, summaryValue, uniqueViewName, type ResultGroup, type RowContext } from '@vault/bases';
import { t, type PropertyType } from '@vault/shared';
import { openMenu, prompt, type MenuEntry } from '../../components/ui';
import { PROPERTY_TYPE_LABELS, inferType } from '../Properties';
import { cell, type LayoutProps } from './shared';
import { FileLink, ValueView } from './ValueView';
import { groupHeading, groupId } from './groups';

/** Properties that make no sense as groups (like Obsidian). */
/** Property types in the order of Obsidian's type menu. */
const TYPE_MENU_ORDER: PropertyType[] = ['checkbox', 'date', 'datetime', 'multitext', 'number', 'text', 'tags', 'aliases'];
/** Obsidian's "mobile" behaviour (tap opens menus) for touch devices. */
const isTouch = () => typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

const NAV_KEYS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Arrow keys move between cells like in Obsidian's table (group headings are skipped). */
function moveCellFocus(td: HTMLElement, dx: number, dy: number) {
  const tr = td.parentElement!;
  const col = [...tr.children].indexOf(td);
  let target: Element | null | undefined;
  if (dx) target = tr.children[col + dx];
  else {
    let r: Element | null = tr;
    do r = dy > 0 ? r.nextElementSibling : r.previousElementSibling;
    while (r && !r.hasAttribute('data-path'));
    target = r?.children[col];
  }
  (target as HTMLElement | undefined)?.focus();
}

function focusCell(path: string, id: string) {
  document.querySelector<HTMLElement>(`tr[data-path="${CSS.escape(path)}"] td[data-property="${CSS.escape(id)}"]`)?.focus();
}

const NOT_GROUPABLE = ['file.file', 'file.path', 'file.ctime', 'file.mtime', 'file.name', 'file.fullname', 'file.basename'];

const ROW_HEIGHT: Record<string, string> = { medium: 'medium', tall: 'tall', extra: 'extra' };

let tableSeq = 0;
/** The x of an inline `translate(…)` (what `useReorder` writes on the heads). */
const shiftX = (el: HTMLElement) => parseFloat(/translate\((-?[\d.]+)px/.exec(el.style.transform)?.[1] ?? '0') || 0;

/**
 * Columns move like the vault cards (2.25.1, Gegenprüfung A, AV-05): the heads use `useReorder` (axis `x`, handle =
 * the head's button – the resize grip and a plain click for sorting stay as they were). The cells follow through one
 * stylesheet per table: while dragging, each column's cells get its head's offset (`nth-child`, so a long table costs
 * one write, not one per cell – column-shift.ts), the dragged column is the gap; after the drop the cells play the FLIP of
 * their heads.
 */
function useColumnReorder(columns: string[], enabled: boolean, setOrder: (order: string[]) => void) {
  const [id] = useState(() => `bt${++tableSeq}`);
  const head = useRef<HTMLTableRowElement | null>(null);
  const sheet = useRef<HTMLStyleElement | null>(null);
  /** Where the heads were (offsetLeft + their offset) when a drop changed the order; played after the render. */
  const pending = useRef<Map<string, number> | null>(null);
  /** While the cells play their FLIP the mirror of the heads stays off. */
  const flipping = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reorder = useReorder({
    axis: 'x',
    enabled,
    handle: '.base-th',
    // The head is a button (sort on click): pressing it may start a drag; the resize grip never does.
    ignore: 'input, textarea, select, a, .base-col-resizer',
    onReorder: (from, to) => {
      const tr = head.current;
      if (tr) {
        pending.current = new Map(ths(tr).map((th) => [th.getAttribute('data-reorder-key') ?? '', th.offsetLeft + shiftX(th)]));
        if (flipping.current) clearTimeout(flipping.current);
        // Without a render (nothing changed after all) the cells go back.
        flipping.current = setTimeout(() => {
          flipping.current = null;
          pending.current = null;
          mirror();
        }, 700);
      }
      setOrder(moveIndex(columns, from, to));
    },
  });

  const ths = (tr: HTMLTableRowElement) => [...tr.querySelectorAll<HTMLElement>(':scope > th[data-reorder-key]')];
  /** The cells take the offsets of their heads; the dragged column is a gap like its head. */
  const mirror = () => {
    const tr = head.current;
    const css = sheet.current;
    if (!tr || !css || flipping.current) return;
    const heads = ths(tr).map((th) => ({ transform: th.style.transform, gap: th.getAttribute('data-reorder') === 'placeholder' }));
    const text = columnDragCss(id, heads, tr.hasAttribute('data-reordering') && !reducedMotion());
    if (css.textContent !== text) css.textContent = text;
  };

  useEffect(() => {
    const tr = head.current;
    if (!tr) return;
    const observer = new MutationObserver(mirror);
    observer.observe(tr, { attributes: true, attributeFilter: ['style', 'data-reorder', 'data-reordering'], subtree: true, childList: true });
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `mirror` only reads refs
  }, []);
  useEffect(() => () => void (flipping.current && clearTimeout(flipping.current)), []);

  // After a drop: the cells slide from where their column was to its new place (the heads do so in `useReorder`).
  useLayoutEffect(() => {
    const was = pending.current;
    const tr = head.current;
    const css = sheet.current;
    if (!was || !tr || !css) return;
    // The order in the DOM is the new one only once the heads have been rendered anew.
    const keys = ths(tr).map((th) => th.getAttribute('data-reorder-key') ?? '');
    if (keys.join('\n') !== columns.join('\n') || keys.some((k) => !was.has(k))) return;
    pending.current = null;
    const end = () => {
      css.textContent = '';
      if (flipping.current) clearTimeout(flipping.current);
      flipping.current = setTimeout(() => {
        flipping.current = null;
        mirror();
      }, 0);
    };
    if (reducedMotion()) return end();
    css.textContent = columnFlipCss(
      id,
      ths(tr).map((th, i) => was.get(keys[i])! - th.offsetLeft),
    );
    void tr.offsetWidth;
    css.textContent = `${columnCells(id, 0)} { transition: ${COLUMN_SLIDE}; }`;
    if (flipping.current) clearTimeout(flipping.current);
    flipping.current = setTimeout(() => {
      css.textContent = '';
      flipping.current = null;
      mirror();
    }, 230);
  });

  const attach = reorder.ref;
  const headRef = useCallback(
    (el: HTMLTableRowElement | null) => {
      head.current = el;
      attach(el);
    },
    [attach],
  );

  return {
    id,
    sheet,
    headRef,
    isDragging: reorder.isDragging,
    cancel: reorder.cancel,
  };
}

export function TableView(props: LayoutProps) {
  const { result, config, label, writable, canWrite, types, setType, setView, edit, apply, setCell, setSort, setGroupBy, collapse, editFormula } = props;
  const index = result.index;
  const { view } = result;
  const columns = result.properties;
  const [editing, setEditing] = useState<{ path: string; id: string } | null>(null);
  const sizes = (view.columnSize && typeof view.columnSize === 'object' ? view.columnSize : {}) as Record<string, number>;
  const widthOf = (id: string) => sizes[id] ?? sizes[fromPropertyId(id)];
  const summaries = view.summaries ?? {};
  const hasSummaries = Object.keys(summaries).length > 0;
  const rowHeight = ROW_HEIGHT[String(view.rowHeight ?? '')] ?? '';

  const setOrder = (order: string[]) => apply((text) => editOrder(text, index, order));
  const colDrag = useColumnReorder(columns, writable, setOrder);
  const setSize = (id: string, w: number | null) => {
    const next: Record<string, number> = {};
    for (const [k, v] of Object.entries(sizes)) if (k !== id && k !== fromPropertyId(id) && typeof v === 'number') next[k] = v;
    if (w) next[id] = Math.round(w);
    setView('columnSize', Object.keys(next).length ? next : undefined);
  };
  const setSummary = (id: string, name: string | null) => apply((text) => editSummary(text, index, id, name));
  const summaryMenu = (e: React.MouseEvent, id: string) =>
    // Like Obsidian: each summary with its current value, then "Zusammenfassung hinzufügen".
    openMenu(e, [
      ...summaryOptions(config, result.rows, id).map((name) => {
        let hint = '';
        try {
          hint = summaryValue(config, result.context, result.rows, id, name).toString();
        } catch {
          hint = '';
        }
        return { label: (summaries[id] === name ? '✓ ' : '') + summaryLabel(name), hint, onClick: () => setSummary(id, name) };
      }),
      'separator',
      {
        label: t('Zusammenfassung hinzufügen'),
        icon: <FunctionSquare size={15} />,
        onClick: () => {
          // Like Obsidian: a new summary "new summary" with an empty formula, chosen for this column.
          const name = uniqueViewName(Object.keys(config.summaries), 'new summary');
          edit((doc) => doc.setIn(['summaries', name], ''));
          setSummary(id, name);
          editFormula(null);
        },
      },
      !!summaries[id] && { label: t('Zusammenfassung ausblenden'), icon: <EyeOff size={15} />, onClick: () => setSummary(id, null) },
    ]);

  // Column menu in Obsidian's order (sections action, resize – touch only –, sort, edit, then the type submenu).
  const headerMenu = (e: React.MouseEvent, id: string) => {
    // A long press while dragging the column opens no menu; a menu that opens ends the press (like the vault cards).
    if (colDrag.isDragging()) return void e.preventDefault();
    colDrag.cancel();
    const sorted = view.sort?.find((s) => s.property === id);
    const { type, name } = parsePropertyId(id);
    const groupable = !NOT_GROUPABLE.includes(id) && !(type === 'note' && types[name] === 'aliases');
    const touch = isTouch();
    const reserved = ['tags', 'aliases'].includes(name.toLowerCase());
    openMenu(e, [
      { label: t('Spalte ausblenden'), icon: <EyeOff size={15} />, disabled: !writable, onClick: () => setOrder(columns.filter((c) => c !== id)) },
      writable && { label: t('Zusammenfassen …'), icon: <Sigma size={15} />, onClick: () => summaryMenu(e, id) },
      groupable && { label: t('Nach dieser Eigenschaft gruppieren'), icon: <GroupIcon size={15} />, disabled: !writable, onClick: () => setGroupBy({ property: id, direction: 'ASC' }) },
      touch && 'separator',
      touch &&
        writable && {
          label: t('Spaltengröße ändern …'),
          onClick: async () => {
            const v = await prompt({ title: t('Spaltengröße ändern …'), label: t('Breite in Pixeln'), value: String(widthOf(id) ?? ''), okLabel: t('Speichern') });
            if (v === null) return;
            const n = parseInt(v);
            setSize(id, Number.isFinite(n) && n > 0 ? n : null);
          },
        },
      touch && writable && widthOf(id) && { label: t('Spaltengröße zurücksetzen'), onClick: () => setSize(id, null) },
      'separator',
      { label: (sorted?.direction === 'ASC' ? '✓ ' : '') + t('Sortieren A → Z'), icon: <ArrowUp size={15} />, disabled: !writable, onClick: () => setSort(id, 'ASC') },
      { label: (sorted?.direction === 'DESC' ? '✓ ' : '') + t('Sortieren Z → A'), icon: <ArrowDown size={15} />, disabled: !writable, onClick: () => setSort(id, 'DESC') },
      sorted && { label: t('Sortierung zurücksetzen'), icon: <Eraser size={15} />, danger: true, disabled: !writable, onClick: () => setSort(id, 'NONE') },
      'separator',
      writable && {
        label: type === 'formula' ? t('Formel bearbeiten …') : t('Eigenschaft bearbeiten …'),
        icon: <Pencil size={15} />,
        onClick: async () => {
          if (type === 'formula') return editFormula(name);
          const dn = await prompt({ title: t('{name} bearbeiten', { name: label(id) }), label: t('Anzeigename'), value: config.properties[id]?.displayName ?? config.properties[fromPropertyId(id)]?.displayName ?? '', placeholder: name, okLabel: t('Speichern') });
          if (dn !== null) apply((text) => editDisplayName(text, id, dn));
        },
      },
      type === 'note' && 'separator',
      type === 'note' &&
        canWrite && {
          label: t('Eigenschaftentyp'),
          // Obsidian's widget order; tags/aliases only for their reserved names.
          items: TYPE_MENU_ORDER.filter((pt) => (pt !== 'tags' && pt !== 'aliases') || name.toLowerCase() === pt).map((pt) => ({
            label: (inferType(name, undefined, types) === pt ? '✓ ' : '') + PROPERTY_TYPE_LABELS[pt],
            disabled: reserved,
            onClick: () => setType(name, pt),
          })),
        },
    ] as MenuEntry[]);
  };

  const renderRow = (row: RowContext) => (
    <tr key={row.file.path} data-path={row.file.path}>
      {columns.map((id) => {
        const { type, name } = parsePropertyId(id);
        const isNote = type === 'note';
        const isMd = row.file.path.toLowerCase().endsWith('.md');
        const editable = canWrite && isNote && isMd;
        const isEditing = editing?.path === row.file.path && editing.id === id;
        const raw = isNote ? row.getRawProperty(name) : undefined;
        const ptype = isNote ? inferType(name, raw, types) : 'text';
        const { value, error } = cell(row, id);
        return (
          <td
            key={id}
            data-property={id}
            className={editable ? 'editable' : isNote && !isMd ? 'disabled' : undefined}
            tabIndex={editable ? 0 : -1}
            // Like Obsidian: a click into a cell edits it right away (links and checkboxes keep their own click).
            onClick={(e) => {
              if (!editable || isEditing || ptype === 'checkbox' || (e.target as HTMLElement).closest('a, input, button')) return;
              setEditing({ path: row.file.path, id });
            }}
            onKeyDown={(e) => {
              if (isEditing) return;
              const nav = NAV_KEYS[e.key];
              if (nav) {
                e.preventDefault();
                moveCellFocus(e.currentTarget, nav[0], nav[1]);
                return;
              }
              if (!editable) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                setEditing({ path: row.file.path, id });
              } else if ((e.key === 'Backspace' || e.key === 'Delete') && raw !== null && raw !== undefined) {
                e.preventDefault();
                setCell(row, id, null);
              }
            }}
          >
            {isEditing ? (
              <CellEditor
                type={ptype}
                value={raw}
                onDone={(v, byKey) => {
                  setEditing(null);
                  if (v !== undefined) setCell(row, id, v);
                  // Back to the cell, so the arrow keys go on from here (like Obsidian after Escape/Enter).
                  if (byKey) requestAnimationFrame(() => focusCell(row.file.path, id));
                }}
              />
            ) : id === 'file.name' ? (
              <FileLink path={row.file.path} />
            ) : isNote && !isMd ? null : editable && ptype === 'checkbox' ? (
              <input type="checkbox" className="base-checkbox" checked={raw === true} aria-label={`${label(id)} – ${row.file.path}`} onChange={(e) => setCell(row, id, e.target.checked)} />
            ) : (
              <ValueView value={value} error={error} />
            )}
          </td>
        );
      })}
    </tr>
  );

  const summaryRow = (rows: RowContext[], key: string) =>
    (hasSummaries || writable) && (
      <tr className="base-summary-row" key={key}>
        {columns.map((id) => {
          const name = summaries[id];
          const value = name ? summaryValue(config, result.context, rows, id, name) : null;
          return (
            <td key={id} onClick={(e) => writable && summaryMenu(e, id)} className={writable ? 'clickable' : undefined} title={writable ? t('Zusammenfassen …') : undefined}>
              {name ? (
                <>
                  <span className="faint">{summaryLabel(name)} </span>
                  <ValueView value={value} />
                </>
              ) : null}
            </td>
          );
        })}
      </tr>
    );

  const groupRows = (g: ResultGroup, i: number) => {
    const collapsed = collapse.isCollapsed(groupId(g));
    return [
      <tr key={'g:' + i} className="base-group-row">
        <td colSpan={columns.length}>
          <button type="button" className="base-group-toggle" aria-expanded={!collapsed} onClick={() => collapse.toggle(groupId(g))}>
            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
            {groupHeading(view.groupBy ? label(view.groupBy.property) : '', g)}
          </button>
        </td>
      </tr>,
      ...(collapsed ? [] : g.rows.map(renderRow)),
      hasSummaries && !collapsed ? summaryRow(g.rows, 's:' + i) : null,
    ];
  };

  return (
    <div className={`base-table-wrap ${rowHeight ? 'row-' + rowHeight : ''}`}>
      <style ref={colDrag.sheet} />
      <table className="base-table" data-cols={colDrag.id}>
        <thead>
          <tr ref={colDrag.headRef}>
            {columns.map((id) => {
              const sorted = view.sort?.find((s) => s.property === id);
              const w = widthOf(id);
              return (
                <th
                  key={id}
                  data-property={id}
                  className={parsePropertyId(id).type === 'formula' ? 'mod-formula' : parsePropertyId(id).type === 'file' ? 'mod-implicit' : undefined}
                  style={w ? { width: w, minWidth: w, maxWidth: w } : undefined}
                  data-reorder-key={id}
                >
                  <button
                    className="base-th"
                    // Like Obsidian: click toggles the sort (A→Z, Z→A, none), the menu is on right click (tap on touch).
                    onClick={(e) => (isTouch() ? headerMenu(e, id) : writable && setSort(id, 'TOGGLE'))}
                    onContextMenu={(e) => headerMenu(e, id)}
                  >
                    <span className="base-th-label">{label(id)}</span> {sorted ? sorted.direction === 'DESC' ? <ArrowDown size={12} /> : <ArrowUp size={12} /> : null}
                  </button>
                  {writable && <ColumnResizer onResize={(px) => setSize(id, px)} />}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {result.grouped ? result.groups.flatMap(groupRows) : result.rows.map(renderRow)}
          {!result.rows.length && (
            <tr>
              <td colSpan={columns.length} className="base-empty faint">
                {t('Keine passenden Dateien')}
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>{summaryRow(result.rows, 'total')}</tfoot>
      </table>
    </div>
  );
}

/** Column width grip (2.32: pointer events – mouse, pen and touch; on touch a wider strip, see styles.css). */
function ColumnResizer({ onResize }: { onResize: (w: number) => void }) {
  return (
    <span
      className="base-col-resizer"
      aria-hidden="true"
      title={t('Zum Ändern der Größe ziehen')}
      onMouseDown={(e) => {
        // The header's own mouse handling (reorder, sort) never starts from the grip.
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const grip = e.currentTarget;
        const th = grip.parentElement!;
        const startX = e.clientX;
        const startW = th.getBoundingClientRect().width;
        let w = startW;
        try {
          grip.setPointerCapture(e.pointerId);
        } catch {
          /* not capturable (synthetic event) */
        }
        const move = (ev: PointerEvent) => {
          w = Math.max(40, startW + ev.clientX - startX);
          th.style.width = th.style.minWidth = th.style.maxWidth = `${w}px`;
        };
        const up = () => {
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', up);
          grip.removeEventListener('pointercancel', up);
          if (Math.abs(w - startW) > 2) onResize(w);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
        grip.addEventListener('pointercancel', up);
      }}
    />
  );
}

/** Inline editor of a note property in a table cell. undefined = cancelled. */
function CellEditor({ type, value, onDone }: { type: string; value: unknown; onDone: (v: unknown, byKey: boolean) => void }) {
  const done_ = onDone;
  const isList = type === 'multitext' || type === 'tags' || type === 'aliases';
  const initial = isList ? (Array.isArray(value) ? value.join(', ') : value == null ? '' : String(value)) : value == null ? '' : type === 'datetime' ? String(value).slice(0, 16) : String(value);
  const [draft, setDraft] = useState(initial);
  const done = useRef(false);
  const finish = (cancel: boolean, byKey = false) => {
    if (done.current) return;
    done.current = true;
    const onDone = (v: unknown) => done_(v, byKey);
    if (cancel || draft === initial) return onDone(undefined);
    if (isList)
      return onDone(
        draft
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      );
    if (type === 'number') {
      const n = Number(draft.replace(',', '.'));
      return onDone(draft.trim() === '' ? null : Number.isNaN(n) ? draft : n);
    }
    onDone(draft === '' ? null : draft);
  };
  return (
    <input
      className="base-cell-input"
      autoFocus
      type={type === 'date' ? 'date' : type === 'datetime' ? 'datetime-local' : type === 'number' ? 'text' : 'text'}
      inputMode={type === 'number' ? 'decimal' : undefined}
      value={draft}
      aria-label={t('Wert bearbeiten')}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(false, true);
        if (e.key === 'Escape') finish(true, true);
      }}
    />
  );
}
