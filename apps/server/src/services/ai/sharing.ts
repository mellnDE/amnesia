// Shared AI folders and chats (2.25, Paket B): the access model and the share lists.
//
// Access is computed from the tables on every call (no cache): a share removed, a member leaving a group or a group
// deleted counts at once – for the next request and for the next live event (`AiEvents` asks `canReadChat` when it
// sends). A chat is readable by its owner, by users it is shared with (directly or through a group) and by everyone
// who may see the folder it lies in (the folder's owner and its shares). Temporary chats are never readable by others.
import { AI_SHARES_MAX, type AiFolderRole, type AiShareEntry, type AiShareRole, type AiSharesDTO, type AiShareTargets, type UserDTO } from '@vault/shared';
import { can } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, notFound } from '../../errors.js';
import { toSummary } from '../users.js';
import { GROUP_ORDER_BY, GROUP_ORDER_JOIN } from '../groups.js';

export type ChatAccess = 'owner' | 'viewer';
export type FolderAccess = AiFolderRole;

/** The groups of user `?`. */
const MY_GROUPS = 'SELECT group_id FROM group_members WHERE user_id = ?';

/** owner | editor | viewer | null for a folder (null: no access, or no such folder). One indexed query. */
export function folderAccessOf(db: Database, userId: string, folderId: string): FolderAccess | null {
  const r = db.get<{ user_id: string; role: number | null }>(
    `SELECT f.user_id, (SELECT MAX(CASE s.role WHEN 'editor' THEN 2 ELSE 1 END) FROM ai_folder_shares s
                        WHERE s.folder_id = f.id AND (s.user_id = ? OR s.group_id IN (${MY_GROUPS}))) AS role
       FROM ai_folders f WHERE f.id = ?`,
    userId,
    userId,
    folderId,
  );
  if (!r) return null;
  if (r.user_id === userId) return 'owner';
  return r.role === 2 ? 'editor' : r.role === 1 ? 'viewer' : null;
}

/** owner | viewer | null for a chat. One query for the chat and its direct shares, one more for its folder. */
export function chatAccessOf(db: Database, userId: string, chatId: string): ChatAccess | null {
  const r = db.get<{ user_id: string; temporary: number; folder_id: string | null; direct: number }>(
    `SELECT c.user_id, c.temporary, c.folder_id,
            EXISTS (SELECT 1 FROM ai_chat_shares s WHERE s.chat_id = c.id AND (s.user_id = ? OR s.group_id IN (${MY_GROUPS}))) AS direct
       FROM ai_chats c WHERE c.id = ?`,
    userId,
    userId,
    chatId,
  );
  if (!r) return null;
  if (r.user_id === userId) return 'owner';
  if (r.temporary) return null;
  if (r.direct) return 'viewer';
  return r.folder_id && folderAccessOf(db, userId, r.folder_id) ? 'viewer' : null;
}

/**
 * The CTEs `my_groups(group_id)` and `my_folders(folder_id)` (folders the user owns or that are shared with them) for
 * user `?` (three parameters: user, user, user). Used by the batch queries below.
 */
const READER_CTE = `WITH my_groups(group_id) AS (${MY_GROUPS}),
  my_folders(folder_id) AS (SELECT folder_id FROM ai_folder_shares WHERE user_id = ? OR group_id IN (SELECT group_id FROM my_groups)
                            UNION SELECT id FROM ai_folders WHERE user_id = ?)`;

/** The condition "user `?` may read chat `c`" inside READER_CTE (parameters: user, user). */
const READABLE = `(c.user_id = ? OR (c.temporary = 0 AND (c.folder_id IN (SELECT folder_id FROM my_folders)
  OR EXISTS (SELECT 1 FROM ai_chat_shares s WHERE s.chat_id = c.id AND (s.user_id = ? OR s.group_id IN (SELECT group_id FROM my_groups))))))`;

/** Of `ids`, those the user may read – one statement for a whole list (fork bar, `forkOf` titles). */
export function readableChatIds(db: Database, userId: string, ids: string[]): Set<string> {
  const list = [...new Set(ids.filter(Boolean))];
  if (!list.length) return new Set();
  const rows = db.all<{ id: string }>(`${READER_CTE} SELECT c.id FROM ai_chats c WHERE c.id IN (SELECT value FROM json_each(?)) AND ${READABLE}`, userId, userId, userId, JSON.stringify(list), userId, userId);
  return new Set(rows.map((r) => r.id));
}

