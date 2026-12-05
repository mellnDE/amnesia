import { afterEach, describe, expect, it, vi } from 'vitest';
import { columnTarget, flipReorder, reorderShifts, type Box } from '../src/lib/reorder';
import { COLUMN_SLIDE, columnCells, columnDragCss, columnFlipCss } from '../src/workspace/bases/column-shift';

/** A column of items with the given heights and a gap between them (like the groups of the start page). */
function column(heights: number[], gap = 0): Box[] {
  let y = 0;
  return heights.map((h) => {
    const b = { left: 0, top: y, width: 300, height: h };
    y += h + gap;
    return b;
  });
}

describe('reorder (2.25.1): column target', () => {
  const boxes = column([400, 40, 40], 20); // tops 0, 420, 480

  it('stays in place without a move', () => {
    expect(columnTarget(boxes, 0, 0, [0, 2])).toBe(0);
    expect(columnTarget(boxes, 2, 480, [0, 2])).toBe(2);
  });

  it('swaps a tall item with a short neighbour once its bottom passes the neighbour’s middle', () => {
    // Bottom of the tall item at 400 + 41 = 441 > middle of the second (440): it goes after it.
    expect(columnTarget(boxes, 0, 39, [0, 2])).toBe(0);
    expect(columnTarget(boxes, 0, 41, [0, 2])).toBe(1);
    expect(columnTarget(boxes, 0, 101, [0, 2])).toBe(2);
  });

  it('moves a short item up once its top passes the middle of an item above', () => {
    // Middle of the tall item: 200; of the second: 440.
    expect(columnTarget(boxes, 2, 441, [0, 2])).toBe(2);
    expect(columnTarget(boxes, 2, 439, [0, 2])).toBe(1);
    expect(columnTarget(boxes, 2, 199, [0, 2])).toBe(0);
  });

  it('keeps to its range (fixed sections after the groups)', () => {
    expect(columnTarget(boxes, 0, 2000, [0, 1])).toBe(1);
    expect(columnTarget(boxes, 1, -500, [1, 2])).toBe(1);
  });
});

describe('reorder (2.25.1): column shifts', () => {
  it('moves the items in between by the height of the dragged one plus the gap, the gap by theirs', () => {
    const boxes = column([100, 40, 60], 10);
    expect(reorderShifts(boxes, 0, 2, 'y')).toEqual([
      { x: 0, y: 40 + 10 + 60 + 10 },
      { x: 0, y: -110 },
      { x: 0, y: -110 },
    ]);
    expect(reorderShifts(boxes, 2, 0, 'y')).toEqual([
      { x: 0, y: 70 },
      { x: 0, y: 70 },
      { x: 0, y: -(100 + 10 + 40 + 10) },
    ]);
    expect(reorderShifts(boxes, 1, 1, 'y')).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ]);
  });
});

/**
 * Gegenprüfung A (AV-03): a drop in a file tree with 2 000 rows froze the page for 0.8–1.4 s – `flipReorder` read each
 * row's rect right after writing the transform of the one before (a style recalculation per row) and slid all 2 000
 * rows, also those off screen. Minimal fake DOM (the web tests run without one).
 */
describe('reorder (2.25.1): FLIP of long lists', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads all rects before writing a transform and slides only rows on screen', () => {
    const log: string[] = [];
    let observed: (() => void) | null = null;
    vi.stubGlobal('document', { documentElement: { classList: { contains: () => false } } });
    vi.stubGlobal('innerHeight', 800);
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(cb: () => void) {
          observed = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const ROW = 28;
    const make = (i: number) => {
      const style: Record<string, string> = {};
      const el = {
        key: `N${i}`,
        top: i * ROW,
        getAttribute: (k: string) => (k === 'data-reorder-key' ? el.key : null),
        removeAttribute: () => {},
        getBoundingClientRect: () => (log.push('read'), { left: 0, top: el.top, width: 200, height: ROW }),
        style: new Proxy(style, {
          set: (o, k: string, v: string) => ((o[k] = v), k === 'transform' && v && log.push('write'), true),
        }),
      };
      return el;
    };
    let els = Array.from({ length: 2000 }, (_, i) => make(i));
    const root = {
      querySelectorAll: () => els,
      removeAttribute: () => {},
      get offsetWidth() {
        return 0;
      },
    } as unknown as HTMLElement;
    // The first row moves to the end: all others go up by one row.
    flipReorder(root, () => {
      els = [...els.slice(1), els[0]];
      els.forEach((el, i) => (el.top = i * ROW));
    });
    log.length = 0;
    observed!();
    const firstWrite = log.indexOf('write');
    expect(firstWrite).toBeGreaterThan(0);
    expect(log.slice(firstWrite).includes('read')).toBe(false);
    // On screen (800 px / 28 px ≈ 29 rows, plus the moved one coming from the top): not 2 000.
    const slid = els.filter((el) => (el.style as Record<string, string>).transition?.startsWith('transform'));
    expect(slid.length).toBeGreaterThan(20);
    expect(slid.length).toBeLessThan(40);
  });
});

/**
 * Gegenprüfung A, Nachtrag (AV-05): the cells of a base table follow their column heads through one stylesheet –
 * one `nth-child` rule per shifted column instead of a transform per cell.
 */
describe('reorder (2.25.1): table columns follow their heads', () => {
  const heads = [
    { transform: '', gap: false },
    { transform: 'translate(120px, 0px)', gap: true },
    { transform: 'translate(-90px, 0px)', gap: false },
  ];

  it('shifts each column’s cells like its head and makes the dragged one a gap', () => {
    const css = columnDragCss('bt1', heads, true);
    expect(css).toContain(`${columnCells('bt1', 0)} { transition: ${COLUMN_SLIDE}; }`);
    expect(css).toContain(`${columnCells('bt1', 2)} { transform: translate(120px, 0px); }`);
    expect(css).toContain(`${columnCells('bt1', 3)} { transform: translate(-90px, 0px); }`);
    expect(css).not.toContain(':nth-child(1) {');
    expect(css).toContain(`${columnCells('bt1', 2, ' > *')} { visibility: hidden; }`);
    // Only data and summary rows of this table (group headings span all columns).
    expect(columnCells('bt1', 2)).toBe('table[data-cols="bt1"] > :is(tbody, tfoot) > :is(tr[data-path], tr.base-summary-row) > td:nth-child(2)');
  });

  it('without sliding (reduced motion, or the drag is over) no transition; nothing shifted → empty', () => {
    expect(columnDragCss('bt1', heads, false)).not.toContain('transition');
    expect(columnDragCss('bt1', [{ transform: '', gap: false }], false)).toBe('');
  });

  it('starts the FLIP of the cells where their column was (unmoved columns stay out)', () => {
    const css = columnFlipCss('bt2', [0, -130.5, 0.2, 130.5]);
    expect(css.split('\n')).toEqual([
      `${columnCells('bt2', 2)} { transform: translate(-130.5px, 0px); transition: none; }`,
      `${columnCells('bt2', 4)} { transform: translate(130.5px, 0px); transition: none; }`,
    ]);
  });
});
