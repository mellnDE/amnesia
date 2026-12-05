/**
 * Link previews (2.24): a web link alone on a line becomes a card with title, picture and description. The server
 * fetches the metadata (Open Graph, oEmbed for YouTube) and proxies the pictures; the browser never contacts the
 * linked site until a video is played. One rule for the editor, the reading view and AI answers: `standaloneLink`.
 */

export interface LinkPreviewDTO {
  /** The address asked for (as written). */
  url: string;
  /** web: a page; video: a YouTube video (inline player possible); image: the address is a picture. */
  kind: 'web' | 'video' | 'image';
  /**
   * Known sites with their own look (icon of the site line; 2.26: Reddit and X with their own card). 'article' and
   * 'forum' (2.26): pages that say what they are (Open Graph article, JSON-LD Article/BlogPosting/NewsArticle,
   * DiscussionForumPosting/QAPage) – the card shows author, date and comments when given.
   */
  provider: 'youtube' | 'github' | 'reddit' | 'x' | 'article' | 'forum' | null;
  title: string;
  description: string;
  /** Site name (og:site_name, "YouTube · Kanal", else the host). */
  siteName: string;
  /** Proxied picture: a path below /api/v1 ("/link-preview/image?u=…"), never a third-party address. */
  image: string | null;
  /** Proxied favicon (same form), or null (the card draws the first letter). */
  favicon: string | null;
  /** YouTube video id (kind video). */
  videoId?: string;
  /** 2.26: who wrote it (Reddit "u/name", X display name, channel, article author). */
  author?: string;
  /** 2.26: X handle without "@". */
  authorHandle?: string;
  /** 2.26: when it was published (ISO). */
  publishedAt?: string;
  /** 2.26: Reddit: "r/name"; forums: the category or board when given. */
  community?: string;
  /** 2.26: the text of a post (Reddit self text, X post), longer than `description`. */
  body?: string;
  /** 2.26: numbers of the site, when it gives them. */
  stats?: LinkPreviewStats;
  /** 2.26: video length in seconds. */
  duration?: number;
  /** 2.26: minutes to read (from the word count). */
  readingMinutes?: number;
  fetchedAt: string;
}

export interface LinkPreviewStats {
  /** Reddit: up minus down votes. */
  score?: number;
  /** Reddit: share of up votes (0…1). */
  upvoteRatio?: number;
  comments?: number;
  replies?: number;
  reposts?: number;
  likes?: number;
  views?: number;
}

/** A Reddit post address: its id (and subreddit when in the path); null for others (share links /s/… too). */
export function redditPost(url: string): { id: string; sub: string; slug?: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'redd.it') {
    const id = u.pathname.split('/')[1] ?? '';
    return /^[a-z0-9]{4,12}$/i.test(id) ? { id, sub: '', slug: '' } : null;
  }
  if (!/^(?:(?:www|old|new|np|m|sh)\.)?reddit\.com$/.test(host)) return null;
  const m = /^\/(?:r\/([A-Za-z0-9_]{2,30})\/)?comments\/([a-z0-9]{4,12})(?:\/([^/?#]{1,300}))?/i.exec(u.pathname);
  return m ? { id: m[2], sub: m[1] ?? '', slug: m[3] ?? '' } : null;
}

/** An X/Twitter post address: its author handle and id; null for others. */
export function xPost(url: string): { user: string; id: string } | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(?:www|mobile)\./, '');
  if (!['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'fixupx.com', 'fixvx.com'].includes(host)) return null;
  const m = /^\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,25})(?:\/|$)/.exec(u.pathname);
  return m ? { user: m[1], id: m[2] } : null;
}

/** Longest address that gets a card (and that the server fetches). */
export const LINK_PREVIEW_MAX_URL = 2048;

export interface StandaloneLink {
  url: string;
  /** The text of `[Titel](url)`; '' for a bare address. */
  label: string;
}

const BARE = /^https?:\/\/[^\s<>]+$/i;
const TITLED = /^\[([^\[\]\n]*)\]\((https?:\/\/[^\s()<>]+)(?:\s+"[^"\n]*")?\)$/i;

/**
 * A line that is nothing but a web link: a bare address or `[Titel](https://…)`. Not `<https://…>` and not
 * `[Titel](<https://…>)` – angle brackets keep a link a plain link ("Als normalen Link anzeigen" writes them).
 */
export function standaloneLink(line: string): StandaloneLink | null {
  const text = line.trim();
  if (!text || text.length > LINK_PREVIEW_MAX_URL + 400) return null;
  if (BARE.test(text)) {
    // GFM leaves trailing punctuation out of an autolink: then the line is more than the link.
    if (/[.,:;!?'"*_~]$/.test(text)) return null;
    // Unbalanced closing parentheses are cut off by GFM as well.
    const open = (text.match(/\(/g) ?? []).length;
    const close = (text.match(/\)/g) ?? []).length;
    if (close > open) return null;
    return validUrl(text) ? { url: text, label: '' } : null;
  }
  const m = TITLED.exec(text);
  if (m && validUrl(m[2])) return { url: m[2], label: m[1].trim() };
  return null;
}

/** http(s), parseable, with a host, no credentials, not too long. */
export function validUrl(url: string): boolean {
  if (url.length > LINK_PREVIEW_MAX_URL) return false;
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** The text a "show as normal link" writes for a standalone link line (keeps its indentation). */
export function plainLinkLine(line: string): string | null {
  const link = standaloneLink(line);
  if (!link) return null;
  const lead = /^\s*/.exec(line)![0];
  return lead + (link.label || /\]\(/.test(line) ? `[${link.label}](<${link.url}>)` : `<${link.url}>`);
}

/** YouTube video id of a watch, short, shorts, live or embed address; null for others. */
export function youtubeId(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.split('/')[1] ?? null;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else {
      const m = /^\/(?:shorts|live|embed|v)\/([^/?#]+)/.exec(u.pathname);
      id = m?.[1] ?? null;
    }
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

/** Frontmatter switch of a note: `linkvorschau: false` turns the cards off for it. */
export function linkPreviewsOffIn(text: string): boolean {
  if (!text.startsWith('---')) return false;
  const end = text.indexOf('\n---', 3);
  const fm = end > 0 ? text.slice(0, Math.min(end, 64 * 1024)) : '';
  return /^linkvorschau:\s*(false|no|nein|off|aus)\s*$/im.test(fm);
}
