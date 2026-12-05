/**
 * Page preview (2.19, like Obsidian's core plugin, variant A): hovering an internal link shows the linked note in a
 * small window – in the reading view right away, in the editor (live preview and source) only with Ctrl/Cmd held,
 * in lists (backlinks, search) with Ctrl/Cmd too. On touch a long press opens it as a sheet from below.
 * This file holds the parts without DOM or React (testable): when a preview opens and closes, what it shows, where.
 */
import { extractSection, IMAGE_EXTENSIONS, parseWikiLink, vaultHref, WIKILINK_RE } from '@vault/markdown';
import { extname, isMarkdown } from '@vault/shared';

/** Hover time before a preview opens (passing over a link opens nothing). */
export const OPEN_DELAY = 300;
/** Time to move from the link into the window (and between windows) before it closes. */
export const CLOSE_DELAY = 300;
/** Long press on touch (a little below the 500 ms of the context menu, so the preview comes first). */
export const LONG_PRESS_MS = 450;
/** The window from a link and one nested window from a link in it (one level is enough, like the task says). */
export const MAX_LEVELS = 2;
/** Largest window (px). */
export const POPOVER_SIZE = { w: 450, h: 400 };
/** Text rendered at most: the window shows the beginning; a 4 MB note must not freeze the hover. */
export const MAX_PREVIEW_CHARS = 60_000;

/** Where a hovered link lies: the reading view (or a preview window), the editor, a list (backlinks, search). */
export type HoverSource = 'reading' | 'popover' | 'editor' | 'panel';

/** In the editor and in lists, only with Ctrl/Cmd held (Obsidian's default); reading needs no key. */
export function needsModifier(source: HoverSource): boolean {
  return source === 'editor' || source === 'panel';
}

/** Whether hovering a link of `source` may open a preview now. */
export function mayPreview(o: { source: HoverSource; mod: boolean; enabled: boolean }): boolean {
  return o.enabled && (!needsModifier(o.source) || o.mod);
}

/** A link to preview: its vault path (null: no such file), the link text as written, a heading or block (`^id`). */
export interface PreviewLink {
  path: string | null;
  target: string;
  heading?: string;
  /** The note the link is in (relative links; where a new note goes). */
  from?: string;
}

/** Extensions of files that are no notes (besides pictures): a dangling link to one offers no new note. */
const ATTACHMENT_EXT = /^(pdf|mp3|wav|m4a|ogg|oga|flac|webm|mp4|m4v|mov|mkv|avi|zip|canvas|base|docx?|xlsx?|pptx?|txt|csv|json)$/;

/** What the window shows. */
export type PreviewKind = 'missing' | 'locked' | 'image' | 'note';

/**
 * What a link previews: a note (or its section), a picture, a notice for a read-locked note (never its text) or for a
 * note not created yet; null for files that have no preview (PDF, audio, …) – those open nothing on hover.
 */
export function previewKind(link: PreviewLink, deps: { exists: (path: string) => boolean; locked: (path: string) => boolean }): PreviewKind | null {
  if (!link.path || !deps.exists(link.path)) {
    // A dangling link to an attachment is no note to create ("v1.2" in a name is no extension of a file type).
    const ext = extname(link.target);
    return IMAGE_EXTENSIONS.includes(ext) || ATTACHMENT_EXT.test(ext) ? null : 'missing';
  }
  if (deps.locked(link.path)) return 'locked';
  if (isMarkdown(link.path)) return 'note';
  if (IMAGE_EXTENSIONS.includes(extname(link.path))) return 'image';
  return null;
}

/**
 * The Markdown the window renders: the whole note, or only the section of `#Heading` / the block of `#^id` (like an
 * embed). A heading that is not there leaves the whole note with `sectionMissing`. Long texts are cut at a line.
 */
export function previewMarkdown(text: string, heading?: string, max = MAX_PREVIEW_CHARS): { md: string; sectionMissing: boolean; clipped: boolean } {
  let md = text;
  let sectionMissing = false;
  if (heading?.trim()) {
    const section = extractSection(text, heading);
    if (section === null) sectionMissing = true;
    else md = section;
  }
  if (md.length <= max) return { md, sectionMissing, clipped: false };
  const cut = md.lastIndexOf('\n', max);
  return { md: md.slice(0, cut > max / 2 ? cut : max), sectionMissing, clipped: true };
}

