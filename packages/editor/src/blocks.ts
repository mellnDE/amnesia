import { syntaxTree } from '@codemirror/language';
import { Prec, StateEffect, StateField, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { IMAGE_EXTENSIONS, baseEmbedLine, frontmatterBlock, mediaKind, renderMarkdown } from '@vault/markdown';
import { APP_FENCE, UI_FENCE, extname, t } from '@vault/shared';
import { calloutFolded, calloutFolds, refreshLivePreview } from './live-preview.js';
import { renderMermaidIn } from './mermaid.js';
import { formatRow, parseTable, splitRow } from './table-model.js';
import { TABLE_EVENT, TableWidget, editTableSource, focusTableCell, tableColumnAt, tableEdit, tableViewAt, type TableMenuEntry } from './table-widget.js';

export { editTableSource, focusTableCell, tableEdit, type TableMenuEntry } from './table-widget.js';

/**
 * Block widgets of the live preview: the properties panel instead of the raw frontmatter, rendered tables, embedded
 * bases and notes; also what hides text over several lines (folded callouts, %%comments%%). Block decorations and
 * replacements over line breaks must come from a state field.
 */
export interface BlockWidgetOptions {
  /** Renders the properties panel into `dom`; returns a cleanup function. */
  mountProperties?: (dom: HTMLElement, view: EditorView) => () => void;
  /** Renders an embedded base (```base block or ![[x.base#View]]) into `dom`. */
  mountBase?: (dom: HTMLElement, spec: { source?: string; path?: string; view?: string }) => () => void;
  /** Renders a table (links resolved in the vault, images loaded – like the reading view). */
  renderTable?: (markdown: string) => string;
  /** Click on an internal link in a rendered table (`data-href`, like the reading view). */
  onOpenLink?: (target: string, opts: { newTab: boolean; heading?: string }) => void;
  /** Click on a web link or a file in a rendered table. */
  onOpenUrl?: (url: string) => void;
  /** Click on a #tag in a rendered table. */
  onTagClick?: (tag: string) => void;
  /**
   * Column widths of tables (2.32): the host keeps them (the vault's `.vault/tables.json`, shared by all members) by
   * table key (`tableKey` of the header). `set` with null or only automatic columns makes the table size itself again;
   * `subscribe` tells the tables about changes (another member, another tab). Without it the grips are not shown.
   */
  tableWidths?: {
    get(key: string): (number | null)[] | null;
    set(key: string, widths: (number | null)[] | null): void;
    subscribe(fn: () => void): () => void;
  };
  /** Opens the table's context menu (cell menu, row and column handles) – the host's menu; none without it. */
  openMenu?: (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, items: TableMenuEntry[]) => void;
  /** Properties in the document: panel (default), hidden, or YAML source. */
  propertiesMode?: () => 'visible' | 'hidden' | 'source';
  /**
   * An embedded note alone on a line (`![[Notiz]]`, `![[Notiz#Teil]]`, `![[Notiz#^block]]`, `![](Notiz.md)`) rendered
   * like the reading view – the line's Markdown in, the HTML of the embed out (text from the embed cache, a notice for
   * a read-locked note). Re-rendered on a live-preview refresh; the DOM changes only when the HTML does.
   */
  renderEmbed?: (markdown: string) => string;
  /** Whether an embed target (as written) is a note of the vault: only those become an embedded note. */
  isNote?: (target: string) => boolean;
  /**
   * Renders a closed ```vault-ui / ```vault-app block (2.20, views in notes) into `dom`. `update` gets the block again
   * after an edit (same DOM, so the card keeps its state while its own write-back changes the text).
   */
  mountView?: (dom: HTMLElement, block: ViewBlock, control: ViewBlockControl) => ViewMount;
}

/** A view block of a note: its kind, its source, the line of its opening fence (0-based). */
export interface ViewBlock {
  kind: 'ui' | 'app';
  source: string;
  line: number;
}

export interface ViewBlockControl {
  /** Puts the cursor into the block: the live preview shows its source. */
  showSource: () => void;
}

export interface ViewMount {
  update: (block: ViewBlock) => void;
  destroy: () => void;
}

/** Shows the raw YAML instead of the properties panel (toggle). */
export const setFrontmatterSource = StateEffect.define<boolean>();

const mounted = new WeakMap<HTMLElement, () => void>();

class PropertiesWidget extends WidgetType {
  constructor(readonly mount: NonNullable<BlockWidgetOptions['mountProperties']>) {
    super();
  }
  // The panel reads the document itself – keep the DOM across edits.
  eq() {
    return true;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-properties-widget';
    mounted.set(dom, this.mount(dom, view));
    return dom;
  }
  destroy(dom: HTMLElement) {
    mounted.get(dom)?.();
    mounted.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 80;
  }
}

/**
 * Click on a link in a rendered table: internal links and tags take the app's way, web links open outside – never the
 * anchor's default (it would leave the vault). True when the click was a link.
 */
export function tableLinkClick(e: MouseEvent, opts: Pick<BlockWidgetOptions, 'onOpenLink' | 'onOpenUrl' | 'onTagClick'>): boolean {
  const a = (e.target as HTMLElement).closest?.('a');
  if (!a) return false;
  e.preventDefault();
  if (e.button !== 0) return true;
  if (a.classList.contains('internal-link')) opts.onOpenLink?.(a.dataset.href ?? '', { newTab: e.metaKey || e.ctrlKey, heading: a.dataset.heading });
  else if (a.classList.contains('tag')) opts.onTagClick?.(a.dataset.tag ?? '');
  else {
    const href = a.getAttribute('href');
    if (href && !href.startsWith('#')) opts.onOpenUrl?.(a.href || href);
  }
  return true;
}

/**
 * The HTML of a rendered widget per refresh: every widget of the same source and refresh count shows the same HTML.
 * CodeMirror keeps the element of an equal widget but takes over the new widget object – rendered lazily on its own, it
 * could later produce HTML (a note loaded meanwhile) the element never showed, and the next refresh would compare
 * against that and leave the old content in place (2.19).
 */
const renders = new WeakMap<object, { version: number; html: Map<string, string> }[]>();

/** Embed refreshes and purges so far (see refreshEmbeds). */
interface EmbedRefresh {
  count: number;
  epoch: number;
}
export function renderOnce(render: (md: string) => string, source: string, version: number, post: (html: string) => string = (h) => h): string {
  let list = renders.get(render);
  if (!list) renders.set(render, (list = []));
  let slot = list.find((l) => l.version === version);
  if (!slot) {
    list.push((slot = { version, html: new Map() }));
    // Only the last refreshes matter (the shown widgets are compared on every update); a few are kept for safety.
    if (list.length > 4) list.sort((a, b) => b.version - a.version).splice(4);
  }
  let html = slot.html.get(source);
  if (html === undefined) {
    // Edited table cells render every state they go through: the cache stays bounded.
    if (slot.html.size > 4000) slot.html.clear();
    slot.html.set(source, (html = post(render(source))));
  }
  return html;
}

class BaseWidget extends WidgetType {
  constructor(
    readonly spec: { source?: string; path?: string; view?: string },
    readonly from: number,
    readonly mount: NonNullable<BlockWidgetOptions['mountBase']>,
  ) {
    super();
  }
  eq(other: BaseWidget) {
    return other.spec.source === this.spec.source && other.spec.path === this.spec.path && other.spec.view === this.spec.view;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-base-widget';
    mounted.set(dom, this.mount(dom, this.spec));
    if (this.spec.source !== undefined) {
      const edit = document.createElement('button');
      edit.className = 'cm-base-edit';
      edit.textContent = t('Quelltext');
      edit.title = t('Base-Definition bearbeiten');
      edit.addEventListener('mousedown', (e) => {
        e.preventDefault();
        view.dispatch({ selection: { anchor: this.from + 1 } });
        view.focus();
      });
      dom.appendChild(edit);
    }
    return dom;
  }
  destroy(dom: HTMLElement) {
    mounted.get(dom)?.();
    mounted.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 240;
  }
}

const views = new WeakMap<HTMLElement, { at: { from: number }; kind: ViewBlock['kind']; mount: ViewMount }>();

/** A ```vault-ui / ```vault-app block as its card (2.20). */
class ViewWidget extends WidgetType {
  constructor(
    readonly block: ViewBlock,
    readonly from: number,
    readonly mount: NonNullable<BlockWidgetOptions['mountView']>,
  ) {
    super();
  }
  eq(other: ViewWidget) {
    return other.block.kind === this.block.kind && other.block.source === this.block.source && other.block.line === this.block.line && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-view-widget';
    const at = { from: this.from };
    const showSource = () => {
      view.dispatch({ selection: { anchor: Math.min(at.from + 1, view.state.doc.length) } });
      view.focus();
    };
    views.set(dom, { at, kind: this.block.kind, mount: this.mount(dom, this.block, { showSource }) });
    return dom;
  }
  // Same kind: the card stays and gets the new text (its own state write-back, a collaborator's edit).
  updateDOM(dom: HTMLElement) {
    const v = views.get(dom);
    if (!v || v.kind !== this.block.kind) return false;
    v.at.from = this.from;
    v.mount.update(this.block);
    return true;
  }
  destroy(dom: HTMLElement) {
    views.get(dom)?.mount.destroy();
    views.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 260;
  }
}

/**
 * Renders the embedded notes anew (2.19, M1) – only when they may look different: a text loaded into the embed cache,
 * an embedded note (also one embedded in it) changed or was locked. Other refreshes (the tree changed, autosave) leave
 * them alone. `purge`: a lock changed – forget every rendered HTML (no clear text kept) and draw all embeds anew.
 */
export const refreshEmbeds = StateEffect.define<{ purge?: boolean }>();

/** Elements in an embedded note that keep their own clicks (links, players, folded callouts, the PDF). */
const OWN_CLICKS = 'a, summary, audio, video, iframe, input, button';

/** An embedded note (![[Notiz]] alone on a line), rendered like the reading view (`.embed-note`). */
class NoteEmbedWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly render: (md: string) => string,
    readonly opts: BlockWidgetOptions,
    /** Counts embed refreshes (refreshEmbeds): the embedded note may have changed (new text in the cache). */
    readonly version = 0,
    /** Counts purges (a lock changed): an element of another purge is always drawn anew. */
    readonly epoch = 0,
    /** In a list item: shown inline after the marker, not as a block. */
    readonly inline = false,
  ) {
    super();
  }
  html(): string {
    return renderOnce(this.render, this.source, this.version);
  }
  eq(other: NoteEmbedWidget) {
    // No position in here: a key above the embed must not render it anew.
    return other.source === this.source && other.inline === this.inline && other.epoch === this.epoch && (other.version === this.version || other.html() === this.html());
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = `cm-note-embed markdown-body${this.inline ? ' is-inline' : ''}`;
    dom.innerHTML = this.html();
    // ```mermaid in the embedded note: its diagram, like the reading view (KaTeX comes with renderMarkdown).
    renderMermaidIn(dom);
    dom.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest?.('a')) void tableLinkClick(e, this.opts);
    });
    dom.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target as HTMLElement).closest?.(OWN_CLICKS)) return;
      e.preventDefault();
      // The cursor into the embed's line: its source becomes editable (like a table).
      const at = view.posAtDOM(dom);
      view.dispatch({ selection: { anchor: view.state.doc.lineAt(at).to } });
      view.focus();
    });
    return dom;
  }
  /** Another HTML for the same embed (the note changed): the element stays, only its content is replaced. */
  updateDOM(dom: HTMLElement) {
    dom.innerHTML = this.html();
    renderMermaidIn(dom);
    return true;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 120;
  }
}

