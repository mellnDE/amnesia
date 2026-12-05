// Preview of chat files (2.23, Paket C): Office files, tables and text turned into JSON the preview panel shows.
// Uploads and files made by tools are cached next to the file (DATA_DIR/ai-files/<id>.preview.json, removed with
// it); workspace files in a small memory cache keyed by their content. Limits: file size, zip bombs, time (S-89).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AI_PREVIEW_MAX_COLS, AI_PREVIEW_MAX_ROWS, previewFormat, previewLang, type AiFilePreview, type AiPreviewSheet } from '@vault/shared';
import { PreviewError, ZipReader, ZIP_LIMITS } from './file-preview-zip.js';
import { docxPreview, pptxPreview, xlsxPreview } from './file-preview-office.js';
import { WorkerPool, workerScript, type WorkerResult } from '../worker-pool.js';

export const PREVIEW_LIMITS = {
  /** Largest Office file converted. */
  officeBytes: 40 * 1024 * 1024,
  /** Text shown of a text or code file (bytes). */
  textBytes: 500 * 1024,
  /** csv/tsv read at most (bytes; the rest counts as cut). */
  csvBytes: 10 * 1024 * 1024,
  /** Time for one conversion. */
  ms: 20_000,
  /** Heap of a conversion worker (2.24, F1-01). */
  heapMb: 512,
  /** Conversions running at once, and waiting at most (more: "busy", tried again later). */
  workers: 2,
  queue: 64,
  /** A conversion that ran out of time is tried again only after this long (F1-13). */
  retryMs: 3_600_000,
};

/** Bumped when the JSON changes shape: older cache files are made again. */
const CACHE_VERSION = 1;

export interface PreviewInput {
  data: Buffer;
  name: string;
  mime?: string;
  kind?: string;
}

/** Jobs of the conversion worker (preview-worker.ts). */
export type PreviewJob =
  | { op: 'preview'; data: Uint8Array; name: string; mime?: string; kind?: string; ms: number }
  | { op: 'pdfText'; data: Uint8Array; ms: number }
  | { op: 'pdfSvg'; data: Uint8Array; ms: number };

let pool: WorkerPool<PreviewJob, unknown> | null = null;
const previewPool = () => (pool ??= new WorkerPool<PreviewJob, unknown>({ script: () => workerScript(import.meta.url, 'preview-worker'), size: PREVIEW_LIMITS.workers, heapMb: PREVIEW_LIMITS.heapMb, queueMax: PREVIEW_LIMITS.queue }));

/**
 * Runs a conversion in a worker thread (2.24, F1-01): Office files, csv, PDF text and PDF thumbnails never run in the
 * event loop. At most `ms` (the worker is terminated then), a heap limit, a few at once.
 */
export function runPreviewJob<T>(job: PreviewJob): Promise<WorkerResult<T>> {
  return previewPool().run(job, job.ms + 250) as Promise<WorkerResult<T>>;
}

/** Ends the workers (tests). */
export async function closePreviewWorkers() {
  await pool?.close();
  pool = null;
}

/** Formats converted in the worker: everything else is a cheap look at the bytes. */
const HEAVY = new Set(['docx', 'xlsx', 'pptx', 'csv']);

/**
 * Converts one file. Never throws: what cannot be shown comes back as `{ kind: 'none', reason }`. Office files and
 * csv go through the worker; `timeout` means ran out of time (or the workers were busy), `too-large` also a worker
 * that ran out of memory.
 */
export async function buildPreview(f: PreviewInput, ms = PREVIEW_LIMITS.ms): Promise<AiFilePreview> {
  return (await previewOf(f, ms)).preview;
}

/** The preview and whether its failure was the server's state (workers busy or missing): such a result is not remembered. */
async function previewOf(f: PreviewInput, ms: number): Promise<{ preview: AiFilePreview; transient: boolean }> {
  const isPdf = f.data.subarray(0, 5).toString('ascii') === '%PDF-';
  if (isPdf || !HEAVY.has(previewFormat(f.name, f.mime ?? '', f.kind ?? '')) || !f.data.length) return { preview: await previewInline(f, Date.now() + ms), transient: false };
  if (ms <= 0) return { preview: { kind: 'none', reason: 'timeout' }, transient: true };
  const r = await runPreviewJob<AiFilePreview>({ op: 'preview', data: f.data, name: f.name, mime: f.mime, kind: f.kind, ms });
  if (r.ok) return { preview: r.value, transient: false };
  if (r.reason === 'crash') return { preview: { kind: 'none', reason: 'too-large' }, transient: false };
  return { preview: { kind: 'none', reason: r.reason === 'unavailable' ? 'error' : 'timeout' }, transient: r.reason !== 'timeout' };
}

