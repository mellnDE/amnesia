import { createElement } from 'react';
import { ArrowBigUp, Eye, ExternalLink, GitFork, Heart, Image as ImageIcon, MessageSquare, Pencil, RefreshCw, Repeat2, Unlink, X, type LucideIcon } from 'lucide-react';
import { locale, t, validUrl, youtubeId, type LinkPreviewDTO } from '@vault/shared';
import { api } from './connection';
import { useApp } from './store';
import { settingsNow } from './settings';
import { openExternal } from './util';
import { lucideSvg } from './lucide-dom';
import { openMenu, type MenuEntry } from '../components/ui';

/**
 * Link cards (2.24, preview section 1, variant A "kompakte Karte"): a web link alone on a line shown as a card with
 * title, description, picture and site. One plain-DOM component for the editor's block widget, the reading view and
 * AI answers. The metadata and pictures come from the server (/link-preview, pictures re-encoded and proxied): the
 * browser contacts the linked site only when a video is played in the note (youtube-nocookie.com).
 */

export interface LinkCardSpec {
  url: string;
  /** The text of `[Titel](url)` ('' for a bare address): shown when the preview fails or has no title. */
  label: string;
}

export interface LinkCardContext {
  /** Puts the cursor into the link's line (editor): its address shows as text. */
  edit?: () => void;
  /** Rewrites the line as a plain link (`<url>` / `[Titel](<url>)`), which stays a link. */
  plain?: () => void;
  /** AI answers: never a fetch for an address the server has not cached yet (S-133; YouTube ids excepted). */
  cachedOnly?: boolean;
}

export interface LinkCardHandle {
  update: (spec: LinkCardSpec) => void;
  destroy: () => void;
}

/** Cards on: the admin allows them and the user wants them. */
export function linkCardsOn(): boolean {
  return useApp.getState().info?.linkPreviews !== false && settingsNow().editor.linkPreviews !== false;
}

/* ---------------- data ---------------- */

const previews = new Map<string, Promise<LinkPreviewDTO | null>>();

/** The preview of `url` (one request per address and session; `refresh` asks the server to fetch anew). */
export function loadLinkPreview(url: string, o: { refresh?: boolean; cached?: boolean } = {}): Promise<LinkPreviewDTO | null> {
  const key = o.cached ? `cached:${url}` : url;
  if (!o.refresh) {
    const hit = previews.get(url) ?? previews.get(key);
    if (hit) return hit;
  }
  const job = api.linkPreview(url, o).then(
    (r) => r.preview,
    () => null,
  );
  if (previews.size > 500) previews.delete(previews.keys().next().value!);
  previews.set(key, job);
  if (o.refresh) previews.set(url, job);
  return job;
}

/** Forgets the loaded previews (tests). */
export function clearLinkPreviews() {
  previews.clear();
}

const blobs = new Map<string, Promise<string | null>>();

/** Address of a proxied picture: the plain API address on the server's own origin, a blob: URL in the native apps. */
function pictureUrl(path: string): Promise<string | null> | string {
  if (!api.token) return api.url(path);
  let job = blobs.get(path);
  if (!job) {
    job = api.blob(path).then(
      ({ blob }) => URL.createObjectURL(blob),
      () => null,
    );
    blobs.set(path, job);
  }
  return job;
}

function setPicture(img: HTMLImageElement, path: string, onFail: () => void) {
  img.addEventListener('error', onFail, { once: true });
  const src = pictureUrl(path);
  if (typeof src === 'string') img.src = src;
  else void src.then((s) => (s ? (img.src = s) : onFail()));
}

/* ---------------- DOM ---------------- */

const icon = (Icon: LucideIcon, size = 13) => lucideSvg(Icon, { size });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  // Always text: titles and descriptions come from foreign pages (never innerHTML).
  if (text !== undefined) e.textContent = text;
  return e;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};

const FAV_COLORS = ['#2d6a9f', '#7c4dff', '#0f8a5f', '#b4530a', '#a8326e', '#2f7d8c', '#5b6b2f', '#8a4fd8'];

/* ---------------- what a card says (2.26, T4) ---------------- */

/** "vor 3 Monaten", "gestern", "vor 2 Jahren" – the age of a post in the interface's language. */
export function ageText(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto' });
  const s = (ms - now) / 1000;
  const a = Math.abs(s);
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 30) return rtf.format(Math.round(s / 86400), 'day');
  if (a < 86400 * 365) return rtf.format(Math.round(s / (86400 * 30.44)), 'month');
  return rtf.format(Math.round(s / (86400 * 365.25)), 'year');
}

