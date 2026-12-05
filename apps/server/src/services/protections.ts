import type { ProtectionDTO } from '@vault/shared';
import { now, underPath, type Database } from '../db.js';
import { HttpError, badRequest, conflict, notFound } from '../errors.js';
import { argon } from './argon-gate.js';
import { newId } from './users.js';

export const UNLOCK_TTL_MS = 30 * 60_000;
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;

interface ProtectionRow {
  id: string;
  vault_id: string;
  path: string;
  is_folder: number;
  password_hash: string;
  lock_read: number;
  created_at: string;
}

export type AccessMode = 'read' | 'write';

/**
 * Paths are compared case-insensitively and in NFC: on macOS (APFS), Windows and many SMB mounts
 * "Secret.md" and "secret.md" (or the decomposed "Ü") are the same file – the lock must not depend on
 * how the name is spelled. On case-sensitive disks this errs on the safe side.
 * Separators are cleaned up as the file layer does it ("/A//B", "./A", "A\B" are "A/B"), otherwise
 * such a spelling would pass the check and still reach the protected file.
 */
const fold = (path: string) =>
  path
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.')
    .join('/')
    .normalize('NFC')
    .toLowerCase();
/** Where write protections of an entry wait in the vault trash (Q-112): ".trash/<name>" – an ignored path nothing reaches. */
export const TRASH_PREFIX = '.trash/';
/** The trash entry a parked protection belongs to, null for protections in the vault. */
const trashEntryOf = (path: string): string | null => (path.startsWith(TRASH_PREFIX) ? path.slice(TRASH_PREFIX.length).split('/')[0] || null : null);
const applies = (p: { path: string; is_folder: number }, path: string) => {
  const a = fold(path);
  const b = fold(p.path);
  return a === b || (!!p.is_folder && a.startsWith(b + '/'));
};

/**
 * Password protection for files and folders, enforced by the server (the file on disk stays
 * plain Markdown). A protection always locks editing; with lockRead it also hides the content.
 * Unlocking is per session and expires after UNLOCK_TTL_MS – it applies to everybody, owners included.
 */
export class ProtectionService {
  constructor(private db: Database) {}

  private all(vaultId: string): ProtectionRow[] {
    return this.db.all<ProtectionRow>('SELECT * FROM protections WHERE vault_id = ? ORDER BY path', vaultId);
  }

  private unlockedIds(sessionId: string | null): Set<string> {
    if (!sessionId) return new Set();
    return new Set(this.db.all<{ protection_id: string }>('SELECT protection_id FROM protection_unlocks WHERE session_id = ? AND expires_at > ?', sessionId, now()).map((r) => r.protection_id));
  }

  list(vaultId: string, sessionId: string | null): ProtectionDTO[] {
    const unlocks = new Map(
      this.db
        .all<{ protection_id: string; expires_at: string }>('SELECT protection_id, expires_at FROM protection_unlocks WHERE session_id = ? AND expires_at > ?', sessionId ?? '', now())
        .map((r) => [r.protection_id, r.expires_at]),
    );
    // Parked in the trash (Q-112): not a protection of the vault until the entry is restored.
    return this.all(vaultId).filter((p) => trashEntryOf(p.path) === null).map((p) => ({
      id: p.id,
      path: p.path,
      isFolder: !!p.is_folder,
      lockRead: !!p.lock_read,
      unlocked: unlocks.has(p.id),
      unlockedUntil: unlocks.get(p.id) ?? null,
      createdAt: p.created_at,
    }));
  }

  /** Map path → protection marker for the file tree. */
  markers(vaultId: string): Map<string, { id: string; lockRead: boolean }> {
    return new Map(this.all(vaultId).filter((p) => trashEntryOf(p.path) === null).map((p) => [p.path, { id: p.id, lockRead: !!p.lock_read }]));
  }

  /**
   * Returns a predicate telling whether a path is locked for this session.
   * Efficient for filtering many paths (search hits, backlinks, exports).
   */
  lockChecker(vaultId: string, sessionId: string | null, mode: AccessMode): (path: string) => boolean {
    const prots = this.all(vaultId).filter((p) => mode === 'write' || p.lock_read);
    if (!prots.length) return () => false;
    const unlocked = this.unlockedIds(sessionId);
    const locked = prots.filter((p) => !unlocked.has(p.id));
    return (path: string) => locked.some((p) => applies(p, path));
  }

  isLocked(vaultId: string, sessionId: string | null, path: string, mode: AccessMode): boolean {
    return this.lockChecker(vaultId, sessionId, mode)(path);
  }

  /** True if the path or anything below it (folder operations) is locked for writing. */
  hasLockedWithin(vaultId: string, sessionId: string | null, path: string): boolean {
    const unlocked = this.unlockedIds(sessionId);
    return this.all(vaultId).some((p) => !unlocked.has(p.id) && (applies(p, path) || fold(p.path).startsWith(fold(path) + '/')));
  }

