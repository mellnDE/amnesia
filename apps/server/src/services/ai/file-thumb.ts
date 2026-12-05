// Thumbnails of library files (2.23): a page in miniature for Word, PDF, Excel, PowerPoint, csv, code and text. Made
// on first request from the preview (file-preview.ts) as a plain SVG – text, table grid, slide with title and first
// picture – turned into WebP with sharp, and cached next to the file as `<id>.thumb.webp` (AiFiles.remove deletes it).
// PDFs: the text of the first page at its places (pdf.js without canvas; rendering would need a native module).
// Every text is escaped; the only pictures are re-encoded data URIs (S-89 addendum).
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { previewFormat, type AiFilePreview, type AiPreviewSheet, type AiPreviewSlide } from '@vault/shared';
import { PREVIEW_LIMITS, runPreviewJob, type FilePreviews, type PreviewInput } from './file-preview.js';

export const THUMB_WIDTH = 320;
/** Tallest page drawn (A4 at THUMB_WIDTH); the tile shows its top. */
const PAGE_HEIGHT = 452;
const SLIDE_HEIGHT = 240;
const M = 24;
const INNER = THUMB_WIDTH - 2 * M;
const SANS = `font-family="DejaVu Sans, Helvetica, Arial, sans-serif"`;
const MONO = `font-family="DejaVu Sans Mono, Menlo, Consolas, monospace"`;
/** Formats that get a thumbnail (pictures are their own; others keep the type icon). */
const THUMB_FORMATS = new Set(['pdf', 'docx', 'xlsx', 'pptx', 'csv', 'markdown', 'code', 'text']);

/** Whether a file can have a thumbnail by its name and type (the web asks only for these). */
export const thumbable = (name: string, mime = '', kind = '') => kind !== 'image' && THUMB_FORMATS.has(previewFormat(name, mime, kind));

const esc = (s: string) =>
  s
    // Characters XML 1.0 does not allow (and lone surrogates) would make the SVG unreadable.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Characters of a font size that fit `width` (average glyph ≈ 0.5 em, mono 0.6 em). */
const fits = (width: number, size: number, mono = false) => Math.max(1, Math.floor(width / (size * (mono ? 0.6 : 0.5))));

/** At most `n` characters, with an ellipsis when cut. */
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s);

/** Words wrapped to lines of at most `n` characters (long words are cut), at most `max` lines. */
export function wrap(text: string, n: number, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const w = cut(word, n);
    if (!line) line = w;
    else if (line.length + 1 + w.length <= n) line += ` ${w}`;
    else {
      lines.push(line);
      if (lines.length >= max) return lines;
      line = w;
    }
  }
  if (line && lines.length < max) lines.push(line);
  return lines;
}

