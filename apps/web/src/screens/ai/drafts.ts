import type { AiQuote } from '@vault/shared';
import type { AiAttachment } from '@vault/shared';
import type { DraftNote } from './note-context';

/**
 * What is typed into a chat input but not sent yet, per chat (2.18.2, Q-42): switching chats (or to a new chat and
 * back) keeps the text and the files already uploaded, like the Claude app. Kept for this tab only (memory).
 * Keys: `chat:<id>`, `new` (a new chat), `folder:<id>` (a new chat in a folder), `panel:<id>` (the vault's panel).
 */
export interface DraftUpload {
  key: string;
  name: string;
  /** null while it uploads. */
  file: AiAttachment | null;
}

/** The skill (or MCP prompt) chip before the text – the same shape as the /-menu's items. */
export interface DraftCommand {
  kind: 'skill' | 'prompt' | 'command';
  id: string;
  name: string;
  description: string;
  group: string;
  badge?: string;
}

export interface Draft {
  text: string;
  uploads: DraftUpload[];
  command?: DraftCommand | null;
  /** Notes and folders picked as context (2.19, K1), the chips over the input. */
  notes?: DraftNote[];
  /** The quoted passage of an answer (2.21), shown over the input. */
  quote?: AiQuote | null;
}

const EMPTY: Draft = { text: '', uploads: [] };
const drafts = new Map<string, Draft>();

type UploadsSetter = (fn: (u: DraftUpload[]) => DraftUpload[]) => void;
/** The input showing a draft right now: uploads that finish go to it, else into the stored draft. */
const bound = new Map<string, UploadsSetter>();

export function readDraft(key: string): Draft {
  return drafts.get(key) ?? EMPTY;
}

/** Stores the draft of `key` (an empty one is dropped). */
export function saveDraft(key: string, d: Draft) {
  // A quote alone is a draft too (2.22: it got lost when another chat opened).
  if (!d.text && !d.uploads.length && !d.command && !d.notes?.length && !d.quote) drafts.delete(key);
  else drafts.set(key, { text: d.text, uploads: d.uploads, command: d.command ?? null, ...(d.notes?.length ? { notes: d.notes } : {}), ...(d.quote ? { quote: d.quote } : {}) });
}

/**
 * Adds to the draft of `key` (a question that could not go to a deleted chat, Q-58) instead of replacing what is
 * typed there already: the text below it, the files after it (each once), the chip only if there is none yet.
 */
export function appendDraft(key: string, add: Draft) {
  const d = readDraft(key);
  const keys = new Set(d.uploads.map((u) => u.key));
  saveDraft(key, {
    text: [d.text, add.text].filter((x) => x.trim()).join('\n\n'),
    uploads: [...d.uploads, ...add.uploads.filter((u) => !keys.has(u.key))],
    command: d.command ?? add.command ?? null,
    notes: [...(d.notes ?? []), ...(add.notes ?? []).filter((n) => !d.notes?.some((x) => x.vaultId === n.vaultId && x.path === n.path && x.kind === n.kind))],
    quote: d.quote ?? add.quote ?? null,
  });
}

/**
 * Moves the draft of `from` below the one of `to` (2.25, R3-T02): the shown chat was deleted on another device while a
 * question was typed in it – the live channel empties the view, the typed text waits in the new chat's input.
 */
export function moveDraft(from: string, to: string) {
  const d = drafts.get(from);
  if (!d) return;
  drafts.delete(from);
  appendDraft(to, d);
}

export function clearDraft(key: string) {
  drafts.delete(key);
}

/** A chat is gone (deleted, a temporary one left): its drafts in the chat view and in the panel, too. */
export function clearChatDrafts(chatId: string) {
  drafts.delete(`chat:${chatId}`);
  drafts.delete(`panel:${chatId}`);
}

let owner: string | null = null;
/** The signed-in user: another one (or none) never sees what the last one typed. */
export function setDraftOwner(userId: string | null) {
  if (userId === owner) return;
  owner = userId;
  drafts.clear();
}

/** The input of `key` is shown: changes of its uploads reach its state. Returns the release. */
export function bindDraft(key: string, setter: UploadsSetter): () => void {
  bound.set(key, setter);
  return () => {
    if (bound.get(key) === setter) bound.delete(key);
  };
}

/** Changes the uploads of a draft: in the input showing it, or in the stored draft when it is not shown (another chat is open). */
export function patchUploads(key: string, fn: (u: DraftUpload[]) => DraftUpload[]) {
  const set = bound.get(key);
  if (set) return set(fn);
  const d = readDraft(key);
  saveDraft(key, { ...d, uploads: fn(d.uploads) });
}

/** Key of the draft of the chat view: the open chat, a new chat in a folder or a new chat. */
export const chatDraftKey = (chatId: string | null, folderId: string | null = null) => (chatId ? `chat:${chatId}` : folderId ? `folder:${folderId}` : 'new');

/** Errors whose question was put into another draft already (the input that sent it does not take it back). */
const moved = new WeakSet<object>();
export function markMovedToDraft(e: unknown) {
  if (e && typeof e === 'object') moved.add(e);
}
export const movedToDraft = (e: unknown) => !!e && typeof e === 'object' && moved.has(e);