/** The conversion itself, in this thread (the worker calls it). Never throws. */
export async function previewInline(f: PreviewInput, deadline: number): Promise<AiFilePreview> {
  try {
    return await convert(f, deadline);
  } catch (e) {
    return { kind: 'none', reason: e instanceof PreviewError ? e.reason : 'error' };
  }
}

async function convert(f: PreviewInput, deadline: number): Promise<AiFilePreview> {
  const { name } = f;
  const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data);
  if (!data.length) return { kind: 'none', reason: 'empty' };
  const isPdf = data.subarray(0, 5).toString('ascii') === '%PDF-';
  const format = previewFormat(name, f.mime ?? '', f.kind ?? '');
  if (format === 'image') return { kind: 'image' };
  if (isPdf) return { kind: 'pdf' };
  if (format === 'docx' || format === 'xlsx' || format === 'pptx') {
    if (data.length > PREVIEW_LIMITS.officeBytes) return { kind: 'none', reason: 'too-large' };
    const zip = new ZipReader(data, ZIP_LIMITS);
    return format === 'docx' ? await docxPreview(data, zip, deadline) : format === 'xlsx' ? await xlsxPreview(zip, deadline) : await pptxPreview(zip, deadline);
  }
  if (format === 'legacy') return { kind: 'none', reason: 'legacy' };
  if (format === 'archive') return { kind: 'none', reason: 'unsupported' };
  if (format === 'csv') return csvPreview(data, name);
  // Text, code, Markdown – or a file without a known extension that is text (also a PDF kept only as its text).
  if (looksBinary(data)) return { kind: 'none', reason: 'unsupported' };
  const truncated = data.length > PREVIEW_LIMITS.textBytes;
  let text = decodeText(truncated ? data.subarray(0, PREVIEW_LIMITS.textBytes) : data);
  // A cut in the middle of a character leaves a replacement sign at the end.
  if (truncated) text = text.replace(/�+$/, '');
  return { kind: 'text', text, lang: format === 'markdown' ? 'markdown' : previewLang(name), truncated, ...(format === 'markdown' ? { markdown: true } : {}) };
}

/** NUL bytes or many replacement characters in the first 8 KB: not text. */
function looksBinary(data: Buffer): boolean {
  const head = data.subarray(0, 8000);
  if (head.includes(0)) return true;
  const s = head.toString('utf8');
  return (s.match(/�/g)?.length ?? 0) > Math.max(8, s.length / 50) && !isLatin1Text(head);
}

const isLatin1Text = (b: Buffer) => !b.some((x) => x < 9 || (x > 13 && x < 32));

/** UTF-8 (without BOM); Windows-1252 when it is not valid UTF-8 (csv exports of Excel). */
function decodeText(data: Buffer): string {
  let s = data.toString('utf8');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  if ((s.match(/�/g)?.length ?? 0) > 3) {
    try {
      return new TextDecoder('windows-1252').decode(data);
    } catch {
      return s;
    }
  }
  return s;
}

/* ---------------- csv / tsv ---------------- */

const DELIMITERS = [';', ',', '\t', '|'];

/** The delimiter of a csv: the candidate found most consistently in the first lines (outside quotes). */
export function detectDelimiter(text: string, fallback = ','): string {
  const lines: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length && lines.length < 30; i++) {
    const ch = text[i];
    if (ch === '"') quoted = !quoted;
    if ((ch === '\n' || ch === '\r') && !quoted) {
      if (cur.trim()) lines.push(cur);
      cur = '';
      continue;
    }
    if (!quoted) cur += ch;
  }
  if (cur.trim() && lines.length < 30) lines.push(cur);
  let best = fallback;
  let bestScore = 0;
  for (const d of DELIMITERS) {
    const counts = lines.map((l) => l.split(d).length - 1);
    if (!counts.length || !counts[0]) continue;
    const same = counts.filter((c) => c === counts[0]).length;
    const score = same * 1000 + counts[0];
    if (score > bestScore) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** Rows of a csv (RFC 4180 quotes); calls `row` for each, stops when it returns false. */
export function parseCsv(text: string, delimiter: string, row: (cells: string[]) => boolean | void) {
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const n = text.length;
  const end = () => {
    cells.push(cell);
    cell = '';
    const r = cells;
    cells = [];
    return row(r);
  };
  while (i < n) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (end() === false) return;
    } else cell += ch;
    i++;
  }
  if (cell !== '' || cells.length) end();
}

