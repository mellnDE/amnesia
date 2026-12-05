import { syntaxTree } from '@codemirror/language';
import { StateField, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { HIGHLIGHT_RE, highlightColorOf, mathBudget, mathOfNode, renderMath, type MathBudget } from '@vault/markdown';
import { t } from '@vault/shared';
import { MermaidWidget } from './mermaid.js';
import { remeasureContent } from './live-preview.js';

/**
 * Live preview of math and Mermaid diagrams (2.19), like Obsidian: outside the cursor a formula shows rendered
 * (KaTeX), the cursor in it shows its source; a `$$` block over several lines and a ```mermaid block become one
 * block widget. The syntax (`InlineMath`, `MathBlock`) comes from `mathSyntax` of @vault/markdown.
 *
 * Cost: inline formulas only in the visible ranges (a view plugin), blocks by a walk over the block level of the
 * tree (paragraphs are not entered); KaTeX output is cached per formula, widgets compare by source, so typing
 * re-renders nothing that did not change.
 */

/**
 * Fresh KaTeX work of the live preview per second (same limits as one render of the reading view): a note full of
 * new formulas does not block typing; formulas over the budget show their source and fill in a second later.
 */
let lpBudget: MathBudget = mathBudget();
let lpBudgetAt = 0;

function budgetNow(): MathBudget {
  const now = Date.now();
  if (now - lpBudgetAt >= 1000) {
    lpBudget = mathBudget();
    lpBudgetAt = now;
  }
  return lpBudget;
}

/** Puts a formula into `el` (within the budget; else its source now and the formula later). Exported for tests. */
export function fillMath(el: { innerHTML: string; isConnected: boolean }, tex: string, display: boolean, done?: () => void): void {
  const r = renderMath(tex, display, budgetNow());
  el.innerHTML = r.html;
  if (r.error === 'budget')
    setTimeout(() => {
      if (!el.isConnected) return;
      fillMath(el, tex, display, done);
      done?.();
    }, 1000);
}

/** True if any selection range touches [from, to]. */
function touches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

export class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly display: boolean,
    /** Classes of a highlight around the formula (`==$x$==`): a widget is not wrapped by the highlight's mark. */
    readonly extra = '',
  ) {
    super();
  }
  eq(other: MathWidget) {
    return other.tex === this.tex && other.display === this.display && other.extra === this.extra;
  }
  toDOM(view: EditorView) {
    const el = document.createElement('span');
    el.className = (this.display ? 'cm-math cm-math-display' : 'cm-math') + (this.extra ? ' ' + this.extra : '');
    // Sanitized KaTeX output (math.ts of @vault/markdown: trust off, own schema).
    fillMath(el, this.tex, this.display, () => remeasureContent(view));
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

/** Look of the quote or callout around a block (its lines' classes), so the widget sits inside the box. */
interface QuoteLook {
  cls: string;
  callout?: string;
}

/** The quote or callout a block lies in (outermost), with `cm-callout-last` when the block ends it. */
function quoteLook(state: EditorState, node: { parent: any }, lastLine: number): QuoteLook | null {
  let quote: any = null;
  for (let p = node.parent; p; p = p.parent) if (p.name === 'Blockquote') quote = p;
  if (!quote) return null;
  const head = state.doc.lineAt(quote.from);
  const m = /^\s*>\s*\[!([\w-]+)\]/.exec(head.text);
  if (!m) return { cls: 'cm-quote' };
  const last = state.doc.lineAt(quote.to).number === lastLine;
  return { cls: `cm-callout${last ? ' cm-callout-last' : ''}`, callout: m[1].toLowerCase() };
}

class MathBlockWidget extends WidgetType {
  constructor(
    readonly tex: string,
    /** Where a click puts the cursor (inside the opening `$$`); -1: a preview below the source (no click). */
    readonly at: number,
    readonly quote: QuoteLook | null = null,
  ) {
    super();
  }
  eq(other: MathBlockWidget) {
    return other.tex === this.tex && other.at === this.at && other.quote?.cls === this.quote?.cls && other.quote?.callout === this.quote?.callout;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = (this.at < 0 ? 'cm-math-block cm-math-preview' : 'cm-math-block') + (this.quote ? ' ' + this.quote.cls : '');
    if (this.quote?.callout) dom.dataset.callout = this.quote.callout;
    fillMath(dom, this.tex, true, () => remeasureContent(view));
    if (this.at >= 0) {
      dom.title = t('Klicken zum Bearbeiten');
      dom.addEventListener('mousedown', (e) => {
        e.preventDefault();
        view.dispatch({ selection: { anchor: Math.min(this.at, view.state.doc.length) } });
        view.focus();
      });
    }
    return dom;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 48;
  }
}

/** Inline formulas in the visible ranges (exported for tests: `view` needs only state and visibleRanges). */
export function inlineMathDecorations(view: Pick<EditorView, 'state' | 'visibleRanges'>): DecorationSet {
  const { state } = view;
  const decos: Range<Decoration>[] = [];
  const read = (a: number, b: number) => state.doc.sliceString(a, b);
  // Highlights per line (`==…==` around a formula), looked up once per line.
  const marks = new Map<number, { from: number; to: number; cls: string }[]>();
  const highlightAt = (pos: number, end: number): string => {
    const line = state.doc.lineAt(pos);
    let list = marks.get(line.number);
    if (!list) {
      list = [];
      if (line.text.includes('=='))
        for (const m of line.text.matchAll(new RegExp(HIGHLIGHT_RE.source, 'gu'))) {
          const color = highlightColorOf(m[1]);
          list.push({ from: line.from + m.index, to: line.from + m.index + m[0].length, cls: color ? `cm-highlight hl-${color}` : 'cm-highlight' });
        }
      marks.set(line.number, list);
    }
    return list.find((h) => h.from < pos && h.to > end)?.cls ?? '';
  };
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (n) => {
        if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'InlineCode' || n.name === 'MathBlock') return false;
        if (n.name !== 'InlineMath') return undefined;
        const m = mathOfNode(n.node, read);
        if (!m) return false;
        const multiLine = state.doc.lineAt(n.from).number !== state.doc.lineAt(n.to).number;
        if (multiLine || touches(state, n.from, n.to)) decos.push(Decoration.mark({ class: 'cm-math-source' }).range(n.from, n.to));
        else decos.push(Decoration.replace({ widget: new MathWidget(m.tex, m.display, highlightAt(n.from, n.to)) }).range(n.from, n.to));
        return false;
      },
    });
  }
  return Decoration.set(decos, true);
}