/** Cursor strictly inside [from, to] (a cursor right before the block does not open it). */
function inside(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((r) => (r.from > from && r.from < to) || (r.to > from && r.to < to) || (r.from <= from && r.to >= to && r.to > r.from));
}

const defaultTable = (md: string) => renderMarkdown(md);

/**
 * A block the live preview can show as a widget or hide: a table, a ```base block, a foldable callout (from the syntax
 * tree), a base or a note embedded alone on a line, a `%%` comment mark (line by line, no tree).
 */
type Block =
  | { kind: 'table'; from: number; to: number; source: string }
  | { kind: 'base'; from: number; to: number; source: string }
  | { kind: 'view'; from: number; to: number; source: string; view: ViewBlock['kind'] }
  | { kind: 'callout'; from: number; to: number; fold: string }
  | { kind: 'embed'; from: number; to: number; path: string; view?: string }
  | { kind: 'note'; from: number; to: number; source: string; target: string; offset: number }
  | { kind: 'comment'; from: number; to: number };

/** Blocks found line by line (they need no syntax tree): rescanned on the changed lines only. */
const byLine = (b: Block) => b.kind === 'embed' || b.kind === 'note' || b.kind === 'comment';

/**
 * The blocks of a document and where its frontmatter ends (0 without one or without a properties panel). Kept across
 * transactions (Q-206): a selection change only decides which blocks the cursor is in, an edit rescans only the part of
 * the document it can change – before, every key and every cursor move read the whole note (`toString`, the whole
 * syntax tree, every line), 0.4–1.3 s per key in a note of 80 000 lines.
 */