const NUMERIC = /^[-+−]?(?:\d{1,3}(?:[.,  ]\d{3})+|\d+)(?:[.,]\d+)?\s?(?:%|€|\$)?$/;

export function csvPreview(data: Buffer, name: string): AiFilePreview {
  const cut = data.length > PREVIEW_LIMITS.csvBytes;
  let text = decodeText(cut ? data.subarray(0, PREVIEW_LIMITS.csvBytes) : data);
  // A cut file ends with a broken line: it is dropped.
  if (cut) text = text.slice(0, Math.max(0, text.lastIndexOf('\n')));
  const delimiter = detectDelimiter(text, /\.tsv$/i.test(name) ? '\t' : ',');
  const rows: string[][] = [];
  const numeric: number[][] = [];
  let total = 0;
  let cols = 0;
  parseCsv(text, delimiter, (cells) => {
    if (cells.length === 1 && cells[0] === '') return;
    total++;
    if (cells.length > cols) cols = cells.length;
    if (rows.length >= AI_PREVIEW_MAX_ROWS) return;
    const shown = cells.slice(0, AI_PREVIEW_MAX_COLS).map((c) => (c.length > 2000 ? `${c.slice(0, 2000)}…` : c));
    rows.push(shown);
    numeric.push(shown.flatMap((c, i) => (NUMERIC.test(c.trim()) ? [i] : [])));
  });
  if (!total) return { kind: 'none', reason: 'empty' };
  const width = Math.min(cols, AI_PREVIEW_MAX_COLS);
  for (const r of rows) while (r.length < width) r.push('');
  const sheet: AiPreviewSheet = { name, rows, numeric, truncated: cut || total > AI_PREVIEW_MAX_ROWS || cols > AI_PREVIEW_MAX_COLS, totalRows: total, cols };
  return { kind: 'table', sheets: [sheet], delimiter };
}

/* ---------------- cache ---------------- */

/** A cached preview: `retryAt` marks a conversion that ran out of time (tried again after PREVIEW_LIMITS.retryMs). */
interface CacheEntry {
  v: number;
  preview: AiFilePreview;
  retryAt?: number;
}

/** The cached preview of a stored file (null: none, outdated, or a failed try that may be repeated now). */
export function cachedPreview(dir: string, id: string): AiFilePreview | null {
  if (!/^[\w-]{1,64}$/.test(id)) return null;
  try {
    const hit = JSON.parse(fs.readFileSync(path.join(dir, `${id}.preview.json`), 'utf8')) as CacheEntry;
    if (hit.v !== CACHE_VERSION || !hit.preview) return null;
    if (hit.retryAt && Date.now() >= hit.retryAt) return null;
    return hit.preview;
  } catch {
    return null;
  }
}

/**
 * Remembers the preview of a stored file next to it (`<id>.preview.json`). A timeout is kept with a time to try
 * again (F1-13: a "bomb" is not converted at every view or search); false when nothing was written.
 */
