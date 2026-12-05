import type { MemberRole, VaultDTO, VaultIconId, VaultMemberDTO, VaultRole } from '@vault/shared';
import { now, type Database, type Row } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { newId, toSummary } from './users.js';

const VAULT_COLUMNS = `
  v.*, u.username AS owner_username, u.display_name AS owner_display_name, u.avatar_version AS owner_avatar_version,
    (SELECT COUNT(*) FROM (
       SELECT m.user_id FROM vault_members m WHERE m.vault_id = v.id
       UNION SELECT gm.user_id FROM group_vaults gv JOIN group_members gm ON gm.group_id = gv.group_id WHERE gv.vault_id = v.id
     ) x WHERE x.user_id != v.owner_id) + 1 AS member_count`;
const VAULT_FROM = 'FROM vaults v JOIN users u ON u.id = v.owner_id';
const VAULT_SELECT = `SELECT ${VAULT_COLUMNS} ${VAULT_FROM}`;

/** Highest role a user gets through group links (null if none). */
const GROUP_ROLE_SQL = `(SELECT CASE WHEN SUM(gv.role = 'editor') > 0 THEN 'editor' WHEN COUNT(*) > 0 THEN 'viewer' END
  FROM group_vaults gv JOIN group_members gm ON gm.group_id = gv.group_id WHERE gv.vault_id = v.id AND gm.user_id = ?)`;

function higher(a: VaultRole | null, b: VaultRole | null): VaultRole | null {
  const rank = (r: VaultRole | null) => (r === 'owner' ? 3 : r === 'editor' ? 2 : r === 'viewer' ? 1 : 0);
  return rank(a) >= rank(b) ? a : b;
}

/** Whether a vault is shown as a course (2.27; set by the app from the vault settings). */
let courseOf: (vaultId: string) => boolean = () => false;
export function setVaultCourseFlag(fn: (vaultId: string) => boolean) {
  courseOf = fn;
}
/** Whether a vault is shown as a course (for lists outside this service, 2.30). */
export const isCourseVault = (vaultId: string) => courseOf(vaultId);

function toVault(row: Row, role: VaultRole): VaultDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    owner: toSummary({ id: row.owner_id, username: row.owner_username, display_name: row.owner_display_name, avatar_version: row.owner_avatar_version }),
    role,
    memberCount: row.member_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    readModeDefault: !!row.read_mode_default,
    icon: row.icon ?? null,
    hideFromSearch: !!row.hide_from_search,
    ...(courseOf(row.id) ? { course: true } : {}),
  };
}

/** Vault metadata and membership (the file contents live in VaultFS / the sync layer). */
export class VaultService {
  /**
   * Vaults being deleted (2.24, V1-10): gone for everyone at once (exists, roles, lists), while their rows are removed
   * in batches. Recorded in `settings` too, so a restart in between finishes the deletion instead of bringing it back.
   */
  private deleting = new Set<string>();
  /** Rows removed per statement when a vault is deleted (tests set it lower). */
  purgeBatch = 2000;

  constructor(private db: Database) {
    for (const r of db.all<{ key: string }>("SELECT key FROM settings WHERE key LIKE 'vault.deleting.%'")) this.deleting.add(r.key.slice('vault.deleting.'.length));
  }

  /** Ids of all vaults (not those being deleted). */
  allIds(): string[] {
    return this.db.all<{ id: string }>('SELECT id FROM vaults').map((r) => r.id).filter((id) => !this.deleting.has(id));
  }

  /** Deletions a restart interrupted (finished by the caller with `delete`). */
  pendingDeletions(): string[] {
    return [...this.deleting];
  }