interface Scan {
  blocks: Block[];
  /** End of the frontmatter (up to, not including, the line break after the closing ---), or -1. */
  fmEnd: number;
  /**
   * How far tables and bases are scanned with the parse they have now (a long note is parsed in steps, also without a
   * transaction – the next one brings the further parse along). What lies behind is scanned when it shows up.
   */
  scannedTo: number;
}

/** End of the frontmatter, or -1 – from the first 64 KB only (`sliceString`, not the whole text). */
function frontmatterEnd(state: EditorState): number {
  const fm = frontmatterBlock(state.doc.sliceString(0, 64 * 1024));
  return fm ? state.doc.lineAt(Math.max(0, fm.to - 1)).to : -1;
}

/**
 * Tables and ```base blocks starting in [from, to) – `from` a line start, `to` a line start or past the end – from the
 * syntax tree (top level, as before). Nothing in the frontmatter (`skip`).
 */
function scanTree(state: EditorState, opts: BlockWidgetOptions, from: number, to: number, skip: number): Block[] {
  const out: Block[] = [];
  const doc = state.doc;
  syntaxTree(state).iterate({
    from,
    to: Math.min(to, doc.length),
    enter: (node) => {
      if (node.from < skip) return node.name === 'Document';
      const mine = node.from >= from && node.from < to;
      if (node.name === 'Table') {
        if (mine) {
          const a = doc.lineAt(node.from).from;
          const b = doc.lineAt(node.to).to;
          out.push({ kind: 'table', from: a, to: b, source: doc.sliceString(a, b) });
        }
        return false;
      }
      if (node.name === 'Blockquote') {
        // > [!note]- Titel / > [!note]+ Titel: a callout that folds (the first line is its title).
        const head = mine ? doc.lineAt(node.from) : null;
        const m = head ? /^\s*>\s*\[![\w-]+\]([+-])/.exec(head.text) : null;
        if (head && m) out.push({ kind: 'callout', from: head.from, to: doc.lineAt(node.to).to, fold: m[1] });
        return false;
      }
      if (node.name === 'FencedCode' && (opts.mountBase || opts.mountView)) {
        const info = node.node.getChild('CodeInfo');
        const lang = mine && info ? doc.sliceString(info.from, info.to).trim() : '';
        const text = node.node.getChild('CodeText');
        if (lang === 'base' && opts.mountBase) {
          out.push({ kind: 'base', from: doc.lineAt(node.from).from, to: doc.lineAt(node.to).to, source: text ? doc.sliceString(text.from, text.to) : '' });
        } else if ((lang.toLowerCase() === UI_FENCE || lang.toLowerCase() === APP_FENCE) && opts.mountView && node.node.getChildren('CodeMark').length >= 2) {
          // Only a closed block (an open fence is still being written).
          out.push({ kind: 'view', view: lang.toLowerCase() === UI_FENCE ? 'ui' : 'app', from: doc.lineAt(node.from).from, to: doc.lineAt(node.to).to, source: text ? doc.sliceString(text.from, text.to) : '' });
        }
        return false;
      }
      return node.name === 'Document' || node.name === 'Paragraph' ? undefined : false;
    },
  });
  return out;
}

/**
 * A note embedded alone on a line: `![[Notiz]]`, `![[Notiz#Teil|…]]`, `![[#Teil]]` (a section of this note), or
 * `![](Notiz.md#Teil)`. Not images, bases, PDFs or other files (a target with another file type).
 */
export function noteEmbedLine(line: string): { target: string; offset: number } | null {
  // In a list item (`- ![[Notiz]]`, `1. ![[Notiz]]`) like Obsidian: the embed after the marker (K3).
  const offset = /^\s*(?:[-*+]|\d{1,9}[.)])[ \t]+(?=!\[)/.exec(line)?.[0].length ?? 0;
  const text = line.slice(offset);
  const found = embedTarget(text);
  return found === null ? null : { target: found, offset };
}

