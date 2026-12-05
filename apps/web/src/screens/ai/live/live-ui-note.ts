import { LIVE_UI_NOTE_MAX, uiChangeNote } from '@vault/shared';

/**
 * Values the user changes in the cards of the live sheet (2.20): kept per block, newest wins, and sent silently with
 * the next spoken question (`turn_end.ui`), then cleared.
 */
const pending = new Map<string, string>();

export function noteLiveUiChange(key: string, title: string, values: Record<string, unknown>) {
  pending.delete(key);
  pending.set(key, uiChangeNote(title, values));
}

/** The note for the next question (undefined: nothing changed); clears it. */
export function takeLiveUiNote(): string | undefined {
  if (!pending.size) return undefined;
  const all = [...pending.values()].join(' · ');
  pending.clear();
  return all.length > LIVE_UI_NOTE_MAX ? all.slice(all.length - LIVE_UI_NOTE_MAX) : all;
}

export function clearLiveUiNotes() {
  pending.clear();
}
