import { useEffect, useState } from 'react';

/** Animation time in ms, or 0 when the user wants reduced motion (setting or system). */
export function motionMs(ms: number): number {
  if (typeof document === 'undefined') return 0;
  if (document.documentElement.classList.contains('reduce-motion')) return 0;
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
  return ms;
}

export type PresenceState = 'entering' | 'open' | 'closing' | 'closed';

/**
 * Keeps an element mounted while it animates out: `visible` → entering → open; hidden → closing → closed.
 * Render while `mounted` and style by `state`.
 */
export function usePresence(visible: boolean, ms = 180): { mounted: boolean; state: PresenceState } {
  const [state, setState] = useState<PresenceState>(visible ? 'open' : 'closed');
  useEffect(() => {
    const d = motionMs(ms);
    if (visible) {
      if (state === 'open' || state === 'entering') return;
      if (!d) return setState('open');
      setState('entering');
      const t = setTimeout(() => setState('open'), d);
      return () => clearTimeout(t);
    }
    if (state === 'closed' || state === 'closing') return;
    if (!d) return setState('closed');
    setState('closing');
    const t = setTimeout(() => setState('closed'), d);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, ms]);
  // Report the next state already in the render that changes `visible`, so the first frame is animated too
  // (otherwise the element shows fully for one frame before its entry animation starts at opacity 0).
  let shown = state;
  if (visible && (state === 'closed' || state === 'closing')) shown = motionMs(ms) ? 'entering' : 'open';
  else if (!visible && (state === 'open' || state === 'entering')) shown = motionMs(ms) ? 'closing' : 'closed';
  return { mounted: visible || shown !== 'closed', state: shown };
}
