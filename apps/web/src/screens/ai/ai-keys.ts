import { globalHotkeyPressed } from '../../lib/hotkeys';

/**
 * Shortcuts of the AI mode and the vault's AI panel (2.18.2, Q-53; like ChatGPT): a new chat (⇧⌘O), into the input
 * (⇧Esc) and ↑ in the empty input to edit the last question. They can be changed in the settings (Tastenkürzel).
 */
export type AiShortcut = 'new' | 'focus';

export function aiShortcut(e: KeyboardEvent): AiShortcut | null {
  if (globalHotkeyPressed(e, 'ai.new')) return 'new';
  if (globalHotkeyPressed(e, 'ai.focus')) return 'focus';
  return null;
}

/** ↑ (or the user's key) in an input with nothing in it: edit the last own question. */
export function editLastPressed(e: KeyboardEvent, input: { text: string; attachments: number; composing?: boolean }): boolean {
  if (input.text || input.attachments || input.composing) return false;
  return globalHotkeyPressed(e, 'ai.editLast');
}

/** Event on `window` (detail: message id): the question opens for editing (UserMessage). */
export const EDIT_MESSAGE_EVENT = 'vault:ai-edit-message';

/** Event of the "Fragen" button over a selected passage of an answer (2.21): the input takes it as a quote. */
export const QUOTE_EVENT = 'vault:ai-quote';
