import path from 'node:path';
import { HEADING_ID_PREFIX, IMAGE_EXTENSIONS, createLinkResolver, renderMarkdown, slugifyHeading, type MathJob } from '@vault/markdown';
import { extname, isMarkdown } from '@vault/shared';
import { WorkerPool, workerScript, type WorkerResult } from './worker-pool.js';

/*
 * One render pass of a note in an export (R2-P02): the same function in the event loop (small notes) and in the
 * export worker (large ones) – the worker gets everything the callbacks need as data, so both give the same HTML.
 */

export type Resolve = (t: string, f?: string) => string | null;

/**
 * - `document`: one self-contained HTML file (HTML page, PDF). Notes of the document link to their section; images
 *   get a token (`__vault_asset_N__`, index into `wanted`) that becomes a data URI afterwards.
 * - `site`: a page of the static mini-site (ZIP-HTML): links and images relative to the page.
 */
export type ExportRenderMode = 'document' | 'site';

export interface ExportRenderEnv {
  resolve: Resolve;
  readNote: (p: string) => string | null;
  /** document: a file of the export (images are inlined only then). */
  isVisible: (p: string) => boolean;
  /** document: a note of this document (links go to its section). */
  inScope: (p: string) => boolean;
}

export interface ExportRenderOut {
  html: string;
  mathJobs: MathJob[];
  /** document: `wanted` with the images of this pass added (tokens are indexes); site: the files the page uses, in order. */
  assets: string[];
}

export const toHtmlPath = (p: string) => p.replace(/\.md$/i, '.html');

/** Link from page `from` to `to` inside the mini-site. */
export const relLink = (from: string, to: string) => {
  const r = path.posix.relative(path.posix.dirname(from), to) || path.posix.basename(to);
  return r.split('/').map(encodeURIComponent).join('/');
};

/** One pass: `env.readNote` answers for the note itself and the notes it embeds. */
export function renderExportNote(mode: ExportRenderMode, p: string, env: ExportRenderEnv, wanted: readonly string[] = []): ExportRenderOut {
  const mathJobs: MathJob[] = [];
  const assets = mode === 'document' ? [...wanted] : [];
  const tokenOf = new Map(assets.map((a, i) => [a, `__vault_asset_${i}__`]));
  const used = new Set<string>();
  const html = renderMarkdown(env.readNote(p) ?? '', {
    path: p,
    resolve: env.resolve,
    readNote: env.readNote,
    assetUrl:
      mode === 'document'
        ? (a) => {
            // Images get a token while rendering (the renderer is synchronous); the tokens become data URIs afterwards.
            if (!env.isVisible(a) || !IMAGE_EXTENSIONS.includes(extname(a))) return a;
            let token = tokenOf.get(a);
            if (!token) {
              token = `__vault_asset_${assets.length}__`;
              tokenOf.set(a, token);
              assets.push(a);
            }
            return token;
          }
        : (a) => {
            if (!used.has(a)) {
              used.add(a);
              assets.push(a);
            }
            return relLink(p, a);
          },
    // PDF, audio and video as links (2.19): a player or frame would stay empty in the document and the PDF.
    mediaLinks: true,
    linkHref:
      mode === 'document'
        ? // Inside a combined document, link to the section; otherwise drop the link target.
          (target, _raw, heading) => (target && env.inScope(target) ? `#note-${slugifyHeading(target)}` : heading ? `#${HEADING_ID_PREFIX}${slugifyHeading(heading)}` : '#')
        : (target, _raw, heading) => {
            const hash = heading ? `#${HEADING_ID_PREFIX}${slugifyHeading(heading)}` : '';
            if (!target) return hash || '#';
            return isMarkdown(target) ? relLink(p, toHtmlPath(target)) + hash : relLink(p, target);
          },
    tagHref: () => '#',
    mathJobs,
  });
  return { html, mathJobs, assets };
}

/* ---------------- the worker ---------------- */

/** A render pass in the export worker: the callbacks' data instead of the callbacks. */
export interface ExportRenderJob {
  mode: ExportRenderMode;
  path: string;
  /** Answers of `readNote` known so far; any other note asked for counts as not loaded (null) and is reported. */
  notes: Record<string, string | null>;
  /** The vault's files for link resolution (`createLinkResolver`, like the indexer). */
  files: string[];
  /** document: files of the export, notes of the document, images so far. */
  visible: string[];
  inScope: string[];
  wanted: string[];
  /** Unique per export: `files`, `visible` and `inScope` are the same for every job with this key. */
  ctxKey: string;
}

export interface ExportRenderJobOut extends ExportRenderOut {
  /** Every note `readNote` was asked for, in order. */
  asked: string[];
}

/** Resolver and sets of the last export (its passes and notes share them). */
let lastCtx: { key: string; resolve: Resolve; visible: Set<string>; inScope: Set<string> } | null = null;

/** Runs a job (in the worker; tests call it directly). */
export function runExportRenderJob(job: ExportRenderJob): ExportRenderJobOut {
  if (lastCtx?.key !== job.ctxKey) lastCtx = { key: job.ctxKey, resolve: createLinkResolver(job.files), visible: new Set(job.visible), inScope: new Set(job.inScope) };
  const ctx = lastCtx;
  const asked: string[] = [];
  const seen = new Set<string>();
  const readNote = (q: string) => {
    if (!seen.has(q)) {
      seen.add(q);
      asked.push(q);
    }
    return Object.hasOwn(job.notes, q) ? job.notes[q] : null;
  };
  const out = renderExportNote(job.mode, job.path, { resolve: ctx.resolve, readNote, isVisible: (a) => ctx.visible.has(a), inScope: (a) => ctx.inScope.has(a) }, job.wanted);
  return { ...out, asked };
}

/**
 * Time and heap of one render pass, workers for all exports together, and from how many characters (the note and the
 * notes it embeds) a pass runs in the worker. Below that it renders in the event loop (≤ ~0.1 s, and no copying).
 * Measured (2.24): a 5 MB note ~4 s and < 512 MB, 10 MB (the text limit) ~8 s and < 1 GB.
 */
export const EXPORT_RENDER_LIMITS = { timeoutMs: 60_000, heapMb: 1024, workers: 2, queue: 8, workerChars: 100_000 };

let pool: WorkerPool<ExportRenderJob, ExportRenderJobOut> | null = null;
let limits = EXPORT_RENDER_LIMITS;

/** A render pass in the export worker (time and heap limit; the worker is terminated after a timeout). */
export function runExportRender(job: ExportRenderJob): Promise<WorkerResult<ExportRenderJobOut>> {
  pool ??= new WorkerPool({ script: () => workerScript(import.meta.url, 'export-worker'), size: limits.workers, heapMb: limits.heapMb, queueMax: limits.queue });
  return pool.run(job, limits.timeoutMs);
}

/** Tests: other limits (the pool starts anew), or the defaults back. */
export async function setExportRenderLimits(next: Partial<typeof EXPORT_RENDER_LIMITS> | null) {
  await closeExportRenderWorkers();
  limits = next ? { ...EXPORT_RENDER_LIMITS, ...next } : EXPORT_RENDER_LIMITS;
}

/** Current limits (the export decides by `workerChars`). */
export const exportRenderLimits = () => limits;

/** Ends the workers (shutdown, tests). */
export async function closeExportRenderWorkers() {
  await pool?.close();
  pool = null;
}
