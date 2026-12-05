/**
 * Markdown tables as data for the editable table widget (2.24): parse a table's source into lines and cells (with
 * their offsets), and turn edits (a cell's text, rows, columns, alignment) into minimal changes of that source. The
 * source stays the truth – every edit is a CodeMirror change, so undo/redo and collaboration see ordinary text edits.
 * All offsets are relative to the start of the table's source.
 */

export type Align = 'left' | 'center' | 'right' | null;

export interface TableCell {
  /** Span between the pipes (or the line's edges), offsets in the line. */
  from: number;
  to: number;
  /** The cell's Markdown, trimmed (pipes still escaped). */
  text: string;
  /** A pipe stands before / after the span. */
  pipeBefore: boolean;
  pipeAfter: boolean;
}

export interface TableLine {
  /** Offsets of the line in the table source (to: before its line break). */
  from: number;
  to: number;
  text: string;
  cells: TableCell[];
}

export interface ParsedTable {
  /** Every line: header, delimiter row, body rows. */
  lines: TableLine[];
  /** Number of columns (the header's cells). */
  cols: number;
  aligns: Align[];
  /** Leading whitespace of the header line (kept on new rows). */
  indent: string;
}

/** A change of the table source. */
export interface TableChange {
  from: number;
  to: number;
  insert: string;
}

/** Splits a table line into cells: unescaped pipes separate them; outer pipes are optional (GFM). */
export function splitRow(line: string): TableCell[] {
  const cells: TableCell[] = [];
  let i = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i++;
  let pipeBefore = false;
  if (line[i] === '|') {
    pipeBefore = true;
    i++;
  }
  let start = i;
  let pipes = pipeBefore ? 1 : 0;
  for (let j = i; j < line.length; j++) {
    // Like markdown-it and lezer: a pipe right after a backslash is part of the cell.
    if (line[j] === '|' && line[j - 1] !== '\\') {
      cells.push({ from: start, to: j, text: line.slice(start, j).trim(), pipeBefore, pipeAfter: true });
      pipes++;
      pipeBefore = true;
      start = j + 1;
    }
  }
  const rest = line.slice(start);
  // After a closing pipe only whitespace: no further cell.
  if (!(pipes > 0 && cells.length > 0 && !rest.trim())) cells.push({ from: start, to: line.length, text: rest.trim(), pipeBefore, pipeAfter: false });
  return cells;
}

/** The alignment a delimiter cell (`:--`, `:-:`, `--:`, `---`) stands for. */
export function alignOf(cell: string): Align {
  const c = cell.trim();
  const left = c.startsWith(':');
  const right = c.endsWith(':') && c.length > 1;
  return left && right ? 'center' : left ? 'left' : right ? 'right' : null;
}

export function delimiterCell(align: Align): string {
  return align === 'center' ? ':---:' : align === 'left' ? ':---' : align === 'right' ? '---:' : '---';
}

export function parseTable(source: string): ParsedTable {
  const lines: TableLine[] = [];
  let pos = 0;
  for (const text of source.split('\n')) {
    lines.push({ from: pos, to: pos + text.length, text, cells: splitRow(text) });
    pos += text.length + 1;
  }
  const cols = Math.max(1, lines[0]?.cells.length ?? 1);
  const delim = lines[1]?.cells ?? [];
  const aligns: Align[] = Array.from({ length: cols }, (_, i) => (delim[i] ? alignOf(delim[i].text) : null));
  return { lines, cols, aligns, indent: /^[ \t]*/.exec(lines[0]?.text ?? '')![0] };
}

/** Rows of the table as cell texts (header first, no delimiter row), padded/cut to the column count. */
export function tableRows(t: ParsedTable): string[][] {
  return t.lines.filter((_, i) => i !== 1).map((l) => Array.from({ length: t.cols }, (_, c) => l.cells[c]?.text ?? ''));
}

/** The line of row `row` (0: header, 1…: body rows). */
export const rowLine = (t: ParsedTable, row: number): TableLine | undefined => t.lines[row === 0 ? 0 : row + 1];

