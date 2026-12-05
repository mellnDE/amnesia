import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { parse as parseHtml, type DefaultTreeAdapterMap } from 'parse5';
import { redditPost, validUrl, xPost, youtubeId, type LinkPreviewDTO, type LinkPreviewStats } from '@vault/shared';
import type { Database } from '../db.js';
import { fetchPublic, WebError, type FetchedPage, type FetchOptions } from './ai/web.js';

/**
 * Link previews (2.24): metadata of a linked page for a card – Open Graph / Twitter tags, <title>, description, favicon;
 * YouTube through oEmbed. Fetched by the server only (the browser never contacts the site), through the same guarded
 * fetch as the web search (public addresses only, checked at every connection and redirect, size and time limits).
 * Results stay 7 days in the database, failures 10 minutes. Pictures go through `image()`: fetched with the same
 * guards, only image types, re-encoded to WebP by sharp (nothing of the original file reaches the browser), cached on
 * disk with a size limit.
 */

export const PREVIEW_TTL_MS = 7 * 24 * 3600_000;
/**
 * Version of the stored previews (2.26: Reddit, X, author, date, numbers). Older rows are fetched again once (an
 * address asked only from the cache – AI answers – still gets the old one).
 */
export const PREVIEW_FORMAT = 2;
export const ERROR_TTL_MS = 10 * 60_000;
/** Only the head of a page is read. */
export const HTML_MAX_BYTES = 1024 * 1024;
export const FETCH_TIMEOUT_MS = 5_000;
export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Disk space of the re-encoded pictures; the oldest go first. */
export const IMAGE_CACHE_MAX_BYTES = 200 * 1024 * 1024;
/** Picture types re-encoded (SVG never: it is a document, not a picture). */
const IMAGE_TYPES = /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)\b/i;

export type PageFetcher = (url: string, opts: FetchOptions) => Promise<FetchedPage>;

export interface LinkPreviewOptions {
  /** How pages are loaded (tests: a fake server; AI_MOCK: the local test routes). Default: fetchPublic. */
  fetch?: PageFetcher;
  /** Tests only: private addresses allowed anyway (the fake server on 127.0.0.1). */
  allowAddress?: (ip: string) => boolean;
  /** YouTube's oEmbed endpoint (tests: the fake server). */
  oembedUrl?: string;
  /** Disk cache limit (tests: small). */
  imageCacheMaxBytes?: number;
  now?: () => number;
  /** 2.26: Reddit's JSON (tests and AI_MOCK: the fake server). */
  redditBase?: string;
  /** 2.26: the fxtwitter API for X posts (a third party; switched by the admin, `xViaFx`). */
  fxBase?: string;
  /** 2.26: X's own oEmbed (text, author, date – no numbers), when fxtwitter is off or fails. */
  xOembedUrl?: string;
  /** 2.26: YouTube's watch page (date, length, views); only the video id goes there. */
  youtubeWatchUrl?: string;
  /** 2.26: X posts through fxtwitter (admin, default on); off: X's oEmbed only. */
  xViaFx?: () => boolean;
}

export class LinkPreviewError extends Error {}

type El = DefaultTreeAdapterMap['element'];
type Node = DefaultTreeAdapterMap['node'];

const hash = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

/** Text for a card: no control characters, white space collapsed, length capped. HTML stays text (the client sets textContent). */
export function cleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩�]/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export interface PageMeta {
  title: string;
  description: string;
  siteName: string;
  image: string | null;
  favicon: string | null;
  /** 2.26: from the meta tags – author, publishing time, og:type, reading time ("twitter:data1" of many blogs). */
  author: string;
  publishedAt: string;
  ogType: string;
  readingMinutes: number;
}

/** A date as ISO (seconds since 1970 or a parseable text), '' when it is none or in the future by more than a day. */
export function isoDate(v: unknown, now = Date.now()): string {
  const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : typeof v === 'string' && v.trim() ? Date.parse(v.trim()) : NaN;
  if (!Number.isFinite(ms) || ms < Date.UTC(1995, 0, 1) || ms > now + 24 * 3600_000) return '';
  return new Date(ms).toISOString();
}

/** A count of a site: a whole number ≥ 0 (also "1.234" or "1,2K" as text), else undefined. */
export function count(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined;
  if (typeof v !== 'string') return undefined;
  const m = /^\s*([\d.,]+)\s*([kKmM]?)\s*$/.exec(v);
  if (!m) return undefined;
  const unit = m[2].toLowerCase() === 'k' ? 1e3 : m[2].toLowerCase() === 'm' ? 1e6 : 1;
  const n = unit > 1 ? Number(m[1].replace(',', '.')) : Number(m[1].replace(/[.,]/g, ''));
  return Number.isFinite(n) ? Math.round(n * unit) : undefined;
}

