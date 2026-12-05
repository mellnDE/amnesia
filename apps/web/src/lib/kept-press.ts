import { longPress } from '../components/ui';

export type PressHandlers = ReturnType<typeof longPress>;
type Pos = { clientX: number; clientY: number };

/**
 * Long-press handlers kept per key (tab position, tree path) across renders (2.19, Prüfer U-B). `longPress` keeps its
 * timer in its closure: handlers built anew in a render during the press would not see that timer, so a finger that
 * starts moving (scrolling the tree, dragging a tab) no longer cancels it and the menu opens anyway. A press calls
 * what `run.current` is at that moment, so the handlers never act on stale state.
 */
export function keptPress<K>(cache: Map<K, PressHandlers>, key: K, run: { current: (key: K, pos: Pos) => void }): PressHandlers {
  let h = cache.get(key);
  if (!h) cache.set(key, (h = longPress((pos) => run.current(key, pos))));
  return h;
}