function embedTarget(text: string): string | null {
  const wiki = /^\s*!\[\[([^\[\]\n|#]*)(#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?\]\]\s*$/.exec(text);
  if (wiki) {
    const target = wiki[1].trim();
    if (!target && !wiki[2]?.slice(1).trim()) return null;
    // Pictures, media and bases have their own widgets; whether the rest is a note decides the vault (`isNote`).
    const ext = extname(target);
    return IMAGE_EXTENSIONS.includes(ext) || mediaKind(target) || ext === 'base' ? null : target;
  }
  const md = /^\s*!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\)\s*$/.exec(text);
  if (!md) return null;
  const href = md[1] ?? md[2];
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
  let path = href.split('#')[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    /* as written */
  }
  return /\.md$/i.test(path.trim()) ? path.trim() : null;
}

/**
 * Line by line, lines first..last (numbers): ![[x.base]] / ![[x.base#View]] alone on a line (also as a Markdown embed
 * ![](x%20y.base#View)), notes embedded alone on a line, and every `%%` (paired into comments when decorating).
 */
function scanLines(state: EditorState, opts: BlockWidgetOptions, first: number, last: number, skip: number): Block[] {
  const out: Block[] = [];
  let pos = state.doc.line(first).from;
  for (const text of state.doc.iterLines(first, last + 1)) {
    const lineFrom = pos;
    pos += text.length + 1;
    if (lineFrom < skip) continue;
    if (text.includes('%%')) for (let i = text.indexOf('%%'); i >= 0; i = text.indexOf('%%', i + 2)) out.push({ kind: 'comment', from: lineFrom + i, to: lineFrom + i + 2 });
    if (!text.includes('![')) continue;
    const base = opts.mountBase && text.includes('.base') ? baseEmbedLine(text) : null;
    if (base) {
      out.push({ kind: 'embed', from: lineFrom, to: lineFrom + text.length, path: base.path, view: base.view });
      continue;
    }
    const note = opts.renderEmbed ? noteEmbedLine(text) : null;
    if (note) out.push({ kind: 'note', from: lineFrom, to: lineFrom + text.length, source: text.slice(note.offset).trim(), target: note.target, offset: note.offset });
  }
  return out;
}

const byFrom = (a: Block, b: Block) => a.from - b.from;

function fullScan(state: EditorState, opts: BlockWidgetOptions): Scan {
  const fmEnd = opts.mountProperties ? frontmatterEnd(state) : -1;
  const skip = Math.max(0, fmEnd);
  return { blocks: [...scanTree(state, opts, 0, state.doc.length + 1, skip), ...scanLines(state, opts, 1, state.doc.lines, skip)].sort(byFrom), fmEnd, scannedTo: syntaxTree(state).length };
}

/** Where the parse ends for scanning: the end of the note, or the start of the last (maybe unfinished) block parsed. */
function parsedEnd(state: EditorState): number {
  const len = syntaxTree(state).length;
  return len >= state.doc.length ? state.doc.length + 1 : blockStart(state, Math.max(0, len - 1));
}

/** Tree blocks kept outside the scanned ranges, the ranges scanned anew (merged where they touch). */
function rescan(state: EditorState, opts: BlockWidgetOptions, kept: Block[], ranges: [number, number][], skip: number): Block[] {
  const merged: [number, number][] = [];
  for (const [a, b] of ranges.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  const outside = (b: Block) => merged.every(([a, e]) => b.to < a || b.from >= e);
  return [...kept.filter(outside), ...merged.flatMap(([a, e]) => scanTree(state, opts, a, e, skip))];
}

type Tree = ReturnType<typeof syntaxTree>;

/** The first top-level node (child of the document) that ends after `pos` – it contains `pos` or comes after it. */
const topLevelAfter = (tree: Tree, pos: number) => tree.topNode.childAfter(pos);

/** The top-level node at `pos`, or null between blocks. */
function topLevelAt(tree: Tree, pos: number) {
  const node = topLevelAfter(tree, pos);
  return node && node.from <= pos ? node : null;
}

/** Line start at or before `pos`, moved back to the start of the top-level node there (a table starts at its header). */
function blockStart(state: EditorState, pos: number): number {
  const line = state.doc.lineAt(Math.min(pos, state.doc.length));
  const node = topLevelAt(syntaxTree(state), line.from);
  return node && node.from < line.from ? state.doc.lineAt(node.from).from : line.from;
}

/**
 * Where an edit stops mattering: the first top-level node after `pos` (all changes are before it) that the old tree had
 * at the same place, as the same node – the parse is in step again from there. Past the end when there is none (an
 * opened fence changes the rest of the note).
 */
function syncPoint(tr: Transaction, pos: number): number {
  const tree = syntaxTree(tr.state);
  const old = syntaxTree(tr.startState);
  const delta = tr.state.doc.length - tr.startState.doc.length;
  let node = topLevelAfter(tree, pos);
  for (; node; node = node.nextSibling) {
    if (node.from <= pos) continue;
    const before = topLevelAt(old, node.from - delta);
    if (before && before.from === node.from - delta && before.to === node.to - delta && before.name === node.name) return tr.state.doc.lineAt(node.from).from;
  }
  return tr.state.doc.length + 1;
}

/** The blocks after a transaction: the old ones mapped, the part of the document the change can affect scanned anew. */
function updateScan(scan: Scan, tr: Transaction, opts: BlockWidgetOptions): Scan {
  const state = tr.state;
  if (tr.reconfigured) return fullScan(state, opts);
  const skip = Math.max(0, scan.fmEnd);
  if (!tr.docChanged) {
    const before = syntaxTree(tr.startState);
    const tree = syntaxTree(state);
    if (before === tree) return scan;
    // The parser got further (a long note is parsed in steps): tables, bases and callouts from where they were scanned
    // to; the embeds and comment marks (line by line, no tree) stay.
    if (tree.length < before.length || scan.scannedTo > tree.length) return fullScan(state, opts);
    const from = blockStart(state, Math.max(0, scan.scannedTo - 1));
    const end = parsedEnd(state);
    const treeBlocks = scan.blocks.filter((b) => !byLine(b));
    return {
      fmEnd: scan.fmEnd,
      scannedTo: Math.min(end, state.doc.length),
      blocks: [...scan.blocks.filter(byLine), ...rescan(state, opts, treeBlocks, [[from, end]], skip)].sort(byFrom),
    };
  }
  const fmEnd = opts.mountProperties ? frontmatterEnd(state) : -1;
  // The frontmatter changed its extent: everything anew (rare).
  if ((scan.fmEnd < 0) !== (fmEnd < 0) || (fmEnd >= 0 && tr.changes.mapPos(scan.fmEnd, 1) !== fmEnd)) return fullScan(state, opts);
  let lo = Infinity;
  let hi = -1;
  tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => {
    lo = Math.min(lo, fb);
    hi = Math.max(hi, tb);
  });
  const doc = state.doc;
  const firstLine = doc.lineAt(lo);
  const lastLine = doc.lineAt(hi);
  // Tables and bases: from the line before the change (a delimiter row makes the line above a table header), back to
  // its block's start, up to where the parse is in step again.
  let from = blockStart(state, firstLine.number > 1 ? doc.line(firstLine.number - 1).from : 0);
  let to = syncPoint(tr, lastLine.to);
  const mapped = scan.blocks.map((b) => ({ ...b, from: tr.changes.mapPos(b.from, 1), to: tr.changes.mapPos(b.to, -1) }));
  const treeBlocks = mapped.filter((b) => !byLine(b));
  // An old block reaching into the range from before it (or out of it): the range takes it in.
  for (let i = 0; i < 4; i++) {
    const reach = treeBlocks.find((b) => b.from < from && b.to >= from);
    if (!reach) break;
    from = blockStart(state, reach.from);
  }
  for (const b of treeBlocks) if (b.from < to && b.to >= to) to = syncPoint(tr, Math.max(to, b.to));
  // A long note may not be parsed to the end yet: the part past the parse keeps its old blocks (mapped) until the
  // parser gets there – they do not vanish and come back.
  const end = parsedEnd(state);
  const cut = to > end;
  if (cut) to = Math.max(from, end);
  // The parse may have got further than what was scanned without a transaction (the background parser works in
  // steps; this change brings its tree along, Q-206 M1): that part is scanned too.
  const scannedBefore = tr.changes.mapPos(scan.scannedTo, -1);
  const ranges: [number, number][] = [[from, to]];
  const grew = Math.min(end, state.doc.length) > scannedBefore;
  if (grew) ranges.push([blockStart(state, Math.max(0, scannedBefore - 1)), end]);
  // Embeds and comment marks: only the changed lines (they need no tree).
  const embeds = mapped.filter((b) => byLine(b) && (b.to < firstLine.from || b.from > lastLine.to));
  const blocks = [...rescan(state, opts, treeBlocks, ranges, Math.max(0, fmEnd)), ...embeds, ...scanLines(state, opts, firstLine.number, lastLine.number, Math.max(0, fmEnd))];
  const scannedTo = cut || grew ? Math.min(end, state.doc.length) : Math.min(scannedBefore, state.doc.length);
  return { blocks: blocks.sort(byFrom), fmEnd, scannedTo };
}

/** The decorations of the blocks for the current selection – no scanning, one pass over the blocks. */
function decorate(state: EditorState, scan: Scan, opts: BlockWidgetOptions, showSource: boolean, version: number, embeds: EmbedRefresh = { count: 0, epoch: 0 }, raw: number | null = null): DecorationSet {
  const decos: Range<Decoration>[] = [];
  if (scan.fmEnd >= 0 && opts.mountProperties) {
    const end = scan.fmEnd;
    const mode = opts.propertiesMode?.() ?? 'visible';
    if (!showSource && mode !== 'source' && !inside(state, 0, end)) {
      // "Ausgeblendet": the frontmatter disappears until the cursor enters it.
      decos.push((mode === 'hidden' ? Decoration.replace({ block: true }) : Decoration.replace({ widget: new PropertiesWidget(opts.mountProperties), block: true })).range(0, end));
    }
  }
  // %%comments%%: the marks paired in order (none in code); hidden unless the cursor touches them, like Obsidian.
  const hidden: [number, number][] = [];
  const comment = (from: number, to: number) => {
    if (touches(state, from, to)) {
      if (to > from) decos.push(commentMark.range(from, to));
      return;
    }
    const a = state.doc.lineAt(from);
    const z = state.doc.lineAt(to);
    // Whole lines (`%%` … `%%` on lines of their own) vanish with their lines; else the text between the marks.
    const whole = a.number !== z.number && !a.text.slice(0, from - a.from).trim() && !z.text.slice(to - z.from).trim();
    decos.push((whole ? Decoration.replace({ block: true }) : Decoration.replace({})).range(whole ? a.from : from, whole ? z.to : to));
    hidden.push(whole ? [a.from, z.to] : [from, to]);
  };
  let open = -1;
  for (const b of scan.blocks) {
    if (b.kind !== 'comment' || inCode(state, b.from)) continue;
    if (open < 0) open = b.from;
    else {
      comment(open, b.to);
      open = -1;
    }
  }
  // An open `%%` comments out the rest of the note, like in Obsidian (shown while the cursor is in it).
  if (open >= 0) comment(open, state.doc.length);
  /** Nothing is shown of what a hidden comment covers. */
  const commented = (b: Block) => hidden.some(([a, z]) => b.from < z && b.to > a);
  for (const b of scan.blocks) {
    if (b.kind === 'comment' || (hidden.length && commented(b))) continue;
    if (b.kind === 'table') {
      // Always rendered (its cells are edited in place, 2.24) – unless shown as Markdown ("Tabelle als Markdown
      // bearbeiten", or typed as source) until the cursor leaves it.
      if (raw === null || raw < b.from || raw > b.to) decos.push(Decoration.replace({ widget: new TableWidget(b.source, b.from, opts.renderTable ?? defaultTable, opts, version), block: true }).range(b.from, b.to));
    } else if (b.kind === 'base') {
      if (!inside(state, b.from, b.to)) decos.push(Decoration.replace({ widget: new BaseWidget({ source: b.source }, b.from, opts.mountBase!), block: true }).range(b.from, b.to));
    } else if (b.kind === 'view') {
      if (!inside(state, b.from, b.to)) decos.push(Decoration.replace({ widget: new ViewWidget({ kind: b.view, source: b.source, line: state.doc.lineAt(b.from).number - 1 }, b.from, opts.mountView!), block: true }).range(b.from, b.to));
    } else if (b.kind === 'callout') {
      // Folded (`-`, or toggled by a click on the title): only the title line stays, until the cursor goes into the rest.
      const titleEnd = state.doc.lineAt(b.from).to;
      if (b.to > titleEnd && calloutFolded(state, b.from, b.fold) && !touches(state, titleEnd + 1, b.to)) decos.push(Decoration.replace({}).range(titleEnd, b.to));
    } else if (b.kind === 'note') {
      if (opts.renderEmbed && (!b.target || (opts.isNote?.(b.target) ?? true)) && !inside(state, b.from - 1, b.to + 1) && !lineInCode(state, b)) {
        // A list item's own line after its marker; its continuation line ("- Punkt", below "  ![[Notiz]]") after the
        // indentation, like the text of such a line and the reading view (2.19.1, B-4) – not as a block at the left edge.
        const offset = b.offset || continuationIndent(state, b);
        decos.push(Decoration.replace({ widget: new NoteEmbedWidget(b.source, opts.renderEmbed, opts, embeds.count, embeds.epoch, offset > 0), block: offset === 0 }).range(b.from + offset, b.to));
      }
    } else if (!inside(state, b.from - 1, b.to + 1) && !lineInCode(state, b)) decos.push(Decoration.replace({ widget: new BaseWidget({ path: b.path, view: b.view }, b.from, opts.mountBase!), block: true }).range(b.from, b.to));
  }
  return Decoration.set(decos, true);
}

/** A comment shown because the cursor is in it: dimmed like Obsidian's comments in the editor. */
const commentMark = Decoration.mark({ class: 'cm-md-comment' });

/** True if any selection range touches [from, to]. */
function touches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

/** An embed line in a code block (fenced or indented): checked at its first character. */
const lineInCode = (state: EditorState, b: { from: number; to: number }) => inCode(state, b.from + Math.max(0, state.doc.sliceString(b.from, b.to).search(/\S/)));

/**
 * Length of the indentation of an embed line that continues a list item (indented, no marker of its own, in a
 * `ListItem` of the syntax tree), else 0 (2.19.1, B-4).
 */
function continuationIndent(state: EditorState, b: { from: number; to: number }): number {
  const lead = /^[ \t]*/.exec(state.doc.sliceString(b.from, b.to))![0].length;
  if (!lead) return 0;
  for (let n: { name: string; parent: any } | null = syntaxTree(state).resolveInner(b.from + lead, 1); n; n = n.parent) if (n.name === 'ListItem') return lead;
  return 0;
}

/** Inside inline code or a code block (no embeds or comments there). */
function inCode(state: EditorState, pos: number): boolean {
  for (let n: { name: string; parent: any } | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent)
    if (n.name === 'InlineCode' || n.name === 'FencedCode' || n.name === 'CodeBlock') return true;
  return false;
}

export function blockWidgets(opts: BlockWidgetOptions): Extension {
  const source = StateField.define<boolean>({
    create: () => false,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(setFrontmatterSource)) v = e.value;
      return v;
    },
  });
  const refreshes = StateField.define<number>({
    create: () => 0,
    update: (n, tr) => (tr.effects.some((e) => e.is(refreshLivePreview)) ? n + 1 : n),
  });
  const embeds = StateField.define<EmbedRefresh>({
    create: () => ({ count: 0, epoch: 0 }),
    update(v, tr) {
      for (const e of tr.effects)
        if (e.is(refreshEmbeds)) {
          v = { count: v.count + 1, epoch: v.epoch + (e.value.purge ? 1 : 0) };
          // A lock changed: no rendered clear text stays.
          if (e.value.purge && opts.renderEmbed) renders.delete(opts.renderEmbed);
        }
      return v;
    },
  });
  const blocks = StateField.define<Scan>({
    create: (state) => fullScan(state, opts),
    update: (scan, tr) => updateScan(scan, tr, opts),
  });
  const raw = rawTableField(blocks);
  const field = StateField.define<DecorationSet>({
    create: (state) => decorate(state, state.field(blocks), opts, false, 0),
    update(deco, tr) {
      const toggled = tr.effects.some((e) => e.is(setFrontmatterSource));
      // `false`: after a reconfiguration (source mode ↔ live preview) the start state may not have the field yet.
      const refreshed = tr.state.field(refreshes, false) !== tr.startState.field(refreshes, false);
      const scan = tr.state.field(blocks, false);
      if (!scan) return deco;
      const folds = tr.state.field(calloutFolds, false) !== tr.startState.field(calloutFolds, false);
      const embedded = tr.state.field(embeds, false) !== tr.startState.field(embeds, false);
      const rawTable = tr.state.field(raw, false) ?? null;
      if (!tr.selection && !toggled && !refreshed && !folds && !embedded && rawTable === (tr.startState.field(raw, false) ?? null) && scan === tr.startState.field(blocks, false)) return deco;
      return decorate(tr.state, scan, opts, tr.state.field(source, false) ?? false, tr.state.field(refreshes, false) ?? 0, tr.state.field(embeds, false), rawTable);
    },
    // Above the live preview's marks: an embed in a list item or a hidden comment replaces the wikilink markup the
    // live preview hides piece by piece – the other way round CodeMirror cuts the widget out (2.19).
    provide: (f) => Prec.high(EditorView.decorations.from(f)),
  });
  return [source, refreshes, embeds, calloutFolds, blocks, raw, field, tableKeys(blocks, raw)];
}

type BlocksField = StateField<Scan>;

/** The table block containing `pos` (edges included). */
function tableAt(scan: Scan, pos: number): Extract<Block, { kind: 'table' }> | undefined {
  return scan.blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.from <= pos && pos <= b.to);
}

