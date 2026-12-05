import type { AiLiveRoute } from '@vault/shared';

/**
 * Small decisions of the live overlay without React or audio, so they can be tested (2.18.1).
 */

/** What Escape does in the full-screen conversation. */
export type LiveEscape = 'close-details' | 'close-panel' | 'ignore' | 'end';

/**
 * Escape closes what is open first (L-52): the details, then the settings sheet. While a tool waits for approval it
 * does nothing – the card is answered by button or voice, never by ending the call by accident. Only with nothing
 * open it ends the conversation.
 */
export function liveEscape(s: { details: boolean; panel: string | null; approval: unknown }): LiveEscape {
  if (s.details) return 'close-details';
  if (s.panel) return 'close-panel';
  if (s.approval) return 'ignore';
  return 'end';
}

/**
 * The router's time limit on the server (`ROUTER_MS` in apps/server/src/services/ai/live/live-service.ts). Only for
 * routes without `fallbackReason` (stored before 2.18.1): a fallback that took this long was a timeout.
 */
export const ROUTER_LIMIT_MS = 2000;

/**
 * The label (German `t()` key) of the router's decision in the details (L-57: too late is not the same as broken).
 * One wording everywhere (L-50): "Schnelles Modell" answered (also single tool steps), "Ausführliches Modell" answered,
 * or it took a request for an action ("Auftrag": several steps, or the fast model may not use tools).
 */
export function routeLabel(route: Pick<AiLiveRoute, 'decision' | 'ms' | 'fallback' | 'fallbackReason'>): string {
  if (route.fallback) return (route.fallbackReason ? route.fallbackReason === 'late' : route.ms >= ROUTER_LIMIT_MS) ? 'Schnelles Modell zu spät' : 'Schnelles Modell ausgefallen';
  return route.decision === 'simple' ? 'Schnelles Modell' : route.decision === 'tool' ? 'Ausführliches Modell (Auftrag)' : 'Ausführliches Modell';
}