/** "2,4 Tsd.", "1,8 Mio." (compact, the interface's language). */
export function compactNumber(n: number): string {
  return new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);
}

/** "12:04", "1:02:03". */
export function durationText(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const sec = Math.floor(seconds % 60);
  const pad = (x: number) => String(x).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export interface CardStat {
  kind: 'score' | 'comments' | 'replies' | 'reposts' | 'likes' | 'views' | 'ratio';
  text: string;
  label: string;
}

/**
 * What the card shows besides title and text: the line above the title (where it is from, who wrote it, when, how
 * long) and the numbers below the text, by site. Pure, for the tests.
 */
export function cardFacts(p: LinkPreviewDTO, now = Date.now()): { meta: string[]; stats: CardStat[]; media: 'left' | 'right'; text: string } {
  const age = p.publishedAt ? ageText(p.publishedAt, now) : '';
  const s = p.stats ?? {};
  const stats: CardStat[] = [];
  const add = (kind: CardStat['kind'], n: number | undefined, label: string) => {
    if (n !== undefined) stats.push({ kind, text: compactNumber(n), label: t(label, { n: compactNumber(n) }) });
  };
  let meta: string[];
  switch (p.provider) {
    case 'reddit':
      meta = [p.community || 'Reddit', p.author ?? '', age];
      add('score', s.score, '{n} Upvotes');
      add('comments', s.comments, '{n} Kommentare');
      if (s.upvoteRatio !== undefined) stats.push({ kind: 'ratio', text: `${Math.round(s.upvoteRatio * 100)} %`, label: t('{n} % Upvotes', { n: Math.round(s.upvoteRatio * 100) }) });
      break;
    case 'x':
      meta = [p.authorHandle ? `@${p.authorHandle}` : '', age];
      add('replies', s.replies, '{n} Antworten');
      add('reposts', s.reposts, '{n} Reposts');
      add('likes', s.likes, '{n} Likes');
      add('views', s.views, '{n} Aufrufe');
      break;
    case 'youtube':
      meta = [p.author ? `YouTube · ${p.author}` : p.siteName, age, p.duration ? durationText(p.duration) : ''];
      add('views', s.views, '{n} Aufrufe');
      break;
    default:
      meta = [p.siteName || hostOf(p.url), p.author ? t('von {name}', { name: p.author }) : '', age, p.readingMinutes ? t('{n} min Lesezeit', { n: p.readingMinutes }) : ''];
      add('comments', s.comments, '{n} Kommentare');
      add('likes', s.likes, '{n} Likes');
  }
  return {
    meta: meta.filter(Boolean),
    stats,
    // Posts and videos with their picture on the left (like the sites themselves), pages on the right.
    media: p.provider === 'reddit' || p.kind === 'video' ? 'left' : 'right',
    text: p.body || p.description,
  };
}

const STAT_ICONS: Record<CardStat['kind'], LucideIcon | null> = { score: ArrowBigUp, comments: MessageSquare, replies: MessageSquare, reposts: Repeat2, likes: Heart, views: Eye, ratio: null };

/** The site's little sign: YouTube, GitHub, the proxied favicon, else its first letter on a colour of its own. */
function favicon(p: Pick<LinkPreviewDTO, 'provider' | 'favicon' | 'siteName' | 'url' | 'kind'>): HTMLElement {
  const fav = el('span', 'link-fav');
  fav.setAttribute('aria-hidden', 'true');
  if (p.provider === 'youtube') {
    fav.style.background = '#e62117';
    fav.innerHTML = '<svg viewBox="0 0 16 16" width="10" height="10"><path d="M5 3.5v9l7.5-4.5z" fill="#fff"/></svg>';
    return fav;
  }
  if (p.provider === 'github') {
    fav.style.background = '#24292f';
    fav.innerHTML = icon(GitFork, 11);
    return fav;
  }
  if (p.provider === 'reddit') {
    fav.style.background = '#ff4500';
    fav.textContent = 'r';
    return fav;
  }
  if (p.kind === 'image') {
    fav.style.background = '#6b7280';
    fav.innerHTML = icon(ImageIcon, 11);
    return fav;
  }
  const host = hostOf(p.url);
  const letter = () => {
    fav.replaceChildren();
    fav.classList.remove('has-img');
    fav.textContent = (p.siteName || host).replace(/^[^\p{L}\p{N}]+/u, '').charAt(0).toUpperCase() || '·';
    let h = 0;
    for (const c of host) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    fav.style.background = FAV_COLORS[h % FAV_COLORS.length];
  };
  if (p.favicon) {
    fav.classList.add('has-img');
    const img = el('img');
    img.alt = '';
    img.decoding = 'async';
    setPicture(img, p.favicon, letter);
    fav.appendChild(img);
  } else letter();
  return fav;
}

function toolButton(Icon: LucideIcon, label: string, run: () => void): HTMLButtonElement {
  const b = el('button', 'icon-btn small');
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = icon(Icon);
  // The editor keeps its focus and selection; the card's own click (open) does not fire.
  b.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    run();
  });
  return b;
}

