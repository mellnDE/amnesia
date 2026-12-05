// Attachments of the AI chats: uploads (pictures as WebP, text and PDFs as extracted text), web pages, files made by
// tools. Bytes lie in DATA_DIR/ai-files, rows in `ai_files`.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { libraryFits, previewFormat, type AiAttachment, type AiFilePreview, type AiServerSettings, type UserDTO } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, notFound } from '../../errors.js';
import { sniffImageType } from '../avatars.js';
import { newId } from '../users.js';
import { parseJson } from './ai-util.js';
import { fetchPublic, pageText, WebError } from './web.js';
import { buildPreview, cachedPreview, FilePreviews, previewToText, runPreviewJob } from './file-preview.js';
import { GroupPolicies } from '../group-policies.js';
import { libraryFolderForChat } from './library-folders.js';

const IMAGE_MAX_SIDE = 2048;
/** Text taken from one attached file (characters). */
const TEXT_LIMIT = 200_000;
const TEXT_TYPES = /\.(txt|md|markdown|csv|tsv|json|jsonl|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1|sql|ya?ml|toml|ini|cfg|conf|env|log|tex|bib|rst|adoc|org|vue|svelte|lua|r|dart|scala|ex|exs|erl|hs|clj|pl|bat|dockerfile|gradle|properties)$/i;
/** Attachments whose bytes lie in DATA_DIR/ai-files (pictures, files made by tools); text lives in the database. */
const ON_DISK = new Set(['image', 'file']);
/** Largest file a tool may attach to an answer. */
const TOOL_FILE_MAX = 20 * 1024 * 1024;
/** Files one tool call may attach to an answer. */
export const TOOL_FILES_MAX = 20;

/** A file's name once its picture is stored as WebP: the extension changes ("chart.png" → "chart.webp"). */
export function webpName(name: string): string {
  const ext = path.extname(name);
  return `${((ext ? name.slice(0, -ext.length) : name) || 'bild').slice(0, 195)}.webp`;
}
/**
 * Uploads not sent yet (2.24, F1-03): at most this many files and bytes per user (they wait 24 h for the sweep and
 * count against the library's limit until then).
 */
export const UNSENT_MAX = { files: 100, bytes: 500 * 1024 * 1024 };
/** SQL: the user's uploads not sent yet (no chat, not in the library, no picture of the gallery, no folder's knowledge). */
const UNSENT = `user_id = ? AND chat_id IS NULL AND id NOT IN (SELECT file_id FROM ai_library) AND id NOT IN (SELECT file_id FROM ai_images) AND id NOT IN (SELECT file_id FROM ai_folder_knowledge WHERE file_id IS NOT NULL)`;
/** Rows whose bytes are removed at once; more are removed in the background (F1-09). */
const REMOVE_SYNC_MAX = 10;
const OUTPUT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  html: 'text/html',
  svg: 'image/svg+xml',
  xml: 'application/xml',
  zip: 'application/zip',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

/** Word, Excel and PowerPoint (2.24): accepted without the sandbox, as their text is read on the server. */
const OFFICE = /\.(docx|xlsx|pptx)$/i;
const isOffice = (name: string, data: Buffer) => OFFICE.test(name) && data.subarray(0, 4).toString('binary') === 'PK\x03\x04';

