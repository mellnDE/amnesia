import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  fitImageParams,
  imageCaps,
  type AiGeneratedImage,
  type AiImageCaps,
  type AiImageGalleryPage,
  type AiImageModelConfig,
  type AiImageParams,
  type AiProviderType,
  type AiServerSettings,
  type UserDTO,
  planlessName,
} from '@vault/shared';
import { now, type Database, type Row } from '../../../db.js';
import { badRequest, HttpError, notFound } from '../../../errors.js';
import { newId } from '../../users.js';
import { GroupPolicies } from '../../group-policies.js';
import { ProviderError, request, headersFor, type ConnectionConfig } from '../providers.js';
import { fetchPublic, WebError } from '../web.js';
import { imageAdapter, type AdapterContext, type ImageInput } from './index.js';
import { imageMime } from './util.js';
import { parseJson as parse } from '../ai-util.js';
import { libraryFolderForChat } from '../library-folders.js';

/**
 * Making pictures (2.17.0) for answers of image models, the image tools of chat models and the editor: checks the
 * day's limit and the model, fits the parameters, runs the provider's adapter with a time limit, checks every
 * picture (only PNG, JPEG, WebP; size) and keeps it as it came (no re-encoding: transparency and quality stay),
 * with prompt, parameters and seed for the gallery and "Neu erzeugen".
 */

export interface ImageServiceDeps {
  db: Database;
  filesDir: string;
  settings: () => AiServerSettings['imageGen'];
  /** How to reach a model's connection. */
  connection: (model: Row) => Promise<ConnectionConfig>;
  /** One generation in the usage statistics. */
  record: (u: { user: UserDTO; model: Row; ok: boolean; durationMs: number; count: number; errorCode?: string }) => void;
  /** Pause between polls of a job (tests: short). */
  pollMs?: number;
  /** Why no picture fits the user's library any more (2.23, admin's space per user); null: it fits. */
  libraryFull?: (user: UserDTO) => string | null;
}

/** Progress of a generation for the callers (chat answer, image tool, editor). */
export type ImageProgress = { type: 'progress'; phase: 'queue' | 'generate' | 'download'; progress?: number } | { type: 'preview'; data: string; mime: string };

export interface ImageJob {
  prompt: string;
  params: AiImageParams;
  inputs: ImageInput[];
  /** White = repaint (any size: scaled to the first input). */
  mask?: Buffer;
  chatId: string | null;
  messageId: string | null;
  /** The picture an edit started from (file id). */
  sourceId?: string | null;
  /** The prompt as the prompt helper rewrote it (sent instead of `prompt`, kept with the pictures). */
  revisedPrompt?: string;
}

export interface ImageResult {
  images: AiGeneratedImage[];
  /** What the model wrote besides (Gemini). */
  text: string;
  revisedPrompt?: string;
  params: AiImageParams;
}

/** A file name from the first words of the prompt ("roter-fuchs-im-schnee-1.png"). */
export function imageFileName(prompt: string, i: number, mime: string): string {
  const words =
    prompt
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean)
      .slice(0, 6)
      .join('-')
      .slice(0, 60) || 'bild';
  return `${words}-${i + 1}.${mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]}`;
}

export class ImageService {
  constructor(private deps: ImageServiceDeps) {}

  /** What is stored for an image model. */
  config(model: Row): AiImageModelConfig {
    return parse<AiImageModelConfig>(model.image_json, {});
  }

  caps(model: Row): AiImageCaps {
    return imageCaps(model.connection_type as AiProviderType, String(model.model_id), this.config(model));
  }

  /** Pictures being made right now, per user (they count against the day's limit until they are stored). */
  private pending = new Map<string, number>();

  /**
   * Pictures this user made today (the day's limit), counted from the usage log: deleting pictures or their chat
   * does not give the day's pictures back. The day starts at midnight in the server's time zone.
   */
  usedToday(userId: string): number {
    const day = new Date();
    day.setHours(0, 0, 0, 0);
    const made = this.deps.db.get<{ n: number | null }>("SELECT SUM(tokens_out) AS n FROM ai_usage WHERE user_id = ? AND kind = 'image' AND ok = 1 AND ts >= ?", userId, day.toISOString())?.n ?? 0;
    return Number(made) + (this.pending.get(userId) ?? 0);
  }

  /** Pictures per day for this user (0 = none): the largest of their groups (2.25), else the admin's value. */
  dailyLimit(user: UserDTO): number {
    return GroupPolicies.for(this.deps.db).imageLimit(user.id, this.deps.settings().dailyLimit ?? 0);
  }

