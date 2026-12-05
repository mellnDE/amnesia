import { describe, expect, it } from 'vitest';
import {
  drawLiveFigure,
  drawPillMax,
  drawSliderFigure,
  PILL_MAX_SPILL,
  type LiveFigureState,
} from '../src/screens/ai/theme-figures';

/** R5-W05 / R7-W02 / R7-L02 / R7-L08: Natur figures, slider stems, and Live-Mode canvas caching. */
function recorder() {
  const calls: string[] = [];
  const ops: { fn: string; args: unknown[] }[] = [];
  const sets: { key: string; value: unknown }[] = [];
  const grad = { addColorStop: () => {} };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      return (...args: unknown[]) => {
        calls.push(key);
        ops.push({ fn: key, args });
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return grad;
        return undefined;
      };
    },
    set(target, key, value) {
      if (typeof key === 'string') {
        sets.push({ key, value });
        target[key] = value;
      }
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls, ops, sets };
}

const opts = (level: number) => ({ w: 140 + 2 * PILL_MAX_SPILL, h: 30 + 2 * PILL_MAX_SPILL, spill: PILL_MAX_SPILL, t: 1234, level, color: '#fcc419', still: false });

describe('pill at the highest level (Natur)', () => {
  it('draws for honey and leaf, nothing for Space and Classic or when faded out', () => {
    for (const style of ['honey', 'leaf'] as const) {
      const r = recorder();
      drawPillMax(r.ctx, style, opts(1));
      expect(r.calls.length).toBeGreaterThan(20);
    }
    for (const style of ['space', 'classic'] as const) {
      const r = recorder();
      drawPillMax(r.ctx, style, opts(1));
      expect(r.calls).toEqual([]);
    }
    const r = recorder();
    drawPillMax(r.ctx, 'honey', opts(0));
    expect(r.calls).toEqual([]);
  });

  it('holds a calm end state with reduced motion (no throw, still draws)', () => {
    const r = recorder();
    drawPillMax(r.ctx, 'leaf', { ...opts(1), still: true, color: '#4ade80' });
    expect(r.calls).toContain('stroke');
  });

  it('R7-W02: leaf vine closes continuously without 6s gaps even on narrow pills and anchors all 3 flowers', () => {
    for (const t of [1234, 5000]) {
      const r = recorder();
      drawPillMax(r.ctx, 'leaf', {
        w: 50 + 2 * PILL_MAX_SPILL,
        h: 30 + 2 * PILL_MAX_SPILL,
        spill: PILL_MAX_SPILL,
        t,
        level: 1,
        color: '#4ade80',
        still: false,
      });
      expect(r.calls).toContain('closePath');
      expect(r.ops.filter((o) => o.fn === 'moveTo' && o.args[0] === 0 && o.args[1] === 1).length).toBe(3);
    }
  });

  it('R7-W02: honey puddle overlaps pill rim and keeps meniscus drop continuously attached', () => {
    const spill = PILL_MAX_SPILL;
    const h = 30;
    const x0 = spill + h * 0.55;
    const x1 = spill + 50 - h * 0.55;
    const r = recorder();
    drawPillMax(r.ctx, 'honey', {
      w: 50 + 2 * spill,
      h: h + 2 * spill,
      spill,
      t: 2200,
      level: 1,
      color: '#fcc419',
      still: true,
    });
    const puddleMove = r.ops.find((o) => o.fn === 'moveTo');
    expect(puddleMove).toBeDefined();
    expect(Number(puddleMove!.args[1])).toBe(spill + h - 1);

    const quads = r.ops.filter((o) => o.fn === 'quadraticCurveTo');
    expect(quads.length).toBe(4);
    const dropApexX = Number(quads[1].args[2]);
    expect(dropApexX).toBeGreaterThanOrEqual(x0);
    expect(dropApexX).toBeLessThanOrEqual(x1);

    // Swell & stretch phases keep a continuous connected neck without NaNs
    for (const t of [0, 1200, 2400]) {
      const rPhase = recorder();
      drawPillMax(rPhase.ctx, 'honey', {
        w: 140 + 2 * spill,
        h: h + 2 * spill,
        spill,
        t,
        level: 1,
        color: '#fcc419',
        still: false,
      });
      expect(rPhase.ops.filter((o) => o.fn === 'quadraticCurveTo').length).toBe(4);
      expect(rPhase.ops.every((o) => o.args.every((a) => typeof a !== 'number' || Number.isFinite(a)))).toBe(true);
    }
  });
});