function sniffGif(buf: Buffer) {
  return buf.length >= 6 && (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a');
}

/** A picture re-encoded as WebP: turned upright, at most IMAGE_MAX_SIDE px. Rejects what sharp cannot read. */
const toWebp = (data: Buffer) => sharp(data, { limitInputPixels: 50_000_000 }).rotate().resize(IMAGE_MAX_SIDE, IMAGE_MAX_SIDE, { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();

export interface FileStoreDeps {
  db: Database;
  /** DATA_DIR/ai-files */
  dir: string;
  settings: () => AiServerSettings;
  /** Code can run (other files are kept for `run_code`). */
  codeUsable: () => boolean;
  /** 2.32 (E): the user's library grew (the quota notice checks whether it is nearly full). */
  libraryGrew?: (userId: string) => void;
}

export class AiFiles {
  readonly dir: string;
  private db: Database;

  constructor(private d: FileStoreDeps) {
    this.dir = d.dir;
    this.db = d.db;
  }

  /**
   * Stores an attachment: images re-encoded (WebP, max 2048 px), text files and PDFs as extracted text. `library`
   * (2.23, "Hochladen" on the page "Dateien"): straight into the library, without a chat; other uploads join it when
   * they are sent.
   */
  async upload(user: UserDTO, name: string, data: Buffer, opts: { library?: boolean; temporary?: boolean } = {}): Promise<AiAttachment> {
    const s = this.d.settings();
    if (!s.files.enabled) throw badRequest('Datei-Anhänge sind deaktiviert');
    if (!data.length) throw badRequest('Leere Datei');
    if (data.length > s.files.maxSizeMb * 1024 * 1024) throw badRequest(`Datei ist zu groß (max. ${s.files.maxSizeMb} MB)`);
    // Uploads not sent yet are bounded (F1-03); they count against the library's limit as well.
    const unsent = this.unsent(user.id);
    if (!opts.library && (unsent.files >= UNSENT_MAX.files || unsent.bytes + data.length > UNSENT_MAX.bytes))
      throw badRequest('Zu viele nicht gesendete Anhänge. Sende oder entferne zuerst einige.');
    // The admin's space per user (2.23): an upload may join the library (sent, or uploaded there). Not for a
    // temporary chat (F1-12) – should it be sent elsewhere after all, `send` checks the limit.
    if (!opts.temporary || opts.library) {
      const full = this.libraryFull(user.id, data.length + unsent.bytes, unsent.bytes);
      if (full) throw badRequest(full);
    }
    // "." and ".." are no names (F1-07: saving into a vault, ZIP entries).
    const base = path.basename(name).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200);
    const clean = base && base !== '.' && base !== '..' ? base : 'Datei';
    const id = newId();
    const isImage = !!sniffImageType(data) || sniffGif(data);
    let kind: 'image' | 'text' | 'file';
    let mime: string;
    let text: string | null = null;
    let size = data.length;
    if (isImage) {
      if (!s.images) throw badRequest('Bilder sind deaktiviert');
      let out: Buffer;
      try {
        out = await toWebp(data);
      } catch {
        throw badRequest('Bild konnte nicht gelesen werden');
      }
      this.write(id, out);
      kind = 'image';
      mime = 'image/webp';
      size = out.length;
    } else if (data.subarray(0, 5).toString('ascii') === '%PDF-') {
      text = await pdfText(data);
      kind = 'text';
      mime = 'application/pdf';
      // A PDF without a text layer (scan, only graphics; F1-06): kept as a file without text – the preview shows it,
      // the model is told that it cannot read it. Vision models could get its pages as pictures later.
      if (!text) kind = 'file';
    } else if ((TEXT_TYPES.test(clean) || !data.subarray(0, 8000).includes(0)) && !data.toString('utf8').includes('\ufffd\ufffd\ufffd')) {
      text = data.toString('utf8');
      kind = 'text';
      mime = 'text/plain';
    } else if (this.d.codeUsable() || isOffice(clean, data)) {
      // Any other file (Excel, Word, archives …): only code reads it (run_code, under dateien/).
      kind = 'file';
      mime = OUTPUT_TYPES[path.extname(clean).slice(1).toLowerCase()] ?? 'application/octet-stream';
      // Word, Excel, PowerPoint (2.24): their text for `files_search`/`files_read` and – also without the sandbox – for
      // the question it is sent with (like a PDF's text); the model may still read the bytes by code.
      // The preview is made once here (in the worker, F1-01) and kept for the panel and thumbnail (F1-13).
      const read = await textOf(data, clean, mime, kind, this.previewsFor(), id);
      text = read ?? null;
      if (!text && !this.d.codeUsable()) {
        this.remove([{ id, kind }]);
        throw badRequest(read === undefined ? 'Die Datei konnte nicht rechtzeitig gelesen werden (zu groß oder zu komplex)' : 'Aus dieser Datei konnte kein Text gelesen werden');
      }
    } else throw badRequest('Dateityp wird nicht unterstützt (nur Text, Code, PDF, Office und Bilder)');
    // The original bytes stay for code runs (the text above is what the model reads).
    if (kind !== 'image') this.write(kind === 'file' ? id : `${id}.orig`, data);
    if (text !== null && text.length > TEXT_LIMIT) text = text.slice(0, TEXT_LIMIT) + '\n[… gekürzt]';
    this.db.run('INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)', id, user.id, clean, mime, size, kind, text, now());
    if (opts.library) toLibrary(this.db, id, 'upload');
    this.noteDerived(id);
    if (opts.library) this.d.libraryGrew?.(user.id);
    return { id, name: clean, mime, size, kind };
  }

  /** Uploads of the user not sent yet (F1-03). */
  unsent(userId: string): { files: number; bytes: number } {
    const r = this.db.get<{ n: number; bytes: number }>(`SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM ai_files WHERE ${UNSENT}`, userId);
    return { files: r?.n ?? 0, bytes: r?.bytes ?? 0 };
  }

  /** Previews of stored files (cache next to them, counted with `noteDerived`). */
  previewsFor(): FilePreviews {
    return (this.previews ??= new FilePreviews(this.dir, (id) => this.noteDerived(id)));
  }
  private previews: FilePreviews | null = null;

  /**
   * Remembers what the files made from a stored file take (cached preview, thumbnail; F1-08): `libraryBytes` sums
   * the database instead of looking at the disk for every file.
   */
  noteDerived(id: string) {
    let bytes = 0;
    for (const name of [`${id}.preview.json`, `${id}.thumb.webp`]) {
      try {
        bytes += fs.statSync(path.join(this.dir, name)).size;
      } catch {
        // not there
      }
    }
    try {
      if (bytes) this.db.run('INSERT INTO ai_file_derived (file_id, bytes) SELECT id, ? FROM ai_files WHERE id = ? ON CONFLICT(file_id) DO UPDATE SET bytes = excluded.bytes', bytes, id);
      else this.db.run('DELETE FROM ai_file_derived WHERE file_id = ?', id);
    } catch {
      // The row may be gone already.
    }
  }

  /** Stored size of the user's file (0 when it is not theirs). */
  fileSize(userId: string, id: string): number {
    return this.db.get<{ size: number }>('SELECT size FROM ai_files WHERE id = ? AND user_id = ?', id, userId)?.size ?? 0;
  }

  /** Where the bytes of the user's file are, for streaming (F1-04): a path on disk, or the text kept in the database. */
  fileSource(userId: string, id: string): { name: string; path?: string; text?: string } | null {
    const r = this.db.get<{ id: string; name: string; kind: string; text_content: string | null }>('SELECT id, name, kind, text_content FROM ai_files WHERE id = ? AND user_id = ?', id, userId);
    if (!r) return null;
    const file = path.join(this.dir, ON_DISK.has(r.kind) ? r.id : `${r.id}.orig`);
    if (fs.existsSync(file)) return { name: r.name, path: file };
    return !ON_DISK.has(r.kind) && r.text_content != null ? { name: r.name, text: r.text_content } : null;
  }

  /** Name, type and kind of the user's file without reading it (F1-10); 404 when it is not theirs. */
  fileMeta(userId: string, id: string): { name: string; mime: string; kind: string } {
    const r = this.db.get<{ name: string; mime: string; kind: string }>('SELECT name, mime, kind FROM ai_files WHERE id = ? AND user_id = ?', id, userId);
    if (!r) throw notFound('Datei nicht gefunden');
    return r;
  }

  /** A web page as an attachment (its text; PDFs as extracted text). */
  async attachUrl(user: UserDTO, url: string): Promise<AiAttachment> {
    const s = this.d.settings();
    if (!s.files.enabled) throw badRequest('Datei-Anhänge sind deaktiviert');
    let page;
    try {
      page = await fetchPublic(url, { maxBytes: s.files.maxSizeMb * 1024 * 1024, timeoutMs: 15_000 });
    } catch (e) {
      throw badRequest(e instanceof WebError ? e.message : 'Seite konnte nicht geladen werden');
    }
    let title = '';
    let text: string;
    if (page.contentType.includes('pdf') || page.body.subarray(0, 5).toString('ascii') === '%PDF-') {
      text = await pdfText(page.body);
      if (!text) throw badRequest('Aus diesem PDF konnte kein Text gelesen werden');
    } else {
      const r = pageText(page);
      if (!r || !r.text.trim()) throw badRequest('Diese Seite enthält keinen lesbaren Text');
      title = r.title;
      text = r.text;
    }
    if (text.length > TEXT_LIMIT) text = text.slice(0, TEXT_LIMIT) + '\n[… gekürzt]';
    const host = new URL(page.url).hostname.replace(/^www\./, '');
    const name = (title ? `${title} – ${host}` : `${host}${new URL(page.url).pathname}`).replace(/[\u0000-\u001f]/g, '').slice(0, 200);
    const content = `Webseite: ${page.url}\n${title ? `Titel: ${title}\n` : ''}\n${text}`;
    const id = newId();
    this.db.run(
      'INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)',
      id,
      user.id,
      name,
      'text/html',
      Buffer.byteLength(content),
      'text',
      content,
      now(),
    );
    return { id, name, mime: 'text/html', size: Buffer.byteLength(content), kind: 'text' };
  }

  /** Image bytes of an attachment (owner only). */
  fileData(userId: string, id: string): { data: Buffer; mime: string; name: string; kind: string } {
    const r = this.db.get('SELECT * FROM ai_files WHERE id = ? AND user_id = ?', id, userId);
    if (!r) throw notFound('Datei nicht gefunden');
    if (!ON_DISK.has(r.kind)) {
      // Text and PDF: the original upload where kept (2.14.0), else the extracted text.
      try {
        return { data: this.read(`${r.id}.orig`), mime: r.mime, name: r.name, kind: r.kind };
      } catch {
        if (r.text_content == null) throw notFound('Datei nicht gefunden');
        return { data: Buffer.from(r.text_content, 'utf8'), mime: 'text/plain; charset=utf-8', name: r.name, kind: r.kind };
      }
    }
    try {
      return { data: this.read(r.id), mime: r.mime, name: r.name, kind: r.kind };
    } catch {
      throw notFound('Datei nicht gefunden');
    }
  }

  /**
   * The text of one of the user's library files (2.24, `files_read`/`files_search`): `text_content`, or – for a file
   * stored without it (made by a tool, uploaded before 2.24) – extracted now and stored. Null for pictures and files
   * without readable text; undefined when the file is not the user's library file.
   */
  async libraryText(userId: string, id: string): Promise<string | null | undefined> {
    const r = this.db.get<{ id: string; name: string; mime: string; kind: string; text_content: string | null }>(
      'SELECT f.id, f.name, f.mime, f.kind, f.text_content FROM ai_files f JOIN ai_library l ON l.file_id = f.id WHERE f.id = ? AND f.user_id = ?',
      id,
      userId,
    );
    if (!r) return undefined;
    if (r.text_content != null) return r.text_content || null;
    if (r.kind === 'image' || !textFormat(r.name, r.mime, r.kind)) return null;
    // A preview cached already (also a timeout, kept for an hour: F1-13) needs no bytes.
    const hit = cachedPreview(this.dir, id);
    let text: string | null | undefined;
    if (hit) text = timedOut(hit) ? undefined : clip(previewToText(hit, TEXT_LIMIT));
    else {
      let data: Buffer;
      try {
        data = this.fileData(userId, id).data;
      } catch {
        return null;
      }
      text = await textOf(data, r.name, r.mime, r.kind, this.previewsFor(), id);
    }
    // '' marks "tried, nothing readable" (a timeout is tried again after an hour, the preview cache remembers it).
    if (text !== undefined) this.db.run('UPDATE ai_files SET text_content = ? WHERE id = ? AND user_id = ? AND text_content IS NULL', text ?? '', id, userId);
    return text ?? null;
  }

  /** Library files of the user still without text that `libraryText` can read (oldest work first: newest files). */
  pendingText(userId: string, max: number): string[] {
    return this.db
      .all<{ id: string; name: string; mime: string; kind: string }>(
        "SELECT f.id, f.name, f.mime, f.kind FROM ai_files f JOIN ai_library l ON l.file_id = f.id WHERE f.user_id = ? AND f.text_content IS NULL AND f.kind != 'image' ORDER BY f.created_at DESC LIMIT 200",
        userId,
      )
      // A file that ran out of time waits its hour (F1-13) and does not hold up the others.
      .filter((r) => textFormat(r.name, r.mime, r.kind) && !timedOut(cachedPreview(this.dir, r.id)))
      .slice(0, max)
      .map((r) => r.id);
  }

  /** Bytes of a stored file (`id` or `id.orig`); throws when it is gone. */
  read(name: string): Buffer {
    return fs.readFileSync(path.join(this.dir, name));
  }

  /** Stores bytes under `name` (`id` or `id.orig`). */
  write(name: string, data: Buffer) {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, name), data);
  }

  /** Size of a stored file. */
  size(name: string): number {
    return fs.statSync(path.join(this.dir, name)).size;
  }

  /**
   * Removes the bytes of these files (the rows are deleted by the caller): a few at once, many in the background
   * (F1-09; `settled()` waits for them).
   */
  remove(rows: Row[]) {
    const names = (r: Row) => [...(ON_DISK.has(r.kind) ? [r.id] : []), `${r.id}.orig`, `${r.id}.preview.json`, `${r.id}.thumb.webp`] as string[];
    if (rows.length <= REMOVE_SYNC_MAX) {
      for (const r of rows) for (const n of names(r)) fs.rmSync(path.join(this.dir, n), { force: true });
      return;
    }
    const all = rows.flatMap(names);
    const run = (async () => {
      for (let i = 0; i < all.length; i += 32) await Promise.all(all.slice(i, i + 32).map((n) => fs.promises.rm(path.join(this.dir, n), { force: true }).catch(() => undefined)));
    })();
    this.removing = this.removing.then(() => run);
  }
  private removing: Promise<void> = Promise.resolve();

  /** Resolves when bytes removed in the background are gone. */
  settled(): Promise<void> {
    return this.removing;
  }

  /**
   * Bytes on disk without a row (F1-05: a deleted user's files, anything left behind by a crash): removed when older
   * than `minAgeMs` (a file is written a moment before its row). Returns how many files went.
   */
  async sweepOrphans(minAgeMs = 86_400_000): Promise<number> {
    let names: string[];
    try {
      names = await fs.promises.readdir(this.dir);
    } catch {
      return 0;
    }
    const before = Date.now() - minAgeMs;
    let removed = 0;
    for (const name of names) {
      const id = name.split('.')[0];
      if (!/^[\w-]{1,64}$/.test(id) || this.db.get('SELECT 1 FROM ai_files WHERE id = ?', id)) continue;
      const file = path.join(this.dir, name);
      try {
        const st = await fs.promises.stat(file);
        if (!st.isFile() || st.mtimeMs > before) continue;
        await fs.promises.rm(file, { force: true });
        removed++;
      } catch {
        // gone meanwhile
      }
    }
    return removed;
  }

  /**
   * What the user's library takes (2.23): the stored bytes (`size`: picture, file or kept original) plus the files made
   * from them (cached previews and thumbnails, `ai_file_derived`) – one SUM (2.24, F1-08: no stat per file).
   */
  libraryBytes(userId: string): { bytes: number; count: number } {
    const r = this.db.get<{ n: number; bytes: number }>(
      'SELECT COUNT(*) AS n, COALESCE(SUM(f.size + COALESCE(d.bytes, 0)), 0) AS bytes FROM ai_files f JOIN ai_library l ON l.file_id = f.id LEFT JOIN ai_file_derived d ON d.file_id = f.id WHERE f.user_id = ?',
      userId,
    );
    return { bytes: r?.bytes ?? 0, count: r?.n ?? 0 };
  }

  /**
   * The limit of the user's library in bytes; 0 = none. 2.23: the admin's `files.libraryMaxMb`; 2.25: a personal value
   * goes first (also a smaller one), else the largest of the user's groups (GroupPolicies.quota).
   */
  libraryLimit(userId: string): number {
    return this.libraryLimitMb(userId) * 1024 * 1024;
  }

  private libraryLimitMb(userId: string): number {
    return GroupPolicies.for(this.db).quota(userId, this.d.settings().files.libraryMaxMb ?? 0).mb;
  }

  /** Why `adding` more bytes do not fit the user's library (null: they fit, or there is no limit). */
  libraryFull(userId: string, adding: number, pending = 0): string | null {
    const limitMb = this.libraryLimitMb(userId);
    if (!limitMb) return null;
    const used = this.libraryBytes(userId).bytes;
    if (libraryFits(used, adding, limitMb)) return null;
    // Attachments not sent yet count too (F1-03); without saying so the message read "0 MB of 1 MB" (R3-F04).
    if (pending > 0)
      return `Der Speicherplatz für deine Dateien reicht nicht (${formatMb(used)} von ${formatMb(limitMb * 1024 * 1024)} belegt, dazu ${formatMb(pending)} in noch nicht gesendeten Anhängen). Entferne Anhänge oder lösche Dateien unter „Dateien“.`;
    return `Der Speicherplatz für deine Dateien ist voll (${formatMb(used)} von ${formatMb(limitMb * 1024 * 1024)} belegt). Lösche Dateien unter „Dateien“, um Platz zu schaffen.`;
  }

  /** Copies the bytes of a file to a new id (a copied chat); false when its picture or file is gone. */
  copy(kind: string, from: string, to: string): boolean {
    if (ON_DISK.has(kind)) {
      try {
        fs.copyFileSync(path.join(this.dir, from), path.join(this.dir, to));
      } catch {
        return false;
      }
    }
    if (fs.existsSync(path.join(this.dir, `${from}.orig`))) fs.copyFileSync(path.join(this.dir, `${from}.orig`), path.join(this.dir, `${to}.orig`));
    return true;
  }

  /**
   * The files the user attached in a chat, for code runs: the original bytes where kept (text, PDF, other files),
   * pictures as stored. Names are made unique; outputs of tools are not among them (they are in the workspace).
   */
  chatInputs(user: UserDTO, chatId: string): { name: string; data: Buffer }[] {
    const ids = new Set<string>();
    for (const m of this.db.all<{ attachments_json: string }>("SELECT attachments_json FROM ai_messages WHERE chat_id = ? AND role = 'user'", chatId))
      for (const a of parseJson<AiAttachment[]>(m.attachments_json, [])) ids.add(a.id);
    const out: { name: string; data: Buffer }[] = [];
    const names = new Set<string>();
    for (const id of ids) {
      // Files of the library used here (2.23) live in another chat or none.
      const f = this.db.get('SELECT * FROM ai_files WHERE id = ? AND user_id = ? AND (chat_id = ? OR id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?))', id, user.id, chatId, chatId);
      if (!f) continue;
      let data: Buffer | null = null;
      for (const file of [`${f.id}.orig`, f.id]) {
        try {
          data = this.read(file);
          break;
        } catch {
          // next
        }
      }
      if (!data && f.text_content != null) data = Buffer.from(f.text_content, 'utf8');
      if (!data) continue;
      const ext = path.extname(f.name);
      let name = f.name.replace(/[/\\]/g, '_');
      for (let i = 2; names.has(name); i++) name = `${path.basename(f.name, ext)} (${i})${ext}`;
      names.add(name);
      out.push({ name, data });
    }
    return out;
  }

  /** Files a tool stored itself (pictures it made) become attachments of the answer. */
  attachToAnswer(messageId: string, files: AiAttachment[]): AiAttachment[] {
    const r = this.db.get<{ attachments_json: string }>('SELECT attachments_json FROM ai_messages WHERE id = ?', messageId);
    this.db.run('UPDATE ai_messages SET attachments_json = ? WHERE id = ?', JSON.stringify([...parseJson<AiAttachment[]>(r?.attachments_json, []), ...files]), messageId);
    return files;
  }

  /**
   * Files made by a tool become attachments of the answer: pictures (re-encoded, shown in the answer) or files for
   * download (any other type; served as attachment, never rendered).
   */
  async saveToolFiles(user: UserDTO, chatId: string, messageId: string, files: { name: string; data: Buffer; path?: string }[], o: { skipped?: string[] } = {}): Promise<AiAttachment[]> {
    const out: AiAttachment[] = [];
    let grew = false;
    fs.mkdirSync(this.dir, { recursive: true });
    // The admin's space per user (2.23): files that would go past it are not attached (the model is told, `skipped`).
    const limit = this.libraryLimit(user.id);
    const limited = libraryFlag(this.db, chatId) === 1 && limit > 0;
    let used = limited ? this.libraryBytes(user.id).bytes : 0;
    for (const f of files.slice(0, TOOL_FILES_MAX)) {
      if (!f.data.length || f.data.length > TOOL_FILE_MAX) continue;
      let name = path.basename(f.name).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'datei';
      const id = newId();
      let data = f.data;
      let kind: AiAttachment['kind'] = 'file';
      let mime = OUTPUT_TYPES[path.extname(name).slice(1).toLowerCase()] ?? 'application/octet-stream';
      if (sniffImageType(data) || sniffGif(data)) {
        try {
          data = await toWebp(data);
          kind = 'image';
          mime = 'image/webp';
          // The name says what the bytes are (2.32, G-23: "bild.png" was WebP, the download was named wrongly).
          name = webpName(name);
        } catch {
          // Not readable as a picture: offered for download as it is.
        }
      }
      // The chat was deleted while the tool ran: nothing to attach to (checked after the await above).
      if (!this.db.get('SELECT 1 FROM ai_messages WHERE id = ? AND chat_id = ?', messageId, chatId)) return [];
      if (limited) {
        if (used + data.length > limit) {
          o.skipped?.push(name);
          continue;
        }
        used += data.length;
      }
      fs.writeFileSync(path.join(this.dir, id), data);
      // Shown under the answer: in the library (2.23; hidden or replaced ones leave it again with their row, see detach).
      const at = now();
      this.db.run('INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)', id, user.id, chatId, name, mime, data.length, kind, at);
      if (libraryFlag(this.db, chatId)) {
        toLibrary(this.db, id, 'ai', at, chatId);
        grew = true;
      }
      useFile(this.db, id, chatId, at);
      out.push({ id, name, mime, size: data.length, kind, ...(f.path ? { path: f.path } : {}) });
    }
    // A new version of a workspace file replaces the one attached earlier in this answer (2.23.0, chart.png twice).
    const paths = new Set(out.flatMap((a) => (a.path ? [a.path] : [])));
    if (paths.size) this.detach(user, chatId, messageId, (a) => !!a.path && paths.has(a.path));
    if (out.length) this.attachToAnswer(messageId, out);
    if (grew) this.d.libraryGrew?.(user.id);
    return out;
  }

  /**
   * `show_files` (2.23.0): of the workspace files attached to the answer (provisional, with `path`) only `wanted`
   * stay; the others leave the answer and `ai_files` (they stay in the workspace). Wanted files not attached yet are
   * attached now. Files without `path` (uploads, pictures of the image tool, outputs of skills) are not touched.
   */
  async showFiles(user: UserDTO, chatId: string, messageId: string, wanted: { path: string; data: Buffer }[], o: { skipped?: string[] } = {}): Promise<{ shown: AiAttachment[]; hidden: number }> {
    const keep = new Set(wanted.map((w) => w.path));
    const hidden = this.detach(user, chatId, messageId, (a) => !!a.path && !keep.has(a.path));
    const have = new Map(this.answerFiles(messageId).flatMap((a) => (a.path ? [[a.path, a] as const] : [])));
    const missing = wanted.filter((w) => !have.has(w.path));
    const added = missing.length ? await this.saveToolFiles(user, chatId, messageId, missing.map((w) => ({ name: w.path.split('/').pop() ?? w.path, data: w.data, path: w.path })), o) : [];
    const byPath = new Map([...have, ...added.map((a) => [a.path!, a] as const)]);
    return { shown: wanted.flatMap((w) => byPath.get(w.path) ?? []), hidden };
  }

  /**
   * Deletes files of the user everywhere (2.23, library; a picture deleted in the large view): out of every message
   * that carries them (the message notes "Datei gelöscht"), out of folders' knowledge, the picture rows, the bytes
   * and cached previews. `onlyLibrary`: other files (an upload not sent yet, files of a temporary chat) are left.
   * Returns the ids deleted; unknown or someone else's ids are skipped.
   */
  deleteEverywhere(userId: string, ids: string[], o: { onlyLibrary?: boolean } = {}): string[] {
    const rows: Row[] = [];
    for (const id of new Set(ids)) {
      const r = this.db.get(`SELECT id, kind, name FROM ai_files WHERE id = ? AND user_id = ?${o.onlyLibrary ? ' AND id IN (SELECT file_id FROM ai_library)' : ''}`, id, userId);
      if (r) rows.push(r);
    }
    if (!rows.length) return [];
    const byId = new Map(rows.map((r) => [r.id as string, r.name as string]));
    this.db.transaction(() => {
      // One pass over the user's messages for all files (F1-09: not one LIKE scan per file).
      const list = JSON.stringify([...byId.keys()]);
      const msgs = this.db.all<{ id: string; attachments_json: string; extra_json: string }>(
        "SELECT m.id, m.attachments_json, m.extra_json FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE c.user_id = ? AND m.attachments_json != '[]' AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.attachments_json) THEN m.attachments_json ELSE '[]' END) a WHERE json_extract(a.value, '$.id') IN (SELECT value FROM json_each(?)))",
        userId,
        list,
      );
      for (const m of msgs) {
        const attached = parseJson<AiAttachment[]>(m.attachments_json, []);
        const names = attached.filter((a) => byId.has(a.id)).map((a) => byId.get(a.id)!);
        if (!names.length) continue;
        const extra = parseJson<Record<string, unknown>>(m.extra_json, {});
        const gone = Array.isArray(extra.filesDeleted) ? (extra.filesDeleted as string[]) : [];
        extra.filesDeleted = [...gone, ...names].slice(-50);
        this.db.run('UPDATE ai_messages SET attachments_json = ?, extra_json = ? WHERE id = ?', JSON.stringify(attached.filter((a) => !byId.has(a.id))), JSON.stringify(extra), m.id);
      }
      // Picture rows, uses and folders' knowledge go with the row (ON DELETE CASCADE).
      for (const r of rows) this.db.run('DELETE FROM ai_files WHERE id = ? AND user_id = ?', r.id, userId);
    });
    try {
      this.remove(rows);
    } catch {
      // Bytes left behind are harmless (no row points to them any more).
    }
    return rows.map((r) => r.id as string);
  }

  private answerFiles(messageId: string): AiAttachment[] {
    return parseJson<AiAttachment[]>(this.db.get<{ attachments_json: string }>('SELECT attachments_json FROM ai_messages WHERE id = ?', messageId)?.attachments_json, []);
  }

  /** Takes the matching attachments off an answer and deletes their files (only this user's files of this chat). */
  private detach(user: UserDTO, chatId: string, messageId: string, match: (a: AiAttachment) => boolean): number {
    const list = this.answerFiles(messageId);
    const gone = list.filter(match);
    if (!gone.length) return 0;
    const rows: Row[] = [];
    this.db.transaction(() => {
      this.db.run('UPDATE ai_messages SET attachments_json = ? WHERE id = ? AND chat_id = ?', JSON.stringify(list.filter((a) => !match(a))), messageId, chatId);
      for (const a of gone) {
        const row = this.db.get('SELECT id, kind FROM ai_files WHERE id = ? AND user_id = ? AND chat_id = ?', a.id, user.id, chatId);
        if (!row) continue;
        this.db.run('DELETE FROM ai_files WHERE id = ?', a.id);
        rows.push(row);
      }
    });
    this.remove(rows);
    return gone.length;
  }
}

