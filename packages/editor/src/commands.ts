import { EditorSelection, type ChangeSpec } from '@codemirror/state';
import { startCompletion } from '@codemirror/autocomplete';
import { copyLineDown, deleteLine, moveLineDown, moveLineUp } from '@codemirror/commands';
import { foldAll, unfoldAll } from '@codemirror/language';
import { insertNewlineContinueMarkup } from '@codemirror/lang-markdown';
import type { EditorView, KeyBinding } from '@codemirror/view';
import { recolorText, type ColorKind } from './color-model.js';
import { highlightChanges, highlightsInLine, type HighlightChoice } from './highlight-model.js';
import { focusTableCell, tableEdit } from './table-widget.js';

import { t } from '@vault/shared';

/**
 * Formatting / insert commands shared by keyboard shortcuts and the editor context menu.
 * All commands return true when they changed the document (CodeMirror command convention).
 */

/** Wraps every selection in `before`/`after`, or removes the markers when already wrapped (toggle). */
export function toggleWrap(view: EditorView, before: string, after = before): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const tr = state.changeByRange((range) => {
    const inner = state.sliceDoc(range.from, range.to);
    const outerFrom = range.from - before.length;
    const outerTo = range.to + after.length;
    // Selection is surrounded by the markers → unwrap.
    if (outerFrom >= 0 && state.sliceDoc(outerFrom, range.from) === before && state.sliceDoc(range.to, outerTo) === after) {
      return {
        changes: [
          { from: outerFrom, to: range.from },
          { from: range.to, to: outerTo },
        ],
        range: EditorSelection.range(outerFrom, range.to - before.length),
      };
    }
    // Selection includes the markers → unwrap.
    if (inner.length >= before.length + after.length && inner.startsWith(before) && inner.endsWith(after)) {
      const text = inner.slice(before.length, inner.length - after.length);
      return { changes: { from: range.from, to: range.to, insert: text }, range: EditorSelection.range(range.from, range.from + text.length) };
    }
    return {
      changes: [
        { from: range.from, insert: before },
        { from: range.to, insert: after },
      ],
      range: EditorSelection.range(range.from + before.length, range.to + before.length),
    };
  });
  view.dispatch(state.update(tr, { scrollIntoView: true, userEvent: 'input.format' }));
  view.focus();
  return true;
}

export const toggleBold = (v: EditorView) => toggleWrap(v, '**');
export const toggleItalic = (v: EditorView) => toggleWrap(v, '*');
export const toggleStrike = (v: EditorView) => toggleWrap(v, '~~');
export const toggleCode = (v: EditorView) => toggleWrap(v, '`');
export const toggleHighlight = (v: EditorView) => toggleWrap(v, '==');
export const toggleComment = (v: EditorView) => toggleWrap(v, '%%');

/** [[link]] around the selection (or an empty link with the cursor inside). */
export function insertWikilink(view: EditorView): boolean {
  const unwrapping = view.state.selection.ranges.some((r) => view.state.sliceDoc(r.from - 2, r.from) === '[[' && view.state.sliceDoc(r.to, r.to + 2) === ']]');
  if (!toggleWrap(view, '[[', ']]')) return false;
  // Like Obsidian: the new link suggests notes (and other vaults) right away. A little later, so the close that
  // CodeMirror schedules when a menu click took the focus away does not shut the list again.
  if (!unwrapping) setTimeout(() => view.hasFocus && startCompletion(view), 30);
  return true;
}

export function insertMarkdownLink(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const tr = view.state.changeByRange((range) => {
    const text = view.state.sliceDoc(range.from, range.to);
    const insert = `[${text}](url)`;
    const urlStart = range.from + text.length + 3;
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(urlStart, urlStart + 3) };
  });
  view.dispatch(tr);
  view.focus();
  return true;
}

