import { describe, expect, it } from 'vitest';
import { edgeSpeed, gridTarget, moveIndex, reorderRange, reorderShifts, rowTarget, type Box } from '../src/lib/reorder';

/** A row of tabs with the given widths, no gaps. */
function row(widths: number[], gap = 0): Box[] {
  let x = 0;
  return widths.map((w) => {
    const b = { left: x, top: 0, width: w, height: 30 };
    x += w + gap;
    return b;
  });
}

/** A grid of `n` cells, `cols` per line, 100×80 with a gap of 10. */
function grid(n: number, cols: number): Box[] {
  return Array.from({ length: n }, (_, i) => ({ left: (i % cols) * 110, top: Math.floor(i / cols) * 90, width: 100, height: 80 }));
}

describe('reorder (2.24): range by group', () => {
  it('keeps pinned items in front and the others behind them', () => {
    const pinned = [true, true, false, false, false];
    expect(reorderRange(pinned, 0)).toEqual([0, 1]);
    expect(reorderRange(pinned, 1)).toEqual([0, 1]);
    expect(reorderRange(pinned, 3)).toEqual([2, 4]);
    expect(reorderRange([false, false], 1)).toEqual([0, 1]);
    expect(reorderRange([], 0)).toEqual([0, 0]);
  });
});

describe('reorder (2.24): row target', () => {
  const boxes = row([100, 150, 80, 120]); // mids 50, 175, 290, 390
  it('counts the other items whose middle lies left of the ghost centre', () => {
    expect(rowTarget(boxes, 0, 60, [0, 3])).toBe(0);
    expect(rowTarget(boxes, 0, 180, [0, 3])).toBe(1);
    expect(rowTarget(boxes, 0, 300, [0, 3])).toBe(2);
    expect(rowTarget(boxes, 0, 999, [0, 3])).toBe(3);
    expect(rowTarget(boxes, 3, 10, [0, 3])).toBe(0);
    expect(rowTarget(boxes, 3, 200, [0, 3])).toBe(2);
  });
  it('stays within the range (pinned tabs in front)', () => {
    expect(rowTarget(boxes, 3, 0, [2, 3])).toBe(2);
    expect(rowTarget(boxes, 2, 999, [2, 3])).toBe(3);
    expect(rowTarget(boxes, 0, 999, [0, 1])).toBe(1);
  });
});

describe('reorder (2.24): grid target', () => {
  const boxes = grid(7, 3);
  it('takes the nearest slot, across lines', () => {
    // From the first cell to the middle of the second line.
    expect(gridTarget(boxes, 0, 160, 130, [0, 6])).toBe(4);
    // Last cell up to the first.
    expect(gridTarget(boxes, 6, 40, 30, [0, 6])).toBe(0);
    // Hardly moved: stays.
    expect(gridTarget(boxes, 2, 255, 45, [0, 6])).toBe(2);
    // Below the incomplete last line: its cell.
    expect(gridTarget(boxes, 0, 120, 260, [0, 6])).toBe(6);
  });
  it('only within the range', () => {
    expect(gridTarget(boxes, 4, 40, 30, [3, 6])).toBe(3);
    expect(gridTarget(boxes, 4, 4, 4, [4, 4])).toBe(4);
  });
});

describe('reorder (2.24): shifts', () => {
  it('row: the items in between give way by the dragged width, the gap moves by theirs', () => {
    const boxes = row([100, 150, 80, 120], 4);
    const s = reorderShifts(boxes, 0, 2, 'x');
    expect(s.map((p) => p.x)).toEqual([150 + 4 + 80 + 4, -104, -104, 0]);
    const back = reorderShifts(boxes, 3, 1, 'x');
    expect(back.map((p) => p.x)).toEqual([0, 124, 124, -(150 + 4 + 80 + 4)]);
    expect(reorderShifts(boxes, 1, 1, 'x').every((p) => p.x === 0 && p.y === 0)).toBe(true);
  });
  it('grid: each item takes its neighbour\'s slot, the gap the target slot', () => {
    const boxes = grid(5, 3);
    const s = reorderShifts(boxes, 1, 3, 'grid');
    expect(s[0]).toEqual({ x: 0, y: 0 });
    expect(s[1]).toEqual({ x: -110, y: 90 }); // gap into slot 3 (next line, first column)
    expect(s[2]).toEqual({ x: -110, y: 0 }); // into slot 1
    expect(s[3]).toEqual({ x: 220, y: -90 }); // into slot 2 (line above, last column)
    expect(s[4]).toEqual({ x: 0, y: 0 });
    const up = reorderShifts(boxes, 4, 0, 'grid');
    expect(up[0]).toEqual({ x: 110, y: 0 });
    expect(up[2]).toEqual({ x: -220, y: 90 });
    expect(up[4]).toEqual({ x: -110, y: -90 });
  });
});

describe('reorder (2.24): helpers', () => {
  it('moveIndex', () => {
    expect(moveIndex(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveIndex(['a', 'b', 'c', 'd'], 3, 0)).toEqual(['d', 'a', 'b', 'c']);
    expect(moveIndex(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
  it('edgeSpeed scrolls near the edges, faster the closer', () => {
    expect(edgeSpeed(500, 0, 1000)).toBe(0);
    expect(edgeSpeed(5, 0, 1000)).toBeLessThan(0);
    expect(edgeSpeed(995, 0, 1000)).toBeGreaterThan(0);
    expect(Math.abs(edgeSpeed(1, 0, 1000))).toBeGreaterThan(Math.abs(edgeSpeed(30, 0, 1000)));
    expect(edgeSpeed(-50, 0, 1000)).toBe(-14);
  });
});
