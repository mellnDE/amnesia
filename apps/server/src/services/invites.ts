import { randomBytes } from 'node:crypto';
import { can, isCapability, type CreateInviteInput, InviteDTO, InviteInfo, MemberRole, UpdateInviteInput, UserDTO } from '@vault/shared';
import { now, type Database, type Row } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { newId, toSummary, type UserService } from './users.js';
import type { VaultService } from './vaults.js';

type InviteVault = { vaultId: string; role: MemberRole };

/** Invite links: registration with optional vault memberships, limited by time and number of uses. */
export class InviteService {
  constructor(
    private db: Database,
    private users: UserService,
    private vaults: VaultService,
  ) {}

  /**
   * A link is only as good as its creator's right today (A1-11): an account that was deleted, disabled or lost
   * `user.manage` no longer registers new accounts through its links (shown as "deaktiviert").
   */
  private creatorValid(createdBy: string | null): boolean {
    const user = createdBy ? this.users.get(createdBy) : null;
    return can(user, 'user.manage');
  }

  private status(r: Row, creatorOk = this.creatorValid(r.created_by ?? null)): InviteDTO['status'] {
    if (r.disabled || !creatorOk) return 'disabled';
    if (r.expires_at && r.expires_at <= now()) return 'expired';
    if (r.max_uses !== null && r.uses >= r.max_uses) return 'used-up';
    return 'active';
  }

  private toDTO(r: Row): InviteDTO {
    return this.toDTOs([r])[0];
  }

  /** Several invites with a fixed number of queries (A1-15: no queries per invite). */
  private toDTOs(rows: Row[]): InviteDTO[] {
    if (!rows.length) return [];
    const one = rows.length === 1 ? (rows[0].id as string) : null;
    const vaultNames = new Map(this.db.all<{ id: string; name: string }>('SELECT id, name FROM vaults').map((v) => [v.id, v.name]));
    const people = new Map(this.db.all('SELECT id, username, display_name, avatar_version, is_admin, disabled, capabilities FROM users').map((u) => [u.id as string, u]));
    const uses = new Map<string, InviteDTO['usedBy']>();
    for (const u of this.db.all(
      `SELECT iu.invite_id, u.id, u.username, u.display_name, u.avatar_version, iu.used_at FROM invite_uses iu JOIN users u ON u.id = iu.user_id ${one ? 'WHERE iu.invite_id = ?' : ''} ORDER BY iu.used_at`,
      ...(one ? [one] : []),
    )) {
      const list = uses.get(u.invite_id) ?? uses.set(u.invite_id, []).get(u.invite_id)!;
      list.push({ user: toSummary(u as any), usedAt: u.used_at as string });
    }
    return rows.map((r) => this.dtoFrom(r, vaultNames, people, uses.get(r.id) ?? []));
  }

  private dtoFrom(r: Row, vaultNames: Map<string, string>, people: Map<string, Row>, usedBy: InviteDTO['usedBy']): InviteDTO {
    const vaults = (JSON.parse(r.vaults) as InviteVault[]).map((v) => ({ ...v, name: vaultNames.get(v.vaultId) ?? null }));
    const creator = r.created_by ? (people.get(r.created_by) ?? null) : null;
    let caps: unknown[] = [];
    try {
      caps = creator ? JSON.parse(creator.capabilities) : [];
    } catch {
      /* corrupt: no rights */
    }
    const creatorOk = !!creator && can({ isAdmin: !!creator.is_admin, disabled: !!creator.disabled, capabilities: caps.filter(isCapability) }, 'user.manage');
    return {
      id: r.id,
      token: r.token,
      label: r.label,
      createdAt: r.created_at,
      createdBy: creator ? toSummary(creator as any) : null,
      expiresAt: r.expires_at ?? null,
      maxUses: r.max_uses ?? null,
      uses: r.uses,
      disabled: !!r.disabled,
      status: this.status(r, creatorOk),
      vaults,
      usedBy,
    };
  }

  hasVaults(id: string): boolean {
    const r = this.db.get<{ vaults: string }>('SELECT vaults FROM invites WHERE id = ?', id);
    return !!r && (JSON.parse(r.vaults) as InviteVault[]).length > 0;
  }

  list(): InviteDTO[] {
    return this.toDTOs(this.db.all('SELECT * FROM invites ORDER BY created_at DESC'));
  }

  /** May this user hand out access to the vault? Same rule as sharing it directly (owner with vault.share). */
  private canGrant(userId: string | null, vaultId: string): boolean {
    const user = userId ? this.users.get(userId) : null;
    return !!user && can(user, 'vault.share', { role: this.vaults.roleOf(userId!, vaultId) });
  }