/** Number of rows including the header. */
export const rowCount = (t: ParsedTable) => Math.max(1, t.lines.length - 1);

/** Text typed into a cell → its Markdown: pipes escaped, line breaks as spaces (a cell is one line). */
export function escapeCell(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/(?<!\\)\|/g, '\\|');
}

/** A cell's Markdown → the text shown while it is edited (`\|` as `|`). */
export function unescapeCell(md: string): string {
  return md.replace(/\\\|/g, '|');
}

/** A row in the normalized form `| a | b |`. */
export function formatRow(cells: string[], indent = ''): string {
  return `${indent}| ${cells.join(' | ')} |`;
}

/** Sets the text of one cell (as typed: pipes get escaped). Only that cell's span changes. */
export function setCellChanges(t: ParsedTable, row: number, col: number, text: string): TableChange[] {
  const line = rowLine(t, row);
  if (!line || col < 0) return [];
  const md = escapeCell(text).trim();
  const cell = line.cells[col];
  if (cell) {
    if (cell.text === md) return [];
    const insert = `${cell.pipeBefore ? ' ' : ''}${md}${cell.pipeAfter ? ' ' : ''}`;
    return [{ from: line.from + cell.from, to: line.from + cell.to, insert }];
  }
  // A short row: append the missing cells.
  const end = line.text.trimEnd().length;
  const last = line.cells[line.cells.length - 1];
  const closed = !last || last.pipeAfter;
  const missing = col - line.cells.length;
  const insert = `${closed ? '' : ' |'}${' |'.repeat(missing)} ${md} |`;
  return [{ from: line.from + end, to: line.from + line.text.length, insert }];
}

/** Inserts an empty row so that it becomes row `at` (1: first body row; rowCount: after the last row). */
export function insertRowChanges(t: ParsedTable, at: number): TableChange[] {
  const index = Math.max(2, at + 1);
  const row = formatRow(Array(t.cols).fill(''), t.indent);
  if (index < t.lines.length) return [{ from: t.lines[index].from, to: t.lines[index].from, insert: `${row}\n` }];
  const last = t.lines[t.lines.length - 1];
  return [{ from: last.to, to: last.to, insert: `\n${row}` }];
}

/** Deletes body row `row` (the header stays). */
export function deleteRowChanges(t: ParsedTable, row: number): TableChange[] {
  if (row < 1) return [];
  const index = row + 1;
  const line = t.lines[index];
  if (!line) return [];
  return [{ from: t.lines[index - 1].to, to: line.to, insert: '' }];
}

/** Rewrites every line with `edit` applied to its cells (header, delimiter, body): changes for the lines that differ. */
function rewrite(t: ParsedTable, edit: (cells: string[], line: number) => string[]): TableChange[] {
  const out: TableChange[] = [];
  t.lines.forEach((line, i) => {
    if (i > 1 && !line.text.trim()) return;
    const cells = line.cells.map((c) => c.text);
    while (cells.length < t.cols) cells.push(i === 1 ? delimiterCell(null) : '');
    const text = formatRow(edit(cells, i), t.indent);
    if (text !== line.text) out.push({ from: line.from, to: line.to, insert: text });
  });
  return out;
}

/** Inserts an empty column at index `at` (0: first; cols: after the last). */
export function insertColumnChanges(t: ParsedTable, at: number): TableChange[] {
  const col = Math.max(0, Math.min(at, t.cols));
  return rewrite(t, (cells, i) => [...cells.slice(0, col), i === 1 ? delimiterCell(null) : '', ...cells.slice(col)]);
}

/** Deletes column `col` (the last column stays). */
export function deleteColumnChanges(t: ParsedTable, col: number): TableChange[] {
  if (t.cols <= 1 || col < 0 || col >= t.cols) return [];
  return rewrite(t, (cells) => cells.filter((_, i) => i !== col));
}

