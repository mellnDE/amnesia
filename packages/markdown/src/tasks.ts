import { TAG_RE, maskLinkTargets } from './links.js';
import { maskComments, maskFences } from './md-links.js';
import { frontmatterLength } from './metadata.js';

/**
 * Tasks of a note (2.19, task overview): list items with a box like Obsidian – `- [ ]`, `* [x]`, `+ [/]`, `1. [-]`,
 * indented, in quotes and callouts. Any character in the box is kept as the status (Obsidian renders every one but a
 * space as checked; the Tasks plugin reads `/` as in progress and `-` as cancelled).
 */
export interface NoteTask {
  /** Line in the whole note (0-based, frontmatter included – like `data-line` of the reading view). */
  line: number;
  /** The character in the box: ' ', 'x', 'X', '/', '-', '>' … */
  status: string;
  /** Text after the box, without the due date marker and a trailing block id. */
  text: string;
  /** Due date `YYYY-MM-DD` from `📅 2026-10-30` (Tasks plugin) or `due:: 2026-10-30` (Dataview), else null. */
  due: string | null;
  /** Tags in the task's text (without `#`), in order, each once. */
  tags: string[];
}

/** Kinds of status: done counts `x`/`X` and cancelled `-` (like the Tasks plugin's `done`); everything else is open. */
export type TaskKind = 'open' | 'progress' | 'done' | 'cancelled';

export function taskKind(status: string): TaskKind {
  if (status === 'x' || status === 'X') return 'done';
  if (status === '-') return 'cancelled';
  if (status === '/') return 'progress';
  return 'open';
}

export const isTaskDone = (status: string) => taskKind(status) === 'done' || taskKind(status) === 'cancelled';

/** The status a click sets: open ones (also in progress and unknown characters) become done, done ones open again. */
export const toggledStatus = (status: string) => (isTaskDone(status) ? ' ' : 'x');

/**
 * Longest line read as a task (UTF-16 units). Longer lines are no task: the overview lists sentences, not pages – and
 * nothing per line can grow beyond this.
 */
export const MAX_TASK_LINE = 8192;

const isBlank = (c: string | undefined) => c === ' ' || c === '\t';

/**
 * The box of a task line, scanned by hand (no regular expression: runs of white space must cost linear time, H-1):
 * white space and quote markers (`>`, callouts), the list marker (`-`, `*`, `+`, `1.`, `1)`), white space, the box
 * with one character, then white space or the end of the line (as GFM wants it). `col` is the status character's
 * offset in the line, `rest` the text after the box.
 */
function taskBox(line: string): { col: number; status: string; rest: string } | null {
  const n = line.length;
  if (n > MAX_TASK_LINE) return null;
  let i = 0;
  while (i < n && (isBlank(line[i]) || line[i] === '>')) i++;
  const c = line[i];
  if (c === '-' || c === '*' || c === '+') i++;
  else {
    const d0 = i;
    while (i < n && i - d0 < 10 && line[i] >= '0' && line[i] <= '9') i++;
    if (i === d0 || i - d0 > 9 || (line[i] !== '.' && line[i] !== ')')) return null;
    i++;
  }
  const w = i;
  while (i < n && isBlank(line[i])) i++;
  if (i === w || line[i] !== '[') return null;
  const status = line[i + 1];
  if (status === undefined || status === ']' || status === '\n' || status === '\r' || line[i + 2] !== ']') return null;
  const after = i + 3;
  if (after < n && !isBlank(line[after])) return null;
  return { col: i + 1, status, rest: line.slice(after) };
}

/** `📅 2026-10-30` (Tasks plugin; also its other calendar signs) or Dataview's `[due:: …]`, `(due:: …)`, `due:: …`. */
// Each starts with a fixed character (no leading white space to try at every position, H-1).
const DUE_EMOJI = /(?:📅|📆|🗓)️?[ \t]*(\d{4}-\d{2}-\d{2})/u;
const DUE_FIELD = /\[[ \t]*due[ \t]*::[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*\]|\([ \t]*due[ \t]*::[ \t]*(\d{4}-\d{2}-\d{2})[ \t]*\)|(?<=^|[ \t])due[ \t]*::[ \t]*(\d{4}-\d{2}-\d{2})/i;

/** `%%…%%` and `<!--…-->` within the line removed (by `indexOf`, linear also for many unclosed openers). */
function stripInlineComments(text: string): string {
  if (!text.includes('%%') && !text.includes('<!--')) return text;
  let out = '';
  let i = 0;
  for (;;) {
    const a = text.indexOf('%%', i);
    const b = text.indexOf('<!--', i);
    const at = a < 0 ? b : b < 0 ? a : Math.min(a, b);
    if (at < 0) break;
    const [open, close] = at === a ? ['%%', '%%'] : ['<!--', '-->'];
    const end = text.indexOf(close, at + open.length);
    if (end < 0) break;
    out += text.slice(i, at) + ' ';
    i = end + close.length;
  }
  return out + text.slice(i);
}

/** A trailing block id (` ^abc-1`) removed; the text is trimmed at the end already. */
function stripBlockId(text: string): string {
  const at = text.lastIndexOf('^');
  if (at <= 0 || !isBlank(text[at - 1]) || at === text.length - 1) return text;
  for (let i = at + 1; i < text.length; i++) if (!/[A-Za-z0-9-]/.test(text[i])) return text;
  return text.slice(0, at).trimEnd();
}

/** Cut out `[from, to)` with the white space before it (one space stays between the parts). */
const cut = (text: string, from: number, to: number) => (text.slice(0, from).trimEnd() + ' ' + text.slice(to).trimStart()).trim();

/** Status, text, due date and tags from the box and the text after it. */
function taskOf(box: { status: string; rest: string }): Omit<NoteTask, 'line'> | null {
  // Comments within the line are not shown (Obsidian hides `%%…%%` and HTML comments).
  let text = stripBlockId(stripInlineComments(box.rest).trimEnd());
  let due: string | null = null;
  // A date that does not exist (2026-02-30) is no due date and stays in the text.
  const e = DUE_EMOJI.exec(text);
  const f = e ? null : DUE_FIELD.exec(text);
  const m = e ?? f;
  const date = m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
  if (m && date && validDate(date)) {
    due = date;
    text = cut(text, m.index, m.index + m[0].length);
  }
  text = text.replace(/[ \t]{2,}/g, ' ').trim();
  if (!text) return null;
  return { status: box.status, text, due, tags: taskTags(text) };
}

/** One line as a task (status, text, due date, tags), or null. `line` is filled in by the caller. */
export function parseTaskLine(line: string): Omit<NoteTask, 'line'> | null {
  const box = taskBox(line);
  return box && taskOf(box);
}

function validDate(d: string): boolean {
  const [y, mo, da] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, da));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === da;
}

