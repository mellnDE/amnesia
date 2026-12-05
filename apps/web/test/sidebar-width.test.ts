import { describe, expect, it } from 'vitest';
import { COLLAPSE_BELOW, dragWidth, SIDEBAR_WIDTHS } from '../src/lib/sidebar-width';

describe('side columns (2.13.1)', () => {
  it('keeps a dragged width within its bounds and folds away when dragged very narrow', () => {
    const left = SIDEBAR_WIDTHS.left;
    expect(dragWidth(333.4, left)).toEqual({ width: 333, collapse: false });
    expect(dragWidth(9999, left)).toEqual({ width: left.max, collapse: false });
    expect(dragWidth(170, left)).toEqual({ width: left.min, collapse: false });
    expect(dragWidth(COLLAPSE_BELOW - 1, left)).toEqual({ width: left.min, collapse: true });
    for (const spec of Object.values(SIDEBAR_WIDTHS)) {
      expect(spec.fallback).toBeGreaterThanOrEqual(spec.min);
      expect(spec.fallback).toBeLessThanOrEqual(spec.max);
      expect(spec.min).toBeGreaterThan(COLLAPSE_BELOW);
    }
  });
});
