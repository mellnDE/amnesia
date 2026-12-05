import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { Readable } from 'node:stream';
import { parse as parseHtml, type DefaultTreeAdapterMap } from 'parse5';

/**
 * Web access of Ask AI: search through SearXNG (address set by the admin, may be in the local network)
 * and loading pages found by the search or added by users. Pages are loaded only from public addresses:
 * the address is checked when the connection is made (also after redirects and DNS changes), so a
 * search result or a user cannot make the server request something in its own network.
 */

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export class WebError extends Error {}

// Neutral name: importing VERSION from app.ts would close an import cycle (app → ai-service → web).
const USER_AGENT = 'Mozilla/5.0 (compatible; VaultServer)';

/* ---------------- SearXNG ---------------- */

export interface SearxngOptions {
  /** Comma-separated engine names (empty: the instance's default engines). */
  engines?: string;
  /** Search language ("de", "auto" …; empty: the instance's default). */
  language?: string;
}

/** Engine list in the form SearXNG expects ("bing, duckduckgo web" → "bing,duckduckgo web"). */
export const engineList = (engines: string | undefined) =>
  (engines ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .join(',');

/** Search URL: a template with <query> / {query} or a base URL (".../search" is added). */
export function searxngUrl(base: string, query: string, opts: SearxngOptions = {}): string {
  const q = encodeURIComponent(query);
  const b = base.trim();
  if (/<query>|\{query\}/.test(b)) {
    const t = b.replace(/<query>|\{query\}/g, q);
    if (!/[?&]format=/.test(t)) return withOptions(`${t}${t.includes('?') ? '&' : '?'}format=json`, opts);
    return withOptions(t, opts);
  }
  const u = new URL(b);
  if (!/\/search\/?$/.test(u.pathname)) u.pathname = `${u.pathname.replace(/\/+$/, '')}/search`;
  u.searchParams.set('q', query);
  u.searchParams.set('format', 'json');
  return withOptions(u.toString(), opts);
}

/** Adds engines and language unless the address sets them already. */
function withOptions(url: string, opts: SearxngOptions): string {
  let out = url;
  const engines = engineList(opts.engines);
  if (engines && !/[?&]engines=/.test(out)) out += `&engines=${encodeURIComponent(engines)}`;
  const language = (opts.language ?? '').trim();
  if (language && !/[?&]language=/.test(out)) out += `&language=${encodeURIComponent(language)}`;
  return out;
}

/** Address of the instance's /config (engine list) from the search address. */
export function searxngConfigUrl(base: string): string {
  const u = new URL(base.trim().replace(/<query>|\{query\}/g, ''));
  u.pathname = `${u.pathname.replace(/\/search\/?$/, '').replace(/\/+$/, '')}/config`;
  u.search = '';
  u.hash = '';
  return u.toString();
}

const normUrl = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();

export interface SearxngAnswer {
  results: SearchResult[];
  /** Engines that failed, with SearXNG's reason ("brave: Suspended: too many requests"). */
  unresponsive: string[];
}

async function searxngGet(url: string, signal?: AbortSignal): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, signal: signal ?? AbortSignal.timeout(15_000) });
  } catch (e) {
    if ((e as Error).name === 'AbortError' && signal?.aborted) throw e;
    const cause = (e as { cause?: { code?: string } }).cause;
    throw new WebError(`SearXNG nicht erreichbar: ${cause?.code ?? (e as Error).message}`);
  }
  if (res.status === 403) throw new WebError('SearXNG lehnt JSON ab – in settings.yml unter search.formats „json“ ergänzen');
  if (!res.ok) throw new WebError(`SearXNG antwortet mit ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new WebError('SearXNG liefert kein JSON – ist die URL richtig?');
  }
}

/** Results of a SearXNG query (results, instant answers and info boxes, without duplicates) and failed engines. */
export async function searxngQuery(base: string, query: string, count: number, opts: SearxngOptions & { signal?: AbortSignal } = {}): Promise<SearxngAnswer> {
  const body = await searxngGet(searxngUrl(base, query, opts), opts.signal);
  const out: SearchResult[] = [];
  const seen = new Set<string>();
  const add = (title: unknown, url: unknown, snippet: unknown) => {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return;
    const key = normUrl(url);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ title: String(title || url).trim().slice(0, 300), url, snippet: String(snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000) });
  };
  for (const a of body?.answers ?? []) if (a && typeof a === 'object') add(a.title ?? a.url, a.url, a.answer ?? a.content);
  for (const r of body?.results ?? []) add(r?.title, r?.url, r?.content);
  for (const i of body?.infoboxes ?? []) add(i?.infobox, i?.urls?.[0]?.url ?? i?.id, i?.content);
  const unresponsive = (Array.isArray(body?.unresponsive_engines) ? body.unresponsive_engines : [])
    .filter((e: unknown) => Array.isArray(e) && typeof e[0] === 'string')
    .map((e: unknown[]) => (e[1] ? `${e[0]}: ${String(e[1]).slice(0, 100)}` : String(e[0])));
  return { results: out.slice(0, count), unresponsive };
}

/** Results of a SearXNG query (results, instant answers and info boxes), without duplicates. */
export async function searxngSearch(base: string, query: string, count: number, signal?: AbortSignal): Promise<SearchResult[]> {
  return (await searxngQuery(base, query, count, { signal })).results;
}

export interface SearxngEngine {
  name: string;
  /** Active without being asked for (the instance's default). */
  enabled: boolean;
}

/** Web search engines (category "general") of the instance, from its /config. */
export async function searxngEngines(base: string, signal?: AbortSignal): Promise<SearxngEngine[]> {
  let url: string;
  try {
    url = searxngConfigUrl(base);
  } catch {
    throw new WebError('Ungültige SearXNG-Adresse');
  }
  const body = await searxngGet(url, signal);
  const engines: SearxngEngine[] = [];
  for (const e of Array.isArray(body?.engines) ? body.engines : []) {
    if (typeof e?.name !== 'string' || !Array.isArray(e.categories) || !e.categories.includes('general')) continue;
    engines.push({ name: e.name, enabled: !!e.enabled });
  }
  return engines.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name));
}

/* ---------------- loading pages ---------------- */

const blocked = new net.BlockList();
for (const [net4, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['192.88.99.0', 24],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(net4, prefix, 'ipv4');
for (const [net6, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  // Teredo and 6to4 tunnel into IPv4 space.
  ['2001::', 32],
  ['2002::', 16],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(net6, prefix, 'ipv6');

/** Address in a private, local or reserved range. */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv6(ip)) {
    // IPv4-mapped (::ffff:a.b.c.d / ::ffff:7f00:1) and IPv4-compatible (::a.b.c.d) carry an IPv4 address.
    const embedded = embeddedIPv4(ip);
    if (embedded) return isPrivateAddress(embedded);
    return blocked.check(ip, 'ipv6');
  }
  if (net.isIPv4(ip)) return blocked.check(ip, 'ipv4');
  return true;
}

/** The IPv4 address inside ::ffff:0:0/96 or ::/96 (not :: and ::1 themselves), else null. */
function embeddedIPv4(ip: string): string | null {
  let text = ip.toLowerCase().split('%')[0];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const p = dotted[1].split('.').map(Number);
    text = `${text.slice(0, -dotted[1].length)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  if (groups.length !== 8) return null;
  const n = groups.map((g) => parseInt(g || '0', 16));
  if (n.slice(0, 5).some((x) => x !== 0)) return null;
  if (n[5] !== 0xffff && !(n[5] === 0 && (n[6] !== 0 || n[7] > 1))) return null;
  return `${n[6] >> 8}.${n[6] & 255}.${n[7] >> 8}.${n[7] & 255}`;
}

/** DNS lookup that refuses private addresses (used when the socket connects). */
function safeLookup(hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void) {
  return checkedLookup(hostname, options, callback);
}

/** `safeLookup` with an exception list (tests only: a fake server on 127.0.0.1, see FetchOptions.allowAddress). */
function checkedLookup(hostname: string, options: dns.LookupOptions, callback: (...args: any[]) => void, allow?: (ip: string) => boolean) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = addresses as unknown as dns.LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address) && !allow?.(a.address))) {
      return callback(Object.assign(new Error(`Adresse im lokalen Netz ist nicht erlaubt (${hostname})`), { code: 'EBLOCKED' }));
    }
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}