  /** Throws when the day's limit would be passed. */
  checkQuota(user: UserDTO, n: number) {
    const limit = this.dailyLimit(user);
    if (!limit) return;
    const used = this.usedToday(user.id);
    if (used + n > limit) throw new HttpError(429, 'rate_limited', used >= limit ? `Tageslimit für Bilder erreicht (${limit}). Morgen geht es weiter.` : `Heute sind nur noch ${limit - used} Bilder möglich.`);
  }

  /** The parameters a request gets: request, then the model's defaults; fitted to what the model can. */
  params(model: Row, wanted: AiImageParams = {}): AiImageParams {
    const cfg = this.config(model);
    return fitImageParams(this.caps(model), { ...(cfg.defaults ?? {}), ...wanted }, this.deps.settings().maxPerRequest);
  }

  /**
   * Makes the pictures and stores them. Yields progress (and intermediate pictures); returns the stored pictures.
   * Errors of the provider are thrown as ProviderError (their text is meant for the user).
   */
  async *generate(user: UserDTO, model: Row, job: ImageJob, signal: AbortSignal): AsyncGenerator<ImageProgress, ImageResult> {
    const s = this.deps.settings();
    if (!s.enabled) throw new HttpError(403, 'forbidden', 'Die Bildgenerierung ist ausgeschaltet');
    const caps = this.caps(model);
    const params = this.params(model, job.params);
    if (job.inputs.length && !caps.edit) throw badRequest('Dieses Modell kann keine Bilder bearbeiten – wähle ein Modell mit Bearbeitung oder entferne die Bilder.');
    if (caps.requiresInput && !job.inputs.length) throw badRequest('Dieses Modell braucht ein Bild, das es bearbeitet.');
    if (job.mask && !caps.mask) throw badRequest('Dieses Modell kann nicht mit einer Maske malen.');
    if (job.mask && !job.inputs.length) throw badRequest('Zur Maske fehlt das Bild.');
    const adapter = imageAdapter(model.connection_type as AiProviderType);
    if (!adapter) throw badRequest('Diese Verbindung kann keine Bilder erzeugen');
    const n = params.n ?? 1;
    this.checkQuota(user, n);
    // Reserved until the pictures are stored: parallel requests see them (no request can pass the limit).
    this.pending.set(user.id, (this.pending.get(user.id) ?? 0) + n);
    try {
      return yield* this.make(user, model, job, signal, params);
    } finally {
      const left = (this.pending.get(user.id) ?? 0) - n;
      if (left > 0) this.pending.set(user.id, left);
      else this.pending.delete(user.id);
    }
  }