/** Nodes that hold blocks: the walk enters them, all other blocks it only looks at. */
const CONTAINERS = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem']);

type MathBlockEntry =
  | { kind: 'math'; from: number; to: number; lineFrom: number; lineTo: number; tex: string; alone: boolean; quote: QuoteLook | null }
  | { kind: 'mermaid'; from: number; to: number; lineFrom: number; lineTo: number; source: string; editAt: number };

interface MathScan {
  entries: MathBlockEntry[];
  scannedTo: number;
}

const byFrom = (a: { from: number }, b: { from: number }) => a.from - b.from;

/** Top-level node at `pos`, or null between blocks. */
function topLevelAt(tree: ReturnType<typeof syntaxTree>, pos: number) {
  const node = tree.topNode.childAfter(pos);
  return node && node.from <= pos ? node : null;
}

/** Line start at or before `pos`, backed up to the enclosing top-level node start. */
function blockStart(state: EditorState, pos: number): number {
  const line = state.doc.lineAt(Math.min(pos, state.doc.length));
  const node = topLevelAt(syntaxTree(state), line.from);
  return node && node.from < line.from ? state.doc.lineAt(node.from).from : line.from;
}

function parsedEnd(state: EditorState): number {
  const len = syntaxTree(state).length;
  return len >= state.doc.length ? state.doc.length + 1 : blockStart(state, Math.max(0, len - 1));
}

