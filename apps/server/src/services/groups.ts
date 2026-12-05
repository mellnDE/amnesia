import crypto from 'node:crypto';
import { can, isCapability, normalizeShareCode, type GroupDTO, type LinkedGroupDTO, type MemberRole, type ShareCodeDTO } from '@vault/shared';
import { now, type Database } from '../db.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { newId, toSummary } from './users.js';
import { GroupPolicies } from './group-policies.js';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** 80 random bits as VSC-XXXX-XXXX-XXXX-XXXX (Crockford base32, no ambiguous characters). */
export function generateShareCode(): string {
  const bytes = crypto.randomBytes(10);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return `VSC-${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}-${out.slice(12, 16)}`;
}

export function hashShareCode(code: string): string {
  return crypto.createHash('sha256').update(code).digest('hex');
}

const rank = (r: MemberRole) => (r === 'editor' ? 2 : 1);

/**
 * The order of groups (2.25.1, Paket A): the place set by dragging in Administration › Gruppen (`group_order`), groups
 * without one after them by name. For queries that join `groups g` and `LEFT JOIN group_order go ON go.group_id = g.id`.
 */
export const GROUP_ORDER_JOIN = 'LEFT JOIN group_order go ON go.group_id = g.id';
export const GROUP_ORDER_BY = 'go.position IS NULL, go.position, g.name COLLATE NOCASE';

/** The full order after a drag: the known ids as sent (duplicates and unknown ones dropped), the others after them. */
export function mergeGroupOrder(current: readonly string[], wanted: readonly string[]): string[] {
  const known = new Set(current);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of wanted) if (known.has(id) && !seen.has(id)) seen.add(id), out.push(id);
  for (const id of current) if (!seen.has(id)) out.push(id);
  return out;
}

/**
 * User groups (managed by the server admin) and vault share codes ("Freigabecodes").
 * A vault owner issues a short-lived, single-use code bound to one vault and one role; only an
 * admin can redeem it for a group. Only the SHA-256 of a code is stored.
 */
export class GroupService {
  /** Rights, quota and tools of groups (2.25); every change of members invalidates its cache. */
  readonly policies: GroupPolicies;

  constructor(private db: Database) {
    this.policies = GroupPolicies.for(db);
  }

  /** The group new users join (2.25, setting `defaultGroupId`), when it exists. */
  defaultGroupId(): string | null {
    const r = this.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'defaultGroupId'");
    let id: unknown = null;
    try {
      id = r ? JSON.parse(r.value) : null;
    } catch {
      /* corrupt: none */
    }
    return typeof id === 'string' && id && this.db.get('SELECT 1 FROM groups WHERE id = ?', id) ? id : null;
  }

  /* ---------------- groups ---------------- */

  /** All groups with members and vaults: three queries in total, not two per group (A1-15). */
  list(): GroupDTO[] {
    return this.toDTOs(this.db.all(`SELECT g.* FROM groups g ${GROUP_ORDER_JOIN} ORDER BY ${GROUP_ORDER_BY}`));
  }

  /** Sets the order of the groups (2.25.1); returns the full order stored. */
  reorder(ids: readonly string[]): string[] {
    const current = this.db.all<{ id: string }>(`SELECT g.id FROM groups g ${GROUP_ORDER_JOIN} ORDER BY ${GROUP_ORDER_BY}`).map((r) => r.id);
    const order = mergeGroupOrder(current, ids);
    this.db.transaction(() => {
      this.db.run('DELETE FROM group_order');
      order.forEach((id, i) => this.db.run('INSERT INTO group_order (group_id, position) VALUES (?, ?)', id, i));
    });
    return order;
  }

  get(id: string): GroupDTO | null {
    const g = this.db.get('SELECT * FROM groups WHERE id = ?', id);
    return g ? this.toDTOs([g], g.id)[0] : null;
  }