  create(ownerId: string, name: string, description = ''): VaultDTO {
    const id = newId();
    const ts = now();
    this.db.run('INSERT INTO vaults (id, name, description, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, name, description, ownerId, ts, ts);
    return this.get(id, 'owner')!;
  }

  exists(id: string): boolean {
    return !this.deleting.has(id) && !!this.db.get('SELECT 1 FROM vaults WHERE id = ?', id);
  }

  get(id: string, role: VaultRole): VaultDTO | null {
    if (this.deleting.has(id)) return null;
    const row = this.db.get(`${VAULT_SELECT} WHERE v.id = ?`, id);
    return row ? toVault(row, role) : null;
  }

  /** Role of a user in a vault (owner, else the highest of direct membership and group links), or null. */
  roleOf(userId: string, vaultId: string): VaultRole | null {
    if (this.deleting.has(vaultId)) return null;
    const row = this.db.get<{ owner_id: string; role: string | null; group_role: string | null }>(
      `SELECT v.owner_id, m.role, ${GROUP_ROLE_SQL} AS group_role
       FROM vaults v LEFT JOIN vault_members m ON m.vault_id = v.id AND m.user_id = ? WHERE v.id = ?`,
      userId,
      userId,
      vaultId,
    );
    if (!row) return null;
    if (row.owner_id === userId) return 'owner';
    return higher((row.role as VaultRole) ?? null, (row.group_role as VaultRole) ?? null);
  }

  /** Role from a direct invitation only (ignores groups). */
  directRole(userId: string, vaultId: string): VaultRole | null {
    if (this.deleting.has(vaultId)) return null;
    const row = this.db.get<{ owner_id: string; role: string | null }>('SELECT v.owner_id, m.role FROM vaults v LEFT JOIN vault_members m ON m.vault_id = v.id AND m.user_id = ? WHERE v.id = ?', userId, vaultId);
    if (!row) return null;
    return row.owner_id === userId ? 'owner' : ((row.role as VaultRole) ?? null);
  }

  listForUser(userId: string): VaultDTO[] {
    // The role comes with the row (same rules as roleOf) instead of one query per vault.
    const rows = this.db.all(
      `SELECT ${VAULT_COLUMNS}, me.role AS my_role, ${GROUP_ROLE_SQL} AS my_group_role
       ${VAULT_FROM}
       LEFT JOIN vault_members me ON me.vault_id = v.id AND me.user_id = ?
       WHERE v.owner_id = ? OR me.user_id IS NOT NULL
          OR EXISTS (SELECT 1 FROM group_vaults gv JOIN group_members gm ON gm.group_id = gv.group_id WHERE gv.vault_id = v.id AND gm.user_id = ?)
       ORDER BY v.name COLLATE NOCASE`,
      userId,
      userId,
      userId,
      userId,
    );
    return rows.filter((r) => !this.deleting.has(r.id)).map((r) => {
      const role: VaultRole | null = r.owner_id === userId ? 'owner' : higher((r.my_role as VaultRole) ?? null, (r.my_group_role as VaultRole) ?? null);
      return toVault(r, role ?? 'viewer');
    });
  }

  listAll(): VaultDTO[] {
    return this.db
      .all(`${VAULT_SELECT} ORDER BY v.name COLLATE NOCASE`)
      .filter((r) => !this.deleting.has(r.id))
      .map((r) => toVault(r, 'owner'));
  }

  update(id: string, patch: { name?: string; description?: string; readModeDefault?: boolean; icon?: VaultIconId | null; hideFromSearch?: boolean }) {
    if (patch.hideFromSearch !== undefined) this.db.run('UPDATE vaults SET hide_from_search = ? WHERE id = ?', patch.hideFromSearch ? 1 : 0, id);
    if (patch.icon !== undefined) this.db.run('UPDATE vaults SET icon = ? WHERE id = ?', patch.icon, id);
    if (patch.readModeDefault !== undefined) this.db.run('UPDATE vaults SET read_mode_default = ? WHERE id = ?', patch.readModeDefault ? 1 : 0, id);
    if (patch.name !== undefined) this.db.run('UPDATE vaults SET name = ?, updated_at = ? WHERE id = ?', patch.name, now(), id);
    if (patch.description !== undefined) this.db.run('UPDATE vaults SET description = ?, updated_at = ? WHERE id = ?', patch.description, now(), id);
  }

  touch(id: string) {
    this.db.run('UPDATE vaults SET updated_at = ? WHERE id = ?', now(), id);
  }

  transferOwnership(id: string, newOwnerId: string) {
    const vault = this.db.get('SELECT owner_id FROM vaults WHERE id = ?', id);
    if (!vault) throw notFound('Vault nicht gefunden');
    if (vault.owner_id === newOwnerId) return;
    this.db.transaction(() => {
      this.db.run('DELETE FROM vault_members WHERE vault_id = ? AND user_id = ?', id, newOwnerId);
      // The previous owner stays in the vault as editor.
      this.db.run("INSERT OR REPLACE INTO vault_members (vault_id, user_id, role, added_at) VALUES (?, ?, 'editor', ?)", id, vault.owner_id, now());
      this.db.run('UPDATE vaults SET owner_id = ?, updated_at = ? WHERE id = ?', newOwnerId, now(), id);
    });
  }

  /**
   * Deletes a vault's rows (2.24, V1-10). It is gone for everyone at once; the large tables (index, links, history,
   * CRDT states) are emptied in batches with the event loop free in between – one transaction over everything blocked
   * the server for 8–11 s with a large vault (and ended in SIGBUS under memory pressure, V1-01). The vault row goes
   * last, when its cascade has little left to do.
   */
  async delete(id: string): Promise<void> {
    if (!this.deleting.has(id)) {
      this.deleting.add(id);
      this.db.run('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', `vault.deleting.${id}`, 'true');
    }
    const pause = () => new Promise<void>((r) => setImmediate(r));
    const n = this.purgeBatch;
    // Tables with an index starting with vault_id: batches by rowid.
    for (const table of ['note_links', 'note_tags', 'note_props', 'note_tasks', 'note_stamps', 'file_versions', 'files']) {
      for (;;) {
        const done = Number(this.db.run(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE vault_id = ? LIMIT ?)`, id, n).changes);
        await pause();
        if (done < n) break;
      }
    }
    // Full-text rows through their rowid map (the FTS table has no index on vault_id).
    for (;;) {
      const rows = this.db.all<{ path: string; fts_rowid: number }>('SELECT path, fts_rowid FROM note_fts_ids WHERE vault_id = ? LIMIT ?', id, n);
      if (!rows.length) break;
      this.db.transaction(() => {
        for (const r of rows) {
          this.db.run('DELETE FROM note_fts WHERE rowid = ?', r.fts_rowid);
          this.db.run('DELETE FROM note_fts_ids WHERE vault_id = ? AND path = ?', id, r.path);
        }
      });
      await pause();
    }
    // CRDT states: names "<vaultId>/<fileId>" – a range on the primary key ("0" follows "/").
    for (;;) {
      const done = Number(this.db.run('DELETE FROM ydocs WHERE rowid IN (SELECT rowid FROM ydocs WHERE name > ? AND name < ? LIMIT ?)', `${id}/`, `${id}0`, n).changes);
      await pause();
      if (done < n) break;
    }
    this.db.transaction(() => {
      // Full-text rows without a map entry (older databases) – one scan, as before.
      this.db.run('DELETE FROM note_fts WHERE vault_id = ?', id);
      this.db.run('DELETE FROM vaults WHERE id = ?', id);
      this.db.run('DELETE FROM settings WHERE key = ?', `vault.deleting.${id}`);
    });
    this.deleting.delete(id);
  }

  /* ---------------- members ---------------- */

  members(vaultId: string): VaultMemberDTO[] {
    const owner = this.db.get('SELECT u.id, u.username, u.display_name, u.avatar_version, v.created_at FROM vaults v JOIN users u ON u.id = v.owner_id WHERE v.id = ?', vaultId);
    if (!owner) throw notFound('Vault nicht gefunden');
    const rows = this.db.all(
      'SELECT u.id, u.username, u.display_name, u.avatar_version, m.role, m.added_at FROM vault_members m JOIN users u ON u.id = m.user_id WHERE m.vault_id = ? ORDER BY u.username COLLATE NOCASE',
      vaultId,
    );
    const direct = new Set([owner.id, ...rows.map((r) => r.id)]);
    // Members that only have access through a group (highest group role per user).
    const viaGroups = new Map<string, VaultMemberDTO>();
    for (const r of this.db.all(
      `SELECT u.id, u.username, u.display_name, u.avatar_version, gv.role, gv.linked_at, g.id AS group_id, g.name AS group_name
       FROM group_vaults gv JOIN groups g ON g.id = gv.group_id JOIN group_members gm ON gm.group_id = g.id JOIN users u ON u.id = gm.user_id
       WHERE gv.vault_id = ? ORDER BY gv.role = 'editor' DESC, u.username COLLATE NOCASE`,
      vaultId,
    )) {
      if (direct.has(r.id) || viaGroups.has(r.id)) continue;
      viaGroups.set(r.id, { user: toSummary(r as any), role: r.role as VaultRole, addedAt: r.linked_at, viaGroup: { id: r.group_id, name: r.group_name } });
    }
    return [
      { user: toSummary(owner as any), role: 'owner' as VaultRole, addedAt: owner.created_at },
      ...rows.map((r) => ({ user: toSummary(r as any), role: r.role as VaultRole, addedAt: r.added_at })),
      ...viaGroups.values(),
    ];
  }

  setMember(vaultId: string, userId: string, role: MemberRole) {
    const vault = this.db.get('SELECT owner_id FROM vaults WHERE id = ?', vaultId);
    if (!vault) throw notFound('Vault nicht gefunden');
    if (vault.owner_id === userId) throw badRequest('Der Besitzer kann nicht als Mitglied hinzugefügt werden');
    const user = this.db.get('SELECT disabled, allow_invites FROM users WHERE id = ?', userId);
    if (!user) throw notFound('Benutzer nicht gefunden');
    if (user.disabled) throw conflict('Benutzer ist deaktiviert');
    const existing = this.db.get('SELECT 1 FROM vault_members WHERE vault_id = ? AND user_id = ?', vaultId, userId);
    // Users can opt out of invitations; existing memberships (and role changes) are kept.
    if (!existing && !user.allow_invites) throw forbidden('Dieser Benutzer möchte nicht zu Vaults eingeladen werden');
    this.db.run(
      'INSERT INTO vault_members (vault_id, user_id, role, added_at) VALUES (?, ?, ?, ?) ON CONFLICT(vault_id, user_id) DO UPDATE SET role = excluded.role',
      vaultId,
      userId,
      role,
      now(),
    );
  }

  removeMember(vaultId: string, userId: string): boolean {
    return Number(this.db.run('DELETE FROM vault_members WHERE vault_id = ? AND user_id = ?', vaultId, userId).changes) > 0;
  }
}
