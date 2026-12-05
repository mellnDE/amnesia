import { useSyncExternalStore } from 'react';
import { screenTransition } from './screen-transition';

/**
 * Hash routes (work identically in the browser and in bundled native apps):
 *   #/                       vault list
 *   #/admin                  administration
 *   #/admin/ki/<page>        administration, AI tab, one of its pages (2.18.0-beta.4)
 *   #/admin/protokoll[/aufgaben]  administration, audit log, its sub tab "Geplante Aufgaben" (2.25, E7)
 *   #/archive                archived vaults
 *   #/ai, #/ai/<chatId>      Ask AI (chat)
 *   #/ai/folder/<folderId>   Ask AI: a folder's page (new chat in it, its chats)
 *   #/ai/dateien             Ask AI: the file library (2.23; the old #/ai/bilder of the picture gallery leads there)
 *   #/ai/apps[/<appId>]      Ask AI: the gallery "Meine Apps" (2.20), optionally with one app opened
 *   #/ai/aufgaben[/<id>]     Ask AI: scheduled tasks (2.22), optionally with one task's editor open
 *   #/learn[/map|/practice|/track]  "Lernen": tabs Kurse, Karte, Üben and the track page (#/lernen*, #/kurse, #/ueben lead here)
 *   #/vault/<id>             workspace
 *   #/vault/<id>/<path>      workspace with a note opened
 *   #/invite/<token>         registration through an invite link
 *   #/m/<id>[/<path>]        a module from the register (2.35 M1; built-in ones lead to their own address)
 *   #/today, #/new           app shortcuts: today's / a new note in the last opened vault (2.18.3, Q-170)
 */
export type Route =
  | { name: 'home'; spaceId?: string | null }
  | { name: 'settings'; section?: string }
  /** `tab`: "protokoll", a module's own tab ("ki" = Ask AI, 2.36 A3 slots) or "module". Unknown ones open the first tab. */
  | { name: 'admin'; tab?: string; page?: string }
  | { name: 'archive' }
  /** 2.30 (B): the area "Lernen" – its tab "Kurse" (tiles), or the reader's fixed track (`view: 'track'`). */
  | { name: 'learn'; view?: 'track' }
  /** 2.28 (C): the central course map (since 2.30 the tab "Karte" of "Lernen"). */
  | { name: 'courses' }
  /** 2.29 (L-1): practice across all courses, XP, streak and badges (since 2.30 the tab "Üben" of "Lernen"). */
  | { name: 'practice' }
  | { name: 'ai'; chatId: string | null; folderId?: string | null; gallery?: boolean; apps?: boolean; appId?: string | null; tasks?: boolean; taskId?: string | null }
  | { name: 'invite'; token: string }
  | { name: 'vault'; vaultId: string; path: string | null }
  /** 2.26 (T5): the course view of a vault (chapters, lessons, each reader's progress). */
  | { name: 'course'; vaultId: string; path: string | null; view?: 'path' }
  /** 2.35 M1: a module by its id (modules/registry.ts); `path` is the module's own sub-address. */
  | { name: 'module'; id: string; path: string | null }
  /** PWA shortcut without a vault id: resolved to the last opened vault, then replaced by its address (Q-170). */
  | { name: 'shortcut'; action: 'today' | 'new' };