  /** `only` = the one group of `rows` (its id as a filter, so a single group reads only its own rows). */
  private toDTOs(rows: any[], only?: string): GroupDTO[] {
    const where = only ? 'WHERE gm.group_id = ?' : '';
    const members = new Map<string, ReturnType<typeof toSummary>[]>();
    for (const r of this.db.all(
      `SELECT gm.group_id, u.id, u.username, u.display_name, u.avatar_version FROM group_members gm JOIN users u ON u.id = gm.user_id ${where} ORDER BY u.username COLLATE NOCASE`,
      ...(only ? [only] : []),
    )) {
      const list = members.get(r.group_id) ?? members.set(r.group_id, []).get(r.group_id)!;
      list.push(toSummary(r as any));
    }
    const vaults = new Map<string, GroupDTO['vaults']>();
    for (const r of this.db.all(
      `SELECT gv.group_id, v.id, v.name, gv.role, gv.max_role, gv.linked_at, u.id AS owner_id, u.username AS owner_username, u.display_name AS owner_display_name
       FROM group_vaults gv JOIN vaults v ON v.id = gv.vault_id JOIN users u ON u.id = v.owner_id
       ${only ? 'WHERE gv.group_id = ?' : ''} ORDER BY v.name COLLATE NOCASE`,
      ...(only ? [only] : []),
    )) {
      const list = vaults.get(r.group_id) ?? vaults.set(r.group_id, []).get(r.group_id)!;
      list.push({
        id: r.id,
        name: r.name,
        owner: toSummary({ id: r.owner_id, username: r.owner_username, display_name: r.owner_display_name }),
        role: r.role as MemberRole,
        maxRole: r.max_role as MemberRole,
        linkedAt: r.linked_at,
      });
    }
    const def = this.defaultGroupId();
    return rows.map((g) => ({ id: g.id, name: g.name, description: g.description, createdAt: g.created_at, members: members.get(g.id) ?? [], vaults: vaults.get(g.id) ?? [], ...(g.id === def ? { isDefault: true } : {}) }));
  }

  create(name: string, description = ''): GroupDTO {
    if (this.db.get('SELECT 1 FROM groups WHERE name = ?', name)) throw conflict('Eine Gruppe mit diesem Namen existiert bereits');
    const id = newId();
    this.db.run('INSERT INTO groups (id, name, description, created_at) VALUES (?, ?, ?, ?)', id, name, description, now());
    // Once an order was set, a new group comes last (else it would sort by name among the rest).
    const last = this.db.get<{ n: number | null }>('SELECT MAX(position) AS n FROM group_order');
    if (last?.n != null) this.db.run('INSERT OR IGNORE INTO group_order (group_id, position) VALUES (?, ?)', id, last.n + 1);
    return this.get(id)!;
  }

  update(id: string, patch: { name?: string; description?: string }): GroupDTO {
    if (!this.get(id)) throw notFound('Gruppe nicht gefunden');
    if (patch.name !== undefined) {
      const clash = this.db.get('SELECT id FROM groups WHERE name = ? AND id != ?', patch.name, id);
      if (clash) throw conflict('Eine Gruppe mit diesem Namen existiert bereits');
      this.db.run('UPDATE groups SET name = ? WHERE id = ?', patch.name, id);
    }
    if (patch.description !== undefined) this.db.run('UPDATE groups SET description = ? WHERE id = ?', patch.description, id);
    return this.get(id)!;
  }

  /** Returns the user ids that lose access through this change (for disconnects). */
  delete(id: string): string[] {
    if (id === this.defaultGroupId()) throw conflict('Die Standardgruppe lässt sich erst löschen, wenn eine andere Gruppe Standard ist');
    const users = this.memberIds(id);
    if (Number(this.db.run('DELETE FROM groups WHERE id = ?', id).changes) === 0) throw notFound('Gruppe nicht gefunden');
    this.policies.invalidate();
    return users;
  }

  memberIds(groupId: string): string[] {
    return this.db.all<{ user_id: string }>('SELECT user_id FROM group_members WHERE group_id = ?', groupId).map((r) => r.user_id);
  }

  vaultIds(groupId: string): string[] {
    return this.db.all<{ vault_id: string }>('SELECT vault_id FROM group_vaults WHERE group_id = ?', groupId).map((r) => r.vault_id);
  }

  addMember(groupId: string, userId: string) {
    if (!this.get(groupId)) throw notFound('Gruppe nicht gefunden');
    const user = this.db.get('SELECT disabled, allow_invites FROM users WHERE id = ?', userId);
    if (!user) throw notFound('Benutzer nicht gefunden');
    // A group shares vaults like an invitation (A1-05): whoever declines invitations is not added (members stay).
    if (!user.allow_invites && !this.db.get('SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ?', groupId, userId)) {
      throw forbidden('Dieser Benutzer möchte nicht zu Vaults eingeladen werden');
    }
    this.db.run('INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)', groupId, userId, now());
    this.policies.invalidate();
  }