/** Applies a transform to the start of every selected line (e.g. heading level, list, task). */
function mapLines(view: EditorView, fn: (line: string) => string, skipBlank = false): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const changes: ChangeSpec[] = [];
  const seen = new Set<number>();
  // Several lines selected: blank lines stay blank (no empty list items).
  const multi = state.selection.ranges.some((r) => state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number);
  for (const r of state.selection.ranges) {
    for (let pos = r.from; pos <= r.to; ) {
      const line = state.doc.lineAt(pos);
      if (!seen.has(line.number)) {
        seen.add(line.number);
        const next = skipBlank && multi && !line.text.trim() ? line.text : fn(line.text);
        if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next });
      }
      if (line.to + 1 > r.to) break;
      pos = line.to + 1;
    }
  }
  if (!changes.length) return false;
  view.dispatch({ changes, userEvent: 'input.format' });
  view.focus();
  return true;
}

/** Sets heading level 1–6 (0 removes the heading); toggles off when the line already has that level. */
export function setHeading(view: EditorView, level: number): boolean {
  return mapLines(view, (text) => {
    const m = /^(#{1,6})\s+/.exec(text);
    const body = m ? text.slice(m[0].length) : text;
    if (level === 0 || (m && m[1].length === level)) return body;
    return `${'#'.repeat(level)} ${body}`;
  });
}

/** Leading indentation, list marker ("- ", "1. ") and task box of a line. */
const LIST_RE = /^(\s*)(?:([-*+])|(\d+)([.)]))(?: +|$)(\[[ xX]\] )?/;

/**
 * Like Obsidian's "Toggle checkbox status" (Mod+L): plain line → "- [ ] ", open task → done,
 * done → open. List lines keep their marker (also numbered lists).
 */
export function toggleTask(view: EditorView): boolean {
  return mapLines(view, (text) => {
    const m = LIST_RE.exec(text);
    if (m && m[5]) return text.slice(0, m[0].length - m[5].length) + (/x/i.test(m[5]) ? '[ ] ' : '[x] ') + text.slice(m[0].length);
    if (m) return text.slice(0, m[0].length).replace(/ *$/, ' ') + '[ ] ' + text.slice(m[0].length);
    const indent = /^\s*/.exec(text)![0];
    return `${indent}- [ ] ${text.slice(indent.length)}`;
  }, true);
}

/** Turns lines into tasks, or removes the task box when all selected lines are tasks. */
export function toggleTaskList(view: EditorView): boolean {
  const lines = selectedLines(view);
  const allTasks = lines.every((l) => LIST_RE.exec(l)?.[5]);
  return mapLines(view, (text) => {
    const m = LIST_RE.exec(text);
    if (allTasks) return m?.[5] ? text.slice(0, m[0].length - m[5].length) + text.slice(m[0].length) : text;
    if (m?.[5]) return text;
    if (m) return text.slice(0, m[0].length).replace(/ *$/, ' ') + '[ ] ' + text.slice(m[0].length);
    const indent = /^\s*/.exec(text)![0];
    return `${indent}- [ ] ${text.slice(indent.length)}`;
  }, true);
}

function selectedLines(view: EditorView): string[] {
  const out: string[] = [];
  for (const r of view.state.selection.ranges) {
    for (let l = view.state.doc.lineAt(r.from).number; l <= view.state.doc.lineAt(r.to).number; l++) out.push(view.state.doc.line(l).text);
  }
  return out;
}

/** Bullet list on/off; numbered lines become bullets (task boxes are kept). */
export function toggleBulletList(view: EditorView): boolean {
  const allBullets = selectedLines(view).every((l) => LIST_RE.exec(l)?.[2]);
  return mapLines(view, (text) => {
    const m = LIST_RE.exec(text);
    if (allBullets) return m ? m[1] + text.slice(m[0].length) : text;
    if (m?.[2]) return text;
    if (m) return `${m[1]}- ${m[5] ?? ''}${text.slice(m[0].length)}`;
    const indent = /^\s*/.exec(text)![0];
    return `${indent}- ${text.slice(indent.length)}`;
  }, true);
}

