import { syntaxTree } from '@codemirror/language';
import { RangeSetBuilder, StateEffect, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/**
 * Hanging indent for list items (2.20): a long item wraps under its text, not under the start of the line – like
 * Obsidian. The text start is measured in the rendered line (indentation, tabs, bullet widget, checkbox and a
 * proportional font make it impossible to compute), then the line gets a matching padding and negative text indent.
 */

/** "  - [ ] text", "1. text", "> - text" is not a list line here (quotes have their own padding). */
const ITEM_RE = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(\[[^\]\n]\][ \t]+)?/;

const remeasure = StateEffect.define<null>();
const indentMark = Decoration.mark({ class: 'cm-list-indent' });

/** Where the text of a list item starts on its line (null: no list item there). */
export function listTextStart(state: EditorState, lineFrom: number): number | null {
  const line = state.doc.lineAt(lineFrom);
  const m = ITEM_RE.exec(line.text);
  if (!m || m[0].length >= line.length) return null;
  // Only real list items of the Markdown tree (not inside code blocks or front matter).
  let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(line.from + m[1].length, 1);
  for (; node; node = node.parent) if (node.name === 'ListItem') return line.from + m[0].length;
  return null;
}

export function listHang(): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet = Decoration.none;
      /** Measured indents by line start (px). */
      widths = new Map<number, number>();
      constructor(readonly view: EditorView) {
        this.measure();
      }
      /** Width of the content at the last measure: a height-only geometry change (images loading) needs no new measure. */
      width = -1;
      update(u: ViewUpdate) {
        if (u.docChanged) this.widths = new Map([...this.widths].flatMap(([pos, w]) => (pos <= u.startState.doc.length ? [[u.changes.mapPos(pos, -1), w] as [number, number]] : [])));
        const own = u.transactions.some((t) => t.effects.some((e) => e.is(remeasure)));
        // The parser may turn "- " into a bullet widget later (the tree changes without a doc change).
        const parsed = syntaxTree(u.startState) !== syntaxTree(u.state);
        if (u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || parsed || own) {
          this.decorations = this.build(u.state);
          if (!own) this.measure();
        } else if (u.geometryChanged) {
          // Only a new width needs a new measure – read in the measure phase (2.24): `clientWidth` here forced a
          // layout of the whole editor on every update (a big table widget made each key ~10 ms slower).
          this.measure(true);
        }
      }
      build(state: EditorState): DecorationSet {
        const b = new RangeSetBuilder<Decoration>();
        for (const { from, to } of this.view.visibleRanges)
          for (let pos = from; pos <= to; ) {
            const line = state.doc.lineAt(pos);
            const w = this.widths.get(line.from);
            if (w && listTextStart(state, line.from) !== null) {
              b.add(line.from, line.from, Decoration.line({ attributes: { class: 'cm-list-hang', style: `--list-hang: ${w}px` } }));
              // Tabs of the indentation in a box of their own: their stops do not move with the padding.
              const lead = /^[ \t]*/.exec(line.text)![0].length;
              if (lead) b.add(line.from, line.from + lead, indentMark);
            }
            pos = line.to + 1;
          }
        return b.finish();
      }
      measure(ifResized = false) {
        this.view.requestMeasure({
          key: ifResized ? 'resize' : this,
          read: (view) => {
            const width = view.contentDOM.clientWidth;
            if (ifResized && width === this.width) return null;
            this.width = width;
            const out = new Map<number, number>();
            const state = view.state;
            for (const { from, to } of view.visibleRanges)
              for (let pos = from; pos <= to; ) {
                const line = state.doc.lineAt(pos);
                const start = listTextStart(state, line.from);
                if (start !== null) {
                  const text = view.coordsAtPos(start, 1);
                  const dom = view.domAtPos(start).node;
                  const el = (dom.nodeType === 1 ? (dom as HTMLElement) : dom.parentElement)?.closest('.cm-line') as HTMLElement | null;
                  if (text && el) {
                    const box = el.getBoundingClientRect();
                    // Padding and the negative indent cancel out on the first visual line: it always starts at the
                    // line's left edge, whatever indent is applied in the DOM right now. (2.20 added the stored width to
                    // the padding read here – a second read in the same frame saw the new width with the old padding
                    // and doubled the indent until the next click.)
                    // The text starts on the first visual line (else the marker alone fills it: nothing to align).
                    if (text.top - box.top < text.bottom - text.top) {
                      const w = Math.round(text.left - box.left);
                      if (w > 0 && w < 600) out.set(line.from, w);
                    }
                  }
                }
                pos = line.to + 1;
              }
            return out;
          },
          write: (out, view) => {
            if (!out) return;
            const same = out.size === this.widths.size && [...out].every(([k, v]) => Math.abs((this.widths.get(k) ?? -9) - v) < 1);
            if (same) return;
            this.widths = out;
            // Not from inside the measure phase (CodeMirror refuses an update there).
            queueMicrotask(() => {
              if (view.dom.isConnected) view.dispatch({ effects: remeasure.of(null) });
            });
          },
        });
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** Padding moves the wrapped lines in, the negative indent keeps the first line where it was. */
export const listHangTheme = EditorView.baseTheme({
  // The editor's lines have no padding of their own (editorTheme).
  '.cm-line.cm-list-hang': { paddingLeft: 'var(--list-hang) !important', textIndent: 'calc(-1 * var(--list-hang))' },
  // text-indent is inherited: inline blocks inside (bullet, checkbox, the indentation box) would move by it.
  '.cm-list-hang *': { textIndent: '0' },
  '.cm-list-hang .cm-list-indent': { display: 'inline-block', whiteSpace: 'pre' },
});
