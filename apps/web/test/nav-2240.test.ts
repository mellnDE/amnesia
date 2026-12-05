import { describe, expect, it } from 'vitest';
import { firstResult, navStep } from '../src/lib/result-nav';
import { keepNoteOff, noteGoesAlong, noteKey } from '../src/workspace/ai-panel';

/** 2.24, user findings N-01 (× on the note chip of the AI panel) and N-02 (keyboard in the search results). */

describe('N-02: arrow keys through search results', () => {
  it('↓ from the input takes the first, ↑ the last; past an end it goes back to the input', () => {
    expect(navStep(-1, 4, 'ArrowDown')).toBe(0);
    expect(navStep(0, 4, 'ArrowDown')).toBe(1);
    expect(navStep(3, 4, 'ArrowDown')).toBe(-1);
    expect(navStep(-1, 4, 'ArrowUp')).toBe(3);
    expect(navStep(2, 4, 'ArrowUp')).toBe(1);
    expect(navStep(0, 4, 'ArrowUp')).toBe(-1);
  });
  it('a full round in either direction comes back to the input', () => {
    let at = -1;
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) seen.push((at = navStep(at, 4, 'ArrowDown')!));
    expect(seen).toEqual([0, 1, 2, 3, -1]);
    for (let i = 0; i < 5; i++) at = navStep(at, 4, 'ArrowUp')!;
    expect(at).toBe(-1);
  });
  it('Home/End only while an option is highlighted (in the input they move the caret)', () => {
    expect(navStep(2, 5, 'Home')).toBe(0);
    expect(navStep(2, 5, 'End')).toBe(4);
    expect(navStep(-1, 5, 'Home')).toBeNull();
    expect(navStep(-1, 5, 'End')).toBeNull();
  });
  it('other keys are left alone; no results keep the input; a shrunk list is clamped', () => {
    expect(navStep(1, 4, 'Tab')).toBeNull();
    expect(navStep(1, 4, 'a')).toBeNull();
    expect(navStep(-1, 0, 'ArrowDown')).toBe(-1);
    expect(navStep(-1, 0, 'Home')).toBeNull();
    // The highlighted "+ N weitere" disappeared and the list got shorter: the step starts from the last one.
    expect(navStep(7, 3, 'ArrowUp')).toBe(1);
    expect(navStep(7, 3, 'ArrowDown')).toBe(-1);
  });
});

describe('N-01: the open note as context of the AI panel', () => {
  it('goes along unless its chip was removed', () => {
    const a = noteKey('v1', 'Reise.md');
    expect(noteGoesAlong(a, null)).toBe(true);
    expect(noteGoesAlong(a, a)).toBe(false);
    expect(noteGoesAlong(null, null)).toBe(false);
    // Same path in another vault is another note.
    expect(noteGoesAlong(noteKey('v2', 'Reise.md'), a)).toBe(true);
  });
  it('the removal holds for that note only; opening another note brings the context back', () => {
    const a = noteKey('v1', 'Reise.md');
    const b = noteKey('v1', 'Koffer.md');
    expect(keepNoteOff(a, a)).toBe(a);
    expect(keepNoteOff(a, b)).toBeNull();
    expect(keepNoteOff(a, null)).toBeNull();
    expect(keepNoteOff(null, a)).toBeNull();
  });
});

describe('R2-F03: Enter without a highlighted option', () => {
  /** A result list as a stand-in for the DOM: the first element of each class in document order. */
  const list = (...classes: string[]) => ({ querySelector: (sel: string) => (classes.includes(sel.slice(1)) ? { cls: sel.slice(1) } : null) }) as unknown as ParentNode;
  it('opens the first note hit, not the vault heading above it', () => {
    expect(firstResult(list('search-vault-name', 'search-hit'))).toEqual({ cls: 'search-hit' });
  });
  it('a vault whose name matched comes first; the heading only without hits; nothing without results', () => {
    expect(firstResult(list('vault-row', 'search-vault-name', 'search-hit'))).toEqual({ cls: 'vault-row' });
    expect(firstResult(list('search-vault-name'))).toEqual({ cls: 'search-vault-name' });
    expect(firstResult(list())).toBeNull();
    expect(firstResult(null)).toBeNull();
  });
});
