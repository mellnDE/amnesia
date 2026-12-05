import { t, tn, type AiChatSharesInput, type AiChatDTO, type AiChatSummary, type AiFolderDTO, type AiFolderRole, type AiFolderSharesInput, type AiShareEntry, type AiSharedDTO, type AiShareRole, type AiShareTargets, type UserSummary } from '@vault/shared';
import { byLastUse } from './sidebar-list';
import { chatAccess } from './chat-ui';

/**
 * Shared AI folders and chats in the web UI (2.25, package B, preview 4–6 variant A): the rules of the share dialog,
 * the section "Mit mir geteilt", the read-only hint of a shared chat and the roles on a folder – kept apart from the
 * components so that they can be tested.
 */

/** A user or group the dialog offers (from `GET /ai/share-targets`). */
export type ShareCandidate =
  | { kind: 'user'; id: string; name: string; username: string; avatarVersion?: number }
  | { kind: 'group'; id: string; name: string; memberCount: number };

/** Most suggestions shown under the search field. */
export const SHARE_SUGGEST_MAX = 8;

/**
 * Suggestions for the search of the share dialog: users (name or @username) and groups (name) matching `query`, not
 * yet in the list; users first. An empty query lists nothing (the field says what to type).
 */
export function shareSuggestions(targets: AiShareTargets | null, query: string, taken: Pick<AiShareEntry, 'kind' | 'id'>[], max = SHARE_SUGGEST_MAX): ShareCandidate[] {
  const q = query.trim().replace(/^@/, '').toLocaleLowerCase();
  if (!targets || !q) return [];
  const has = new Set(taken.map((e) => `${e.kind}:${e.id}`));
  const hit = (...texts: (string | undefined)[]) => texts.some((x) => !!x && x.toLocaleLowerCase().includes(q));
  const users: ShareCandidate[] = targets.users
    .filter((u) => !has.has(`user:${u.id}`) && hit(u.displayName, u.username))
    .map((u) => ({ kind: 'user', id: u.id, name: u.displayName, username: u.username, ...(u.avatarVersion ? { avatarVersion: u.avatarVersion } : {}) }));
  const groups: ShareCandidate[] = targets.groups.filter((g) => !has.has(`group:${g.id}`) && hit(g.name)).map((g) => ({ kind: 'group', id: g.id, name: g.name, memberCount: g.memberCount }));
  return [...users, ...groups].slice(0, max);
}

/** The list with one more entry (at the end, role `viewer` unless given); an entry already there stays as it was. */
export function withShare(list: AiShareEntry[], c: ShareCandidate, role: AiShareRole = 'viewer', now = new Date().toISOString()): AiShareEntry[] {
  if (list.some((e) => e.kind === c.kind && e.id === c.id)) return list;
  const entry: AiShareEntry =
    c.kind === 'user'
      ? { kind: 'user', id: c.id, name: c.name, username: c.username, ...(c.avatarVersion ? { avatarVersion: c.avatarVersion } : {}), role, createdAt: now }
      : { kind: 'group', id: c.id, name: c.name, memberCount: c.memberCount, role, createdAt: now };
  return [...list, entry];
}

/** The list after the role select of one row: another role, or `remove` (the entry leaves). */
export function withRole(list: AiShareEntry[], target: Pick<AiShareEntry, 'kind' | 'id'>, role: AiShareRole | 'remove'): AiShareEntry[] {
  if (role === 'remove') return list.filter((e) => !(e.kind === target.kind && e.id === target.id));
  return list.map((e) => (e.kind === target.kind && e.id === target.id ? { ...e, role } : e));
}

/** Body of `PUT /ai/folders/:id/shares`: the whole list with roles. */
export const folderSharesInput = (list: AiShareEntry[]): AiFolderSharesInput['shares'] => list.map((e) => (e.kind === 'user' ? { userId: e.id, role: e.role } : { groupId: e.id, role: e.role }));

