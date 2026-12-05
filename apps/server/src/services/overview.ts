import type { ArchiveLock, OverviewDTO, OverviewSection, VaultDTO, VaultGroupDTO, VaultLayout, VaultSort } from '@vault/shared';
import { now, type Database, type Row } from '../db.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { argon } from './argon-gate.js';
import { newId } from './users.js';

export const ARCHIVE_UNLOCK_TTL_MS = 15 * 60_000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;
/** Wrong secrets are remembered this long; each further round of MAX_FAILURES doubles the wait (A1-16). */
const FAILURE_MEMORY_MS = 24 * 3600_000;

const DEFAULT_SECTION: OverviewSection = { layout: 'grid', sort: 'name-asc', collapsed: false };

function toGroup(r: Row): VaultGroupDTO {
  return { id: r.id, name: r.name, layout: r.layout as VaultLayout, sort: r.sort as VaultSort, collapsed: !!r.collapsed };
}

/**
 * Per-user organisation of the vault overview: groups, manual order, last opened, archive.
 * The archive can be protected with the account password or a PIN; while it is locked the server
 * refuses access to archived vaults (REST, realtime sync and search) for that login session.
 */
export class OverviewService {
  constructor(private db: Database) {}

  /* ---------------- per-vault state ---------------- */

  /** Adds the user's overview state to vault DTOs. */
  decorate(userId: string, vaults: VaultDTO[]): VaultDTO[] {
    const rows = new Map(this.db.all('SELECT * FROM vault_user_state WHERE user_id = ?', userId).map((r) => [r.vault_id as string, r]));
    return vaults.map((v) => {
      const r = rows.get(v.id);
      return { ...v, groupId: r?.group_id ?? null, position: r?.position ?? null, archived: !!r?.archived, lastOpenedAt: r?.last_opened_at ?? null };
    });
  }

  setState(userId: string, vaultId: string, patch: { groupId?: string | null; position?: number | null; archived?: boolean }) {
    if (patch.groupId && !this.db.get('SELECT 1 FROM vault_groups WHERE id = ? AND user_id = ?', patch.groupId, userId)) throw notFound('Gruppe nicht gefunden');
    this.db.run('INSERT OR IGNORE INTO vault_user_state (user_id, vault_id) VALUES (?, ?)', userId, vaultId);
    if (patch.groupId !== undefined) this.db.run('UPDATE vault_user_state SET group_id = ? WHERE user_id = ? AND vault_id = ?', patch.groupId, userId, vaultId);
    if (patch.position !== undefined) this.db.run('UPDATE vault_user_state SET position = ? WHERE user_id = ? AND vault_id = ?', patch.position, userId, vaultId);
    if (patch.archived !== undefined) this.db.run('UPDATE vault_user_state SET archived = ? WHERE user_id = ? AND vault_id = ?', patch.archived ? 1 : 0, userId, vaultId);
  }

  touchOpened(userId: string, vaultId: string) {
    this.db.run(
      'INSERT INTO vault_user_state (user_id, vault_id, last_opened_at) VALUES (?, ?, ?) ON CONFLICT(user_id, vault_id) DO UPDATE SET last_opened_at = excluded.last_opened_at',
      userId,
      vaultId,
      now(),
    );
  }

  isArchived(userId: string, vaultId: string): boolean {
    return !!this.db.get('SELECT 1 FROM vault_user_state WHERE user_id = ? AND vault_id = ? AND archived = 1', userId, vaultId);
  }

  /* ---------------- groups ---------------- */

  groups(userId: string): VaultGroupDTO[] {
    return this.db.all('SELECT * FROM vault_groups WHERE user_id = ? ORDER BY position, created_at', userId).map(toGroup);
  }