/** Numbered list on/off; bullets become numbers (counting per indentation level). */
export function toggleNumberedList(view: EditorView): boolean {
  const allNumbered = selectedLines(view).every((l) => LIST_RE.exec(l)?.[3]);
  const counters = new Map<number, number>();
  return mapLines(view, (text) => {
    const m = LIST_RE.exec(text);
    if (allNumbered) return m ? m[1] + text.slice(m[0].length) : text;
    const indent = m ? m[1] : /^\s*/.exec(text)![0];
    const n = (counters.get(indent.length) ?? 0) + 1;
    counters.set(indent.length, n);
    if (m) return `${indent}${n}. ${m[5] ?? ''}${text.slice(m[0].length)}`;
    return `${indent}${n}. ${text.slice(indent.length)}`;
  }, true);
}

export function toggleQuote(view: EditorView): boolean {
  const lines = view.state.selection.ranges.flatMap((r) => [view.state.doc.lineAt(r.from).text]);
  const allQuoted = lines.every((l) => l.startsWith('> '));
  return mapLines(view, (text) => (allQuoted ? text.replace(/^> ?/, '') : `> ${text}`));
}

/** Inserts a block snippet on its own lines at the cursor. `|` marks the new cursor position. */
export function insertBlock(view: EditorView, snippet: string): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const selected = state.sliceDoc(range.from, range.to);
  let text = snippet.replace('{sel}', selected);
  // Blocks start on their own line.
  const prefix = line.text.trim() && range.from !== line.from ? '\n' : '';
  text = prefix + text;
  const cursor = text.indexOf('|');
  text = text.replace('|', '');
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: text },
    selection: { anchor: range.from + (cursor >= 0 ? cursor : text.length) },
    scrollIntoView: true,
    userEvent: 'input',
  });
  view.focus();
  return true;
}

export const insertCallout = (v: EditorView, type = 'note') => insertBlock(v, `> [!${type}] |\n> {sel}\n`);
export const insertCodeBlock = (v: EditorView) => insertBlock(v, '```|\n{sel}\n```\n');
/**
 * Inserts a 2×2 table on lines of its own (a blank line before it, so it is no paragraph's continuation) and puts the
 * cursor into the first header cell: in the live preview the rendered table's cell (its text selected), in source mode
 * the cell's text selected. The `|` of the snippet is no cursor marker here (2.24: insertBlock ate the first pipe).
 */
export function insertTable(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const at = state.selection.main.to;
  const line = state.doc.lineAt(at);
  const before = line.text.slice(0, at - line.from);
  const after = line.text.slice(at - line.from);
  const prevLine = line.number > 1 ? state.doc.line(line.number - 1).text : '';
  const prefix = before.trim() ? '\n\n' : at === line.from && prevLine.trim() ? '\n' : '';
  const first = t('Spalte {n}', { n: 1 });
  const header = `| ${first} | ${t('Spalte {n}', { n: 2 })} |`;
  const text = `${prefix}${header}\n| --- | --- |\n|  |  |\n${after.trim() ? '\n' : ''}`;
  const start = at + prefix.length;
  view.dispatch({
    changes: { from: at, insert: text },
    selection: { anchor: start + 2, head: start + 2 + first.length },
    scrollIntoView: true,
    userEvent: 'input',
    annotations: tableEdit.of(true),
  });
  view.focus();
  // Live preview: the table is drawn now – into its first cell.
  focusTableCell(view, start, 0, 0, 'all');
  return true;
}
export const insertHorizontalRule = (v: EditorView) => insertBlock(v, '\n---\n|');

/**
 * Enter at the end of a numbered task ("1. [ ] x"): CodeMirror continues the number but drops the
 * checkbox; Obsidian continues with "2. [ ] ". Other cases fall through to the markdown keymap.
 */