export interface FetchedPage {
  url: string;
  contentType: string;
  body: Buffer;
  /** More than `maxBytes` came: the body is cut (2.24, link previews refuse cut pictures). */
  truncated?: boolean;
}

export interface FetchOptions {
  maxBytes?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Tests only (2.24, link previews): private addresses this predicate allows anyway (a fake server on 127.0.0.1).
   * Every other check stays – redirects and DNS answers into other private addresses are still refused.
   */
  allowAddress?: (ip: string) => boolean;
}

/** Loads a public web page (redirects followed, size and time limited). */
export function fetchPublic(url: string, opts: FetchOptions = {}): Promise<FetchedPage> {
  const allow = opts.allowAddress;
  const lookup = allow ? (h: string, o: dns.LookupOptions, cb: (...args: any[]) => void) => checkedLookup(h, o, cb, allow) : safeLookup;
  const maxBytes = opts.maxBytes ?? 3 * 1024 * 1024;
  const deadline = Date.now() + (opts.timeoutMs ?? 10_000);
  const get = (target: string, redirects: number): Promise<FetchedPage> =>
    new Promise((resolve, reject) => {
      let u: URL;
      try {
        u = new URL(target);
      } catch {
        return reject(new WebError('Ungültige URL'));
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new WebError('Nur http- und https-Adressen'));
      if (u.username || u.password) return reject(new WebError('Adressen mit Zugangsdaten sind nicht erlaubt'));
      // Addresses written as IP are not looked up: check them here.
      const host = u.hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(host) && isPrivateAddress(host) && !allow?.(host)) return reject(new WebError(`Adresse im lokalen Netz ist nicht erlaubt (${host})`));
      const left = deadline - Date.now();
      if (left <= 0) return reject(new WebError('Zeitüberschreitung'));
      const lib = u.protocol === 'https:' ? https : http;
      // Hard deadline for the whole hop (the socket timeout alone resets with every trickled byte).
      const hard = setTimeout(() => req.destroy(new WebError('Zeitüberschreitung')), left);
      hard.unref();
      const req = lib.get(
        u,
        {
          lookup: lookup as any,
          headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/pdf;q=0.8,*/*;q=0.5', 'Accept-Encoding': 'gzip, deflate, br', 'Accept-Language': 'de,en;q=0.8' },
          timeout: left,
          signal: opts.signal,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (redirects >= 4) return reject(new WebError('Zu viele Weiterleitungen'));
            return resolve(get(new URL(res.headers.location, u).toString(), redirects + 1));
          }
          if (status >= 400) {
            res.resume();
            return reject(new WebError(`Seite antwortet mit ${status}`));
          }
          const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
          let stream: Readable = res;
          if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
          else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
          else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
          const parts: Buffer[] = [];
          let size = 0;
          stream.on('data', (c: Buffer) => {
            size += c.length;
            if (size > maxBytes) {
              // Enough text: keep what arrived.
              req.destroy();
              stream.destroy();
              resolve({ url: u.toString(), contentType: String(res.headers['content-type'] ?? ''), body: Buffer.concat(parts), truncated: true });
              return;
            }
            parts.push(c);
          });
          stream.on('end', () => {
            clearTimeout(hard);
            resolve({ url: u.toString(), contentType: String(res.headers['content-type'] ?? ''), body: Buffer.concat(parts) });
          });
          stream.on('error', (e) => reject(new WebError(`Seite konnte nicht gelesen werden: ${e.message}`)));
        },
      );
      req.on('timeout', () => req.destroy(new WebError('Zeitüberschreitung')));
      req.on('close', () => clearTimeout(hard));
      req.on('error', (e: Error & { code?: string }) => {
        clearTimeout(hard);
        if (e instanceof WebError) return reject(e);
        if (e.code === 'EBLOCKED') return reject(new WebError(e.message));
        if (e.name === 'AbortError') return reject(e);
        reject(new WebError(`Seite nicht erreichbar: ${e.code ?? e.message}`));
      });
    });
  return get(url, 0);
}

/* ---------------- HTML → text ---------------- */

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

const isElement = (n: Node): n is Element => 'tagName' in n;
const attr = (el: Element, name: string) => el.attrs.find((a) => a.name === name)?.value ?? '';

/** Never content: scripts, forms, navigation and the like. */
const DROP_TAGS = new Set(['script', 'style', 'noscript', 'svg', 'template', 'iframe', 'canvas', 'form', 'button', 'select', 'input', 'textarea', 'nav', 'header', 'footer', 'aside', 'dialog', 'object', 'embed', 'video', 'audio', 'map', 'head']);
const DROP_ROLES = /^(navigation|banner|contentinfo|complementary|menu|menubar|search|dialog|alert|toolbar|tablist)$/;
/** Parts of class names and ids of page furniture (menus, cookie banners, sharing, comments …). */
const DROP_PARTS = new Set(['nav', 'navbar', 'navigation', 'menu', 'menus', 'breadcrumb', 'breadcrumbs', 'sidebar', 'footer', 'masthead', 'cookie', 'cookies', 'consent', 'gdpr', 'share', 'sharing', 'social', 'related', 'comments', 'advert', 'advertisement', 'ads', 'promo', 'popup', 'modal', 'subscribe', 'newsletter', 'toc', 'catlinks', 'noprint', 'skip', 'editsection', 'navbox', 'printfooter', 'banner', 'toolbar', 'mw-indicators', 'langlinks', 'interlanguage', 'reflist', 'references']);
/** Containers judged by their class or id (inline elements like code highlighting never). */
const CONTAINERS = new Set(['div', 'section', 'ul', 'ol', 'dl', 'table', 'span', 'p']);
const BLOCK = new Set(['p', 'div', 'section', 'article', 'main', 'ul', 'ol', 'table', 'tbody', 'thead', 'blockquote', 'pre', 'dl', 'dd', 'dt', 'figure', 'figcaption', 'details', 'summary', 'address', 'center']);

function dropped(el: Element): boolean {
  if (DROP_TAGS.has(el.tagName)) return true;
  if (el.attrs.some((a) => a.name === 'hidden') || attr(el, 'aria-hidden') === 'true') return true;
  if (DROP_ROLES.test(attr(el, 'role'))) return true;
  if (!CONTAINERS.has(el.tagName)) return false;
  // A span is only dropped when it is a whole component (e.g. "mw-editsection"), never for highlighting.
  const names = `${attr(el, 'class')} ${attr(el, 'id')}`.toLowerCase().split(/\s+/).filter(Boolean);
  return names.some((name) => {
    const parts = name.split(/[-_]+/);
    return parts.some((p) => DROP_PARTS.has(p)) && !(el.tagName === 'span' && parts.length < 2);
  });
}

const kids = (n: Node): Node[] => ('childNodes' in n ? (n.childNodes as Node[]) : []);

function find(n: Node, test: (el: Element) => boolean): Element | null {
  if (isElement(n) && test(n)) return n;
  for (const c of kids(n)) {
    const hit = find(c, test);
    if (hit) return hit;
  }
  return null;
}

/** Plain text of a subtree (for scoring). */
function plain(n: Node): string {
  if (n.nodeName === '#text') return (n as DefaultTreeAdapterMap['textNode']).value;
  if (isElement(n) && dropped(n)) return '';
  return kids(n).map(plain).join('');
}

/** The element with the most paragraph text below it (Readability's idea, much simplified). */
function mainContent(body: Node): Node {
  const score = new Map<Element, number>();
  const walk = (n: Node, parent: Element | null) => {
    if (!isElement(n)) return;
    if (dropped(n)) return;
    if (n.tagName === 'p' || n.tagName === 'pre' || n.tagName === 'li' || n.tagName === 'blockquote') {
      // List items count less: link lists and references are long but rarely the content.
      const len = plain(n).replace(/\s+/g, ' ').trim().length * (n.tagName === 'li' ? 0.3 : 1);
      if (len > 25 && parent) {
        score.set(parent, (score.get(parent) ?? 0) + len);
        const grand = (parent as unknown as { parentNode?: Element }).parentNode;
        if (grand && isElement(grand)) score.set(grand, (score.get(grand) ?? 0) + len / 2);
      }
      return;
    }
    for (const c of kids(n)) walk(c, n);
  };
  walk(body, null);
  let best: Element | null = null;
  let bestScore = 0;
  for (const [el, s] of score) {
    if (s > bestScore) {
      best = el;
      bestScore = s;
    }
  }
  return best && bestScore > 200 ? best : body;
}

/** Text with a little structure: headings (#), list items (-), paragraphs, table rows. */
function serialize(root: Node): string {
  const out: string[] = [];
  const text = (t: string) => out.push(t.replace(/[ \t\n\r\f\v ]+/g, ' '));
  const walk = (n: Node, inPre: boolean) => {
    if (n.nodeName === '#text') {
      const v = (n as DefaultTreeAdapterMap['textNode']).value;
      return inPre ? out.push(v) : text(v);
    }
    if (!isElement(n) || (!inPre && dropped(n))) return;
    const tag = n.tagName;
    if (tag === 'br') return out.push('\n');
    if (/^h[1-6]$/.test(tag)) {
      out.push(`\n\n${'#'.repeat(Number(tag[1]))} `);
      kids(n).forEach((c) => walk(c, inPre));
      return out.push('\n\n');
    }
    if (tag === 'li') {
      out.push('\n- ');
      kids(n).forEach((c) => walk(c, inPre));
      return;
    }
    if (tag === 'pre') {
      out.push('\n\n');
      kids(n).forEach((c) => walk(c, true));
      return out.push('\n\n');
    }
    if (tag === 'tr') {
      out.push('\n|');
      for (const c of kids(n)) {
        if (isElement(c) && (c.tagName === 'td' || c.tagName === 'th')) {
          out.push(' ');
          kids(c).forEach((x) => walk(x, inPre));
          out.push(' |');
        }
      }
      return;
    }
    if (tag === 'img') {
      const alt = attr(n, 'alt').trim();
      return alt ? void out.push(` [Bild: ${alt}] `) : undefined;
    }
    const block = BLOCK.has(tag);
    if (block) out.push('\n\n');
    kids(n).forEach((c) => walk(c, inPre));
    if (block) out.push('\n\n');
  };
  walk(root, false);
  return out
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/\n- *\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Readable text of an HTML page (the main content, without menus and the like) and its title. */
export function htmlToText(html: string): { title: string; text: string } {
  const doc = parseHtml(html);
  const titleEl = find(doc, (el) => el.tagName === 'title');
  const title = (titleEl ? plain(titleEl) : '').replace(/\s+/g, ' ').trim();
  const body = find(doc, (el) => el.tagName === 'body') ?? doc;
  const marked = find(body, (el) => (el.tagName === 'article' || el.tagName === 'main' || attr(el, 'role') === 'main') && !dropped(el));
  // Marked-up main content is taken as a whole (without its menus); otherwise the densest text block.
  const root = marked && plain(marked).replace(/\s+/g, ' ').length > 400 ? marked : mainContent(body);
  return { title, text: serialize(root) };
}

/** Text of a loaded page (HTML, plain text, JSON); null for other types. */
export function pageText(page: FetchedPage): { title: string; text: string } | null {
  const type = page.contentType.toLowerCase();
  const charset = /charset=([\w-]+)/i.exec(type)?.[1] ?? 'utf-8';
  let raw: string;
  try {
    raw = new TextDecoder(charset).decode(page.body);
  } catch {
    raw = page.body.toString('utf8');
  }
  if (type.includes('html') || (!type && /<html|<body|<p[\s>]/i.test(raw.slice(0, 2000)))) return htmlToText(raw);
  if (type.startsWith('text/') || type.includes('json') || type.includes('xml') || type.includes('markdown')) return { title: '', text: raw.trim() };
  return null;
}

/** Headers that may follow a redirect to another origin (everything else may carry credentials or session state). */
const CROSS_ORIGIN_SAFE = new Set(['accept', 'accept-encoding', 'accept-language', 'user-agent', 'cache-control', 'pragma', 'content-type', 'content-language', 'mcp-protocol-version']);
/** Headers describing the request body; they go when a redirect turns the request into a GET without body. */
const BODY_HEADERS = ['content-type', 'content-length', 'content-encoding', 'content-language', 'content-location', 'transfer-encoding'];

/** The body as bytes (kept in memory, so a 307/308 can send it again); null for no body. */
async function bodyBytes(body: unknown): Promise<Buffer | null> {
  if (body === undefined || body === null) return null;
  if (typeof body === 'string') return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString());
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer());
  throw new WebError('Diese Art von Anfrage-Inhalt wird nicht unterstützt');
}

/**
 * `fetch` for addresses chosen by users (their own MCP servers, 2.14): only public addresses – every connection is
 * checked when it is made (DNS lookup with the block list, IP literals), also after redirects, so a name that later
 * points into the local network does not get through. Streams the body (server-sent events).
 * Redirects follow the fetch standard: credentials (Authorization, cookies, API keys, session ids) never go to
 * another origin, and a 303 (or a 301/302 after a POST) becomes a GET without body and body headers.
 */
export async function guardedFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : input instanceof URL ? input.href : (input as string));
  const method = (init.method ?? req?.method ?? 'GET').toUpperCase();
  const headers = new Headers(req?.headers);
  new Headers(init.headers).forEach((v, k) => headers.set(k, v));
  const payload = await bodyBytes(init.body ?? (req && method !== 'GET' && method !== 'HEAD' ? await req.arrayBuffer() : undefined));
  const signal = init.signal ?? req?.signal ?? undefined;
  return guardedHop(url, method, headers, payload, signal ?? undefined, init.redirect ?? req?.redirect ?? 'follow', 0);
}

async function guardedHop(url: URL, method: string, headers: Headers, payload: Buffer | null, signal: AbortSignal | undefined, redirect: RequestRedirect, redirects: number): Promise<Response> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebError('Nur http- und https-Adressen');
  if (url.username || url.password) throw new WebError('Adressen mit Zugangsdaten sind nicht erlaubt');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivateAddress(host)) throw new WebError(`Adresse im lokalen Netz ist nicht erlaubt (${host})`);
  // The length always matches the body actually sent (a stale one makes the server wait for bytes that never come).
  headers.delete('content-length');
  if (payload) headers.set('content-length', String(payload.length));
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const r = lib.request(url, { method, headers: Object.fromEntries(headers), lookup: safeLookup as any, signal }, resolve);
    r.on('error', (e) => reject((e as NodeJS.ErrnoException).code === 'EBLOCKED' ? new WebError(e.message) : e));
    if (payload) r.write(payload);
    r.end();
  });
  const status = res.statusCode ?? 500;
  if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirect !== 'manual') {
    res.resume();
    if (redirect === 'error') throw new WebError('Weiterleitung nicht erlaubt');
    if (redirects >= 5) throw new WebError('Zu viele Weiterleitungen');
    let next: URL;
    try {
      next = new URL(res.headers.location, url);
    } catch {
      throw new WebError('Ungültige Weiterleitung');
    }
    const nextHeaders = new Headers(headers);
    // Another origin (scheme, host or port): only harmless headers go along.
    if (next.origin !== url.origin) for (const k of [...nextHeaders.keys()]) if (!CROSS_ORIGIN_SAFE.has(k)) nextHeaders.delete(k);
    // 303 (except GET/HEAD) and 301/302 after a POST become a GET without body (fetch standard); 307/308 keep both.
    const toGet = (status === 303 && method !== 'GET' && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST');
    if (toGet) for (const k of BODY_HEADERS) nextHeaders.delete(k);
    return guardedHop(next, toGet ? 'GET' : method, nextHeaders, toGet ? null : payload, signal, redirect, redirects + 1);
  }
  const out = new Headers();
  for (const [k, v] of Object.entries(res.headers)) for (const x of Array.isArray(v) ? v : v === undefined ? [] : [v]) out.append(k, x);
  const empty = method === 'HEAD' || [101, 204, 205, 304].includes(status);
  if (empty) res.resume();
  return new Response(empty ? null : (Readable.toWeb(res) as ReadableStream), { status, statusText: res.statusMessage, headers: out });
}