interface Actions {
  open: () => void;
  refresh: () => void;
  ctx: LinkCardContext;
}

/** The hover tools (Bearbeiten, Als normalen Link anzeigen, Neu laden); on touch the same as a menu by long press. */
function tools(a: Actions): HTMLElement {
  const box = el('span', 'link-card-tools');
  if (a.ctx.edit) box.appendChild(toolButton(Pencil, t('Link bearbeiten'), a.ctx.edit));
  if (a.ctx.plain) box.appendChild(toolButton(Unlink, t('Als normalen Link anzeigen'), a.ctx.plain));
  box.appendChild(toolButton(RefreshCw, t('Vorschau neu laden'), a.refresh));
  return box;
}

function menuItems(a: Actions): MenuEntry[] {
  return [
    { label: t('Link öffnen'), icon: createElement(ExternalLink, { size: 15 }), onClick: a.open },
    a.ctx.edit && { label: t('Link bearbeiten'), icon: createElement(Pencil, { size: 15 }), onClick: a.ctx.edit },
    a.ctx.plain && { label: t('Als normalen Link anzeigen'), icon: createElement(Unlink, { size: 15 }), onClick: a.ctx.plain },
    { label: t('Vorschau neu laden'), icon: createElement(RefreshCw, { size: 15 }), onClick: a.refresh },
  ];
}

/** Right click and long press (touch, also iOS without a contextmenu event) open the tools as a menu. */
function menuOn(node: HTMLElement, a: Actions) {
  node.addEventListener('contextmenu', (e) => openMenu(e, menuItems(a)));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number } | null = null;
  let fired = false;
  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  node.addEventListener(
    'touchstart',
    (e) => {
      const p = e.touches[0];
      start = { x: p.clientX, y: p.clientY };
      fired = false;
      cancel();
      timer = setTimeout(() => {
        timer = null;
        fired = true;
        openMenu({ clientX: start!.x, clientY: start!.y }, menuItems(a));
      }, 500);
    },
    { passive: true },
  );
  node.addEventListener(
    'touchmove',
    (e) => {
      const p = e.touches[0];
      if (start && Math.hypot(p.clientX - start.x, p.clientY - start.y) > 10) cancel();
    },
    { passive: true },
  );
  node.addEventListener('touchend', (e) => {
    cancel();
    // The finger lifted after the menu opened: no click on the card below.
    if (fired) e.preventDefault();
    fired = false;
  });
  node.addEventListener('touchcancel', cancel);
}

/** Loading: the card's shape without content (same height, no jump when it arrives). */
function skeleton(spec: LinkCardSpec): HTMLElement {
  const card = el('span', 'link-card is-loading');
  card.setAttribute('aria-busy', 'true');
  card.setAttribute('aria-label', t('Vorschau wird geladen: {url}', { url: spec.url }));
  const body = el('span', 'link-card-body');
  body.append(el('span', 'link-skel is-site'), el('span', 'link-skel is-title'), el('span', 'link-skel is-desc'));
  card.append(body, el('span', 'link-card-media'));
  return card;
}

/** A failed preview: the plain link, as it would be without cards. */
function fallback(spec: LinkCardSpec, open: () => void): HTMLElement {
  const a = el('a', 'link-card-fallback', spec.label || spec.url);
  if (validUrl(spec.url)) a.href = spec.url;
  a.rel = 'noopener noreferrer';
  a.target = '_blank';
  a.addEventListener('click', (e) => {
    // The card handles its own clicks (the reading view and AI answers would open the link a second time).
    e.preventDefault();
    e.stopPropagation();
    open();
  });
  return a;
}

function imageCard(p: LinkPreviewDTO, a: Actions, failed: () => void): HTMLElement {
  const box = el('a', 'link-image');
  box.href = p.url;
  box.title = p.url;
  box.rel = 'noopener noreferrer';
  box.target = '_blank';
  const frame = el('span', 'link-image-frame');
  const img = el('img');
  img.alt = p.title;
  img.decoding = 'async';
  if (p.image) setPicture(img, p.image, failed);
  else queueMicrotask(failed);
  frame.appendChild(img);
  const src = el('span', 'link-image-src');
  src.append(favicon(p), document.createTextNode(`${hostOf(p.url)}${p.title ? ` · ${p.title}` : ''}`));
  box.append(frame, src, tools(a));
  box.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    a.open();
  });
  menuOn(box, a);
  return box;
}

