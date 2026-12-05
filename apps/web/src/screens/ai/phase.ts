import type { AiStatusPhase } from '@vault/shared';

/**
 * How long the figure of a tool call stays at least (ms). Tools of MCP servers answer in a few milliseconds, the
 * status galaxy needs half a second to turn into the figure: without a hold the call was never to be seen.
 */
export const PHASE_HOLD_MS = 1200;

export interface PhaseState {
  phase?: AiStatusPhase | null;
  tool?: string;
  /** Until when the phase stays, whatever arrives (only for tool calls). */
  phaseHoldUntil?: number;
  /** A clear arrived during the hold: it happens when the hold is over. */
  phaseClearPending?: boolean;
}

const held = (phase: AiStatusPhase | null | undefined) => phase === 'tool' || phase === 'run';

/** A status event sets the phase; tool calls are held for a while. */
export function enterPhase(phase: AiStatusPhase, tool: string | undefined, now: number): PhaseState {
  return { phase, tool, phaseHoldUntil: held(phase) ? now + PHASE_HOLD_MS : undefined, phaseClearPending: false };
}

/**
 * Text, a finished step or the sources end the phase – unless a tool call is still held: then the end waits
 * (`phaseClearPending`) and the caller looks again after `retryInMs`.
 */
export function clearPhase(s: PhaseState, now: number): { patch: PhaseState; retryInMs: number | null } {
  if (s.phase && held(s.phase) && s.phaseHoldUntil != null && now < s.phaseHoldUntil) return { patch: { phaseClearPending: true }, retryInMs: s.phaseHoldUntil - now };
  return { patch: { phase: null, phaseHoldUntil: undefined, phaseClearPending: false }, retryInMs: null };
}

/** The hold is over: a waiting clear happens now (a new phase in between has reset it). */
export function settlePhase(s: PhaseState, now: number): PhaseState | null {
  if (!s.phaseClearPending) return null;
  const r = clearPhase(s, now);
  return r.retryInMs == null ? r.patch : null;
}
