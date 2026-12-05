import { describe, expect, it } from 'vitest';
import { Playout } from '../src/screens/ai/live/playout';

/**
 * Plays parts that arrive at the given times (s) with the given length; returns the silences > 30 ms between the
 * first start and the end, like a listener hears them.
 */
function listen(parts: { at: number; dur: number; end?: boolean }[], buffered = true) {
  const p = new Playout<number>(buffered ? 0.25 : 0, buffered ? 1.5 : 0);
  p.begin();
  const plays: { start: number; dur: number }[] = [];
  parts.forEach((part, i) => {
    for (const s of p.push(i, part.dur, part.at)) plays.push({ start: s.start, dur: parts[s.item].dur });
    if (part.end) for (const s of p.flush(part.at)) plays.push({ start: s.start, dur: parts[s.item].dur });
  });
  plays.sort((a, b) => a.start - b.start);
  const gaps: number[] = [];
  for (let i = 1; i < plays.length; i++) {
    const g = plays[i].start - (plays[i - 1].start + plays[i - 1].dur);
    if (g > 0.03) gaps.push(Math.round(g * 1000));
  }
  return { gaps, first: plays[0]?.start ?? null, underruns: p.underruns, prebuffer: p.prebuffer };
}

describe('live playout (beta.4, L-10)', () => {
  it('plays a fast speech output at once and without gaps', () => {
    // Parts of 0.25 s, each made in 0.08 s.
    const parts = Array.from({ length: 8 }, (_, i) => ({ at: 1 + i * 0.08, dur: 0.25 }));
    const r = listen(parts);
    expect(r.gaps).toEqual([]);
    expect(r.first).toBeCloseTo(1.04, 2);
    expect(r.underruns).toBe(0);
  });

  it('holds back after the voice ran dry, so a slow speech output stutters less', () => {
    // A speech output at 1.6 × real time (shared GPU): each 0.25 s part takes 0.4 s.
    const slow = Array.from({ length: 16 }, (_, i) => ({ at: 1 + i * 0.4, dur: 0.25 }));
    const direct = listen(slow, false);
    const held = listen(slow);
    expect(direct.gaps.length).toBeGreaterThan(10);
    expect(held.gaps.length).toBeLessThan(direct.gaps.length / 2);
    expect(held.underruns).toBeGreaterThan(0);
    expect(held.prebuffer).toBeGreaterThan(0.25);
    expect(held.prebuffer).toBeLessThanOrEqual(1.5);
  });

  it('plays what is held when the piece is complete, and counts a new answer anew', () => {
    const p = new Playout<string>();
    p.begin();
    // Not enough for the buffer yet: held (the voice counts as busy).
    expect(p.push('a', 0.1, 1)).toEqual([]);
    expect(p.busy(1)).toBe(true);
    const out = p.flush(1.05);
    expect(out).toEqual([{ item: 'a', start: 1.09, afterGap: true }]);
    // Gone dry and new audio: a dropout.
    expect(p.push('b', 0.1, 2)).toEqual([]);
    expect(p.underruns).toBe(1);
    p.flush(2);
    // A new answer: its start is no dropout (the grown buffer stays).
    p.begin();
    expect(p.push('c', 0.4, 5)).toHaveLength(1);
    expect(p.underruns).toBe(0);
  });

  it('starts after a filler and stops at once', () => {
    const p = new Playout<string>();
    p.begin();
    p.after(3);
    expect(p.push('a', 0.3, 2)).toEqual([{ item: 'a', start: 3, afterGap: false }]);
    p.reset(2.1);
    expect(p.busy(2.1)).toBe(false);
  });
});

describe('live playout held for the user (R-16)', () => {
  it('starts nothing while held, and does not count as speaking', () => {
    const p = new Playout<string>();
    p.begin();
    p.hold(true, 1);
    expect(p.push('a', 0.5, 1)).toEqual([]);
    expect(p.flush(1.1)).toEqual([]);
    expect(p.busy(1.1)).toBe(false);
    // Let go: the flush that came meanwhile plays it at once.
    expect(p.hold(false, 2).map((s) => s.item)).toEqual(['a']);
    expect(p.busy(2)).toBe(true);
  });

  it('let go without a flush: waits for enough audio as usual', () => {
    const p = new Playout<string>(0.25);
    p.hold(true, 1);
    p.push('a', 0.1, 1);
    expect(p.hold(false, 1.2)).toEqual([]);
    expect(p.push('b', 0.2, 1.3).map((s) => s.item)).toEqual(['a', 'b']);
  });

  it('a reset drops what was held and ends the hold', () => {
    const p = new Playout<string>();
    p.hold(true, 1);
    p.push('a', 0.5, 1);
    p.reset(1.5);
    expect(p.holding).toBe(false);
    expect(p.busy(1.5)).toBe(false);
  });
});