/** Text of a post: line breaks kept (up to two in a row), other white space collapsed, length capped. */
export function cleanBody(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  const lines = v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufffd]/g, ' ')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim());
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** What JSON-LD of a page says about it (2.26): the kind, author, date, comments, words. */
export interface LdInfo {
  provider: 'article' | 'forum' | null;
  author: string;
  publishedAt: string;
  comments?: number;
  likes?: number;
  readingMinutes?: number;
  title: string;
  description: string;
}

const ARTICLE_TYPES = /^(?:Article|BlogPosting|NewsArticle|TechArticle|Report|ScholarlyArticle|AnalysisNewsArticle|OpinionNewsArticle)$/;
const FORUM_TYPES = /^(?:DiscussionForumPosting|QAPage|Question|SocialMediaPosting)$/;

/** JSON-LD blocks anywhere in the page (forums put them into the body); the first article or discussion wins. */
export function parseJsonLd(html: string): LdInfo | null {
  const found: Record<string, unknown>[] = [];
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m: RegExpExecArray | null;
  for (let i = 0; i < 12 && (m = re.exec(html)); i++) {
    if (m[1].length > 256 * 1024) continue;
    try {
      const flat = (v: unknown): void => {
        if (Array.isArray(v)) return void v.slice(0, 50).forEach(flat);
        if (!v || typeof v !== 'object') return;
        const o = v as Record<string, unknown>;
        if (Array.isArray(o['@graph'])) flat(o['@graph']);
        if (o['@type']) found.push(o);
        // A QAPage holds the question as its main entity.
        if (o.mainEntity && typeof o.mainEntity === 'object') flat(o.mainEntity);
      };
      flat(JSON.parse(m[1].trim()));
    } catch {
      /* broken block */
    }
  }
  const typeOf = (o: Record<string, unknown>) => (Array.isArray(o['@type']) ? (o['@type'] as unknown[]).map(String) : [String(o['@type'])]);
  const pick = found.find((o) => typeOf(o).some((t) => FORUM_TYPES.test(t) && t !== 'QAPage')) ?? found.find((o) => typeOf(o).some((t) => ARTICLE_TYPES.test(t)));
  if (!pick) return null;
  const forum = typeOf(pick).some((t) => FORUM_TYPES.test(t));
  const name = (v: unknown): string => {
    if (typeof v === 'string') return /^https?:/i.test(v) ? '' : v;
    if (Array.isArray(v)) return v.map(name).filter(Boolean).slice(0, 3).join(', ');
    if (v && typeof v === 'object') return name((v as Record<string, unknown>).name);
    return '';
  };
  const stats = Array.isArray(pick.interactionStatistic) ? pick.interactionStatistic : pick.interactionStatistic ? [pick.interactionStatistic] : [];
  const stat = (kind: RegExp) => {
    const s = (stats as Record<string, unknown>[]).find((x) => x && kind.test(String(typeof x.interactionType === 'object' ? (x.interactionType as Record<string, unknown>)['@type'] : x.interactionType)));
    return s ? count(s.userInteractionCount) : undefined;
  };
  const words = count(pick.wordCount);
  return {
    provider: forum ? 'forum' : 'article',
    author: cleanText(name(pick.author), 100),
    publishedAt: isoDate(pick.datePublished ?? pick.dateCreated ?? pick.uploadDate),
    comments: count(pick.commentCount) ?? count(pick.answerCount) ?? stat(/Comment/i),
    likes: stat(/Like/i),
    readingMinutes: words ? Math.max(1, Math.round(words / 200)) : undefined,
    title: cleanText(pick.headline ?? pick.name, 300),
    description: cleanText(pick.description ?? pick.text, 500),
  };
}