/**
 * Which table shows its Markdown (its start, or null): set by "Tabelle als Markdown bearbeiten" (`editTableSource`)
 * and when the user types into a table's source (the cursor got into it, or the table just came into being while
 * typing its delimiter row) – so a table does not flip to the widget under the typing hand. Cleared when the cursor
 * leaves the table. Pastes and the widget's own edits never switch.
 */
function rawTableField(blocks: BlocksField) {
  return StateField.define<number | null>({
    create: () => null,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(editTableSource)) return e.value;
      const scan = tr.state.field(blocks, false);
      if (!scan) return null;
      const head = tr.state.selection.main.head;
      if (tr.docChanged && !tr.annotation(tableEdit) && (tr.isUserEvent('input') || tr.isUserEvent('delete')) && !tr.isUserEvent('input.paste') && !tr.isUserEvent('input.drop') && !tr.isUserEvent(TABLE_EVENT)) {
        const before = tr.startState.field(blocks, false);
        const now = tableAt(scan, head);
        let typed = false;
        tr.changes.iterChangedRanges((fa, ta) => {
          // A change inside an existing table's source (not the line break right after it: a blank line removed).
          if (before?.blocks.some((b) => b.kind === 'table' && b.from <= fa && ta <= b.to)) typed = true;
        });
        // A table that did not exist before the change (its delimiter row was just completed).
        const born = now && !before?.blocks.some((b) => b.kind === 'table' && tr.changes.mapPos(b.from, -1) === now.from);
        // Text typed on the line right under a table joins it as a row (GFM): the widget would swallow the typing hand
        // – the next key went to the note's end (EV-02). Not when deleting (the blank line under it removed).
        const grown =
          now &&
          tr.isUserEvent('input') &&
          before?.blocks.some((b) => b.kind === 'table' && tr.changes.mapPos(b.from, -1) === now.from && now.to > tr.changes.mapPos(b.to, 1));
        if (now && (typed || born || grown)) return now.from;
      }
      if (v === null || (!tr.docChanged && !tr.selection)) return v;
      const b = tableAt(scan, tr.changes.mapPos(v, -1));
      return b && head >= b.from && head <= b.to ? b.from : null;
    },
  });
}

