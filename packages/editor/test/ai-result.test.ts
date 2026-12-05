import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { aiResultField, aiResultStale, patchAiResult, setAiResult, type AiResult } from '../src/ai-result';
import { changeCount, wordDiff, type DiffPart } from '../src/word-diff';

/** 2.15.0: text actions on a selection – the word diff and the result that follows edits. */

const join = (parts: DiffPart[], keep: 'del' | 'ins') => parts.filter((p) => p.type === 'same' || p.type === keep).map((p) => p.text).join('');

describe('word diff', () => {
  it('marks changed words and keeps both texts', () => {
    const a = 'Das ist eine Notitz mit Fehlern.';
    const b = 'Das ist eine Notiz mit Fehlern.';
    const d = wordDiff(a, b);
    expect(d).toEqual([
      { type: 'same', text: 'Das ist eine ' },
      { type: 'del', text: 'Notitz' },
      { type: 'ins', text: 'Notiz' },
      { type: 'same', text: ' mit Fehlern.' },
    ]);
    expect(changeCount(d)).toBe(1);
  });

  it('joins a phrase replaced word by word into one change; texts round-trip', () => {
    const a = 'Die Fähre fährt jeden Abend um 14 Uhr.';
    const b = 'Die Fähre fährt täglich um 14 Uhr.';
    const d = wordDiff(a, b);
    expect(d.filter((p) => p.type !== 'same')).toEqual([
      { type: 'del', text: 'jeden Abend' },
      { type: 'ins', text: 'täglich' },
    ]);
    for (const [x, y] of [
      [a, b],
      ['', 'neu'],
      ['alt', ''],
      ['a, b; c!', 'a b c?'],
      ['Zeile 1\nZeile 2', 'Zeile 1\n\nZeile 2 neu'],
    ]) {
      const parts = wordDiff(x, y);
      expect(join(parts, 'del')).toBe(x);
      expect(join(parts, 'ins')).toBe(y);
    }
  });

  it('stays fast for long texts (coarse middle)', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ');
    const b = Array.from({ length: 3000 }, (_, i) => `v${i}`).join(' ');
    const t = Date.now();
    const d = wordDiff(a, b);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(join(d, 'ins')).toBe(b);
  });
});

describe('the result of a text action in the editor', () => {
  const result = (over: Partial<AiResult> = {}): AiResult => ({ id: 1, from: 4, to: 10, original: 'Notitz', text: '', done: false, error: null, mode: 'diff', label: 'Korrigieren', ...over });

  it('follows edits before it, takes patches of its id only, turns stale when its text changes', () => {
    let state = EditorState.create({ doc: 'Die Notitz hier', extensions: [aiResultField] });
    state = state.update({ effects: setAiResult.of(result()) }).state;
    state = state.update({ effects: [patchAiResult.of({ id: 1, text: 'Notiz', done: true }), patchAiResult.of({ id: 2, text: 'falsch' })] }).state;
    expect(state.field(aiResultField)).toMatchObject({ text: 'Notiz', done: true });
    state = state.update({ changes: { from: 0, insert: 'Oh, ' } }).state;
    expect(state.field(aiResultField)).toMatchObject({ from: 8, to: 14 });
    expect(aiResultStale(state, state.field(aiResultField)!)).toBe(false);
    state = state.update({ changes: { from: 9, to: 10, insert: 'X' } }).state;
    expect(aiResultStale(state, state.field(aiResultField)!)).toBe(true);
    state = state.update({ effects: setAiResult.of(null) }).state;
    expect(state.field(aiResultField)).toBeNull();
  });
});