/** Metadata from the head of an HTML page (addresses resolved against `base`, only http/https). */
export function parseHead(html: string, base: string): PageMeta {
  // The head is enough: cut after </head> (a 1 MB page with a long body parses in a fraction of the time).
  const end = html.search(/<\/head\s*>/i);
  const doc = parseHtml(end > 0 ? html.slice(0, end) : html.slice(0, 512 * 1024));
  const meta = new Map<string, string>();
  const icons: { href: string; rel: string; sizes: string }[] = [];
  let title = '';
  let baseHref = base;
  const walk = (n: Node) => {
    if ('tagName' in n) {
      const el = n as El;
      const a = (name: string) => el.attrs.find((x) => x.name === name)?.value ?? '';
      if (el.tagName === 'meta') {
        const key = (a('property') || a('name')).toLowerCase().trim();
        const content = a('content');
        if (key && content && !meta.has(key)) meta.set(key, content);
      } else if (el.tagName === 'title' && !title) {
        title = el.childNodes.map((c) => ('value' in c ? (c as DefaultTreeAdapterMap['textNode']).value : '')).join('');
      } else if (el.tagName === 'link') {
        const rel = a('rel').toLowerCase();
        if (/\bicon\b/.test(rel) && a('href')) icons.push({ href: a('href'), rel, sizes: a('sizes') });
      } else if (el.tagName === 'base' && a('href')) {
        try {
          baseHref = new URL(a('href'), base).toString();
        } catch {
          /* keep */
        }
      }
      if (el.tagName === 'body') return;
    }
    if ('childNodes' in n) for (const c of n.childNodes as Node[]) walk(c);
    // <template> content is inert, never metadata.
  };
  walk(doc);
  const abs = (href: string | undefined): string | null => {
    if (!href) return null;
    try {
      const u = new URL(href.trim(), baseHref);
      return validUrl(u.toString()) ? u.toString() : null;
    } catch {
      return null;
    }
  };
  const size = (s: string) => Math.max(0, ...s.split(/\s+/).map((x) => Number(x.split('x')[0]) || 0));
  // A PNG/apple-touch icon beats favicon.ico (sharp cannot read ICO); the largest of them.
  const icon = icons.sort((x, y) => Number(/apple-touch/.test(y.rel)) - Number(/apple-touch/.test(x.rel)) || size(y.sizes) - size(x.sizes) || Number(/\.ico\b/i.test(x.href)) - Number(/\.ico\b/i.test(y.href)))[0];
  let fallbackIcon: string | null = null;
  try {
    fallbackIcon = new URL('/favicon.ico', base).toString();
  } catch {
    /* none */
  }
  // Reading time as many blogs give it to Twitter ("twitter:label1" "Est. reading time" / "Geschätzte Lesezeit").
  let readingMinutes = 0;
  for (const i of [1, 2]) {
    if (/read|lese/i.test(meta.get(`twitter:label${i}`) ?? '')) readingMinutes = Number(/\d+/.exec(meta.get(`twitter:data${i}`) ?? '')?.[0] ?? 0) || 0;
  }
  const authorMeta = meta.get('article:author') || meta.get('author') || meta.get('dc.creator') || meta.get('parsely-author') || '';
  return {
    title: cleanText(meta.get('og:title') || meta.get('twitter:title') || title, 300),
    description: cleanText(meta.get('og:description') || meta.get('twitter:description') || meta.get('description'), 500),
    siteName: cleanText(meta.get('og:site_name') || meta.get('application-name'), 100),
    image: abs(meta.get('og:image:secure_url') || meta.get('og:image') || meta.get('og:image:url') || meta.get('twitter:image') || meta.get('twitter:image:src')),
    favicon: abs(icon?.href) ?? fallbackIcon,
    // An author given as a profile address says nothing on the card.
    author: /^https?:/i.test(authorMeta) ? '' : cleanText(authorMeta, 100),
    publishedAt: isoDate(meta.get('article:published_time') || meta.get('og:article:published_time') || meta.get('datepublished') || meta.get('date') || meta.get('dc.date')),
    ogType: (meta.get('og:type') ?? '').toLowerCase(),
    readingMinutes,
  };
}