/**
 * Someone else's chats the user may read, newest first. `scope`: `shared` – shared directly or lying in a folder shared
 * with the user ("Mit mir geteilt"); `ownFolders` – those of others in the user's own folders (the folder owner's
 * sidebar); `all` – any of both. The columns of `ai_chats` plus `owner_*`, `via` ('chat'|'folder') and `shared_at`;
 * `extraCols`/`extraJoin` (with `c` as the chat) are added, `where` (with `args`) narrows. At most `limit` rows.
 */
export function readableForeignChats(db: Database, userId: string, o: { scope: 'shared' | 'ownFolders' | 'all'; limit: number; archived?: boolean; extraCols?: string; extraJoin?: string; where?: string; args?: unknown[] }): Row[] {
  const scope =
    o.scope === 'ownFolders'
      ? 'c.folder_id IN (SELECT id FROM ai_folders WHERE user_id = ?)'
      : o.scope === 'shared'
        ? '(c.id IN (SELECT chat_id FROM direct) OR c.folder_id IN (SELECT folder_id FROM via_folder))'
        : '(c.id IN (SELECT chat_id FROM direct) OR c.folder_id IN (SELECT folder_id FROM my_folders))';
  return db.all(
    `${READER_CTE},
     direct(chat_id, at) AS (SELECT chat_id, MIN(created_at) FROM ai_chat_shares WHERE user_id = ? OR group_id IN (SELECT group_id FROM my_groups) GROUP BY chat_id),
     via_folder(folder_id, at) AS (SELECT folder_id, MIN(created_at) FROM ai_folder_shares WHERE user_id = ? OR group_id IN (SELECT group_id FROM my_groups) GROUP BY folder_id)
     SELECT c.*, u.username AS owner_username, u.display_name AS owner_display_name, u.avatar_version AS owner_avatar_version,
            CASE WHEN d.chat_id IS NOT NULL THEN 'chat' ELSE 'folder' END AS via,
            COALESCE(d.at, vf.at, c.created_at) AS shared_at${o.extraCols ? `, ${o.extraCols}` : ''}
       FROM ai_chats c JOIN users u ON u.id = c.user_id
       LEFT JOIN direct d ON d.chat_id = c.id LEFT JOIN via_folder vf ON vf.folder_id = c.folder_id ${o.extraJoin ?? ''}
      WHERE c.user_id <> ? AND c.temporary = 0 AND c.archived = ? AND ${scope}${o.where ? ` AND ${o.where}` : ''}
      ORDER BY c.updated_at DESC LIMIT ?`,
    userId,
    userId,
    userId,
    userId,
    userId,
    userId,
    o.archived ? 1 : 0,
    ...(o.scope === 'ownFolders' ? [userId] : []),
    ...(o.args ?? []),
    o.limit,
  );
}

/** The owner of a row of `readableForeignChats` as the DTOs carry it. */
export function ownerOf(r: Row) {
  return toSummary({ id: r.user_id, username: r.owner_username, display_name: r.owner_display_name, ...(r.owner_avatar_version != null ? { avatar_version: r.owner_avatar_version } : {}) });
}

/** Everyone who may hear of a chat: its owner, its readers through shares, the owner and readers of its folder. */
export function chatRecipients(db: Database, chatId: string): string[] {
  return db
    .all<{ u: string }>(
      `SELECT c.user_id AS u FROM ai_chats c WHERE c.id = ?
       UNION SELECT s.user_id FROM ai_chat_shares s WHERE s.chat_id = ? AND s.user_id IS NOT NULL
       UNION SELECT gm.user_id FROM ai_chat_shares s JOIN group_members gm ON gm.group_id = s.group_id WHERE s.chat_id = ?
       UNION SELECT f.user_id FROM ai_chats c JOIN ai_folders f ON f.id = c.folder_id WHERE c.id = ?
       UNION SELECT fs.user_id FROM ai_chats c JOIN ai_folder_shares fs ON fs.folder_id = c.folder_id WHERE c.id = ? AND fs.user_id IS NOT NULL
       UNION SELECT gm.user_id FROM ai_chats c JOIN ai_folder_shares fs ON fs.folder_id = c.folder_id JOIN group_members gm ON gm.group_id = fs.group_id WHERE c.id = ?`,
      chatId,
      chatId,
      chatId,
      chatId,
      chatId,
      chatId,
    )
    .map((r) => r.u);
}