function syncPoint(tr: Transaction, pos: number): number {
  const tree = syntaxTree(tr.state);
  const old = syntaxTree(tr.startState);
  const delta = tr.state.doc.length - tr.startState.doc.length;
  let node = tree.topNode.childAfter(pos);
  for (; node; node = node.nextSibling) {
    if (node.from <= pos) continue;
    const before = topLevelAt(old, node.from - delta);
    if (before && before.from === node.from - delta && before.to === node.to - delta && before.name === node.name) return tr.state.doc.lineAt(node.from).from;
  }
  return tr.state.doc.length + 1;
}

function scanMathTree(state: EditorState, from: number, to: number): MathBlockEntry[] {
  const out: MathBlockEntry[] = [];
  const read = (a: number, b: number) => state.doc.sliceString(a, b);
  syntaxTree(state).iterate({
    from,
    to: Math.min(to, state.doc.length),
    enter: (n) => {
      if (CONTAINERS.has(n.name)) return undefined;
      if (n.from < from || n.from >= to) return false;
      if (n.name === 'MathBlock') {
        const m = mathOfNode(n.node, read);
        if (!m) return false;
        const first = state.doc.lineAt(n.from);
        const last = state.doc.lineAt(m.to);
        const alone = !state.doc.sliceString(m.to, last.to).trim() && !state.doc.sliceString(first.from, n.from).replace(/^[ \t]*(?:>[ \t]?)*/, '').trim();
        out.push({ kind: 'math', from: n.from, to: n.to, lineFrom: first.from, lineTo: last.to, tex: m.tex, alone, quote: quoteLook(state, n.node, last.number) });
        return false;
      }
      if (n.name === 'FencedCode') {
        const info = n.node.getChild('CodeInfo');
        if (!info || read(info.from, info.to).trim().toLowerCase() !== 'mermaid') return false;
        const marks = n.node.getChildren('CodeMark');
        if (marks.length < 2) return false;
        const first = state.doc.lineAt(n.from);
        const last = state.doc.lineAt(n.to);
        const textNode = n.node.getChildren('CodeText');
        const source = textNode.length ? read(textNode[0].from, textNode[textNode.length - 1].to) : '';
        let quoted = false;
        for (let p = n.node.parent; p; p = p.parent) if (p.name === 'Blockquote') quoted = true;
        const code = quoted ? source.replace(/\n[ \t]*(?:>[ \t]?)+/g, '\n') : source;
        out.push({ kind: 'mermaid', from: n.from, to: n.to, lineFrom: first.from, lineTo: last.to, source: code, editAt: first.to + 1 });
        return false;
      }
      return false;
    },
  });
  return out;
}

