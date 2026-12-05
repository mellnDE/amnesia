import { z } from 'zod';

/*
 * 2.19 (K10): chats imported from a ChatGPT or Claude.ai data export, and tags on chats.
 */

/** Longest tag of a chat and most tags on one chat. */
export const AI_CHAT_TAG_MAX = 50;
export const AI_CHAT_TAGS_MAX = 20;

/**
 * A chat tag as stored: like an Obsidian tag – without "#", lower case (Obsidian treats tags without case), letters,
 * digits, "_", "-" and "/" for nesting ("garten/beete"), not only digits. Spaces become "-". Null when nothing valid
 * is left.
 */
export function normalizeChatTag(raw: string): string | null {
  const tag = raw
    .normalize('NFC')
    .trim()
    .replace(/^#+/, '')
    .replace(/\s+/g, '-')
    .toLowerCase()
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
  if (!tag || tag.length > AI_CHAT_TAG_MAX) return null;
  if (!/^[\p{L}\p{N}_\-/]+$/u.test(tag)) return null;
  if (/^[\p{N}/]+$/u.test(tag)) return null;
  return tag;
}

/** The tags of a chat as stored: valid, each once, at most `AI_CHAT_TAGS_MAX`, sorted. */
export function normalizeChatTags(list: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of list) {
    const tag = normalizeChatTag(raw);
    if (tag) out.add(tag);
    if (out.size >= AI_CHAT_TAGS_MAX) break;
  }
  return [...out].sort();
}

/** A tag filter matches the tag itself and the tags nested below it ("garten" matches "garten/beete"), like Obsidian. */
export const chatTagMatches = (tag: string, filter: string) => tag === filter || tag.startsWith(`${filter}/`);

/** The chat search's `tag:…` terms (the tags, normalized) and the text left over. */
export function splitTagQuery(q: string): { tags: string[]; text: string } {
  // Without a tag term the query stays as it is (only trimmed).
  if (!/(^|\s)tag:/i.test(q)) return { tags: [], text: q.trim() };
  const tags: string[] = [];
  const text = q
    .replace(/(^|\s)tag:(\S*)/gi, (_m, pre: string, raw: string) => {
      const tag = normalizeChatTag(raw);
      if (tag && !tags.includes(tag)) tags.push(tag);
      return pre;
    })
    .replace(/\s+/g, ' ')
    .trim();
  return { tags, text };
}

/** Where an imported chat comes from. */
export type AiImportSource = 'chatgpt' | 'claude';

/** How the import names a chat of the preview (`ids` of `aiImportStartSchema`): source and id. */
export const importKey = (c: { source: AiImportSource; id: string }) => `${c.source}:${c.id}`;

/** A chat found in an uploaded export (preview before the import). */
export interface AiImportPreviewChat {
  /** Its id in the export (ChatGPT `id`/`conversation_id`, Claude `uuid`): the same id is not imported twice. */
  id: string;
  source: AiImportSource;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** Messages kept (every variant). */
  messages: number;
  /** Attachments, pictures and files that are not imported (a note stands in their place). */
  attachments: number;
  /** Model of the last answer (info only). */
  model: string | null;
  /** Imported before (skipped). */
  duplicate: boolean;
  /** Older than the retention period of the server: the next clean-up would delete it (not importable). */
  expired: boolean;
}

export interface AiImportPreview {
  /** Handle of the uploaded file for the import (valid for a while, one per user). */
  token: string;
  fileName: string;
  size: number;
  /** What was found: one source, or both. */
  sources: AiImportSource[];
  chats: AiImportPreviewChat[];
  /** Entries that are no chat of a known format or broken. */
  broken: number;
  /** More chats than the import takes (the rest is left out). */
  more: boolean;
  /** The retention period of the server in days (0 = none). */
  retentionDays: number;
}

export interface AiImportJob {
  id: string;
  status: 'running' | 'done' | 'error';
  total: number;
  /** Chats handled so far (imported, skipped or failed). */
  done: number;
  imported: number;
  skipped: number;
  failed: number;
  /** The folder the chats went to (null = none). */
  folderId: string | null;
  error: string | null;
}

/** Most chats one import takes. */
export const AI_IMPORT_MAX_CHATS = 20_000;

export const aiImportStartSchema = z.object({
  token: z.string().min(1).max(64),
  /** The chats to import: `source:id` of the preview's chats (ids of ChatGPT and Claude may be the same). */
  ids: z.array(z.string().min(1).max(220)).min(1).max(AI_IMPORT_MAX_CHATS),
  /** Target folder: an existing one, a new one by name (an existing folder of that name is used), or none. */
  folder: z.union([z.object({ id: z.string().min(1).max(64) }), z.object({ name: z.string().trim().min(1).max(100) }), z.null()]),
  /** Tag the chats with their source ("chatgpt", "claude"). */
  tag: z.boolean().optional(),
  /** The note in place of an attachment that is not imported, in the user's language. */
  attachmentLabel: z.string().trim().min(1).max(80).optional(),
});
export type AiImportStartInput = z.infer<typeof aiImportStartSchema>;
