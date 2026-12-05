// Who may use a model (2.25.1, Paket C): the model's own access list AND its connection's ("Endpunkt"). Both default to
// "all"; a restricted one lets in the users and the members of the groups granted to it. The same rule for everyone,
// admins included (they can grant themselves). One place for the SQL so every path (chat, tasks, ghost text, effective
// rights, the group tab) asks the same question.
import type { Database } from '../../db.js';

export type AccessMode = 'all' | 'restricted';

/** SQL (aliases `m` = ai_models, `c` = ai_connections): the model's own list lets the user in. Params: user id ×2. */
export const MODEL_ACCESS_SQL = `(m.access = 'all'
  OR EXISTS (SELECT 1 FROM ai_model_users mu WHERE mu.model_id = m.id AND mu.user_id = ?)
  OR EXISTS (SELECT 1 FROM ai_model_groups mg JOIN group_members gm ON gm.group_id = mg.group_id WHERE mg.model_id = m.id AND gm.user_id = ?))`;

/** SQL: the connection's list lets the user in (no row in ai_connection_access = all). Params: user id ×2. */
export const CONNECTION_ACCESS_SQL = `(NOT EXISTS (SELECT 1 FROM ai_connection_access ca WHERE ca.connection_id = c.id AND ca.access = 'restricted')
  OR EXISTS (SELECT 1 FROM ai_connection_users cu WHERE cu.connection_id = c.id AND cu.user_id = ?)
  OR EXISTS (SELECT 1 FROM ai_connection_groups cg JOIN group_members gm ON gm.group_id = cg.group_id WHERE cg.connection_id = c.id AND gm.user_id = ?))`;

/** Both lists (model AND connection). Params: user id ×4. */
export const USER_ACCESS_SQL = `(${MODEL_ACCESS_SQL} AND ${CONNECTION_ACCESS_SQL})`;
export const accessParams = (userId: string) => [userId, userId, userId, userId];

/** Whether `userId` passes both lists of model `modelId` (switches and the Claude-plan rule are checked elsewhere). */
export function userMayUseModel(db: Database, modelId: string, userId: string): boolean {
  return !!db.get(`SELECT 1 FROM ai_models m JOIN ai_connections c ON c.id = m.connection_id WHERE m.id = ? AND ${USER_ACCESS_SQL}`, modelId, ...accessParams(userId));
}

export interface ConnectionAccess {
  access: AccessMode;
  users: string[];
  groups: string[];
}

export function connectionAccess(db: Database, connectionId: string): ConnectionAccess {
  const row = db.get<{ access: string }>('SELECT access FROM ai_connection_access WHERE connection_id = ?', connectionId);
  return {
    access: row?.access === 'restricted' ? 'restricted' : 'all',
    users: db.all<{ user_id: string }>('SELECT user_id FROM ai_connection_users WHERE connection_id = ? ORDER BY user_id', connectionId).map((r) => r.user_id),
    groups: db.all<{ group_id: string }>('SELECT group_id FROM ai_connection_groups WHERE connection_id = ? ORDER BY group_id', connectionId).map((r) => r.group_id),
  };
}

/** Replaces what the patch names (lists whole, like at a model). Unknown user/group ids are left out. */
export function setConnectionAccess(db: Database, connectionId: string, patch: Partial<ConnectionAccess>) {
  db.transaction(() => {
    if (patch.access) db.run('INSERT INTO ai_connection_access (connection_id, access) VALUES (?, ?) ON CONFLICT(connection_id) DO UPDATE SET access = excluded.access', connectionId, patch.access);
    if (patch.users) {
      db.run('DELETE FROM ai_connection_users WHERE connection_id = ?', connectionId);
      for (const u of new Set(patch.users)) db.run('INSERT OR IGNORE INTO ai_connection_users (connection_id, user_id) SELECT ?, id FROM users WHERE id = ?', connectionId, u);
    }
    if (patch.groups) {
      db.run('DELETE FROM ai_connection_groups WHERE connection_id = ?', connectionId);
      for (const g of new Set(patch.groups)) db.run('INSERT OR IGNORE INTO ai_connection_groups (connection_id, group_id) SELECT ?, id FROM groups WHERE id = ?', connectionId, g);
    }
  });
}
