// The file library of the AI mode (2.23, page "Dateien"): the user's files with `library = 1` – uploads, pictures of
// the AI, files shown under answers, files of folders' knowledge – with the chats they are used in. Lifecycle (chat
// deleted, sweep, reuse) lives in chat-store, ai-service and file-store; this lists, renames, sizes and zips.
import fs from 'node:fs';
import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import {
  AI_LIBRARY_CHATS_SHOWN,
  AI_LIBRARY_TYPES,
  libraryType,
  type AiLibraryChatRef,
  type AiLibraryFile,
  type AiLibraryPage,
  type AiLibraryQuery,
  type AiLibraryType,
  type AiLibraryUsage,
  type AiAttachment,
  planlessName,
} from '@vault/shared';
import type { Database } from '../../db.js';
import { badRequest, notFound } from '../../errors.js';
import { parseJson } from './ai-util.js';
import type { AiFiles } from './file-store.js';

/** Files looked at for one listing (filters and order need all of them; a homelab library stays far below). */
const SCAN_MAX = 20_000;
const PAGE = 60;
/** Bytes of one ZIP download. */
export const LIBRARY_ZIP_MAX = 300 * 1024 * 1024;

interface Row {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: AiAttachment['kind'];
  origin: string;
  created_at: string;
  prompt: string | null;
  width: number | null;
  height: number | null;
  model_name: string | null;
  folder_id: string | null;
}

const ROWS = `SELECT f.id, f.name, f.mime, f.size, f.kind, l.origin, f.created_at, i.prompt, i.width, i.height, i.model_name, l.folder_id
  FROM ai_files f JOIN ai_library l ON l.file_id = f.id LEFT JOIN ai_images i ON i.file_id = f.id
  WHERE f.user_id = ?`;

const sourceOf = (r: Row) => (r.origin === 'ai' || r.prompt !== null ? 'ai' : 'uploaded');

function dto(r: Row, type: AiLibraryType, used: AiLibraryChatRef[], folders: AiLibraryChatRef[]): AiLibraryFile {
  return {
    id: r.id,
    name: r.name,
    mime: r.mime,
    size: r.size,
    kind: r.kind,
    type,
    source: sourceOf(r),
    createdAt: r.created_at,
    chats: used.slice(0, AI_LIBRARY_CHATS_SHOWN),
    chatCount: used.length,
    folders,
    folderId: r.folder_id ?? null,
    ...(r.prompt !== null ? { image: { prompt: r.prompt, width: r.width ?? 0, height: r.height ?? 0, modelName: planlessName(r.model_name ?? '') } } : {}),
  };
}

/** Resolves when `out` can take more – or was closed (a cancelled download ends the packing). */
const drained = (out: PassThrough) =>
  new Promise<void>((resolve) => {
    const done = () => {
      out.off('drain', done);
      out.off('close', done);
      resolve();
    };
    out.on('drain', done);
    out.on('close', done);
  });

/** Users whose ZIP is being packed (one at a time each, F1-04). */
const zipping = new Set<string>();

/** Formats packed as they are (deflating them again gains nothing). */
const STORED = /^\.(png|jpe?g|webp|gif|avif|heic|zip|gz|tgz|bz2|xz|7z|rar|docx|xlsx|pptx|odt|ods|odp|pdf|mp3|m4a|ogg|opus|mp4|mov|webm|woff2?)$/i;

/**
 * A safe file name inside a ZIP (F1-07): no folders, no "." or "..", none of the characters Windows refuses, no
 * reserved device names.
 */