export function continueNumberedTask(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1 || state.readOnly) return false;
  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.to || !/^\s*\d+[.)]\s+\[[ xX]\]\s+\S/.test(line.text)) return false;
  if (!insertNewlineContinueMarkup(view)) return false;
  const head = view.state.selection.main.head;
  const next = view.state.doc.lineAt(head);
  if (/^\s*\d+[.)] $/.test(next.text.slice(0, head - next.from)) && head === next.to) {
    view.dispatch({ changes: { from: head, insert: '[ ] ' }, selection: { anchor: head + 4 }, userEvent: 'input' });
  }
  return true;
}

/* ---------------- Textmarker / Colorful ---------------- */

export type { ColorKind } from './color-model.js';
export { colorOpenTag as colorTag } from './color-model.js';

/**
 * Colors the selection (Textmarker: background, Colorful: text color); `color === null` removes it.
 * Works on the visible text: partial selections split existing colour runs, multi-line selections
 * get tags per line (block prefixes stay outside), and an empty selection colours the word at the cursor.
 */
export function setColor(view: EditorView, kind: ColorKind, color: string | null): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const ranges = state.selection.ranges.map((r) => {
    if (!r.empty) return { from: r.from, to: r.to };
    const word = state.wordAt(r.head);
    return word ? { from: word.from, to: word.to } : { from: r.from, to: r.to };
  });
  const res = recolorText(state.doc.toString(), ranges, kind, color);
  if (!res.changes.length) return false;
  view.dispatch({
    changes: res.changes,
    selection: res.selection.length ? EditorSelection.create(res.selection.map(([a, b]) => EditorSelection.range(a, b))) : undefined,
    scrollIntoView: true,
    userEvent: 'input.format',
  });
  view.focus();
  return true;
}

/* ---------------- coloured highlights (==🔴…==, Obsidian 1.14) ---------------- */

export type { HighlightChoice } from './highlight-model.js';

/**
 * Highlights the selection in a colour ('default' = theme colour) or changes the colour of the
 * highlight under the selection/cursor; null removes highlights (also legacy <mark> tags).
 * An empty selection outside a highlight uses the word at the cursor.
 */
export function setHighlight(view: EditorView, color: HighlightChoice): boolean {
  if (view.state.readOnly) return false;
  const { state } = view;
  const ranges = state.selection.ranges.map((r) => {
    if (!r.empty) return { from: r.from, to: r.to };
    const line = state.doc.lineAt(r.head);
    if (highlightsInLine(line.text).some((h) => r.head - line.from >= h.from && r.head - line.from <= h.to)) return { from: r.head, to: r.head };
    const word = state.wordAt(r.head);
    return word ? { from: word.from, to: word.to } : { from: r.from, to: r.to };
  });
  const changes = highlightChanges(state.doc.toString(), ranges, color);
  let changed = false;
  if (changes.length) {
    view.dispatch({ changes, scrollIntoView: true, userEvent: 'input.format' });
    changed = true;
  }
  // Removing also clears <mark> tags of the former Textmarker extension.
  if (color === null && setColor(view, 'mark', null)) changed = true;
  view.focus();
  return changed;
}

export function selectedText(view: EditorView): string {
  return view.state.selection.ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join('\n');
}

export function replaceSelection(view: EditorView, text: string): boolean {
  if (view.state.readOnly) return false;
  view.dispatch(view.state.replaceSelection(text));
  view.focus();
  return true;
}

export function selectAll(view: EditorView): boolean {
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
  view.focus();
  return true;
}

/**
 * Date and time for "Datum/Uhrzeit einfügen" (Q-79): the app sets the formats of the vault's template settings;
 * without it ISO date and 24-hour time.
 */
let formatNow: (kind: 'date' | 'time') => string = (kind) => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return kind === 'date' ? `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` : `${p(d.getHours())}:${p(d.getMinutes())}`;
};
export function setDateInsertFormat(fn: (kind: 'date' | 'time') => string): void {
  formatNow = fn;
}
export const insertCurrentDate = (v: EditorView) => replaceSelection(v, formatNow('date'));
export const insertCurrentTime = (v: EditorView) => replaceSelection(v, formatNow('time'));