  removeMember(groupId: string, userId: string) {
    if (Number(this.db.run('DELETE FROM group_members WHERE group_id = ? AND user_id = ?', groupId, userId).changes) === 0) throw notFound('Mitglied nicht gefunden');
    this.policies.invalidate();
  }

  /** Groups of a user (2.25: the user dialog's chips). */
  groupIdsOf(userId: string): string[] {
    return this.db.all<{ group_id: string }>('SELECT group_id FROM group_members WHERE user_id = ?', userId).map((r) => r.group_id);
  }

  /* ---------------- vault links ---------------- */

  linkedGroups(vaultId: string): LinkedGroupDTO[] {
    return this.db
      .all(
        `SELECT g.id, g.name, gv.role, gv.max_role, gv.linked_at, (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count
         FROM group_vaults gv JOIN groups g ON g.id = gv.group_id ${GROUP_ORDER_JOIN} WHERE gv.vault_id = ? ORDER BY ${GROUP_ORDER_BY}`,
        vaultId,
      )
      .map((r) => ({ id: r.id, name: r.name, role: r.role, maxRole: r.max_role, memberCount: r.member_count, linkedAt: r.linked_at }));
  }

  private link(groupId: string, vaultId: string, role: MemberRole, by: string, codeId: string | null) {
    this.db.run(
      `INSERT INTO group_vaults (group_id, vault_id, role, max_role, linked_at, linked_by, via_code_id) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(group_id, vault_id) DO UPDATE SET role = excluded.role, max_role = excluded.max_role, linked_at = excluded.linked_at, linked_by = excluded.linked_by, via_code_id = excluded.via_code_id`,
      groupId,
      vaultId,
      role,
      role,
      now(),
      by,
      codeId,
    );
  }

  /** Admin links a vault they own themselves (no code needed). */
  linkOwnVault(groupId: string, vaultId: string, role: MemberRole, adminId: string) {
    if (!this.get(groupId)) throw notFound('Gruppe nicht gefunden');
    this.link(groupId, vaultId, role, adminId, null);
  }

  /**
   * Owner changes the role freely (also raises the upper bound);
   * the admin may only lower it within the bound granted by the owner.
   */
  setLinkRole(groupId: string, vaultId: string, role: MemberRole, by: 'owner' | 'admin') {
    const link = this.db.get<{ max_role: MemberRole }>('SELECT max_role FROM group_vaults WHERE group_id = ? AND vault_id = ?', groupId, vaultId);
    if (!link) throw notFound('Verknüpfung nicht gefunden');
    if (by === 'admin' && rank(role) > rank(link.max_role)) throw badRequest('Der Vault-Besitzer hat nur „Nur lesen“ freigegeben');
    if (by === 'owner') this.db.run('UPDATE group_vaults SET role = ?, max_role = ? WHERE group_id = ? AND vault_id = ?', role, role, groupId, vaultId);
    else this.db.run('UPDATE group_vaults SET role = ? WHERE group_id = ? AND vault_id = ?', role, groupId, vaultId);
  }

  unlink(groupId: string, vaultId: string) {
    if (Number(this.db.run('DELETE FROM group_vaults WHERE group_id = ? AND vault_id = ?', groupId, vaultId).changes) === 0) throw notFound('Verknüpfung nicht gefunden');
  }

  /* ---------------- share codes ---------------- */

  createShareCode(vaultId: string, role: MemberRole, validHours: number, createdBy: string): ShareCodeDTO {
    this.cleanupCodes();
    const active = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM vault_share_codes WHERE vault_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?", vaultId, now())!.n;
    if (active >= 20) throw badRequest('Zu viele offene Freigabecodes – bitte zuerst alte widerrufen');
    const code = generateShareCode();
    const id = newId();
    const createdAt = now();
    const expiresAt = new Date(Date.now() + validHours * 3600_000).toISOString();
    this.db.run(
      'INSERT INTO vault_share_codes (id, vault_id, code_hash, hint, role, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      vaultId,
      hashShareCode(code),
      code.slice(-4),
      role,
      createdBy,
      createdAt,
      expiresAt,
    );
    return { id, hint: code.slice(-4), role, createdAt, expiresAt, createdBy, code };
  }