/** Text of a page body (charset from the content type or a <meta charset>). */
function decode(page: FetchedPage): string {
  const head = page.body.subarray(0, 2048).toString('latin1');
  const charset = /charset=["']?([\w-]+)/i.exec(page.contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  try {
    return new TextDecoder(charset).decode(page.body);
  } catch {
    return page.body.toString('utf8');
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

const fileName = (url: string) => {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').filter(Boolean).pop() ?? '');
    return cleanText(last, 120);
  } catch {
    return '';
  }
};

export class LinkPreviewService {
  private inflight = new Map<string, Promise<LinkPreviewDTO | null>>();
  private imageInflight = new Map<string, Promise<Buffer>>();
  private dir: string;
  private fetchPage: PageFetcher;
  private now: () => number;
  /** Bytes in the disk cache (null: not counted yet). */
  private cacheBytes: number | null = null;

  constructor(
    private db: Database,
    dataDir: string,
    private opts: LinkPreviewOptions = {},
  ) {
    this.dir = path.join(dataDir, 'link-previews');
    this.fetchPage = opts.fetch ?? fetchPublic;
    this.now = opts.now ?? Date.now;
  }

  /** Replaces the page loader (AI_MOCK: the local test routes). */
  setFetcher(fetch: PageFetcher) {
    this.fetchPage = fetch;
  }

  private load(url: string, maxBytes: number) {
    return this.fetchPage(url, { maxBytes, timeoutMs: FETCH_TIMEOUT_MS, allowAddress: this.opts.allowAddress });
  }

  /**
   * The preview of `url`: from the cache while fresh, else fetched (one fetch per address at a time). `refresh` fetches
   * anew; `cachedOnly` never fetches (AI answers: an address the model wrote could carry data out, S-133).
   * null: nothing to show (the fetch failed, or not cached). Throws LinkPreviewError for an address that is not allowed.
   */
  async get(url: string, o: { refresh?: boolean; cachedOnly?: boolean } = {}): Promise<{ preview: LinkPreviewDTO | null; error?: string }> {
    if (!validUrl(url)) throw new LinkPreviewError('Nur http- und https-Adressen ohne Zugangsdaten');
    const key = hash(url);
    const row = this.db.get<{ json: string | null; error: string | null; fetched_at: number }>('SELECT json, error, fetched_at FROM link_previews WHERE url_hash = ?', key);
    const age = row ? this.now() - row.fetched_at : Infinity;
    // Even "refresh" keeps a result younger than 30 s (repeated clicks do not hammer the site).
    // A preview of an older format is fetched again once (2.26) – except for the cache-only callers.
    const current = !row?.json || (JSON.parse(row.json) as { v?: number }).v === PREVIEW_FORMAT;
    const fresh = row && current && (o.refresh ? age < 30_000 : age < (row.error ? ERROR_TTL_MS : PREVIEW_TTL_MS));
    if (row && (fresh || o.cachedOnly)) return row.json ? { preview: this.withImages(JSON.parse(row.json) as LinkPreviewDTO) } : { preview: null, error: row.error ?? undefined };
    if (o.cachedOnly) return { preview: null };
    let job = this.inflight.get(key);
    if (!job) {
      job = this.fetchPreview(url).then(
        (p) => {
          this.store(key, url, p, null);
          return p;
        },
        (e: unknown) => {
          const msg = e instanceof WebError || e instanceof LinkPreviewError ? e.message : 'Seite nicht erreichbar';
          this.store(key, url, null, msg);
          throw new LinkPreviewError(msg);
        },
      );
      this.inflight.set(key, job);
      void job.catch(() => {}).finally(() => this.inflight.delete(key));
    }
    try {
      const p = await job;
      return { preview: p ? this.withImages(p) : null };
    } catch (e) {
      return { preview: null, error: (e as Error).message };
    }
  }

  private store(key: string, url: string, p: LinkPreviewDTO | null, error: string | null) {
    this.db.run(
      'INSERT INTO link_previews (url_hash, url, json, error, fetched_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(url_hash) DO UPDATE SET json = excluded.json, error = excluded.error, fetched_at = excluded.fetched_at',
      key,
      url,
      p ? JSON.stringify({ ...p, v: PREVIEW_FORMAT }) : null,
      error,
      this.now(),
    );
    // Old rows go now and then (bounded table).
    if (Math.random() < 0.02) this.prune();
  }

  /** Rows past their time and pictures nobody's preview names any more. */
  prune() {
    const cutoff = this.now() - PREVIEW_TTL_MS;
    this.db.run('DELETE FROM link_previews WHERE fetched_at < ?', cutoff);
    this.db.run('DELETE FROM link_preview_images WHERE created_at < ?', cutoff);
  }

  /** Picture addresses as proxied paths (the stored JSON keeps the sites' own addresses). */
  private withImages(stored: LinkPreviewDTO): LinkPreviewDTO {
    const { v: _v, ...p } = stored as LinkPreviewDTO & { v?: number };
    return { ...p, image: this.proxied(p.image), favicon: this.proxied(p.favicon) };
  }

  private proxied(src: string | null): string | null {
    if (!src) return null;
    const h = hash(src);
    this.db.run('INSERT INTO link_preview_images (hash, url, created_at) VALUES (?, ?, ?) ON CONFLICT(hash) DO UPDATE SET created_at = excluded.created_at', h, src, this.now());
    return `/link-preview/image?u=${h}`;
  }

  private async fetchPreview(url: string): Promise<LinkPreviewDTO> {
    const fetchedAt = new Date(this.now()).toISOString();
    const vid = youtubeId(url);
    if (vid) return this.youtube(url, vid, fetchedAt);
    // 2.26: Reddit and X with their own cards (their pages say little to a server); else the page as for any site.
    const post = redditPost(url);
    if (post) {
      // Reddit often turns servers away (403): its JSON, then its official oEmbed, then what the address itself says
      // (subreddit and the title in the path) – never a disguised browser.
      const r = (await this.reddit(url, post.id, fetchedAt).catch(() => null)) ?? (await this.redditEmbed(url, post, fetchedAt).catch(() => null));
      return r ?? this.redditFromAddress(url, post, fetchedAt);
    }
    const tweet = xPost(url);
    if (tweet) return this.x(url, tweet.user, tweet.id, fetchedAt);
    const page = await this.load(url, HTML_MAX_BYTES);
    const type = page.contentType.toLowerCase();
    const base = { url, provider: null, description: '', videoId: undefined, fetchedAt } as const;
    if (type.startsWith('image/')) {
      return { ...base, kind: 'image', title: fileName(page.url) || hostOf(page.url), siteName: hostOf(page.url), image: IMAGE_TYPES.test(type) ? page.url : null, favicon: null };
    }
    if (type.includes('html') || (!type && /<html|<head/i.test(page.body.subarray(0, 2048).toString('latin1')))) {
      const html = decode(page);
      const m = parseHead(html, page.url);
      const ld = parseJsonLd(html);
      const host = hostOf(page.url);
      const github = host === 'github.com';
      // An article or forum post by what the page says about itself (JSON-LD), else by og:type with a date.
      const kind = github ? 'github' : (ld?.provider ?? (m.ogType === 'article' && m.publishedAt ? 'article' : null));
      const author = m.author || ld?.author || '';
      const publishedAt = m.publishedAt || ld?.publishedAt || '';
      const minutes = m.readingMinutes || ld?.readingMinutes || 0;
      const stats: LinkPreviewStats = { ...(ld?.comments !== undefined ? { comments: ld.comments } : {}), ...(ld?.likes !== undefined ? { likes: ld.likes } : {}) };
      return {
        ...base,
        kind: 'web',
        provider: kind,
        title: m.title || ld?.title || fileName(page.url) || host,
        description: m.description || ld?.description || '',
        siteName: github ? 'GitHub' : m.siteName || host,
        image: m.image,
        favicon: github ? null : m.favicon,
        ...(author ? { author } : {}),
        ...(publishedAt ? { publishedAt } : {}),
        ...(minutes ? { readingMinutes: minutes } : {}),
        ...(Object.keys(stats).length ? { stats } : {}),
      };
    }
    // Another file (PDF, ZIP …): a card with its name and host.
    return { ...base, kind: 'web', title: fileName(page.url) || hostOf(page.url), siteName: hostOf(page.url), image: null, favicon: null };
  }

  private async youtube(url: string, id: string, fetchedAt: string): Promise<LinkPreviewDTO> {
    const endpoint = this.opts.oembedUrl ?? 'https://www.youtube.com/oembed';
    // Only the video id goes to YouTube, in its canonical address (nothing else of what was written).
    const page = await this.load(`${endpoint}?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, 64 * 1024);
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(page.body.toString('utf8'));
    } catch {
      throw new LinkPreviewError('Video nicht gefunden');
    }
    const author = cleanText(data.author_name, 100);
    const thumb = typeof data.thumbnail_url === 'string' && validUrl(data.thumbnail_url) ? data.thumbnail_url : `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
    // 2.26: date, length and views from the watch page – a bonus: without them the card is as before.
    const more = await this.youtubeMore(id).catch(() => ({}) as Partial<LinkPreviewDTO>);
    return {
      url,
      kind: 'video',
      provider: 'youtube',
      title: cleanText(data.title, 300) || 'YouTube',
      description: more.description ?? '',
      siteName: author ? `YouTube · ${author}` : 'YouTube',
      image: thumb,
      favicon: null,
      videoId: id,
      ...(author ? { author } : {}),
      ...(more.publishedAt ? { publishedAt: more.publishedAt } : {}),
      ...(more.duration ? { duration: more.duration } : {}),
      ...(more.stats ? { stats: more.stats } : {}),
      fetchedAt,
    };
  }

  /** Date, length and views of a video from its watch page (the meta tags of the page or its player data). */
  private async youtubeMore(id: string): Promise<Partial<LinkPreviewDTO>> {
    const base = this.opts.youtubeWatchUrl ?? 'https://www.youtube.com/watch';
    const page = await this.load(`${base}?v=${id}&hl=de`, 1536 * 1024);
    const html = decode(page);
    const itemprop = (name: string) => new RegExp(`<meta[^>]+itemprop=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i').exec(html)?.[1];
    const json = (name: string) => new RegExp(`"${name}":"([^"]{1,40})"`).exec(html)?.[1];
    const iso = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(itemprop('duration') ?? '');
    const seconds = iso ? Number(iso[1] ?? 0) * 3600 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0) : Number(json('lengthSeconds') ?? 0);
    const views = count(itemprop('interactionCount') ?? json('viewCount'));
    const published = isoDate(itemprop('datePublished') ?? itemprop('uploadDate') ?? json('publishDate') ?? json('uploadDate'), this.now());
    const description = cleanText(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i.exec(html)?.[1]?.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'"), 300);
    return {
      ...(published ? { publishedAt: published } : {}),
      ...(seconds > 0 ? { duration: seconds } : {}),
      ...(views !== undefined ? { stats: { views } } : {}),
      ...(description ? { description } : {}),
    };
  }

  /** A Reddit post through Reddit's JSON (2.26): title, text, subreddit, author, votes, comments, age, picture. */
  private async reddit(url: string, id: string, fetchedAt: string): Promise<LinkPreviewDTO> {
    const base = this.opts.redditBase ?? 'https://www.reddit.com';
    const page = await this.load(`${base}/comments/${id}.json?raw_json=1&limit=1`, 768 * 1024);
    let d: Record<string, unknown> | undefined;
    try {
      d = JSON.parse(page.body.toString('utf8'))?.[0]?.data?.children?.[0]?.data;
    } catch {
      d = undefined;
    }
    if (!d || typeof d.title !== 'string') throw new LinkPreviewError('Beitrag nicht gefunden');
    // No pictures of posts marked as adult content or spoilers.
    const hidden = d.over_18 === true || d.spoiler === true;
    const pic = (v: unknown) => (typeof v === 'string' && validUrl(v) ? v : null);
    const previewImg = (d.preview as { images?: { source?: { url?: string } }[] } | undefined)?.images?.[0]?.source?.url;
    const gallery = d.media_metadata && typeof d.media_metadata === 'object' ? (Object.values(d.media_metadata as Record<string, { s?: { u?: string } }>)[0]?.s?.u ?? null) : null;
    const direct = typeof d.url_overridden_by_dest === 'string' && /\.(?:jpe?g|png|gif|webp)(?:\?|$)/i.test(d.url_overridden_by_dest) ? d.url_overridden_by_dest : null;
    const image = hidden ? null : pic(previewImg) ?? pic(gallery) ?? pic(direct) ?? pic(d.thumbnail);
    const stats: LinkPreviewStats = {
      ...(count(d.score) !== undefined || typeof d.score === 'number' ? { score: typeof d.score === 'number' ? Math.round(d.score) : count(d.score) } : {}),
      ...(typeof d.upvote_ratio === 'number' && d.upvote_ratio >= 0 && d.upvote_ratio <= 1 ? { upvoteRatio: d.upvote_ratio } : {}),
      ...(count(d.num_comments) !== undefined ? { comments: count(d.num_comments) } : {}),
    };
    const sub = cleanText(d.subreddit_name_prefixed ?? (d.subreddit ? `r/${String(d.subreddit)}` : ''), 60);
    const author = typeof d.author === 'string' && d.author !== '[deleted]' ? `u/${cleanText(d.author, 40)}` : '';
    const text = typeof d.selftext === 'string' ? d.selftext : '';
    return {
      url,
      kind: 'web',
      provider: 'reddit',
      title: cleanText(d.title, 300),
      description: cleanText(text, 500),
      siteName: 'Reddit',
      image,
      favicon: null,
      ...(sub ? { community: sub } : {}),
      ...(author ? { author } : {}),
      ...(isoDate(d.created_utc, this.now()) ? { publishedAt: isoDate(d.created_utc, this.now()) } : {}),
      ...(text ? { body: cleanBody(text, 1200) } : {}),
      stats,
      fetchedAt,
    };
  }

  /** Reddit's official oEmbed: title, author and subreddit (no text, numbers or picture). */
  private async redditEmbed(url: string, post: { id: string; sub: string }, fetchedAt: string): Promise<LinkPreviewDTO> {
    const base = this.opts.redditBase ?? 'https://www.reddit.com';
    const canonical = `https://www.reddit.com/${post.sub ? `r/${post.sub}/` : ''}comments/${post.id}/`;
    const page = await this.load(`${base}/oembed?url=${encodeURIComponent(canonical)}`, 128 * 1024);
    const d = JSON.parse(page.body.toString('utf8')) as Record<string, unknown>;
    if (typeof d.title !== 'string') throw new LinkPreviewError('Beitrag nicht gefunden');
    const author = cleanText(d.author_name, 40);
    const sub = /reddit\.com\/(r\/[A-Za-z0-9_]{2,30})/.exec(String(d.html ?? ''))?.[1] ?? (post.sub ? `r/${post.sub}` : '');
    return { url, kind: 'web', provider: 'reddit', title: cleanText(d.title, 300), description: '', siteName: 'Reddit', image: null, favicon: null, ...(sub ? { community: sub } : {}), ...(author ? { author: `u/${author.replace(/^u\//, '')}` } : {}), fetchedAt };
  }

  /** Without any answer from Reddit: the subreddit and the title words of the address ("mein_setup" → "Mein Setup"). */
  private redditFromAddress(url: string, post: { sub: string; slug?: string }, fetchedAt: string): LinkPreviewDTO {
    let words = '';
    try {
      words = decodeURIComponent(post.slug ?? '').replace(/[_-]+/g, ' ').trim();
    } catch {
      words = '';
    }
    const title = words ? cleanText(words.charAt(0).toUpperCase() + words.slice(1), 300) : 'Reddit-Beitrag';
    return { url, kind: 'web', provider: 'reddit', title, description: '', siteName: 'Reddit', image: null, favicon: null, ...(post.sub ? { community: `r/${post.sub}` } : {}), fetchedAt };
  }

  /**
   * An X post (2.26): through fxtwitter (text, author, date, numbers, first picture) when the admin allows it – the
   * post's address goes to that third party –, else (or when it fails) through X's own oEmbed (text, author, date).
   */
  private async x(url: string, user: string, id: string, fetchedAt: string): Promise<LinkPreviewDTO> {
    const base = { url, kind: 'web' as const, provider: 'x' as const, siteName: 'X', favicon: null, fetchedAt };
    if (this.opts.xViaFx?.() !== false) {
      try {
        const fx = this.opts.fxBase ?? 'https://api.fxtwitter.com';
        const page = await this.load(`${fx}/${user}/status/${id}`, 512 * 1024);
        const t = JSON.parse(page.body.toString('utf8'))?.tweet as Record<string, unknown> | undefined;
        if (t && typeof t.text === 'string') {
          const a = (t.author ?? {}) as Record<string, unknown>;
          const media = (t.media ?? {}) as { photos?: { url?: string }[]; videos?: { thumbnail_url?: string }[] };
          const pic = media.photos?.[0]?.url ?? media.videos?.[0]?.thumbnail_url;
          const name = cleanText(a.name, 100);
          const handle = cleanText(a.screen_name, 30).replace(/^@/, '');
          const stats: LinkPreviewStats = {};
          for (const [k, from] of [['replies', 'replies'], ['reposts', 'retweets'], ['likes', 'likes'], ['views', 'views']] as const) {
            const n = count(t[from]);
            if (n !== undefined) stats[k] = n;
          }
          return {
            ...base,
            title: name || (handle ? `@${handle}` : 'X'),
            description: cleanText(t.text, 500),
            body: cleanBody(t.text, 1200),
            image: t.possibly_sensitive === true || typeof pic !== 'string' || !validUrl(pic) ? null : pic,
            // The author's picture in the place of the site's icon.
            favicon: typeof a.avatar_url === 'string' && validUrl(a.avatar_url) ? a.avatar_url : null,
            ...(name ? { author: name } : {}),
            ...(handle ? { authorHandle: handle } : {}),
            ...(isoDate(t.created_timestamp ?? t.created_at, this.now()) ? { publishedAt: isoDate(t.created_timestamp ?? t.created_at, this.now()) } : {}),
            stats,
          };
        }
      } catch {
        /* X's own oEmbed below */
      }
    }
    const endpoint = this.opts.xOembedUrl ?? 'https://publish.twitter.com/oembed';
    const page = await this.load(`${endpoint}?omit_script=1&dnt=true&url=${encodeURIComponent(`https://twitter.com/${user}/status/${id}`)}`, 128 * 1024);
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(page.body.toString('utf8'));
    } catch {
      throw new LinkPreviewError('Beitrag nicht gefunden');
    }
    const html = typeof data.html === 'string' ? data.html : '';
    const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? '';
    const text = p
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&mdash;/g, '—');
    const date = /<a[^>]*>([A-Za-z]+ \d{1,2}, \d{4})<\/a>\s*<\/blockquote>/i.exec(html)?.[1];
    const name = cleanText(data.author_name, 100);
    const handle = cleanText(/(?:twitter|x)\.com\/([A-Za-z0-9_]{1,15})/i.exec(String(data.author_url ?? ''))?.[1] ?? user, 30);
    return {
      ...base,
      title: name || `@${handle}`,
      description: cleanText(text, 500),
      ...(text ? { body: cleanBody(text, 1200) } : {}),
      image: null,
      ...(name ? { author: name } : {}),
      authorHandle: handle,
      ...(date && isoDate(date, this.now()) ? { publishedAt: isoDate(date, this.now()) } : {}),
    };
  }

  /* ---------------- pictures ---------------- */

  /** The re-encoded picture (WebP) behind a proxied address; throws LinkPreviewError when there is none. */
  async image(h: string): Promise<Buffer> {
    if (!/^[0-9a-f]{64}$/.test(h)) throw new LinkPreviewError('Ungültige Bildadresse');
    const file = path.join(this.dir, `${h}.webp`);
    try {
      const data = await fs.promises.readFile(file);
      // Touched: the disk limit removes the least recently used first.
      const now = new Date();
      void fs.promises.utimes(file, now, now).catch(() => {});
      return data;
    } catch {
      /* not cached */
    }
    const row = this.db.get<{ url: string }>('SELECT url FROM link_preview_images WHERE hash = ?', h);
    if (!row) throw new LinkPreviewError('Bild nicht gefunden');
    let job = this.imageInflight.get(h);
    if (!job) {
      job = this.fetchImage(row.url).then(async (buf) => {
        await this.save(file, buf);
        return buf;
      });
      this.imageInflight.set(h, job);
      void job.catch(() => {}).finally(() => this.imageInflight.delete(h));
    }
    return job;
  }

  private async fetchImage(url: string): Promise<Buffer> {
    let page: FetchedPage;
    try {
      page = await this.load(url, IMAGE_MAX_BYTES);
    } catch (e) {
      throw new LinkPreviewError(e instanceof WebError ? e.message : 'Bild nicht erreichbar');
    }
    if (page.truncated) throw new LinkPreviewError('Bild ist zu groß');
    if (!IMAGE_TYPES.test(page.contentType)) throw new LinkPreviewError('Kein Bild');
    try {
      return await sharp(page.body, { failOn: 'error', limitInputPixels: 40_000_000, animated: false })
        .rotate()
        .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer();
    } catch {
      throw new LinkPreviewError('Bild kann nicht gelesen werden');
    }
  }

  private async save(file: string, buf: Buffer) {
    await fs.promises.mkdir(this.dir, { recursive: true });
    await fs.promises.writeFile(file, buf);
    if (this.cacheBytes === null) this.cacheBytes = await this.dirBytes();
    else this.cacheBytes += buf.length;
    const max = this.opts.imageCacheMaxBytes ?? IMAGE_CACHE_MAX_BYTES;
    if (this.cacheBytes > max) await this.shrink(max * 0.8);
  }

  private async entries() {
    const names = await fs.promises.readdir(this.dir).catch(() => [] as string[]);
    const out: { file: string; size: number; at: number }[] = [];
    for (const n of names) {
      if (!n.endsWith('.webp')) continue;
      const st = await fs.promises.stat(path.join(this.dir, n)).catch(() => null);
      if (st) out.push({ file: path.join(this.dir, n), size: st.size, at: st.mtimeMs });
    }
    return out;
  }

  private async dirBytes() {
    return (await this.entries()).reduce((n, e) => n + e.size, 0);
  }

  /** Removes the least recently used pictures until the cache is below `target` bytes. */
  private async shrink(target: number) {
    const list = (await this.entries()).sort((a, b) => a.at - b.at);
    let total = list.reduce((n, e) => n + e.size, 0);
    for (const e of list) {
      if (total <= target) break;
      await fs.promises.rm(e.file, { force: true });
      total -= e.size;
    }
    this.cacheBytes = total;
  }
}
