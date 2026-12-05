import { useLayoutEffect, useRef, useState } from 'react';
import { readUserItem, writeUserItem } from './user-storage';

/**
 * A list whose length is only known once it is loaded (2.25.1, Prüfbericht P2-b): its height of the last time is held
 * while it loads, so what comes below does not move when the entries arrive (skills, MCP servers). Per user, in this
 * browser; the very first time `fallback` (e.g. the height of the empty state).
 */
export function useHeldHeight<T extends HTMLElement = HTMLDivElement>(key: string, loading: boolean, fallback = 0) {
  const ref = useRef<T>(null);
  // The first time: the height of the usual first state (an empty list), if the caller knows it.
  const [held] = useState(() => Number(readUserItem(key)) || fallback);
  useLayoutEffect(() => {
    if (loading || !ref.current) return;
    const h = Math.round(ref.current.offsetHeight);
    if (h && String(h) !== readUserItem(key)) writeUserItem(key, String(h));
  });
  return { ref, style: loading && held ? { minHeight: held } : undefined };
}
