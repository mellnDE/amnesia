/** What a jump waits for: the note's text (Y.Text observers) and its sync state (handle subscribers). */
export interface JumpSource {
  text: { observe(fn: () => void): void; unobserve(fn: () => void): void };
  subscribe(fn: () => void): () => void;
}

/**
 * Runs `attempt` now and – until it reports done – again after every change of the text or the sync state (the editor
 * takes remote text over asynchronously), at most `timeoutMs` long. Returns the cleanup.
 */
export function retryJump(handle: JumpSource, attempt: () => boolean, timeoutMs = 15_000): () => void {
  if (attempt()) return () => {};
  let stopped = false;
  const retry = () =>
    setTimeout(() => {
      if (!stopped && attempt()) stop();
    }, 0);
  const unsub = handle.subscribe(retry);
  handle.text.observe(retry);
  const giveUp = setTimeout(() => stop(), timeoutMs);
  function stop() {
    if (stopped) return;
    stopped = true;
    handle.text.unobserve(retry);
    unsub();
    clearTimeout(giveUp);
  }
  return stop;
}