function rescanMath(state: EditorState, kept: MathBlockEntry[], ranges: [number, number][]): MathBlockEntry[] {
  const merged: [number, number][] = [];
  for (const [a, b] of ranges.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const outside = (e: MathBlockEntry) => merged.every(([a, b]) => e.to < a || e.from >= b);
  return [...kept.filter(outside), ...merged.flatMap(([a, b]) => scanMathTree(state, a, b))].sort(byFrom);
}

function fullMathScan(state: EditorState): MathScan {
  const end = parsedEnd(state);
  return { entries: scanMathTree(state, 0, end), scannedTo: Math.min(end, state.doc.length) };
}

function updateMathScan(scan: MathScan, tr: Transaction): MathScan {
  const state = tr.state;
  if (tr.reconfigured) return fullMathScan(state);
  if (!tr.docChanged) {
    const before = syntaxTree(tr.startState);
    const tree = syntaxTree(state);
    if (before === tree) return scan;
    if (tree.length < before.length || scan.scannedTo > tree.length) return fullMathScan(state);
    const from = blockStart(state, Math.max(0, scan.scannedTo - 1));
    const end = parsedEnd(state);
    if (end <= from) return scan;
    return { entries: rescanMath(state, scan.entries, [[from, end]]), scannedTo: Math.min(end, state.doc.length) };
  }
  let lo = Infinity;
  let hi = -1;
  tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => {
    lo = Math.min(lo, fb);
    hi = Math.max(hi, tb);
  });
  const doc = state.doc;
  const firstLine = doc.lineAt(lo);
  const lastLine = doc.lineAt(hi);
  let from = blockStart(state, firstLine.number > 1 ? doc.line(firstLine.number - 1).from : 0);
  let to = syncPoint(tr, lastLine.to);
  const mapped: MathBlockEntry[] = scan.entries.map((b) =>
    b.kind === 'math'
      ? { ...b, from: tr.changes.mapPos(b.from, 1), to: tr.changes.mapPos(b.to, -1), lineFrom: tr.changes.mapPos(b.lineFrom, 1), lineTo: tr.changes.mapPos(b.lineTo, -1) }
      : { ...b, from: tr.changes.mapPos(b.from, 1), to: tr.changes.mapPos(b.to, -1), lineFrom: tr.changes.mapPos(b.lineFrom, 1), lineTo: tr.changes.mapPos(b.lineTo, -1), editAt: tr.changes.mapPos(b.editAt, 1) },
  );
  for (let i = 0; i < 4; i++) {
    const reach = mapped.find((b) => b.from < from && b.to >= from);
    if (!reach) break;
    from = blockStart(state, reach.from);
  }
  for (const b of mapped) if (b.from < to && b.to >= to) to = syncPoint(tr, Math.max(to, b.to));
  const end = parsedEnd(state);
  const cut = to > end;
  if (cut) to = Math.max(from, end);
  const scannedBefore = tr.changes.mapPos(scan.scannedTo, -1);
  const ranges: [number, number][] = [[from, to]];
  const grew = Math.min(end, doc.length) > scannedBefore;
  if (grew) ranges.push([blockStart(state, Math.max(0, scannedBefore - 1)), end]);
  const scannedTo = cut || grew ? Math.min(end, doc.length) : Math.min(scannedBefore, doc.length);
  return { entries: rescanMath(state, mapped, ranges), scannedTo };
}

function decorateMathScan(state: EditorState, scan: MathScan): DecorationSet {
  const decos: Range<Decoration>[] = [];
  for (const entry of scan.entries) {
    if (entry.kind === 'math') {
      if (entry.alone && !touches(state, entry.lineFrom, entry.lineTo)) {
        decos.push(Decoration.replace({ widget: new MathBlockWidget(entry.tex, entry.from + 2, entry.quote), block: true }).range(entry.lineFrom, entry.lineTo));
      } else {
        const first = state.doc.lineAt(entry.lineFrom).number;
        const last = state.doc.lineAt(entry.lineTo).number;
        for (let l = first; l <= last; l++) decos.push(Decoration.line({ class: 'cm-math-block-line' }).range(state.doc.line(l).from));
        decos.push(Decoration.widget({ widget: new MathBlockWidget(entry.tex, -1, entry.quote), block: true, side: 1 }).range(entry.lineTo));
      }
    } else if (!touches(state, entry.lineFrom, entry.lineTo)) {
      decos.push(Decoration.replace({ widget: new MermaidWidget(entry.source, entry.editAt), block: true }).range(entry.lineFrom, entry.lineTo));
    }
  }
  return Decoration.set(decos, true);
}

/** `$$` blocks and ```mermaid blocks of the whole note (block level only). Exported for tests. */
export function blockDecorations(state: EditorState): DecorationSet {
  return decorateMathScan(state, fullMathScan(state));
}

/** Live preview of formulas and Mermaid diagrams (only in live preview, not in source mode). */
export function mathPreview(): Extension {
  const inline = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = inlineMathDecorations(view);
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = inlineMathDecorations(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
  const scanField = StateField.define<MathScan>({
    create: (state) => fullMathScan(state),
    update: (scan, tr) => updateMathScan(scan, tr),
  });
  const blocks = StateField.define<DecorationSet>({
    create: (state) => decorateMathScan(state, state.field(scanField)),
    update(deco, tr) {
      const scan = tr.state.field(scanField, false);
      if (!scan) return deco;
      if (!tr.selection && scan === tr.startState.field(scanField, false)) return deco;
      return decorateMathScan(tr.state, scan);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [inline, scanField, blocks];
}
