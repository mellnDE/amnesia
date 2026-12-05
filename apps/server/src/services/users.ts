import crypto from 'node:crypto';
import { hash } from '@node-rs/argon2';
import {
  APP_THEMES,
  baseThemeOf,
  GALAXY_SHAPES,
  OCR_LANGUAGES_RE,
  type OcrEngine,
  type GalaxyShape,
  DEFAULT_CAPABILITIES,
  isCapability,
  mergeUserSettings,
  resolveUserSettings,
  type UserSettings,
  type UserSettingsPatch,
  type Capability,
  type CreateUserInput,
  type ServerSettings,
  type SessionDTO,
  type UpdateUserInput,
  type UserDTO,
  type UserSummary,
} from '@vault/shared';
import { now, type Database, type Row } from '../db.js';
import { badRequest, conflict, notFound, unauthorized } from '../errors.js';
import { argon } from './argon-gate.js';
import { GroupPolicies } from './group-policies.js';

export interface AuthUser extends UserDTO {}

export function newId(): string {
  return crypto.randomBytes(12).toString('base64url');
}

const DUMMY_HASH_PROMISE = hash('timing-equalizer-password');

/** Absolute upper bound of a login session, however active it is (A1-10): sliding expiry never goes beyond it. */
export const SESSION_MAX_DAYS = 180;

/** A UNIQUE constraint of SQLite (node:sqlite reports it only in the message). */
const isUniqueViolation = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message ?? ''));

function toUser(row: Row): UserDTO {
  let caps: Capability[] = [];
  try {
    caps = (JSON.parse(row.capabilities) as unknown[]).filter(isCapability);
  } catch {
    /* ignore corrupt value */
  }
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    isAdmin: !!row.is_admin,
    disabled: !!row.disabled,
    capabilities: caps,
    createdAt: row.created_at,
    avatarVersion: Number(row.avatar_version ?? 0),
    presence: row.presence === 'invisible' ? 'invisible' : 'online',
    allowInvites: row.allow_invites === undefined ? true : !!row.allow_invites,
    archiveLock: row.archive_lock === 'password' || row.archive_lock === 'pin' ? row.archive_lock : 'none',
  };
}

const USER_COLUMNS = 'id, username, display_name, password_hash, is_admin, disabled, capabilities, created_at, avatar_version, presence, allow_invites, archive_lock';

export function toSummary(u: { id: string; username: string; displayName?: string; display_name?: string; avatar_version?: number; allow_invites?: number }): UserSummary {
  const s: UserSummary = { id: u.id, username: u.username, displayName: u.displayName ?? u.display_name ?? u.username };
  if (u.avatar_version !== undefined) s.avatarVersion = Number(u.avatar_version);
  if (u.allow_invites !== undefined) s.allowInvites = !!u.allow_invites;
  return s;
}

export class UserService {
  /** Settings keys already reported as corrupt (logged once per process). */
  private corruptSettings = new Set<string>();

  /** Rights, quota and tools through groups (2.25); shared with the group service (one cache per database). */
  readonly policies: GroupPolicies;

  constructor(
    private db: Database,
    private sessionTtlDays: number,
  ) {
    this.policies = GroupPolicies.for(db);
  }

  /**
   * The rights that apply (2.25): `capabilities` becomes the user's own joined with those of their groups, so every
   * check (`can`, `requireCan`, ai.mcp …) uses them; `personalCapabilities` keeps what the admin set for this person.
   */
  private withGroups(u: UserDTO): UserDTO {
    return { ...u, personalCapabilities: u.capabilities, capabilities: this.policies.effectiveCapabilities(u.id, u.capabilities) };
  }

  /* ---------------- settings ---------------- */