/** "Gartenhaus / Holzarten" for `Gartenhaus/Holzarten.md` (the window's head). */
export function pathLabel(path: string): string {
  return path.replace(/\.md$/i, '').split('/').join(' / ');
}

/** Markdown links `[x](Ziel.md#Teil)`, `[x](<Ziel neu.md>)`, with an optional title. */
const MD_LINK_RE = /!?\[[^\]\n]*\]\(\s*(<[^>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g;

/**
 * The internal link at `offset` of a line of Markdown source (the editor without live preview has no link elements):
 * `[[Note#Teil|Alias]]`, `![[Note]]` or a Markdown link into the vault. Null elsewhere and for web links.
 */
export function linkAtOffset(line: string, offset: number): { target: string; heading?: string } | null {
  const wiki = new RegExp(WIKILINK_RE.source, 'g');
  for (let m = wiki.exec(line); m; m = wiki.exec(line)) {
    if (m.index > offset) break;
    if (offset < m.index + m[0].length) {
      const link = parseWikiLink(m);
      return { target: link.target, ...(link.heading ? { heading: link.heading } : {}) };
    }
  }
  const md = new RegExp(MD_LINK_RE.source, 'g');
  for (let m = md.exec(line); m; m = md.exec(line)) {
    if (m.index > offset) break;
    if (offset < m.index + m[0].length) {
      const href = vaultHref(m[1]);
      return href && (href.target || href.heading) ? href : null;
    }
  }
  return null;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Of the boxes of a link that wraps over lines, the one under the pointer (else the first). */
export function rectAt(rects: readonly Rect[], x: number, y: number): Rect | null {
  return rects.find((r) => y >= r.top && y <= r.bottom && x >= r.left - 1 && x <= r.right + 1) ?? rects.find((r) => y >= r.top && y <= r.bottom) ?? rects[0] ?? null;
}

/**
 * Where the window goes: below the link, starting a little left of the pointer (the variant's look); above it when it
 * does not fit below but above; else on the side with more room, its height limited to that room. Always inside the
 * viewport (8 px margin).
 */
export function placePopover(anchor: Rect, pointerX: number | null, size: { w: number; h: number }, viewport: { w: number; h: number }, margin = 8, gap = 6): { left: number; top: number; maxHeight: number; above: boolean } {
  const w = Math.min(size.w, viewport.w - 2 * margin);
  const x = pointerX ?? anchor.left;
  const left = Math.max(margin, Math.min(x - 24, viewport.w - w - margin));
  const below = viewport.h - margin - (anchor.bottom + gap);
  const aboveRoom = anchor.top - gap - margin;
  const h = Math.min(size.h, POPOVER_SIZE.h);
  const above = h > below && (h <= aboveRoom || aboveRoom > below);
  const room = Math.max(80, above ? aboveRoom : below);
  const shown = Math.min(h, room);
  const top = above ? Math.max(margin, anchor.top - gap - shown) : Math.min(anchor.bottom + gap, viewport.h - margin - shown);
  return { left, top, maxHeight: Math.min(POPOVER_SIZE.h, room), above };
}

/** Where the pointer is: the deepest open window under it (-1: none) and the link under it, if one may preview. */
export interface HoverAt<T> {
  level: number;
  link: { key: string; level: number; data: T } | null;
}

export interface HoverIntent<T> {
  /** The pointer moved (or Ctrl/Cmd changed): what is under it now. */
  at(h: HoverAt<T>): void;
  /** Escape, click elsewhere, scrolling: everything closes at once. */
  closeAll(): void;
  /** Keys of the open windows by level. */
  open(): readonly string[];
  dispose(): void;
}

/**
 * The timing of the windows: one opens after `openDelay` on a link (a new link at the same level replaces it); windows
 * the pointer is no longer in (nor on their link) close after `closeDelay`, so the way from the link into the window
 * keeps it. A window keeps the ones below it open (the pointer in the nested window keeps the first one).
 */
export function createHoverIntent<T>(o: {
  openDelay?: number;
  closeDelay?: number;
  maxLevels?: number;
  onOpen: (level: number, key: string, data: T) => void;
  /** Windows from `level` on close. */
  onClose: (level: number) => void;
}): HoverIntent<T> {
  const openDelay = o.openDelay ?? OPEN_DELAY;
  const closeDelay = o.closeDelay ?? CLOSE_DELAY;
  const maxLevels = o.maxLevels ?? MAX_LEVELS;
  const opened: string[] = [];
  let pending: { key: string; level: number; data: T; timer: ReturnType<typeof setTimeout> } | null = null;
  let closing: { from: number; timer: ReturnType<typeof setTimeout> } | null = null;

  const closeFrom = (from: number) => {
    if (from >= opened.length) return;
    opened.length = from;
    o.onClose(from);
  };
  const stopClosing = () => {
    if (closing) clearTimeout(closing.timer);
    closing = null;
  };
  const stopPending = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };

  return {
    at(h) {
      const link = h.link && h.link.level < maxLevels && h.link.level <= opened.length ? h.link : null;
      let keep = Math.min(h.level, opened.length - 1);
      if (link && opened[link.level] === link.key) keep = Math.max(keep, link.level);
      const from = keep + 1;
      if (from < opened.length) {
        if (!closing || closing.from !== from) {
          stopClosing();
          closing = {
            from,
            timer: setTimeout(() => {
              closing = null;
              closeFrom(from);
            }, closeDelay),
          };
        }
      } else stopClosing();

      if (link && opened[link.level] !== link.key) {
        if (pending && pending.key === link.key && pending.level === link.level) {
          pending.data = link.data;
          return;
        }
        stopPending();
        const p = {
          key: link.key,
          level: link.level,
          data: link.data,
          timer: setTimeout(() => {
            pending = null;
            // The pointer is on the link (inside the windows below it): nothing at or below this level closes now.
            stopClosing();
            closeFrom(p.level);
            opened[p.level] = p.key;
            o.onOpen(p.level, p.key, p.data);
          }, openDelay),
        };
        pending = p;
      } else stopPending();
    },
    closeAll() {
      stopPending();
      stopClosing();
      closeFrom(0);
    },
    open: () => opened,
    dispose() {
      stopPending();
      stopClosing();
    },
  };
}

/**
 * Long press on touch: fires after `ms` unless the finger moved more than `tolerance` px or lifted. `end` says whether
 * it fired – then the click the browser sends when the finger lifts must be prevented (Q-204).
 */
export function createLongPress<T>(o: { ms?: number; tolerance?: number; fire: (data: T, pos: { x: number; y: number }) => void }) {
  const ms = o.ms ?? LONG_PRESS_MS;
  const tolerance = o.tolerance ?? 10;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number; data: T } | null = null;
  let fired = false;
  const stop = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const fireNow = () => {
    stop();
    if (!start || fired) return false;
    fired = true;
    o.fire(start.data, { x: start.x, y: start.y });
    return true;
  };
  return {
    start(x: number, y: number, data: T) {
      stop();
      fired = false;
      start = { x, y, data };
      timer = setTimeout(fireNow, ms);
    },
    move(x: number, y: number) {
      if (start && timer && Math.hypot(x - start.x, y - start.y) > tolerance) {
        stop();
        start = null;
      }
    },
    /** The browser's own long-press signal (Android's contextmenu) came first: fire now. True when it fired now. */
    fireNow,
    /** The finger lifted: true when the long press had fired. */
    end(): boolean {
      stop();
      const was = fired;
      fired = false;
      start = null;
      return was;
    },
    cancel() {
      stop();
      fired = false;
      start = null;
    },
    /** A press is under way (timer running) or has fired and the finger is still down. */
    active: () => timer !== null || fired,
    fired: () => fired,
  };
}

/** Where the window's notes come from (like the embed cache's source). */
export interface TextSource {
  readText(path: string): Promise<string>;
  /** Changes whenever the file changes; null when the file is unknown. */
  stamp(path: string): string | null;
  /** Read lock in force (protected and not unlocked): never read, never kept. */
  locked(path: string): boolean;
}

/**
 * The notes of the preview windows: read once per file version, the newest kept within `maxChars` (a big note is
 * dropped as soon as the next one comes) and `maxEntries`. While a new version loads, the previous text stays (no
 * flicker) – the render cache goes by the text itself, not by the stamp. Locked notes are never read nor kept
 * (`forgetLocked` when a lock comes back). A failed read stays failed for that version – no new request on every
 * render – until the file changes or `retryFailed` (a new window).
 */
export function createTextCache(src: TextSource, o: { maxChars?: number; maxEntries?: number } = {}) {
  const maxChars = o.maxChars ?? 2_000_000;
  const maxEntries = o.maxEntries ?? 40;
  interface Entry {
    stamp: string | null;
    text: string | null;
    failed: boolean;
    waiting: Set<() => void> | null;
  }
  const map = new Map<string, Entry>();
  const trim = (keep: string) => {
    let total = 0;
    for (const e of map.values()) total += e.text?.length ?? 0;
    for (const [path, e] of map) {
      if (total <= maxChars && map.size <= maxEntries) break;
      if (path === keep) continue;
      total -= e.text?.length ?? 0;
      map.delete(path);
    }
  };
  return {
    /** The text, or null while it loads (`onLoad` runs once it is there) or when it is locked. */
    read(path: string, onLoad: () => void): string | null {
      if (src.locked(path)) {
        map.delete(path);
        return null;
      }
      const stamp = src.stamp(path);
      const hit = map.get(path);
      if (hit) {
        // Most recently used last.
        map.delete(path);
        map.set(path, hit);
      }
      if (hit && hit.stamp === stamp) {
        hit.waiting?.add(onLoad);
        return hit.text;
      }
      const entry: Entry = { stamp, text: hit?.text ?? null, failed: false, waiting: new Set([onLoad]) };
      map.set(path, entry);
      const done = () => {
        const waiting = entry.waiting;
        entry.waiting = null;
        for (const fn of waiting ?? []) fn();
      };
      src.readText(path).then(
        (text) => {
          if (map.get(path) !== entry) return;
          entry.text = src.locked(path) ? null : text;
          if (entry.text === null) map.delete(path);
          trim(path);
          done();
        },
        () => {
          if (map.get(path) !== entry) return;
          entry.failed = true;
          entry.text = null;
          done();
        },
      );
      return entry.text;
    },
    /** The read of this version failed (the window says so instead of loading forever). */
    failed: (path: string) => map.get(path)?.failed ?? false,
    /** Failed reads are tried again on their next read (a new window opens). */
    retryFailed() {
      for (const [path, e] of map) if (e.failed) map.delete(path);
    },
    /** Drops the text of every note locked now (a lock came back, re-locked, a protection was added). */
    forgetLocked() {
      for (const path of [...map.keys()]) if (src.locked(path)) map.delete(path);
    },
    clear: () => map.clear(),
    /** Kept texts (tests). */
    size: () => map.size,
    chars: () => [...map.values()].reduce((n, e) => n + (e.text?.length ?? 0), 0),
  };
}

/** A short fingerprint of a text (FNV-1a and the length): the render cache goes by the text, not the file stamp. */
export function textKey(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

/**
 * Renders a preview and says whether the result may be cached: only when every embedded note it asked for was there
 * (an embed still loading renders as a link – caching that kept the link for good). `deps` are the embedded notes with
 * the fingerprint of the text they had, to check a cached render against later.
 */
export function renderTracked(read: (path: string) => string | null, render: (read: (path: string) => string | null) => string): { html: string; deps: [string, string][]; complete: boolean } {
  const deps: [string, string][] = [];
  let complete = true;
  const html = render((p) => {
    const text = read(p);
    if (text === null) complete = false;
    else deps.push([p, textKey(text)]);
    return text;
  });
  return { html, deps, complete };
}

/** A cached render still holds: every embedded note it showed still has the same text. */
export function depsHold(deps: readonly [string, string][], read: (path: string) => string | null): boolean {
  return deps.every(([p, key]) => {
    const text = read(p);
    return text !== null && textKey(text) === key;
  });
}

/** A small map that forgets the oldest entries (rendered previews by file version). */
export function createLru<V>(max: number) {
  const map = new Map<string, V>();
  return {
    get(key: string): V | undefined {
      const v = map.get(key);
      if (v !== undefined) {
        map.delete(key);
        map.set(key, v);
      }
      return v;
    },
    set(key: string, v: V) {
      map.delete(key);
      map.set(key, v);
      while (map.size > max) map.delete(map.keys().next().value as string);
    },
    clear: () => map.clear(),
    get size() {
      return map.size;
    },
  };
}
