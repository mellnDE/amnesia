// Office files as previews (2.23): docx → cleaned HTML (mammoth), xlsx → sheets, pptx → slides. All readers go through
// ZipReader (limits checked before unpacking) and honour a deadline.
import sharp from 'sharp';
import { parseFragment } from 'parse5';
import { AI_PREVIEW_MAX_COLS, AI_PREVIEW_MAX_ROWS, type AiFilePreview, type AiPreviewSheet, type AiPreviewSlide } from '@vault/shared';
import { DOCX_XML_MAX, local, PreviewError, relations, scanXml, ZipReader } from './file-preview-zip.js';

/** Pictures of a document or deck: how many, how large (encoded, all together), how wide. */
export const IMAGE_LIMITS = { count: 40, bytes: 8 * 1024 * 1024, side: 960 };

/** A picture reduced to a WebP data URI; null when sharp cannot read it (EMF, WMF …) or the budget is spent. */
async function smallImage(data: Buffer, budget: { count: number; bytes: number }): Promise<string | null> {
  if (budget.count >= IMAGE_LIMITS.count || budget.bytes >= IMAGE_LIMITS.bytes) return null;
  try {
    const out = await sharp(data, { limitInputPixels: 40_000_000, animated: false })
      .rotate()
      .resize(IMAGE_LIMITS.side, IMAGE_LIMITS.side, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
    if (budget.bytes + out.length > IMAGE_LIMITS.bytes) return null;
    budget.count++;
    budget.bytes += out.length;
    return `data:image/webp;base64,${out.toString('base64')}`;
  } catch {
    return null;
  }
}

const checkTime = (deadline: number) => {
  if (Date.now() > deadline) throw new PreviewError('timeout');
};

/* ---------------- docx ---------------- */

/** Characters of a Word preview's HTML (without its pictures, which have their own budget); the rest is cut (F1-02). */
export const DOCX_HTML_MAX = 2 * 1024 * 1024;

export async function docxPreview(buf: Buffer, zip: ZipReader, deadline: number): Promise<AiFilePreview> {
  if (!zip.has('word/document.xml')) throw new PreviewError('error', 'no document part');
  if (zip.size('word/document.xml') > DOCX_XML_MAX) throw new PreviewError('too-large', 'document part too large');
  // mammoth unpacks with JSZip, which trusts nothing we checked: every entry is unpacked once within the limits first.
  zip.verifyAll(deadline);
  const mammoth = (await import('mammoth')).default;
  const budget = { count: 0, bytes: 0 };
  let dropped = 0;
  const result = await mammoth.convertToHtml(
    { buffer: buf },
    {
      // Linked (not embedded) pictures are never fetched from disk or the network.
      externalFileAccess: false,
      convertImage: mammoth.images.imgElement(async (image) => {
        const src = Date.now() < deadline ? await smallImage(await image.readAsBuffer(), budget) : null;
        if (!src) dropped++;
        return { src: src ?? '' };
      }),
    },
  );
  checkTime(deadline);
  const { html, text, truncated } = cleanHtml(result.value, DOCX_HTML_MAX);
  const app = zip.text('docProps/app.xml');
  const pages = app ? Number(/<(?:\w+:)?Pages>(\d+)</.exec(app)?.[1]) || undefined : undefined;
  const words = (text.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? []).length;
  return { kind: 'html', html, words, ...(pages ? { pages } : {}), ...(dropped ? { droppedImages: dropped } : {}), ...(truncated ? { truncated: true } : {}) };
}

/* ---------------- HTML allowlist ---------------- */

/** Elements kept (with these attributes); anything else is unwrapped (its text stays) or dropped with its content. */
const ALLOWED: Record<string, string[]> = {
  p: [], br: [], hr: [], h1: [], h2: [], h3: [], h4: [], h5: [], h6: [], strong: [], b: [], em: [], i: [], u: [], s: [], del: [], sub: [], sup: [],
  ul: [], ol: ['start'], li: [], blockquote: [], pre: [], code: [], table: [], caption: [], thead: [], tbody: [], tfoot: [], tr: [],
  th: ['colspan', 'rowspan'], td: ['colspan', 'rowspan'], a: ['href'], img: ['src', 'alt'],
};
const DROP = new Set(['script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'template', 'noscript', 'svg', 'math', 'title', 'head', 'textarea', 'select', 'option', 'button', 'input', 'form', 'link', 'meta', 'base', 'audio', 'video', 'source', 'canvas', 'xmp', 'plaintext', 'noembed']);
const VOID = new Set(['br', 'hr', 'img']);
const SAFE_IMG = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/;
const SAFE_HREF = /^(?:https?:\/\/|mailto:)[^\s"'<>]*$/i;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface P5Node {
  nodeName: string;
  tagName?: string;
  value?: string;
  attrs?: { name: string; value: string }[];
  childNodes?: P5Node[];
}

/**
 * HTML of a converted document, rebuilt from the parse tree with a strict allowlist: only the elements and attributes
 * above, links only to http(s)/mailto (opened outside), pictures only as data URIs. Returns the HTML and its text.
 */
export function cleanHtml(input: string, max = Infinity): { html: string; text: string; truncated: boolean } {
  const out: string[] = [];
  const text: string[] = [];
  // Characters written so far without pictures (F1-02); past `max` only the text is still collected (word count).
  let size = 0;
  let cut = false;
  const emit = (s: string, weight = s.length) => {
    if (cut) return false;
    out.push(s);
    size += weight;
    return true;
  };
  const walk = (nodes: P5Node[] | undefined, depth: number) => {
    if (!nodes || depth > 60) return;
    for (const n of nodes) {
      if (!cut && size > max) cut = true;
      if (n.nodeName === '#text') {
        emit(esc(n.value ?? ''));
        text.push(n.value ?? '', ' ');
        continue;
      }
      const tag = n.tagName?.toLowerCase();
      if (!tag || DROP.has(tag)) continue;
      const allowed = ALLOWED[tag];
      if (!allowed) {
        walk(n.childNodes, depth + 1);
        continue;
      }
      const attrs: string[] = [];
      for (const a of n.attrs ?? []) {
        if (!allowed.includes(a.name)) continue;
        if (a.name === 'colspan' || a.name === 'rowspan' || a.name === 'start') {
          const v = Math.min(1000, Math.max(1, parseInt(a.value, 10) || 1));
          attrs.push(` ${a.name}="${v}"`);
        } else if (a.name === 'href') {
          if (SAFE_HREF.test(a.value.trim())) attrs.push(` href="${esc(a.value.trim())}" target="_blank" rel="noopener noreferrer"`);
        } else if (a.name === 'src') {
          if (SAFE_IMG.test(a.value)) attrs.push(` src="${a.value}"`);
        } else attrs.push(` ${a.name}="${esc(a.value)}"`);
      }
      // A link without a safe target keeps only its text; a picture without a data URI is left out.
      if (tag === 'a' && !attrs.length) {
        walk(n.childNodes, depth + 1);
        continue;
      }
      if (tag === 'img' && !attrs.some((a) => a.startsWith(' src='))) continue;
      const open = `<${tag}${attrs.join('')}>`;
      // A picture's data URI has its own budget (IMAGE_LIMITS): it does not count here.
      const opened = emit(open, tag === 'img' ? 16 : open.length);
      if (VOID.has(tag)) continue;
      walk(n.childNodes, depth + 1);
      // An element opened before the cut is closed, so the HTML stays well-formed.
      if (opened) out.push(`</${tag}>`);
    }
  };
  walk((parseFragment(input) as unknown as P5Node).childNodes, 0);
  return { html: out.join(''), text: text.join(''), truncated: cut };
}

/* ---------------- xlsx ---------------- */

/** Built-in number formats that show a date or time (Excel ids). */
const DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
const BUILTIN_FORMATS: Record<number, string> = { 1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 37: '#,##0', 38: '#,##0', 39: '#,##0.00', 40: '#,##0.00', 48: '##0.0E+0', 49: '@' };

/** How a number format shows a value. */
export interface CellFormat {
  type: 'general' | 'number' | 'percent' | 'date' | 'text' | 'scientific';
  decimals: number;
  grouping: boolean;
  /** Date formats: whether the date and/or the time show. */
  date?: boolean;
  time?: boolean;
  seconds?: boolean;
  currency?: string;
}

/** Reads an Excel number format code into how the preview shows it (no full format engine). */
export function parseNumFmt(id: number, code: string | undefined): CellFormat {
  const fmt = code ?? BUILTIN_FORMATS[id];
  if (!fmt || /^general$/i.test(fmt)) {
    if (DATE_IDS.has(id)) return dateFormat(id === 18 || id === 19 || id === 20 || id === 21 || id === 45 || id === 46 || id === 47 ? 'h:mm:ss' : id === 22 ? 'd.m.yyyy h:mm' : 'd.m.yyyy');
    return { type: 'general', decimals: -1, grouping: false };
  }
  const first = fmt.split(';')[0];
  // Quoted text, escapes and [colour]/[$€-407] blocks are not format characters ([h] elapsed hours are).
  const bare = first.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[(?!h+\]|m+\]|s+\])[^\]]*\]/gi, '').replace(/_./g, '');
  if (first === '@') return { type: 'text', decimals: -1, grouping: false };
  if (DATE_IDS.has(id) || /[dyhs]/i.test(bare) || (/m/i.test(bare) && !/[#0?]/.test(bare))) return dateFormat(bare);
  const currency = /€|EUR/.test(first) ? '€' : /\[\$\$|"\$"|^\$/.test(first) ? '$' : undefined;
  const dec = /\.([0#?]+)/.exec(bare)?.[1].length ?? 0;
  if (/E[+-]/i.test(bare)) return { type: 'scientific', decimals: dec, grouping: false };
  if (bare.includes('%')) return { type: 'percent', decimals: dec, grouping: false };
  return { type: 'number', decimals: dec, grouping: /[#0],[#0]/.test(bare), currency };
}

function dateFormat(bare: string): CellFormat {
  const date = /[dy]/i.test(bare) || (/m/i.test(bare) && !/[hs]/i.test(bare));
  const time = /[hs]/i.test(bare);
  return { type: 'date', decimals: 0, grouping: false, date: date || !time, time, seconds: /s/i.test(bare) };
}

const numberFormats = new Map<string, Intl.NumberFormat>();
function nf(min: number, max: number, grouping: boolean): Intl.NumberFormat {
  const key = `${min}/${max}/${grouping}`;
  let f = numberFormats.get(key);
  if (!f) numberFormats.set(key, (f = new Intl.NumberFormat('de-DE', { minimumFractionDigits: min, maximumFractionDigits: max, useGrouping: grouping })));
  return f;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** An Excel serial date (days since 1900, or 1904) as a German date/time. */
export function excelDate(serial: number, f: CellFormat, date1904 = false): string {
  let days = serial + (date1904 ? 1462 : 0);
  // Excel counts 29 Feb 1900, which did not exist.
  if (!date1904 && days < 60) days += 1;
  const ms = Math.round((days - 25569) * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return String(serial);
  const day = `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${f.seconds ? `:${pad(d.getUTCSeconds())}` : ''}`;
  if (f.date && f.time) return `${day} ${time}`;
  return f.time && !f.date ? time : day;
}

/** A numeric cell as shown (de-DE). */
export function formatNumber(v: number, f: CellFormat, date1904 = false): string {
  if (!Number.isFinite(v)) return String(v);
  switch (f.type) {
    case 'date':
      return excelDate(v, f, date1904);
    case 'percent':
      return `${nf(f.decimals, f.decimals, false).format(v * 100)} %`;
    case 'scientific':
      return v.toExponential(Math.min(20, f.decimals)).replace('.', ',');
    case 'number': {
      const s = nf(f.decimals, f.decimals, f.grouping).format(v);
      return f.currency ? `${s} ${f.currency}` : s;
    }
    default: {
      // "General": up to ten significant digits, no thousands separator (years stay 2026).
      const r = Number(v.toPrecision(Math.abs(v) >= 1e15 ? 15 : 10));
      return Math.abs(r) >= 1e15 || (r !== 0 && Math.abs(r) < 1e-9) ? r.toExponential(4).replace('.', ',') : nf(0, 10, false).format(r);
    }
  }
}

/** "BC12" → [col 54 (0-based 53), row 12]. */
export function cellRef(ref: string): [number, number] | null {
  const m = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (!m) return null;
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return [col - 1, Number(m[2]) - 1];
}

export async function xlsxPreview(zip: ZipReader, deadline: number): Promise<AiFilePreview> {
  const wbXml = zip.text('xl/workbook.xml');
  if (!wbXml) throw new PreviewError('error', 'no workbook part');
  const rels = relations(zip, 'xl/_rels/workbook.xml.rels', 'xl');
  const sheets: { name: string; part: string }[] = [];
  let date1904 = false;
  scanXml(wbXml, {
    open: (name, a) => {
      const l = local(name);
      if (l === 'workbookPr') date1904 = a.date1904 === '1' || a.date1904 === 'true';
      if (l === 'sheet') {
        const rid = a['r:id'] ?? Object.entries(a).find(([k]) => k.endsWith(':id'))?.[1];
        const part = rid ? rels.get(rid) : undefined;
        if (part && a.state !== 'veryHidden') sheets.push({ name: a.name ?? '', part });
      }
    },
  });
  const strings = sharedStrings(zip);
  const formats = cellFormats(zip);
  const out: AiPreviewSheet[] = [];
  for (const s of sheets.slice(0, 30)) {
    checkTime(deadline);
    const xml = zip.text(s.part);
    if (xml === null) continue;
    out.push(readSheet(s.name, xml, strings, formats, date1904, deadline));
  }
  if (!out.length) throw new PreviewError('empty');
  return { kind: 'table', sheets: out };
}

function sharedStrings(zip: ZipReader): string[] {
  const xml = zip.text('xl/sharedStrings.xml');
  const out: string[] = [];
  if (!xml) return out;
  let cur: string[] | null = null;
  let inT = false;
  let phonetic = 0;
  scanXml(xml, {
    open: (name, _a, self) => {
      const l = local(name);
      if (l === 'si') cur = [];
      else if (l === 'rPh') phonetic += self ? 0 : 1;
      else if (l === 't' && !self) inT = true;
    },
    close: (name) => {
      const l = local(name);
      if (l === 't') inT = false;
      else if (l === 'rPh') phonetic = Math.max(0, phonetic - 1);
      else if (l === 'si' && cur) {
        out.push(cur.join(''));
        cur = null;
      }
    },
    text: (t) => {
      if (inT && cur && !phonetic) cur.push(t);
    },
  });
  return out;
}

function cellFormats(zip: ZipReader): CellFormat[] {
  const xml = zip.text('xl/styles.xml');
  if (!xml) return [];
  const custom = new Map<number, string>();
  const ids: number[] = [];
  let inXfs = false;
  scanXml(xml, {
    open: (name, a) => {
      const l = local(name);
      if (l === 'numFmt' && a.numFmtId) custom.set(Number(a.numFmtId), a.formatCode ?? '');
      else if (l === 'cellXfs') inXfs = true;
      else if (l === 'xf' && inXfs) ids.push(Number(a.numFmtId ?? 0));
    },
    close: (name) => {
      if (local(name) === 'cellXfs') inXfs = false;
    },
  });
  return ids.map((id) => parseNumFmt(id, custom.get(id)));
}

function readSheet(name: string, xml: string, strings: string[], formats: CellFormat[], date1904: boolean, deadline: number): AiPreviewSheet {
  const cells = new Map<number, Map<number, { v: string; num: boolean }>>();
  let maxRow = -1;
  let maxCol = -1;
  let row = -1;
  let col = -1;
  let cell: { t: string; s: number } | null = null;
  let value: string[] = [];
  let inV = false;
  let inIs = false;
  let rows = 0;
  scanXml(xml, {
    open: (tag, a, self) => {
      const l = local(tag);
      if (l === 'row') {
        row = a.r ? Number(a.r) - 1 : row + 1;
        col = -1;
        if (++rows % 2000 === 0) checkTime(deadline);
      } else if (l === 'c') {
        const ref = a.r ? cellRef(a.r) : null;
        col = ref ? ref[0] : col + 1;
        if (ref) row = ref[1];
        cell = self ? null : { t: a.t ?? 'n', s: Number(a.s ?? 0) };
        value = [];
      } else if (l === 'v' && cell) inV = !self;
      else if (l === 'is' && cell) inIs = true;
      else if (l === 't' && inIs) inV = !self;
    },
    close: (tag) => {
      const l = local(tag);
      if (l === 'v' || (l === 't' && inIs)) inV = false;
      else if (l === 'is') inIs = false;
      else if (l === 'c' && cell) {
        const raw = value.join('');
        const c = cell;
        cell = null;
        if (raw === '') return;
        let v: string;
        let num = false;
        if (c.t === 's') v = strings[Number(raw)] ?? '';
        else if (c.t === 'str' || c.t === 'inlineStr' || c.t === 'e') v = raw;
        else if (c.t === 'b') v = raw === '1' ? 'WAHR' : 'FALSCH';
        else if (c.t === 'd') {
          const d = new Date(raw);
          v = Number.isNaN(d.getTime()) ? raw : `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
        } else {
          const n = Number(raw);
          const f = formats[c.s] ?? { type: 'general', decimals: -1, grouping: false };
          v = Number.isNaN(n) ? raw : formatNumber(n, f, date1904);
          num = !Number.isNaN(n) && f.type !== 'date' && f.type !== 'text';
        }
        if (v === '') return;
        if (row > maxRow) maxRow = row;
        if (col > maxCol) maxCol = col;
        if (row >= AI_PREVIEW_MAX_ROWS || col >= AI_PREVIEW_MAX_COLS) return;
        let r = cells.get(row);
        if (!r) cells.set(row, (r = new Map()));
        r.set(col, { v: v.length > 2000 ? `${v.slice(0, 2000)}…` : v, num });
      }
    },
    text: (t) => {
      if (inV) value.push(t);
    },
  });
  const nRows = Math.min(maxRow + 1, AI_PREVIEW_MAX_ROWS);
  const nCols = Math.min(maxCol + 1, AI_PREVIEW_MAX_COLS);
  const rowsOut: string[][] = [];
  const numeric: number[][] = [];
  for (let r = 0; r < nRows; r++) {
    const src = cells.get(r);
    const line: string[] = new Array(nCols).fill('');
    const nums: number[] = [];
    if (src)
      for (const [c, x] of src) {
        line[c] = x.v;
        if (x.num) nums.push(c);
      }
    rowsOut.push(line);
    numeric.push(nums);
  }
  return { name, rows: rowsOut, numeric, truncated: maxRow + 1 > AI_PREVIEW_MAX_ROWS || maxCol + 1 > AI_PREVIEW_MAX_COLS, totalRows: maxRow + 1, cols: maxCol + 1 };
}

/* ---------------- pptx ---------------- */

/** Slides sent at most (the count says how many there are). */
const MAX_SLIDES = 200;
const IMAGES_PER_SLIDE = 4;

export async function pptxPreview(zip: ZipReader, deadline: number): Promise<AiFilePreview> {
  const pres = zip.text('ppt/presentation.xml');
  if (!pres) throw new PreviewError('error', 'no presentation part');
  const rels = relations(zip, 'ppt/_rels/presentation.xml.rels', 'ppt');
  const parts: string[] = [];
  scanXml(pres, {
    open: (name, a) => {
      if (local(name) !== 'sldId') return;
      const rid = a['r:id'] ?? Object.entries(a).find(([k]) => k.endsWith(':id'))?.[1];
      const part = rid ? rels.get(rid) : undefined;
      if (part) parts.push(part);
    },
  });
  const budget = { count: 0, bytes: 0 };
  const slides: AiPreviewSlide[] = [];
  for (const [i, part] of parts.slice(0, MAX_SLIDES).entries()) {
    checkTime(deadline);
    const xml = zip.text(part);
    if (xml === null) continue;
    const dir = part.slice(0, part.lastIndexOf('/'));
    const slideRels = relations(zip, `${dir}/_rels/${part.slice(dir.length + 1)}.rels`, dir);
    const s = readSlide(xml);
    const images: string[] = [];
    for (const rid of s.images.slice(0, IMAGES_PER_SLIDE)) {
      const target = slideRels.get(rid);
      const data = target ? zip.read(target) : null;
      if (!data || Date.now() > deadline) continue;
      const src = await smallImage(data, budget);
      if (src) images.push(src);
    }
    slides.push({ n: i + 1, title: s.title, texts: s.texts, images, layout: s.layout });
  }
  if (!parts.length) throw new PreviewError('empty');
  return { kind: 'slides', slides, total: parts.length };
}

/** Title, other paragraphs and picture relations of one slide. */
export function readSlide(xml: string): { title: string; texts: string[]; images: string[]; layout: 'title' | 'content' } {
  const title: string[] = [];
  const texts: string[] = [];
  const images: string[] = [];
  let layout: 'title' | 'content' = 'content';
  // The kind of placeholder of the shape we are in (title, ctrTitle, subTitle, body …), per nesting level.
  const shapes: string[] = [];
  let para: string[] | null = null;
  let inT = false;
  scanXml(xml, {
    open: (name, a, self) => {
      const l = local(name);
      if ((l === 'sp' || l === 'graphicFrame') && !self) shapes.push('');
      else if (l === 'ph' && shapes.length) {
        shapes[shapes.length - 1] = a.type ?? 'body';
        if (a.type === 'ctrTitle') layout = 'title';
      } else if (l === 'p' && name.startsWith('a:') && !self) para = [];
      else if (l === 't' && para && !self) inT = true;
      else if (l === 'br' && para) para.push('\n');
      else if (l === 'blip') {
        const rid = a['r:embed'] ?? Object.entries(a).find(([k]) => k.endsWith(':embed'))?.[1];
        if (rid) images.push(rid);
      }
    },
    close: (name) => {
      const l = local(name);
      if (l === 't') inT = false;
      else if (l === 'p' && name.startsWith('a:') && para) {
        const s = para.join('').trim();
        para = null;
        if (!s) return;
        const kind = shapes[shapes.length - 1] ?? '';
        if (kind === 'title' || kind === 'ctrTitle') title.push(s);
        else if (texts.length < 60) texts.push(s.length > 600 ? `${s.slice(0, 600)}…` : s);
      } else if (l === 'sp' || l === 'graphicFrame') shapes.pop();
    },
    text: (t) => {
      if (inT && para) para.push(t);
    },
  });
  return { title: title.join(' ').slice(0, 300), texts, images, layout };
}