/** Bytes as "1,2 GB" / "350 MB" in messages of the server. */
export function formatMb(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? `${(mb / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB` : `${mb.toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`;
}

/** `library` of a new file of a chat (2.23): a temporary chat leaves nothing behind, so its files stay out. */
export function libraryFlag(db: Database, chatId: string | null): 0 | 1 {
  return chatId && db.get('SELECT 1 FROM ai_chats WHERE id = ? AND temporary = 1', chatId) ? 0 : 1;
}

/**
 * Puts a file into the library (2.23); `origin`: who made it; `chatId` (2.32, D): its chat – a chat folder with "Dateien
 * ablegen: im eigenen Ordner" puts it into its library folder. A file already in the library stays where it is.
 */
export function toLibrary(db: Database, fileId: string, origin: 'ai' | 'upload', at = now(), chatId: string | null = null) {
  db.run('INSERT OR IGNORE INTO ai_library (file_id, origin, created_at, folder_id) VALUES (?, ?, ?, ?)', fileId, origin, at, chatId ? libraryFolderForChat(db, chatId) : null);
}

/** Notes that a file is used in a chat (2.23, "Verwendet in"). */
export function useFile(db: Database, fileId: string, chatId: string, at = now()) {
  db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', fileId, chatId, at);
}

/** Formats whose text `fileText` reads. */
const TEXT_FORMATS = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'markdown', 'code', 'text']);
const textFormat = (name: string, mime: string, kind: string) => TEXT_FORMATS.has(previewFormat(name, mime, kind));

