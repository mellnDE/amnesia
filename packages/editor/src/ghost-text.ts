import { completionStatus } from '@codemirror/autocomplete';
import { Prec, StateEffect, StateField, Transaction, type EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, type ViewUpdate } from '@codemirror/view';
import { GHOST_CONTEXT_CHARS, t as tr } from '@vault/shared';

/**
 * Writing suggestions (2.19, K9, ghost text): after a pause in typing at the end of a line the host asks a model for
 * a short continuation, shown in grey behind the cursor. Tab takes it, Mod+→ one word, Escape or typing on drops it;
 * a new keystroke stops the request still running. On touch a chip "Übernehmen" (and a swipe to the right) takes it.
 * Never in code, frontmatter or a read-only note; the host decides the rest (`enabled`: setting, protected notes).
 */
export interface GhostTextOptions {
  /** The continuation of `before` (the text up to the cursor, its end); '' = none. Aborted when the user goes on. */
  fetch: (before: string, signal: AbortSignal) => Promise<string>;
  /** Pause after the last keystroke (ms). */
  delay: () => number;
  /** Suggestions may be asked for now (setting on, note not protected …). */
  enabled: (state: EditorState) => boolean;
  /** Positions where none is offered (code, frontmatter); set by `ghostText` in index.ts. */
  skip?: (state: EditorState, pos: number) => boolean;
}

export interface GhostSuggestion {
  pos: number;
  text: string;
}

/** Shows a suggestion at `pos` (or none). */
export const setGhost = StateEffect.define<GhostSuggestion | null>();

export const ghostField = StateField.define<GhostSuggestion | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (!value) return value;
    // The user moved the cursor or typed: gone (typing on discards it, like in the preview).
    if (tr.selection || (tr.docChanged && tr.annotation(Transaction.userEvent) !== undefined)) return null;
    if (tr.docChanged) {
      // Somebody else edited (collaboration): kept when it was elsewhere.
      if (tr.changes.touchesRange(value.pos)) return null;
      return { ...value, pos: tr.changes.mapPos(value.pos, 1) };
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (g) => (g ? Decoration.set([Decoration.widget({ widget: new GhostWidget(g.text), side: 1 }).range(g.pos)]) : Decoration.none)),
});

class GhostWidget extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  eq(other: GhostWidget) {
    return other.text === this.text;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-ghost';
    const text = document.createElement('span');
    text.className = 'cm-ghost-text';
    text.textContent = this.text;
    text.setAttribute('aria-hidden', 'true');
    wrap.appendChild(text);
    // Touch: the chip takes it (shown by CSS only for coarse pointers), a swipe to the right too.
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'cm-ghost-accept';
    chip.textContent = tr('Übernehmen');
    chip.setAttribute('aria-label', tr('Vorschlag übernehmen'));
    chip.addEventListener('mousedown', (e) => e.preventDefault());
    chip.addEventListener('click', (e) => {
      e.preventDefault();
      acceptGhost(view);
      view.focus();
    });
    wrap.appendChild(chip);
    let startX: number | null = null;
    wrap.addEventListener('touchstart', (e) => (startX = e.touches[0]?.clientX ?? null), { passive: true });
    wrap.addEventListener('touchend', (e) => {
      const endX = e.changedTouches[0]?.clientX;
      if (startX !== null && endX !== undefined && endX - startX > 40) {
        acceptGhost(view);
        view.focus();
      }
      startX = null;
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** Blank, or only quote marks and a list or task mark ("- ", "1. ", "- [ ] ", "> - "); linear (no overlapping runs). */
const MARK_ONLY = /^[\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[^\]]\]\s*)?)?$/;

/**
 * Where a suggestion may go now, else null: one empty cursor at the end of a line with text before it (only spaces
 * after it), an editable note, no open completion, not in code or frontmatter (`skip`), and `enabled`.
 */