export function parseRoute(hash: string): Route {
  const h = hash.replace(/^#\/?/, '');
  const pathOnly = h.split('?')[0].replace(/\/+$/, '');
  const parts = pathOnly.split('/');
  const seg0 = (parts[0] ?? '').toLowerCase();
  const seg1 = (parts[1] ?? '').toLowerCase();
  if (parts[0] === 'space' && parts[1] && /^[A-Za-z0-9_-]{1,40}$/.test(parts[1])) return { name: 'home', spaceId: parts[1] };
  if (parts[0] === 'einstellungen') return parts[1] ? { name: 'settings', section: parts[1] } : { name: 'settings' };
  if (parts[0] === 'admin') return parts[1] && /^[a-z][a-z0-9-]{0,39}$/.test(parts[1]) ? { name: 'admin', tab: parts[1], ...(parts[2] ? { page: parts[2] } : {}) } : { name: 'admin' };
  if (parts[0] === 'archive') return { name: 'archive' };
  if (parts[0] === 'ai' && parts[1] === 'folder' && parts[2]) return { name: 'ai', chatId: null, folderId: parts[2] };
  // The file library (2.23); "bilder" was the gallery of the pictures made (2.17.0), kept for bookmarks.
  if (parts[0] === 'ai' && (parts[1] === 'dateien' || parts[1] === 'bilder')) return { name: 'ai', chatId: null, gallery: true };
  // "Meine Apps" (2.20).
  if (parts[0] === 'ai' && parts[1] === 'apps') return { name: 'ai', chatId: null, apps: true, appId: parts[2] || null };
  // Scheduled tasks (2.22).
  if (parts[0] === 'ai' && parts[1] === 'aufgaben') return { name: 'ai', chatId: null, tasks: true, taskId: parts[2] || null };
  if (parts[0] === 'ai') return { name: 'ai', chatId: parts[1] || null };
  if (parts[0] === 'invite' && parts[1]) return { name: 'invite', token: parts[1] };
  if (parts[0] === 'm' && parts[1] && /^[a-z][a-z0-9-]{1,39}$/.test(parts[1])) return { name: 'module', id: parts[1], path: parts.slice(2).join('/') || null };
  if ((parts[0] === 'today' || parts[0] === 'new') && !parts[1]) return { name: 'shortcut', action: parts[0] };
  if (seg0 === 'learn' || seg0 === 'lernen') {
    if (seg1 === 'map' || seg1 === 'karte') return { name: 'courses' };
    if (seg1 === 'practice' || seg1 === 'ueben') return { name: 'practice' };
    if (seg1 === 'track' || seg1 === 'pfad') return { name: 'learn', view: 'track' };
    return { name: 'learn' };
  }
  if (seg0 === 'kurse' && !parts[1]) return { name: 'courses' };
  if (seg0 === 'ueben' && !parts[1]) return { name: 'practice' };
  // 2.27: the learning path of a course (the same screen as its lessons).
  if (parts[0] === 'lernpfad' && parts[1]) return { name: 'course', vaultId: parts[1], path: null, view: 'path' };
  if ((parts[0] === 'vault' || parts[0] === 'kurs') && parts[1]) {
    const rest = parts.slice(2).join('/');
    let path: string | null = null;
    if (rest) {
      try {
        path = decodeURIComponent(rest);
      } catch {
        path = rest;
      }
    }
    return { name: parts[0] === 'kurs' ? 'course' : 'vault', vaultId: parts[1], path };
  }
  return { name: 'home' };
}

export function routeHref(r: Route): string {
  switch (r.name) {
    case 'home':
      return r.spaceId && r.spaceId !== 'default' ? `#/space/${encodeURIComponent(r.spaceId)}` : '#/';
    case 'settings':
      return r.section ? `#/einstellungen/${encodeURIComponent(r.section)}` : '#/einstellungen';
    case 'learn':
      return r.view === 'track' ? '#/learn/track' : '#/learn';
    // Canonical addresses for "Lernen"; #/lernen*, #/kurse and #/ueben are still read and lead here.
    case 'courses':
      return '#/learn/map';
    case 'practice':
      return '#/learn/practice';
    case 'admin':
      return r.tab ? `#/admin/${r.tab}${r.page ? `/${r.page}` : ''}` : '#/admin';
    case 'archive':
      return '#/archive';
    case 'ai':
      return r.chatId ? `#/ai/${r.chatId}` : r.folderId ? `#/ai/folder/${r.folderId}` : r.gallery ? '#/ai/dateien' : r.apps ? `#/ai/apps${r.appId ? `/${r.appId}` : ''}` : r.tasks ? `#/ai/aufgaben${r.taskId ? `/${r.taskId}` : ''}` : '#/ai';
    case 'invite':
      return `#/invite/${r.token}`;
    case 'vault':
      return `#/vault/${r.vaultId}${r.path ? '/' + encodeURIComponent(r.path) : ''}`;
    case 'course':
      return r.view === 'path' ? `#/lernpfad/${r.vaultId}` : `#/kurs/${r.vaultId}${r.path ? '/' + encodeURIComponent(r.path) : ''}`;
    case 'shortcut':
      return `#/${r.action}`;
    case 'module':
      return `#/m/${r.id}${r.path ? `/${r.path}` : ''}`;
  }
}

export function navigate(r: Route, replace = false) {
  const href = routeHref(r);
  if (location.hash === href) return;
  if (replace) history.replaceState(null, '', href);
  else location.hash = href;
  if (replace) window.dispatchEvent(new HashChangeEvent('hashchange'));
}

/** Which screen a route shows: a change between two of them is animated (each vault is its own screen). */
export function screenOf(r: Route): string {
  // The tabs of "Lernen" are one screen (2.30): changing between them is no screen change.
  if (r.name === 'courses' || r.name === 'practice') return 'learn';
  return r.name === 'vault' ? `vault:${r.vaultId}` : r.name === 'course' ? `course:${r.vaultId}` : r.name;
}

/** Screens of one family: their change only cross-fades the content (overview, archive and administration share the top bar's place). */
const SIBLINGS = [['home', 'archive', 'admin', 'learn', 'courses', 'practice', 'settings']];
export function transitionKind(from: Route, to: Route): 'screen' | 'sibling' {
  return SIBLINGS.some((family) => family.includes(from.name) && family.includes(to.name)) ? 'sibling' : 'screen';
}

/**
 * The hash the app renders. It follows `location.hash`, but a change to another screen is handed to the
 * components inside a view transition (old screen fades out, new one in).
 */
let shown = typeof location === 'undefined' ? '' : location.hash;
const listeners = new Set<() => void>();
const notify = () => {
  for (const l of listeners) l();
};

/**
 * The screen change under way (a transition renders it a frame later). Later changes within that screen (the
 * workspace adds the note) join it; a change to yet another screen starts its own transition, so every screen in
 * between is really shown and left (leaving Ask AI deletes a temporary chat, for example).
 */
let pending: { hash: string } | null = null;

function onHashChange() {
  const next = location.hash;
  const screen = (h: string) => screenOf(parseRoute(h));
  if (pending && screen(next) === screen(pending.hash)) {
    pending.hash = next;
    return;
  }
  const base = pending ? pending.hash : shown;
  if (next === base) return;
  if (screen(next) === screen(base)) {
    shown = next;
    notify();
    return;
  }
  const job = { hash: next };
  pending = job;
  screenTransition(
    () => {
      shown = job.hash;
      if (pending === job) pending = null;
      notify();
    },
    transitionKind(parseRoute(base), parseRoute(next)),
  );
}

function subscribe(cb: () => void) {
  if (!listeners.size) window.addEventListener('hashchange', onHashChange);
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
    if (!listeners.size) window.removeEventListener('hashchange', onHashChange);
  };
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => (listeners.size ? shown : (shown = location.hash)));
  return parseRoute(hash);
}

const LEGACY_LEARN_PATHS = new Set([
  'lernen',
  'lernen/karte',
  'lernen/ueben',
  'lernen/pfad',
  'lernen/map',
  'lernen/practice',
  'lernen/track',
  'learn/karte',
  'learn/ueben',
  'learn/pfad',
  'kurse',
  'ueben',
]);

/** Old addresses of "Lernen" (`#/lernen*`, `#/kurse`, `#/ueben`) as the canonical `#/learn*` one; null when current. */
export function legacyRedirect(hash: string): string | null {
  const raw = hash.replace(/^#\/?/, '');
  const qIdx = raw.indexOf('?');
  const pathPart = (qIdx >= 0 ? raw.slice(0, qIdx) : raw).replace(/\/+$/, '').toLowerCase();
  if (!LEGACY_LEARN_PATHS.has(pathPart)) return null;
  const target = routeHref(parseRoute(`#${pathPart}`));
  return qIdx >= 0 ? `${target}${raw.slice(qIdx)}` : target;
}