  /** Throws 423 Locked when access is not allowed. */
  assert(vaultId: string, sessionId: string | null, path: string, mode: AccessMode) {
    if (this.isLocked(vaultId, sessionId, path, mode)) {
      throw new HttpError(423, 'locked', mode === 'read' ? 'Inhalt ist kennwortgeschützt – bitte entsperren' : 'Datei ist kennwortgeschützt – zum Bearbeiten entsperren');
    }
  }

  async create(vaultId: string, path: string, isFolder: boolean, password: string, lockRead: boolean, userId: string): Promise<ProtectionDTO> {
    // Never into the trash, where parked rows wait (K-1).
    if (trashEntryOf(path) !== null) throw badRequest('Ungültiger Pfad');
    if (this.db.get('SELECT 1 FROM protections WHERE vault_id = ? AND path = ?', vaultId, path)) throw conflict('Für diesen Pfad besteht bereits ein Kennwortschutz');
    const id = newId();
    this.db.run(
      'INSERT INTO protections (id, vault_id, path, is_folder, password_hash, lock_read, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      vaultId,
      path,
      isFolder ? 1 : 0,
      await argon.hash(password),
      lockRead ? 1 : 0,
      userId,
      now(),
    );
    return this.list(vaultId, null).find((p) => p.id === id)!;
  }

  private get(vaultId: string, id: string): ProtectionRow {
    const p = this.db.get<ProtectionRow>('SELECT * FROM protections WHERE id = ? AND vault_id = ?', id, vaultId);
    // Parked in the trash (Q-112): no protection of the vault – unlocking, changing or removing it looks like a missing one (K-1).
    if (!p || trashEntryOf(p.path) !== null) throw notFound('Kennwortschutz nicht gefunden');
    return p;
  }

  /** Verifies a protection password with brute-force throttling per user and protection. */
  private async check(p: ProtectionRow, password: string, userId: string) {
    const since = new Date(Date.now() - FAILURE_WINDOW_MS).toISOString();
    const failures = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM protection_failures WHERE user_id = ? AND protection_id = ? AND at > ?', userId, p.id, since)!.n;
    if (failures >= MAX_FAILURES) throw new HttpError(429, 'rate_limited', 'Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.');
    // Counted as a failure *before* the (slow) check: parallel requests would otherwise all see the old count.
    this.db.run('INSERT INTO protection_failures (user_id, protection_id, at) VALUES (?, ?, ?)', userId, p.id, now());
    if (!(await argon.verify(p.password_hash, password))) {
      this.db.run('DELETE FROM protection_failures WHERE at < ?', since);
      throw badRequest('Kennwort ist falsch');
    }
    this.db.run('DELETE FROM protection_failures WHERE user_id = ? AND protection_id = ?', userId, p.id);
  }

  async unlock(vaultId: string, id: string, password: string, userId: string, sessionId: string): Promise<string> {
    const p = this.get(vaultId, id);
    await this.check(p, password, userId);
    const expiresAt = new Date(Date.now() + UNLOCK_TTL_MS).toISOString();
    this.db.run(
      'INSERT INTO protection_unlocks (session_id, protection_id, expires_at) VALUES (?, ?, ?) ON CONFLICT(session_id, protection_id) DO UPDATE SET expires_at = excluded.expires_at',
      sessionId,
      id,
      expiresAt,
    );
    return expiresAt;
  }

  /** Locks everything again for this session (optionally a single protection). */
  lock(vaultId: string, sessionId: string, id?: string) {
    if (id) this.db.run('DELETE FROM protection_unlocks WHERE session_id = ? AND protection_id = ?', sessionId, id);
    else this.db.run('DELETE FROM protection_unlocks WHERE session_id = ? AND protection_id IN (SELECT id FROM protections WHERE vault_id = ?)', sessionId, vaultId);
  }

  async update(vaultId: string, id: string, password: string, userId: string, patch: { newPassword?: string; lockRead?: boolean }) {
    const p = this.get(vaultId, id);
    await this.check(p, password, userId);
    if (patch.newPassword) {
      this.db.run('UPDATE protections SET password_hash = ? WHERE id = ?', await argon.hash(patch.newPassword), id);
      // A new password invalidates existing unlocks.
      this.db.run('DELETE FROM protection_unlocks WHERE protection_id = ?', id);
    }
    if (patch.lockRead !== undefined) this.db.run('UPDATE protections SET lock_read = ? WHERE id = ?', patch.lockRead ? 1 : 0, id);
    return p.path;
  }

  async remove(vaultId: string, id: string, password: string, userId: string): Promise<string> {
    const p = this.get(vaultId, id);
    await this.check(p, password, userId);
    this.db.run('DELETE FROM protections WHERE id = ?', id);
    return p.path;
  }