/** Everyone who may see a folder: its owner and its shares (groups expanded). */
export function folderRecipients(db: Database, folderId: string): string[] {
  return db
    .all<{ u: string }>(
      `SELECT user_id AS u FROM ai_folders WHERE id = ?
       UNION SELECT user_id FROM ai_folder_shares WHERE folder_id = ? AND user_id IS NOT NULL
       UNION SELECT gm.user_id FROM ai_folder_shares s JOIN group_members gm ON gm.group_id = s.group_id WHERE s.folder_id = ?`,
      folderId,
      folderId,
      folderId,
    )
    .map((r) => r.u);
}

/** The result of changing a share list: who gained or lost access, for events and the audit log. */
export interface ShareChange {
  dto: AiSharesDTO;
  added: { kind: 'user' | 'group'; id: string; role?: AiShareRole }[];
  removed: { kind: 'user' | 'group'; id: string }[];
  changedRole: { kind: 'user' | 'group'; id: string; role: AiShareRole }[];
  /** Users whose view changed (before ∪ after, groups expanded) – also those who lost access. */
  affected: string[];
  /** Chats of members moved out of the folder ("ohne Ordner") because their owner lost access. */
  moved: { chatId: string; userId: string }[];
}

type Target = { kind: 'user' | 'group'; id: string; role: AiShareRole };

/**
 * The share lists of folders and chats (owner only). Targets: active users but the owner, and groups – the owner's own
 * groups, any group for those who manage groups. Changes replace the whole list; afterwards the chats of members who
 * lost the folder leave it (their `folder_id` becomes NULL, decided by the user: "Chats zu ‚ohne Ordner‘").
 */
export class AiSharing {
  constructor(private db: Database) {}

  /** Users and groups the user may share with. */
  targets(user: UserDTO): AiShareTargets {
    const users = this.db
      .all('SELECT id, username, display_name, avatar_version FROM users WHERE disabled = 0 AND id <> ? ORDER BY username COLLATE NOCASE', user.id)
      .map((r) => toSummary(r as { id: string; username: string; display_name: string; avatar_version: number }));
    const all = can(user, 'group.manage');
    const groups = this.db.all<{ id: string; name: string; n: number }>(
      `SELECT g.id, g.name, (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS n FROM groups g ${GROUP_ORDER_JOIN}
        ${all ? '' : 'WHERE g.id IN (SELECT group_id FROM group_members WHERE user_id = ?)'} ORDER BY ${GROUP_ORDER_BY}`,
      ...(all ? [] : [user.id]),
    );
    return { users, groups: groups.map((g) => ({ id: g.id, name: g.name, memberCount: g.n })) };
  }

  private ownFolder(userId: string, folderId: string): Row {
    const f = this.db.get('SELECT * FROM ai_folders WHERE id = ? AND user_id = ?', folderId, userId);
    if (!f) throw notFound('Ordner nicht gefunden');
    return f;
  }

  private ownChat(userId: string, chatId: string): Row {
    const c = this.db.get('SELECT * FROM ai_chats WHERE id = ? AND user_id = ?', chatId, userId);
    if (!c) throw notFound('Chat nicht gefunden');
    return c;
  }

  private list(table: 'ai_folder_shares' | 'ai_chat_shares', col: 'folder_id' | 'chat_id', id: string, ownerId: string): AiSharesDTO {
    const role = table === 'ai_folder_shares' ? 's.role' : "'viewer'";
    const users = this.db.all(
      `SELECT u.id, u.username, u.display_name, u.avatar_version, ${role} AS role, s.created_at FROM ${table} s JOIN users u ON u.id = s.user_id WHERE s.${col} = ? ORDER BY u.username COLLATE NOCASE`,
      id,
    );
    const groups = this.db.all(
      `SELECT g.id, g.name, ${role} AS role, s.created_at, (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS n FROM ${table} s JOIN groups g ON g.id = s.group_id ${GROUP_ORDER_JOIN} WHERE s.${col} = ? ORDER BY ${GROUP_ORDER_BY}`,
      id,
    );
    const owner = this.db.get('SELECT id, username, display_name, avatar_version FROM users WHERE id = ?', ownerId);
    const shares: AiShareEntry[] = [
      ...users.map((u) => ({ kind: 'user' as const, id: u.id, name: u.display_name || u.username, username: u.username, ...(u.avatar_version ? { avatarVersion: Number(u.avatar_version) } : {}), role: u.role as AiShareRole, createdAt: u.created_at })),
      ...groups.map((g) => ({ kind: 'group' as const, id: g.id, name: g.name, memberCount: g.n, role: g.role as AiShareRole, createdAt: g.created_at })),
    ];
    return { owner: toSummary(owner as { id: string; username: string; display_name: string }), shares };
  }