  getSettings(): ServerSettings {
    const rows = this.db.all<{ key: string; value: string }>('SELECT key, value FROM settings');
    // Per key: one corrupt row (e.g. a hand-edited `ai` value) must not break every other server setting.
    const map = new Map<string, any>();
    for (const r of rows) {
      try {
        map.set(r.key, JSON.parse(r.value));
      } catch {
        if (!this.corruptSettings.has(r.key)) console.warn(`Servereinstellung „${r.key}“ ist kein gültiges JSON und wird ignoriert`);
        this.corruptSettings.add(r.key);
      }
    }
    return {
      serverName: (map.get('serverName') as string) ?? 'Vault Server',
      showNameOnLogin: (map.get('showNameOnLogin') as boolean) ?? true,
      showNameInHeader: (map.get('showNameInHeader') as boolean) ?? true,
      // A value that is no list (hand-edited) counts as unset (R3-AV06: read at start by ensureDefaultGroup).
      defaultCapabilities: (Array.isArray(map.get('defaultCapabilities')) ? (map.get('defaultCapabilities') as unknown[]) : DEFAULT_CAPABILITIES).filter(isCapability),
      defaultGroupId: typeof map.get('defaultGroupId') === 'string' && map.get('defaultGroupId') ? (map.get('defaultGroupId') as string) : null,
      invitesEnabled: (map.get('invitesEnabled') as boolean) ?? false,
      defaultAccent: (map.get('defaultAccent') as string) ?? '',
      galaxyView: map.get('galaxyView') === 'zoom' ? 'zoom' : 'full',
      galaxyShape: (GALAXY_SHAPES as readonly string[]).includes(map.get('galaxyShape')) ? (map.get('galaxyShape') as GalaxyShape) : 'spiral',
      galaxyLowPerf: map.get('galaxyLowPerf') === true,
      defaultAppTheme: (() => {
        const raw = map.get('defaultAppTheme');
        return baseThemeOf(raw);
      })(),
      linkPreviews: map.get('linkPreviews') !== false,
      linkPreviewsX: map.get('linkPreviewsX') !== false,
      auditRetentionDays: Number.isInteger(map.get('auditRetentionDays')) && map.get('auditRetentionDays') >= 0 ? (map.get('auditRetentionDays') as number) : 365,
      // 2.30 (D): Tesseract by default (the user's choice); a hand-edited odd value counts as the default.
      ocrEngine: ['off', 'tesseract', 'vision'].includes(map.get('ocrEngine')) ? (map.get('ocrEngine') as OcrEngine) : 'tesseract',
      ocrLanguages: typeof map.get('ocrLanguages') === 'string' && OCR_LANGUAGES_RE.test(map.get('ocrLanguages')) ? (map.get('ocrLanguages') as string) : 'deu+eng',
      ocrVisionModelId: typeof map.get('ocrVisionModelId') === 'string' && map.get('ocrVisionModelId') ? (map.get('ocrVisionModelId') as string) : null,
      ocrVisionBy: typeof map.get('ocrVisionBy') === 'string' && map.get('ocrVisionBy') ? (map.get('ocrVisionBy') as string) : null,
    };
  }