const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d{1,7});/g, (_, n: string) => safeChar(Number(n)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, n: string) => safeChar(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
const safeChar = (n: number) => (n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
const plain = (html: string) => decode(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

type Block = { kind: 'h'; level: number; text: string } | { kind: 'p' | 'li'; text: string } | { kind: 'row'; cells: string[]; head: boolean };

/** The blocks of the cleaned HTML of a Word file, in order (headings, paragraphs, list items, table rows). */
export function htmlBlocks(html: string, max = 80): Block[] {
  const out: Block[] = [];
  const re = /<(h[1-6]|p|li|tr)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  for (let m = re.exec(html); m && out.length < max; m = re.exec(html)) {
    const tag = m[1].toLowerCase();
    if (tag === 'tr') {
      const cells = [...m[2].matchAll(/<(t[dh])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((c) => plain(c[2]));
      if (cells.some(Boolean)) out.push({ kind: 'row', cells, head: /<th\b/i.test(m[2]) });
      continue;
    }
    const text = plain(m[2]);
    if (!text) continue;
    if (tag[0] === 'h') out.push({ kind: 'h', level: Number(tag[1]), text });
    else out.push({ kind: tag as 'p' | 'li', text });
  }
  return out;
}

const svgDoc = (h: number, body: string, bg = '#ffffff') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${THUMB_WIDTH}" height="${h}" viewBox="0 0 ${THUMB_WIDTH} ${h}"><rect width="100%" height="100%" fill="${bg}"/>${body}</svg>`;

const text = (x: number, y: number, size: number, s: string, o: { fill?: string; bold?: boolean; mono?: boolean; anchor?: 'start' | 'middle' | 'end' } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${size}" ${o.mono ? MONO : SANS}${o.bold ? ' font-weight="bold"' : ''} fill="${o.fill ?? '#2b2f36'}"${o.anchor && o.anchor !== 'start' ? ` text-anchor="${o.anchor}"` : ''}>${esc(s)}</text>`;

/** A Word page: headings, paragraphs, bullets and table rows from the top, as far as the page goes. */
export function pageSvg(blocks: Block[], o: { heading?: string } = {}): string {
  const heading = o.heading ?? '#1f3b70';
  const parts: string[] = [];
  let y = M + 6;
  const room = () => y < PAGE_HEIGHT - M;
  for (const b of blocks) {
    if (!room()) break;
    if (b.kind === 'h') {
      const size = b.level === 1 ? 15 : b.level === 2 ? 12 : 10;
      y += parts.length ? size * 0.6 : size * 0.4;
      for (const l of wrap(b.text, fits(INNER, size), 2)) {
        if (!room()) break;
        y += size;
        parts.push(text(M, y, size, l, { fill: heading, bold: true }));
        y += size * 0.3;
      }
      y += 4;
    } else if (b.kind === 'row') {
      const cols = Math.min(b.cells.length, 4);
      const w = INNER / Math.max(1, cols);
      y += 2;
      parts.push(`<rect x="${M}" y="${(y - 1).toFixed(1)}" width="${INNER}" height="13" fill="${b.head ? '#e6ebf2' : '#ffffff'}" stroke="#d3d9e0" stroke-width="0.6"/>`);
      b.cells.slice(0, cols).forEach((c, i) => parts.push(text(M + 3 + i * w, y + 8.5, 7, cut(c, fits(w - 6, 7)), { bold: b.head })));
      y += 12;
    } else {
      const size = 8;
      const lead = b.kind === 'li' ? 10 : 0;
      const lines = wrap(b.text, fits(INNER - lead, size), 12);
      lines.forEach((l, i) => {
        if (!room()) return;
        y += size * 1.45;
        if (b.kind === 'li' && i === 0) parts.push(`<circle cx="${M + 3}" cy="${(y - 2.8).toFixed(1)}" r="1.6" fill="#5b6470"/>`);
        parts.push(text(M + lead, y, size, l));
      });
      y += 5;
    }
  }
  return svgDoc(PAGE_HEIGHT, parts.join(''));
}

/** A sheet: the first rows and columns as a grid, the header row coloured, numbers right-aligned. */
export function sheetSvg(sheet: AiPreviewSheet): string {
  const cols = Math.max(1, Math.min(sheet.rows[0]?.length ?? 1, 5));
  const w = INNER / cols;
  const rowH = 17;
  const rows = sheet.rows.slice(0, Math.floor((PAGE_HEIGHT - 2 * 16) / rowH));
  const parts: string[] = [];
  rows.forEach((r, ri) => {
    const y = 16 + ri * rowH;
    if (ri === 0) parts.push(`<rect x="${M}" y="${y}" width="${INNER}" height="${rowH}" fill="#1d6f42"/>`);
    else if (ri % 2 === 0) parts.push(`<rect x="${M}" y="${y}" width="${INNER}" height="${rowH}" fill="#f4f7f5"/>`);
    for (let c = 0; c < cols; c++) {
      const v = cut(r[c] ?? '', fits(w - 6, 7.5));
      if (!v) continue;
      const right = ri > 0 && sheet.numeric[ri]?.includes(c);
      parts.push(text(right ? M + (c + 1) * w - 3 : M + c * w + 3, y + 11.5, 7.5, v, { fill: ri === 0 ? '#ffffff' : c === 0 ? '#4a525c' : '#2b2f36', bold: ri === 0, anchor: right ? 'end' : 'start' }));
    }
  });
  const bottom = 16 + rows.length * rowH;
  for (let c = 1; c < cols; c++) parts.push(`<line x1="${M + c * w}" x2="${M + c * w}" y1="16" y2="${bottom}" stroke="#d3d9e0" stroke-width="0.6"/>`);
  for (let r = 1; r <= rows.length; r++) parts.push(`<line x1="${M}" x2="${M + INNER}" y1="${16 + r * rowH}" y2="${16 + r * rowH}" stroke="#d3d9e0" stroke-width="0.6"/>`);
  parts.push(`<rect x="${M}" y="16" width="${INNER}" height="${bottom - 16}" fill="none" stroke="#c4ccd4" stroke-width="0.8"/>`);
  return svgDoc(PAGE_HEIGHT, parts.join(''));
}

/** The first slide on a light backdrop: title slide filled, others white with title, text and the first picture. */
export function slideSvg(slide: AiPreviewSlide, picture: string | null): string {
  const sw = THUMB_WIDTH - 32;
  const sh = Math.round((sw * 9) / 16);
  const sx = 16;
  const sy = Math.round((SLIDE_HEIGHT - sh) / 2);
  const parts: string[] = [];
  if (slide.layout === 'title') {
    parts.push(`<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="3" fill="#1f3b70"/><rect x="${sx}" y="${sy}" width="6" height="${sh}" fill="#dd8452"/>`);
    const lines = wrap(slide.title || '', fits(sw - 48, 16), 2);
    let y = sy + sh / 2 - (lines.length - 1) * 10 + (slide.texts[0] ? -4 : 6);
    for (const l of lines) {
      parts.push(text(sx + sw / 2, y, 16, l, { fill: '#ffffff', bold: true, anchor: 'middle' }));
      y += 20;
    }
    if (slide.texts[0]) parts.push(text(sx + sw / 2, y + 2, 9, cut(slide.texts[0], fits(sw - 48, 9)), { fill: '#c9d4e6', anchor: 'middle' }));
  } else {
    parts.push(`<rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="3" fill="#ffffff" stroke="#cfd6de"/>`);
    const tw = picture ? sw * 0.56 : sw - 28;
    let y = sy + 22;
    for (const l of wrap(slide.title || '', fits(tw, 12), 2)) {
      parts.push(text(sx + 14, y, 12, l, { fill: '#1f3b70', bold: true }));
      y += 15;
    }
    y += 2;
    for (const t of slide.texts) {
      for (const [i, l] of wrap(t, fits(tw - 10, 7.5), 3).entries()) {
        if (y > sy + sh - 10) break;
        if (i === 0) parts.push(`<circle cx="${sx + 17}" cy="${(y + 4.5).toFixed(1)}" r="1.4" fill="#5b6470"/>`);
        parts.push(text(sx + 24, y + 7, 7.5, l));
        y += 10.5;
      }
      if (y > sy + sh - 10) break;
    }
    if (picture) {
      const pw = sw * 0.36;
      const ph = sh - 36;
      parts.push(`<image x="${(sx + sw - pw - 12).toFixed(1)}" y="${sy + 18}" width="${pw.toFixed(1)}" height="${ph}" preserveAspectRatio="xMidYMid meet" xlink:href="${picture}" href="${picture}"/>`);
    }
  }
  return svgDoc(SLIDE_HEIGHT, parts.join(''), '#eef1f5');
}

/** Text or code: the first lines in a monospaced font (Markdown headings bold and larger, prose wrapped). */
export function textSvg(body: string, o: { markdown?: boolean; code?: boolean } = {}): string {
  const parts: string[] = [];
  let y = M - 4;
  const lines = body.slice(0, 20_000).replace(/\r\n?/g, '\n').split('\n');
  for (const raw of lines) {
    if (y > PAGE_HEIGHT - M) break;
    const line = raw.replace(/\t/g, '  ');
    if (o.markdown) {
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        const size = h[1].length === 1 ? 14 : h[1].length === 2 ? 11.5 : 10;
        y += size + 6;
        parts.push(text(M, y, size, cut(h[2].replace(/[*_`]/g, ''), fits(INNER, size)), { fill: '#1f3b70', bold: true }));
        y += 3;
        continue;
      }
      if (!line.trim()) {
        y += 5;
        continue;
      }
      const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
      const content = (item ? item[1] : line).replace(/[*_`]/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
      wrap(content, fits(INNER - (item ? 10 : 0), 8), 6).forEach((l, i) => {
        y += 11.5;
        if (item && i === 0) parts.push(`<circle cx="${M + 3}" cy="${(y - 2.8).toFixed(1)}" r="1.6" fill="#5b6470"/>`);
        parts.push(text(M + (item ? 10 : 0), y, 8, l));
      });
      continue;
    }
    y += 10.5;
    if (line.trim()) parts.push(text(M - 8, y, 7.5, cut(line, fits(INNER + 8, 7.5, true)), { mono: true, fill: o.code ? '#24292f' : '#2b2f36' }));
  }
  return svgDoc(PAGE_HEIGHT, parts.join(''));
}

/** A PDF's first page: its text items at their places, scaled to the thumbnail (no rendering of graphics). */
export async function pdfSvg(data: Buffer, deadline: number): Promise<string | null> {
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(data));
  try {
    if (Date.now() > deadline || pdf.numPages < 1) return null;
    const page = await pdf.getPage(1);
    const [x0, y0, x1, y1] = page.view;
    const pw = Math.max(1, x1 - x0);
    const ph = Math.max(1, y1 - y0);
    const scale = THUMB_WIDTH / pw;
    const h = Math.min(PAGE_HEIGHT, Math.round(ph * scale));
    const content = await page.getTextContent();
    const parts: string[] = [];
    let chars = 0;
    for (const it of content.items) {
      if (!('str' in it) || !it.str.trim() || chars > 6000) continue;
      const [a, b, , d, e, f] = it.transform as number[];
      const size = Math.hypot(a, b) || Math.abs(d) || 10;
      const fs_ = Math.min(28, Math.max(2.5, size * scale));
      const x = (e - x0) * scale;
      const y = (y1 - f) * scale;
      if (y < 0 || y > h + fs_ || x > THUMB_WIDTH) continue;
      const s = cut(it.str, 400);
      chars += s.length;
      parts.push(text(x, y, Number(fs_.toFixed(1)), s, { fill: '#2b2f36', bold: size * scale > 8.5 }));
    }
    if (!parts.length) return null;
    return svgDoc(h, parts.join(''));
  } finally {
    void pdf.cleanup().catch?.(() => undefined);
  }
}

const SAFE_IMG = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;

/** A slide's picture re-encoded as a small PNG data URI (librsvg reads PNG reliably); null when unreadable. */
async function smallPicture(uri: string | undefined): Promise<string | null> {
  if (!uri || !SAFE_IMG.test(uri) || uri.length > 4_000_000) return null;
  try {
    const png = await sharp(Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64'), { limitInputPixels: 25_000_000 }).resize(240, 240, { fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    return null;
  }
}

/** The SVG of a preview (null: nothing to draw, e.g. pictures or unsupported files). */
export async function previewSvg(preview: AiFilePreview): Promise<string | null> {
  switch (preview.kind) {
    case 'html': {
      const blocks = htmlBlocks(preview.html);
      return blocks.length ? pageSvg(blocks) : null;
    }
    case 'table': {
      const sheet = preview.sheets.find((s) => s.rows.length);
      return sheet ? sheetSvg(sheet) : null;
    }
    case 'slides': {
      const first = preview.slides[0];
      return first ? slideSvg(first, await smallPicture(first.images[0])) : null;
    }
    case 'text':
      return preview.text.trim() ? textSvg(preview.text, { markdown: !!preview.markdown, code: !!preview.lang }) : null;
    default:
      return null;
  }
}

/** SVG → WebP, THUMB_WIDTH wide. */
export const svgToWebp = (svg: string) => sharp(Buffer.from(svg), { limitInputPixels: 4_000_000 }).webp({ quality: 80 }).toBuffer();

/** At most two thumbnails are made at once (they build previews, which are CPU-heavy). */
let running = 0;
const waiting: (() => void)[] = [];
async function gate<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Thumbnails of stored chat files with their cache in DATA_DIR/ai-files (`<id>.thumb.webp`; empty = none possible). */
export class FileThumbs {
  constructor(
    private dir: string,
    private previews: FilePreviews,
    private ms = PREVIEW_LIMITS.ms,
    /** Told when a cache file was written (its bytes count to the user's space, F1-08). */
    private stored?: (id: string) => void,
  ) {}

  /**
   * The WebP of a file, null when there is none. `meta` comes from the owner check; the bytes are read (`load`) only
   * when nothing is cached (F1-10). Conversions run in the worker (F1-01); a timeout is not cached here (the preview
   * remembers it for an hour, F1-13).
   */
  async forFile(id: string, meta: { name: string; mime?: string; kind?: string }, load: () => PreviewInput): Promise<Buffer | null> {
    if (!/^[\w-]{1,64}$/.test(id)) return null;
    const cache = path.join(this.dir, `${id}.thumb.webp`);
    try {
      const hit = fs.readFileSync(cache);
      return hit.length ? hit : null;
    } catch {
      // not made yet
    }
    if (!thumbable(meta.name, meta.mime, meta.kind)) return null;
    let timer: NodeJS.Timeout | undefined;
    let out: Buffer | null | 'timeout';
    try {
      out = await Promise.race<Buffer | null | 'timeout'>([
        gate(() => this.make(id, load, Date.now() + this.ms)),
        new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), this.ms + 500);
        }),
      ]);
    } catch {
      out = null;
    } finally {
      clearTimeout(timer);
    }
    if (out === 'timeout') return null;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      // An empty file remembers that this file has no thumbnail (the web shows its type icon).
      fs.writeFileSync(cache, out ?? Buffer.alloc(0));
      this.stored?.(id);
    } catch {
      // The picture still goes out.
    }
    return out;
  }

  private async make(id: string, load: () => PreviewInput, deadline: number): Promise<Buffer | null | 'timeout'> {
    let svg: string | null;
    // A preview cached already needs no bytes (Word, Excel, PowerPoint, text).
    let preview: AiFilePreview | null = this.previews.cached(id);
    // A cached PDF preview only says "render in the browser" (kind 'pdf'): the thumbnail still needs the bytes.
    if (preview?.kind === 'pdf') preview = null;
    if (!preview) {
      const file = load();
      const isPdf = file.data.subarray(0, 5).toString('ascii') === '%PDF-';
      if (isPdf) {
        if (file.data.length > PREVIEW_LIMITS.officeBytes) return null;
        // pdf.js in the worker too (F1-01): a crafted PDF ties up a worker, not the server.
        const r = await runPreviewJob<string | null>({ op: 'pdfSvg', data: file.data, ms: Math.max(0, deadline - Date.now()) });
        if (!r.ok) return r.reason === 'crash' ? null : 'timeout';
        svg = r.value;
        if (!svg) return null;
        return svgToWebp(svg);
      }
      preview = await this.previews.forFile(id, file);
    }
    // A slow preview may pass later: not remembered as "no thumbnail".
    if (preview.kind === 'none' && preview.reason === 'timeout') return 'timeout';
    svg = await previewSvg(preview);
    if (Date.now() > deadline) return 'timeout';
    if (!svg) return null;
    return svgToWebp(svg);
  }
}
