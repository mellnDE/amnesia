import { CAPABILITIES, type EffectiveAccessDTO, type EffectiveModelDTO, type GroupConnectionAccessDTO, type GroupModelAccessDTO, type UserDTO } from '@vault/shared';
import type { Database } from '../db.js';
import { GroupPolicies } from './group-policies.js';
import { setConnectionAccess } from './ai/model-access.js';

/**
 * Where a user's rights come from (2.25): for the admin's user dialog and the user's own account dialog. `serverMb` is
 * the admin's space of the library (files.libraryMaxMb).
 */
export function effectiveAccess(db: Database, user: UserDTO, serverMb: number, defaultGroupId: string | null): EffectiveAccessDTO {
  const policies = GroupPolicies.for(db);
  const p = policies.of(user.id);
  const personal = new Set(user.personalCapabilities ?? user.capabilities);
  const quota = policies.quota(user.id, serverMb);
  const used = db.get<{ bytes: number }>(
    'SELECT COALESCE(SUM(f.size + COALESCE(d.bytes, 0)), 0) AS bytes FROM ai_files f JOIN ai_library l ON l.file_id = f.id LEFT JOIN ai_file_derived d ON d.file_id = f.id WHERE f.user_id = ?',
    user.id,
  );
  // Models: enabled ones (a Claude plan is its owner's and stays out); usable = the model's list AND the connection's
  // list let the user in (2.25.1). Per list: open to all, or personally granted and/or through groups.
  const rows = db.all<{ id: string; name: string; provider: string; kind: string; m_all: number; m_user: number; m_groups: string | null; c_all: number; c_user: number; c_groups: string | null }>(
    `SELECT m.id, COALESCE(NULLIF(m.display_name, ''), m.model_id) AS name, c.name AS provider, m.kind,
       (m.access = 'all') AS m_all,
       EXISTS (SELECT 1 FROM ai_model_users mu WHERE mu.model_id = m.id AND mu.user_id = ?) AS m_user,
       (SELECT group_concat(g.name, char(31)) FROM ai_model_groups mg JOIN group_members gm ON gm.group_id = mg.group_id JOIN groups g ON g.id = mg.group_id
         WHERE mg.model_id = m.id AND gm.user_id = ?) AS m_groups,
       NOT EXISTS (SELECT 1 FROM ai_connection_access ca WHERE ca.connection_id = c.id AND ca.access = 'restricted') AS c_all,
       EXISTS (SELECT 1 FROM ai_connection_users cu WHERE cu.connection_id = c.id AND cu.user_id = ?) AS c_user,
       (SELECT group_concat(g.name, char(31)) FROM ai_connection_groups cg JOIN group_members gm ON gm.group_id = cg.group_id JOIN groups g ON g.id = cg.group_id
         WHERE cg.connection_id = c.id AND gm.user_id = ?) AS c_groups
     FROM ai_models m JOIN ai_connections c ON c.id = m.connection_id
     WHERE m.enabled = 1 AND c.enabled = 1 AND c.owner_id IS NULL AND c.type NOT IN ('claude-code', 'antigravity')
     ORDER BY m.sort, m.model_id`,
    user.id,
    user.id,
    user.id,
    user.id,
  );
  const split = (v: string | null) => (v ? v.split('\u001f') : []);
  const list: EffectiveModelDTO[] = rows.map((r) => {
    const mGroups = r.m_all ? [] : split(r.m_groups);
    const cGroups = r.c_all ? [] : split(r.c_groups);
    const modelOk = !!r.m_all || !!r.m_user || mGroups.length > 0;
    const connOk = !!r.c_all || !!r.c_user || cGroups.length > 0;
    const usable = modelOk && connOk;
    const personal = (!r.m_all && !!r.m_user) || (!r.c_all && !!r.c_user);
    const groups = [...new Set([...mGroups, ...cGroups])];
    const source: EffectiveModelDTO['source'] = !usable ? 'none' : r.m_all && r.c_all ? 'all' : personal && groups.length ? 'personal+group' : personal ? 'personal' : 'group';
    return {
      id: r.id,
      name: r.name,
      provider: r.provider,
      kind: r.kind === 'image' ? 'image' : 'chat',
      usable,
      source,
      groups,
      ...(usable ? {} : { blocked: !modelOk && !connOk ? ('both' as const) : !modelOk ? ('model' as const) : ('connection' as const) }),
    };
  });
  const models = list;
  const modelGroups = new Set<string>();
  for (const m of list) if (m.usable) for (const g of m.groups) modelGroups.add(g);
  return {
    userId: user.id,
    isAdmin: user.isAdmin,
    groups: p.groups.map((g) => ({ ...g, isDefault: g.id === defaultGroupId })),
    capabilities: CAPABILITIES.map((cap) => ({ cap, personal: personal.has(cap), groups: p.caps.get(cap) ?? [], effective: user.isAdmin || user.capabilities.includes(cap) })),
    quota: { mb: quota.mb, source: quota.source, groups: quota.groups, personalMb: quota.personalMb, groupMb: quota.groupMb, usedBytes: Number(used?.bytes ?? 0) },
    tools: { allowed: p.tools ? [...p.tools] : null, groups: p.toolGroups },
    models: { usable: models.filter((m) => m.usable).length, total: models.length, missing: models.filter((m) => !m.usable).map((m) => m.name).slice(0, 20), groups: [...modelGroups], list: list.slice(0, 500) },
  };
}

