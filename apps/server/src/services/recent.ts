import type { RecentFileDTO } from '@vault/shared';
import { now, underPath, type Database } from '../db.js';
import { isCourseVault } from './vaults.js';

const MAX_PER_USER = 50;

/** Recently opened notes per user (start page widget "Zuletzt geöffnet"). */
export class RecentService {
  constructor(private db: Database) {}

  /** `edited`: the user changed the note (also counts as opened). */
  touch(userId: string, vaultId: string, path: string, edited = false) {
    const at = now();
    this.db.transaction(() => {
      this.db.run(
        'INSERT INTO recent_files (user_id, vault_id, path, opened_at, edited_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, vault_id, path) DO UPDATE SET opened_at = excluded.opened_at, edited_at = coalesce(excluded.edited_at, recent_files.edited_at)',
        userId,
        vaultId,
        path,
        at,
        edited ? at : null,
      );
      this.db.run(
        'DELETE FROM recent_files WHERE user_id = ? AND rowid NOT IN (SELECT rowid FROM recent_files WHERE user_id = ? ORDER BY opened_at DESC LIMIT ?)',
        userId,
        userId,
        MAX_PER_USER,
      );
    });
  }

  /** Newest first (by opening or by editing), with the vault's name; the caller filters by access and existence. */
  list(userId: string, mode: 'opened' | 'edited' = 'opened'): RecentFileDTO[] {
    const sql =
      mode === 'edited'
        ? 'SELECT r.vault_id, r.path, r.opened_at, r.edited_at, v.name, v.icon FROM recent_files r JOIN vaults v ON v.id = r.vault_id WHERE r.user_id = ? AND r.edited_at IS NOT NULL ORDER BY r.edited_at DESC'
        : 'SELECT r.vault_id, r.path, r.opened_at, r.edited_at, v.name, v.icon FROM recent_files r JOIN vaults v ON v.id = r.vault_id WHERE r.user_id = ? ORDER BY r.opened_at DESC';
    return this.db
      .all(sql, userId)
      .map((r) => ({ vaultId: r.vault_id, vaultName: r.name, vaultIcon: r.icon ?? null, ...(isCourseVault(r.vault_id) ? { vaultCourse: true } : {}), path: r.path, openedAt: r.opened_at, editedAt: r.edited_at ?? null }));
  }
}

/** A file or folder was moved / renamed (entries of all users follow). Case-sensitive, like the paths on disk. */
export function moveRecent(db: Database, vaultId: string, from: string, to: string) {
  const [cond, params] = underPath('path', from);
  // length() counts characters like substr() does (from.length would count UTF-16 units: wrong after an emoji).
  db.run(`UPDATE OR REPLACE recent_files SET path = ? || substr(path, length(?) + 1) WHERE vault_id = ? AND ${cond}`, to, from, vaultId, ...params);
}

export function removeRecent(db: Database, vaultId: string, path: string) {
  const [cond, params] = underPath('path', path);
  db.run(`DELETE FROM recent_files WHERE vault_id = ? AND ${cond}`, vaultId, ...params);
}

/**
 * Course progress follows renamed and moved lessons (2.27; every reader's rows). A row already at the destination
 * gives way (the moved lesson's progress wins). Deleted lessons keep theirs: back from the trash, it is there again.
 */
export function moveCourseProgress(db: Database, vaultId: string, from: string, to: string) {
  const [cond, params] = underPath('path', from);
  db.run(`UPDATE OR REPLACE course_progress SET path = ? || substr(path, length(?) + 1) WHERE vault_id = ? AND ${cond}`, to, from, vaultId, ...params);
}