  folderShares(userId: string, folderId: string): AiSharesDTO {
    this.ownFolder(userId, folderId);
    return this.list('ai_folder_shares', 'folder_id', folderId, userId);
  }

  chatShares(userId: string, chatId: string): AiSharesDTO {
    this.ownChat(userId, chatId);
    return this.list('ai_chat_shares', 'chat_id', chatId, userId);
  }

  /** Checks the targets of a new list: known, active, not the owner; groups the owner may use. Duplicates: the last wins. */
  private targetsOf(user: UserDTO, input: { userId?: string; groupId?: string; role?: AiShareRole }[], folder: boolean): Target[] {
    if (input.length > AI_SHARES_MAX) throw badRequest(`Höchstens ${AI_SHARES_MAX} Freigaben`);
    const allGroups = can(user, 'group.manage');
    const out = new Map<string, Target>();
    for (const t of input) {
      const role: AiShareRole = folder && t.role === 'editor' ? 'editor' : 'viewer';
      if (t.userId) {
        if (t.userId === user.id) throw badRequest('Mit dir selbst teilen geht nicht');
        // Unknown and disabled users look the same (no hint which accounts exist besides the directory).
        if (!this.db.get('SELECT 1 FROM users WHERE id = ? AND disabled = 0', t.userId)) throw notFound('Benutzer nicht gefunden');
        out.set(`u|${t.userId}`, { kind: 'user', id: t.userId, role });
      } else if (t.groupId) {
        const ok = allGroups ? this.db.get('SELECT 1 FROM groups WHERE id = ?', t.groupId) : this.db.get('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?', t.groupId, user.id);
        if (!ok) throw notFound('Gruppe nicht gefunden');
        out.set(`g|${t.groupId}`, { kind: 'group', id: t.groupId, role });
      }
    }
    return [...out.values()];
  }

  /** Replaces a share list; returns what changed. Runs in one transaction. */
  private replace(table: 'ai_folder_shares' | 'ai_chat_shares', col: 'folder_id' | 'chat_id', id: string, targets: Target[]): Pick<ShareChange, 'added' | 'removed' | 'changedRole'> {
    const folder = table === 'ai_folder_shares';
    const before = this.db.all<{ user_id: string | null; group_id: string | null; role?: string }>(`SELECT user_id, group_id${folder ? ', role' : ''} FROM ${table} WHERE ${col} = ?`, id);
    const key = (r: { user_id: string | null; group_id: string | null }) => (r.user_id ? `u|${r.user_id}` : `g|${r.group_id}`);
    const old = new Map(before.map((r) => [key(r), r]));
    const next = new Map(targets.map((t) => [`${t.kind === 'user' ? 'u' : 'g'}|${t.id}`, t]));
    const added: ShareChange['added'] = [];
    const removed: ShareChange['removed'] = [];
    const changedRole: ShareChange['changedRole'] = [];
    const t = now();
    this.db.transaction(() => {
      for (const [k, r] of old) {
        if (next.has(k)) continue;
        if (r.user_id) this.db.run(`DELETE FROM ${table} WHERE ${col} = ? AND user_id = ?`, id, r.user_id);
        else this.db.run(`DELETE FROM ${table} WHERE ${col} = ? AND group_id = ?`, id, r.group_id);
        removed.push({ kind: r.user_id ? 'user' : 'group', id: (r.user_id ?? r.group_id)! });
      }
      for (const [k, tg] of next) {
        const was = old.get(k);
        const userId = tg.kind === 'user' ? tg.id : null;
        const groupId = tg.kind === 'group' ? tg.id : null;
        if (!was) {
          if (folder) this.db.run('INSERT INTO ai_folder_shares (folder_id, user_id, group_id, role, created_at) VALUES (?, ?, ?, ?, ?)', id, userId, groupId, tg.role, t);
          else this.db.run('INSERT INTO ai_chat_shares (chat_id, user_id, group_id, created_at) VALUES (?, ?, ?, ?)', id, userId, groupId, t);
          added.push({ kind: tg.kind, id: tg.id, ...(folder ? { role: tg.role } : {}) });
        } else if (folder && was.role !== tg.role) {
          this.db.run(`UPDATE ai_folder_shares SET role = ? WHERE folder_id = ? AND ${userId ? 'user_id' : 'group_id'} = ?`, tg.role, id, tg.id);
          changedRole.push({ kind: tg.kind, id: tg.id, role: tg.role });
        }
      }
    });
    return { added, removed, changedRole };
  }