/** Sets the alignment of column `col` (only the delimiter row changes). */
export function alignChanges(t: ParsedTable, col: number, align: Align): TableChange[] {
  const line = t.lines[1];
  if (!line || col < 0 || col >= t.cols) return [];
  const cells = Array.from({ length: Math.max(t.cols, line.cells.length) }, (_, i) => line.cells[i]?.text || delimiterCell(null));
  cells[col] = delimiterCell(align);
  const text = formatRow(cells, t.indent);
  return text === line.text ? [] : [{ from: line.from, to: line.to, insert: text }];
}

/** Applies changes (non-overlapping, any order) to a source – for tests and previews. */
export function applyTableChanges(source: string, changes: TableChange[]): string {
  let out = source;
  for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

/**
 * Cells copied from a spreadsheet (Excel, Numbers, Google Sheets: rows by line breaks, cells by tabs; a cell with a
 * line break, tab or quote comes in double quotes with `""` for a quote). Null for text without a tab or line break
 * (one cell: the browser pastes it as typed).
 */
export function parseGrid(text: string): string[][] | null {
  const src = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!/[\t\n]/.test(src)) return null;
  const rows: string[][] = [[]];
  let i = 0;
  while (i <= src.length) {
    let cell = '';
    if (src[i] === '"') {
      // A quoted cell: up to the closing quote that is followed by a tab, a line break or the end.
      let j = i + 1;
      let closed = false;
      while (j < src.length) {
        if (src[j] === '"' && src[j + 1] === '"') {
          cell += '"';
          j += 2;
        } else if (src[j] === '"') {
          closed = j + 1 >= src.length || src[j + 1] === '\t' || src[j + 1] === '\n';
          break;
        } else cell += src[j++];
      }
      if (closed) i = j + 1;
      else {
        // Not a quoted cell after all (a quote at the start of the text): read it plainly.
        cell = '';
        while (i < src.length && src[i] !== '\t' && src[i] !== '\n') cell += src[i++];
      }
    } else while (i < src.length && src[i] !== '\t' && src[i] !== '\n') cell += src[i++];
    rows[rows.length - 1].push(cell);
    if (src[i] === '\n') rows.push([]);
    i++;
  }
  return rows;
}

/**
 * Pastes a grid of cells with its top left at (row, col): cells are overwritten, missing rows and columns are added.
 * Changes only the rows it touches (all rows when columns are added).
 */
export function pasteGridChanges(t: ParsedTable, row: number, col: number, grid: string[][]): TableChange[] {
  if (!grid.length || row < 0 || col < 0) return [];
  const width = Math.max(...grid.map((r) => r.length));
  const cols = Math.max(t.cols, col + width);
  const rows = tableRows(t).map((r) => [...r]);
  const touched = new Set<number>();
  grid.forEach((cells, i) => {
    const r = row + i;
    while (rows.length <= r) rows.push([]);
    cells.forEach((text, j) => (rows[r][col + j] = escapeCell(text).trim()));
    touched.add(r);
  });
  for (const r of rows) while (r.length < cols) r.push('');
  const out: TableChange[] = [];
  const widened = cols > t.cols;
  rows.forEach((cells, r) => {
    const line = rowLine(t, r);
    if (!line) return;
    if (!widened && !touched.has(r)) return;
    const text = formatRow(cells, t.indent);
    if (text !== line.text) out.push({ from: line.from, to: line.to, insert: text });
  });
  if (widened && t.lines[1]) {
    const delim = Array.from({ length: cols }, (_, i) => (i < t.cols ? delimiterCell(t.aligns[i] ?? null) : delimiterCell(null)));
    const text = formatRow(delim, t.indent);
    if (text !== t.lines[1].text) out.push({ from: t.lines[1].from, to: t.lines[1].to, insert: text });
  }
  const existing = rowCount(t);
  if (rows.length > existing) {
    const last = t.lines[t.lines.length - 1];
    out.push({ from: last.to, to: last.to, insert: rows.slice(existing).map((cells) => `\n${formatRow(cells, t.indent)}`).join('') });
  }
  return out;
}
