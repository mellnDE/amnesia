import type * as Y from 'yjs';
import { viewStateEdit } from '@vault/editor';
import type { UiValue } from '@vault/shared';

/** Origin of the state write-back: not tracked by the editor's undo (moving a slider is no step to undo). */
export const VIEW_STATE_ORIGIN = 'vault-ui-state';

/**
 * Writes `state` into the ```vault-ui block opening on `line` (0-based) – computed on the text as it is now, so a
 * concurrent edit elsewhere is kept; nothing when the block is gone, broken or unchanged.
 */
export function writeViewState(text: Y.Text, line: number, state: Record<string, UiValue>): boolean {
  const e = viewStateEdit(text.toString(), line, state);
  if (!e || !text.doc) return false;
  text.doc.transact(() => {
    if (e.to > e.from) text.delete(e.from, e.to - e.from);
    if (e.insert) text.insert(e.from, e.insert);
  }, VIEW_STATE_ORIGIN);
  return true;
}
