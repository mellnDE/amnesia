import { isolateHistory } from '@codemirror/commands';
import { Annotation, EditorState, StateEffect, Transaction, type Extension } from '@codemirror/state';
import { EditorView, WidgetType, runScopeHandlers } from '@codemirror/view';
import { TABLE_COL_MAX, TABLE_COL_MIN, tableKey, t, tx } from '@vault/shared';
import { renderOnce, tableLinkClick, type BlockWidgetOptions } from './blocks.js';
import * as M from './table-model.js';

/**
 * The live preview's table (2.24): stays rendered, its cells are edited in place like in Obsidian. A cell being edited
 * shows its Markdown (contenteditable, plain text); every key writes the cell back into the note's source as a
 * CodeMirror change (userEvent `input.table`), so undo/redo, history and collaboration see ordinary text edits – the
 * source is the truth, the widget only follows it (`updateDOM` patches the cells that changed).
 */

/** Marks a change made by the table widget (no "edit as Markdown" switch, see blocks.ts). */
export const tableEdit = Annotation.define<boolean>();

/** Shows the table starting at the given position as Markdown until the cursor leaves it (null: none). */
export const editTableSource = StateEffect.define<number | null>();

export const TABLE_EVENT = 'input.table';

/**
 * The undo group of a table change: one per cell edit (from entering a cell until it is left), a new one for every
 * structural change (rows, columns, alignment, a pasted grid). See tableUndoGroups.
 */
export const tableUndoGroup = Annotation.define<number>();
let undoGroups = 0;

/** Hooks into an undo manager that merges changes close in time (Y.UndoManager). */
export interface UndoGroupHooks {
  /** Ends the current undo step: the next change starts a new one (undoManager.stopCapturing). */
  stop(): void;
  /** Lets the next change join the current step however long the pause was (only while a step is being captured). */
  hold(): void;
  /**
   * Editors sharing one undo manager (a split view of the same note) pass the same scope, e.g. the manager: the group
   * of the last change is kept per scope, not per editor – a cell edited in one view and typing in the other within
   * 500 ms stay two steps (EV-05).
   */
  scope?: object;
  /**
   * An automatic change following the user's edit (the table of contents updated a moment later): it joins the step
   * being captured and leaves the grouping alone – a pause in a cell does not split the cell's step (EV-06).
   */
  follows?(tr: Transaction): boolean;
}

/** The group of the last user change per scope (UndoGroupHooks.scope). */
const lastGroups = new WeakMap<object, { last: number | null }>();

/**
 * Undo steps of table edits (bugfix after 2.25): every cell edit is one step of its own – not merged with the typing
 * before or after it (Y.UndoManager merges changes within 500 ms) and not split by pauses while typing in the cell.
 * Without hooks only the boundaries are set (CodeMirror's own history, `isolateHistory`). Changes without a user
 * event (remote updates, undo/redo itself) leave the grouping alone.
 */
export function tableUndoGroups(hooks?: UndoGroupHooks): Extension {
  const scope = hooks?.scope;
  let own: { last: number | null } = { last: null };
  if (scope) {
    const shared = lastGroups.get(scope);
    if (shared) own = shared;
    else lastGroups.set(scope, own);
  }
  const box = own;
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.annotation(Transaction.userEvent) === undefined) return tr;
    if (hooks?.follows?.(tr)) {
      if (box.last !== null) hooks.hold();
      return tr;
    }
    const group = tr.annotation(tableUndoGroup) ?? null;
    const changed = group !== box.last;
    box.last = group;
    if (!changed) {
      if (group !== null) hooks?.hold();
      return tr;
    }
    if (hooks) {
      hooks.stop();
      return tr;
    }
    return [tr, { annotations: isolateHistory.of('before') }];
  });
}

/** An entry of the table's context menu (the host's menu renders it; same shape as the app's MenuEntry). */
export type TableMenuEntry =
  | { label: string; onClick?: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; items?: TableMenuEntry[] }
  | 'separator';

type Caret = 'start' | 'end' | 'all' | number | { x: number; y: number };

const tables = new WeakMap<HTMLElement, TableView>();

/** The cells of a rendered table (header row first). */
function renderedCells(html: string): string[][] {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const table = tpl.content.querySelector('table');
  return table ? [...table.rows].map((tr) => [...tr.cells].map((c) => c.innerHTML)) : [];
}

/**
 * The hint line below the table being edited (R2-U08): the keys on a desktop, the long press on touch. CSS shows it
 * only while a cell is active (`.has-active`) and picks one of the two lines (`hover: none`).
 */