  private assertGrants(userId: string, vaults: InviteVault[]) {
    for (const v of vaults) {
      if (!this.vaults.exists(v.vaultId)) throw badRequest('Vault nicht gefunden');
      // Admins see every vault but may not read foreign ones – an invite must not open that door either.
      if (!this.canGrant(userId, v.vaultId)) throw forbidden('Vault-Zugänge per Einladung nur für eigene Vaults');
    }
  }

  create(createdBy: string, input: CreateInviteInput): InviteDTO {
    this.assertGrants(createdBy, input.vaults);
    if (input.expiresAt && new Date(input.expiresAt).getTime() <= Date.now()) throw badRequest('Das Ablaufdatum liegt in der Vergangenheit');
    const id = newId();
    const token = randomBytes(24).toString('base64url');
    this.db.run(
      'INSERT INTO invites (id, token, label, created_by, created_at, expires_at, max_uses, vaults) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      token,
      input.label,
      createdBy,
      now(),
      input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
      input.maxUses,
      JSON.stringify(input.vaults),
    );
    return this.toDTO(this.db.get('SELECT * FROM invites WHERE id = ?', id)!);
  }

  /** Later changes (admin popup). A past expiry or a limit below the uses simply makes the link invalid. */
  update(id: string, patch: UpdateInviteInput, by: string): InviteDTO {
    const r = this.db.get('SELECT * FROM invites WHERE id = ?', id);
    if (!r) throw notFound('Einladung nicht gefunden');
    if (patch.vaults) this.assertGrants(by, patch.vaults);
    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (col: string, value: unknown) => {
      sets.push(`${col} = ?`);
      params.push(value);
    };
    if (patch.label !== undefined) set('label', patch.label);
    if (patch.expiresAt !== undefined) set('expires_at', patch.expiresAt ? new Date(patch.expiresAt).toISOString() : null);
    if (patch.maxUses !== undefined) set('max_uses', patch.maxUses);
    if (patch.vaults !== undefined) set('vaults', JSON.stringify(patch.vaults));
    if (patch.disabled !== undefined) set('disabled', patch.disabled ? 1 : 0);
    if (sets.length) this.db.run(`UPDATE invites SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
    return this.toDTO(this.db.get('SELECT * FROM invites WHERE id = ?', id)!);
  }

  delete(id: string): boolean {
    return this.db.run('DELETE FROM invites WHERE id = ?', id).changes > 0;
  }

  private byToken(token: string): Row | undefined {
    return this.db.get('SELECT * FROM invites WHERE token = ?', token);
  }

  info(token: string): InviteInfo {
    const r = this.byToken(token);
    const serverName = this.users.getSettings().serverName;
    if (!r || this.status(r) !== 'active') return { valid: false, serverName, vaults: [] };
    return { valid: true, serverName, vaults: this.toDTO(r).vaults.flatMap((v) => (v.name ? [v.name] : [])) };
  }

  /**
   * Registers a new account through an invite. A use is reserved atomically first (so concurrent
   * registrations cannot exceed the limit) and released again if creating the account fails.
   */
  async accept(token: string, input: { username: string; displayName?: string; password: string }): Promise<UserDTO> {
    const r = this.byToken(token);
    const ts = now();
    const reserved = r && this.creatorValid(r.created_by ?? null)
      ? this.db.run('UPDATE invites SET uses = uses + 1 WHERE id = ? AND disabled = 0 AND (max_uses IS NULL OR uses < max_uses) AND (expires_at IS NULL OR expires_at > ?)', r.id, ts).changes > 0
      : false;
    if (!r || !reserved) throw notFound('Diese Einladung ist abgelaufen oder ungültig');
    let user: UserDTO;
    try {
      user = await this.users.create({ username: input.username, displayName: input.displayName, password: input.password });
    } catch (e) {
      this.db.run('UPDATE invites SET uses = uses - 1 WHERE id = ?', r.id);
      throw e;
    }
    this.db.transaction(() => {
      this.db.run('INSERT INTO invite_uses (invite_id, user_id, used_at) VALUES (?, ?, ?)', r.id, user.id, ts);
      for (const v of JSON.parse(r.vaults) as InviteVault[]) {
        // Vaults deleted since then – or that the creator may no longer share – are skipped.
        if (this.vaults.exists(v.vaultId) && this.canGrant(r.created_by ?? null, v.vaultId)) this.vaults.setMember(v.vaultId, user.id, v.role);
      }
    });
    this.users.audit(user.id, 'invite.accept', r.id, { username: user.username });
    return user;
  }
}