/**
 * Enabled models for the group's tab "KI": open to all (badge) or restricted and granted to this group or not;
 * `connectionBlocked` (2.25.1): the connection is restricted and not granted to the group.
 */
export function groupModels(db: Database, groupId: string): GroupModelAccessDTO[] {
  return db
    .all<{ id: string; name: string; provider: string; kind: string; access: string; granted: number; conn_ok: number }>(
      `SELECT m.id, COALESCE(NULLIF(m.display_name, ''), m.model_id) AS name, c.name AS provider, m.kind, m.access,
         EXISTS (SELECT 1 FROM ai_model_groups mg WHERE mg.model_id = m.id AND mg.group_id = ?) AS granted,
         (NOT EXISTS (SELECT 1 FROM ai_connection_access ca WHERE ca.connection_id = c.id AND ca.access = 'restricted')
           OR EXISTS (SELECT 1 FROM ai_connection_groups cg WHERE cg.connection_id = c.id AND cg.group_id = ?)) AS conn_ok
       FROM ai_models m JOIN ai_connections c ON c.id = m.connection_id
       WHERE m.enabled = 1 AND c.enabled = 1 AND c.owner_id IS NULL AND c.type NOT IN ('claude-code', 'antigravity')
       ORDER BY m.sort, m.model_id`,
      groupId,
      groupId,
    )
    .map((r) => ({ id: r.id, name: r.name, provider: r.provider, kind: r.kind, access: r.access === 'all' ? 'all' : 'restricted', granted: !!r.granted, ...(r.conn_ok ? {} : { connectionBlocked: true }) }));
}

/** Enabled connections (without plans through a CLI, which are their owner's) for the group's tab "KI" (2.25.1). */
export function groupConnections(db: Database, groupId: string): GroupConnectionAccessDTO[] {
  return db
    .all<{ id: string; name: string; type: string; restricted: number; granted: number; models: number }>(
      `SELECT c.id, c.name, c.type,
         EXISTS (SELECT 1 FROM ai_connection_access ca WHERE ca.connection_id = c.id AND ca.access = 'restricted') AS restricted,
         EXISTS (SELECT 1 FROM ai_connection_groups cg WHERE cg.connection_id = c.id AND cg.group_id = ?) AS granted,
         (SELECT COUNT(*) FROM ai_models m WHERE m.connection_id = c.id AND m.enabled = 1) AS models
       FROM ai_connections c
       WHERE c.enabled = 1 AND c.owner_id IS NULL AND c.type NOT IN ('claude-code', 'antigravity')
       ORDER BY c.created_at`,
      groupId,
    )
    .map((r) => ({ id: r.id, name: r.name, type: r.type, access: r.restricted ? 'restricted' : 'all', granted: !!r.granted, models: Number(r.models) }));
}

type GrantChange = { id: string; granted: boolean; restrict?: boolean };

/**
 * Grants or takes back restricted models for a group (the same rows as "Zugriff" at the model). `restrict` first makes
 * a model that is open to all restricted (2.25.1: from then on only the granted groups and users). Unknown ids are
 * ignored. Returns the ids whose access mode changed (for the audit).
 */
export function setGroupModels(db: Database, groupId: string, changes: GrantChange[]): string[] {
  const restricted: string[] = [];
  db.transaction(() => {
    for (const c of changes) {
      if (c.restrict && c.granted && db.run("UPDATE ai_models SET access = 'restricted' WHERE id = ? AND access = 'all'", c.id).changes) {
        // "zunächst nur diese Gruppe": grants left over from an earlier restriction do not come back.
        db.run('DELETE FROM ai_model_users WHERE model_id = ?', c.id);
        db.run('DELETE FROM ai_model_groups WHERE model_id = ?', c.id);
        restricted.push(c.id);
      }
      if (c.granted) db.run("INSERT OR IGNORE INTO ai_model_groups (model_id, group_id) SELECT id, ? FROM ai_models WHERE id = ? AND access <> 'all'", groupId, c.id);
      else db.run('DELETE FROM ai_model_groups WHERE model_id = ? AND group_id = ?', c.id, groupId);
    }
  });
  return restricted;
}

/** The same for connections (2.25.1). Claude plans stay out (their owner decides). */
export function setGroupConnections(db: Database, groupId: string, changes: GrantChange[]): string[] {
  const restricted: string[] = [];
  db.transaction(() => {
    for (const c of changes) {
      const conn = db.get<{ type: string; owner_id: string | null }>('SELECT type, owner_id FROM ai_connections WHERE id = ?', c.id);
      if (!conn || conn.owner_id || conn.type === 'claude-code' || conn.type === 'antigravity') continue;
      const isRestricted = !!db.get("SELECT 1 FROM ai_connection_access WHERE connection_id = ? AND access = 'restricted'", c.id);
      if (c.restrict && c.granted && !isRestricted) {
        setConnectionAccess(db, c.id, { access: 'restricted', users: [], groups: [] });
        restricted.push(c.id);
      }
      if (c.granted && (isRestricted || c.restrict)) db.run('INSERT OR IGNORE INTO ai_connection_groups (connection_id, group_id) SELECT ?, id FROM groups WHERE id = ?', c.id, groupId);
      else if (!c.granted) db.run('DELETE FROM ai_connection_groups WHERE connection_id = ? AND group_id = ?', c.id, groupId);
    }
  });
  return restricted;
}