/** Editor commands with default shortcuts; the shortcuts can be changed in the settings (spec "Mod+Shift+X"). */
export const EDITOR_COMMANDS: { id: string; name: string; hotkey: string; run: (v: EditorView) => boolean }[] = [
  { id: 'format.bold', get name() {
    return t('Fett');
  }, hotkey: 'Mod+B', run: toggleBold },
  { id: 'format.italic', get name() {
    return t('Kursiv');
  }, hotkey: 'Mod+I', run: toggleItalic },
  { id: 'format.strike', get name() {
    return t('Durchgestrichen');
  }, hotkey: 'Mod+Shift+X', run: toggleStrike },
  { id: 'format.highlight', get name() {
    return t('Hervorheben');
  }, hotkey: 'Mod+Shift+H', run: toggleHighlight },
  { id: 'format.code', get name() {
    return t('Inline-Code');
  }, hotkey: '', run: toggleCode },
  { id: 'format.comment', get name() {
    return t('Kommentar (%% %%)');
  }, hotkey: '', run: toggleComment },
  { id: 'insert.link', get name() {
    return t('Markdown-Link einfügen');
  }, hotkey: 'Mod+K', run: insertMarkdownLink },
  { id: 'insert.wikilink', get name() {
    return t('Interner Link [[ ]]');
  }, hotkey: '', run: insertWikilink },
  { id: 'format.task', get name() {
    return t('Checkbox umschalten');
  }, hotkey: 'Mod+L', run: toggleTask },
  // Like Obsidian's editor commands (2.18.2, Q-79); no default shortcuts (Obsidian has none). Moving, copying and
  // deleting lines also keep CodeMirror's own keys (Alt+↑/↓, Shift+Alt+↑/↓, Mod+Shift+K).
  { id: 'insert.date', get name() {
    return t('Aktuelles Datum einfügen');
  }, hotkey: '', run: insertCurrentDate },
  { id: 'insert.time', get name() {
    return t('Aktuelle Uhrzeit einfügen');
  }, hotkey: '', run: insertCurrentTime },
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ id: `format.heading${n}`, get name() {
    return t('Überschrift {n} setzen/entfernen', { n });
  }, hotkey: '', run: (v: EditorView) => setHeading(v, n) })),
  { id: 'format.heading0', get name() {
    return t('Überschrift entfernen');
  }, hotkey: '', run: (v: EditorView) => setHeading(v, 0) },
  { id: 'line.duplicate', get name() {
    return t('Zeile duplizieren');
  }, hotkey: '', run: copyLineDown },
  { id: 'line.up', get name() {
    return t('Zeile nach oben verschieben');
  }, hotkey: '', run: moveLineUp },
  { id: 'line.down', get name() {
    return t('Zeile nach unten verschieben');
  }, hotkey: '', run: moveLineDown },
  { id: 'line.delete', get name() {
    return t('Zeile löschen');
  }, hotkey: '', run: deleteLine },
  { id: 'fold.all', get name() {
    return t('Alles einklappen');
  }, hotkey: '', run: foldAll },
  { id: 'fold.none', get name() {
    return t('Alles ausklappen');
  }, hotkey: '', run: unfoldAll },
];

/** "Mod+Shift+X" → CodeMirror "Mod-Shift-x". */
export function specToCodeMirror(spec: string): string {
  const parts = spec.split('+');
  const key = parts.pop()!;
  return [...parts, key.length === 1 ? key.toLowerCase() : key].join('-');
}

/** Keymap of the editor commands; `hotkeys` overrides the defaults (null/'' = no shortcut). */
export function formattingKeymapFor(hotkeys: Record<string, string | null> = {}): KeyBinding[] {
  return EDITOR_COMMANDS.flatMap((c) => {
    const spec = c.id in hotkeys ? hotkeys[c.id] : c.hotkey;
    return spec ? [{ key: specToCodeMirror(spec), run: c.run }] : [];
  });
}

export const formattingKeymap: KeyBinding[] = formattingKeymapFor();
