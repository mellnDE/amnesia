// Folders of the file library (2.32, Paket D): per user, nested, a file in at most one (none = the root). A chat folder
// ("KI-Ordner") with "Dateien ablegen: im eigenen Ordner" files its chats' new files into a library folder named after
// it – made on first need, per user (a member of a shared folder gets one in their own library).
import {
  AI_LIBRARY_FOLDER_DEPTH,
  AI_LIBRARY_FOLDERS_MAX,
  type AiFolderSettings,
  type AiLibraryFolder,
} from '@vault/shared';
import { now, type Database } from '../../db.js';
import { badRequest, notFound } from '../../errors.js';
import { newId } from '../users.js';
import { parseJson } from './ai-util.js';

interface FolderRow {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  created_at: string;
}

const sameName = (a: string, b: string) => a.localeCompare(b, 'de', { sensitivity: 'base' }) === 0;

/** The user's folders with their direct file counts and the chat folder linked to each. */
export function libraryFolders(db: Database, userId: string): AiLibraryFolder[] {
  const rows = db.all<FolderRow & { files: number; ai_id: string | null; ai_name: string | null }>(
    `SELECT f.*, (SELECT COUNT(*) FROM ai_library l JOIN ai_files x ON x.id = l.file_id WHERE l.folder_id = f.id AND x.user_id = f.user_id) AS files,
            k.ai_folder_id AS ai_id, a.name AS ai_name
       FROM ai_library_folders f
       LEFT JOIN ai_library_folder_links k ON k.library_folder_id = f.id AND k.user_id = f.user_id
       LEFT JOIN ai_folders a ON a.id = k.ai_folder_id
      WHERE f.user_id = ?
      ORDER BY f.name COLLATE NOCASE, f.id`,
    userId,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id, files: r.files, createdAt: r.created_at, aiFolder: r.ai_id ? { id: r.ai_id, title: r.ai_name ?? '' } : null }));
}

function own(db: Database, userId: string, id: string): FolderRow {
  const r = db.get<FolderRow>('SELECT * FROM ai_library_folders WHERE id = ? AND user_id = ?', id, userId);
  if (!r) throw notFound('Ordner nicht gefunden');
  return r;
}

/** Depth of a folder (1 = in the root). */
function depthOf(db: Database, id: string | null): number {
  let n = 0;
  const seen = new Set<string>();
  for (let cur = id; cur && !seen.has(cur); n++) {
    seen.add(cur);
    cur = db.get<{ parent_id: string | null }>('SELECT parent_id FROM ai_library_folders WHERE id = ?', cur)?.parent_id ?? null;
  }
  return n;
}

/** Levels below a folder (0: no subfolders). */
function heightOf(db: Database, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0;
  seen.add(id);
  let h = 0;
  for (const c of db.all<{ id: string }>('SELECT id FROM ai_library_folders WHERE parent_id = ?', id)) h = Math.max(h, 1 + heightOf(db, c.id, seen));
  return h;
}

function assertFreeName(db: Database, userId: string, parentId: string | null, name: string, except?: string) {
  const siblings = db.all<{ id: string; name: string }>('SELECT id, name FROM ai_library_folders WHERE user_id = ? AND parent_id IS ?', userId, parentId);
  if (siblings.some((s) => s.id !== except && sameName(s.name, name))) throw badRequest('Hier gibt es schon einen Ordner mit diesem Namen');
}

