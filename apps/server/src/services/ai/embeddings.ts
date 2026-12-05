// Similar notes over embeddings (2.19, K4, like Smart Connections): a background index of note sections with their
// vectors (table ai_embed_notes / ai_embed_chunks) and a linear cosine search over them in memory.
import crypto from 'node:crypto';
import { looksLikeEmbeddingModel, noteTitle, type AiEmbeddingSettings, type EmbeddingModelOption, type EmbeddingStatusDTO, type SimilarNote, type SimilarNotesDTO } from '@vault/shared';
import { now, type Database } from '../../db.js';
import { CHUNK_DEFAULTS, chunkNote, type ChunkOptions, type NoteChunk } from './chunking.js';
import { googleOpenAiBase, headersFor, json, listModels, openaiBase, ProviderError, request, trim, type ConnectionConfig } from './providers.js';

/* ---------------- provider calls ---------------- */

/** Connection types that offer an embedding endpoint. */
export const EMBEDDING_PROVIDERS = ['ollama', 'openai', 'google'] as const;

/**
 * Vectors of `input` from the provider: Ollama `/api/embed` (batched), OpenAI-compatible `/v1/embeddings` (also
 * llama.cpp, vLLM, LM Studio, Gemini's OpenAI endpoint). Throws ProviderError on a failure or a malformed answer.
 */
export async function embedTexts(conn: ConnectionConfig, model: string, input: string[], signal: AbortSignal): Promise<number[][]> {
  let vectors: unknown;
  if (conn.type === 'ollama') {
    const res = await request(`${trim(conn.baseUrl)}/api/embed`, { method: 'POST', headers: json(headersFor(conn)), body: JSON.stringify({ model, input, truncate: true }), signal });
    vectors = ((await res.json()) as { embeddings?: unknown }).embeddings;
  } else if (conn.type === 'openai' || conn.type === 'google') {
    const base = conn.type === 'google' ? googleOpenAiBase(conn.baseUrl) : openaiBase(conn.baseUrl);
    const res = await request(`${base}/embeddings`, { method: 'POST', headers: json(headersFor(conn)), body: JSON.stringify({ model, input }), signal });
    const data = ((await res.json()) as { data?: { embedding?: unknown; index?: number }[] }).data;
    vectors = Array.isArray(data) ? [...data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).map((d) => d.embedding) : undefined;
  } else throw new ProviderError('Diese Verbindung bietet keine Embeddings an (nur Ollama und OpenAI-kompatible Dienste).');
  return checkVectors(vectors, input.length);
}

/** One vector per input, all of the same length, finite numbers only. */
export function checkVectors(vectors: unknown, count: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== count) throw new ProviderError('Die Antwort enthält nicht für jeden Abschnitt einen Vektor.');
  const dims = Array.isArray(vectors[0]) ? vectors[0].length : 0;
  if (!dims || dims > 8192) throw new ProviderError('Die Antwort enthält keine gültigen Vektoren.');
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== dims || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new ProviderError('Die Antwort enthält keine gültigen Vektoren.');
  }
  return vectors as number[][];
}

