import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import {
  OCR_LANGUAGES_RE,
  basename,
  extname,
  ftsQuery,
  hasExcluded,
  matchSnippets,
  findOccurrences,
  parseSearchClauses,
  type OcrStatusDTO,
  type SearchHit,
  type ServerSettings,
  type TreeEntry,
} from '@vault/shared';
import { now, type Database } from '../db.js';

/**
 * Text in pictures for the search (2.30, D). A timer walks the pictures of every vault and reads the text of those that
 * are new or changed (stamp = size and mtime) – one after the other, a few per turn, with time and size limits – with
 * the engine the admin chose: Tesseract on the server (default) or a vision model of Ask AI. The text goes into its own
 * FTS table (`attachment_fts`), which the vault search asks besides the notes. A picture renamed or copied within a
 * vault is not read again (same content hash). The text has the rights of its vault: the search leaves out what the
 * reader may not see (read locks), like notes.
 */

/** Pictures that are read (no SVG: it is text already, and an active format). */
export const OCR_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];
export const OCR_LIMITS = {
  /** Larger files are left out (counted as failed). */
  fileBytes: 25 * 1024 * 1024,
  /** Pixels sharp decodes at most (a decompression bomb stops here). */
  inputPixels: 50_000_000,
  /** Longest side handed to Tesseract / to a vision model. */
  tesseractSide: 2400,
  visionSide: 1600,
  /** Text kept per picture. */
  textChars: 20_000,
  /** One picture at most this long. */
  timeoutMs: 60_000,
  /** Tesseract's output at most. */
  outputBytes: 1024 * 1024,
} as const;

/**
 * A failure of the engine itself, not of the picture (the vision model's server unreachable, a time limit, a rate
 * limit): the picture is not marked as failed; the recognition pauses and tries again later.
 */
export class OcrEngineDown extends Error {}

/** Pause after the engine failed (OcrEngineDown). */
export const OCR_ENGINE_PAUSE_MS = 5 * 60_000;

export interface OcrEngineImpl {
  /** Whether it can run; Tesseract also names its installed languages. */
  check(): Promise<{ ok: true; languages?: string[] } | { ok: false; reason: string; languages?: string[] }>;
  /** The text of one prepared picture. */
  recognize(image: Buffer, signal: AbortSignal): Promise<string>;
}

export interface OcrDeps {
  db: Database;
  settings: () => ServerSettings;
  vaultIds: () => string[];
  tree: (vaultId: string) => Promise<TreeEntry[]>;
  read: (vaultId: string, path: string) => Promise<Buffer>;
  /** The engines (injected in tests). */
  engine: (s: ServerSettings) => OcrEngineImpl | null;
  options?: { tickMs?: number; perTurn?: number };
  log?: (msg: string, err?: unknown) => void;
}

type TextRow = { vault_id: string; path: string; stamp: string; hash: string; engine: string; text: string; failed: number; fts_rowid: number | bigint | null };

const isPicture = (e: TreeEntry) => e.type === 'file' && OCR_EXTENSIONS.includes(extname(e.path)) && !e.path.split('/').some((p) => p.startsWith('.'));
const stampOf = (e: TreeEntry) => `${e.size ?? 0}:${e.mtime ?? 0}`;

/** The engine and its options as one key: a row read with another one is read again. */
export function engineKey(s: ServerSettings): string | null {
  if (s.ocrEngine === 'tesseract') return `tesseract:${s.ocrLanguages}`;
  if (s.ocrEngine === 'vision') return s.ocrVisionModelId ? `vision:${s.ocrVisionModelId}` : null;
  return null;
}

/** Text as it is stored: control characters out, spaces folded per line, empty lines at most one, bounded. */
export function cleanOcrText(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '')
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, OCR_LIMITS.textChars);
}

