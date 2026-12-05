// Shared AI folders and chats (2.25, Paket B): who may read what, and the DTOs of the share dialogs and "Mit mir geteilt".
import { z } from 'zod';
import type { AiChatSummary, AiFolderDTO } from './ai.js';
import type { UserSummary } from './api.js';

const id = z.string().min(1).max(64);

/** What the caller may do with a chat: its owner everything, a reader (shared chat, shared folder) only read and fork. */
export type AiChatAccess = 'owner' | 'viewer';
/** What the caller may do with a folder: viewer reads all chats in it and starts own ones; editor also changes knowledge and instructions. */
export type AiFolderRole = 'owner' | 'editor' | 'viewer';
/** The role a share gives (folders: viewer or editor; chats: always viewer). */
export type AiShareRole = 'viewer' | 'editor';

/** Most entries (users + groups) of one folder's or chat's share list. */
export const AI_SHARES_MAX = 50;

const shareTarget = z
  .object({ userId: id.optional(), groupId: id.optional() })
  .strict()
  .refine((t) => !!t.userId !== !!t.groupId, { message: 'Genau ein Nutzer oder eine Gruppe' });

/** `PUT /ai/folders/:id/shares`: the whole list (replaces what was there; missing entries are revoked). */
export const aiFolderSharesSchema = z
  .object({
    shares: z
      .array(
        z
          .object({ userId: id.optional(), groupId: id.optional(), role: z.enum(['viewer', 'editor']).default('viewer') })
          .strict()
          .refine((t) => !!t.userId !== !!t.groupId, { message: 'Genau ein Nutzer oder eine Gruppe' }),
      )
      .max(AI_SHARES_MAX),
  })
  .strict();
export type AiFolderSharesInput = z.input<typeof aiFolderSharesSchema>;

/** `PUT /ai/chats/:id/shares`: the whole list (read only; an empty list ends sharing). */
export const aiChatSharesSchema = z.object({ shares: z.array(shareTarget).max(AI_SHARES_MAX) }).strict();
export type AiChatSharesInput = z.infer<typeof aiChatSharesSchema>;

/** One entry of a share list. */
export interface AiShareEntry {
  kind: 'user' | 'group';
  /** User id or group id. */
  id: string;
  /** Display name of the user, name of the group. */
  name: string;
  /** Users only. */
  username?: string;
  avatarVersion?: number;
  /** Groups only: members now. */
  memberCount?: number;
  /** Folders: viewer or editor; chats: always viewer. */
  role: AiShareRole;
  createdAt: string;
}

/** `GET/PUT /ai/folders/:id/shares` and `/ai/chats/:id/shares` (owner only). */
export interface AiSharesDTO {
  owner: UserSummary;
  shares: AiShareEntry[];
}

/** Whom the caller may share with (`GET /ai/share-targets`): active users but the caller; groups the caller is in (all for group managers). */
export interface AiShareTargets {
  users: UserSummary[];
  groups: { id: string; name: string; memberCount: number }[];
}

/** A folder someone else shared with the caller. */
export interface AiSharedFolder extends AiFolderDTO {
  owner: UserSummary;
  role: 'editor' | 'viewer';
  /** When the caller got access (the oldest share that gives it). */
  sharedAt: string;
}

/**
 * `GET /ai/shared` ("Mit mir geteilt"): folders shared with the caller, and the chats of others the caller may read –
 * shared directly (`via: 'chat'`) or lying in a shared folder (`via: 'folder'`). The caller's own chats in shared
 * folders are in `GET /ai/chats` (their `folderId` points to a folder here).
 */
export interface AiSharedDTO {
  folders: AiSharedFolder[];
  chats: (AiChatSummary & { owner: UserSummary; access: 'viewer'; via: 'chat' | 'folder'; sharedAt: string })[];
  /** More chats than listed (at most AI_SHARED_CHATS_MAX). */
  more?: boolean;
}

/** Most chats of others listed by `GET /ai/shared`. */
export const AI_SHARED_CHATS_MAX = 2000;