  private async *make(user: UserDTO, model: Row, job: ImageJob, signal: AbortSignal, params: AiImageParams): AsyncGenerator<ImageProgress, ImageResult> {
    const s = this.deps.settings();
    const caps = this.caps(model);
    const cfg = this.config(model);
    const adapter = imageAdapter(model.connection_type as AiProviderType)!;
    const conn = await this.deps.connection(model);
    const started = Date.now();
    const timeout = AbortSignal.timeout(s.timeoutSec * 1000);
    const run = AbortSignal.any([signal, timeout]);
    const maxBytes = s.maxSizeMb * 1024 * 1024;
    const prompt = (job.revisedPrompt ?? job.prompt).slice(0, caps.maxPrompt);
    // Known before the chat could be deleted meanwhile (see below); null: no chat or already gone.
    const chatRow = job.chatId ? this.deps.db.get<{ temporary: number }>('SELECT temporary FROM ai_chats WHERE id = ?', job.chatId) : undefined;
    const temporary = chatRow ? !!chatRow.temporary : null;
    // Pictures go into the library (not those of a temporary chat): its space is checked before anything is made.
    if (!(job.chatId && temporary)) {
      const full = this.deps.libraryFull?.(user);
      if (full) throw badRequest(full);
    }
    const ctx: AdapterContext = {
      pollMs: this.deps.pollMs ?? 1500,
      fetchResult: (url, sig) => this.fetchResult(conn, url, maxBytes, sig),
      workflow: (id) => {
        const w = this.deps.db.get<{ name: string; workflow_json: string }>('SELECT name, workflow_json FROM ai_image_workflows WHERE id = ? AND connection_id = ?', id, model.connection_id);
        return w ? { name: w.name, workflow: parse(w.workflow_json, {}) } : null;
      },
    };
    const made: { data: Buffer; mime: string; seed: number | null; revised?: string; width?: number; height?: number }[] = [];
    let text = '';
    let lastPreview = 0;
    try {
      const events = adapter.generate(conn, { model: String(model.model_id), prompt, params, caps, inputs: job.inputs, mask: job.mask, extra: cfg.extra ?? {}, inputKeys: (cfg as { inputKeys?: string[] }).inputKeys }, run, ctx);
      for await (const ev of events) {
        if (ev.type === 'progress') yield ev;
        else if (ev.type === 'text') text += (text ? '\n\n' : '') + ev.text;
        else if (ev.type === 'preview') {
          // At most about two pictures a second, small (they only show the picture forming).
          if (Date.now() - lastPreview < 400) continue;
          lastPreview = Date.now();
          const small = await sharp(ev.data, { limitInputPixels: 100_000_000 }).resize(512, 512, { fit: 'inside' }).jpeg({ quality: 70 }).toBuffer().catch(() => null);
          if (small) yield { type: 'preview', data: small.toString('base64'), mime: 'image/jpeg' };
        } else {
          const mime = imageMime(ev.data);
          if (!mime) throw new ProviderError('Der Dienst hat etwas geliefert, das kein Bild ist (nur PNG, JPEG und WebP werden angenommen).');
          if (ev.data.length > maxBytes) throw new ProviderError(`Das Bild ist größer als erlaubt (${s.maxSizeMb} MB).`);
          made.push({ data: ev.data, mime, seed: ev.seed ?? null, revised: ev.revisedPrompt });
        }
      }
      if (!made.length) throw new ProviderError('Der Dienst hat kein Bild geliefert');
      // All pictures are checked before the first one is stored (no half stored answer after an error).
      for (const m of made) {
        const meta = await sharp(m.data, { limitInputPixels: 100_000_000 }).metadata().catch(() => null);
        if (!meta?.width || !meta.height) throw new ProviderError('Ein geliefertes Bild ist beschädigt');
        m.width = meta.width;
        m.height = meta.height;
      }
    } catch (e) {
      const code = e instanceof ProviderError ? (e.code ?? (e.status ? String(e.status) : 'error')) : timeout.aborted ? 'timeout' : 'error';
      this.deps.record({ user, model, ok: false, durationMs: Date.now() - started, count: made.length, errorCode: code });
      if (timeout.aborted && !signal.aborted) throw new ProviderError(`Zeitüberschreitung: Das Bild war nach ${s.timeoutSec} s nicht fertig.`);
      if (e instanceof WebError) throw new ProviderError(e.message);
      throw e;
    }
    this.deps.record({ user, model, ok: true, durationMs: Date.now() - started, count: made.length });
    const revised = job.revisedPrompt ?? made.find((m) => m.revised)?.revised;
    const images: AiGeneratedImage[] = [];
    // The chat was deleted while the picture was being made: it goes to the gallery without a chat (as when a chat
    // is deleted afterwards) instead of failing on the missing chat – except for a temporary chat, which leaves
    // nothing behind (nor does a chat already gone when the job started: whether it was temporary is unknown).
    const chatGone = !!job.chatId && !this.deps.db.get('SELECT 1 FROM ai_chats WHERE id = ?', job.chatId);
    if (chatGone && temporary !== false) return { images: [], text, revisedPrompt: revised, params };
    fs.mkdirSync(this.deps.filesDir, { recursive: true });
    const chatId = chatGone ? null : job.chatId;
    const messageId = chatGone ? null : job.messageId;
    for (const [i, m] of made.entries()) {
      const id = newId();
      const name = imageFileName(job.prompt, i, m.mime);
      const at = now();
      fs.writeFileSync(path.join(this.deps.filesDir, id), m.data);
      const used = { ...params, ...(m.seed !== null ? { seed: m.seed } : {}) };
      this.deps.db.transaction(() => {
        // In the library (2.23) – not when made in a temporary chat.
        this.deps.db.run(
          'INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)',
          id,
          user.id,
          chatId,
          name,
          m.mime,
          m.data.length,
          'image',
          at,
        );
        // 2.32 (D): a chat folder filing into its own library folder gets the picture there.
        if (!(chatId && temporary)) this.deps.db.run("INSERT INTO ai_library (file_id, origin, created_at, folder_id) VALUES (?, 'ai', ?, ?)", id, at, libraryFolderForChat(this.deps.db, chatId));
        if (chatId) this.deps.db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', id, chatId, at);
        this.deps.db.run(
          `INSERT INTO ai_images (file_id, user_id, chat_id, message_id, model_id, model_name, prompt, revised_prompt, params_json, seed, width, height, source_file_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id,
          user.id,
          chatId,
          messageId,
          model.id,
          model.display_name || model.model_id,
          job.prompt,
          revised ?? null,
          JSON.stringify(used),
          m.seed,
          m.width,
          m.height,
          job.sourceId ?? null,
          at,
        );
      });
      images.push(this.dto(this.deps.db.get(`${ImageService.SELECT} WHERE i.file_id = ?`, id)!));
    }
    return { images, text, revisedPrompt: revised, params };
  }

  /** A picture the provider names by URL: from its own address as configured, else only from public addresses. */
  private async fetchResult(conn: ConnectionConfig, url: string, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
    let own = false;
    try {
      own = new URL(url).origin === new URL(conn.baseUrl).origin;
    } catch {
      throw new ProviderError('Ungültige Bild-Adresse des Dienstes');
    }
    if (own) {
      // Read with a cap (X-21): a too big picture stops the download instead of landing in memory whole.
      const stop = new AbortController();
      const res = await request(url, { headers: headersFor(conn), signal: AbortSignal.any([signal, stop.signal]) });
      const tooBig = () => {
        stop.abort();
        return new ProviderError('Das Bild ist größer als erlaubt');
      };
      if (Number(res.headers.get('content-length') ?? 0) > maxBytes) throw tooBig();
      if (!res.body) return Buffer.alloc(0);
      const chunks: Buffer[] = [];
      let size = 0;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          void reader.cancel().catch(() => undefined);
          throw tooBig();
        }
        chunks.push(Buffer.from(value));
      }
      return Buffer.concat(chunks, size);
    }
    const page = await fetchPublic(url, { maxBytes, timeoutMs: 120_000, signal });
    return page.body;
  }

  private static SELECT = 'SELECT i.*, f.name, f.mime, f.size FROM ai_images i JOIN ai_files f ON f.id = i.file_id';

  dto(r: Row): AiGeneratedImage {
    return {
      id: r.file_id,
      name: r.name,
      mime: r.mime,
      size: r.size,
      width: r.width,
      height: r.height,
      prompt: r.prompt,
      revisedPrompt: r.revised_prompt ?? null,
      modelId: r.model_id ?? null,
      modelName: planlessName(r.model_name ?? ''),
      params: parse(r.params_json, {}),
      seed: r.seed ?? null,
      chatId: r.chat_id ?? null,
      messageId: r.message_id ?? null,
      sourceId: r.source_file_id ?? null,
      createdAt: r.created_at,
    };
  }

  /** The user's pictures, newest first; `q` searches the prompts. */
  gallery(userId: string, opts: { cursor?: string; q?: string; modelId?: string; limit?: number } = {}): AiImageGalleryPage {
    const limit = Math.max(1, Math.min(100, opts.limit ?? 48));
    const where = ['i.user_id = ?'];
    const args: unknown[] = [userId];
    if (opts.cursor) {
      // "time|id": pictures of one request share their time; the id settles the order between them.
      const [at, id] = opts.cursor.split('|');
      if (id) {
        where.push('(i.created_at < ? OR (i.created_at = ? AND i.file_id < ?))');
        args.push(at, at, id);
      } else {
        where.push('i.created_at < ?');
        args.push(at);
      }
    }
    if (opts.q?.trim()) {
      where.push("(i.prompt LIKE ? ESCAPE '\\' OR i.revised_prompt LIKE ? ESCAPE '\\')");
      const like = `%${opts.q.trim().replace(/[\\%_]/g, (x) => '\\' + x)}%`;
      args.push(like, like);
    }
    if (opts.modelId) {
      where.push('i.model_id = ?');
      args.push(opts.modelId);
    }
    const rows = this.deps.db.all(`${ImageService.SELECT} WHERE ${where.join(' AND ')} ORDER BY i.created_at DESC, i.file_id DESC LIMIT ?`, ...args, limit + 1);
    const page = rows.slice(0, limit).map((r) => this.dto(r));
    const last = page[page.length - 1];
    return { images: page, next: rows.length > limit ? `${last.createdAt}|${last.id}` : null };
  }

  /** One picture of the user (with its prompt and parameters). */
  image(userId: string, fileId: string): AiGeneratedImage {
    const r = this.deps.db.get(`${ImageService.SELECT} WHERE i.file_id = ? AND i.user_id = ?`, fileId, userId);
    if (!r) throw notFound('Bild nicht gefunden');
    return this.dto(r);
  }

  /** The bytes of one of the user's AI files that is a picture (input of an edit). */
  input(userId: string, fileId: string): ImageInput {
    const f = this.deps.db.get('SELECT * FROM ai_files WHERE id = ? AND user_id = ?', fileId, userId);
    if (!f || f.kind !== 'image') throw notFound('Bild nicht gefunden');
    let data: Buffer;
    try {
      data = fs.readFileSync(path.join(this.deps.filesDir, f.id));
    } catch {
      throw notFound('Bild nicht gefunden');
    }
    const mime = imageMime(data);
    if (!mime) throw badRequest('Nur PNG, JPEG und WebP lassen sich bearbeiten');
    return { data, mime, name: f.name };
  }
}