  /** Emergency removal (server CLI), no password required. */
  forceRemove(vaultId: string, path: string): boolean {
    return Number(this.db.run('DELETE FROM protections WHERE vault_id = ? AND path = ?', vaultId, path).changes) > 0;
  }

  /**
   * True if moving `from` to `to` would take read-protected content out of its folder protection (S-61): a folder
   * protection with lockRead above `from` that does not cover `to`. Protections on `from` itself and below it move
   * along (movePrefix), write-only protections leak nothing. Independent of unlocks – it is about the stored state.
   */
  leavesReadProtection(vaultId: string, from: string, to: string): boolean {
    const f = fold(from);
    return this.all(vaultId).some((p) => !!p.lock_read && fold(p.path) !== f && applies(p, from) && !applies(p, to));
  }

  /** Keeps protections attached when files/folders are renamed or moved. */
  movePrefix(vaultId: string, from: string, to: string) {
    this.db.transaction(() => {
      const [cond, params] = underPath('path', from);
      for (const p of this.db.all<ProtectionRow>(`SELECT * FROM protections WHERE vault_id = ? AND ${cond}`, vaultId, ...params)) {
        this.db.run('UPDATE protections SET path = ? WHERE id = ?', to + p.path.slice(from.length), p.id);
      }
    });
  }

  /**
   * Protections at or below `path` in another spelling (case, Unicode form). They are enforced for `path` (applies()
   * folds), but movePrefix/removePrefix compare exactly – e.g. after a case-only rename outside the server or a
   * protection created before 2.18.1 in another spelling (N-24). The caller passes the spelling on disk.
   */
  otherSpellings(vaultId: string, path: string): { id: string; path: string }[] {
    const f = fold(path);
    return this.all(vaultId)
      .filter((p) => p.path !== path && !p.path.startsWith(path + '/'))
      .filter((p) => fold(p.path) === f || fold(p.path).startsWith(f + '/'))
      .map((p) => ({ id: p.id, path: p.path }));
  }

  /** Re-spells a protection (see otherSpellings); left alone when that path already has its own protection. */
  respell(vaultId: string, id: string, path: string) {
    if (this.db.get('SELECT 1 FROM protections WHERE vault_id = ? AND path = ?', vaultId, path)) return;
    this.db.run('UPDATE protections SET path = ? WHERE id = ? AND vault_id = ?', path, id, vaultId);
  }

  /**
   * Moves the write protections at or below `from` to `to` (Q-112): into the trash on delete (".trash/<name>…") and
   * back on restore, so a restored entry is protected as before – same row, same password. With `writeOnly` read
   * protections stay where they are (removePrefix takes them; an entry with one is never restored). A row whose
   * destination already has a protection is dropped: the one there stays (it may be stricter). Returns how many moved.
   */
  transfer(vaultId: string, from: string, to: string, writeOnly = true): number {
    let moved = 0;
    this.db.transaction(() => {
      const [cond, params] = underPath('path', from);
      for (const p of this.db.all<ProtectionRow>(`SELECT * FROM protections WHERE vault_id = ? AND ${cond}`, vaultId, ...params)) {
        if (writeOnly && p.lock_read) continue;
        const dest = to + p.path.slice(from.length);
        if (this.db.get('SELECT 1 FROM protections WHERE vault_id = ? AND path = ? AND id <> ?', vaultId, dest, p.id)) {
          this.db.run('DELETE FROM protections WHERE id = ?', p.id);
          continue;
        }
        this.db.run('UPDATE protections SET path = ? WHERE id = ?', dest, p.id);
        moved++;
      }
    });
    return moved;
  }

  /** Protections parked in the trash (Q-112) whose entry has no record any more (removed outside the app, replaced). */
  pruneTrash(vaultId: string, keep: ReadonlySet<string>) {
    for (const p of this.all(vaultId)) {
      const name = trashEntryOf(p.path);
      if (name !== null && !keep.has(name)) this.db.run('DELETE FROM protections WHERE id = ?', p.id);
    }
  }

  removePrefix(vaultId: string, path: string) {
    const [cond, params] = underPath('path', path);
    this.db.run(`DELETE FROM protections WHERE vault_id = ? AND ${cond}`, vaultId, ...params);
  }

  /** Removes expired unlocks and returns which sessions lost access to which vaults. */
  sweepExpired(): { sessionId: string; vaultId: string }[] {
    const rows = this.db.all<{ session_id: string; vault_id: string }>(
      'SELECT DISTINCT u.session_id, p.vault_id FROM protection_unlocks u JOIN protections p ON p.id = u.protection_id WHERE u.expires_at <= ?',
      now(),
    );
    if (rows.length) this.db.run('DELETE FROM protection_unlocks WHERE expires_at <= ?', now());
    return rows.map((r) => ({ sessionId: r.session_id, vaultId: r.vault_id }));
  }
}
