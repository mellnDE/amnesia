import { describe, expect, it } from 'vitest';
import { matchOffsets, openReadingFind, stepIndex } from '../src/workspace/reading-find';

describe('Q-40: Cmd/Ctrl+F in the reading view searches the note', () => {
  it('finds all places case-insensitively (also across line breaks), offsets in the text', () => {
    expect(matchOffsets('Äpfel und äpfel, ÄPFEL', 'äpfel')).toEqual([
      { from: 0, to: 5 },
      { from: 10, to: 15 },
      { from: 17, to: 22 },
    ]);
    expect(matchOffsets('ein\nWort hier', 'ein Wort')).toEqual([{ from: 0, to: 8 }]);
    expect(matchOffsets('a.b', '.')).toEqual([{ from: 1, to: 2 }]);
    expect(matchOffsets('text', '  ')).toEqual([]);
  });

  it('Enter / Shift+Enter step through the places and wrap around', () => {
    expect(stepIndex(0, 3, false)).toBe(1);
    expect(stepIndex(2, 3, false)).toBe(0);
    expect(stepIndex(0, 3, true)).toBe(2);
    expect(stepIndex(-1, 0, false)).toBe(-1);
  });

  it('without a reading view of the note Cmd+F falls back to the vault search', () => {
    expect(openReadingFind('Nicht offen.md')).toBe(false);
  });
});

describe('Q-40: places across text nodes (binary search)', () => {
  it('finds the node of an offset; a match end stays in the node it covers', async () => {
    const { nodeIndexAt } = await import('../src/workspace/reading-find');
    const starts = [0, 5, 9, 9, 20];
    expect(nodeIndexAt(starts, 0)).toBe(0);
    expect(nodeIndexAt(starts, 4)).toBe(0);
    expect(nodeIndexAt(starts, 5)).toBe(1);
    expect(nodeIndexAt(starts, 5, true)).toBe(0);
    expect(nodeIndexAt(starts, 9)).toBe(3);
    expect(nodeIndexAt(starts, 25)).toBe(4);
    expect(nodeIndexAt([0], 3)).toBe(0);
  });
});
