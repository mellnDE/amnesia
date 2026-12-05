import { Facet, Prec, StateEffect, StateField, type EditorState, type Extension, type Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view';
import { wordDiff, type DiffPart } from './word-diff.js';

/**
 * The result of a text action on a selection (2.15.0, variant 1+2 chosen by the user): while it streams and for
 * translations or summaries a card below the selection; for "Korrigieren"/"Umformulieren" the changes right in the
 * text (struck out and inserted, like tracked changes) with a bar below. The document only changes when the user
 * takes the result. The range follows edits (also of others); when its text changed, the result is "stale".
 */
export interface AiResult {
  id: number;
  from: number;
  to: number;
  original: string;
  /** The result so far. */
  text: string;
  done: boolean;
  error: string | null;
  /** `diff`: shown as changes in the text once done. */
  mode: 'card' | 'diff';
  label: string;
}

/** Shows a new result (or none). */
export const setAiResult = StateEffect.define<AiResult | null>();
/** Updates the result with this id (text arriving, done, error). */
export const patchAiResult = StateEffect.define<Partial<AiResult> & { id: number }>();

/** Builds the card or the bar below the selection; `stale`: the selected text changed meanwhile. */
export type AiResultRender = (view: EditorView, result: AiResult, info: { stale: boolean; diff: DiffPart[] | null }) => HTMLElement;
const renderFacet = Facet.define<AiResultRender, AiResultRender | null>({ combine: (v) => v[0] ?? null });

export const aiResultField = StateField.define<AiResult | null>({
  create: () => null,
  update(value, tr) {
    let v = value;
    if (v && tr.docChanged) {
      const from = tr.changes.mapPos(v.from, 1);
      const to = Math.max(from, tr.changes.mapPos(v.to, -1));
      v = { ...v, from, to };
    }
    for (const e of tr.effects) {
      if (e.is(setAiResult)) v = e.value;
      else if (e.is(patchAiResult) && v && v.id === e.value.id) v = { ...v, ...e.value };
    }
    return v;
  },
});

/** Whether the selected text is still what the action got. */
export function aiResultStale(state: EditorState, r: AiResult): boolean {
  return state.doc.sliceString(r.from, r.to) !== r.original;
}

/** The diff of a finished result in `diff` mode (null otherwise). */
function diffOf(state: EditorState, r: AiResult): DiffPart[] | null {
  return r.mode === 'diff' && r.done && !r.error && !aiResultStale(state, r) ? wordDiff(r.original, r.text) : null;
}

class PanelWidget extends WidgetType {
  constructor(
    readonly result: AiResult,
    readonly stale: boolean,
    readonly diff: DiffPart[] | null,
  ) {
    super();
  }
  eq(o: PanelWidget) {
    const a = this.result;
    const b = o.result;
    return a.id === b.id && a.text === b.text && a.done === b.done && a.error === b.error && a.label === b.label && this.stale === o.stale && !!this.diff === !!o.diff;
  }
  toDOM(view: EditorView) {
    const render = view.state.facet(renderFacet);
    const dom = render ? render(view, this.result, { stale: this.stale, diff: this.diff }) : document.createElement('div');
    dom.classList.add('cm-ai-result');
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}

class InsertWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(o: InsertWidget) {
    return o.text === this.text;
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = 'cm-ai-ins';
    span.textContent = this.text;
    return span;
  }
}

const sourceMark = Decoration.mark({ class: 'cm-ai-source' });
const delMark = Decoration.mark({ class: 'cm-ai-del' });

function decorations(state: EditorState): DecorationSet {
  const r = state.field(aiResultField, false);
  if (!r) return Decoration.none;
  const stale = aiResultStale(state, r);
  const diff = diffOf(state, r);
  const ranges: Range<Decoration>[] = [];
  if (diff) {
    let at = r.from;
    for (const p of diff) {
      if (p.type === 'same') at += p.text.length;
      else if (p.type === 'del') {
        ranges.push(delMark.range(at, at + p.text.length));
        at += p.text.length;
      } else ranges.push(Decoration.widget({ widget: new InsertWidget(p.text), side: 1 }).range(at));
    }
  } else if (r.to > r.from && !stale) ranges.push(sourceMark.range(r.from, r.to));
  const lineEnd = state.doc.lineAt(r.to).to;
  ranges.push(Decoration.widget({ widget: new PanelWidget(r, stale, diff), block: true, side: 1 }).range(lineEnd));
  return Decoration.set(ranges, true);
}

/** Puts the result in place of the selection (one undoable change). */
export function acceptAiResult(view: EditorView): boolean {
  const r = view.state.field(aiResultField, false);
  if (!r || !r.done || r.error || aiResultStale(view.state, r)) return false;
  view.dispatch({ changes: { from: r.from, to: r.to, insert: r.text }, selection: { anchor: r.from + r.text.length }, effects: setAiResult.of(null), userEvent: 'input.ai' });
  return true;
}

/** Inserts the result below the selection (a new paragraph). */
export function insertAiResultBelow(view: EditorView): boolean {
  const r = view.state.field(aiResultField, false);
  if (!r || !r.done || r.error) return false;
  const end = view.state.doc.lineAt(r.to).to;
  // Trailing line breaks cut in a loop: `/\n+$/` is quadratic on long runs (S-68).
  let cut = r.text.length;
  while (cut > 0 && r.text[cut - 1] === '\n') cut--;
  const insert = `\n\n${r.text.slice(0, cut)}`;
  view.dispatch({ changes: { from: end, insert }, selection: { anchor: end + insert.length }, effects: setAiResult.of(null), userEvent: 'input.ai' });
  return true;
}

export function clearAiResult(view: EditorView) {
  if (view.state.field(aiResultField, false)) view.dispatch({ effects: setAiResult.of(null) });
}

/** The editor part of the text actions: field, decorations, Esc to close; `render` builds card and bar. */
export function aiResult(render: AiResultRender): Extension {
  return [
    aiResultField,
    renderFacet.of(render),
    EditorView.decorations.compute([aiResultField], decorations),
    Prec.high(
      keymap.of([
        {
          key: 'Escape',
          run: (view) => {
            if (!view.state.field(aiResultField, false)) return false;
            clearAiResult(view);
            return true;
          },
        },
      ]),
    ),
  ];
}
