/** How long an address of a note the tree does not know yet waits for it (Q-160). */
export const PATH_WAIT_MS = 15_000;

interface PathStore {
  getState(): { urlTarget(path: string): string | null };
  subscribe(listener: () => void): () => void;
}

/**
 * Runs `onKnown` once the tree knows `path` (at once if it does): an address of a note that was just created through
 * the API, or in a vault just shared, arrives before the tree event (Q-160 – it was ignored until a reload). Gives up
 * after `timeoutMs` (a deleted note stays ignored, Q-59). Returns the cancel function.
 */
export function whenKnown(store: PathStore, path: string, onKnown: () => void, timeoutMs = PATH_WAIT_MS): () => void {
  if (store.getState().urlTarget(path)) {
    onKnown();
    return () => {};
  }
  let done = false;
  const stop = () => {
    if (done) return;
    done = true;
    unsubscribe();
    clearTimeout(timer);
  };
  const unsubscribe = store.subscribe(() => {
    if (done || !store.getState().urlTarget(path)) return;
    stop();
    onKnown();
  });
  const timer = setTimeout(stop, timeoutMs);
  return stop;
}
