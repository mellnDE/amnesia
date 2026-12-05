import path from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { escapeHtml, slugifyHeading } from '@vault/markdown';
import { extname, isMarkdown, isTextFile, noteTitle, type ExportQuery, type TreeEntry } from '@vault/shared';
import { badRequest, HttpError, notFound } from '../errors.js';
import type { VaultFS } from './vault-fs.js';
import { isTooLargeText, type Workspace } from './workspace.js';
import { EXPORT_CSS } from './export-style.js';
import { hasMath, katexInlineCss, katexSiteFiles } from './export-katex.js';
import { ExportMath } from './export-math.js';
import { closeExportRenderWorkers, exportRenderLimits, relLink, renderExportNote, runExportRender, toHtmlPath, type ExportRenderMode, type ExportRenderOut, type Resolve } from './export-render.js';

export interface ExportResult {
  filename: string;
  contentType: string;
  /** A single document as a buffer; files and ZIP archives streamed (2.24, V1-02). */
  body: Buffer | Readable;
}

const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  avif: 'image/avif',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json',
  css: 'text/css',
  csv: 'text/csv',
  canvas: 'application/json',
  base: 'text/yaml; charset=utf-8',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  webm: 'video/webm',
};

export function mimeType(p: string): string {
  return MIME[extname(p)] ?? 'application/octet-stream';
}

function safeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'export';
}

/** Wraps rendered note HTML into a standalone document. */
export function htmlDocument(title: string, body: string, opts: { nav?: string; print?: boolean; head?: string } = {}): string {
  return `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${EXPORT_CSS}</style>
${opts.head ?? ''}
</head>
<body class="${opts.print ? 'print' : ''}">
${opts.nav ? `<nav class="export-nav">${opts.nav}</nav>` : ''}
<main class="markdown-body">
${body}
</main>
</body>
</html>`;
}

const PDF_PARALLEL = 2;
const PDF_TIMEOUT_MS = 60_000;
/** The PDF browser is kept this long after the last PDF export, then closed (2.24, V1-11). */
const PDF_IDLE_MS = 60_000;
/** Exports at a time (2.24, V1-02): per user and on the server – any member with read access may export. */
const EXPORTS_PER_USER = 2;
const EXPORTS_TOTAL = 4;
/** Characters of notes an export keeps in memory for transclusions; older ones are read again when needed. */
const NOTE_CACHE_CHARS = 32_000_000;
/** Render passes per note: each loads the notes the previous one embedded (3 levels deep at most, render.ts). */
const MAX_RENDER_PASSES = 5;
/** Images inlined into one HTML/PDF document at most (bytes); further ones stay links. */
const INLINE_IMAGES_BYTES = 50 * 1024 * 1024;
const ASSET_TOKEN = /__vault_asset_(\d+)__/g;

/** Already compressed formats go into the ZIP as they are (deflating them costs time and gains nothing). */
const compressible = (p: string) => isTextFile(p) || ['html', 'svg', 'xml', 'yaml', 'yml', 'js'].includes(extname(p));

/**
 * The notes an export reads (2.24, V1-02): loaded when a render asks for them, not all notes of the vault in advance;
 * at most NOTE_CACHE_CHARS kept (least recently used out). `get` is synchronous (the renderer's `readNote`): a note
 * not loaded yet is recorded in `misses` and loaded before the next render pass.
 */
class NoteSource {
  private cache = new Map<string, string>();
  private absent = new Set<string>();
  private chars = 0;
  readonly misses = new Set<string>();

  constructor(
    private load: (p: string) => Promise<string | null>,
    private allowed: (p: string) => boolean,
    private limit = NOTE_CACHE_CHARS,
  ) {}

  get = (p: string): string | null => {
    if (!this.allowed(p) || this.absent.has(p)) return null;
    const c = this.cache.get(p);
    if (c === undefined) {
      this.misses.add(p);
      return null;
    }
    this.cache.delete(p);
    this.cache.set(p, c);
    return c;
  };

  async fetch(paths: Iterable<string>) {
    for (const p of paths) {
      if (this.cache.has(p) || this.absent.has(p) || !this.allowed(p)) continue;
      const content = await this.load(p);
      if (content === null) {
        this.absent.add(p);
        continue;
      }
      this.cache.set(p, content);
      this.chars += content.length;
      for (const [k, v] of this.cache) {
        if (this.chars <= this.limit || k === p) break;
        this.cache.delete(k);
        this.chars -= v.length;
      }
    }
  }