/** A cached preview that ran out of time (tried again after an hour). */
const timedOut = (p: AiFilePreview | null) => !!p && p.kind === 'none' && p.reason === 'timeout';

/** Text cut to TEXT_LIMIT characters. */
const clip = (text: string | null): string | null => (text && text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) + '\n[… gekürzt]' : text);

/**
 * Plain text of a stored file (2.24): PDFs as at the upload, Office files and tables through the preview's converter
 * (its size, zip-bomb and time limits, S-89; in the worker, F1-01), text as it is; at most TEXT_LIMIT characters.
 * Null: nothing readable; undefined: ran out of time or the workers were busy (try again later).
 */
export async function fileText(data: Buffer, name: string, mime: string, kind: string): Promise<string | null | undefined> {
  return textOf(data, name, mime, kind);
}

/** `fileText`; with `previews` and `id` the preview is made through the cache of the stored file (made once, F1-13). */
async function textOf(data: Buffer, name: string, mime: string, kind: string, previews?: FilePreviews, id?: string): Promise<string | null | undefined> {
  if (!textFormat(name, mime, kind)) return null;
  if (data.subarray(0, 5).toString('ascii') === '%PDF-') {
    const r = await runPreviewJob<string>({ op: 'pdfText', data, ms: PDF_TEXT_MS });
    if (r.ok) return clip(r.value) || null;
    return r.reason === 'busy' ? undefined : null;
  }
  const input = { data, name, mime, kind };
  const preview = previews && id ? await previews.forFile(id, input) : await buildPreview(input);
  if (preview.kind === 'none' && preview.reason === 'timeout') return undefined;
  return previewToText(preview, TEXT_LIMIT);
}

const PDF_TEXT_MS = 30_000;

/**
 * Text of a PDF (unpdf in the worker, F1-01); '' when it has no text layer (F1-06: a scan is kept as a file without
 * text). Throws 400 when it cannot be read at all.
 */
async function pdfText(data: Buffer): Promise<string> {
  const r = await runPreviewJob<string>({ op: 'pdfText', data, ms: PDF_TEXT_MS });
  if (r.ok) return r.value;
  if (r.reason === 'busy') throw badRequest('Der Server ist gerade ausgelastet – bitte gleich noch einmal versuchen');
  throw badRequest('Aus diesem PDF konnte kein Text gelesen werden');
}