/** The X author's picture (in the favicon's place), else X's mark. */
function avatar(p: LinkPreviewDTO): HTMLElement {
  const fav = el('span', 'link-fav link-avatar');
  fav.setAttribute('aria-hidden', 'true');
  const mark = () => {
    fav.replaceChildren();
    fav.style.background = '#0f1419';
    fav.textContent = '𝕏';
  };
  if (p.favicon) {
    const img = el('img');
    img.alt = '';
    img.decoding = 'async';
    setPicture(img, p.favicon, mark);
    fav.appendChild(img);
  } else mark();
  return fav;
}

/**
 * The card (2.26, T4: by site – Reddit with subreddit, author, age, votes and comments; X with author, handle, numbers;
 * YouTube with channel, age, length, views; articles and forums with author, date, reading time, comments). In the
 * editor (`ctx.edit`) the card is no link: a click edits the line, the title, the open button or Ctrl/⌘+click open it.
 */
function card(p: LinkPreviewDTO, spec: LinkCardSpec, a: Actions, play: () => void): HTMLElement {
  const editing = !!a.ctx.edit;
  const facts = cardFacts(p);
  const box = editing ? el('div', 'link-card is-editable') : el('a', 'link-card');
  if (box instanceof HTMLAnchorElement) {
    box.href = p.url;
    box.rel = 'noopener noreferrer';
    box.target = '_blank';
  }
  box.title = p.url;
  box.dataset.kind = p.provider === 'youtube' ? 'yt' : p.provider === 'github' ? 'gh' : (p.provider ?? 'web');
  box.dataset.media = facts.media;
  const body = el('span', 'link-card-body');
  const site = el('span', 'link-card-site');
  site.append(p.provider === 'x' ? avatar(p) : favicon(p));
  if (p.provider === 'x' && p.author) site.appendChild(el('span', 'link-card-author', p.author));
  facts.meta.forEach((m, i) => site.appendChild(el('span', i === 0 && p.provider !== 'x' ? 'link-card-from' : 'link-card-meta', m)));
  if (editing) {
    const go = toolButton(ExternalLink, t('Link öffnen'), a.open);
    go.classList.add('link-card-open');
    site.appendChild(go);
  }
  body.appendChild(site);
  // X: the post is the text, its author the title line above.
  if (p.provider !== 'x') {
    const title = editing ? el('a', 'link-card-title', p.title || spec.label || hostOf(p.url)) : el('span', 'link-card-title', p.title || spec.label || hostOf(p.url));
    if (title instanceof HTMLAnchorElement) {
      title.href = p.url;
      title.rel = 'noopener noreferrer';
      title.target = '_blank';
      title.addEventListener('mousedown', (e) => e.stopPropagation());
      title.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        a.open();
      });
    }
    body.appendChild(title);
  }
  if (facts.text) body.appendChild(el('span', `link-card-desc${p.provider === 'x' || p.provider === 'reddit' ? ' is-post' : ''}`, facts.text));
  if (facts.stats.length) {
    const row = el('span', 'link-card-stats');
    for (const st of facts.stats) {
      const item = el('span', `link-card-stat is-${st.kind}`);
      item.title = st.label;
      item.setAttribute('aria-label', st.label);
      const Icon = STAT_ICONS[st.kind];
      if (Icon) item.insertAdjacentHTML('beforeend', icon(Icon, 13));
      item.appendChild(el('span', undefined, st.text));
      row.appendChild(item);
    }
    body.appendChild(row);
  }
  let media: HTMLElement | null = null;
  if (p.image) {
    media = el('span', `link-card-media${p.kind === 'video' ? ' is-video' : ''}`);
    const img = el('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    setPicture(img, p.image, () => (p.kind === 'video' ? img.remove() : media!.remove()));
    media.appendChild(img);
    if (p.kind === 'video') {
      const btn = el('span', 'link-card-play');
      btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/></svg>';
      media.appendChild(btn);
      if (p.duration) media.appendChild(el('span', 'link-card-duration', durationText(p.duration)));
    }
  }
  if (media && facts.media === 'left') box.append(media, body);
  else box.append(body, ...(media ? [media] : []));
  box.appendChild(tools(a));
  const playable = p.kind === 'video' && !!p.videoId && settingsNow().editor.playVideos;
  if (editing) {
    // The editor (2.26, T4): a press anywhere on the card puts the cursor into the link (its address shows); the
    // video's picture plays it, Ctrl/⌘ opens the link. The editor's own handling stays out (the widget ignores events).
    box.addEventListener('mousedown', (ev) => {
      const e = ev as MouseEvent;
      if (e.button !== 0) return;
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) return a.open();
      // The video's picture is a target of its own: it plays the video (setting) or opens it.
      if (p.kind === 'video' && media && media.contains(e.target as Node)) return playable ? play() : a.open();
      a.ctx.edit!();
    });
  } else {
    box.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (playable) play();
      else a.open();
    });
  }
  menuOn(box, a);
  return box;
}