  activeShareCodes(vaultId: string): ShareCodeDTO[] {
    return this.db
      .all(
        `SELECT c.*, u.display_name FROM vault_share_codes c LEFT JOIN users u ON u.id = c.created_by
         WHERE c.vault_id = ? AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > ? ORDER BY c.created_at DESC`,
        vaultId,
        now(),
      )
      .map((r) => ({ id: r.id, hint: r.hint, role: r.role, createdAt: r.created_at, expiresAt: r.expires_at, createdBy: r.display_name ?? '' }));
  }

  revokeShareCode(vaultId: string, codeId: string) {
    const r = this.db.run('UPDATE vault_share_codes SET revoked_at = ? WHERE id = ? AND vault_id = ? AND used_at IS NULL AND revoked_at IS NULL', now(), codeId, vaultId);
    if (Number(r.changes) === 0) throw notFound('Freigabecode nicht gefunden');
  }

  revokeAllCodes(vaultId: string) {
    this.db.run('UPDATE vault_share_codes SET revoked_at = ? WHERE vault_id = ? AND used_at IS NULL AND revoked_at IS NULL', now(), vaultId);
  }

  /** Redeems a code for a group. Every failure yields the same generic error (no oracle). */
  redeem(groupId: string, rawCode: string, adminId: string): { vaultId: string; role: MemberRole } {
    if (!this.get(groupId)) throw notFound('Gruppe nicht gefunden');
    const code = normalizeShareCode(rawCode);
    const invalid = badRequest('Freigabecode ist ungültig, abgelaufen oder wurde bereits verwendet');
    if (!code) throw invalid;
    return this.db.transaction(() => {
      const row = this.db.get<{ id: string; vault_id: string; role: MemberRole; created_by: string | null }>(
        'SELECT id, vault_id, role, created_by FROM vault_share_codes WHERE code_hash = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?',
        hashShareCode(code),
        now(),
      );
      if (!row) throw invalid;
      // The code is only as good as its issuer's right today (A1-12): still the owner, active, allowed to share.
      if (!this.issuerMayShare(row.created_by, row.vault_id)) throw invalid;
      this.db.run('UPDATE vault_share_codes SET used_at = ?, used_by_group = ? WHERE id = ?', now(), groupId, row.id);
      this.link(groupId, row.vault_id, row.role, adminId, row.id);
      return { vaultId: row.vault_id, role: row.role };
    });
  }

  /** The issuer of a share code still owns the vault, is active and has the right to share. */
  private issuerMayShare(userId: string | null, vaultId: string): boolean {
    if (!userId) return false;
    const u = this.db.get<{ is_admin: number; disabled: number; capabilities: string }>(
      'SELECT u.is_admin, u.disabled, u.capabilities FROM users u JOIN vaults v ON v.owner_id = u.id WHERE u.id = ? AND v.id = ?',
      userId,
      vaultId,
    );
    if (!u) return false;
    let caps: unknown[] = [];
    try {
      caps = JSON.parse(u.capabilities);
    } catch {
      /* corrupt: no rights */
    }
    // With the rights of the issuer's groups (2.25).
    return can({ isAdmin: !!u.is_admin, disabled: !!u.disabled, capabilities: this.policies.effectiveCapabilities(userId, caps.filter(isCapability)) }, 'vault.share', { role: 'owner' });
  }

  private cleanupCodes() {
    const cutoff = new Date(Date.now() - 30 * 86400_000).toISOString();
    this.db.run('DELETE FROM vault_share_codes WHERE expires_at < ? OR (used_at IS NOT NULL AND used_at < ?) OR (revoked_at IS NOT NULL AND revoked_at < ?)', cutoff, cutoff, cutoff);
  }

  /** All users with access to the vault through any group. */
  groupUserIds(vaultId: string): string[] {
    return this.db
      .all<{ user_id: string }>('SELECT DISTINCT gm.user_id FROM group_vaults gv JOIN group_members gm ON gm.group_id = gv.group_id WHERE gv.vault_id = ?', vaultId)
      .map((r) => r.user_id);
  }
}