export function storePreview(dir: string, id: string, preview: AiFilePreview): boolean {
  if (!/^[\w-]{1,64}$/.test(id)) return false;
  const timeout = preview.kind === 'none' && preview.reason === 'timeout';
  const entry: CacheEntry = { v: CACHE_VERSION, preview, ...(timeout ? { retryAt: Date.now() + PREVIEW_LIMITS.retryMs } : {}) };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${id}.preview.json`), JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

/** A stored file for a preview: given, or read only when the cache has nothing (F1-10). */
export type PreviewSource = PreviewInput | (() => PreviewInput);

/**
 * Previews of chat files with their caches. `dir` is DATA_DIR/ai-files: an upload's preview lies next to it as
 * `<id>.preview.json` (AiFiles.remove deletes it with the file). `stored(id)` is told when a cache file was written
 * (its bytes count to the user's space, F1-08).
 */
export class FilePreviews {
  /** Workspace files change with every code run: cached by chat, path and content hash, the last few only. */
  private memory = new Map<string, AiFilePreview>();

  constructor(
    private dir: string,
    private stored?: (id: string) => void,
  ) {}

  /** The cached preview of a stored file, without reading it (null: not cached, or to be tried again). */
  cached(id: string): AiFilePreview | null {
    return cachedPreview(this.dir, id);
  }

  /** The preview of a stored chat file; `file` was read (or is read) with the owner check (AiFiles.fileData). */
  async forFile(id: string, file: PreviewSource): Promise<AiFilePreview> {
    if (!/^[\w-]{1,64}$/.test(id)) return { kind: 'none', reason: 'error' };
    const hit = cachedPreview(this.dir, id);
    if (hit) return hit;
    const { preview, transient } = await previewOf(typeof file === 'function' ? file() : file, PREVIEW_LIMITS.ms);
    // Busy workers may be free in a moment: not kept.
    if (!transient && storePreview(this.dir, id, preview)) this.stored?.(id);
    return preview;
  }

  /** The preview of a workspace file (already read with the owner check). */
  async forWorkspace(chatId: string, rel: string, file: PreviewInput): Promise<AiFilePreview> {
    const key = `${chatId}\0${rel}\0${crypto.createHash('sha1').update(file.data).digest('hex')}`;
    const hit = this.memory.get(key);
    if (hit) return hit;
    const preview = await buildPreview(file);
    this.memory.set(key, preview);
    while (this.memory.size > 16) this.memory.delete(this.memory.keys().next().value!);
    return preview;
  }
}

/* ---------------- plain text ---------------- */

/** Characters of text taken from one preview (as many as an upload's text, file-store TEXT_LIMIT). */
export const PREVIEW_TEXT_MAX = 200_000;

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Text of the cleaned HTML of a docx preview: blocks on their own lines, table cells by tabs, pictures left out. */
export function htmlToText(html: string): string {
  return html
    .replace(/<img\b[^>]*>/gi, '')
    .replace(/<\/(?:td|th)>\s*/gi, '\t')
    .replace(/<li\b[^>]*>/gi, '- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|h[1-6]|li|tr|blockquote|pre|table|caption|ul|ol)>/gi, '\n')
    .replace(/<hr\b[^>]*>/gi, '\n---\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\t+\n/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Plain text of a preview (2.24: what `files_read` and `files_search` see of Office files and tables): Word as text,
 * sheets as tab-separated rows, slides with their numbers. Null when the preview has no text (pictures, PDFs, none).
 * At most `max` characters.
 */
export function previewToText(p: AiFilePreview, max = PREVIEW_TEXT_MAX): string | null {
  let out: string;
  if (p.kind === 'text') out = p.text + (p.truncated ? '\n[… gekürzt]' : '');
  else if (p.kind === 'html') out = htmlToText(p.html) + (p.truncated ? '\n[… gekürzt]' : '');
  else if (p.kind === 'table') {
    const parts: string[] = [];
    let length = 0;
    for (const sheet of p.sheets) {
      if (length > max) break;
      const lines = sheet.rows.map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, ' ')).join('\t').replace(/\t+$/, ''));
      const head = p.sheets.length > 1 || !p.delimiter ? `## Tabelle: ${sheet.name}\n` : '';
      const more = sheet.truncated ? `\n[… gekürzt: ${sheet.totalRows} Zeilen, ${sheet.cols} Spalten insgesamt]` : '';
      const text = `${head}${lines.join('\n')}${more}`;
      parts.push(text);
      length += text.length;
    }
    out = parts.join('\n\n');
  } else if (p.kind === 'slides') {
    out = p.slides.map((s) => [`--- Folie ${s.n}${s.title ? `: ${s.title}` : ''} ---`, ...s.texts].join('\n')).join('\n\n');
    if (p.total > p.slides.length) out += `\n\n[… ${p.total - p.slides.length} weitere Folien nicht gelesen]`;
  } else return null;
  out = out.trim();
  if (!out) return null;
  return out.length > max ? `${out.slice(0, max)}\n[… gekürzt]` : out;
}