/** The YouTube player in the note (youtube-nocookie.com), only after a click; "Video schließen" brings the card back. */
function player(p: LinkPreviewDTO, a: Actions, close: () => void): HTMLElement {
  const box = el('div', 'link-player');
  const frame = el('div', 'link-player-frame');
  const iframe = el('iframe');
  iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(p.videoId!)}?autoplay=1&rel=0`;
  iframe.title = p.title || t('YouTube-Video');
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.allowFullscreen = true;
  // A foreign origin in a sandbox (no top navigation, no forms); the referrer only as the origin (YouTube needs one).
  iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox');
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  frame.appendChild(iframe);
  const foot = el('div', 'link-player-foot');
  foot.append(
    favicon(p),
    el('span', 'link-player-title', p.title),
    el('span', 'link-player-src', 'youtube-nocookie.com'),
    toolButton(ExternalLink, t('Auf YouTube öffnen'), a.open),
    toolButton(X, t('Video schließen'), close),
  );
  box.append(frame, foot);
  return box;
}

/**
 * Draws the card of `spec` into `host` (loading, card, or the plain link when the preview fails) and keeps it up to
 * date. The host element is the editor widget's or the placeholder of the reading view and AI answers.
 */
export function mountLinkCard(host: HTMLElement, spec: LinkCardSpec, ctx: LinkCardContext = {}): LinkCardHandle {
  let cur = spec;
  let gen = 0;
  let gone = false;
  host.classList.add('link-card-host');
  // The editor (2.26, T4): the free space of the widget's row beside the card (and the card while it loads) edits the
  // line as well – no small target between the card and the text below it.
  if (ctx.edit) {
    host.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || (e.target as Element).closest?.('.link-card.is-editable, .link-player, .link-image, a, button')) return;
      e.preventDefault();
      ctx.edit!();
    });
  }
  const draw = async (refresh = false) => {
    const mine = ++gen;
    const open = () => openExternal(cur.url);
    const actions: Actions = { open, refresh: () => void draw(true), ctx };
    if (!validUrl(cur.url) || !linkCardsOn()) return host.replaceChildren(fallback(cur, open));
    host.replaceChildren(skeleton(cur));
    const p = await loadLinkPreview(cur.url, { refresh, cached: ctx.cachedOnly && !youtubeId(cur.url) });
    if (mine !== gen || gone) return;
    if (!p) return host.replaceChildren(fallback(cur, open));
    const show = () => host.replaceChildren(card(p, cur, actions, () => host.replaceChildren(player(p, actions, show))));
    if (p.kind === 'image') host.replaceChildren(imageCard(p, actions, () => host.replaceChildren(fallback(cur, open))));
    else show();
  };
  void draw();
  return {
    update(next) {
      if (next.url === cur.url && next.label === cur.label) return;
      cur = next;
      void draw();
    },
    destroy() {
      gone = true;
      gen++;
    },
  };
}

const hydrated = new WeakMap<HTMLElement, LinkCardHandle>();

/**
 * The placeholders of the reading view and AI answers (`<div class="link-preview" data-url>`, renderMarkdown with
 * `linkCards`) become cards. `plain(url)`: rewrite that link in the note (reading view with write access).
 */
export function hydrateLinkCards(root: HTMLElement, o: { cachedOnly?: boolean; fetchable?: (url: string) => boolean; plain?: (el: HTMLElement) => void } = {}): () => void {
  const mounted: LinkCardHandle[] = [];
  for (const node of root.querySelectorAll<HTMLElement>('div.link-preview[data-url]')) {
    if (hydrated.has(node)) continue;
    const link = node.querySelector('a');
    const url = node.dataset.url ?? '';
    const text = link?.textContent ?? '';
    const handle = mountLinkCard(node, { url, label: text && text !== url ? text : '' }, { cachedOnly: o.cachedOnly && !o.fetchable?.(url), plain: o.plain ? () => o.plain!(node) : undefined });
    hydrated.set(node, handle);
    mounted.push(handle);
  }
  return () => mounted.forEach((h) => h.destroy());
}