/** A picture made small and plain for an engine: rotated by its EXIF, at most `side` px, grey for Tesseract. */
export async function preparePicture(input: Buffer, forVision: boolean): Promise<Buffer> {
  const img = sharp(input, { failOn: 'error', limitInputPixels: OCR_LIMITS.inputPixels, animated: false })
    .rotate()
    .resize({ width: forVision ? OCR_LIMITS.visionSide : OCR_LIMITS.tesseractSide, height: forVision ? OCR_LIMITS.visionSide : OCR_LIMITS.tesseractSide, fit: 'inside', withoutEnlargement: true });
  return forVision ? img.jpeg({ quality: 85 }).toBuffer() : img.grayscale().png().toBuffer();
}

/**
 * Tesseract as a program: no shell, the picture on stdin, the text on stdout, languages checked against the
 * pattern and against what is installed; killed after the time limit or when the output grows too large.
 */
export function tesseractEngine(languages: string, bin = process.env.TESSERACT_BIN || 'tesseract'): OcrEngineImpl {
  const run = (args: string[], input: Buffer | null, signal?: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH ?? '/usr/bin:/bin', OMP_THREAD_LIMIT: '1' }, signal, timeout: OCR_LIMITS.timeoutMs, killSignal: 'SIGKILL' });
      const out: Buffer[] = [];
      let size = 0;
      let err = '';
      child.stdout.on('data', (d: Buffer) => {
        size += d.length;
        if (size > OCR_LIMITS.outputBytes) child.kill('SIGKILL');
        else out.push(d);
      });
      child.stderr.on('data', (d: Buffer) => {
        if (err.length < 2000) err += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out).toString('utf8')) : reject(new Error(err.trim().split('\n').pop() || `tesseract ${code ?? 'abgebrochen'}`))));
      child.stdin.on('error', () => undefined);
      child.stdin.end(input ?? undefined);
    });
  let cached: { at: number; value: Awaited<ReturnType<OcrEngineImpl['check']>> } | null = null;
  return {
    async check() {
      if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
      let value: Awaited<ReturnType<OcrEngineImpl['check']>>;
      try {
        const list = (await run(['--list-langs'], null)).split('\n').map((l) => l.trim()).filter((l) => /^[a-z][a-z_]+$/.test(l) && l !== 'osd');
        const missing = OCR_LANGUAGES_RE.test(languages) ? languages.split('+').filter((l) => !list.includes(l)) : [languages];
        value = missing.length ? { ok: false, reason: `Sprache nicht installiert: ${missing.join(', ')}`, languages: list } : { ok: true, languages: list };
      } catch {
        value = { ok: false, reason: 'Tesseract ist auf dem Server nicht installiert', languages: [] };
      }
      cached = { at: Date.now(), value };
      return value;
    },
    recognize(image, signal) {
      if (!OCR_LANGUAGES_RE.test(languages)) return Promise.reject(new Error('Ungültige Sprachen'));
      return run(['stdin', 'stdout', '-l', languages, '--psm', '3'], image, signal);
    },
  };
}

export class OcrService {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private ctrl: AbortController | null = null;
  private counts = { total: 0, done: 0, failed: 0 };
  private lastRunAt: string | null = null;
  private lastCheck: { ok: boolean; reason?: string; languages: string[] } = { ok: false, languages: [] };
  private readonly tickMs: number;
  private readonly perTurn: number;
  /**
   * Text of pictures that left their path (renamed, moved) by `vault|hash|engine`: the turn drops the old row before it
   * reaches the new path, which takes the text from here. Bounded; the oldest go first.
   */
  private gone = new Map<string, string>();
  /** The engine failed (OcrEngineDown): no picture is read before this time; the reason shows in the status. */
  private pausedUntil = 0;
  private downReason: string | null = null;
  private downKey: string | null = null;

  constructor(private deps: OcrDeps) {
    this.tickMs = deps.options?.tickMs ?? 20_000;
    this.perTurn = deps.options?.perTurn ?? 4;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    this.timer.unref();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.ctrl?.abort();
  }

  /** Another engine factory (tests). */
  useEngine(engine: OcrDeps['engine']) {
    this.deps = { ...this.deps, engine };
  }

