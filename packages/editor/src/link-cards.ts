import { syntaxTree } from '@codemirror/language';
import { Prec, StateField, type EditorState, type Extension, type Range, type Transaction } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { linkPreviewsOffIn, plainLinkLine, standaloneLink } from '@vault/shared';

/**
 * Link cards in the live preview (2.24): a web link alone on a line (`standaloneLink`, the same rule as the reading
 * view and AI answers) is shown as a card – a block widget like tables and embeds. With the cursor in the line (arrow
 * keys, a click on "Bearbeiten") the address shows as text; leaving the line brings the card back. The Markdown never
 * changes (in Obsidian it stays a link). Off for a note with `linkvorschau: false` in its properties.
 */

export interface LinkCardControl {
  /** Puts the cursor at the end of the link's line. */
  edit: () => void;
  /** Rewrites the line as a plain link (`<url>` / `[Titel](<url>)`); null in a read-only note. */
  plain: (() => void) | null;
}

export interface LinkCardMount {
  update: (spec: { url: string; label: string }) => void;
  destroy: () => void;
}

export interface LinkCardOptions {
  /** Draws the card into `dom` (the app's component: loading, card, plain link on failure). */
  mount: (dom: HTMLElement, spec: { url: string; label: string }, control: LinkCardControl) => LinkCardMount;
  /** Cards wanted at all (user setting and the admin's switch); asked at every redraw. */
  enabled?: () => boolean;
}

interface LinkLine {
  from: number;
  to: number;
  url: string;
  label: string;
}

interface Scan {
  lines: LinkLine[];
  /** `linkvorschau: false` in the note's properties. */
  off: boolean;
}

/** Candidates of lines first..last (numbers): the line rule only; code and frontmatter are judged when decorating. */
function scanLines(state: EditorState, first: number, last: number): LinkLine[] {
  const out: LinkLine[] = [];
  let pos = state.doc.line(first).from;
  for (const text of state.doc.iterLines(first, last + 1)) {
    const from = pos;
    pos += text.length + 1;
    if (text.length < 10 || !text.includes('http')) continue;
    const link = standaloneLink(text);
    if (link) out.push({ from, to: from + text.length, url: link.url, label: link.label });
  }
  return out;
}

const offIn = (state: EditorState) => linkPreviewsOffIn(state.doc.sliceString(0, Math.min(state.doc.length, 64 * 1024)));

function fullScan(state: EditorState): Scan {
  return { lines: state.doc.length ? scanLines(state, 1, state.doc.lines) : [], off: offIn(state) };
}

/** After an edit: the old lines mapped, the changed lines scanned anew (a key never reads the whole note). */
function updateScan(scan: Scan, tr: Transaction): Scan {
  if (!tr.docChanged) return scan;
  const doc = tr.state.doc;
  let lo = Infinity;
  let hi = -1;
  tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => {
    lo = Math.min(lo, fb);
    hi = Math.max(hi, tb);
  });
  const first = doc.lineAt(lo);
  const last = doc.lineAt(hi);
  const kept = scan.lines
    .map((l) => ({ ...l, from: tr.changes.mapPos(l.from, 1), to: tr.changes.mapPos(l.to, -1) }))
    .filter((l) => l.to < first.from || l.from > last.to);
  const lines = [...kept, ...scanLines(tr.state, first.number, last.number)].sort((a, b) => a.from - b.from);
  // The properties are at the top: only a change there can switch the note's cards.
  return { lines, off: lo < 64 * 1024 ? offIn(tr.state) : scan.off };
}

/** Inside code, a code block, the frontmatter, a quote or a list (only a line of its own paragraph counts). */
function excluded(state: EditorState, l: LinkLine): boolean {
  const tree = syntaxTree(state);
  // Not parsed this far yet (the parser stops after its time budget): no card until the tree covers the line –
  // otherwise a link in a code block would flash as a card. The field rescans when the tree grows.
  if (tree.length < l.to) return true;
  const lead = state.doc.sliceString(l.from, l.to).search(/\S/);
  for (let n: { name: string; parent: any } | null = tree.resolveInner(l.from + Math.max(0, lead), 1); n; n = n.parent)
    if (/^(InlineCode|FencedCode|CodeBlock|HTMLBlock|Blockquote|ListItem|FrontMatter|Table|CommentBlock)$/.test(n.name)) return true;
  return false;
}

/** True if any selection range touches [from, to] (the cursor in the line shows its address). */
function touches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((r) => r.from <= to && r.to >= from);
}

/** End of the frontmatter block (`---` … `---` at the very top), or -1. */
function frontmatterEnd(state: EditorState): number {
  if (!state.doc.sliceString(0, 4).startsWith('---')) return -1;
  const head = state.doc.sliceString(0, Math.min(state.doc.length, 64 * 1024));
  const m = /\n---[ \t]*(\n|$)/.exec(head.slice(3));
  return m ? m.index + 3 + 4 : -1;
}