describe('R7-W02: slider figures (honey drops & periodic leaf vine)', () => {
  it('anchors honey drops at hex tips (y + 9.5) and closes leaf vine cleanly on y', () => {
    const honey = recorder();
    drawSliderFigure(honey.ctx, 'honey', {
      w: 240,
      h: 52,
      spill: 16,
      pad: 15,
      thumbX: 200,
      target: 1,
      count: 4,
      max: 1,
      burst: -1,
      t: 0,
      color: '#fcc419',
      pill: false,
    });
    const ellipses = honey.ops.filter((o) => o.fn === 'ellipse');
    expect(ellipses.length).toBeGreaterThan(0);
    expect(Number(ellipses[0].args[1])).toBeCloseTo(26 + 9.5, 4);

    const leaf = recorder();
    const startX = 16 + 15;
    const endX = 240 - 16 - 15;
    drawSliderFigure(leaf.ctx, 'leaf', {
      w: 240,
      h: 52,
      spill: 16,
      pad: 15,
      thumbX: endX,
      target: 1,
      count: 4,
      max: 0.5,
      burst: -1,
      t: 0,
      color: '#15803d',
      pill: false,
    });
    const vineEnd = leaf.ops.find((o) => o.fn === 'lineTo' && Number(o.args[0]) === endX && leaf.ops.indexOf(o) > 4);
    const vineStart = leaf.ops.find((o) => o.fn === 'moveTo' && Number(o.args[0]) === startX && leaf.ops.indexOf(o) > 3);
    expect(Number(vineStart?.args[1])).toBeCloseTo(26, 4);
    expect(Number(vineEnd?.args[1])).toBeCloseTo(26, 4);
  });
});

describe('R7-L02 & R7-L08: live circle continuity & frame budget', () => {
  it('advances LiveFigureState.angle smoothly across listen -> think -> speak without jumping', () => {
    const r = recorder();
    const state: LiveFigureState = { lastAt: 0, angle: 0, amp: 0.2 };
    drawLiveFigure(r.ctx, 'honey', 'listen', 220, 220, 1000, 0.4, '#fcc419', '#999', false, state);
    const a1 = state.angle;
    drawLiveFigure(r.ctx, 'honey', 'think', 220, 220, 1016, 0.2, '#fcc419', '#999', false, state);
    const a2 = state.angle;
    drawLiveFigure(r.ctx, 'honey', 'speak', 220, 220, 1032, 0.8, '#fcc419', '#999', false, state);
    const a3 = state.angle;
    expect(a1).toBe(16);
    expect(a2).toBe(48);
    expect(a3).toBe(64);
  });

  it('skips gradients when muted, caches across frames, and avoids shadowBlur in leaf', () => {
    const mutedHoney = recorder();
    drawLiveFigure(mutedHoney.ctx, 'honey', 'muted', 220, 220, 100, 0, '#fcc419', '#999', false);
    expect(mutedHoney.calls.filter((c) => c === 'createLinearGradient')).toHaveLength(0);

    const speakHoney = recorder();
    for (let f = 0; f < 5; f++) {
      drawLiveFigure(speakHoney.ctx, 'honey', 'speak', 220, 220, 100 + f * 16, 0.6, '#fcc419', '#999', false);
    }
    expect(speakHoney.calls.filter((c) => c === 'createLinearGradient').length).toBeLessThanOrEqual(1);

    const speakLeaf = recorder();
    for (let f = 0; f < 5; f++) {
      drawLiveFigure(speakLeaf.ctx, 'leaf', 'speak', 220, 220, 100 + f * 16, 0.6, '#15803d', '#999', false);
    }
    expect(speakLeaf.calls.filter((c) => c === 'createRadialGradient').length).toBeLessThanOrEqual(1);
    expect(speakLeaf.sets.filter((s) => s.key === 'shadowBlur')).toHaveLength(0);
  });
});