  /** Characters of a loaded note (0: not loaded), without counting as a use. */
  peek(p: string): number {
    return this.cache.get(p)?.length ?? 0;
  }
}

/** What the render passes of one export share (R2-P02). */
interface RenderCtx {
  vaultId: string;
  resolve: Resolve;
  source: NoteSource;
  visible: Map<string, TreeEntry>;
  /** document: notes of this document; images so far (index = token). */
  inScope: Set<string>;
  wanted: string[];
  /** For the worker: unique per export, the vault's files (read once). */
  key: string;
  files?: string[];
  visibleList?: string[];
  inScopeList?: string[];
}

/** A note that cannot be rendered for the export (worker: too long, too much memory, all busy). */
class RenderFailed extends HttpError {}

let exportSeq = 0;

/** A file added to a streamed ZIP: bytes, or a stream read while it is written. */
interface ZipWriter {
  add(name: string, data: Uint8Array | (() => Promise<AsyncIterable<Buffer>>), compress: boolean): Promise<void>;
}

class ExportAborted extends Error {}

/**
 * A ZIP written while it is sent (2.24, V1-02): `produce` adds the files one after the other and waits whenever the
 * client is behind – memory stays at a few chunks instead of the whole archive. A client that goes away ends it.
 */
function zipStream(produce: (z: ZipWriter) => Promise<void>, log: (msg: string, extra?: unknown) => void): Readable {
  const out = new PassThrough({ highWaterMark: 1024 * 1024 });
  const zip = new Zip((err, chunk, final) => {
    if (err) return void out.destroy(err);
    if (out.destroyed) return;
    out.write(chunk);
    if (final) out.end();
  });
  const drained = () =>
    new Promise<void>((resolve, reject) => {
      if (out.destroyed) return reject(new ExportAborted());
      if (!out.writableNeedDrain) return resolve();
      const done = () => {
        out.off('drain', done);
        out.off('close', done);
        if (out.destroyed && out.writableNeedDrain) reject(new ExportAborted());
        else resolve();
      };
      out.on('drain', done);
      out.on('close', done);
    });
  const writer: ZipWriter = {
    async add(name, data, compress) {
      const entry = compress ? new ZipDeflate(name, { level: 6 }) : new ZipPassThrough(name);
      zip.add(entry);
      if (data instanceof Uint8Array) {
        entry.push(data, true);
        return drained();
      }
      for await (const chunk of await data()) {
        entry.push(chunk, false);
        await drained();
      }
      entry.push(new Uint8Array(0), true);
      await drained();
    },
  };
  void produce(writer).then(
    () => zip.end(),
    (e) => {
      zip.terminate();
      if (!(e instanceof ExportAborted)) log('export failed', String(e));
      out.destroy(e instanceof ExportAborted ? undefined : e);
    },
  );
  return out;
}

export class ExportService {
  /** Limits of parallel exports (V1-02); tests set them. */
  limits = { perUser: EXPORTS_PER_USER, total: EXPORTS_TOTAL };
  private running = new Map<string, number>();
  private runningTotal = 0;
  log: (msg: string, extra?: unknown) => void = () => {};

  constructor(
    private ws: Workspace,
    private fsx: VaultFS,
    private chromiumPath: () => string | null,
  ) {}