/** Body of `PUT /ai/chats/:id/shares`: the whole list, read only – no `role` (the server answers 400 to one). */
export const chatSharesInput = (list: AiShareEntry[]): AiChatSharesInput['shares'] => list.map((e) => (e.kind === 'user' ? { userId: e.id } : { groupId: e.id }));

/** The role in words (select of the folder dialog, the folder page, tooltips). */
export const roleLabel = (role: AiFolderRole | AiShareRole) => (role === 'editor' ? t('Bearbeiten') : role === 'viewer' ? t('Ansehen') : t('Besitzer'));

/** "@lena" or "Gruppe · 4 Mitglieder" under a name. */
export function shareHint(e: Pick<AiShareEntry, 'kind' | 'username' | 'memberCount'>): string {
  if (e.kind === 'group') return tn(e.memberCount ?? 0, 'Gruppe · 1 Mitglied', 'Gruppe · {n} Mitglieder');
  return e.username ? `@${e.username}` : '';
}

/** Someone else's chat (shared with the caller or lying in a folder of the caller): read only. */
export const isForeign = (c: object) => chatAccess(c) !== 'own';

/** The owner of a chat of someone else (the small avatar in the column), null for the caller's own chats. */
export const foreignOwner = (c: Pick<AiChatSummary, 'access' | 'owner'>): UserSummary | null => (isForeign(c) && c.owner ? c.owner : null);

/** Ids of the folders that lie in "Mit mir geteilt" (folders of others). */
export const sharedFolderIds = (shared: Pick<AiSharedDTO, 'folders'> | null) => new Set((shared?.folders ?? []).map((f) => f.id));

/**
 * A chat of the normal list without a folder shown elsewhere: no folder, or one neither the caller's own nor shared
 * with the caller (it was taken back meanwhile).
 */
export function isLoose(c: Pick<AiChatSummary, 'folderId'>, folders: Pick<AiFolderDTO, 'id'>[], shared: Pick<AiSharedDTO, 'folders'> | null): boolean {
  if (!c.folderId) return true;
  return !folders.some((f) => f.id === c.folderId) && !sharedFolderIds(shared).has(c.folderId);
}

/** One folder of "Mit mir geteilt" with its chats: others' (read only) and the caller's own (started in it). */
export interface SharedFolderSection {
  folder: AiSharedDTO['folders'][number];
  chats: AiChatSummary[];
}

/**
 * The section "Mit mir geteilt" at the top of the column (variant A): shared folders with all their chats (others'
 * from `GET /ai/shared`, own from `GET /ai/chats`), then the single chats shared directly (newest first). A chat
 * shared directly that also lies in a shared folder shows in the folder only.
 */
export function sharedSections(shared: AiSharedDTO | null, own: AiChatSummary[]): { folders: SharedFolderSection[]; chats: AiChatSummary[] } {
  if (!shared) return { folders: [], chats: [] };
  const ids = sharedFolderIds(shared);
  const folders = shared.folders.map((folder) => ({
    folder,
    chats: byLastUse([...shared.chats.filter((c) => c.folderId === folder.id), ...own.filter((c) => c.folderId === folder.id && !isForeign(c))]),
  }));
  const chats = byLastUse(shared.chats.filter((c) => !c.folderId || !ids.has(c.folderId)));
  return { folders, chats };
}

/** Whether there is anything for "Mit mir geteilt". */
export const hasShared = (shared: AiSharedDTO | null) => !!shared && (shared.folders.length > 0 || shared.chats.length > 0);

/** The caller's role on a folder: owner of an own one, the share's role on one of others, null when unknown. */
export function folderRole(id: string | null | undefined, folders: Pick<AiFolderDTO, 'id'>[], shared: Pick<AiSharedDTO, 'folders'> | null): AiFolderRole | null {
  if (!id) return null;
  if (folders.some((f) => f.id === id)) return 'owner';
  return shared?.folders.find((f) => f.id === id)?.role ?? null;
}

