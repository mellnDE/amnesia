/**
 * Clipboard logic for pasting into the editor and the AI composer (2.18.2, A-4).
 *
 * Pure functions, no CodeMirror: which files a paste carries (`items` and `files`, without
 * duplicates – WKWebView/Safari often leave `files` empty), images that only come as HTML
 * (`<img src="data:…">`, blob URLs, external URLs), HTML → Markdown like Obsidian does, a URL
 * pasted over a selection → `[text](url)`, and the "plain text" flag for Mod-Shift-V.
 */

import { encodeHref } from '@vault/markdown';

/** The parts of `DataTransfer` we read (real `DataTransfer` objects satisfy this). */
export interface ClipboardLike {
  readonly items?: ArrayLike<{ readonly kind: string; readonly type: string; getAsFile(): File | null }> | null;
  readonly files?: ArrayLike<File> | null;
  readonly types?: ArrayLike<string> | null;
  getData(format: string): string;
}

/* ------------------------------------------------------------------ files */

const fileKey = (f: File) => `${f.name}\u0000${f.size}\u0000${f.type}`;

/**
 * All files of a paste/drop: `items` with `kind === 'file'` plus `files`, without duplicates
 * (Chrome lists the same file in both, as different `File` objects).
 */
export function clipboardFiles(data: ClipboardLike | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<string>();
  const add = (f: File | null | undefined) => {
    if (!f) return;
    const k = fileKey(f);
    if (seen.has(k)) return;
    seen.add(k);
    out.push(f);
  };
  for (const f of Array.from(data.files ?? [])) add(f);
  for (const it of Array.from(data.items ?? [])) {
    if (it.kind !== 'file') continue;
    try {
      add(it.getAsFile());
    } catch {
      /* some engines throw for unsupported items */
    }
  }
  return out;
}

const isImageFile = (f: File) => f.type.startsWith('image/');

/**
 * Names browsers give to pasted content that has no file behind it: Chrome and WKWebView "image.png",
 * macOS "Pasted Graphic 2", "blob", or only an extension. Only for pastes – a dropped "image.png" keeps its name.
 */
export const GENERIC_CLIPBOARD_NAME = /^(?:image\.(?:png|jpe?g|gif|webp|tiff?|bmp|heic)|blob|pasted graphic(?: \d+)?(?:\.[a-z0-9]+)?|\.[a-z0-9]+)?$/i;

/**
 * Nameless images in several formats (macOS offers one screenshot as PNG and TIFF) are one picture:
 * keep one, PNG first. Named files and a single format stay as they are.
 */
function onePicture(files: File[]): File[] {
  if (files.length < 2 || !files.every((f) => isImageFile(f) && !f.name)) return files;
  if (new Set(files.map((f) => f.type)).size < 2) return files;
  return [files.find((f) => f.type === 'image/png') ?? files[0]];
}

/** A pasted file with a generic name loses it, so the uploader names it ("Eingefügtes Bild <time>.png"). */
function unnamed(f: File): File {
  return GENERIC_CLIPBOARD_NAME.test(f.name.trim()) && f.name !== '' ? new File([f], '', { type: f.type, lastModified: f.lastModified }) : f;
}

/** File extension for a MIME type (pasted images often have no usable name). */
export function extensionForMime(mime: string): string {
  const m = mime.toLowerCase().split(';')[0].trim();
  const known: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/pjpeg': 'jpg',
    'image/svg+xml': 'svg',
    'image/x-icon': 'ico',
    'image/vnd.microsoft.icon': 'ico',
    'image/tiff': 'tiff',
    'text/plain': 'txt',
    'text/markdown': 'md',
    'application/pdf': 'pdf',
  };
  if (known[m]) return known[m];
  const sub = (m.split('/')[1] ?? '').replace(/^x-/, '').replace(/[^a-z0-9]/g, '');
  return sub || 'bin';
}