  /** A slot for one export, or 429 (V1-02). The returned function frees it (once). */
  private acquire(userId: string): () => void {
    if (this.runningTotal >= this.limits.total) throw new HttpError(429, 'export_busy', 'Gerade laufen zu viele Exporte – bitte gleich noch einmal versuchen');
    if ((this.running.get(userId) ?? 0) >= this.limits.perUser) throw new HttpError(429, 'export_busy', 'Es laufen schon zwei Exporte von dir – bitte warte, bis einer fertig ist');
    this.runningTotal++;
    this.running.set(userId, (this.running.get(userId) ?? 0) + 1);
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      this.runningTotal--;
      const n = (this.running.get(userId) ?? 1) - 1;
      if (n > 0) this.running.set(userId, n);
      else this.running.delete(userId);
    };
  }

  /** Exports running right now (tests, diagnostics). */
  get active(): number {
    return this.runningTotal;
  }

  /**
   * `hidden` excludes read-locked (password protected) files from the export and from transclusions. Only what the
   * scope needs is read (2.24, V1-02): the notes of the scope, the notes they embed and the images they show.
   */
  async export(vaultId: string, vaultName: string, q: ExportQuery, hidden: (path: string) => boolean = () => false, userId = ''): Promise<ExportResult> {
    const release = this.acquire(userId);
    let handedOver = false;
    try {
      const result = await this.build(vaultId, vaultName, q, hidden);
      if (!Buffer.isBuffer(result.body)) {
        // Freed when the stream ends – sent, failed or the client went away.
        result.body.once('close', release);
        handedOver = true;
      }
      return result;
    } finally {
      if (!handedOver) release();
    }
  }

  private async build(vaultId: string, vaultName: string, q: ExportQuery, hidden: (path: string) => boolean): Promise<ExportResult> {
    await this.ws.flush((v) => v === vaultId);
    const tree = await this.ws.tree(vaultId);
    const visible = new Map<string, TreeEntry>();
    for (const e of tree.values()) if (e.type === 'file' && !hidden(e.path)) visible.set(e.path, e);

    let scopePaths: string[];
    let baseName: string;
    if (q.scope === 'page') {
      if (!q.path) throw badRequest('Pfad fehlt');
      if (!visible.has(q.path)) throw notFound('Datei nicht gefunden');
      scopePaths = [q.path];
      baseName = noteTitle(q.path);
    } else if (q.scope === 'folder') {
      if (!q.path) throw badRequest('Pfad fehlt');
      const prefix = q.path.replace(/\/+$/, '') + '/';
      scopePaths = [...visible.keys()].filter((p) => p.startsWith(prefix));
      if (!scopePaths.length) throw notFound('Ordner ist leer oder existiert nicht');
      baseName = path.posix.basename(q.path);
    } else {
      scopePaths = [...visible.keys()];
      baseName = vaultName;
    }
    scopePaths.sort((a, b) => a.localeCompare(b));
    // Notes too large to edit (V1-03) are not rendered: in a ZIP they are copied as files.
    const tooLarge = (p: string) => isTooLargeText(visible.get(p) ?? { type: 'file', path: p });
    const notes = scopePaths.filter((p) => isMarkdown(p) && !tooLarge(p));
    const resolve = this.ws.indexer.resolver(vaultId);
    const source = new NoteSource(
      (p) => (tooLarge(p) ? Promise.resolve(null) : this.ws.readText(vaultId, p)),
      (p) => visible.has(p) && isMarkdown(p),
    );
    const filename = safeFilename(baseName);
    const single = () => {
      if (q.scope === 'page' && isMarkdown(scopePaths[0]) && tooLarge(scopePaths[0])) throw new HttpError(413, 'too_large', 'Die Notiz ist zu groß für den Export als HTML oder PDF – bitte als Markdown herunterladen');
    };

    switch (q.format) {
      case 'md': {
        if (q.scope !== 'page') return this.zipRaw(vaultId, scopePaths, filename);
        const { handle } = await this.fsx.openForRead(vaultId, scopePaths[0]);
        return { filename: path.posix.basename(scopePaths[0]), contentType: mimeType(scopePaths[0]), body: handle.createReadStream() };
      }
      case 'zip-md':
        return this.zipRaw(vaultId, scopePaths, filename);
      case 'html': {
        single();
        if (q.scope !== 'page') return this.zipHtml(vaultId, notes, scopePaths, filename, resolve, source, visible);
        const html = await this.renderStandalone(vaultId, notes, resolve, source, false, visible);
        return { filename: `${filename}.html`, contentType: 'text/html; charset=utf-8', body: Buffer.from(html) };
      }
      case 'zip-html':
        return this.zipHtml(vaultId, notes, scopePaths, filename, resolve, source, visible);
      case 'pdf': {
        single();
        if (!notes.length) throw badRequest('Keine Notizen zum Exportieren');
        // Fail early when there is no Chromium, before rendering anything.
        if (!this.chromiumPath()) throw new HttpError(501, 'pdf_unavailable', 'PDF-Export benötigt Chromium auf dem Server (CHROMIUM_PATH setzen)');
        if (this.pdfRunning >= PDF_PARALLEL) throw new HttpError(429, 'pdf_busy', 'PDF-Export ist gerade ausgelastet – bitte gleich noch einmal versuchen');
        const html = await this.renderStandalone(vaultId, notes, resolve, source, true, visible);
        const pdf = await this.toPdf(html);
        return { filename: `${filename}.pdf`, contentType: 'application/pdf', body: pdf };
      }
    }
  }

  /**
   * Renders a note until every note it asked for was there (or MAX_RENDER_PASSES): `readNote` is synchronous, so each
   * pass loads what the previous one asked for. A pass over many characters (the note and the notes it embeds) runs
   * in the export worker (R2-P02: a 5 MB note blocked the server ~4 s); there `readNote` answers from the notes sent
   * along, any other note counts as not loaded and comes with the next pass – the same HTML as in the event loop.
   */
  private async renderNote(mode: ExportRenderMode, p: string, ctx: RenderCtx): Promise<ExportRenderOut> {
    const { source } = ctx;
    await source.fetch([p]);
    const asked = new Set<string>([p]);
    const used = new Set<string>();
    for (let i = 0; ; i++) {
      source.misses.clear();
      let chars = 0;
      for (const a of asked) chars += source.peek(a);
      let out: ExportRenderOut | null = null;
      let complete: boolean;
      if (chars >= exportRenderLimits().workerChars) out = await this.renderInWorker(mode, p, ctx, asked);
      if (out) {
        const fresh = (out as ExportRenderOut & { asked: string[] }).asked.filter((a) => !asked.has(a));
        // Notes the worker did not have: loaded ones count like misses (one more pass), others are loaded now.
        for (const a of fresh) {
          asked.add(a);
          source.get(a);
        }
        complete = !fresh.length && !source.misses.size;
      } else {
        const readNote = (a: string) => {
          asked.add(a);
          return source.get(a);
        };
        out = renderExportNote(mode, p, { resolve: ctx.resolve, readNote, isVisible: (a) => ctx.visible.has(a), inScope: (a) => ctx.inScope.has(a) }, ctx.wanted);
        complete = !source.misses.size;
      }
      // Images of every pass count (as before: a ZIP lists its files in the order they were first used).
      if (mode === 'document') ctx.wanted = out.assets;
      else for (const a of out.assets) used.add(a);
      if (complete || i + 1 >= MAX_RENDER_PASSES) return mode === 'site' ? { ...out, assets: [...used] } : out;
      await source.fetch([...source.misses, p]);
    }
  }

  /** One pass in the export worker; null when the worker cannot start here (then in the event loop as before). */
  private async renderInWorker(mode: ExportRenderMode, p: string, ctx: RenderCtx, asked: Set<string>): Promise<(ExportRenderOut & { asked: string[] }) | null> {
    const notes: Record<string, string | null> = {};
    for (const a of asked) notes[a] = ctx.source.get(a);
    ctx.files ??= this.ws.indexer.filePaths(ctx.vaultId);
    ctx.visibleList ??= mode === 'document' ? [...ctx.visible.keys()] : [];
    ctx.inScopeList ??= [...ctx.inScope];
    const r = await runExportRender({ mode, path: p, notes, files: ctx.files, visible: ctx.visibleList, inScope: ctx.inScopeList, wanted: ctx.wanted, ctxKey: ctx.key });
    if (r.ok) return r.value;
    if (r.reason === 'unavailable') return null;
    const note = noteTitle(p);
    this.log('export render failed', { path: p, reason: r.reason });
    if (r.reason === 'timeout') throw new RenderFailed(504, 'export_timeout', `„${note}“ braucht zu lange für den Export als HTML oder PDF (mehr als ${Math.round(exportRenderLimits().timeoutMs / 1000)} s) – bitte als Markdown herunterladen`);
    if (r.reason === 'crash') throw new RenderFailed(413, 'export_too_large', `„${note}“ braucht zu viel Speicher für den Export als HTML oder PDF – bitte als Markdown herunterladen`);
    throw new RenderFailed(429, 'export_busy', 'Gerade laufen zu viele Exporte – bitte gleich noch einmal versuchen');
  }

  /**
   * One self-contained HTML file: the images the notes show inlined as data URIs (only those, up to
   * INLINE_IMAGES_BYTES), several notes separated by page breaks.
   */
  private async renderStandalone(vaultId: string, notes: string[], resolve: Resolve, source: NoteSource, print: boolean, visible: Map<string, TreeEntry>): Promise<string> {
    const ctx: RenderCtx = { vaultId, resolve, source, visible, inScope: new Set(notes), wanted: [], key: `${process.pid}-${++exportSeq}` };
    // Formulas in a worker with a time and memory limit per note (2.19): an export never blocks the server.
    const math = new ExportMath();
    const sections: string[] = [];
    try {
      for (const p of notes) {
        const { html, mathJobs } = await this.renderNote('document', p, ctx);
        const body = await math.fill(html, mathJobs);
        const title = noteTitle(p);
        sections.push(`<section class="note" id="note-${slugifyHeading(p)}"><h1 class="note-title">${escapeHtml(title)}</h1>${body}</section>`);
      }
    } finally {
      math.close();
    }
    const urls: string[] = [];
    let budget = INLINE_IMAGES_BYTES;
    for (const a of ctx.wanted) {
      let url = a;
      const size = visible.get(a)?.size ?? 0;
      if (size <= budget) {
        try {
          const buf = await this.fsx.readBuffer(vaultId, a);
          budget -= buf.length;
          url = `data:${mimeType(a)};base64,${buf.toString('base64')}`;
        } catch {
          /* missing asset */
        }
      }
      urls.push(url);
    }
    const title = notes.length === 1 ? noteTitle(notes[0]) : 'Export';
    const body = sections.join('\n').replace(ASSET_TOKEN, (_m, i: string) => urls[Number(i)] ?? '');
    // Formulas (2.19): KaTeX styles with the fonts inlined – the PDF's Chromium is offline.
    return htmlDocument(title, body, { print, head: hasMath(body) ? `<style>${katexInlineCss()}</style>` : '' });
  }

  /** Streams a file of the vault into the ZIP. */
  private fileData(vaultId: string, p: string) {
    return async () => (await this.fsx.openForRead(vaultId, p)).handle.createReadStream() as AsyncIterable<Buffer>;
  }

  /** Static mini-site: one HTML page per note, attachments copied, index page with navigation – streamed. */
  private zipHtml(vaultId: string, notes: string[], scopePaths: string[], filename: string, resolve: Resolve, source: NoteSource, visible: Map<string, TreeEntry>): ExportResult {
    const rel = relLink;
    const nav = (from: string) => `<a href="${rel(from, 'index.html')}">Übersicht</a>`;
    const body = zipStream(async (zip) => {
      const added = new Set<string>();
      const usedAssets = new Set<string>();
      const failed = new Set<string>();
      const ctx: RenderCtx = { vaultId, resolve, source, visible, inScope: new Set(), wanted: [], key: `${process.pid}-${++exportSeq}` };
      const math = new ExportMath();
      try {
        for (const p of notes) {
          let out: ExportRenderOut;
          try {
            out = await this.renderNote('site', p, ctx);
          } catch (e) {
            if (!(e instanceof RenderFailed)) throw e;
            // The archive is on its way already: this note's page says why, its Markdown file goes along.
            failed.add(p);
            const page = toHtmlPath(p);
            added.add(page);
            await zip.add(page, strToU8(htmlDocument(noteTitle(p), `<h1 class="note-title">${escapeHtml(noteTitle(p))}</h1><p class="export-error">${escapeHtml(e.message)}</p><p><a href="${rel(p, p)}">${escapeHtml(path.posix.basename(p))}</a></p>`, { nav: nav(p) })), true);
            continue;
          }
          const { html, mathJobs } = out;
          for (const a of out.assets) usedAssets.add(a);
          const body = await math.fill(html, mathJobs);
          // Formulas (2.19): the KaTeX styles and fonts once in `_katex/`, linked from the pages that need them.
          const withMath = hasMath(body);
          if (withMath && !added.has('_katex/katex.css')) {
            for (const [name, data] of Object.entries(katexSiteFiles())) {
              added.add(name);
              await zip.add(name, data, compressible(name));
            }
          }
          const page = toHtmlPath(p);
          added.add(page);
          await zip.add(page, strToU8(htmlDocument(noteTitle(p), `<h1 class="note-title">${escapeHtml(noteTitle(p))}</h1>${body}`, { nav: nav(p), head: withMath ? `<link rel="stylesheet" href="${rel(p, '_katex/katex.css')}">` : '' })), true);
        }
      } finally {
        math.close();
      }
      const rendered = new Set(notes);
      for (const p of scopePaths) if (!rendered.has(p)) usedAssets.add(p);
      for (const p of failed) usedAssets.add(p);
      for (const a of usedAssets) {
        if (!visible.has(a) || added.has(a) || (rendered.has(a) && !failed.has(a))) continue;
        added.add(a);
        try {
          await zip.add(a, this.fileData(vaultId, a), compressible(a));
        } catch (e) {
          if (e instanceof ExportAborted) throw e;
          /* ignore missing */
        }
      }
      const list = notes.map((p) => `<li><a href="${rel('index.html', toHtmlPath(p))}">${escapeHtml(p.replace(/\.md$/i, ''))}</a></li>`).join('\n');
      await zip.add('index.html', strToU8(htmlDocument(filename, `<h1>${escapeHtml(filename)}</h1><ul class="index">${list}</ul>`)), true);
    }, this.log);
    return { filename: `${filename}-html.zip`, contentType: 'application/zip', body };
  }

  /** The files as they are on disk (the open documents were stored before), streamed into a ZIP. */
  private zipRaw(vaultId: string, scopePaths: string[], filename: string): ExportResult {
    const body = zipStream(async (zip) => {
      for (const p of scopePaths) {
        try {
          await zip.add(p, this.fileData(vaultId, p), compressible(p));
        } catch (e) {
          if (e instanceof ExportAborted) throw e;
          /* gone meanwhile */
        }
      }
    }, this.log);
    return { filename: `${filename}.zip`, contentType: 'application/zip', body };
  }

  /* ---------------- PDF (one browser, kept warm; V1-11) ---------------- */

  /** Running PDF exports: each has a context of its own in the shared browser. */
  private pdfRunning = 0;
  private browser: Promise<import('playwright-core').Browser> | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  /** Browser launches so far (tests: one for several exports). */
  browserLaunches = 0;

  private launchBrowser(exe: string): Promise<import('playwright-core').Browser> {
    if (this.browser) return this.browser;
    const launching = (async () => {
      const { chromium } = await import('playwright-core');
      this.browserLaunches++;
      // No Chromium sandbox in the container (no user namespaces) – JavaScript and network stay off instead.
      const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox', '--disable-dev-shm-usage'], timeout: PDF_TIMEOUT_MS });
      b.on('disconnected', () => {
        if (this.browser === launching) this.browser = null;
      });
      return b;
    })();
    this.browser = launching;
    launching.catch(() => {
      if (this.browser === launching) this.browser = null;
    });
    return launching;
  }

  private async toPdf(html: string): Promise<Buffer> {
    const exe = this.chromiumPath();
    if (!exe) throw new HttpError(501, 'pdf_unavailable', 'PDF-Export benötigt Chromium auf dem Server (CHROMIUM_PATH setzen)');
    if (this.pdfRunning >= PDF_PARALLEL) throw new HttpError(429, 'pdf_busy', 'PDF-Export ist gerade ausgelastet – bitte gleich noch einmal versuchen');
    this.pdfRunning++;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    let context: import('playwright-core').BrowserContext | null = null;
    let timer: NodeJS.Timeout | null = null;
    let timedOut = false;
    try {
      const browser = await this.launchBrowser(exe);
      context = await browser.newContext({ javaScriptEnabled: false, offline: true });
      const running = context;
      timer = setTimeout(() => {
        timedOut = true;
        void running.close().catch(() => undefined);
      }, PDF_TIMEOUT_MS);
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: PDF_TIMEOUT_MS });
      const pdf = await page.pdf({ format: 'A4', printBackground: true, margin: { top: '18mm', bottom: '18mm', left: '16mm', right: '16mm' } });
      return Buffer.from(pdf);
    } catch (e) {
      if (timedOut) throw new HttpError(504, 'pdf_timeout', 'PDF-Export hat zu lange gedauert');
      throw e;
    } finally {
      // Always free the slot – also when Chromium did not start at all.
      if (timer) clearTimeout(timer);
      await context?.close().catch(() => undefined);
      this.pdfRunning--;
      if (!this.pdfRunning) {
        this.idleTimer = setTimeout(() => void this.closeBrowser(), PDF_IDLE_MS);
        this.idleTimer.unref?.();
      }
    }
  }

  private async closeBrowser() {
    this.idleTimer = null;
    const b = this.browser;
    this.browser = null;
    if (b) await (await b.catch(() => null))?.close().catch(() => undefined);
  }

  /** At shutdown: the PDF browser and the render workers go too. */
  async close() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    await this.closeBrowser();
    await closeExportRenderWorkers();
  }
}
