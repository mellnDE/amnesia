// Who wrote the instructions of an AI folder, and the consent for reading tools in shared folders (2.25, S-181).
//
// A folder's instructions are a system prompt in every chat in it and run with the tools of the one who asks. In a
// shared folder someone else (an editor, or the owner for the members) can thus steer the asker's AI: read the
// asker's private notes or files and write them into an answer every member reads (prompt injection, R3-BV04).
// Decision of the user ("Kennzeichnen + Freigabe"):
//   1. The author of the instructions (and of the last knowledge added) is stored and shown.
//   2. In a chat of a shared folder whose instructions or knowledge come from someone else, tools that read the asker's
//      own data (notes, the library "Dateien", MCP servers; the vault search before the answer) ask once per chat. The
//      consent is bound to the folder's version: anyone changing instructions or knowledge afterwards voids it.
//   3. A run without the user cannot ask: such tools are turned down there.
import type { AiForeignFolder, UserSummary } from '@vault/shared';
import { now, type Database } from '../../db.js';
import { toSummary } from '../users.js';
import type { ToolEntry } from './tools.js';

/** The stored authorship of a folder (rows missing for folders made before 2.25 count as the owner's). */
export interface FolderAuthors {
  folderId: string;
  ownerId: string;
  promptBy: string;
  promptAt: string;
  knowledgeBy: string;
  knowledgeAt: string;
  version: number;
}

/** A folder seen as "someone else's instructions" by one asker: whose, and the version the consent binds to. */
export interface ForeignFolder {
  folderId: string;
  folderName: string;
  authorId: string;
  at: string;
  version: number;
  /** What comes from someone else: the instructions, the knowledge, or both. */
  what: 'instructions' | 'knowledge' | 'both';
}

export function folderAuthors(db: Database, folderId: string): FolderAuthors | null {
  const r = db.get<{ user_id: string; created_at: string; prompt_by: string | null; prompt_at: string | null; knowledge_by: string | null; knowledge_at: string | null; version: number | null }>(
    'SELECT f.user_id, f.created_at, a.prompt_by, a.prompt_at, a.knowledge_by, a.knowledge_at, a.version FROM ai_folders f LEFT JOIN ai_folder_authors a ON a.folder_id = f.id WHERE f.id = ?',
    folderId,
  );
  if (!r) return null;
  return {
    folderId,
    ownerId: r.user_id,
    promptBy: r.prompt_by ?? r.user_id,
    promptAt: r.prompt_at ?? r.created_at,
    knowledgeBy: r.knowledge_by ?? r.user_id,
    knowledgeAt: r.knowledge_at ?? r.created_at,
    version: r.version ?? 0,
  };
}

/** Records who changed the folder's instructions (any change, also emptying them) and moves its version on. */
export function touchFolderPrompt(db: Database, folderId: string, userId: string) {
  touch(db, folderId, userId, 'prompt');
}

/** Records who added to the folder's knowledge and moves its version on (removing adds nothing foreign). */
export function touchFolderKnowledge(db: Database, folderId: string, userId: string) {
  touch(db, folderId, userId, 'knowledge');
}

function touch(db: Database, folderId: string, userId: string, part: 'prompt' | 'knowledge') {
  const at = now();
  db.run(
    `INSERT INTO ai_folder_authors (folder_id, prompt_by, prompt_at, knowledge_by, knowledge_at, version)
       SELECT f.id, f.user_id, f.created_at, f.user_id, f.created_at, 0 FROM ai_folders f WHERE f.id = ?
       ON CONFLICT(folder_id) DO NOTHING`,
    folderId,
  );
  db.run(`UPDATE ai_folder_authors SET ${part}_by = ?, ${part}_at = ?, version = version + 1 WHERE folder_id = ?`, userId, at, folderId);
}