  setFolderShares(user: UserDTO, folderId: string, input: { userId?: string; groupId?: string; role?: AiShareRole }[]): ShareChange {
    this.ownFolder(user.id, folderId);
    const targets = this.targetsOf(user, input, true);
    const before = folderRecipients(this.db, folderId);
    const diff = this.replace('ai_folder_shares', 'folder_id', folderId, targets);
    const after = folderRecipients(this.db, folderId);
    const moved = this.reconcileFolder(folderId);
    const affected = [...new Set([...before, ...after])];
    return { ...diff, dto: this.list('ai_folder_shares', 'folder_id', folderId, user.id), affected, moved };
  }

  setChatShares(user: UserDTO, chatId: string, input: { userId?: string; groupId?: string }[]): ShareChange {
    const chat = this.ownChat(user.id, chatId);
    const targets = this.targetsOf(user, input, false);
    if (chat.temporary && targets.length) throw badRequest('Temporäre Chats lassen sich nicht teilen');
    const before = this.directChatReaders(chatId);
    const diff = this.replace('ai_chat_shares', 'chat_id', chatId, targets);
    const after = this.directChatReaders(chatId);
    const affected = [...new Set([user.id, ...before, ...after])];
    return { ...diff, dto: this.list('ai_chat_shares', 'chat_id', chatId, user.id), affected, moved: [] };
  }

  /** Users a chat is shared with directly (groups expanded). */
  private directChatReaders(chatId: string): string[] {
    return this.db
      .all<{ u: string }>(
        'SELECT user_id AS u FROM ai_chat_shares WHERE chat_id = ? AND user_id IS NOT NULL UNION SELECT gm.user_id FROM ai_chat_shares s JOIN group_members gm ON gm.group_id = s.group_id WHERE s.chat_id = ?',
        chatId,
        chatId,
      )
      .map((r) => r.u);
  }

  /** Members' chats in the folder whose owner may not see the folder any more go to "ohne Ordner". */
  reconcileFolder(folderId: string): { chatId: string; userId: string }[] {
    const owner = this.db.get<{ user_id: string }>('SELECT user_id FROM ai_folders WHERE id = ?', folderId)?.user_id;
    if (!owner) return [];
    const moved: { chatId: string; userId: string }[] = [];
    for (const { user_id } of this.db.all<{ user_id: string }>('SELECT DISTINCT user_id FROM ai_chats WHERE folder_id = ? AND user_id <> ?', folderId, owner)) {
      if (folderAccessOf(this.db, user_id, folderId)) continue;
      for (const c of this.db.all<{ id: string }>('SELECT id FROM ai_chats WHERE folder_id = ? AND user_id = ?', folderId, user_id)) moved.push({ chatId: c.id, userId: user_id });
      this.db.run('UPDATE ai_chats SET folder_id = NULL WHERE folder_id = ? AND user_id = ?', folderId, user_id);
    }
    return moved;
  }

  /**
   * After a change of group membership (or a group deleted): the user's chats in folders of others they cannot see any
   * more go to "ohne Ordner". Returns the moved chats and the owners of those folders (their view changed too).
   */
  reconcileUser(userId: string): { moved: { chatId: string; userId: string }[]; folderOwners: string[] } {
    const moved: { chatId: string; userId: string }[] = [];
    const owners = new Set<string>();
    const rows = this.db.all<{ folder_id: string; owner: string }>(
      'SELECT DISTINCT c.folder_id, f.user_id AS owner FROM ai_chats c JOIN ai_folders f ON f.id = c.folder_id WHERE c.user_id = ? AND f.user_id <> ?',
      userId,
      userId,
    );
    for (const r of rows) {
      if (folderAccessOf(this.db, userId, r.folder_id)) continue;
      for (const c of this.db.all<{ id: string }>('SELECT id FROM ai_chats WHERE folder_id = ? AND user_id = ?', r.folder_id, userId)) moved.push({ chatId: c.id, userId });
      this.db.run('UPDATE ai_chats SET folder_id = NULL WHERE folder_id = ? AND user_id = ?', r.folder_id, userId);
      owners.add(r.owner);
    }
    return { moved, folderOwners: [...owners] };
  }

  /** How many shares an own folder / chat has (the sidebar's marks). */
  folderShareCounts(userId: string): Map<string, number> {
    return new Map(this.db.all<{ id: string; n: number }>('SELECT s.folder_id AS id, COUNT(*) AS n FROM ai_folder_shares s JOIN ai_folders f ON f.id = s.folder_id WHERE f.user_id = ? GROUP BY s.folder_id', userId).map((r) => [r.id, r.n]));
  }
}