  updateSettings(patch: Partial<ServerSettings> & { defaultNatureShape?: unknown }): ServerSettings {
    this.db.transaction(() => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined || key === 'defaultNatureShape') continue;
        this.db.run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
      }
    });
    // Accounts without an own theme follow the new default (2.34).
    if (patch.defaultAppTheme !== undefined) this.settingsCache.clear();
    return this.getSettings();
  }

  /** Custom server icon (branding). Version 0 = default logo; versions are never reused (cache busting). */
  icon(): { data: Buffer; version: number } | null {
    const r = this.db.get<{ icon: Uint8Array | null; icon_version: number }>('SELECT icon, icon_version FROM branding WHERE id = 1');
    return r?.icon ? { data: Buffer.from(r.icon), version: r.icon_version } : null;
  }

  iconVersion(): number {
    return this.db.get<{ v: number }>('SELECT CASE WHEN icon IS NULL THEN 0 ELSE icon_version END AS v FROM branding WHERE id = 1')?.v ?? 0;
  }

  setIcon(data: Buffer | null): number {
    this.db.run("UPDATE branding SET icon = ?, icon_version = MAX(icon_version + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = 1", data);
    return this.iconVersion();
  }

  /* ---------------- users ---------------- */

  count(): number {
    return (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')!).n;
  }

  get(id: string): UserDTO | null {
    const row = this.db.get(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`, id);
    return row ? this.withGroups(toUser(row)) : null;
  }

  getByUsername(username: string): UserDTO | null {
    const row = this.db.get(`SELECT ${USER_COLUMNS} FROM users WHERE username = ?`, username);
    return row ? this.withGroups(toUser(row)) : null;
  }

  list(): UserDTO[] {
    return this.db.all(`SELECT ${USER_COLUMNS} FROM users ORDER BY username COLLATE NOCASE`).map((r) => this.withGroups(toUser(r)));
  }

  directory(): UserSummary[] {
    return this.db
      .all('SELECT id, username, display_name, avatar_version, allow_invites FROM users WHERE disabled = 0 ORDER BY username COLLATE NOCASE')
      .map((r) => toSummary(r as any));
  }

  /**
   * Creates an account. `onlyIfEmpty` (setup, A1-08): only while there is no account at all – checked together with
   * the insert, after the slow hash, so two concurrent setups cannot both create an admin.
   */
  async create(input: CreateUserInput, opts: { onlyIfEmpty?: boolean; noDefaultGroup?: boolean } = {}): Promise<UserDTO> {
    if (this.getByUsername(input.username)) throw conflict('Benutzername ist bereits vergeben');
    if (opts.onlyIfEmpty && this.count() > 0) throw conflict('Server ist bereits eingerichtet');
    const id = newId();
    const passwordHash = await argon.hash(input.password);
    // 2.25: new accounts join the default group and get its rights; their own rights stay what was asked for. Without
    // a default group (the admin chose none) the old setting `defaultCapabilities` still applies, as own rights.
    // Setup and the bootstrap admin (`noDefaultGroup`) join no group.
    const settings = this.getSettings();
    const defaultGroup = opts.noDefaultGroup || opts.onlyIfEmpty ? null : this.existingGroup(settings.defaultGroupId);
    const caps = input.capabilities ?? (defaultGroup ? [] : settings.defaultCapabilities);
    try {
      this.db.transaction(() => {
        // Checked again after the hash (A1-07): a concurrent request may have taken the name meanwhile.
        if (this.getByUsername(input.username)) throw conflict('Benutzername ist bereits vergeben');
        if (opts.onlyIfEmpty && this.count() > 0) throw conflict('Server ist bereits eingerichtet');
        this.db.run(
          'INSERT INTO users (id, username, display_name, password_hash, is_admin, capabilities, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          id,
          input.username,
          input.displayName || input.username,
          passwordHash,
          input.isAdmin ? 1 : 0,
          JSON.stringify([...new Set(caps)]),
          now(),
        );
        if (defaultGroup) this.db.run('INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)', defaultGroup, id, now());
      });
      if (defaultGroup) this.policies.invalidate();
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict('Benutzername ist bereits vergeben');
      throw e;
    }
    // The server colour becomes the new account's own accent (the user can change it later).
    const accent = this.getSettings().defaultAccent;
    if (accent) this.updateUserSettings(id, { appearance: { accent } });
    return this.get(id)!;
  }

  async update(id: string, patch: UpdateUserInput): Promise<UserDTO> {
    if (!this.get(id)) throw notFound('Benutzer nicht gefunden');
    // The slow hash first; the last-admin check and the update follow in one synchronous transaction (A1-09),
    // so two admins removing each other at the same time cannot both pass the check.
    const passwordHash = patch.password ? await argon.hash(patch.password) : null;
    this.db.transaction(() => {
      const existing = this.get(id);
      if (!existing) throw notFound('Benutzer nicht gefunden');
      if ((patch.isAdmin === false || patch.disabled === true) && existing.isAdmin && !existing.disabled && this.activeAdminCount() <= 1) {
        throw badRequest('Der letzte aktive Administrator kann nicht entfernt oder deaktiviert werden');
      }
      if (patch.displayName !== undefined) this.db.run('UPDATE users SET display_name = ? WHERE id = ?', patch.displayName || existing.username, id);
      if (patch.isAdmin !== undefined) this.db.run('UPDATE users SET is_admin = ? WHERE id = ?', patch.isAdmin ? 1 : 0, id);
      if (patch.disabled !== undefined) this.db.run('UPDATE users SET disabled = ? WHERE id = ?', patch.disabled ? 1 : 0, id);
      if (patch.capabilities !== undefined) this.db.run('UPDATE users SET capabilities = ? WHERE id = ?', JSON.stringify([...new Set(patch.capabilities)]), id);
      if (passwordHash) this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', passwordHash, id);
      if (patch.disabled || passwordHash) this.db.run('DELETE FROM sessions WHERE user_id = ?', id);
    });
    this.policies.invalidate();
    return this.get(id)!;
  }

  /** Self-service profile settings. */
  updateProfile(id: string, patch: { displayName?: string; presence?: 'online' | 'invisible'; allowInvites?: boolean }): UserDTO {
    this.db.transaction(() => {
      if (patch.displayName !== undefined) this.db.run('UPDATE users SET display_name = ? WHERE id = ?', patch.displayName, id);
      if (patch.presence !== undefined) this.db.run('UPDATE users SET presence = ? WHERE id = ?', patch.presence, id);
      if (patch.allowInvites !== undefined) this.db.run('UPDATE users SET allow_invites = ? WHERE id = ?', patch.allowInvites ? 1 : 0, id);
    });
    return this.get(id)!;
  }

  setAvatar(id: string, data: Buffer | null): UserDTO {
    // The version is part of the image URL (cache key). It must never be reused – also not after the
    // picture was removed – otherwise browsers would show a cached older picture. Hence the timestamp.
    if (data) this.db.run("UPDATE users SET avatar = ?, avatar_version = MAX(avatar_version + 1, CAST(unixepoch('subsec') * 1000 AS INTEGER)) WHERE id = ?", data, id);
    else this.db.run('UPDATE users SET avatar = NULL, avatar_version = 0 WHERE id = ?', id);
    return this.get(id)!;
  }

  avatar(id: string): { data: Buffer; version: number } | null {
    const r = this.db.get<{ avatar: Uint8Array | null; avatar_version: number }>('SELECT avatar, avatar_version FROM users WHERE id = ?', id);
    return r?.avatar ? { data: Buffer.from(r.avatar), version: r.avatar_version } : null;
  }

  /** Vaults the user owns. */
  ownedVaultIds(id: string): string[] {
    return this.db.all<{ id: string }>('SELECT id FROM vaults WHERE owner_id = ?', id).map((r) => r.id);
  }

  /**
   * All checks of a deletion, without side effects (A1-03): callers run it before anything irreversible (e.g. the
   * Claude sign-out). `transferTo` = the vaults go to this active account first.
   */
  assertDeletable(id: string, transferTo?: string): UserDTO {
    const existing = this.get(id);
    if (!existing) throw notFound('Benutzer nicht gefunden');
    if (existing.isAdmin && this.activeAdminCount() <= 1) throw badRequest('Der letzte Administrator kann nicht gelöscht werden');
    if (transferTo !== undefined) {
      this.assertTransferTarget(id, transferTo);
      return existing;
    }
    const owned = this.ownedVaultIds(id).length;
    if (owned > 0) throw conflict(`Benutzer besitzt noch ${owned} Vault(s). Bitte zuerst übertragen oder löschen.`);
    return existing;
  }

  /** The receiver of a vault transfer by an admin: another, active account. */
  assertTransferTarget(fromId: string, toId: string): UserDTO {
    const to = this.get(toId);
    if (!to || to.disabled) throw badRequest('Empfänger nicht gefunden oder deaktiviert');
    if (to.id === fromId) throw badRequest('Empfänger ist derselbe Benutzer');
    return to;
  }

  /**
   * Deletes the account. Checks and the delete run in one transaction (the last-admin rule cannot race);
   * `beforeDelete` runs inside it (e.g. moving the vaults to another account) and rolls back with it.
   */
  delete(id: string, beforeDelete?: () => void): void {
    this.db.transaction(() => {
      const existing = this.get(id);
      if (!existing) throw notFound('Benutzer nicht gefunden');
      if (existing.isAdmin && this.activeAdminCount() <= 1) throw badRequest('Der letzte Administrator kann nicht gelöscht werden');
      beforeDelete?.();
      const owned = this.ownedVaultIds(id).length;
      if (owned > 0) throw conflict(`Benutzer besitzt noch ${owned} Vault(s). Bitte zuerst übertragen oder löschen.`);
      this.db.run('DELETE FROM users WHERE id = ?', id);
    });
    this.settingsCache.delete(id);
    this.policies.invalidate();
  }

  /** The id when that group exists (a stale setting points nowhere). */
  existingGroup(id: string | null | undefined): string | null {
    return id && this.db.get('SELECT 1 FROM groups WHERE id = ?', id) ? id : null;
  }

  /**
   * Update to 2.25 (once; safe to run again): the old setting "Standardrechte für neue Benutzer" becomes the group
   * „Standard“ with those rights, set as the default group, and every existing user joins it – on purpose, also when
   * they gain rights by it (the user's decision). Their own rights stay as personal rights. A group already named
   * „Standard“ is taken when no vault is linked to it (else members would see its vaults); otherwise „Standard (neu)“.
   * Nothing happens once `defaultGroupId` is stored (also when the admin later chose "none"). On a fresh installation
   * (no account yet) the group also gets `ai.use` (2.25).
   */
  ensureDefaultGroup(): string | null {
    if (this.db.get("SELECT 1 FROM settings WHERE key = 'defaultGroupId'")) return this.getSettings().defaultGroupId;
    const id = this.db.transaction(() => {
      if (this.db.get("SELECT 1 FROM settings WHERE key = 'defaultGroupId'")) return this.getSettings().defaultGroupId;
      // A fresh installation (no account yet: before setup or the bootstrap admin) gives „Standard“ also „Ask AI
      // verwenden“; an update keeps exactly the old rights – no widening of rights by an update.
      const fresh = this.count() === 0;
      const caps = [...new Set([...this.getSettings().defaultCapabilities, ...(fresh ? (['ai.use'] as const) : [])])].filter(
        (c) => c !== 'user.manage' && c !== 'group.manage',
      );
      // R3-S02: "linked" is anything members gain by the group – vaults, restricted models, skills, MCP servers and
      // (for a run again) AI shares; taking such a group would hand it to every user.
      const free = (name: string) =>
        this.db.get<{ id: string; linked: number }>(
          `SELECT id, (EXISTS (SELECT 1 FROM group_vaults x WHERE x.group_id = groups.id) OR EXISTS (SELECT 1 FROM ai_model_groups x WHERE x.group_id = groups.id)
                    OR EXISTS (SELECT 1 FROM ai_skill_groups x WHERE x.group_id = groups.id) OR EXISTS (SELECT 1 FROM ai_mcp_server_groups x WHERE x.group_id = groups.id)
                    OR EXISTS (SELECT 1 FROM ai_folder_shares x WHERE x.group_id = groups.id) OR EXISTS (SELECT 1 FROM ai_chat_shares x WHERE x.group_id = groups.id)) AS linked
             FROM groups WHERE name = ?`,
          name,
        );
      let groupId: string | null = null;
      const std = free('Standard');
      if (std && !std.linked) groupId = std.id;
      else {
        const name = std ? (free('Standard (neu)') ? `Standard (${newId().slice(0, 6)})` : 'Standard (neu)') : 'Standard';
        groupId = newId();
        this.db.run('INSERT INTO groups (id, name, description, created_at) VALUES (?, ?, ?, ?)', groupId, name, 'Neue Benutzer kommen in diese Gruppe.', now());
      }
      this.db.run(
        `INSERT INTO group_policies (group_id, capabilities_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(group_id) DO UPDATE SET capabilities_json = excluded.capabilities_json, updated_at = excluded.updated_at`,
        groupId,
        JSON.stringify(caps),
        now(),
      );
      this.db.run('INSERT OR IGNORE INTO group_members (group_id, user_id, added_at) SELECT ?, id, ? FROM users', groupId, now());
      this.db.run("INSERT INTO settings (key, value) VALUES ('defaultGroupId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(groupId));
      return groupId;
    });
    this.policies.invalidate();
    return id;
  }

  private activeAdminCount(): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND disabled = 0')!.n;
  }

  async verifyPassword(username: string, password: string): Promise<UserDTO> {
    const row = this.db.get(`SELECT ${USER_COLUMNS} FROM users WHERE username = ?`, username);
    if (!row) {
      // Same cost as a real check (no user enumeration by timing), also through the gate.
      await argon.verify(await DUMMY_HASH_PROMISE, password);
      throw unauthorized('Benutzername oder Passwort falsch');
    }
    const ok = await argon.verify(row.password_hash, password);
    if (!ok) throw unauthorized('Benutzername oder Passwort falsch');
    if (row.disabled) throw unauthorized('Benutzerkonto ist deaktiviert');
    return this.withGroups(toUser(row));
  }

  /** Checks the password of a signed-in user (re-authentication for sensitive settings). */
  async checkPassword(id: string, password: string): Promise<boolean> {
    const row = this.db.get<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = ?', id);
    if (!row) return false;
    return argon.verify(row.password_hash, password);
  }

  /**
   * Sets a new password after the caller verified the current one (through the shared re-auth budget, A1-01)
   * and signs out every other session.
   */
  async setOwnPassword(id: string, next: string, keepSessionId?: string) {
    if (!this.get(id)) throw notFound();
    const h = await argon.hash(next);
    this.db.transaction(() => {
      this.db.run('UPDATE users SET password_hash = ? WHERE id = ?', h, id);
      this.db.run('DELETE FROM sessions WHERE user_id = ? AND id != ?', id, keepSessionId ?? '');
    });
  }

  /* ---------------- sessions ---------------- */

  static hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  createSession(userId: string, device = ''): { token: string; sessionId: string; expiresAt: string } {
    const token = crypto.randomBytes(32).toString('base64url');
    const sessionId = UserService.hashToken(token);
    const expiresAt = new Date(Date.now() + this.sessionTtlDays * 86400_000).toISOString();
    const ts = now();
    this.db.run('INSERT INTO sessions (id, user_id, device, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)', sessionId, userId, device.slice(0, 128), ts, ts, expiresAt);
    this.cookieRenewedAt.set(sessionId, Date.now());
    return { token, sessionId, expiresAt };
  }

  /** Resolves a bearer/cookie token to its user. Sliding expiration, updated at most once a minute. */
  resolveToken(token: string | undefined | null): { user: UserDTO; sessionId: string; renewCookie?: string } | null {
    if (!token || token.length > 200) return null;
    const sessionId = UserService.hashToken(token);
    const row = this.db.get(
      'SELECT s.id AS sid, s.expires_at, s.last_seen_at, s.created_at AS session_created_at, u.id, u.username, u.display_name, u.is_admin, u.disabled, u.capabilities, u.created_at, u.avatar_version, u.presence, u.allow_invites, u.archive_lock FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?',
      sessionId,
    );
    if (!row) return null;
    if (row.disabled || new Date(row.expires_at).getTime() < Date.now()) {
      this.db.run('DELETE FROM sessions WHERE id = ?', sessionId);
      return null;
    }
    let renewCookie: string | undefined;
    if (Date.now() - new Date(row.last_seen_at).getTime() > 60_000) {
      // Sliding, but never beyond the absolute maximum since the login (A1-10; bearer tokens of the apps too).
      const cap = new Date(row.session_created_at).getTime() + Math.max(SESSION_MAX_DAYS, this.sessionTtlDays) * 86400_000;
      const expiresAt = new Date(Math.min(Date.now() + this.sessionTtlDays * 86400_000, cap)).toISOString();
      this.db.run('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', now(), expiresAt, sessionId);
      // The browser keeps the cookie's own expiry from the login: renew it at most once a day (A1-10).
      if (Date.now() - (this.cookieRenewedAt.get(sessionId) ?? 0) > 86400_000) {
        if (this.cookieRenewedAt.size > 50_000) this.cookieRenewedAt.clear();
        this.cookieRenewedAt.set(sessionId, Date.now());
        renewCookie = expiresAt;
      }
    }
    const user = this.withGroups(toUser(row));
    return renewCookie ? { user, sessionId, renewCookie } : { user, sessionId };
  }

  /** When the session cookie was last (re)issued, per session (in memory; after a restart it is renewed once). */
  private cookieRenewedAt = new Map<string, number>();

  listSessions(userId: string, currentId?: string): SessionDTO[] {
    return this.db
      .all('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC', userId)
      .map((r) => ({ id: r.id.slice(0, 16), device: r.device, createdAt: r.created_at, lastSeenAt: r.last_seen_at, current: r.id === currentId }));
  }

  deleteSession(sessionId: string) {
    this.db.run('DELETE FROM sessions WHERE id = ?', sessionId);
  }

  /** Revokes a session of the user by its public (shortened) id. */
  revokeSession(userId: string, publicId: string): string[] {
    const ids = this.db.all<{ id: string }>('SELECT id FROM sessions WHERE user_id = ? AND substr(id, 1, 16) = ?', userId, publicId).map((r) => r.id);
    this.db.run('DELETE FROM sessions WHERE user_id = ? AND substr(id, 1, 16) = ?', userId, publicId);
    return ids;
  }

  /** Whether a login session still exists and is not expired. */
  sessionActive(sessionId: string): boolean {
    return !!this.db.get('SELECT 1 FROM sessions WHERE id = ? AND expires_at > ?', sessionId, now());
  }

  /** Removes expired sessions and returns their ids (their realtime connections are closed by the caller). */
  purgeExpiredSessions(): string[] {
    const ts = now();
    const ids = this.db.all<{ id: string }>('SELECT id FROM sessions WHERE expires_at < ?', ts).map((r) => r.id);
    this.db.run('DELETE FROM sessions WHERE expires_at < ?', ts);
    return ids;
  }

  /* ---------------- personal interface settings ---------------- */

  /**
   * The server's theme for accounts that never picked one (2.34): only stored valid values are a choice, the rest
   * of the settings are defaults, so a missing/corrupt theme / Natur graph takes the admin's default.
   */
  private hasOwnThemeChoice(raw: Record<string, unknown>, key: 'appearance' | 'galaxy', field: string, valid: Set<string>): boolean {
    const part = raw[key];
    if (!part || typeof part !== 'object' || !Object.hasOwn(part, field)) return false;
    const val = (part as Record<string, unknown>)[field];
    return typeof val === 'string' && valid.has(val);
  }

  ownThemeFlags(userId: string): { appTheme: boolean } {
    const raw = this.storedUserSettings(userId);
    return {
      // Legacy 'nature' in stored JSON still counts as an explicit theme choice (migrated to honey/leaf on resolve).
      appTheme: this.hasOwnThemeChoice(raw, 'appearance', 'appTheme', new Set<string>([...APP_THEMES, 'nature'])),
    };
  }

  private withServerTheme(raw: Record<string, unknown>, resolved: UserSettings): UserSettings {
    const s = this.getSettings();
    const ownTheme = this.hasOwnThemeChoice(raw, 'appearance', 'appTheme', new Set<string>([...APP_THEMES, 'nature']));
    const theme = ownTheme ? resolved.appearance.appTheme : s.defaultAppTheme;
    if (theme === resolved.appearance.appTheme) return resolved;
    return { ...resolved, appearance: { ...resolved.appearance, appTheme: theme } };
  }

  private settingsCache = new Map<string, { raw: Record<string, unknown>; resolved: UserSettings }>();

  /** Stored settings of a user (raw JSON, validated by resolveUserSettings on use). */
  private storedUserSettings(userId: string): Record<string, unknown> {
    const cached = this.settingsCache.get(userId);
    if (cached) return cached.raw;
    const r = this.db.get<{ value: string }>("SELECT value FROM user_prefs WHERE user_id = ? AND key = 'settings'", userId);
    let raw: Record<string, unknown> = {};
    try {
      const parsed = r ? JSON.parse(r.value) : {};
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed;
    } catch {
      raw = {};
    }
    const resolved = this.withServerTheme(raw, resolveUserSettings(raw));
    if (this.settingsCache.size > 500) this.settingsCache.clear();
    this.settingsCache.set(userId, { raw, resolved });
    return raw;
  }

  userSettings(userId: string): UserSettings {
    const cached = this.settingsCache.get(userId);
    if (cached) return cached.resolved;
    this.storedUserSettings(userId);
    return this.settingsCache.get(userId)!.resolved;
  }

  updateUserSettings(userId: string, patch: UserSettingsPatch): UserSettings {
    const stored = this.storedUserSettings(userId);
    const merged = mergeUserSettings(stored, patch);
    // A stored legacy 'nature' (2.33) is fixed to honey/leaf on the first save, by the colour scheme it was chosen
    // with – otherwise toggling light/dark would flip the theme family on every resolve (R7 review).
    const ma = merged.appearance as Record<string, unknown> | undefined;
    if (ma && typeof ma === 'object' && ma.appTheme === 'nature') {
      const before = (stored.appearance as Record<string, unknown> | undefined)?.theme ?? ma.theme;
      merged.appearance = { ...ma, appTheme: before === 'dark' ? 'leaf' : 'honey' };
    }
    // Removed settings (2.34, R5-W06 / R7-W01): older clients and exports may still send them, and older rows may still hold them.
    if (merged.appearance && typeof merged.appearance === 'object') delete (merged.appearance as Record<string, unknown>).alwaysGalaxyAnimations;
    if (merged.galaxy && typeof merged.galaxy === 'object') delete (merged.galaxy as Record<string, unknown>).natureShape;
    // Resetting to 'server' clears the user's override so future admin default changes apply again (2.34).
    if ((patch.appearance as Record<string, unknown> | undefined)?.appTheme === 'server' && merged.appearance && typeof merged.appearance === 'object') {
      delete (merged.appearance as Record<string, unknown>).appTheme;
    }
    const next = JSON.stringify(merged);
    if (next.length > 1024 * 1024) throw badRequest('Einstellungen zu groß (max. 1 MB)');
    this.db.run("INSERT INTO user_prefs (user_id, key, value) VALUES (?, 'settings', ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value", userId, next);
    const resolved = this.withServerTheme(merged, resolveUserSettings(merged));
    if (this.settingsCache.size > 500) this.settingsCache.clear();
    this.settingsCache.set(userId, { raw: merged, resolved });
    return resolved;
  }

  audit(userId: string | null, action: string, target?: string, details?: unknown) {
    this.db.run('INSERT INTO audit_log (at, user_id, action, target, details) VALUES (?, ?, ?, ?, ?)', now(), userId, action, target ?? null, details === undefined ? null : JSON.stringify(details));
  }

  /** Last logged repeat event per key, with the number left out since (in memory). */
  private auditRepeats = new Map<string, { at: number; suppressed: number }>();

  /**
   * Events that can repeat without limit (blocked unlock attempts, A1-06) are logged at most once per window and
   * key; the next entry carries how many were left out in between (`repeated`).
   */
  auditThrottled(userId: string | null, action: string, target: string | undefined, details: Record<string, unknown>, windowMs = 15 * 60_000) {
    const key = `${userId}\u0000${action}\u0000${target ?? ''}`;
    const seen = this.auditRepeats.get(key);
    if (seen && Date.now() - seen.at < windowMs) {
      seen.suppressed++;
      return;
    }
    if (this.auditRepeats.size > 10_000) this.auditRepeats.clear();
    this.auditRepeats.set(key, { at: Date.now(), suppressed: 0 });
    this.audit(userId, action, target, seen?.suppressed ? { ...details, repeated: seen.suppressed } : details);
  }

  /** The retention run in progress (one at a time; the hourly timer skips while one runs). */
  private pruning: Promise<number> | null = null;

  /**
   * Retention of the audit log (A1-06): entries older than `days`, and beyond the newest `maxRows`, go. Large
   * deletions (retention lowered, many rows over the limit) run in batches of `batch` rows with a turn of the event
   * loop in between (R3-P05: 60 000 rows at once blocked it for ~0.4 s).
   */
  pruneAudit(days: number, maxRows: number, batch = 5000): Promise<number> {
    if (this.pruning) return Promise.resolve(0);
    const run = this.pruneAuditBatched(days, maxRows, Math.max(1, Math.floor(batch)));
    this.pruning = run;
    const done = () => {
      if (this.pruning === run) this.pruning = null;
    };
    run.then(done, done);
    return run;
  }

  private async pruneAuditBatched(days: number, maxRows: number, batch: number): Promise<number> {
    const yieldLoop = () => new Promise<void>((resolve) => setImmediate(resolve));
    let removed = 0;
    if (days > 0) {
      const cutoff = new Date(Date.now() - days * 86400_000).toISOString();
      for (;;) {
        const n = Number(this.db.run('DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE at < ? LIMIT ?)', cutoff, batch).changes);
        removed += n;
        if (n < batch) break;
        await yieldLoop();
      }
    }
    // Counting is cheap (~8 ms at 200 000 rows); the OFFSET walk to the edge was ~70 ms every hour even with nothing to do (R3-P04).
    if (maxRows > 0 && Number(this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')?.n ?? 0) > maxRows) {
      if (removed > 0) await yieldLoop();
      // The edge is taken once: rows written meanwhile have larger ids and stay.
      const edge = this.db.get<{ id: number }>('SELECT id FROM audit_log ORDER BY id DESC LIMIT 1 OFFSET ?', maxRows);
      while (edge) {
        const n = Number(this.db.run('DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE id <= ? ORDER BY id LIMIT ?)', edge.id, batch).changes);
        removed += n;
        if (n < batch) break;
        await yieldLoop();
      }
    }
    return removed;
  }
}