/** Longest `data:` URL turned into a file (~20 MB of image). */
export const MAX_DATA_URL = Math.ceil((20 * 1024 * 1024 * 4) / 3) + 256;

/** `data:` URL → File (empty name, so the uploader picks a "pasted" name). Null for anything else. */
export function dataUrlToFile(src: string): File | null {
  // Base64 of more than ~20 MB: skip instead of freezing the tab.
  if (src.length > MAX_DATA_URL) return null;
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/is.exec(src.trim());
  if (!m) return null;
  const mime = (m[1] || 'text/plain').toLowerCase();
  if (!mime.startsWith('image/')) return null;
  try {
    let bytes: Uint8Array;
    if (m[3]) {
      const bin = atob(m[4].replace(/\s+/g, ''));
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } else {
      bytes = new TextEncoder().encode(decodeURIComponent(m[4]));
    }
    return new File([bytes as BlobPart], '', { type: mime });
  } catch {
    return null;
  }
}

/** Image sources from HTML (`data:` and `blob:`) → files. Blob URLs only work in the page that made them; failures are skipped. */
export async function imageSourcesToFiles(srcs: readonly string[], fetcher: typeof fetch = (...a) => fetch(...a)): Promise<File[]> {
  const out: File[] = [];
  for (const src of srcs) {
    if (/^data:/i.test(src)) {
      const f = dataUrlToFile(src);
      if (f) out.push(f);
    } else if (/^blob:/i.test(src)) {
      try {
        const blob = await (await fetcher(src)).blob();
        if (blob.type.startsWith('image/')) out.push(new File([blob], '', { type: blob.type }));
      } catch {
        /* blob URL of another page – not reachable */
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------ HTML tree */

/** Minimal HTML tree the converter works on (built from DOMParser in the browser, from parse5 in tests). */
export type HNode = { type: 'text'; value: string } | { type: 'element'; tag: string; attrs: Record<string, string>; children: HNode[] };

/** Parses HTML with the browser's DOMParser (inert: no scripts run, no images load). Empty without a DOM. */
export function parseHtml(html: string): HNode[] {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return fromDom(doc.body);
}

function fromDom(parent: Node): HNode[] {
  const out: HNode[] = [];
  for (const n of Array.from(parent.childNodes)) {
    if (n.nodeType === 3) out.push({ type: 'text', value: n.nodeValue ?? '' });
    else if (n.nodeType === 1) {
      const el = n as Element;
      const attrs: Record<string, string> = {};
      for (const a of Array.from(el.attributes)) attrs[a.name.toLowerCase()] = a.value;
      const kids = el.tagName.toLowerCase() === 'template' ? [] : fromDom(el);
      out.push({ type: 'element', tag: el.tagName.toLowerCase(), attrs, children: kids });
    }
  }
  return out;
}

const SKIP = new Set(['script', 'style', 'head', 'title', 'meta', 'link', 'noscript', 'template', 'iframe', 'object', 'embed', 'svg', 'canvas', 'video', 'audio', 'select', 'textarea', 'button', 'input', 'colgroup', 'col']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'aside', 'nav', 'figure', 'figcaption', 'address', 'details', 'summary', 'dl', 'dt', 'dd', 'center', 'form', 'fieldset', 'body', 'html']);

function textOf(nodes: HNode[]): string {
  let s = '';
  for (const n of nodes) {
    if (n.type === 'text') s += n.value;
    else if (n.tag === 'br') s += '\n';
    else if (!SKIP.has(n.tag)) s += textOf(n.children);
  }
  return s;
}

/** Image sources if the HTML is nothing but images (Safari/Chrome "Copy image"), else null. */
export function htmlImageSources(nodes: HNode[]): string[] | null {
  return htmlImages(nodes)?.map((i) => i.src) ?? null;
}

/** Like htmlImageSources, with each image's alt text. */
export function htmlImages(nodes: HNode[]): { src: string; alt: string }[] | null {
  const imgs: { src: string; alt: string }[] = [];
  let text = false;
  const walk = (list: HNode[]) => {
    for (const n of list) {
      if (n.type === 'text') {
        if (n.value.trim()) text = true;
      } else if (n.tag === 'img') {
        if (n.attrs.src) imgs.push({ src: n.attrs.src.trim(), alt: n.attrs.alt ?? '' });
      } else if (!SKIP.has(n.tag)) walk(n.children);
    }
  };
  walk(nodes);
  return !text && imgs.length ? imgs : null;
}

/**
 * Alt text for `![alt](url)`: one line, at most 500 characters; `|` becomes " / " (Obsidian would read
 * "a|300" as a width, and it breaks table rows); `\`, `[`, `]` and backticks escaped.
 */
export function altText(alt: string): string {
  // White space collapsed first: `/\s*\|\s*/` started anew in every long run of it (quadratic).
  return alt
    .replace(/\s+/g, ' ')
    .replace(/ ?\| ?/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500)
    .replace(/([\\[\]`])/g, '\\$1');
}

/* ------------------------------------------------------------------ HTML → Markdown */

interface Ctx {
  /** Set when the HTML carried structure plain text would lose (headings, emphasis, links, lists …). */
  rich: boolean;
  linkFor?: LinkFor;
}

/** Link markup for a vault file in the vault's link format (the editor's `linkFor`). */
export type LinkFor = (path: string, embed: boolean) => string;

/** A target or heading that can go into [[…]] or a Markdown link without breaking it. */
const safeLinkPart = (s: string) => !!s && s.length <= 500 && !/[\[\]|#^<>\n\r]/.test(s);

/** A link to a vault note (copied from the reading view): the vault's link format, with heading and alias. */
function vaultLink(linkFor: LinkFor | undefined, path: string, heading: string, alias: string): string {
  const base = linkFor ? linkFor(path, false) : `[[${path.replace(/\.md$/i, '')}]]`;
  const wiki = /^\[\[([^\]|]*)(?:\|[^\]]*)?\]\]$/.exec(base);
  if (wiki) return `[[${wiki[1]}${heading ? '#' + heading : ''}${alias ? '|' + alias : ''}]]`;
  const md = /^\[(.*)\]\((.*)\)$/.exec(base);
  if (md) {
    const url = md[2].startsWith('<') ? md[2].slice(1, -1) : md[2];
    // Encoded like Obsidian writes link targets: "&", ",", "+" stay (Obsidian finds no heading by %26, Q-172).
    const full = heading ? `${url}#${encodeHref(heading)}` : url;
    return `[${alias || md[1]}](${destination(full)})`;
  }
  return base;
}

const styleOf = (n: HNode) => (n.type === 'element' ? (n.attrs.style ?? '').toLowerCase().replace(/\s+/g, '') : '');
const boldStyle = (s: string) => /font-weight:(bold|bolder|[6-9]00)/.test(s);
const notBoldStyle = (s: string) => /font-weight:(normal|lighter|[1-4]00)/.test(s);
const italicStyle = (s: string) => /font-style:(italic|oblique)/.test(s);
const strikeStyle = (s: string) => /text-decoration[a-z-]*:[^;]*line-through/.test(s);

/** Escapes characters that would turn plain text into Markdown syntax. */
function escapeText(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/([*`[\]])/g, '\\$1')
    .replace(/(^|[^\p{L}\p{N}])_|_(?=$|[^\p{L}\p{N}])/gu, (m) => m.replace('_', '\\_'))
    .replace(/==/g, '\\=\\=');
}

/** Wraps inline content in a marker, keeping surrounding spaces outside (`** x **` would not render). */
function wrap(inner: string, mark: string): string {
  const core = inner.trim();
  if (!core) return inner;
  const lead = inner.slice(0, inner.length - inner.trimStart().length);
  const trail = inner.slice(inner.trimEnd().length);
  return `${lead}${mark}${core}${mark}${trail}`;
}

function codeSpan(text: string): string {
  const t = text.replace(/\n/g, ' ');
  const longest = Math.max(0, ...(t.match(/`+/g) ?? []).map((x) => x.length));
  const fence = '`'.repeat(longest + 1);
  const pad = t.startsWith('`') || t.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${t}${pad}${fence}`;
}

const SAFE_HREF = /^(https?:|mailto:|obsidian:|tel:)/i;
const destination = (url: string) => (/[\s()<>]/.test(url) ? `<${url.replace(/[<>]/g, encodeURIComponent)}>` : url);

function inline(nodes: HNode[], ctx: Ctx): string {
  let s = '';
  for (const n of nodes) s += inlineNode(n, ctx);
  return s;
}

function inlineNode(n: HNode, ctx: Ctx): string {
  if (n.type === 'text') return escapeText(n.value.replace(/[\t\n\r ]+/g, ' ').replace(/\u00a0/g, ' '));
  const { tag, attrs, children } = n;
  if (SKIP.has(tag)) {
    // Task checkbox inside a list item is handled by the list; others drop out.
    return '';
  }
  if (tag === 'br') return '\n';
  if (BLOCK.has(tag) || /^h[1-6]$/.test(tag) || ['ul', 'ol', 'li', 'pre', 'blockquote', 'table', 'hr'].includes(tag)) return block([n], ctx);
  const style = styleOf(n);
  switch (tag) {
    case 'strong':
    case 'b': {
      const inner = inline(children, ctx);
      // Google Docs wraps the whole clipboard in <b style="font-weight:normal">.
      if (notBoldStyle(style)) return inner;
      ctx.rich = true;
      return wrap(inner, '**');
    }
    case 'em':
    case 'i':
    case 'cite':
    case 'dfn':
      ctx.rich = true;
      return wrap(inline(children, ctx), '*');
    case 'del':
    case 's':
    case 'strike':
      ctx.rich = true;
      return wrap(inline(children, ctx), '~~');
    case 'mark':
      ctx.rich = true;
      return wrap(inline(children, ctx), '==');
    case 'code':
    case 'kbd':
    case 'samp':
    case 'tt': {
      const t = textOf(children);
      if (!t) return '';
      ctx.rich = true;
      return codeSpan(t);
    }
    case 'img': {
      const src = (attrs.src ?? '').trim();
      // data:/blob: images inside text would put megabytes into the note – keep only the alt text.
      if (!/^https?:/i.test(src)) return escapeText((attrs.alt ?? '').replace(/\s+/g, ' ').trim());
      ctx.rich = true;
      return `![${altText(attrs.alt ?? '')}](${destination(src)})`;
    }
    case 'a': {
      const label = inline(children, ctx);
      const cls = ` ${attrs.class ?? ''} `;
      // Copied from this app's reading view: wikilinks and tags go back to Obsidian syntax.
      if (cls.includes(' internal-link ') && attrs['data-href']) {
        const path = attrs['data-href'];
        // Only names that are safe inside [[…]]; anything else stays plain text.
        if (!safeLinkPart(path)) return label;
        ctx.rich = true;
        const heading = attrs['data-heading'] && safeLinkPart(attrs['data-heading']) ? attrs['data-heading'] : '';
        const text = label.trim().replace(/\\([*`[\]_=\\])/g, '$1');
        const shown = (path.split('/').pop() ?? '').replace(/\.md$/i, '');
        const alias = text && text !== shown && text !== path.replace(/\.md$/i, '') && !/[\[\]|\n]/.test(text) ? text : '';
        return vaultLink(ctx.linkFor, path, heading, alias);
      }
      if (cls.includes(' tag ') && attrs['data-tag']) return /^[\p{L}\p{N}_/-]+$/u.test(attrs['data-tag']) ? `#${attrs['data-tag']}` : label;
      const href = (attrs.href ?? '').trim();
      if (!SAFE_HREF.test(href)) return label;
      ctx.rich = true;
      const text = label.trim();
      if (!text || text === href || text === escapeText(href)) return /^https?:/i.test(href) ? href : `<${href}>`;
      const lead = label.slice(0, label.length - label.trimStart().length);
      const trail = label.slice(label.trimEnd().length);
      return `${lead}[${text}](${destination(href)})${trail}`;
    }
    case 'sub':
    case 'sup':
    case 'u':
    case 'small':
    case 'big':
    case 'abbr':
    case 'q':
    case 'time':
    case 'label':
    case 'font':
    case 'span':
    default: {
      // Google Docs, Word and Pages mark emphasis with styles on spans.
      let inner = inline(children, ctx);
      if (tag === 'q') inner = `„${inner}“`;
      if (boldStyle(style)) {
        ctx.rich = true;
        inner = wrap(inner, '**');
      }
      if (italicStyle(style)) {
        ctx.rich = true;
        inner = wrap(inner, '*');
      }
      if (strikeStyle(style)) {
        ctx.rich = true;
        inner = wrap(inner, '~~');
      }
      return inner;
    }
  }
}

