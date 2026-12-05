import { create } from 'zustand';
import { AI_FOLDER_KNOWLEDGE_MAX, AI_KNOWLEDGE_BUDGET, t, type AiFolderKnowledgeAdd, type AiFolderKnowledgeDTO, type AiFolderKnowledgeItem } from '@vault/shared';
import { api } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';

/**
 * "Wissen für diesen Chat" of a new chat (R2-F07): before the first message there is no chat to store it at, so the
 * picked vaults, folders and notes wait in the input ("draft:main" for the AI page, "draft:panel" for a vault's AI
 * panel) and are added to the chat right after it is created – before its first question is sent, so that question
 * has them already. The server checks the rights then (as for every chat's knowledge); here nothing is decided.
 */

export const DRAFT_MAIN = 'draft:main';
export const DRAFT_PANEL = 'draft:panel';

export const isDraftKnowledge = (id: string) => id.startsWith('draft:');

/** A pending entry: what the chips and the dialog show, and what goes to the server. */
export interface DraftKnowledgeEntry {
  item: AiFolderKnowledgeItem;
  input: Exclude<AiFolderKnowledgeAdd, { kind: 'file' }>;
}

export const useKnowledgeDraft = create<{ slots: Record<string, DraftKnowledgeEntry[]> }>(() => ({ slots: {} }));

const NONE: DraftKnowledgeEntry[] = [];

export const draftEntries = (slot: string) => useKnowledgeDraft.getState().slots[slot] ?? NONE;

const setSlot = (slot: string, entries: DraftKnowledgeEntry[]) => useKnowledgeDraft.setState((s) => ({ slots: { ...s.slots, [slot]: entries } }));

/** The pending entries as the dialog's data (sizes are unknown until the chat exists: no budget share yet). */
export function draftDto(entries: DraftKnowledgeEntry[]): AiFolderKnowledgeDTO {
  return { items: entries.map((e) => e.item), chars: 0, budget: AI_KNOWLEDGE_BUDGET };
}

const keyOf = (input: DraftKnowledgeEntry['input']) => (input.kind === 'vault' ? `vault|${input.vaultId}` : `${input.vaultId}|${input.kind}|${input.path}`);

/** Adds an entry (once; at most as many as a chat's knowledge holds). */
export function addDraftKnowledge(slot: string, entry: Omit<DraftKnowledgeEntry, 'item'> & { item: Omit<AiFolderKnowledgeItem, 'id'> }): boolean {
  const entries = draftEntries(slot);
  const id = keyOf(entry.input);
  if (entries.some((e) => e.item.id === id)) return true;
  if (entries.length >= AI_FOLDER_KNOWLEDGE_MAX) {
    toast(t('Höchstens {n} Einträge im Wissen eines Chats', { n: AI_FOLDER_KNOWLEDGE_MAX }), 'error');
    return false;
  }
  setSlot(slot, [...entries, { input: entry.input, item: { ...entry.item, id } }]);
  return true;
}

export function removeDraftKnowledge(slot: string, id: string) {
  setSlot(
    slot,
    draftEntries(slot).filter((e) => e.item.id !== id),
  );
}

/**
 * Adds the pending entries of `slot` to the chat just created (in order) and empties the slot. An entry the server
 * refuses (no rights any more, vault gone) is named and left out; the question is sent anyway.
 */
export async function applyDraftKnowledge(slot: string, chatId: string): Promise<AiFolderKnowledgeDTO | null> {
  const entries = draftEntries(slot);
  if (!entries.length) return null;
  setSlot(slot, NONE);
  let last: AiFolderKnowledgeDTO | null = null;
  for (const e of entries) {
    try {
      last = await api.addAiChatKnowledge(chatId, e.input);
    } catch (err) {
      toastError(err);
    }
  }
  return last;
}
