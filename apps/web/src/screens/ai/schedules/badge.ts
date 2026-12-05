import { useEffect } from 'react';
import { create } from 'zustand';
import { api } from '../../../lib/connection';

/**
 * The count at "Geplante Aufgaben" in the sidebar (2.22): runs that need the user. Polled every minute, when the
 * window gets the focus and on moving within the app (at most every few seconds) while a sidebar shows the row; the
 * page sets it right after its own loads.
 * `enabled` starts unknown (2.24): the row keeps a quiet placeholder until the server has answered, instead of
 * showing up and vanishing again when the feature turns out to be off.
 */
export const SCHEDULE_BADGE_START: { count: number; enabled: boolean | null } = { count: 0, enabled: null };
export const useScheduleBadge = create<{ count: number; enabled: boolean | null }>(() => SCHEDULE_BADGE_START);

const POLL_MS = 60_000;
let users = 0;
let timer: number | undefined;
let inFlight = false;
let lastAt = 0;
/** Focus and moving around ask at most this often. */
const QUIET_MS = 5_000;

/** Reads the count again now (quietly: a failed request keeps the last one). */
export async function refreshScheduleBadge() {
  if (inFlight) return;
  inFlight = true;
  lastAt = Date.now();
  try {
    const r = await api.aiScheduleAttention();
    useScheduleBadge.setState({ count: r.count, enabled: r.enabled });
  } catch {
    // offline or no right: keep what is shown (still unknown: the settings that offered the row decide)
    if (useScheduleBadge.getState().enabled === null) useScheduleBadge.setState({ enabled: true });
  } finally {
    inFlight = false;
  }
}

const soon = () => Date.now() - lastAt > QUIET_MS && void refreshScheduleBadge();
const onVisible = () => document.visibilityState === 'visible' && soon();

/** Keeps the count fresh while a component using it is mounted (`on`: the feature is offered at all). */
export function useScheduleBadgePolling(on: boolean) {
  useEffect(() => {
    if (!on) return;
    if (users++ === 0) {
      void refreshScheduleBadge();
      timer = window.setInterval(() => document.visibilityState === 'visible' && void refreshScheduleBadge(), POLL_MS);
      window.addEventListener('focus', soon);
      window.addEventListener('hashchange', soon);
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      if (--users === 0) {
        window.clearInterval(timer);
        window.removeEventListener('focus', soon);
        window.removeEventListener('hashchange', soon);
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [on]);
}