export function createLibraryFolder(db: Database, userId: string, name: string, parentId: string | null = null): AiLibraryFolder {
  if ((db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_library_folders WHERE user_id = ?', userId)?.n ?? 0) >= AI_LIBRARY_FOLDERS_MAX) throw badRequest('Zu viele Ordner');
  if (parentId) own(db, userId, parentId);
  if (depthOf(db, parentId) + 1 > AI_LIBRARY_FOLDER_DEPTH) throw badRequest('Ordner zu tief verschachtelt');
  assertFreeName(db, userId, parentId, name);
  const id = newId();
  db.run('INSERT INTO ai_library_folders (id, user_id, parent_id, name, created_at) VALUES (?, ?, ?, ?, ?)', id, userId, parentId, name, now());
  return libraryFolders(db, userId).find((f) => f.id === id)!;
}

/** Renames and/or moves a folder (never into itself or below itself, never deeper than the limit). */
export function updateLibraryFolder(db: Database, userId: string, id: string, patch: { name?: string; parentId?: string | null }): AiLibraryFolder {
  const r = own(db, userId, id);
  const parent = patch.parentId === undefined ? r.parent_id : patch.parentId;
  if (parent) {
    own(db, userId, parent);
    for (let cur: string | null = parent, guard = 0; cur && guard < 100; guard++) {
      if (cur === id) throw badRequest('Ein Ordner kann nicht in sich selbst liegen');
      cur = db.get<{ parent_id: string | null }>('SELECT parent_id FROM ai_library_folders WHERE id = ?', cur)?.parent_id ?? null;
    }
  }
  if (depthOf(db, parent) + 1 + heightOf(db, id) > AI_LIBRARY_FOLDER_DEPTH) throw badRequest('Ordner zu tief verschachtelt');
  const name = patch.name ?? r.name;
  if (name !== r.name || parent !== r.parent_id) assertFreeName(db, userId, parent, name, id);
  db.run('UPDATE ai_library_folders SET name = ?, parent_id = ? WHERE id = ?', name, parent, id);
  return libraryFolders(db, userId).find((f) => f.id === id)!;
}

/** Deletes a folder: its files and subfolders go one level up (nothing is deleted with it). */
export function deleteLibraryFolder(db: Database, userId: string, id: string) {
  const r = own(db, userId, id);
  db.transaction(() => {
    db.run('UPDATE ai_library SET folder_id = ? WHERE folder_id = ?', r.parent_id, id);
    // A subfolder whose name the parent level already has gets a number.
    for (const c of db.all<{ id: string; name: string }>('SELECT id, name FROM ai_library_folders WHERE parent_id = ?', id)) {
      let name = c.name;
      for (let i = 2; db.all<{ id: string; name: string }>('SELECT id, name FROM ai_library_folders WHERE user_id = ? AND parent_id IS ? AND id != ?', userId, r.parent_id, id).some((s) => sameName(s.name, name)); i++) name = `${c.name} (${i})`;
      db.run('UPDATE ai_library_folders SET parent_id = ?, name = ? WHERE id = ?', r.parent_id, name, c.id);
    }
    db.run('DELETE FROM ai_library_folders WHERE id = ?', id);
  });
}

/** Moves own library files into a folder (null: the root); returns how many moved. Others' ids are skipped. */
export function moveLibraryFiles(db: Database, userId: string, ids: string[], folderId: string | null): number {
  if (folderId) own(db, userId, folderId);
  let n = 0;
  db.transaction(() => {
    for (const id of new Set(ids)) n += Number(db.run('UPDATE ai_library SET folder_id = ? WHERE file_id = ? AND file_id IN (SELECT id FROM ai_files WHERE user_id = ?)', folderId, id, userId).changes);
  });
  return n;
}

/**
 * The library folder for a chat folder of this user (made on first need): the linked one while it exists, else a root
 * folder of that name not linked to another chat folder, else a new one ("Name (2)" when the name is taken).
 */
export function libraryFolderForAiFolder(db: Database, userId: string, aiFolderId: string, aiFolderName: string): string | null {
  const linked = db.get<{ id: string }>(
    'SELECT f.id FROM ai_library_folder_links k JOIN ai_library_folders f ON f.id = k.library_folder_id AND f.user_id = k.user_id WHERE k.user_id = ? AND k.ai_folder_id = ?',
    userId,
    aiFolderId,
  );
  if (linked) return linked.id;
  const base = (aiFolderName.trim() || 'Ordner').slice(0, 100);
  const roots = db.all<{ id: string; name: string; linked: number }>(
    'SELECT f.id, f.name, (SELECT COUNT(*) FROM ai_library_folder_links k WHERE k.library_folder_id = f.id) AS linked FROM ai_library_folders f WHERE f.user_id = ? AND f.parent_id IS NULL',
    userId,
  );
  let id = roots.find((r) => !r.linked && sameName(r.name, base))?.id;
  if (!id) {
    if ((db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_library_folders WHERE user_id = ?', userId)?.n ?? 0) >= AI_LIBRARY_FOLDERS_MAX) return null;
    let name = base;
    for (let i = 2; roots.some((r) => sameName(r.name, name)); i++) name = `${base} (${i})`.slice(0, 100);
    id = newId();
    db.run('INSERT INTO ai_library_folders (id, user_id, parent_id, name, created_at) VALUES (?, ?, NULL, ?, ?)', id, userId, name, now());
  }
  db.run(
    'INSERT INTO ai_library_folder_links (user_id, ai_folder_id, library_folder_id) VALUES (?, ?, ?) ON CONFLICT(user_id, ai_folder_id) DO UPDATE SET library_folder_id = excluded.library_folder_id',
    userId,
    aiFolderId,
    id,
  );
  return id;
}

/** The library folder of a chat folder whose setting files there; null: the root (setting off, folder gone). */
export function libraryFolderOfAiFolder(db: Database, userId: string, aiFolderId: string | null | undefined): string | null {
  if (!aiFolderId) return null;
  const f = db.get<{ name: string; settings_json: string | null }>('SELECT name, settings_json FROM ai_folders WHERE id = ?', aiFolderId);
  if (!f || parseJson<AiFolderSettings>(f.settings_json, {}).files !== 'folder') return null;
  return libraryFolderForAiFolder(db, userId, aiFolderId, f.name);
}

/** The library folder for a new file of this chat (its folder's setting, see above); null: the root. */
export function libraryFolderForChat(db: Database, chatId: string | null | undefined): string | null {
  if (!chatId) return null;
  const c = db.get<{ user_id: string; folder_id: string | null }>('SELECT user_id, folder_id FROM ai_chats WHERE id = ?', chatId);
  return c ? libraryFolderOfAiFolder(db, c.user_id, c.folder_id) : null;
}