export function ghostPosition(state: EditorState, o: Pick<GhostTextOptions, 'enabled' | 'skip'>): number | null {
  const ranges = state.selection.ranges;
  if (ranges.length !== 1 || !ranges[0].empty || state.readOnly) return null;
  const pos = ranges[0].head;
  const line = state.doc.lineAt(pos);
  if (line.text.slice(pos - line.from).trim()) return null;
  // Only a list, task or quote mark before the cursor: none (Tab indents there, K1).
  if (MARK_ONLY.test(line.text.slice(0, pos - line.from))) return null;
  if (completionStatus(state) !== null) return null;
  if (o.skip?.(state, pos) || !o.enabled(state)) return null;
  return pos;
}

/** What the suggestion logic needs of a view (tests pass a stand-in). */
export interface GhostView {
  readonly state: EditorState;
  /** An input method is composing (IME): no request, nothing shown (K2). */
  readonly composing?: boolean;
  dispatch(spec: TransactionSpec): void;
}

/** Takes the suggestion (all of it, or its next word with `word`); false when there is none at the cursor. */
export function acceptGhost(view: GhostView, word = false): boolean {
  const g = view.state.field(ghostField, false);
  if (!g) return false;
  const sel = view.state.selection.main;
  if (!sel.empty || sel.head !== g.pos) {
    view.dispatch({ effects: setGhost.of(null) });
    return false;
  }
  const part = word ? (/^\s*\S+/.exec(g.text)?.[0] ?? g.text) : g.text;
  const rest = g.text.slice(part.length);
  const at = g.pos + part.length;
  view.dispatch({
    changes: { from: g.pos, insert: part },
    selection: { anchor: at },
    userEvent: 'input.complete',
    effects: setGhost.of(rest.trim() ? { pos: at, text: rest } : null),
    scrollIntoView: true,
  });
  return true;
}

/** Drops the suggestion; false when there was none (Escape goes on to the next handler then). */
export function dismissGhost(view: GhostView): boolean {
  if (!view.state.field(ghostField, false)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  return true;
}

/** Asks after a pause in typing; a new keystroke, a cursor move or the end of the view stops the request. */
export class GhostRequests {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private ctrl: AbortController | null = null;

  constructor(
    private view: GhostView,
    private o: GhostTextOptions,
  ) {}

  update(u: Pick<ViewUpdate, 'transactions' | 'docChanged' | 'selectionSet'>) {
    const typed = u.transactions.some((tr) => tr.isUserEvent('input.type'));
    const own = u.transactions.some((tr) => tr.annotation(Transaction.userEvent) !== undefined);
    if ((u.docChanged && own) || u.selectionSet || this.view.composing) this.cancel();
    if (u.docChanged && typed && !this.view.composing) this.timer = setTimeout(() => void this.ask(), Math.max(0, this.o.delay()));
  }

  private cancel() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.ctrl?.abort();
    this.ctrl = null;
  }

  private async ask() {
    this.timer = null;
    const state = this.view.state;
    if (this.view.composing) return;
    const pos = ghostPosition(state, this.o);
    if (pos === null) return;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    let text = '';
    try {
      text = await this.o.fetch(state.sliceDoc(Math.max(0, pos - GHOST_CONTEXT_CHARS), pos), ctrl.signal);
    } catch {
      return;
    }
    if (this.ctrl === ctrl) this.ctrl = null;
    // Only for exactly the state it was asked for.
    if (ctrl.signal.aborted || this.view.composing || this.view.state.doc !== state.doc || this.view.state.selection.main.head !== pos || !text.trim()) return;
    this.view.dispatch({ effects: setGhost.of({ pos, text }) });
  }

  destroy() {
    this.cancel();
  }
}

export function ghostTextExtension(o: GhostTextOptions): Extension {
  return [
    ghostField,
    ViewPlugin.define((view) => new GhostRequests(view, o)),
    Prec.highest(
      keymap.of([
        { key: 'Tab', run: (v) => acceptGhost(v) },
        { key: 'Mod-ArrowRight', run: (v) => acceptGhost(v, true) },
        { key: 'Escape', run: dismissGhost },
      ]),
    ),
  ];
}
