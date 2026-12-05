import { describe, expect, it } from 'vitest';
import { clearPhase, enterPhase, PHASE_HOLD_MS, settlePhase } from '../src/screens/ai/phase';

describe('status phase of tool calls (2.14.0 fix: the figure was never seen)', () => {
  it('holds a tool call although it ended at once, then clears', () => {
    const s = enterPhase('tool', 'echo', 1000);
    expect(s.phaseHoldUntil).toBe(1000 + PHASE_HOLD_MS);
    const early = clearPhase(s, 1050);
    expect(early.patch).toEqual({ phaseClearPending: true });
    expect(early.retryInMs).toBe(PHASE_HOLD_MS - 50);
    const later = { ...s, ...early.patch };
    expect(settlePhase(later, 1000 + PHASE_HOLD_MS)).toMatchObject({ phase: null });
  });

  it('holds scripts too, but not searches or the wait for approval', () => {
    expect(enterPhase('run', 'run_code', 0).phaseHoldUntil).toBe(PHASE_HOLD_MS);
    for (const p of ['search', 'fetch', 'approval', 'query'] as const) {
      const s = enterPhase(p, undefined, 0);
      expect(clearPhase(s, 1).patch.phase).toBeNull();
    }
  });

  it('clears at once after the hold, and a new phase cancels a waiting clear', () => {
    expect(clearPhase(enterPhase('tool', 'x', 0), PHASE_HOLD_MS + 1).patch.phase).toBeNull();
    const pending = { ...enterPhase('tool', 'a', 0), phaseClearPending: true };
    const next = { ...pending, ...enterPhase('search', undefined, 100) };
    expect(settlePhase(next, PHASE_HOLD_MS)).toBeNull();
    expect(next.phase).toBe('search');
  });
});
