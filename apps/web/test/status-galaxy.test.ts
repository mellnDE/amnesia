import { describe, expect, it } from 'vitest';
import { figure, frame, MORPH_S, STARS, STATUS_MODES } from '../src/screens/ai/status-galaxy';

describe('status galaxy (2.13.1)', () => {
  it('draws every figure from the same stars, with the core first (the constellation has none)', () => {
    for (const mode of STATUS_MODES)
      for (const t of [0, 0.37, 1.2, 5.9, 123.4]) {
        const stars = figure(mode, t);
        expect(stars).toHaveLength(STARS);
        for (const s of stars) for (const v of [s.x, s.y, s.r, s.o]) expect(Number.isFinite(v)).toBe(true);
        expect(stars.every((s) => Math.abs(s.x) <= 1.01 && Math.abs(s.y) <= 1.01)).toBe(true);
        if (mode !== 'tool') expect(stars[0]).toMatchObject({ x: 0, y: 0 });
      }
  });

  it('gives each phase a figure of its own', () => {
    const at = (mode: (typeof STATUS_MODES)[number]) => JSON.stringify(figure(mode, 2));
    expect(new Set(STATUS_MODES.map(at)).size).toBe(STATUS_MODES.length);
  });

  it('morphs: the stars fly from one figure into the next', () => {
    const t = 3;
    expect(frame('wait', 'search', t, t)).toEqual(figure('wait', t));
    expect(frame('wait', 'search', t - MORPH_S, t)).toEqual(figure('search', t));
    // Halfway every star lies between its two places.
    const mid = frame('wait', 'search', t - MORPH_S / 2, t);
    const [a, b] = [figure('wait', t), figure('search', t)];
    mid.forEach((s, i) => {
      expect(s.x).toBeGreaterThanOrEqual(Math.min(a[i].x, b[i].x) - 1e-9);
      expect(s.x).toBeLessThanOrEqual(Math.max(a[i].x, b[i].x) + 1e-9);
    });
  });

  it('cross-fades the lines of the figures that have some', () => {
    const drawn: number[] = [];
    const lines = { line: (_x1: number, _y1: number, _x2: number, _y2: number, alpha: number) => void drawn.push(alpha) };
    frame('wait', 'search', 0, 0.25, lines);
    const half = Math.max(...drawn);
    drawn.length = 0;
    frame('search', 'search', 0, 0.25, lines);
    expect(Math.max(...drawn)).toBeGreaterThan(half);
    drawn.length = 0;
    frame('wait', 'think', 0, 2, lines);
    expect(drawn).toHaveLength(0);
  });
});
