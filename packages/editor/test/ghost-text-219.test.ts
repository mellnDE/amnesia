import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { acceptGhost, dismissGhost, ghostField, ghostPosition, GhostRequests, setGhost, type GhostTextOptions } from '../src/ghost-text';
import { inCode, inFrontmatter } from '../src/index';

/** 2.19, K9: writing suggestions (ghost text) – where they may go, taking and dropping them, the request timing. */

const skip = (s: EditorState, p: number) => inCode(s, p) || inFrontmatter(s, p);
const on = { enabled: () => true, skip };

function state(doc: string, at = doc.length, readOnly = false) {
  return EditorState.create({ doc, selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage }), ghostField, EditorState.readOnly.of(readOnly)] });
}

/** A stand-in for the view: keeps the state, records transactions. */
class FakeView {
  trs: Transaction[] = [];
  constructor(public state: EditorState) {}
  dispatch(spec: TransactionSpec) {
    const tr = this.state.update(spec);
    this.trs.push(tr);
    this.state = tr.state;
    return tr;
  }
}

describe('where a suggestion may go', () => {
  it('only at the end of a line with text, one empty cursor, editable', () => {
    expect(ghostPosition(state('Die Löcher müssen frostfrei sein, also'), on)).toBe(38);
    // Spaces after the cursor count as the end.
    expect(ghostPosition(state('Satz   ', 4), on)).toBe(4);
    expect(ghostPosition(state('Mitten im Satz', 6), on)).toBeNull();
    expect(ghostPosition(state('Text\n'), on)).toBeNull();
    expect(ghostPosition(state('Text', 4, true), on)).toBeNull();
    expect(ghostPosition(EditorState.create({ doc: 'abc def', selection: { anchor: 0, head: 3 } }), on)).toBeNull();
    expect(ghostPosition(state('Text'), { ...on, enabled: () => false })).toBeNull();
  });

  it('not after a mere list, task or quote mark (Tab indents there, K1); linear on long runs', () => {
    for (const doc of ['- ', '  * ', '1. ', '12) ', '- [ ] ', '- [x] ', '> ', '> - ', '>> 3. [ ] ']) expect(ghostPosition(state(doc), on), JSON.stringify(doc)).toBeNull();
    for (const doc of ['- Kies', '1. Beton', '- [ ] Dach', '> Zitat']) expect(ghostPosition(state(doc), on), doc).toBe(doc.length);
    // Long runs of spaces and quote marks finish (the mark check has no overlapping runs).
    const t0 = performance.now();
    for (const doc of ['- ' + ' '.repeat(50_000) + 'x', '>'.repeat(50_000) + ' - x', ' '.repeat(50_000) + '-x']) ghostPosition(state(doc), on);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it('never in code blocks, inline code or the frontmatter', () => {
    expect(ghostPosition(state('```js\nconst a ='), on)).toBeNull();
    const fence = '```\ncode\n```\nDanach Text';
    expect(ghostPosition(state(fence), on)).toBe(fence.length);
    expect(ghostPosition(state('Ein `code'), on)).toBe(9);
    expect(ghostPosition(state('Ein `code` hier `x', 13), on)).toBeNull();
    const fm = '---\ntitle: Haus\n---\nText';
    expect(ghostPosition(state(fm, 14), on)).toBeNull();
    expect(ghostPosition(state(fm), on)).toBe(fm.length);
  });
});

describe('taking and dropping a suggestion', () => {
  it('Tab takes all of it at the cursor, Mod+→ one word at a time, Escape drops it', () => {
    const v = new FakeView(state('Die Löcher sind'));
    v.dispatch({ effects: setGhost.of({ pos: 15, text: ' mindestens 80 cm tief.' }) });
    expect(acceptGhost(v, true)).toBe(true);
    expect(v.state.doc.toString()).toBe('Die Löcher sind mindestens');
    expect(v.state.field(ghostField)).toEqual({ pos: 26, text: ' 80 cm tief.' });
    expect(v.state.selection.main.head).toBe(26);
    expect(v.trs.at(-1)!.isUserEvent('input.complete')).toBe(true);
    expect(acceptGhost(v)).toBe(true);
    expect(v.state.doc.toString()).toBe('Die Löcher sind mindestens 80 cm tief.');
    expect(v.state.field(ghostField)).toBeNull();
    // Nothing to take: Tab goes on to the indentation.
    expect(acceptGhost(v)).toBe(false);
    v.dispatch({ effects: setGhost.of({ pos: v.state.doc.length, text: ' Ende' }) });
    expect(dismissGhost(v)).toBe(true);
    expect(v.state.field(ghostField)).toBeNull();
    expect(dismissGhost(v)).toBe(false);
  });

  it('typing on or moving the cursor drops it; an edit of somebody else elsewhere keeps it', () => {
    const v = new FakeView(state('Hallo Welt'));
    v.dispatch({ effects: setGhost.of({ pos: 10, text: ' da draußen' }) });
    v.dispatch({ changes: { from: 0, insert: 'X' } });
    expect(v.state.field(ghostField)).toEqual({ pos: 11, text: ' da draußen' });
    v.dispatch({ changes: { from: 11, insert: '!' }, userEvent: 'input.type' });
    expect(v.state.field(ghostField)).toBeNull();
    v.dispatch({ effects: setGhost.of({ pos: 12, text: ' weiter' }) });
    v.dispatch({ selection: { anchor: 3 } });
    expect(v.state.field(ghostField)).toBeNull();
    // A cursor away from it: not taken, and gone.
    v.dispatch({ effects: setGhost.of({ pos: 12, text: ' weiter' }) });
    expect(acceptGhost({ state: v.state.update({ selection: { anchor: 2 } }).state, dispatch: (s) => v.dispatch(s) })).toBe(false);
  });
});

describe('asking after a pause', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const type = (v: FakeView, r: GhostRequests, text: string) => {
    const tr = v.dispatch({ changes: { from: v.state.doc.length, insert: text }, selection: { anchor: v.state.doc.length + text.length }, userEvent: 'input.type' });
    r.update({ transactions: [tr], docChanged: true, selectionSet: true });
  };

  it('asks once typing pauses, with the text before the cursor, and shows the answer', async () => {
    const asked: string[] = [];
    const o: GhostTextOptions = { ...on, delay: () => 600, fetch: async (before) => (asked.push(before), ' und weiter') };
    const v = new FakeView(state('Anfang'));
    const r = new GhostRequests(v, o);
    type(v, r, ' a');
    await vi.advanceTimersByTimeAsync(300);
    type(v, r, 'b');
    await vi.advanceTimersByTimeAsync(599);
    expect(asked).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toEqual(['Anfang ab']);
    expect(v.state.field(ghostField)).toEqual({ pos: 9, text: ' und weiter' });
    r.destroy();
  });

  it('a new keystroke stops the running request; a late answer for an old state is not shown', async () => {
    const signals: AbortSignal[] = [];
    let release: (s: string) => void = () => {};
    const o: GhostTextOptions = {
      ...on,
      delay: () => 300,
      fetch: (_b, signal) => {
        signals.push(signal);
        return new Promise((res) => (release = res));
      },
    };
    const v = new FakeView(state('Text'));
    const r = new GhostRequests(v, o);
    type(v, r, ' x');
    await vi.advanceTimersByTimeAsync(300);
    expect(signals).toHaveLength(1);
    type(v, r, 'y');
    expect(signals[0].aborted).toBe(true);
    release(' alt');
    await vi.advanceTimersByTimeAsync(0);
    expect(v.state.field(ghostField)).toBeNull();
    r.destroy();
  });

  it('neither asks nor shows anything while an input method composes (K2)', async () => {
    let calls = 0;
    let answer: (s: string) => void = () => {};
    const v = new FakeView(state('Text')) as FakeView & { composing: boolean };
    v.composing = true;
    const r = new GhostRequests(v, { ...on, delay: () => 10, fetch: () => (calls++, new Promise<string>((res) => (answer = res))) });
    type(v, r, ' あ');
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toBe(0);
    // Composing starts again while the answer is on its way: not shown.
    v.composing = false;
    type(v, r, 'い');
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toBe(1);
    v.composing = true;
    answer(' weiter');
    await vi.advanceTimersByTimeAsync(0);
    expect(v.state.field(ghostField)).toBeNull();
    r.destroy();
  });

  it('asks nothing in code, mid-line, for empty answers or when switched off', async () => {
    let calls = 0;
    const fetch = async () => (calls++, '');
    const v = new FakeView(state('```\nx'));
    const r = new GhostRequests(v, { ...on, delay: () => 10, fetch });
    type(v, r, 'y');
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toBe(0);
    const w = new FakeView(state('Text'));
    const q = new GhostRequests(w, { ...on, delay: () => 10, fetch });
    type(w, q, ' z');
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toBe(1);
    expect(w.state.field(ghostField)).toBeNull();
    const off = new FakeView(state('Text'));
    const p = new GhostRequests(off, { ...on, enabled: () => false, delay: () => 10, fetch });
    type(off, p, ' z');
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toBe(1);
    // A pasted text or a remote change does not ask.
    const tr = w.state.update({ changes: { from: 0, insert: 'P' }, userEvent: 'input.paste' });
    w.state = tr.state;
    q.update({ transactions: [tr], docChanged: true, selectionSet: false });
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toBe(1);
    for (const x of [r, q, p]) x.destroy();
  });
});