/** A user as the DTOs show them; null when the account is gone. */
export function userSummaryOf(db: Database, userId: string): UserSummary | null {
  const u = db.get<{ id: string; username: string; display_name: string; avatar_version: number }>('SELECT id, username, display_name, avatar_version FROM users WHERE id = ?', userId);
  return u ? toSummary(u) : null;
}

/**
 * The folder of a chat as "someone else's" for the one asking (null: no folder, not shared, or all of it the asker's
 * own): shared (the asker is a member, or the owner shared it) and its non-empty instructions, or its knowledge, last
 * changed by someone else. Checked at every call, without a cache.
 */
export function foreignFolderOf(db: Database, userId: string, folderId: string | null | undefined): ForeignFolder | null {
  if (!folderId) return null;
  const f = db.get<{ user_id: string; name: string; settings_json: string | null; shared: number; knows: number }>(
    `SELECT f.user_id, f.name, f.settings_json,
            EXISTS (SELECT 1 FROM ai_folder_shares s WHERE s.folder_id = f.id) AS shared,
            EXISTS (SELECT 1 FROM ai_folder_knowledge k WHERE k.folder_id = f.id) AS knows
       FROM ai_folders f WHERE f.id = ?`,
    folderId,
  );
  if (!f) return null;
  // Own folder shared with nobody: nobody else reads its chats – nothing can leave through them.
  if (f.user_id === userId && !f.shared) return null;
  const a = folderAuthors(db, folderId)!;
  let prompt = '';
  try {
    prompt = String((JSON.parse(f.settings_json ?? '{}') as { systemPrompt?: unknown }).systemPrompt ?? '');
  } catch {
    prompt = '';
  }
  const fromPrompt = !!prompt.trim() && a.promptBy !== userId;
  const fromKnowledge = !!f.knows && a.knowledgeBy !== userId;
  if (!fromPrompt && !fromKnowledge) return null;
  const byPrompt = fromPrompt && (!fromKnowledge || a.promptAt >= a.knowledgeAt);
  return {
    folderId,
    folderName: f.name,
    authorId: byPrompt ? a.promptBy : a.knowledgeBy,
    at: byPrompt ? a.promptAt : a.knowledgeAt,
    version: a.version,
    what: fromPrompt && fromKnowledge ? 'both' : fromPrompt ? 'instructions' : 'knowledge',
  };
}

/** The consent of the chat's owner for this folder version ("Für diesen Chat erlauben" on the card). */
export function hasFolderConsent(db: Database, chatId: string, f: Pick<ForeignFolder, 'folderId' | 'version'>): boolean {
  return !!db.get('SELECT 1 FROM ai_chat_folder_consent WHERE chat_id = ? AND folder_id = ? AND version = ?', chatId, f.folderId, f.version);
}

export function grantFolderConsent(db: Database, chatId: string, f: Pick<ForeignFolder, 'folderId' | 'version'>) {
  db.run(
    'INSERT INTO ai_chat_folder_consent (chat_id, folder_id, version, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET folder_id = excluded.folder_id, version = excluded.version, created_at = excluded.created_at',
    chatId,
    f.folderId,
    f.version,
    now(),
  );
}

/**
 * Tools that read the asker's own data without asking: the note tools that only read, the library "Dateien", MCP
 * tools running without a question or marked as only reading. Writing tools ask anyway (their card stays as it is).
 */
export function readsPrivateData(entry: Pick<ToolEntry, 'source' | 'approval' | 'readOnly'>): boolean {
  const own = entry.source === 'vault' || entry.source === 'files' || entry.source.startsWith('mcp:');
  return own && (entry.approval === 'auto' || !!entry.readOnly);
}

/** The DTO for the chat (owner only): whose instructions apply, and whether the chat allowed reading already. */
export function foreignFolderDto(db: Database, f: ForeignFolder, chatId: string): AiForeignFolder {
  return { folderId: f.folderId, folderName: f.folderName, by: userSummaryOf(db, f.authorId), at: f.at, what: f.what, consent: hasFolderConsent(db, chatId, f) };
}