export function zipEntryName(name: string): string {
  let n = name.replace(/[\u0000-\u001f/\\:*?"<>|]/g, '_').trim().replace(/[. ]+$/, '');
  if (!n || n === '.' || n === '..') n = 'datei';
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = `_${n}`;
  return n.slice(0, 200);
}

export class AiLibrary {
  constructor(private d: { db: Database; files: AiFiles }) {}

  list(userId: string, q: AiLibraryQuery): AiLibraryPage {
    const rows = this.d.db.all<Row>(`${ROWS} ORDER BY f.created_at DESC, f.id DESC LIMIT ?`, userId, SCAN_MAX);
    const needle = q.q?.trim().toLocaleLowerCase('de');
    const typed = rows.map((r) => ({ r, type: libraryType(r.name, r.mime, r.kind) }));
    // 2.32 (D): one folder's files ('root': in none); without `folder` every file (search over all folders).
    const inFolder = (r: Row) => q.folder === undefined || (q.folder === 'root' ? !r.folder_id : r.folder_id === q.folder);
    const matching = typed.filter(({ r }) => inFolder(r) && (!q.source || sourceOf(r) === q.source) && (!needle || r.name.toLocaleLowerCase('de').includes(needle) || !!r.prompt?.toLocaleLowerCase('de').includes(needle)));
    const counts = Object.fromEntries([['all', matching.length], ...AI_LIBRARY_TYPES.map((t) => [t, 0])]) as Record<AiLibraryType | 'all', number>;
    for (const m of matching) counts[m.type]++;
    const shown = q.type ? matching.filter((m) => m.type === q.type) : matching;
    const sort = q.sort ?? 'new';
    if (sort === 'old') shown.reverse();
    else if (sort === 'name') shown.sort((a, b) => a.r.name.localeCompare(b.r.name, 'de', { numeric: true, sensitivity: 'base' }) || (a.r.id < b.r.id ? -1 : 1));
    else if (sort === 'size') shown.sort((a, b) => b.r.size - a.r.size || (a.r.id < b.r.id ? -1 : 1));
    const from = Number(q.cursor ?? 0);
    const limit = q.limit ?? PAGE;
    const page = shown.slice(from, from + limit);
    const ids = page.map((p) => p.r.id);
    const chats = this.chatsOf(userId, ids);
    const folders = this.foldersOf(userId, ids);
    const files = page.map(({ r, type }) => dto(r, type, chats.get(r.id) ?? [], folders.get(r.id) ?? []));
    return { files, next: from + limit < shown.length ? String(from + limit) : null, counts };
  }

  /** Chats (not temporary) the files are used in, newest use first. */
  private chatsOf(userId: string, ids: string[]): Map<string, AiLibraryChatRef[]> {
    const out = new Map<string, AiLibraryChatRef[]>();
    if (!ids.length) return out;
    const rows = this.d.db.all<{ file_id: string; id: string; title: string }>(
      `SELECT u.file_id, c.id, c.title FROM ai_file_uses u JOIN ai_chats c ON c.id = u.chat_id
        WHERE u.file_id IN (${ids.map(() => '?').join(',')}) AND c.user_id = ? AND c.temporary = 0 ORDER BY u.created_at DESC`,
      ...ids,
      userId,
    );
    for (const r of rows) out.set(r.file_id, [...(out.get(r.file_id) ?? []), { id: r.id, title: r.title }]);
    return out;
  }

  private foldersOf(userId: string, ids: string[]): Map<string, AiLibraryChatRef[]> {
    const out = new Map<string, AiLibraryChatRef[]>();
    if (!ids.length) return out;
    const rows = this.d.db.all<{ file_id: string; id: string; name: string }>(
      `SELECT DISTINCT k.file_id, fo.id, fo.name FROM ai_folder_knowledge k JOIN ai_folders fo ON fo.id = k.folder_id
        WHERE k.file_id IN (${ids.map(() => '?').join(',')}) AND fo.user_id = ?`,
      ...ids,
      userId,
    );
    for (const r of rows) out.set(r.file_id, [...(out.get(r.file_id) ?? []), { id: r.id, title: r.name }]);
    return out;
  }

  /** The chats and folders that lose these files when they are deleted (the delete confirmation). */
  uses(userId: string, ids: string[]): { chats: AiLibraryChatRef[]; chatCount: number; folders: AiLibraryChatRef[] } {
    const own = this.own(userId, ids);
    const chats = new Map<string, AiLibraryChatRef>();
    for (const list of this.chatsOf(userId, own).values()) for (const c of list) chats.set(c.id, c);
    const folders = new Map<string, AiLibraryChatRef>();
    for (const list of this.foldersOf(userId, own).values()) for (const f of list) folders.set(f.id, f);
    const all = [...chats.values()];
    return { chats: all.slice(0, 50), chatCount: all.length, folders: [...folders.values()] };
  }

  /** What the library takes (AiFiles.libraryBytes), with the admin's limit when one is set. */
  usage(userId: string): AiLibraryUsage {
    const limit = this.d.files.libraryLimit(userId);
    return { ...this.d.files.libraryBytes(userId), ...(limit > 0 ? { limit } : {}) };
  }

  /** Renames a file (also in the messages that carry it); a name without extension keeps the old one. */
  rename(userId: string, id: string, name: string): AiLibraryFile {
    const f = this.d.db.get<{ id: string; name: string }>('SELECT id, name FROM ai_files WHERE id = ? AND user_id = ? AND id IN (SELECT file_id FROM ai_library)', id, userId);
    if (!f) throw notFound('Datei nicht gefunden');
    let clean = path.basename(name.replace(/\\/g, '/')).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
    if (!clean || clean === '.' || clean === '..') throw badRequest('Ungültiger Name');
    const ext = path.extname(f.name);
    if (ext && !path.extname(clean)) clean = `${clean}${ext}`.slice(0, 200);
    this.d.db.transaction(() => {
      this.d.db.run('UPDATE ai_files SET name = ? WHERE id = ?', clean, id);
      const like = `%${id.replace(/[\\%_]/g, (x) => '\\' + x)}%`;
      for (const m of this.d.db.all<{ id: string; attachments_json: string }>("SELECT m.id, m.attachments_json FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE c.user_id = ? AND m.attachments_json LIKE ? ESCAPE '\\'", userId, like)) {
        const list = parseJson<AiAttachment[]>(m.attachments_json, []);
        if (list.some((a) => a.id === id)) this.d.db.run('UPDATE ai_messages SET attachments_json = ? WHERE id = ?', JSON.stringify(list.map((a) => (a.id === id ? { ...a, name: clean } : a))), m.id);
      }
    });
    // A cached preview and thumbnail were made for the old name (its format follows the extension).
    fs.rmSync(path.join(this.d.files.dir, `${id}.preview.json`), { force: true });
    fs.rmSync(path.join(this.d.files.dir, `${id}.thumb.webp`), { force: true });
    this.d.files.noteDerived(id);
    return this.get(userId, id);
  }

  /** One file of the library. */
  get(userId: string, id: string): AiLibraryFile {
    const r = this.d.db.get<Row>(`${ROWS} AND f.id = ?`, userId, id);
    if (!r) throw notFound('Datei nicht gefunden');
    return dto(r, libraryType(r.name, r.mime, r.kind), this.chatsOf(userId, [id]).get(id) ?? [], this.foldersOf(userId, [id]).get(id) ?? []);
  }

  /**
   * Several files as one ZIP (original bytes; equal names numbered), streamed (2.24, F1-04): files are read one after
   * the other in pieces and packed as they go – already compressed formats stored, others deflated – so neither the
   * archive nor all files sit in memory and the event loop gets its turn between pieces. One ZIP per user at a time.
   */
  zip(userId: string, ids: string[]): Readable {
    const own = this.own(userId, ids);
    if (!own.length) throw notFound('Datei nicht gefunden');
    const total = own.reduce((n, id) => n + this.d.files.fileSize(userId, id), 0);
    if (total > LIBRARY_ZIP_MAX) throw badRequest('Die Auswahl ist zu groß für ein ZIP');
    if (zipping.has(userId)) throw badRequest('Es wird schon ein ZIP für dich gepackt – bitte warten, bis es fertig ist');
    zipping.add(userId);
    const out = new PassThrough();
    const zip = new Zip((err, chunk, final) => {
      if (err) return void out.destroy(err);
      out.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      if (final) out.end();
    });
    const names = new Set<string>();
    const pack = async () => {
      for (const id of own) {
        const src = this.d.files.fileSource(userId, id);
        if (!src) continue;
        const clean = zipEntryName(src.name);
        const ext = path.extname(clean);
        let name = clean;
        for (let i = 2; names.has(name.toLowerCase()); i++) name = `${path.basename(clean, ext)} (${i})${ext}`;
        names.add(name.toLowerCase());
        const entry = STORED.test(ext) ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 });
        zip.add(entry);
        if (src.path) {
          for await (const piece of fs.createReadStream(src.path, { highWaterMark: 256 * 1024 }) as AsyncIterable<Buffer>) {
            if (out.destroyed) return;
            entry.push(piece);
            if (out.writableNeedDrain) await drained(out);
            else await new Promise<void>((r) => setImmediate(r));
          }
          entry.push(new Uint8Array(0), true);
        } else entry.push(Buffer.from(src.text ?? '', 'utf8'), true);
      }
      zip.end();
    };
    pack()
      .catch((e) => out.destroy(e instanceof Error ? e : new Error('zip')))
      .finally(() => zipping.delete(userId));
    out.on('close', () => zipping.delete(userId));
    return out;
  }

  /** The ids among these that are the user's library files. */
  private own(userId: string, ids: string[]): string[] {
    return [...new Set(ids)].filter((id) => this.d.db.get('SELECT 1 FROM ai_files WHERE id = ? AND user_id = ? AND id IN (SELECT file_id FROM ai_library)', id, userId));
  }
}