/** Cleans an inline run: trims lines, collapses spaces, no blank lines inside. */
function tidyInline(s: string): string {
  return trimNewlines(
    s
      .split('\n')
      .map((l) => l.replace(/ {2,}/g, ' ').trim())
      .join('\n'),
  );
}

/** Strips newlines at both ends with an index loop (`/^\n+|\n+$/` is quadratic on long <br> runs). */
function trimNewlines(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s.charCodeAt(a) === 10) a++;
  while (b > a && s.charCodeAt(b - 1) === 10) b--;
  return s.slice(a, b);
}

function languageOf(n: HNode): string {
  if (n.type !== 'element') return '';
  return /(?:^|\s)(?:language|lang)-([\w#+-]+)/i.exec(n.attrs.class ?? '')?.[1] ?? n.attrs['data-language'] ?? '';
}

function codeBlock(n: HNode & { type: 'element' }): string {
  const code = n.children.find((c): c is HNode & { type: 'element' } => c.type === 'element' && c.tag === 'code');
  const text = textOf(n.children).replace(/\u00a0/g, ' ').replace(/\n$/, '');
  const lang = languageOf(n) || (code ? languageOf(code) : '');
  const longest = Math.max(2, ...(text.match(/^`+/gm) ?? []).map((x) => x.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${lang}\n${text}\n${fence}`;
}

function list(n: HNode & { type: 'element' }, ctx: Ctx): string {
  ctx.rich = true;
  const ordered = n.tag === 'ol';
  let num = Number.parseInt(n.attrs.start ?? '1', 10);
  if (!Number.isFinite(num)) num = 1;
  const items: string[] = [];
  for (const li of n.children) {
    if (li.type !== 'element') continue;
    if (li.tag === 'ul' || li.tag === 'ol') {
      // Nested list directly in a list (invalid but common) belongs to the previous item.
      const nested = indent(list(li, ctx), '    ');
      if (items.length) items[items.length - 1] += `\n${nested}`;
      else items.push(nested);
      continue;
    }
    if (li.tag !== 'li') continue;
    let marker = ordered ? `${num++}. ` : '- ';
    const box = findCheckbox(li.children);
    if (box) marker += `[${box.attrs.checked !== undefined ? 'x' : ' '}] `;
    let body = blocks(li.children, ctx).trim();
    // Tight lists (the common case) – blank lines only where code, quotes or tables need them.
    if (!hasTag(li.children, ['pre', 'blockquote', 'table'])) body = body.replace(/\n{2,}/g, '\n');
    const pad = ' '.repeat(marker.length);
    items.push(marker + body.split('\n').map((l, i) => (i === 0 || !l ? l : pad + l)).join('\n'));
  }
  return items.join('\n');
}

function hasTag(nodes: HNode[], tags: string[]): boolean {
  return nodes.some((n) => n.type === 'element' && (tags.includes(n.tag) || hasTag(n.children, tags)));
}

function findCheckbox(nodes: HNode[]): (HNode & { type: 'element' }) | null {
  for (const n of nodes) {
    if (n.type !== 'element') continue;
    if (n.tag === 'input' && (n.attrs.type ?? '').toLowerCase() === 'checkbox') return n;
    if (n.tag === 'ul' || n.tag === 'ol') continue;
    const inner = findCheckbox(n.children);
    if (inner) return inner;
  }
  return null;
}

const indent = (s: string, pad: string) => s.split('\n').map((l) => (l ? pad + l : l)).join('\n');

function table(n: HNode & { type: 'element' }, ctx: Ctx): string {
  const rows: { cells: string[]; head: boolean }[] = [];
  const collect = (list: HNode[]) => {
    for (const c of list) {
      if (c.type !== 'element') continue;
      if (c.tag === 'tr') {
        const cells = c.children.filter((x): x is HNode & { type: 'element' } => x.type === 'element' && (x.tag === 'td' || x.tag === 'th'));
        rows.push({
          cells: cells.map((x) => tidyInline(inline(x.children, ctx)).replace(/\n+/g, ' ').replace(/\|/g, '\\|')),
          head: cells.length > 0 && cells.every((x) => x.tag === 'th'),
        });
      } else if (['thead', 'tbody', 'tfoot'].includes(c.tag)) collect(c.children);
    }
  };
  collect(n.children);
  if (!rows.length) return '';
  ctx.rich = true;
  const cols = Math.max(...rows.map((r) => r.cells.length));
  const line = (cells: string[]) => `| ${Array.from({ length: cols }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  const [first, ...rest] = rows;
  return [line(first.cells), `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`, ...rest.map((r) => line(r.cells))].join('\n');
}

/** One block element (or an inline run) → Markdown. */
function block(nodes: HNode[], ctx: Ctx): string {
  return `\n\n${blocks(nodes, ctx)}\n\n`;
}

/** A sequence of nodes → Markdown blocks separated by blank lines. */
function blocks(nodes: HNode[], ctx: Ctx): string {
  const parts: string[] = [];
  let run: HNode[] = [];
  const flush = () => {
    if (!run.length) return;
    const text = tidyInline(inline(run, ctx)).split('\n').map(escapeLineStart).join('\n');
    if (text) parts.push(text);
    run = [];
  };
  for (const n of nodes) {
    if (n.type === 'element' && SKIP.has(n.tag)) continue;
    if (n.type === 'text' || !isBlockTag(n.tag)) {
      // An inline wrapper around blocks (Google Docs: <b style="font-weight:normal"><p>…</p></b>) is only a container.
      if (n.type === 'element' && hasBlock(n.children)) {
        flush();
        const inner = blocks(n.children, ctx);
        if (inner) parts.push(inner);
      } else run.push(n);
      continue;
    }
    flush();
    const md = trimNewlines(blockElement(n, ctx));
    if (md) parts.push(md);
  }
  flush();
  return parts.join('\n\n');
}

function hasBlock(nodes: HNode[]): boolean {
  return nodes.some((n) => n.type === 'element' && !SKIP.has(n.tag) && (isBlockTag(n.tag) || hasBlock(n.children)));
}

/** Plain text that would start a heading, quote or list in Markdown gets a backslash. */
const escapeLineStart = (l: string) => l.replace(/^(#{1,6}\s|>|[-+]\s)/, '\\$1').replace(/^(\d+)([.)]\s)/, '$1\\$2');

const isBlockTag = (tag: string) => BLOCK.has(tag) || /^h[1-6]$/.test(tag) || ['ul', 'ol', 'li', 'pre', 'blockquote', 'table', 'hr'].includes(tag);

function blockElement(n: HNode & { type: 'element' }, ctx: Ctx): string {
  const h = /^h([1-6])$/.exec(n.tag);
  if (h) {
    const text = tidyInline(inline(n.children, ctx)).replace(/\n+/g, ' ');
    if (!text) return '';
    ctx.rich = true;
    return `${'#'.repeat(Number(h[1]))} ${text}`;
  }
  switch (n.tag) {
    case 'ul':
    case 'ol':
      return list(n, ctx);
    case 'li':
      return list({ type: 'element', tag: 'ul', attrs: {}, children: [n] }, ctx);
    case 'pre':
      ctx.rich = true;
      return codeBlock(n);
    case 'blockquote': {
      const inner = blocks(n.children, ctx);
      if (!inner) return '';
      ctx.rich = true;
      return inner
        .split('\n')
        .map((l) => (l ? `> ${l}` : '>'))
        .join('\n');
    }
    case 'table':
      return table(n, ctx);
    case 'hr':
      ctx.rich = true;
      return '---';
    default:
      return blocks(n.children, ctx);
  }
}

/**
 * HTML (from the clipboard) → Markdown. `rich` says whether the HTML had any structure; without
 * it the caller should paste `text/plain` instead (code editors, plain divs and spans).
 */
export function htmlToMarkdown(input: string | HNode[], parse: (html: string) => HNode[] = parseHtml, linkFor?: LinkFor): { markdown: string; rich: boolean } {
  const nodes = typeof input === 'string' ? parse(input) : input;
  const ctx: Ctx = { rich: false, linkFor };
  // Line ends trimmed per line (`/[ \t]+$/gm` is quadratic on long whitespace runs).
  const markdown = blocks(nodes, ctx)
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { markdown, rich: ctx.rich && !!markdown };
}

/* ------------------------------------------------------------------ links */

const URL_RE = /^(?:https?:\/\/|mailto:|obsidian:\/\/)[^\s]+$/i;

/** Whether `s` is a single URL (what "paste a link over a selection" reacts to). */
export const isUrl = (s: string) => URL_RE.test(s.trim());

/** A URL pasted over selected text → `[text](url)`; null when it does not apply. */
export function linkOverSelection(selection: string, pasted: string): string | null {
  const url = pasted.trim();
  if (!selection || selection.length > 2000 || url.length > 4000 || !isUrl(url) || isUrl(selection) || /\n/.test(selection) || /^\s|\s$/.test(selection)) return null;
  // Already a link, an embed or code – leave the paste alone.
  if (/^!?\[.*\]\(.*\)$|^!?\[\[.*\]\]$|^`.*`$/s.test(selection)) return null;
  const text = selection.replace(/([[\]])/g, '\\$1');
  return `[${text}](${destination(url)})`;
}

/* ------------------------------------------------------------------ plan */

export type PastePlan =
  /** Upload these files and embed/link them. */
  | { kind: 'files'; files: File[] }
  /** The HTML only had images with `data:`/`blob:` sources: turn them into files (async), then like `files`. */
  | { kind: 'image-sources'; srcs: string[] }
  /** Insert this text instead of the default paste. */
  | { kind: 'text'; text: string };

export interface PasteContext {
  /** Mod-Shift-V: paste plain text (CodeMirror's default). */
  plain?: boolean;
  /** The selected text (single selection), for URL-over-selection. */
  selection?: string;
  /** Whether HTML → Markdown applies (editor yes, composer no). */
  markdown?: boolean;
  parse?: (html: string) => HNode[];
  /** Link format for notes copied from the reading view (editor option `linkFor`). */
  linkFor?: LinkFor;
}

/**
 * What a paste should do; null = leave it to the default (CodeMirror inserts `text/plain`).
 *
 * Order: Mod-Shift-V → plain; files (screenshots, Finder, "Copy image") – unless they are only the
 * picture Office apps add next to rich text; a URL over a selection; HTML that is only images;
 * HTML with structure → Markdown.
 */
export function planPaste(data: ClipboardLike | null | undefined, cx: PasteContext = {}): PastePlan | null {
  if (!data || cx.plain) return null;
  const parse = cx.parse ?? parseHtml;
  const html = safeGet(data, 'text/html');
  const files = clipboardFiles(data);
  let nodes: HNode[] | null = null;
  const tree = () => (nodes ??= html ? parse(html) : []);

  if (files.length) {
    // Word, Excel, Pages … put a rendered picture of the copied text next to the HTML: prefer the text.
    const officeImage = files.every(isImageFile) && !!html && !!textOf(tree()).trim();
    if (!officeImage) return { kind: 'files', files: onePicture(files.map(unnamed)) };
  }

  const text = safeGet(data, 'text/plain');
  if (cx.selection) {
    const link = linkOverSelection(cx.selection, text);
    if (link) return { kind: 'text', text: link };
  }

  if (!html) return null;
  const imgs = htmlImages(tree());
  if (imgs) {
    // Uploaded like a pasted image file: Obsidian embeds those as ![[Pasted image ….png]] without alt text.
    const local = imgs.filter((i) => /^(data|blob):/i.test(i.src)).map((i) => i.src);
    if (local.length) return { kind: 'image-sources', srcs: local };
    // External images (Safari's "Copy image" sometimes only gives HTML): embed by URL with the alt text, never fetched by the server.
    if (cx.markdown === false) return null;
    const ext = imgs.filter((i) => /^https?:/i.test(i.src));
    return ext.length ? { kind: 'text', text: ext.map((i) => `![${altText(i.alt)}](${destination(i.src)})`).join('\n') } : null;
  }
  if (cx.markdown === false) return null;
  // Code editors (VS Code) put syntax-coloured HTML on the clipboard – their text/plain is the real thing.
  const types = Array.from(data.types ?? []);
  if (types.includes('vscode-editor-data')) return null;
  const { markdown, rich } = htmlToMarkdown(tree(), parse, cx.linkFor);
  if (!rich || markdown === text.trim()) return null;
  return { kind: 'text', text: markdown };
}

function safeGet(data: ClipboardLike, format: string): string {
  try {
    return data.getData(format) ?? '';
  } catch {
    return '';
  }
}

/**
 * Reads the system clipboard with the async Clipboard API (for menu entries "Einfügen", where no paste
 * event exists) and returns it in the same shape as a paste event's `clipboardData`. Null when blocked.
 */
export async function readClipboard(clip: Pick<Clipboard, 'read'> | undefined = typeof navigator !== 'undefined' ? navigator.clipboard : undefined): Promise<ClipboardLike | null> {
  if (!clip?.read) return null;
  try {
    const files: File[] = [];
    const strings = new Map<string, string[]>();
    for (const item of await clip.read()) {
      // One picture per item (macOS offers PNG and TIFF of the same screenshot): PNG first.
      const images = item.types.filter((t) => t.startsWith('image/'));
      const image = images.includes('image/png') ? 'image/png' : images[0];
      if (image) files.push(new File([await item.getType(image)], '', { type: image }));
      for (const type of ['text/html', 'text/plain']) {
        if (item.types.includes(type)) strings.set(type, [...(strings.get(type) ?? []), await (await item.getType(type)).text()]);
      }
    }
    return { files, types: [...strings.keys(), ...(files.length ? ['Files'] : [])], getData: (f) => strings.get(f)?.join('\n') ?? '' };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ Mod-Shift-V */

const plainArmed = new WeakMap<object, number>();

/** Mod-Shift-V was pressed: the next paste within `ms` is plain text. */
export function armPlainPaste(target: object, now = Date.now(), ms = 1000): void {
  plainArmed.set(target, now + ms);
}

/** Whether the paste that is happening now is a plain one (consumes the flag). */
export function takePlainPaste(target: object, now = Date.now()): boolean {
  const until = plainArmed.get(target);
  plainArmed.delete(target);
  return until !== undefined && now <= until;
}