function tableHint(): HTMLElement {
  const hint = document.createElement('div');
  hint.className = 'cm-table-hint';
  hint.setAttribute('aria-hidden', 'true');
  const kbd = (k: string) => {
    const el = document.createElement('kbd');
    el.textContent = k;
    return el;
  };
  const desk = document.createElement('span');
  desk.className = 'cm-table-hint-desk';
  desk.append(
    kbd('Tab'), ` ${t('nächste Zelle')} · `,
    kbd('Shift'), '+', kbd('Tab'), ` ${t('vorige')} · `,
    kbd('Enter'), ` ${t('Zelle darunter, am Ende neue Zeile')} · ${t('Rechtsklick: Zeilen und Spalten')}`,
  );
  const touch = document.createElement('span');
  touch.className = 'cm-table-hint-touch';
  touch.textContent = t('Lang drücken: Zeilen und Spalten');
  hint.append(desk, touch);
  return hint;
}

const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
    readonly render: (md: string) => string,
    readonly opts: BlockWidgetOptions,
    /** Counts live-preview refreshes: links and images in the table resolve anew (files created, images loaded). */
    readonly version = 0,
  ) {
    super();
  }
  /** The table's HTML (rendered once per refresh). */
  html(): string {
    return renderOnce(this.render, this.source, this.version, (h) => h.replace(/>\s+</g, '><'));
  }
  /** One cell's HTML (rendered once per refresh). */
  cellHtml(md: string): string {
    if (!md.trim()) return '';
    // Trailing line break: never the key of a whole table's source (those end at their last row).
    return renderOnce(this.render, `| ${md} |\n| --- |\n`, this.version, (h) => renderedCells(h)[0]?.[0] ?? escapeHtml(md));
  }
  eq(other: TableWidget) {
    // No position in here: the DOM finds its place itself (posAtDOM). After a refresh the DOM is only rebuilt when the
    // table really looks different (a link resolved, an image loaded) – not on every tree update.
    return other.source === this.source && (other.version === this.version || other.html() === this.html());
  }
  toDOM(view: EditorView) {
    return new TableView(view, this).dom;
  }
  /** Another source or refresh: the cells that changed are patched, the cell being edited keeps its DOM and caret. */
  updateDOM(dom: HTMLElement, view: EditorView) {
    const tv = tables.get(dom);
    if (!tv || tv.view !== view) return false;
    tv.sync(this);
    return true;
  }
  destroy(dom: HTMLElement) {
    tables.get(dom)?.destroy();
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    let lines = 1;
    for (let i = this.source.indexOf('\n'); i >= 0; i = this.source.indexOf('\n', i + 1)) lines++;
    return 24 + 34 * Math.max(1, lines - 1);
  }
}

/** The table view of a rendered table at `from` in the view, if it is drawn. */
export function tableViewAt(view: EditorView, from: number): TableView | null {
  for (const el of view.contentDOM.querySelectorAll<HTMLElement>('.cm-table-widget')) {
    const tv = tables.get(el);
    if (tv && tv.pos() === from) return tv;
  }
  return null;
}

/** Focuses a cell of the rendered table at `from` (row -1: the last row, col -1: the last column). */
export function focusTableCell(view: EditorView, from: number, row: number, col: number, caret: Caret = 'end'): boolean {
  const tv = tableViewAt(view, from);
  if (!tv || !tv.editable()) return false;
  tv.focusCell(row < 0 ? tv.rows.length - 1 : row, col < 0 ? tv.model.cols - 1 : col, caret);
  return true;
}

/** Column of a rendered table under the x coordinate (for arrow keys from the line above/below). */
export function tableColumnAt(view: EditorView, from: number, row: number, x: number): number {
  const tv = tableViewAt(view, from);
  if (!tv) return 0;
  const cells = tv.cells[row < 0 ? tv.rows.length - 1 : row] ?? [];
  for (let c = 0; c < cells.length; c++) {
    const r = (cells[c].parentElement as HTMLElement).getBoundingClientRect();
    if (x < r.right) return c;
  }
  return Math.max(0, cells.length - 1);
}

function caretOffset(el: HTMLElement): number | null {
  const sel = el.ownerDocument.getSelection();
  if (!sel || !sel.rangeCount || !sel.focusNode || !el.contains(sel.focusNode)) return null;
  const r = el.ownerDocument.createRange();
  r.selectNodeContents(el);
  r.setEnd(sel.focusNode, sel.focusOffset);
  return r.toString().length;
}

