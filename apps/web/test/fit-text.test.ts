import { describe, expect, it } from 'vitest';
import { fitSize } from '../src/lib/fit-text';

describe('one-line text that fits (2.13.1)', () => {
  it('keeps the size while the text fits', () => {
    expect(fitSize(38, 16, 38, 700, 640)).toBe(38);
    expect(fitSize(38, 16, 38, 700, 700)).toBe(38);
  });

  it('shrinks in proportion to the room, rounded down', () => {
    expect(fitSize(38, 16, 38, 700, 760)).toBe(35);
    expect(fitSize(38, 16, 38, 700, 760) * (760 / 38)).toBeLessThanOrEqual(700);
  });

  it('never goes below the minimum nor above the start size', () => {
    expect(fitSize(38, 16, 38, 200, 900)).toBe(16);
    expect(fitSize(38, 16, 20, 700, 701)).toBeLessThanOrEqual(38);
    expect(fitSize(38, 16, 38, 0, 500)).toBe(38);
  });
});