  /** One turn now (tests, and the admin's "Jetzt prüfen"); waits for a turn that is running. */
  async tick(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.turn()
      .catch((e) => this.deps.log?.('OCR-Durchlauf fehlgeschlagen', e))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** Runs turns until nothing is left to read (tests). */
  async drain(max = 1000): Promise<void> {
    for (let i = 0; i < max; i++) {
      await this.tick();
      if (this.counts.done + this.counts.failed >= this.counts.total) return;
    }
  }

  private async turn() {
    const s = this.deps.settings();
    const key = engineKey(s);
    const engine = key ? this.deps.engine(s) : null;
    this.sweep();
    if (!key || !engine) {
      this.lastCheck = { ok: false, reason: s.ocrEngine === 'vision' ? 'Kein Vision-Modell gewählt' : undefined, languages: this.lastCheck.languages };
      return;
    }
    const check = await engine.check();
    this.lastCheck = { ok: check.ok, reason: check.ok ? undefined : check.reason, languages: check.languages ?? this.lastCheck.languages };
    if (this.downKey !== key) {
      // Another engine (or other languages, another model): its failures of the last one do not count.
      this.pausedUntil = 0;
      this.downReason = null;
      this.downKey = key;
    }
    const todo: { vaultId: string; entry: TreeEntry; row: TextRow | undefined }[] = [];
    const counts = { total: 0, done: 0, failed: 0 };
    for (const vaultId of this.deps.vaultIds()) {
      let entries: TreeEntry[];
      try {
        entries = await this.deps.tree(vaultId);
      } catch {
        continue;
      }
      const pictures = entries.filter(isPicture);
      const rows = new Map(this.deps.db.all<TextRow>('SELECT * FROM attachment_text WHERE vault_id = ?', vaultId).map((r) => [r.path, r]));
      const present = new Set(pictures.map((p) => p.path));
      // Gone (deleted, renamed, moved): the row and its text go.
      for (const [path, r] of rows) if (!present.has(path)) this.drop(r);
      for (const p of pictures) {
        counts.total++;
        const row = rows.get(p.path);
        const fresh = row && row.stamp === stampOf(p) && row.engine === key;
        if (fresh && row.failed) counts.failed++;
        else if (fresh) counts.done++;
        else if ((p.size ?? 0) > OCR_LIMITS.fileBytes) {
          this.store(vaultId, p.path, stampOf(p), '', key, '', true);
          counts.failed++;
        } else todo.push({ vaultId, entry: p, row });
      }
    }
    this.counts = counts;
    if (!check.ok || Date.now() < this.pausedUntil) return;
    this.ctrl = new AbortController();
    for (const item of todo.slice(0, this.perTurn)) {
      if (this.ctrl.signal.aborted) break;
      const r = await this.readOne(item.vaultId, item.entry, key, engine, s.ocrEngine === 'vision');
      if (r === 'down') break;
      if (r) this.counts.done++;
      else this.counts.failed++;
    }
    this.lastRunAt = now();
  }

  /** Reads one picture; true when there is text (or the picture holds none); 'down' when the engine failed. */
  private async readOne(vaultId: string, e: TreeEntry, key: string, engine: OcrEngineImpl, forVision: boolean): Promise<boolean | 'down'> {
    const stamp = stampOf(e);
    let data: Buffer;
    try {
      data = await this.deps.read(vaultId, e.path);
    } catch {
      return false; // gone meanwhile: the next turn drops it
    }
    const hash = crypto.createHash('sha256').update(data).digest('hex');
    // The same picture under another name (renamed, copied): its text, without reading it again.
    const same = this.deps.db.get<TextRow>('SELECT * FROM attachment_text WHERE vault_id = ? AND hash = ? AND engine = ? AND failed = 0 AND path != ? LIMIT 1', vaultId, hash, key, e.path);
    const moved = same ? same.text : this.gone.get(`${vaultId}|${hash}|${key}`);
    if (moved !== undefined) {
      this.store(vaultId, e.path, stamp, hash, key, moved, false);
      return true;
    }
    let picture: Buffer;
    try {
      picture = await preparePicture(data, forVision);
    } catch (err) {
      // The picture itself (broken, too many pixels): failed until it changes.
      this.deps.log?.(`OCR: ${e.path} nicht lesbar`, err);
      this.store(vaultId, e.path, stamp, hash, key, '', true);
      return false;
    }
    try {
      const timer = AbortSignal.timeout(OCR_LIMITS.timeoutMs);
      const signal = AbortSignal.any([this.ctrl!.signal, timer]);
      const text = cleanOcrText(await engine.recognize(picture, signal));
      this.store(vaultId, e.path, stamp, hash, key, text, false);
      this.downReason = null;
      return true;
    } catch (err) {
      if (this.ctrl?.signal.aborted) return false;
      if (err instanceof OcrEngineDown) {
        // The engine, not the picture: pause and try the same picture again later.
        this.pausedUntil = Date.now() + OCR_ENGINE_PAUSE_MS;
        this.downReason = err.message;
        this.deps.log?.(`OCR pausiert ${OCR_ENGINE_PAUSE_MS / 60_000} min`, err);
        return 'down';
      }
      this.deps.log?.(`OCR: ${e.path} nicht lesbar`, err);
      this.store(vaultId, e.path, stamp, hash, key, '', true);
      return false;
    }
  }

  private store(vaultId: string, path: string, stamp: string, hash: string, engine: string, text: string, failed: boolean) {
    this.deps.db.transaction(() => {
      const old = this.deps.db.get<TextRow>('SELECT * FROM attachment_text WHERE vault_id = ? AND path = ?', vaultId, path);
      if (old?.fts_rowid != null) this.deps.db.run('DELETE FROM attachment_fts WHERE rowid = ?', old.fts_rowid);
      const rowid = text ? this.deps.db.run('INSERT INTO attachment_fts (text) VALUES (?)', `${basename(path)}\n${text}`).lastInsertRowid : null;
      this.deps.db.run(
        `INSERT INTO attachment_text (vault_id, path, stamp, hash, engine, text, failed, fts_rowid, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(vault_id, path) DO UPDATE SET stamp = excluded.stamp, hash = excluded.hash, engine = excluded.engine, text = excluded.text, failed = excluded.failed, fts_rowid = excluded.fts_rowid, updated_at = excluded.updated_at`,
        vaultId,
        path,
        stamp,
        hash,
        engine,
        text,
        failed ? 1 : 0,
        rowid,
        now(),
      );
    });
  }

  private drop(r: TextRow) {
    if (!r.failed && r.hash) {
      this.gone.set(`${r.vault_id}|${r.hash}|${r.engine}`, r.text);
      while (this.gone.size > 500) this.gone.delete(this.gone.keys().next().value!);
    }
    this.deps.db.transaction(() => {
      if (r.fts_rowid != null) this.deps.db.run('DELETE FROM attachment_fts WHERE rowid = ?', r.fts_rowid);
      this.deps.db.run('DELETE FROM attachment_text WHERE vault_id = ? AND path = ?', r.vault_id, r.path);
    });
  }

  /** FTS rows whose picture is gone with its vault (ON DELETE CASCADE reaches attachment_text only). */
  private sweep() {
    this.deps.db.run('DELETE FROM attachment_fts WHERE rowid NOT IN (SELECT fts_rowid FROM attachment_text WHERE fts_rowid IS NOT NULL)');
  }

  /** Forget everything read (the admin's "Neu erkennen"): the next turns read every picture again. */
  reset() {
    this.ctrl?.abort();
    this.gone.clear();
    this.pausedUntil = 0;
    this.downReason = null;
    this.deps.db.transaction(() => {
      this.deps.db.run('DELETE FROM attachment_text');
      this.deps.db.run('DELETE FROM attachment_fts');
    });
    this.counts = { total: this.counts.total, done: 0, failed: 0 };
  }

  /** The status with the engine asked now (availability, Tesseract's languages) – not only at the next turn. */
  async statusNow(): Promise<OcrStatusDTO> {
    const s = this.deps.settings();
    const engine = engineKey(s) ? this.deps.engine(s) : null;
    if (engine) {
      try {
        const check = await engine.check();
        this.lastCheck = { ok: check.ok, reason: check.ok ? undefined : check.reason, languages: check.languages ?? this.lastCheck.languages };
      } catch {
        /* the next turn reports it */
      }
    }
    return this.status();
  }

  status(): OcrStatusDTO {
    const s = this.deps.settings();
    return {
      engine: s.ocrEngine,
      available: s.ocrEngine !== 'off' && this.lastCheck.ok,
      ...(s.ocrEngine !== 'off' && !this.lastCheck.ok && this.lastCheck.reason ? { reason: this.lastCheck.reason } : {}),
      ...(s.ocrEngine !== 'off' && this.lastCheck.ok && this.downReason && Date.now() < this.pausedUntil ? { paused: { reason: this.downReason, until: new Date(this.pausedUntil).toISOString() } } : {}),
      languages: this.lastCheck.languages,
      total: this.counts.total,
      done: this.counts.done,
      failed: this.counts.failed,
      running: !!this.running,
      lastRunAt: this.lastRunAt,
    };
  }

  /**
   * Pictures of a vault whose text matches the query, best first – as search hits of kind `image`. Words, phrases
   * and alternatives as for notes; `-word` leaves pictures out; tag operators match no picture (they have no tags);
   * `path:`/`file:` narrow by path. Off: none. `hidden`: read-locked paths of the reader.
   */
  search(vaultId: string, query: string, limit: number, hidden: (path: string) => boolean): SearchHit[] {
    if (this.deps.settings().ocrEngine === 'off') return [];
    const clauses = parseSearchClauses(query).filter((c) => !c.tags.length && ftsQuery(c.text));
    if (!clauses.length) return [];
    const best = new Map<string, { path: string; text: string; score: number }>();
    for (const c of clauses) {
      let rows: { path: string; text: string; score: number }[];
      try {
        rows = this.deps.db.all(
          'SELECT a.path AS path, a.text AS text, bm25(attachment_fts) AS score FROM attachment_fts JOIN attachment_text a ON a.fts_rowid = attachment_fts.rowid WHERE attachment_fts MATCH ? AND a.vault_id = ? AND a.failed = 0 ORDER BY score LIMIT ?',
          ftsQuery(c.text),
          vaultId,
          limit * 2 + 20,
        );
      } catch {
        continue;
      }
      const lower = (s: string) => s.toLowerCase();
      for (const r of rows) {
        if (hidden(r.path) || hasExcluded(`${basename(r.path)}\n${r.text}`, c)) continue;
        if (c.path.length && !c.path.some((p) => lower(r.path).includes(lower(p)))) continue;
        if (c.file.length && !c.file.some((f) => lower(basename(r.path)).includes(lower(f)))) continue;
        if (c.notPath.some((p) => lower(r.path).includes(lower(p))) || c.notFile.some((f) => lower(basename(r.path)).includes(lower(f)))) continue;
        const had = best.get(r.path);
        if (!had || r.score < had.score) best.set(r.path, r);
      }
    }
    return [...best.values()]
      .sort((a, b) => a.score - b.score)
      .slice(0, limit)
      .map((r) => {
        const occurrences = findOccurrences(r.text, query.trim());
        const matches = matchSnippets(r.text, query.trim(), { max: 3, occurrences });
        const hit: SearchHit = { path: r.path, title: basename(r.path), snippet: matches[0]?.snippet ?? '', kind: 'image' };
        if (matches.length) {
          hit.matches = matches;
          hit.total = occurrences.length;
        }
        return hit;
      });
  }
}