function setCaret(el: HTMLElement, caret: Caret) {
  const doc = el.ownerDocument;
  const sel = doc.getSelection();
  if (!sel) return;
  const range = doc.createRange();
  const len = (el.textContent ?? '').length;
  let offset = caret === 'start' ? 0 : caret === 'end' || caret === 'all' ? len : typeof caret === 'number' ? Math.min(caret, len) : len;
  if (typeof caret === 'object') {
    // A click: the caret where the pointer is (the cell shows its Markdown now, so roughly there).
    const d = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null };
    const p = d.caretPositionFromPoint?.(caret.x, caret.y);
    const r = p ? null : d.caretRangeFromPoint?.(caret.x, caret.y);
    const node = p?.offsetNode ?? r?.startContainer;
    if (node && el.contains(node)) {
      range.setStart(node, p?.offset ?? r!.startOffset);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
  }
  if (caret === 'all') range.selectNodeContents(el);
  else {
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    if (!node) range.setStart(el, 0);
    else {
      for (;;) {
        const n = (node as Text).length;
        const next = walker.nextNode();
        if (offset <= n || !next) {
          range.setStart(node, Math.min(offset, n));
          break;
        }
        offset -= n;
        node = next;
      }
    }
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
}

/** The DOM and editing state of one rendered table. */
class TableView {
  readonly dom: HTMLElement;
  private readonly scroll: HTMLElement;
  private table: HTMLTableElement;
  model: M.ParsedTable;
  /** Cell Markdown per row (header first), as shown. */
  rows: string[][] = [];
  /** The `.cm-table-cell` elements per row. */
  cells: HTMLElement[][] = [];
  active: { r: number; c: number } | null = null;
  /** Undo group of the cell being edited (tableUndoGroup). */
  private group = 0;
  /** Rebuilding: the focus leaving a removed cell is no deactivation. */
  private quiet = false;
  private lastFrom = -1;
  /**
   * The table as this view last wrote it (2.25.1). A long note is parsed in steps: typing fast under load, the next key
   * came before the editor had scanned the table again, and the cell was written with the offsets of the old source –
   * pieces of every earlier state stayed in the cell, or the next cell was swallowed (pack2240-table in the full run).
   */
  private written: { source: string; model: M.ParsedTable } | null = null;
  /** The table's key for its column widths (tableKey of the shown header, 2.32). */
  private widthKey = '';
  private unsubWidths: (() => void) | null = null;
  /** A column being dragged: its width is shown live and stored on release. */
  private resizing = false;

  constructor(
    readonly view: EditorView,
    public widget: TableWidget,
  ) {
    const dom = (this.dom = document.createElement('div'));
    dom.className = 'cm-table-widget';
    dom.contentEditable = 'false';
    dom.title = t('Klicken zum Bearbeiten');
    const wrap = document.createElement('div');
    wrap.className = 'cm-table-wrap';
    this.scroll = document.createElement('div');
    this.scroll.className = 'cm-table-scroll';
    this.table = document.createElement('table');
    this.scroll.appendChild(this.table);
    const addCol = this.button('cm-table-add-col', '+', t('Spalte hinzufügen'));
    const addRow = this.button('cm-table-add-row', '+', t('Zeile hinzufügen'));
    wrap.append(this.scroll, addCol, addRow);
    dom.append(wrap, tableHint());
    this.model = M.parseTable(widget.source);
    this.build(this.model, M.tableRows(this.model));
    tables.set(dom, this);
    this.lastFrom = widget.from;
    this.unsubWidths = widget.opts.tableWidths?.subscribe(() => this.applyWidths()) ?? null;

    dom.addEventListener('mousedown', (e) => this.onMouseDown(e));
    dom.addEventListener('click', (e) => this.onClick(e));
    dom.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    dom.addEventListener('keydown', (e) => this.onKey(e));
    dom.addEventListener('input', () => this.onInput());
    dom.addEventListener('beforeinput', (e) => this.onBeforeInput(e as InputEvent));
    dom.addEventListener('paste', (e) => this.onPaste(e));
    dom.addEventListener('focusout', (e) => {
      if (this.quiet || !this.active) return;
      const el = this.cells[this.active.r]?.[this.active.c];
      if (e.target === el) this.deactivate();
    });
  }

  private button(cls: string, text: string, label: string): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = text;
    b.title = label;
    b.setAttribute('aria-label', label);
    b.tabIndex = -1;
    return b;
  }

  /** Writable now (not a read-only note, not a reader). */
  editable(): boolean {
    return !this.view.state.readOnly && this.view.state.facet(EditorView.editable);
  }

  /** Where the table starts in the document (-1: not in the view any more). */
  pos(): number {
    if (!this.dom.isConnected) return -1;
    try {
      return (this.lastFrom = this.view.posAtDOM(this.dom));
    } catch {
      return -1;
    }
  }

  /** (Re)creates the rows – the cells from the whole table's HTML (one render instead of one per cell). */
  private build(model: M.ParsedTable, rows: string[][]) {
    this.model = model;
    this.rows = rows;
    const whole = renderedCells(this.widget.html());
    const useWhole = whole.length === rows.length && whole.every((r) => r.length >= model.cols);
    const table = document.createElement('table');
    const head = table.createTHead();
    const body = table.createTBody();
    this.cells = rows.map((row, r) => {
      const tr = (r === 0 ? head : body).insertRow();
      return row.map((md, c) => {
        const td = document.createElement(r === 0 ? 'th' : 'td');
        const align = model.aligns[c];
        if (align) td.style.textAlign = align;
        const cell = document.createElement('div');
        cell.className = 'cm-table-cell';
        cell.innerHTML = useWhole ? whole[r][c] : this.widget.cellHtml(md);
        td.appendChild(cell);
        if (c === 0) td.appendChild(this.button('cm-table-row-handle', '', t('Zeile')));
        if (r === 0) td.appendChild(this.button('cm-table-col-handle', '', t('Spalte')));
        if (r === 0 && this.widget.opts.tableWidths) td.appendChild(this.resizeGrip(c));
        tr.appendChild(td);
        return cell;
      });
    });
    this.table.replaceWith(table);
    this.table = table;
    this.refreshWidths();
  }

  /* ---------------- column widths (2.32) ---------------- */

  /** The grip at the right edge of a header cell: drag to size the column, double click for automatic again. */
  private resizeGrip(c: number): HTMLElement {
    const grip = document.createElement('span');
    grip.className = 'cm-table-col-resize';
    grip.setAttribute('role', 'separator');
    grip.setAttribute('aria-orientation', 'vertical');
    grip.setAttribute('aria-label', t('Spaltenbreite ändern'));
    grip.title = t('Ziehen: Spaltenbreite · Doppelklick: automatisch');
    // Never a cell click: the grip only sizes.
    for (const type of ['mousedown', 'click', 'contextmenu'] as const) grip.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    grip.addEventListener('pointerdown', (e) => this.startResize(e, grip));
    grip.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.storeWidth(this.colOf(grip), null);
    });
    void c;
    return grip;
  }

  private colOf(grip: HTMLElement): number {
    return (grip.parentElement as HTMLTableCellElement).cellIndex;
  }

  /** The stored widths of this table (null: every column automatic). */
  private currentWidths(): (number | null)[] | null {
    return this.widthKey ? (this.widget.opts.tableWidths?.get(this.widthKey) ?? null) : null;
  }

  /** The key from the header as shown; a header cell being edited keeps the last key (it shows Markdown). */
  private refreshWidths() {
    if (!this.widget.opts.tableWidths) return;
    if (!(this.active && this.active.r === 0)) this.widthKey = tableKey((this.cells[0] ?? []).map((el) => el.textContent ?? ''));
    this.applyWidths();
  }

  /** Sizes the columns: a stored width fixes the column (text wraps inside), the others size themselves. */
  private applyWidths() {
    if (this.resizing) return;
    const widths = this.currentWidths();
    for (let c = 0; c < this.model.cols; c++) this.setColWidth(c, widths?.[c] ?? null);
  }

  private setColWidth(c: number, px: number | null) {
    const v = px ? `${px}px` : '';
    for (const row of this.cells) {
      const td = row[c]?.parentElement as HTMLElement | undefined;
      if (!td) continue;
      if (td.style.width === v) continue;
      td.style.width = v;
      td.style.minWidth = v;
      td.style.maxWidth = v;
      td.classList.toggle('has-width', !!px);
    }
  }

  private storeWidth(c: number, px: number | null) {
    const store = this.widget.opts.tableWidths;
    if (!store || !this.widthKey) return;
    const widths = [...(this.currentWidths() ?? [])];
    while (widths.length < this.model.cols) widths.push(null);
    widths.length = this.model.cols;
    widths[c] = px;
    store.set(this.widthKey, widths.some((w) => w !== null) ? widths : null);
    this.applyWidths();
  }

  private startResize(e: PointerEvent, grip: HTMLElement) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const c = this.colOf(grip);
    const th = grip.parentElement as HTMLElement;
    const start = th.getBoundingClientRect().width;
    const x0 = e.clientX;
    let width = Math.round(start);
    let moved = false;
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic events in tests */
    }
    this.resizing = true;
    this.dom.classList.add('is-resizing');
    const move = (ev: PointerEvent) => {
      const next = Math.round(Math.min(TABLE_COL_MAX, Math.max(TABLE_COL_MIN, start + ev.clientX - x0)));
      if (!moved && Math.abs(ev.clientX - x0) < 2) return;
      moved = true;
      width = next;
      this.setColWidth(c, width);
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      this.resizing = false;
      this.dom.classList.remove('is-resizing');
      if (moved) this.storeWidth(c, width);
      else this.applyWidths();
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }

  /** Follows a new source: changed cells are re-rendered; a new shape rebuilds the rows (the edited cell stays focused). */
  sync(w: TableWidget) {
    const refreshed = w.version !== this.widget.version;
    this.widget = w;
    const model = M.parseTable(w.source);
    const rows = M.tableRows(model);
    if (rows.length !== this.rows.length || model.cols !== this.model.cols) {
      const a = this.active;
      const focused = !!a && this.dom.ownerDocument.activeElement === this.cells[a.r]?.[a.c];
      const caret = a ? caretOffset(this.cells[a.r][a.c]) : null;
      this.quiet = true;
      this.active = null;
      try {
        this.build(model, rows);
      } finally {
        this.quiet = false;
      }
      if (a && focused) this.focusCell(Math.min(a.r, rows.length - 1), Math.min(a.c, model.cols - 1), caret ?? 'end');
      return;
    }
    const whole = refreshed ? renderedCells(w.html()) : [];
    rows.forEach((row, r) =>
      row.forEach((md, c) => {
        const el = this.cells[r][c];
        if (this.active && this.active.r === r && this.active.c === c) {
          // The cell being edited: only when the text really differs (undo, a collaborator) – never while typing.
          const shown = (el.textContent ?? '').replace(/\r?\n/g, ' ').trim();
          if (shown !== M.unescapeCell(md)) {
            const caret = caretOffset(el);
            el.textContent = M.unescapeCell(md);
            if (this.dom.ownerDocument.activeElement === el) setCaret(el, caret ?? 'end');
          }
          return;
        }
        if (md !== this.rows[r][c] || refreshed) {
          const html = whole[r]?.[c] ?? w.cellHtml(md);
          if (el.innerHTML !== html) el.innerHTML = html;
        }
      }),
    );
    if (model.aligns.some((a, i) => a !== this.model.aligns[i]))
      this.cells.forEach((row) => row.forEach((el, c) => ((el.parentElement as HTMLElement).style.textAlign = model.aligns[c] ?? '')));
    this.model = model;
    this.rows = rows;
    this.refreshWidths();
  }

  destroy() {
    this.unsubWidths?.();
    this.unsubWidths = null;
    const a = this.active;
    tables.delete(this.dom);
    if (!a || this.dom.ownerDocument.activeElement !== this.cells[a.r]?.[a.c]) return;
    // CodeMirror drew the table anew (rare – normally updateDOM): the cell keeps the focus in the new DOM.
    const caret = caretOffset(this.cells[a.r][a.c]);
    const view = this.view;
    const near = this.lastFrom;
    queueMicrotask(() => {
      let best: TableView | null = null;
      for (const el of view.contentDOM.querySelectorAll<HTMLElement>('.cm-table-widget')) {
        const tv = tables.get(el);
        if (tv && (!best || Math.abs(tv.pos() - near) < Math.abs(best.pos() - near))) best = tv;
      }
      if (best && !best.active) best.focusCell(Math.min(a.r, best.rows.length - 1), Math.min(a.c, best.model.cols - 1), caret ?? 'end');
    });
  }

  /** Row and column of a cell element. */
  private where(el: Element | null): { r: number; c: number } | null {
    const td = el?.closest('th, td') as HTMLTableCellElement | null;
    if (!td || !this.table.contains(td)) return null;
    const tr = td.parentElement as HTMLTableRowElement;
    return { r: tr.rowIndex, c: td.cellIndex };
  }

  /** Makes a cell editable (its Markdown as plain text) and focuses it. */
  focusCell(r: number, c: number, caret: Caret = 'end') {
    r = Math.max(0, Math.min(r, this.cells.length - 1));
    c = Math.max(0, Math.min(c, this.model.cols - 1));
    const el = this.cells[r]?.[c];
    if (!el || !this.editable()) return;
    if (this.active && (this.active.r !== r || this.active.c !== c)) this.deactivate();
    if (!this.active) {
      this.active = { r, c };
      this.group = ++undoGroups;
      el.textContent = M.unescapeCell(this.rows[r][c]);
      try {
        el.contentEditable = 'plaintext-only';
      } catch {
        /* older engines */
      }
      if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
      el.spellcheck = true;
      const td = el.parentElement as HTMLElement;
      td.classList.add('is-active');
      td.parentElement!.classList.add('is-active-row');
      this.cells[0][c]?.parentElement?.classList.add('is-active-col');
      this.dom.classList.add('has-active');
    }
    el.focus({ preventScroll: true });
    (el.parentElement as HTMLElement).scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    setCaret(el, caret);
    this.pos();
  }

  /** The edited cell shows its rendered Markdown again. */
  deactivate() {
    const a = this.active;
    if (!a) return;
    this.active = null;
    const el = this.cells[a.r]?.[a.c];
    this.dom.classList.remove('has-active');
    if (!el) return;
    el.removeAttribute('contenteditable');
    el.innerHTML = this.widget.cellHtml(this.rows[a.r][a.c]);
    const td = el.parentElement as HTMLElement;
    td.classList.remove('is-active');
    td.parentElement?.classList.remove('is-active-row');
    this.cells[0][a.c]?.parentElement?.classList.remove('is-active-col');
  }

  /**
   * Writes changes (relative to the table's source) into the document; `after`: the cell to focus then (the table may
   * have been drawn anew).
   */
  apply(changes: M.TableChange[], after?: [number, number, Caret], base?: string) {
    const from = this.pos();
    this.written = null;
    if (from < 0 || !this.editable()) return;
    if (changes.length) {
      // The editor's cursor goes to the table first: undo restores the selection from before a change and scrolls to
      // it – back to the table, not to wherever the cursor was before the table was clicked (bugfix after 2.25).
      // On the blank line above the table where there is one: the table's start is the edge of the hidden source, and
      // typing there after an undo went partly below the table and partly to the note's end (EV-01).
      const at = this.caretSpot(from);
      const sel = this.view.state.selection;
      if (sel.ranges.length > 1 || sel.main.anchor !== at || sel.main.head !== at) this.view.dispatch({ selection: { anchor: at } });
      this.view.dispatch({
        changes: changes.map((ch) => ({ from: from + ch.from, to: from + ch.to, insert: ch.insert })),
        selection: { anchor: at },
        userEvent: TABLE_EVENT,
        // Typing in a cell: the cell's group; a structural change (it moves the focus on): a step of its own.
        annotations: [tableEdit.of(true), tableUndoGroup.of(after ? ++undoGroups : this.group)],
      });
      // Typing in a cell: the next key works on this source, also before the editor hands over a new one.
      if (base !== undefined && !after) {
        let source = base;
        for (const ch of [...changes].sort((x, y) => y.from - x.from)) source = source.slice(0, ch.from) + ch.insert + source.slice(ch.to);
        this.written = { source, model: M.parseTable(source) };
      }
    }
    if (!after) return;
    const tv = this.dom.isConnected && tables.get(this.dom) === this ? this : tableViewAt(this.view, from);
    tv?.focusCell(...after);
  }

  /**
   * The editor's cursor while the table is edited: a blank line right above it, else the table's start. Not a line with
   * text: the live preview shows the Markdown of the cursor's line (a link's address, a heading's "#") – the text above
   * the table would shift while typing in a cell. Not the line below: text typed right under a table joins it.
   */
  private caretSpot(from: number): number {
    if (from <= 0) return from;
    const line = this.view.state.doc.lineAt(from - 1);
    return line.text.trim() ? from : line.to;
  }

  /** Leaves the table: the editor's cursor before (dir -1) or after (1) it – on a new line at the note's edges. */
  exit(dir: -1 | 1) {
    const from = this.pos();
    if (from < 0) return;
    this.deactivate();
    const to = from + this.widget.source.length;
    const { view } = this;
    if (dir < 0) {
      if (from > 0) view.dispatch({ selection: { anchor: from - 1 }, scrollIntoView: true, userEvent: 'select' });
      else view.dispatch({ changes: { from: 0, insert: '\n' }, selection: { anchor: 0 }, scrollIntoView: true, userEvent: TABLE_EVENT, annotations: tableEdit.of(true) });
    } else if (to < view.state.doc.length) view.dispatch({ selection: { anchor: to + 1 }, scrollIntoView: true, userEvent: 'select' });
    else view.dispatch({ changes: { from: to, insert: '\n' }, selection: { anchor: to + 1 }, scrollIntoView: true, userEvent: TABLE_EVENT, annotations: tableEdit.of(true) });
    view.focus();
  }

  /** Shows this table as Markdown until the cursor leaves it. */
  editSource() {
    const from = this.pos();
    if (from < 0) return;
    this.deactivate();
    this.view.dispatch({ effects: editTableSource.of(from), selection: { anchor: from + this.model.lines[0].to }, scrollIntoView: true });
    this.view.focus();
  }

  private addRow(col: number) {
    const rows = M.rowCount(this.model);
    this.apply(M.insertRowChanges(this.model, rows), [rows, col, 'end']);
  }

  private onMouseDown(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest('button')) {
      // Buttons act on click; the focus stays where it is.
      e.preventDefault();
      return;
    }
    const at = this.where(target);
    if (!at) {
      e.preventDefault();
      return;
    }
    if (this.active && this.active.r === at.r && this.active.c === at.c) return; // the caret goes where clicked
    if (!this.editable()) return; // read-only: select text, follow links
    if (e.button === 0 && target.closest('a')) return; // a link opens (click)
    if (e.button !== 0 && e.button !== 2) return;
    e.preventDefault();
    this.focusCell(at.r, at.c, e.button === 0 ? { x: e.clientX, y: e.clientY } : 'end');
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    const button = target.closest('button');
    if (button) {
      e.preventDefault();
      if (!this.editable()) return;
      const a = this.active;
      if (button.classList.contains('cm-table-add-row')) this.addRow(a?.c ?? 0);
      else if (button.classList.contains('cm-table-add-col')) this.apply(M.insertColumnChanges(this.model, this.model.cols), [a?.r ?? 0, this.model.cols, 'end']);
      else {
        const at = this.where(button);
        if (!at) return;
        const r = button.classList.contains('cm-table-col-handle') ? (a?.r ?? 0) : at.r;
        const c = button.classList.contains('cm-table-row-handle') ? (a?.c ?? 0) : at.c;
        const rect = button.getBoundingClientRect();
        this.openMenu({ clientX: rect.left, clientY: rect.bottom }, r, c, button.classList.contains('cm-table-row-handle') ? 'row' : 'col');
      }
      return;
    }
    const at = this.where(target);
    if (at && this.active && this.active.r === at.r && this.active.c === at.c) return;
    void tableLinkClick(e, this.widget.opts);
  }

  private onContextMenu(e: MouseEvent) {
    const at = this.where(e.target as HTMLElement);
    if (!at || !this.editable() || !this.widget.opts.openMenu) return;
    e.preventDefault();
    e.stopPropagation();
    if (!this.active || this.active.r !== at.r || this.active.c !== at.c) this.focusCell(at.r, at.c, 'end');
    this.openMenu(e, at.r, at.c);
  }

  /** The table menu for cell (r, c): rows, columns, alignment, Markdown. `only`: a handle's menu (rows or columns). */
  private openMenu(e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, r: number, c: number, only?: 'row' | 'col') {
    const open = this.widget.opts.openMenu;
    if (!open) return;
    const m = this.model;
    const cols = m.cols;
    const align = m.aligns[c];
    const setAlign = (a: M.Align) => () => this.apply(M.alignChanges(this.model, c, align === a ? null : a), [r, c, 'end']);
    const rowItems: TableMenuEntry[] = [
      { label: t('Zeile oberhalb einfügen'), disabled: r === 0, onClick: () => this.apply(M.insertRowChanges(this.model, r), [r, c, 'end']) },
      { label: t('Zeile unterhalb einfügen'), onClick: () => this.apply(M.insertRowChanges(this.model, r + 1), [r + 1, c, 'end']) },
    ];
    const colItems: TableMenuEntry[] = [
      { label: t('Spalte links einfügen'), onClick: () => this.apply(M.insertColumnChanges(this.model, c), [r, c, 'end']) },
      { label: t('Spalte rechts einfügen'), onClick: () => this.apply(M.insertColumnChanges(this.model, c + 1), [r, c + 1, 'end']) },
    ];
    const delRow: TableMenuEntry = { label: tx('Tabelle', 'Zeile löschen'), danger: true, disabled: r === 0, onClick: () => this.apply(M.deleteRowChanges(this.model, r), [Math.min(r, M.rowCount(this.model) - 2), c, 'end']) };
    const delCol: TableMenuEntry = { label: t('Spalte löschen'), danger: true, disabled: cols <= 1, onClick: () => this.apply(M.deleteColumnChanges(this.model, c), [r, Math.min(c, cols - 2), 'end']) };
    const alignItems: TableMenuEntry = {
      label: t('Ausrichten'),
      items: [
        { label: t('Links'), checked: align === 'left', onClick: setAlign('left') },
        { label: t('Zentriert'), checked: align === 'center', onClick: setAlign('center') },
        { label: t('Rechts'), checked: align === 'right', onClick: setAlign('right') },
      ],
    };
    const items: TableMenuEntry[] =
      only === 'row'
        ? [...rowItems, 'separator', delRow]
        : only === 'col'
          ? [...colItems, 'separator', delCol, 'separator', alignItems]
          : [...rowItems, ...colItems, 'separator', delRow, delCol, 'separator', alignItems, 'separator', { label: t('Tabelle als Markdown bearbeiten'), onClick: () => this.editSource() }];
    open(e, items);
  }

  private onInput() {
    const a = this.active;
    if (!a) return;
    if (!this.editable()) return void this.deactivate();
    const el = this.cells[a.r][a.c];
    const from = this.pos();
    if (from < 0) return;
    const base = this.base(from);
    this.apply(M.setCellChanges(base.model, a.r, a.c, el.textContent ?? ''), undefined, base.source);
  }

  /**
   * The source the document has at `from` now, with its model: what this view wrote last when the document still holds
   * exactly that, else the source the editor gave the widget.
   */
  private base(from: number): { source: string; model: M.ParsedTable } {
    const w = this.written;
    if (w && this.view.state.doc.sliceString(from, from + w.source.length) === w.source) return w;
    return { source: this.widget.source, model: this.model };
  }

  /** Cells copied from a spreadsheet fill the table from the edited cell on (rows and columns added as needed). */
  private onPaste(e: ClipboardEvent) {
    const a = this.active;
    const data = e.clipboardData;
    if (!a || !data || !this.editable()) return;
    const text = data.getData('text/plain');
    // A grid: tabs between cells, or rows of a copied table (a single column copies as lines plus an HTML table).
    const grid = M.parseGrid(text);
    if (!grid || !(text.includes('\t') || /<table[\s>]/i.test(data.getData('text/html')))) return;
    e.preventDefault();
    e.stopPropagation();
    const last = grid[grid.length - 1];
    this.apply(M.pasteGridChanges(this.model, a.r, a.c, grid), [a.r + grid.length - 1, a.c + Math.max(0, last.length - 1), 'end']);
  }

  private onBeforeInput(e: InputEvent) {
    if (!this.active) return;
    // The browser's own undo (Edit menu, context menu, a native app's menu) would only change the cell's DOM: the
    // editor's history decides – like Mod+Z.
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault();
      const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
      const key = new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', shiftKey: e.inputType === 'historyRedo', metaKey: mac, ctrlKey: !mac });
      // CodeMirror's keymap reads the key code for Mod+Shift+letter (the constructor cannot set it).
      Object.defineProperty(key, 'keyCode', { value: 90 });
      this.history(key);
    }
    // A cell is one line: Enter on a phone keyboard (no key event) goes to the next row like Enter.
    else if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      this.down(this.active.r, this.active.c);
    }
  }

  /**
   * Undo/redo through the editor's keymap (CodeMirror history or the Yjs undo manager). The undo manager scrolls to
   * the change's selection (the table's start): the cell being edited is brought back into view afterwards (after
   * CodeMirror's scroll in the same frame) – in a long table it would be out of sight.
   */
  private history(e: KeyboardEvent) {
    runScopeHandlers(this.view, e, 'editor');
    requestAnimationFrame(() => {
      const a = this.active;
      const td = a && (this.cells[a.r]?.[a.c]?.parentElement as HTMLElement | undefined);
      if (td?.isConnected) td.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }

  private down(r: number, c: number) {
    if (r + 1 < this.rows.length) this.focusCell(r + 1, c, 'end');
    else this.addRow(c);
  }

  private onKey(e: KeyboardEvent) {
    const a = this.active;
    if (!a || e.isComposing || e.keyCode === 229) return;
    const el = this.cells[a.r][a.c];
    if (e.target !== el) return;
    const { r, c } = a;
    const last = this.rows.length - 1;
    const cols = this.model.cols;
    const mod = e.metaKey || e.ctrlKey;
    const stop = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const key = e.key;
    if (mod && !e.altKey && /^[zy]$/i.test(key)) {
      stop();
      this.history(e);
      return;
    }
    if (mod && !e.altKey && !e.shiftKey && (key === 'a' || key === 'A')) {
      // Select all = the cell's text (the browser would select the whole editor, the outer editing host).
      stop();
      setCaret(el, 'all');
      return;
    }
    if (key === 'Tab' && !mod && !e.altKey) {
      stop();
      if (e.shiftKey) {
        if (c > 0) this.focusCell(r, c - 1, 'end');
        else if (r > 0) this.focusCell(r - 1, cols - 1, 'end');
      } else if (c + 1 < cols) this.focusCell(r, c + 1, 'end');
      else if (r < last) this.focusCell(r + 1, 0, 'end');
      else this.addRow(0);
      return;
    }
    if (key === 'Enter' && !mod && !e.altKey) {
      stop();
      if (e.shiftKey) this.focusCell(Math.max(0, r - 1), c, 'end');
      else this.down(r, c);
      return;
    }
    if (key === 'Escape') {
      stop();
      this.exit(1);
      return;
    }
    if (mod || e.altKey || e.shiftKey) return;
    const sel = el.ownerDocument.getSelection();
    const collapsed = !sel || sel.isCollapsed;
    const off = caretOffset(el);
    const len = (el.textContent ?? '').length;
    if (key === 'ArrowUp') {
      stop();
      if (r === 0) this.exit(-1);
      else this.focusCell(r - 1, c, 'end');
    } else if (key === 'ArrowDown') {
      stop();
      if (r === last) this.exit(1);
      else this.focusCell(r + 1, c, 'end');
    } else if (key === 'ArrowLeft' && collapsed && off === 0) {
      stop();
      if (c > 0) this.focusCell(r, c - 1, 'end');
      else if (r > 0) this.focusCell(r - 1, cols - 1, 'end');
      else this.exit(-1);
    } else if (key === 'ArrowRight' && collapsed && off === len) {
      stop();
      if (c + 1 < cols) this.focusCell(r, c + 1, 'start');
      else if (r < last) this.focusCell(r + 1, 0, 'start');
      else this.exit(1);
    }
  }
}