/** Unit vector as Float32 (cosine = dot product); a zero vector stays zero. */
export function unitVector(v: ArrayLike<number>): Float32Array {
  const out = new Float32Array(v.length);
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** Embedding models a connection lists (admin picker): Ollama reports the capability, else the name decides. */
export async function embeddingModels(conn: ConnectionConfig): Promise<EmbeddingModelOption[]> {
  if (!(EMBEDDING_PROVIDERS as readonly string[]).includes(conn.type)) return [];
  if (conn.type === 'ollama') {
    const res = await request(`${trim(conn.baseUrl)}/api/tags`, { headers: headersFor(conn), signal: AbortSignal.timeout(15_000) });
    const body = (await res.json()) as { models?: { name: string; model?: string; capabilities?: string[] }[] };
    return (body.models ?? [])
      .map((m) => ({ id: m.model ?? m.name, known: !!m.capabilities?.includes('embedding'), caps: m.capabilities }))
      .filter((m) => m.known || (!m.caps && looksLikeEmbeddingModel(m.id)))
      .map(({ id, known }) => ({ id, known }));
  }
  return (await listModels(conn)).filter((m) => looksLikeEmbeddingModel(m.id)).map((m) => ({ id: m.id, known: false }));
}

/* ---------------- the index ---------------- */

export interface EmbeddingOptions {
  /** Checks for changes this often. */
  tickMs: number;
  /** A vault is embedded again once its index stayed the same this long (no request per keystroke). */
  quietMs: number;
  /** Sections and characters per request at most. */
  batchInputs: number;
  batchChars: number;
  /** Requests at the same time. */
  parallel: number;
  /** Pause after each request (throttle). */
  throttleMs: number;
  /** After a failure the next run waits this long. */
  retryMs: number;
  /** Note text read per turn while scanning, then the event loop gets a turn. */
  scanChars: number;
  chunk: ChunkOptions;
}

export const EMBEDDING_DEFAULTS: EmbeddingOptions = { tickMs: 3000, quietMs: 8000, batchInputs: 16, batchChars: 24_000, parallel: 2, throttleMs: 25, retryMs: 60_000, scanChars: 2_000_000, chunk: CHUNK_DEFAULTS };

export interface EmbeddingDeps {
  db: Database;
  settings: () => AiEmbeddingSettings;
  connection: (id: string) => Promise<ConnectionConfig>;
  /** Paths under any password protection (read or write, unlocked or not): never embedded, never listed. */
  locked: (vaultId: string) => (path: string) => boolean;
  /** Changes with every write to a vault's index (Indexer.version). */
  version: (vaultId: string) => number;
  vaults: () => { id: string; name: string }[];
  log?: (msg: string, extra?: unknown) => void;
  /** Replaces the provider call (tests). */
  embed?: (model: string, input: string[], signal: AbortSignal) => Promise<number[][]>;
  options?: Partial<EmbeddingOptions>;
}

/** A semantic hit for the vault search (K2 can use it besides the full-text search). */
export interface SemanticHit extends SimilarNote {
  vaultId: string;
}

/** The vectors of a vault in memory: one Float32Array, a slot per note (dead slots are skipped, compacted later). */
interface VaultCache {
  key: string;
  dims: number;
  vecs: Float32Array;
  /** Sections used in `vecs`; slot of each section. */
  count: number;
  slotOf: Int32Array;
  /** Per slot: file id, first section, number of sections (0 = dead). */
  files: string[];
  start: number[];
  size: number[];
  index: Map<string, number>;
  dead: number;
  usedAt: number;
}

interface Job {
  vaultId: string;
  fileId: string;
  stamp: string | null;
}

const turn = () => new Promise<void>((r) => setImmediate(r));
const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');
/** Sections held in memory over all vaults at most (floats; ~320 MB): the least recently used vaults go first. */
const CACHE_FLOATS = 80_000_000;
/** Sections read per page when a vault's vectors are loaded. */
const LOAD_PAGE = 1000;

export class EmbeddingService {
  private o: EmbeddingOptions;
  private timer: NodeJS.Timeout | null = null;
  /** The model in use (`connection|model`), null when off. */
  private key: string | null = null;
  private running: Promise<void> | null = null;
  private ctrl: AbortController | null = null;
  private paused = false;
  private progress = { done: 0, total: 0 };
  private error: string | null = null;
  private lastRunAt: string | null = null;
  private retryAt = 0;
  /** Index version per vault that was embedded completely, the version last seen and since when. */
  private doneVersion = new Map<string, number>();
  private seen = new Map<string, { version: number; at: number }>();
  /** Vaults to embed again whatever their version says (rebuild). */
  private forced = new Set<string>();
  private protections = new Map<string, string>();
  private caches = new Map<string, VaultCache>();
  /** Notes changed since the vault's cache was built (applied at the next search). */
  private pending = new Map<string, Set<string>>();

  constructor(private deps: EmbeddingDeps) {
    this.o = { ...EMBEDDING_DEFAULTS, ...deps.options };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.o.tickMs);
    this.timer.unref();
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.ctrl?.abort();
  }

  /** Waits for the current run (tests). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  private modelKey(s: AiEmbeddingSettings): string | null {
    return s.enabled && s.connectionId && s.model ? `${s.connectionId}|${s.model}` : null;
  }

  private enabledVaults(s: AiEmbeddingSettings): string[] {
    const all = this.deps.vaults().map((v) => v.id);
    if (s.allVaults) return all;
    const picked = new Set(s.vaultIds);
    return all.filter((id) => picked.has(id));
  }

  /** Similar notes are offered in this vault. */
  vaultOn(vaultId: string): boolean {
    const s = this.deps.settings();
    return !!this.modelKey(s) && (s.allVaults ? true : s.vaultIds.includes(vaultId));
  }

  /** Some vault has similar notes. */
  anyOn(): boolean {
    const s = this.deps.settings();
    return !!this.modelKey(s) && (s.allVaults || s.vaultIds.length > 0);
  }

  /**
   * One check (timer): follows the settings (another model drops the cache and starts again, a vault taken out loses
   * its vectors), removes vectors of notes protected since, and starts a run for vaults whose index changed and then
   * stayed quiet. Never blocks: the run is asynchronous, one at a time.
   */
  tick() {
    const s = this.deps.settings();
    const key = this.modelKey(s);
    if (key !== this.key) {
      this.key = key;
      this.cancel();
      this.doneVersion.clear();
      this.caches.clear();
      this.pending.clear();
      this.error = null;
      this.retryAt = 0;
    }
    if (!key) return;
    const vaults = this.enabledVaults(s);
    const keep = new Set(vaults);
    // A vault taken out while a run goes on: nothing more of it goes to the model (M2).
    if (this.running && [...this.runVaults].some((v) => !keep.has(v))) this.cancel();
    this.dropOtherVaults(keep);
    for (const v of vaults) {
      const fp = this.deps.db.all<{ path: string; lock_read: number }>('SELECT path, lock_read FROM protections WHERE vault_id = ? ORDER BY path', v).map((r) => `${r.path}\0${r.lock_read}`).join('\n');
      if (this.protections.get(v) !== fp) {
        this.protections.set(v, fp);
        this.purgeProtected(v);
      }
    }
    if (this.running || this.paused || Date.now() < this.retryAt) return;
    const t = Date.now();
    const due = vaults.filter((v) => {
      const version = this.deps.version(v);
      const seen = this.seen.get(v);
      if (!seen || seen.version !== version) this.seen.set(v, { version, at: seen ? t : 0 });
      if (this.forced.has(v)) return true;
      return this.doneVersion.get(v) !== version && t - (this.seen.get(v)?.at ?? 0) >= this.o.quietMs;
    });
    if (!due.length) return;
    this.running = this.run(due, key).finally(() => {
      this.running = null;
    });
  }

  /** Stops the current run (it is picked up again later unless paused). */
  cancel() {
    this.ctrl?.abort();
  }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) this.cancel();
  }

  /** Embeds a vault (or all) from scratch: its vectors go now, the next check starts again. */
  rebuild(vaultId?: string) {
    const db = this.deps.db;
    if (vaultId) db.run('DELETE FROM ai_embed_notes WHERE vault_id = ?', vaultId);
    else db.run('DELETE FROM ai_embed_notes');
    for (const v of vaultId ? [vaultId] : this.deps.vaults().map((x) => x.id)) {
      this.dropCache(v);
      this.pending.delete(v);
      this.forced.add(v);
    }
    this.cancel();
    this.error = null;
    this.retryAt = 0;
    this.paused = false;
  }

  /** Vectors of protected notes go (a protection added since; a note moved into a protected folder). */
  purgeProtected(vaultId: string): number {
    const locked = this.deps.locked(vaultId);
    let n = 0;
    for (const r of this.deps.db.all<{ file_id: string; path: string }>('SELECT n.file_id, f.path FROM ai_embed_notes n JOIN files f ON f.id = n.file_id WHERE n.vault_id = ?', vaultId)) {
      if (!locked(r.path)) continue;
      this.deps.db.run('DELETE FROM ai_embed_notes WHERE file_id = ?', r.file_id);
      n++;
    }
    if (n) this.dropCache(vaultId);
    return n;
  }

  private dropOtherVaults(keep: Set<string>) {
    for (const r of this.deps.db.all<{ vault_id: string }>('SELECT DISTINCT vault_id FROM ai_embed_notes')) {
      if (keep.has(r.vault_id)) continue;
      this.deps.db.run('DELETE FROM ai_embed_notes WHERE vault_id = ?', r.vault_id);
      this.dropCache(r.vault_id);
    }
    // Taken in again later: embedded from scratch.
    for (const v of this.doneVersion.keys()) if (!keep.has(v)) this.doneVersion.delete(v);
  }

  /** Vaults of the run going on. */
  private runVaults = new Set<string>();

  /** A note may still go to the model: its vault is still picked, it exists and has no protection (M2, K3). */
  private allowed(job: Job): string | null {
    if (!this.vaultOn(job.vaultId)) return null;
    const path = this.deps.db.get<{ path: string }>('SELECT path FROM files WHERE id = ? AND vault_id = ?', job.fileId, job.vaultId)?.path;
    return path && !this.deps.locked(job.vaultId)(path) ? path : null;
  }

  private async run(vaults: string[], key: string) {
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.runVaults = new Set(vaults);
    const versions = new Map(vaults.map((v) => [v, this.deps.version(v)]));
    try {
      const jobs: Job[] = [];
      for (const v of vaults) jobs.push(...(await this.scan(v, key, ctrl.signal)));
      this.progress = { done: 0, total: jobs.length };
      if (jobs.length) await this.process(jobs, key, ctrl.signal);
      for (const v of vaults) {
        this.doneVersion.set(v, versions.get(v)!);
        this.forced.delete(v);
      }
      this.error = null;
    } catch (e) {
      if (ctrl.signal.aborted) return;
      this.error = e instanceof Error ? e.message : String(e);
      this.retryAt = Date.now() + this.o.retryMs;
      this.deps.log?.('embeddings failed', this.error);
    } finally {
      if (this.ctrl === ctrl) this.ctrl = null;
      this.lastRunAt = now();
    }
  }

  /** The note text the index holds (without frontmatter). */
  private body(vaultId: string, path: string): string | null {
    return this.deps.db.get<{ body: string }>('SELECT body FROM note_fts WHERE rowid = (SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?)', vaultId, path)?.body ?? null;
  }

  /** Sections of a note and the hash of what would be embedded. */
  private prepare(vaultId: string, path: string, key: string): { chunks: NoteChunk[]; hash: string } | null {
    const body = this.body(vaultId, path);
    if (body === null) return null;
    const chunks = chunkNote(noteTitle(path), body, this.o.chunk);
    return { chunks, hash: sha1(`${key}\0${chunks.map((c) => c.input).join('\0')}`) };
  }

  /**
   * The notes of a vault to embed: new ones, those embedded with another model and changed ones. Unchanged notes are
   * told by the stamp of the indexed file (note_stamps) without reading them, else by the hash of their sections.
   * Protected notes lose their vectors; rows of files that are no notes any more go.
   */
  private async scan(vaultId: string, key: string, signal: AbortSignal): Promise<Job[]> {
    const db = this.deps.db;
    const gone = db.run(
      'DELETE FROM ai_embed_notes WHERE vault_id = ? AND file_id NOT IN (SELECT f.id FROM files f JOIN note_props p ON p.vault_id = f.vault_id AND p.path = f.path WHERE f.vault_id = ?)',
      vaultId,
      vaultId,
    ).changes;
    if (Number(gone)) this.dropCache(vaultId);
    const rows = db.all<{ fileId: string; path: string; stamp: string | null; estamp: string | null; hash: string | null; model: string | null }>(
      `SELECT f.id AS fileId, p.path, s.stamp, e.stamp AS estamp, e.hash, e.model FROM note_props p
         JOIN files f ON f.vault_id = p.vault_id AND f.path = p.path
         LEFT JOIN note_stamps s ON s.vault_id = p.vault_id AND s.path = p.path
         LEFT JOIN ai_embed_notes e ON e.file_id = f.id
       WHERE p.vault_id = ?`,
      vaultId,
    );
    const locked = this.deps.locked(vaultId);
    const jobs: Job[] = [];
    let left = this.o.scanChars;
    for (const r of rows) {
      if (signal.aborted) throw new Error('aborted');
      if (locked(r.path)) {
        if (r.model) this.removeNote(vaultId, r.fileId);
        continue;
      }
      if (r.model !== key) {
        jobs.push({ vaultId, fileId: r.fileId, stamp: r.stamp });
        continue;
      }
      if (r.stamp && r.stamp === r.estamp) continue;
      const p = this.prepare(vaultId, r.path, key);
      if (!p) continue;
      left -= p.chunks.reduce((n, c) => n + c.input.length, 0);
      if (p.hash === r.hash) db.run('UPDATE ai_embed_notes SET stamp = ? WHERE file_id = ?', r.stamp, r.fileId);
      else jobs.push({ vaultId, fileId: r.fileId, stamp: r.stamp });
      if (left <= 0) {
        left = this.o.scanChars;
        await turn();
      }
    }
    return jobs;
  }

  private removeNote(vaultId: string, fileId: string) {
    this.deps.db.run('DELETE FROM ai_embed_notes WHERE file_id = ?', fileId);
    this.changed(vaultId, fileId);
  }

  /** The vault's cache is out of date as a whole: dropped, and a load running now is not kept. */
  private dropCache(vaultId: string) {
    this.caches.delete(vaultId);
    this.cacheGen.set(vaultId, (this.cacheGen.get(vaultId) ?? 0) + 1);
  }
  private cacheGen = new Map<string, number>();

  private changed(vaultId: string, fileId: string) {
    if (!this.caches.has(vaultId) && !this.pending.has(vaultId)) return;
    const set = this.pending.get(vaultId) ?? new Set<string>();
    set.add(fileId);
    this.pending.set(vaultId, set);
  }

  /**
   * Embeds the notes in groups (several small notes per request, a large note over several), `parallel` requests at
   * a time, a turn of the event loop between the steps. Each note is written when all its sections are back – if it
   * still exists, is still no protected note and the model is still the same.
   */
  private async process(jobs: Job[], key: string, signal: AbortSignal) {
    const s = this.deps.settings();
    const model = s.model;
    let conn: ConnectionConfig | null = null;
    const embed = async (input: string[]): Promise<number[][]> => {
      if (this.deps.embed) return checkVectors(await this.deps.embed(model, input, signal), input.length);
      conn ??= await this.deps.connection(s.connectionId);
      return embedTexts(conn, model, input, signal);
    };
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        if (signal.aborted) throw new Error('aborted');
        // A group: notes until the batch is full (at least one).
        const group: { job: Job; chunks: NoteChunk[]; hash: string }[] = [];
        let inputs = 0;
        let chars = 0;
        while (next < jobs.length) {
          const job = jobs[next];
          const path = this.allowed(job);
          const p = path ? this.prepare(job.vaultId, path, key) : null;
          const size = p ? p.chunks.reduce((n, c) => n + c.input.length, 0) : 0;
          if (p && group.length && (inputs + p.chunks.length > this.o.batchInputs || chars + size > this.o.batchChars)) break;
          next++;
          if (!p) {
            this.progress.done++;
            continue;
          }
          group.push({ job, ...p });
          inputs += p.chunks.length;
          chars += size;
        }
        if (!group.length) continue;
        // Sections in requests of `batchInputs`; before each request every note in it is checked again (a vault taken
        // out, a protection added meanwhile: its sections stay here, the note is not written).
        const items = group.flatMap((g, gi) => g.chunks.map((c) => ({ gi, input: c.input })));
        const vectors: (number[] | undefined)[] = [];
        const dropped = new Set<number>();
        for (let i = 0; i < items.length; i += this.o.batchInputs) {
          if (signal.aborted || this.key !== key) throw new Error('aborted');
          const part = items.slice(i, i + this.o.batchInputs).map((it, k) => ({ ...it, at: i + k }));
          for (const gi of new Set(part.map((it) => it.gi))) if (!dropped.has(gi) && !this.allowed(group[gi].job)) dropped.add(gi);
          const send = part.filter((it) => !dropped.has(it.gi));
          if (!send.length) continue;
          const got = await embed(send.map((it) => it.input));
          send.forEach((it, k) => (vectors[it.at] = got[k]));
          if (this.o.throttleMs) await new Promise((r) => setTimeout(r, this.o.throttleMs));
        }
        if (signal.aborted || this.key !== key) throw new Error('aborted');
        let at = 0;
        group.forEach((g, gi) => {
          const own = vectors.slice(at, at + g.chunks.length);
          at += g.chunks.length;
          this.progress.done++;
          if (!dropped.has(gi) && own.length === g.chunks.length && own.every(Boolean)) this.write(g.job, key, g.chunks, own as number[][], g.hash);
        });
        await turn();
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, this.o.parallel) }, worker));
  }

  private write(job: Job, key: string, chunks: NoteChunk[], vectors: number[][], hash: string) {
    const db = this.deps.db;
    // Protected meanwhile, its vault taken out (or gone): nothing is stored.
    const path = this.allowed(job);
    if (!path || !db.get('SELECT 1 FROM note_props WHERE vault_id = ? AND path = ?', job.vaultId, path)) return;
    const dims = vectors[0]?.length ?? 0;
    if (!dims) return;
    db.transaction(() => {
      db.run('DELETE FROM ai_embed_notes WHERE file_id = ?', job.fileId);
      db.run('INSERT INTO ai_embed_notes (file_id, vault_id, model, dims, stamp, hash, chunks, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', job.fileId, job.vaultId, key, dims, job.stamp, hash, chunks.length, now());
      chunks.forEach((c, i) => {
        const v = unitVector(vectors[i]);
        db.run('INSERT INTO ai_embed_chunks (file_id, idx, heading, snippet, vec) VALUES (?, ?, ?, ?, ?)', job.fileId, i, c.heading, c.snippet, Buffer.from(v.buffer, v.byteOffset, v.byteLength));
      });
    });
    this.changed(job.vaultId, job.fileId);
  }

  /* ---------------- search ---------------- */

  /** Caches being loaded (one load per vault and model, shared by the searches waiting for it). */
  private loading = new Map<string, Promise<VaultCache>>();

  /**
   * Loads a vault's vectors in pages (keyset over note and section), a turn of the event loop between them: 50 000
   * sections of 768 floats are ~150 MB, read at once that blocked the server for seconds.
   */
  private async load(vaultId: string, key: string): Promise<VaultCache> {
    const c: VaultCache = { key, dims: 0, vecs: new Float32Array(0), count: 0, slotOf: new Int32Array(0), files: [], start: [], size: [], index: new Map(), dead: 0, usedAt: 0 };
    // Changes from now on are applied after the load (`changed` sees no cache yet: remember them here).
    const changed = new Set<string>();
    this.pending.set(vaultId, changed);
    // Sized once: growing a 150 MB array while loading copied it again and again (~0.5 s blocks).
    const size = this.deps.db.get<{ n: number; dims: number | null }>('SELECT SUM(n.chunks) AS n, MAX(n.dims) AS dims FROM ai_embed_notes n WHERE n.vault_id = ? AND n.model = ?', vaultId, key);
    if (size?.n && size.dims) {
      c.dims = size.dims;
      c.vecs = new Float32Array(size.n * size.dims);
      c.slotOf = new Int32Array(size.n);
    }
    let file = '';
    let idx = -1;
    for (;;) {
      const rows = this.deps.db.all<{ file_id: string; idx: number; vec: Uint8Array }>(
        `SELECT c.file_id, c.idx, c.vec FROM ai_embed_chunks c JOIN ai_embed_notes n ON n.file_id = c.file_id
          WHERE n.vault_id = ? AND n.model = ? AND (c.file_id > ? OR (c.file_id = ? AND c.idx > ?)) ORDER BY c.file_id, c.idx LIMIT ?`,
        vaultId,
        key,
        file,
        file,
        idx,
        LOAD_PAGE,
      );
      this.append(c, rows);
      if (rows.length < LOAD_PAGE) break;
      file = rows[rows.length - 1].file_id;
      idx = rows[rows.length - 1].idx;
      await turn();
    }
    return c;
  }

  /** The vault's vectors in memory, brought up to date with the notes changed since. */
  private async cache(vaultId: string): Promise<VaultCache | null> {
    const key = this.key ?? this.modelKey(this.deps.settings());
    if (!key) return null;
    let c = this.caches.get(vaultId);
    if (c && c.key !== key) c = undefined;
    if (!c) {
      const id = `${vaultId}\0${key}`;
      let p = this.loading.get(id);
      if (!p) {
        const gen = this.cacheGen.get(vaultId) ?? 0;
        p = this.load(vaultId, key).finally(() => this.loading.delete(id));
        this.loading.set(id, p);
        const loaded = await p;
        // Dropped meanwhile (another model, vectors purged): not kept, but still answers this search.
        if (this.modelKey(this.deps.settings()) === key && (this.cacheGen.get(vaultId) ?? 0) === gen) {
          this.caches.set(vaultId, loaded);
          this.evict(vaultId);
        }
      }
      c = await p;
    }
    {
      const changed = this.pending.get(vaultId);
      if (changed?.size) {
        this.pending.delete(vaultId);
        for (const id of changed) {
          const slot = c.index.get(id);
          if (slot !== undefined) {
            c.dead += c.size[slot];
            c.size[slot] = 0;
            c.index.delete(id);
          }
          this.append(c, this.deps.db.all<{ file_id: string; vec: Uint8Array }>('SELECT c.file_id, c.vec FROM ai_embed_chunks c JOIN ai_embed_notes n ON n.file_id = c.file_id WHERE c.file_id = ? AND n.model = ? ORDER BY c.idx', id, c.key));
        }
        if (c.dead > c.count / 4) this.compact(c);
      }
    }
    c.usedAt = Date.now();
    return c;
  }

  /** Adds sections (ordered by note) at the end of the cache. */
  private append(c: VaultCache, rows: { file_id: string; vec: Uint8Array }[]) {
    if (!rows.length) return;
    if (!c.dims) c.dims = rows[0].vec.byteLength / 4;
    const dims = c.dims;
    const need = (c.count + rows.length) * dims;
    if (need > c.vecs.length) {
      const grown = new Float32Array(Math.max(need, Math.floor(c.vecs.length * 1.5)));
      grown.set(c.vecs.subarray(0, c.count * dims));
      c.vecs = grown;
      const slots = new Int32Array(Math.max(c.count + rows.length, Math.floor(c.slotOf.length * 1.5)));
      slots.set(c.slotOf.subarray(0, c.count));
      c.slotOf = slots;
    }
    // A note whose sections went over two pages goes on in its slot.
    let slot = c.files.length - 1;
    let file = slot >= 0 && c.size[slot] ? c.files[slot] : '';
    for (const r of rows) {
      if (r.vec.byteLength !== dims * 4) continue;
      if (r.file_id !== file) {
        file = r.file_id;
        slot = c.files.length;
        c.files.push(file);
        c.start.push(c.count);
        c.size.push(0);
        c.index.set(file, slot);
      }
      // A view where the BLOB's bytes are aligned, else a copy.
      const v = r.vec.byteOffset % 4 === 0 ? new Float32Array(r.vec.buffer, r.vec.byteOffset, dims) : new Float32Array(r.vec.buffer.slice(r.vec.byteOffset, r.vec.byteOffset + r.vec.byteLength));
      c.vecs.set(v, c.count * dims);
      c.slotOf[c.count] = slot;
      c.size[slot]++;
      c.count++;
    }
  }

  /** Drops the sections of dead slots. */
  private compact(c: VaultCache) {
    const dims = c.dims;
    const vecs = new Float32Array(Math.max(1, c.count - c.dead) * dims);
    const slotOf = new Int32Array(Math.max(1, c.count - c.dead));
    const files: string[] = [];
    const start: number[] = [];
    const size: number[] = [];
    const index = new Map<string, number>();
    let n = 0;
    for (let s = 0; s < c.files.length; s++) {
      if (!c.size[s]) continue;
      const slot = files.length;
      files.push(c.files[s]);
      start.push(n);
      size.push(c.size[s]);
      index.set(c.files[s], slot);
      vecs.set(c.vecs.subarray(c.start[s] * dims, (c.start[s] + c.size[s]) * dims), n * dims);
      slotOf.fill(slot, n, n + c.size[s]);
      n += c.size[s];
    }
    Object.assign(c, { vecs, slotOf, files, start, size, index, count: n, dead: 0 });
  }

  /** Keeps the caches under CACHE_FLOATS (least recently used vaults go; never `keep`). */
  private evict(keep: string) {
    let total = 0;
    for (const c of this.caches.values()) total += c.vecs.length;
    const order = [...this.caches].filter(([v]) => v !== keep).sort((a, b) => a[1].usedAt - b[1].usedAt);
    for (const [v, c] of order) {
      if (total <= CACHE_FLOATS) break;
      total -= c.vecs.length;
      this.dropCache(v);
    }
  }

  /** Best cosine per note (slot) to `q`, and which section it was. Linear over all sections. */
  private scores(c: VaultCache, q: Float32Array): { best: Float32Array; at: Int32Array } {
    const best = new Float32Array(c.files.length).fill(-2);
    const at = new Int32Array(c.files.length).fill(-1);
    const { dims, vecs, slotOf, size } = c;
    for (let i = 0, off = 0; i < c.count; i++, off += dims) {
      const slot = slotOf[i];
      if (!size[slot]) continue;
      // Four at a time (about twice as fast in V8 as the plain loop).
      let d0 = 0;
      let d1 = 0;
      let d2 = 0;
      let d3 = 0;
      let k = 0;
      for (; k + 3 < dims; k += 4) {
        d0 += vecs[off + k] * q[k];
        d1 += vecs[off + k + 1] * q[k + 1];
        d2 += vecs[off + k + 2] * q[k + 2];
        d3 += vecs[off + k + 3] * q[k + 3];
      }
      for (; k < dims; k++) d0 += vecs[off + k] * q[k];
      const dot = d0 + d1 + d2 + d3;
      if (dot > best[slot]) {
        best[slot] = dot;
        at[slot] = i - c.start[slot];
      }
    }
    return { best, at };
  }

  /** Notes in score order with their path, left out what `skip` says; at most `limit`. */
  private pick(vaultId: string, c: VaultCache, q: Float32Array, limit: number, skip: (path: string, fileId: string) => boolean): SimilarNote[] {
    const { best, at } = this.scores(c, q);
    const order = Array.from(best.keys()).filter((s) => at[s] >= 0).sort((a, b) => best[b] - best[a]);
    const out: SimilarNote[] = [];
    for (const s of order) {
      if (out.length >= limit) break;
      const fileId = c.files[s];
      const path = this.deps.db.get<{ path: string }>('SELECT path FROM files WHERE id = ? AND vault_id = ?', fileId, vaultId)?.path;
      if (!path || skip(path, fileId)) continue;
      const chunk = this.deps.db.get<{ heading: string; snippet: string }>('SELECT heading, snippet FROM ai_embed_chunks WHERE file_id = ? AND idx = ?', fileId, at[s]);
      out.push({ path, title: noteTitle(path), score: Math.round(Math.max(0, best[s]) * 100) / 100, snippet: chunk?.snippet ?? '', heading: chunk?.heading ?? '' });
    }
    return out;
  }

  /**
   * Notes similar to `path` (K4): the mean of its section vectors against every section of the vault, a note scores
   * with its best section. Left out: the note itself, protected notes (never embedded; checked again), what `hidden`
   * hides for the user and `exclude` (notes it links already).
   */
  async similar(vaultId: string, path: string, o: { limit: number; hidden: (path: string) => boolean; exclude?: ReadonlySet<string> }): Promise<SimilarNotesDTO> {
    if (!this.vaultOn(vaultId)) return { state: 'off', items: [] };
    const locked = this.deps.locked(vaultId);
    if (locked(path)) return { state: 'protected', items: [] };
    const fileId = this.deps.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, path)?.id;
    const c = await this.cache(vaultId);
    const slot = fileId && c ? c.index.get(fileId) : undefined;
    if (!c || slot === undefined || !c.size[slot]) return { state: 'pending', items: [] };
    const mean = new Float32Array(c.dims);
    for (let i = c.start[slot]; i < c.start[slot] + c.size[slot]; i++) for (let k = 0; k < c.dims; k++) mean[k] += c.vecs[i * c.dims + k];
    const q = unitVector(mean);
    const items = this.pick(vaultId, c, q, o.limit, (p, id) => id === fileId || locked(p) || o.hidden(p) || !!o.exclude?.has(p));
    return { state: 'ready', items };
  }

  /**
   * Semantic search over vaults (interface for the vault knowledge, K2): `query` is embedded with the current model,
   * the best notes of each vault (protected ones never, `hidden` per vault for the user) come back by score.
   */
  async semanticSearch(vaultIds: string[], query: string, o: { limit: number; hidden: (vaultId: string) => (path: string) => boolean; signal?: AbortSignal }): Promise<SemanticHit[]> {
    const s = this.deps.settings();
    const key = this.modelKey(s);
    const on = vaultIds.filter((v) => this.vaultOn(v));
    if (!key || !on.length || !query.trim()) return [];
    const signal = o.signal ?? AbortSignal.timeout(30_000);
    const [vec] = this.deps.embed ? checkVectors(await this.deps.embed(s.model, [query.slice(0, 4000)], signal), 1) : await embedTexts(await this.deps.connection(s.connectionId), s.model, [query.slice(0, 4000)], signal);
    const q = unitVector(vec);
    const hits: SemanticHit[] = [];
    for (const v of on) {
      const c = await this.cache(v);
      if (!c || c.dims !== q.length) continue;
      const locked = this.deps.locked(v);
      const hidden = o.hidden(v);
      hits.push(...this.pick(v, c, q, o.limit, (p) => locked(p) || hidden(p)).map((h) => ({ ...h, vaultId: v })));
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, o.limit);
  }

  /* ---------------- admin ---------------- */

  status(): EmbeddingStatusDTO {
    const s = this.deps.settings();
    const key = this.modelKey(s);
    const on = new Set(key ? this.enabledVaults(s) : []);
    const db = this.deps.db;
    return {
      enabled: !!key,
      model: s.model,
      running: !!this.running,
      paused: this.paused,
      done: this.progress.done,
      total: this.progress.total,
      error: this.error,
      lastRunAt: this.lastRunAt,
      vaults: this.deps.vaults().map((v) => {
        const locked = on.has(v.id) ? this.deps.locked(v.id) : () => false;
        const paths = db.all<{ path: string }>('SELECT path FROM note_props WHERE vault_id = ?', v.id);
        const size = db.get<{ chunks: number; bytes: number | null }>('SELECT COUNT(*) AS chunks, SUM(length(c.vec)) AS bytes FROM ai_embed_chunks c JOIN ai_embed_notes n ON n.file_id = c.file_id WHERE n.vault_id = ? AND n.model = ?', v.id, key ?? '');
        return {
          vaultId: v.id,
          name: v.name,
          on: on.has(v.id),
          notes: paths.length,
          embedded: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_embed_notes WHERE vault_id = ? AND model = ?', v.id, key ?? '')?.n ?? 0,
          protectedNotes: paths.filter((p) => locked(p.path)).length,
          chunks: size?.chunks ?? 0,
          bytes: size?.bytes ?? 0,
        };
      }),
    };
  }
}