/** Tags of a task's text, as the index reads them in notes (not in inline code or link targets). */
function taskTags(text: string): string[] {
  if (!text.includes('#')) return [];
  const masked = maskLinkTargets(text.replace(/`[^`\n]*`/g, (b) => ' '.repeat(b.length)));
  const out = new Set<string>();
  for (const m of masked.matchAll(TAG_RE)) out.add(m[2]);
  return [...out];
}

/** HTML comments blanked out (same length, line breaks kept). */
const maskHtmlComments = (text: string) => (text.includes('<!--') ? text.replace(/<!--[\s\S]*?(?:-->|$)/g, (b) => b.replace(/[^\n]/g, ' ')) : text);

/** Columns of the leading white space (a tab to the next multiple of 4), counted up to 4. */
function indentOf(line: string): number {
  let col = 0;
  for (let i = 0; i < line.length && col < 4; i++) {
    if (line[i] === ' ') col++;
    else if (line[i] === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

/** A list item line (marker after white space and quote markers, then white space or the end). */
function isListItem(line: string): boolean {
  let i = 0;
  while (i < line.length && (isBlank(line[i]) || line[i] === '>')) i++;
  const c = line[i];
  if (c === '-' || c === '*' || c === '+') i++;
  else {
    const d0 = i;
    while (i < line.length && i - d0 < 10 && line[i] >= '0' && line[i] <= '9') i++;
    if (i === d0 || i - d0 > 9 || (line[i] !== '.' && line[i] !== ')')) return false;
    i++;
  }
  return i >= line.length || isBlank(line[i]);
}

/** Tasks with the offset of their status character in their line (shared by the index and `locateTask`). */
function scanTasks(text: string): (NoteTask & { col: number })[] {
  const fm = frontmatterLength(text);
  const fmLines = fm ? text.slice(0, fm).split('\n').length - (text.slice(0, fm).endsWith('\n') ? 1 : 0) : 0;
  const body = fm ? text.slice(fm) : text;
  // Quick out: no box anywhere.
  if (!/\[[^\]\n\r]\]/.test(body)) return [];
  const masked = maskHtmlComments(maskComments(maskFences(body))).split('\n');
  const out: (NoteTask & { col: number })[] = [];
  // Indented code blocks (4 columns after a blank line, outside a list) hold no tasks, like in Obsidian.
  let prevBlank = true;
  let inList = false;
  let inCode = false;
  for (let i = 0; i < masked.length; i++) {
    // Code and comments are blanked out (same length): a box in there is gone; a comment that starts or ends in the
    // line leaves only the text outside it (offsets stay those of the real line).
    const m = masked[i];
    const blank = m.trim() === '';
    const indent = blank ? 0 : indentOf(m);
    if (inCode && (blank || indent >= 4)) {
      prevBlank = blank;
      continue;
    }
    inCode = false;
    if (!blank && indent >= 4 && prevBlank && !inList) {
      inCode = true;
      prevBlank = false;
      continue;
    }
    if (!blank) {
      if (isListItem(m)) inList = true;
      else if (indent < 2 && prevBlank) inList = false;
    }
    prevBlank = blank;
    if (blank || !m.includes('[')) continue;
    const box = taskBox(m);
    const t = box && taskOf(box);
    if (t) out.push({ line: i + fmLines, col: box.col, ...t });
  }
  return out;
}

/** Text with "\n" line breaks (as the index and the editor see it). */
export function extractTasks(text: string): NoteTask[] {
  return scanTasks(text).map(({ col: _col, ...t }) => t);
}

/**
 * Where the box of a task is in the current text, read like the index reads it (not in code, frontmatter or
 * comments): on the line the index named when the task is still there, else on the nearest line with the same task
 * text – below first at the same distance (lines added above it are the common case). Returns the offset of the
 * status character and that character, or null when the task is gone.
 */
export function locateTask(text: string, task: { line: number; text: string }): { offset: number; status: string; line: number } | null {
  let best: (NoteTask & { col: number }) | null = null;
  const dist = (t: NoteTask) => Math.abs(t.line - task.line) * 2 + (t.line < task.line ? 1 : 0);
  for (const t of scanTasks(text)) if (t.text === task.text && (!best || dist(t) < dist(best))) best = t;
  if (!best) return null;
  let start = 0;
  for (let l = 0; l < best.line; l++) start = text.indexOf('\n', start) + 1;
  return { offset: start + best.col, status: best.status, line: best.line };
}