  createGroup(userId: string, input: { name: string; layout?: VaultLayout; sort?: VaultSort; collapsed?: boolean }): VaultGroupDTO {
    if (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM vault_groups WHERE user_id = ?', userId)!.n >= 200) throw badRequest('Zu viele Gruppen');
    const id = newId();
    const pos = this.db.get<{ p: number | null }>('SELECT MAX(position) AS p FROM vault_groups WHERE user_id = ?', userId)?.p ?? 0;
    this.db.run(
      'INSERT INTO vault_groups (id, user_id, name, layout, sort, position, collapsed, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      userId,
      input.name,
      input.layout ?? 'grid',
      input.sort ?? 'manual',
      pos + 1,
      input.collapsed ? 1 : 0,
      now(),
    );
    return toGroup(this.db.get('SELECT * FROM vault_groups WHERE id = ?', id)!);
  }

  updateGroup(userId: string, id: string, patch: { name?: string; layout?: VaultLayout; sort?: VaultSort; collapsed?: boolean }): VaultGroupDTO {
    if (!this.db.get('SELECT 1 FROM vault_groups WHERE id = ? AND user_id = ?', id, userId)) throw notFound('Gruppe nicht gefunden');
    this.db.transaction(() => {
      if (patch.name !== undefined) this.db.run('UPDATE vault_groups SET name = ? WHERE id = ?', patch.name, id);
      if (patch.layout !== undefined) this.db.run('UPDATE vault_groups SET layout = ? WHERE id = ?', patch.layout, id);
      if (patch.sort !== undefined) this.db.run('UPDATE vault_groups SET sort = ? WHERE id = ?', patch.sort, id);
      if (patch.collapsed !== undefined) this.db.run('UPDATE vault_groups SET collapsed = ? WHERE id = ?', patch.collapsed ? 1 : 0, id);
    });
    return toGroup(this.db.get('SELECT * FROM vault_groups WHERE id = ?', id)!);
  }

  /** Deleting a group moves its vaults back to the default sections. */
  deleteGroup(userId: string, id: string) {
    if (Number(this.db.run('DELETE FROM vault_groups WHERE id = ? AND user_id = ?', id, userId).changes) === 0) throw notFound('Gruppe nicht gefunden');
  }

  orderGroups(userId: string, ids: string[]) {
    this.db.transaction(() => ids.forEach((id, i) => this.db.run('UPDATE vault_groups SET position = ? WHERE id = ? AND user_id = ?', i + 1, id, userId)));
  }

  /* ---------------- preferences ---------------- */

  private pref<T>(userId: string, key: string, fallback: T): T {
    const r = this.db.get<{ value: string }>('SELECT value FROM user_prefs WHERE user_id = ? AND key = ?', userId, key);
    if (!r) return fallback;
    try {
      return { ...fallback, ...JSON.parse(r.value) };
    } catch {
      return fallback;
    }
  }

  setSection(userId: string, key: 'own' | 'shared', patch: Partial<OverviewSection>) {
    const value = { ...this.pref(userId, `overview.${key}`, DEFAULT_SECTION), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
    this.db.run('INSERT INTO user_prefs (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value', userId, `overview.${key}`, JSON.stringify(value));
  }

  overview(userId: string, sessionId: string | null): OverviewDTO {
    const lock = this.lockMode(userId);
    const until = lock === 'none' ? null : this.unlockedUntil(sessionId);
    return {
      groups: this.groups(userId),
      own: this.pref(userId, 'overview.own', DEFAULT_SECTION),
      shared: this.pref(userId, 'overview.shared', DEFAULT_SECTION),
      archiveLock: lock,
      archiveUnlocked: lock === 'none' || !!until,
      archiveUnlockedUntil: until,
    };
  }

  /* ---------------- archive lock ---------------- */

  lockMode(userId: string): ArchiveLock {
    const m = this.db.get<{ archive_lock: string }>('SELECT archive_lock FROM users WHERE id = ?', userId)?.archive_lock;
    return m === 'password' || m === 'pin' ? m : 'none';
  }

  async setLock(userId: string, mode: ArchiveLock, pin?: string) {
    const pinHash = mode === 'pin' && pin ? await argon.hash(pin) : null;
    this.db.run('UPDATE users SET archive_lock = ?, archive_pin_hash = ? WHERE id = ?', mode, pinHash, userId);
    // A new protection invalidates existing unlocks of all sessions.
    this.db.run('DELETE FROM archive_unlocks WHERE session_id IN (SELECT id FROM sessions WHERE user_id = ?)', userId);
  }

  private unlockedUntil(sessionId: string | null): string | null {
    if (!sessionId) return null;
    return this.db.get<{ expires_at: string }>('SELECT expires_at FROM archive_unlocks WHERE session_id = ? AND expires_at > ?', sessionId, now())?.expires_at ?? null;
  }

  /** True if this session may access archived vaults of the user. */
  isUnlocked(userId: string, sessionId: string | null): boolean {
    return this.lockMode(userId) === 'none' || !!this.unlockedUntil(sessionId);
  }

  assertArchiveUnlocked(userId: string, sessionId: string | null) {
    if (!this.isUnlocked(userId, sessionId)) throw new HttpError(423, 'archive_locked', 'Archiv ist gesperrt');
  }

  /** Throws 423 when a vault is in the user's locked archive. */
  assertAccessible(userId: string, sessionId: string | null, vaultId: string) {
    if (this.isArchived(userId, vaultId) && !this.isUnlocked(userId, sessionId)) {
      throw new HttpError(423, 'archive_locked', 'Dieser Vault liegt im gesperrten Archiv – bitte zuerst das Archiv entsperren');
    }
  }

  /**
   * Unlocks the archive for a session. `checkPassword` verifies the account password (password mode).
   * Wrong secrets are throttled per user.
   */
  async unlock(userId: string, sessionId: string, secret: string, checkPassword: (pw: string) => Promise<boolean>): Promise<string | null> {
    const mode = this.lockMode(userId);
    if (mode === 'none') return null;
    const ok = await this.reauth(userId, async () => {
      if (mode === 'password') return checkPassword(secret);
      const h = this.db.get<{ archive_pin_hash: string | null }>('SELECT archive_pin_hash FROM users WHERE id = ?', userId)?.archive_pin_hash;
      return !!h && (await argon.verify(h, secret));
    });
    if (!ok) throw badRequest(mode === 'pin' ? 'PIN ist falsch' : 'Passwort ist falsch');
    const expiresAt = new Date(Date.now() + ARCHIVE_UNLOCK_TTL_MS).toISOString();
    this.db.run('INSERT INTO archive_unlocks (session_id, expires_at) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET expires_at = excluded.expires_at', sessionId, expiresAt);
    return expiresAt;
  }

  /**
   * One budget of wrong secrets per user for every re-authentication (A1-01): archive unlock (password or PIN),
   * password change and changing the archive lock. MAX_FAILURES wrong answers lock for 15 minutes; every further
   * round within 24 hours doubles the wait (A1-16). The attempt is counted *before* the slow check, so parallel
   * guesses cannot all pass the limit (S-25); a right answer clears the counter. Throws 429 while locked.
   */
  async reauth(userId: string, check: () => Promise<boolean>): Promise<boolean> {
    const since = new Date(Date.now() - FAILURE_MEMORY_MS).toISOString();
    const r = this.db.get<{ n: number; last: string | null }>('SELECT COUNT(*) AS n, MAX(at) AS last FROM archive_failures WHERE user_id = ? AND at > ?', userId, since)!;
    // Locked after every full round of wrong answers (5, 10, 15 …), for 15, 30, 60 … minutes since the last one.
    if (r.n >= MAX_FAILURES && r.n % MAX_FAILURES === 0 && r.last) {
      const wait = Math.min(FAILURE_MEMORY_MS, FAILURE_WINDOW_MS * 2 ** (r.n / MAX_FAILURES - 1));
      const left = new Date(r.last).getTime() + wait - Date.now();
      if (left > 0) throw new HttpError(429, 'rate_limited', `Zu viele Fehlversuche. Bitte in ${Math.ceil(left / 60_000)} Minuten erneut versuchen.`);
    }
    const attempt = this.db.run('INSERT INTO archive_failures (user_id, at) VALUES (?, ?)', userId, now()).lastInsertRowid;
    let ok: boolean;
    try {
      ok = await check();
    } catch (e) {
      // Not checked at all (e.g. the server was busy, 429): no wrong answer.
      this.db.run('DELETE FROM archive_failures WHERE rowid = ?', attempt);
      throw e;
    }
    if (ok) this.db.run('DELETE FROM archive_failures WHERE user_id = ?', userId);
    else this.db.run('DELETE FROM archive_failures WHERE at < ?', since);
    return ok;
  }

  lock(sessionId: string) {
    this.db.run('DELETE FROM archive_unlocks WHERE session_id = ?', sessionId);
  }

  /** Removes expired unlocks; returns the affected sessions with their user. */
  sweepExpired(): { sessionId: string; userId: string }[] {
    const rows = this.db.all<{ session_id: string; user_id: string }>(
      'SELECT a.session_id, s.user_id FROM archive_unlocks a JOIN sessions s ON s.id = a.session_id WHERE a.expires_at <= ?',
      now(),
    );
    if (rows.length) this.db.run('DELETE FROM archive_unlocks WHERE expires_at <= ?', now());
    return rows.map((r) => ({ sessionId: r.session_id, userId: r.user_id }));
  }

  /** Archived vault ids of a user (for search and realtime checks). */
  archivedIds(userId: string): Set<string> {
    return new Set(this.db.all<{ vault_id: string }>('SELECT vault_id FROM vault_user_state WHERE user_id = ? AND archived = 1', userId).map((r) => r.vault_id));
  }
}
