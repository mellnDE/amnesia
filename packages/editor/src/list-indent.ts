import { indentLess, indentMore } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorState, type ChangeSpec, type Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { maskFences } from '@vault/markdown';

const ORDERED = /^(\s*)(\d+)([.)])(\s|$)/;
const BULLET = /^(\s*)[-*+](\s|$)/;

/** Indentation width of a line's leading whitespace (tabs count as `tabSize`). */
function width(ws: string, tabSize: number): number {
  let n = 0;
  for (const c of ws) n += c === '\t' ? tabSize - (n % tabSize) : 1;
  return n;
}

/**
 * Number changes that make the numbered lists around lines `fromLine`…`toLine` (1-based) count up again, like
 * Obsidian after Tab/Shift+Tab: each level counts on from its first item; a sub-list that just came into being starts
 * at 1 – an item indented by Tab (`moved`, `indented`), or the items left below an item moved out by Shift+Tab.
 */
export function renumberLists(doc: Text, fromLine: number, toLine: number, tabSize: number, moved: ReadonlySet<number> = new Set(), indented = true): ChangeSpec[] {
  const isList = (n: number) => {
    const text = doc.line(n).text;
    return ORDERED.test(text) || BULLET.test(text) || (/^\s+\S/.test(text) && n > 1);
  };
  let start = fromLine;
  while (start > 1 && doc.line(start - 1).text.trim() && isList(start - 1)) start--;
  let end = toLine;
  while (end < doc.lines && doc.line(end + 1).text.trim() && isList(end + 1)) end++;
  // Lines of fenced code blocks (also indented in a list item) are code, never list items (Q-136); the fences
  // before `end` decide, so only the text up to it is read.
  const masked = maskFences(doc.sliceString(0, doc.line(end).to)).split('\n');
  const inCode = (n: number) => !masked[n - 1].trim() && !!doc.line(n).text.trim();
  const changes: ChangeSpec[] = [];
  const levels: { indent: number; next: number }[] = [];
  let prevItem = 0;
  for (let n = start; n <= end; n++) {
    if (inCode(n)) continue;
    const line = doc.line(n);
    const ordered = ORDERED.exec(line.text);
    const bullet = ordered ? null : BULLET.exec(line.text);
    const item = ordered ?? bullet;
    if (!item) continue;
    const parentMoved = moved.has(prevItem);
    prevItem = n;
    const indent = width(item[1], tabSize);
    while (levels.length && levels[levels.length - 1].indent > indent) levels.pop();
    let top = levels[levels.length - 1];
    if (bullet) {
      // A bullet item at this level ends its numbering.
      if (top?.indent === indent) levels.pop();
      levels.push({ indent, next: NaN });
      continue;
    }
    if (!top || top.indent !== indent || Number.isNaN(top.next)) {
      if (top?.indent === indent) levels.pop();
      top = { indent, next: (indented && moved.has(n)) || (parentMoved && levels.length > 0) ? 1 : Number(ordered![2]) };
      levels.push(top);
    }
    const want = String(top.next++);
    if (want !== ordered![2]) {
      const from = line.from + ordered![1].length;
      changes.push({ from, to: from + ordered![2].length, insert: want });
    }
  }
  return changes;
}

type TreeNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;

/** A list item of the Markdown syntax tree starts on the line at `lineFrom` (not a "1." in a code block). */
function inListItem(state: EditorState, lineFrom: number): boolean {
  const text = state.doc.lineAt(lineFrom).text;
  const at = lineFrom + (/^\s*/.exec(text)?.[0].length ?? 0);
  for (let n: TreeNode | null = syntaxTree(state).resolveInner(at, 1); n; n = n.parent) {
    if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'CodeText') return false;
    if (n.name === 'ListItem') return true;
  }
  return false;
}

/** Tab / Shift+Tab on numbered list items: indent like the default and number the lists anew (Q-38). */
export function indentList(more: boolean) {
  return (view: EditorView): boolean => {
    const { state } = view;
    if (state.readOnly) return false;
    const sel = state.selection.main;
    const first = state.doc.lineAt(sel.from).number;
    const last = state.doc.lineAt(sel.to).number;
    if (!ORDERED.test(state.doc.line(first).text) || !inListItem(state, state.doc.line(first).from)) return false;
    if (!(more ? indentMore : indentLess)(view)) return false;
    const doc = view.state.doc;
    const moved = new Set<number>();
    for (let n = first; n <= last; n++) moved.add(n);
    const changes = renumberLists(doc, first, last, view.state.facet(EditorState.tabSize), moved, more);
    if (changes.length) view.dispatch({ changes, userEvent: more ? 'input.indent' : 'delete.dedent' });
    return true;
  };
}
