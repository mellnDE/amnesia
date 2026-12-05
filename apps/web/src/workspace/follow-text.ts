import type * as Y from 'yjs';

/**
 * Follows the text of a live document (reading view): `onText` gets it now, after each change (once typing pauses,
 * `wait` ms) and at once when the handle reports (synced, refused). The reading view publishes the word count with
 * it – only at mount it stayed "0 Wörter" for a note opened before its sync (Q-119). Returns the unsubscribe.
 */
export function followText(handle: { text: Y.Text; subscribe(fn: () => void): () => void }, onText: (text: string) => void, wait = 150): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const now = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    onText(handle.text.toString());
  };
  const later = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(now, wait);
  };
  handle.text.observe(later);
  const unsub = handle.subscribe(now);
  onText(handle.text.toString());
  return () => {
    if (timer) clearTimeout(timer);
    handle.text.unobserve(later);
    unsub();
  };
}