/**
 * Keys around rendered tables: the arrow keys (and Backspace/Delete on a line next to a table) go into its cells
 * instead of into the hidden source; in a table shown as Markdown, Enter continues the rows and Tab moves between cells.
 */
function tableKeys(blocks: BlocksField, raw: StateField<number | null>): Extension {
  const isRaw = (state: EditorState, b: Block) => {
    const r = state.field(raw, false);
    return r !== null && r !== undefined && r >= b.from && r <= b.to;
  };
  /** A rendered table matching `test` that is drawn in the view. */
  const find = (view: EditorView, test: (b: Block) => boolean): Block | null => {
    const scan = view.state.field(blocks, false);
    if (!scan) return null;
    for (const b of scan.blocks) if (b.kind === 'table' && test(b) && !isRaw(view.state, b) && tableViewAt(view, b.from)) return b;
    return null;
  };
  const ready = (view: EditorView) => {
    const s = view.state.selection;
    return s.ranges.length === 1 && s.main.empty && !view.state.readOnly;
  };
  const x = (view: EditorView) => view.coordsAtPos(view.state.selection.main.head)?.left ?? 0;
  const vertical = (down: boolean) => (view: EditorView) => {
    if (!ready(view)) return false;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const leaves = down ? view.moveVertically(view.state.selection.main, true).head > line.to : view.moveVertically(view.state.selection.main, false).head < line.from;
    const b = find(view, (b) => (down ? (leaves && b.from === line.to + 1) || (b.from <= head && head < b.to) : (leaves && b.to === line.from - 1) || (b.from < head && head <= b.to)));
    if (!b) return false;
    const row = down ? 0 : -1;
    return focusTableCell(view, b.from, row, tableColumnAt(view, b.from, row, x(view)), 'end');
  };
  const sideways = (right: boolean, onlyFilled = false) => (view: EditorView) => {
    if (!ready(view)) return false;
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    if (onlyFilled && !line.length) return false;
    const b = find(view, (b) => (right ? (head === line.to && b.from === head + 1) || (!onlyFilled && head >= b.from && head < b.to) : (head === line.from && b.to === head - 1) || (!onlyFilled && head > b.from && head <= b.to)));
    if (!b) return false;
    return right ? focusTableCell(view, b.from, 0, 0, 'start') : focusTableCell(view, b.from, -1, -1, 'end');
  };
  /** The table shown as Markdown around the cursor, with the cursor's line in it. */
  const rawLine = (view: EditorView) => {
    if (!ready(view)) return null;
    const scan = view.state.field(blocks, false);
    const head = view.state.selection.main.head;
    const b = scan && tableAt(scan, head);
    if (!b || !isRaw(view.state, b)) return null;
    const line = view.state.doc.lineAt(head);
    return { b, line, index: line.number - view.state.doc.lineAt(b.from).number, head };
  };
  const continueRow = (view: EditorView) => {
    const at = rawLine(view);
    if (!at || at.index === 0 || at.head !== at.line.to) return false;
    const table = parseTable(at.b.source);
    const cells = splitRow(at.line.text);
    // Enter in an empty last row ends the table (like an empty list item).
    if (at.index > 1 && at.line.to === at.b.to && cells.every((c) => !c.text)) {
      view.dispatch({ changes: { from: at.line.from, to: at.line.to, insert: '' }, selection: { anchor: at.line.from }, userEvent: 'delete' });
      return true;
    }
    const row = formatRow(Array(table.cols).fill(''), table.indent);
    view.dispatch({ changes: { from: at.line.to, insert: `\n${row}` }, selection: { anchor: at.line.to + 1 + table.indent.length + 2 }, scrollIntoView: true, userEvent: 'input' });
    return true;
  };
  const moveCell = (forward: boolean) => (view: EditorView) => {
    const at = rawLine(view);
    if (!at) return false;
    const doc = view.state.doc;
    const first = doc.lineAt(at.b.from).number;
    const last = doc.lineAt(at.b.to).number;
    /** Cursor at the end of a cell's text (line number, cell index; -1: the last cell). */
    const go = (n: number, i: number) => {
      const line = doc.line(n);
      const cells = splitRow(line.text);
      const cell = cells[i < 0 ? cells.length - 1 : Math.min(i, cells.length - 1)];
      // An empty cell ("|  |"): after its first space, so typed text reads "| x |" and not "|  x|".
      const lead = cell.text ? line.text.slice(cell.from, cell.to).search(/\S|$/) : Math.min(1, cell.to - cell.from);
      const pos = line.from + cell.from + lead + cell.text.length;
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, userEvent: 'select' });
      return true;
    };
    const off = at.head - at.line.from;
    const cells = splitRow(at.line.text);
    const i = Math.max(0, cells.findIndex((c) => off >= c.from && off <= c.to));
    if (forward) {
      if (i + 1 < cells.length) return go(at.line.number, i + 1);
      const next = at.line.number + 1 === first + 1 ? first + 2 : at.line.number + 1;
      if (next <= last) return go(next, 0);
      const table = parseTable(at.b.source);
      const row = formatRow(Array(table.cols).fill(''), table.indent);
      view.dispatch({ changes: { from: at.b.to, insert: `\n${row}` }, selection: { anchor: at.b.to + 1 + table.indent.length + 2 }, scrollIntoView: true, userEvent: 'input' });
      return true;
    }
    if (i > 0) return go(at.line.number, i - 1);
    const prev = at.line.number - 1 === first + 1 ? first : at.line.number - 1;
    return prev >= first ? go(prev, -1) : true;
  };
  /**
   * Typing with the cursor at a rendered table's start (no blank line above it – right under a heading or front matter,
   * at the note's start – e.g. after an undo restored the cursor there): the text goes into a new line above the table.
   * The browser would put it into the hidden source's edge – it landed under the table as a new row (EV-07).
   */
  const typeAbove = EditorView.domEventHandlers({
    beforeinput(e, view) {
      // Only the editor's own text (`hasFocus`: the content itself, not a cell being edited).
      if (e.inputType !== 'insertText' || !e.data || !view.hasFocus || !ready(view)) return false;
      const head = view.state.selection.main.head;
      if (!find(view, (b) => b.from === head)) return false;
      e.preventDefault();
      view.dispatch({ changes: { from: head, insert: `${e.data}\n` }, selection: { anchor: head + e.data.length }, scrollIntoView: true, userEvent: 'input.type' });
      return true;
    },
  });
  return Prec.high([
    typeAbove,
    keymap.of([
      { key: 'ArrowDown', run: vertical(true) },
      { key: 'ArrowUp', run: vertical(false) },
      { key: 'ArrowRight', run: sideways(true) },
      { key: 'ArrowLeft', run: sideways(false) },
      { key: 'Delete', run: sideways(true, true) },
      { key: 'Backspace', run: sideways(false, true) },
      { key: 'Enter', run: continueRow },
      { key: 'Tab', run: moveCell(true), shift: moveCell(false) },
    ]),
  ]);
}

class TopWidget extends WidgetType {
  constructor(readonly mount: (dom: HTMLElement) => () => void) {
    super();
  }
  eq() {
    return true;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-top-widget';
    const unmount = this.mount(dom);
    // The content is rendered asynchronously (React). The cursor layer is only redrawn on selection or
    // geometry changes it notices, so a cursor drawn before the title had its height (a new note) would
    // stay inside the title: redraw it once the size is known.
    const resize =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (view.dom.isConnected) view.dispatch({ selection: view.state.selection });
          });
    resize?.observe(dom);
    mounted.set(dom, () => {
      resize?.disconnect();
      unmount();
    });
    return dom;
  }
  destroy(dom: HTMLElement) {
    mounted.get(dom)?.();
    mounted.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
}

/** Block above the first line that scrolls with the text (inline title of the note). */
export function topWidget(mount: (dom: HTMLElement) => () => void): Extension {
  const deco = Decoration.set([Decoration.widget({ widget: new TopWidget(mount), block: true, side: -1 }).range(0)]);
  // Block decorations must come from a state field (not from a view plugin).
  return StateField.define<DecorationSet>({ create: () => deco, update: (d) => d, provide: (f) => EditorView.decorations.from(f) });
}