/** A folder by id, own or shared with the caller. */
export function findFolder(id: string | null | undefined, folders: AiFolderDTO[], shared: Pick<AiSharedDTO, 'folders'> | null): AiFolderDTO | undefined {
  if (!id) return undefined;
  return folders.find((f) => f.id === id) ?? shared?.folders.find((f) => f.id === id);
}

/** What a role may do on the folder page: knowledge and instructions (editor), the folder's other settings (owner). */
export function folderRights(role: AiFolderRole | null): { knowledge: boolean; instructions: boolean; settings: boolean; share: boolean } {
  return { knowledge: role === 'owner' || role === 'editor', instructions: role === 'owner' || role === 'editor', settings: role === 'owner', share: role === 'owner' };
}

/**
 * The read-only hint over a shared chat (variant A): whose chat, and the shared folder it lies in (when the caller
 * sees it through a folder: own folder of the caller or one shared with the caller). null for the caller's own chats.
 */
export function shareBanner(chat: Pick<AiChatSummary, 'access' | 'owner' | 'folderId'> | null, folders: Pick<AiFolderDTO, 'id' | 'name'>[], shared: Pick<AiSharedDTO, 'folders'> | null): { owner: UserSummary | null; folder: string | null } | null {
  if (!chat || !isForeign(chat)) return null;
  const folder = chat.folderId ? (folders.find((f) => f.id === chat.folderId) ?? shared?.folders.find((f) => f.id === chat.folderId)) : undefined;
  return { owner: chat.owner ?? null, folder: folder?.name ?? null };
}

/**
 * "Anweisungen von Lena · geändert vor 2 Tagen" over a folder's instructions (2.25, S-181): only for a shared folder
 * (own with shares, or someone else's) with instructions; "von dir" when the caller wrote them. null otherwise.
 */
export function instructionsAuthor(
  folder: Pick<AiFolderDTO, 'settings' | 'sharedWith' | 'instructionsBy' | 'instructionsAt'>,
  role: AiFolderRole | null,
  meId: string | null | undefined,
  when: (iso: string) => string,
): { text: string; foreign: boolean } | null {
  if (!folder.settings.systemPrompt?.trim() || !folder.instructionsAt) return null;
  if (role === 'owner' && !folder.sharedWith && (!folder.instructionsBy || folder.instructionsBy.id === meId)) return null;
  const mine = !!folder.instructionsBy && folder.instructionsBy.id === meId;
  const at = when(folder.instructionsAt);
  if (mine) return { text: t('Anweisungen von dir · geändert {when}', { when: at }), foreign: false };
  return { text: t('Anweisungen von {name} · geändert {when}', { name: folder.instructionsBy?.displayName ?? t('einem früheren Mitglied'), when: at }), foreign: true };
}

/**
 * The quiet line under the head of the caller's own chat in a shared folder whose instructions or knowledge come from
 * someone else (2.25, S-181): whose they are and that reading tools ask first. null when nothing of that applies.
 */
export function foreignFolderLine(chat: Pick<AiChatDTO, 'foreignFolder' | 'access'> | null): { text: string; title: string } | null {
  const f = chat?.foreignFolder;
  if (!chat || !f || isForeign(chat)) return null;
  const name = f.by?.displayName ?? t('einem früheren Mitglied');
  const text =
    f.what === 'knowledge'
      ? t('Wissen des Ordners „{folder}“ von {name} gilt', { folder: f.folderName, name })
      : t('Anweisungen des Ordners „{folder}“ von {name} gelten', { folder: f.folderName, name });
  const title = f.consent
    ? t('Du hast in diesem Chat erlaubt, dass die KI deine Notizen, Dateien und MCP-Server liest. Ändert jemand die Anweisungen oder das Wissen, fragt sie erneut.')
    : t('Bevor die KI deine Notizen, Dateien oder MCP-Server liest, fragt sie einmal in diesem Chat nach.');
  return { text, title };
}