const handles = new WeakMap<HTMLElement, { mount: LinkCardMount; at: { from: number } }>();

class LinkCardWidget extends WidgetType {
  constructor(
    readonly url: string,
    readonly label: string,
    readonly from: number,
    readonly opts: LinkCardOptions,
  ) {
    super();
  }
  eq(other: LinkCardWidget) {
    return other.url === this.url && other.label === this.label && other.from === this.from;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-link-widget link-widget-line';
    const at = { from: this.from };
    // The line where the card is now (2.26: from the DOM like the embeds – the stored position could lag behind).
    const line = () => {
      let pos = at.from;
      if (dom.isConnected) {
        try {
          pos = view.posAtDOM(dom);
        } catch {
          /* not in the view */
        }
      }
      return view.state.doc.lineAt(Math.min(pos, view.state.doc.length));
    };
    const control: LinkCardControl = {
      edit: () => {
        // Focus first (2.26): focusing may read the browser's old selection into the editor – after it, the cursor
        // goes into the link's line and stays there.
        view.focus();
        view.dispatch({ selection: { anchor: line().to }, scrollIntoView: true, userEvent: 'select' });
      },
      plain: view.state.readOnly
        ? null
        : () => {
            if (view.state.readOnly) return;
            const l = line();
            const text = plainLinkLine(l.text);
            if (text !== null) view.dispatch({ changes: { from: l.from, to: l.to, insert: text }, userEvent: 'input' });
          },
    };
    handles.set(dom, { mount: this.opts.mount(dom, { url: this.url, label: this.label }, control), at });
    return dom;
  }
  // Another line position or text of the same kind: the card stays and gets the new address.
  updateDOM(dom: HTMLElement) {
    const h = handles.get(dom);
    if (!h) return false;
    h.at.from = this.from;
    h.mount.update({ url: this.url, label: this.label });
    return true;
  }
  destroy(dom: HTMLElement) {
    handles.get(dom)?.mount.destroy();
    handles.delete(dom);
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    // 2.26: posts and pages with numbers are a line taller than before.
    return 120;
  }
}

function decorate(state: EditorState, scan: Scan, opts: LinkCardOptions): DecorationSet {
  if (scan.off || !scan.lines.length || opts.enabled?.() === false) return Decoration.none;
  const fm = frontmatterEnd(state);
  const decos: Range<Decoration>[] = [];
  for (const l of scan.lines) {
    if (l.from <= fm || touches(state, l.from, l.to) || excluded(state, l)) continue;
    decos.push(Decoration.replace({ widget: new LinkCardWidget(l.url, l.label, l.from, opts), block: true }).range(l.from, l.to));
  }
  return Decoration.set(decos, true);
}

/** The link card widgets of the live preview (put next to `blockWidgets`). */
export function linkCards(opts: LinkCardOptions): Extension {
  const lines = StateField.define<Scan>({
    create: (state) => fullScan(state),
    update: (scan, tr) => (tr.reconfigured ? fullScan(tr.state) : updateScan(scan, tr)),
  });
  const field = StateField.define<DecorationSet>({
    create: (state) => decorate(state, state.field(lines), opts),
    update(deco, tr) {
      const scan = tr.state.field(lines, false);
      if (!scan) return deco;
      // Selection, text, a further parse (code blocks known now) or a refresh of the live preview.
      if (!tr.selection && !tr.docChanged && !tr.reconfigured && syntaxTree(tr.state) === syntaxTree(tr.startState) && !tr.effects.length) return deco;
      return decorate(tr.state, scan, opts);
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  /**
   * Arrow up/down (2.26, T4): the line next to the cursor shown as a card is entered (its address shows) instead of
   * being jumped over – CodeMirror moves by height and passed a card whose block it measured as one step.
   */
  const vertical =
    (down: boolean) =>
    (view: EditorView): boolean => {
      const sel = view.state.selection.main;
      if (!sel.empty || view.state.selection.ranges.length > 1) return false;
      const doc = view.state.doc;
      const line = doc.lineAt(sel.head);
      // Only from the line's edge in that direction (inside a wrapped line the motion stays within it).
      const moved = view.moveVertically(sel, down);
      if (doc.lineAt(moved.head).number === line.number) return false;
      const n = line.number + (down ? 1 : -1);
      if (n < 1 || n > doc.lines) return false;
      const next = doc.line(n);
      let card = false;
      view.state.field(field).between(next.from, next.to, (from, to) => {
        if (from === next.from && to === next.to) card = true;
      });
      if (!card) return false;
      view.dispatch({ selection: { anchor: down ? next.from : next.to }, scrollIntoView: true, userEvent: 'select' });
      return true;
    };
  return [
    lines,
    field,
    Prec.high(
      keymap.of([
        { key: 'ArrowDown', run: vertical(true) },
        { key: 'ArrowUp', run: vertical(false) },
      ]),
    ),
  ];
}
