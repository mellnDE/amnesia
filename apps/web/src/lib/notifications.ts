import { create } from 'zustand';
import { t, type NotificationDTO, type NotificationKind, type UserLiveEvent } from '@vault/shared';
import { api } from './connection';
import { parseRoute } from './router';
import { onPanelChat, panelChatId, useAiPanel } from '../workspace/ai-panel';
import { settingsNow } from './settings';

/**
 * Notifications (2.32, Paket E): the bell's list, the popups at the top right and the system notification. One live
 * channel (`GET /events`) per tab while someone is signed in; on sign-out or another user everything is emptied
 * (`stopNotifications`, like BV-01/S-206). Popups closed in one tab close in the others (BroadcastChannel); the read
 * state comes from the server to every tab.
 */

export interface NotifyPopup {
  /** The notification's id (a popup per notification). */
  id: string;
  n: NotificationDTO;
}

interface NotifyState {
  list: NotificationDTO[];
  unread: number;
  more: boolean;
  loaded: boolean;
  popups: NotifyPopup[];
}

export const useNotifications = create<NotifyState>(() => ({ list: [], unread: 0, more: false, loaded: false, popups: [] }));
const set = useNotifications.setState;
const get = useNotifications.getState;

/** At most this many popups at once (the oldest goes). */
export const POPUPS_MAX = 3;

/** The text of a notification in the user's language (keys of `t()` with placeholders; a badge's name too). */
export function notifyTitle(n: Pick<NotificationDTO, 'title' | 'params'>): string {
  return t(n.title, notifyParams(n.params));
}
export function notifyBody(n: Pick<NotificationDTO, 'body' | 'params'>): string | null {
  return n.body ? t(n.body, notifyParams(n.params)) : null;
}
function notifyParams(p: Record<string, string | number>): Record<string, string | number> {
  // A badge's name is a German key itself; a role is shown by its name.
  const out = { ...p };
  if (p.badge && typeof p.name === 'string') out.name = t(p.name);
  // The role comes as its German name (VAULT_ROLE_LABELS).
  if (typeof p.role === 'string') out.role = t(p.role);
  return out;
}

/**
 * The chat open in front of the user: its "Antwort fertig" is read at once and pops up nowhere. The AI mode
 * (`#/ai/<id>`) or the Ask AI panel next to a note (2.32, fix: the panel counts too).
 */
export function chatInView(): string | null {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') return null;
  const r = parseRoute(location.hash);
  if (r.name === 'ai') return r.chatId ?? null;
  if ((r.name === 'vault' || r.name === 'course') && useAiPanel.getState().open) return panelChatId();
  return null;
}

/** The chat of a notification's link. Chat ids are nanoids (letters, digits, "_" and "-"), not hex (fix 2.32). */
export const linkChat = (link: string | null) => {
  const m = link ? /^#\/ai\/([A-Za-z0-9_-]{6,64})$/.exec(link) : null;
  return m ? m[1] : null;
};

/* ---------------- the chat in front (2.32, N-14) ---------------- */

/** This tab's id on the live channel: the server keeps per tab which chat it shows in front. */
export const NOTIFY_TAB = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '').slice(0, 24) : Math.random().toString(36).slice(2, 14).padEnd(12, '0');
/** What the server last heard from this tab (undefined: nothing yet on this stream). */
let toldViewing: string | null | undefined;
let viewingTimer: ReturnType<typeof setTimeout> | null = null;

/** Tells the server the chat in front of this tab, when it changed (and once after every (re)connect). */
export function reportViewing(force = false) {
  if (!stop) return;
  const now = chatInView();
  if (!force && now === toldViewing) return;
  toldViewing = now;
  void api.notifyViewing(NOTIFY_TAB, now).catch(() => {
    // the next change or reconnect says it again
    toldViewing = undefined;
  });
}

/** Route, panel and visibility changes: told shortly after (a quick switch sends one request). */
function viewingChanged() {
  if (viewingTimer) clearTimeout(viewingTimer);
  viewingTimer = setTimeout(() => {
    viewingTimer = null;
    reportViewing();
  }, 150);
}

let unwatch: (() => void) | null = null;
function watchViewing() {
  if (unwatch || typeof window === 'undefined') return;
  const offPanel = onPanelChat(viewingChanged);
  const offAiPanel = useAiPanel.subscribe((s, p) => s.open !== p.open && viewingChanged());
  window.addEventListener('hashchange', viewingChanged);
  document.addEventListener('visibilitychange', viewingChanged);
  unwatch = () => {
    offPanel();
    offAiPanel();
    window.removeEventListener('hashchange', viewingChanged);
    document.removeEventListener('visibilitychange', viewingChanged);
  };
}

/* ---------------- popups ---------------- */

let channel: BroadcastChannel | null = null;

export function showPopup(n: NotificationDTO) {
  const popups = [...get().popups.filter((p) => p.id !== n.id), { id: n.id, n }];
  set({ popups: popups.slice(-POPUPS_MAX) });
}

/** Closes a popup here (and, `everywhere`, in the other tabs). */
export function closePopup(id: string, everywhere = true) {
  if (!get().popups.some((p) => p.id === id)) return;
  set({ popups: get().popups.filter((p) => p.id !== id) });
  if (everywhere) channel?.postMessage({ type: 'closed', id });
}

/* ---------------- list ---------------- */

export async function loadNotifications() {
  try {
    const r = await api.notifications();
    set({ list: r.notifications, unread: r.unread, more: r.more, loaded: true });
  } catch {
    set({ loaded: true });
  }
}

export async function loadMoreNotifications() {
  const last = get().list.at(-1);
  if (!last || !get().more) return;
  try {
    const r = await api.notifications(last.createdAt);
    const have = new Set(get().list.map((n) => n.id));
    set({ list: [...get().list, ...r.notifications.filter((n) => !have.has(n.id))], unread: r.unread, more: r.more });
  } catch {
    // stays as it is
  }
}

function applyRead(ids: string[] | 'all') {
  const at = new Date().toISOString();
  const hit = ids === 'all' ? null : new Set(ids);
  const list = get().list.map((n) => (!n.readAt && (!hit || hit.has(n.id)) ? { ...n, readAt: at } : n));
  set({ list, unread: ids === 'all' ? 0 : Math.max(0, get().unread - get().list.filter((n) => !n.readAt && hit!.has(n.id)).length) });
}

export async function markNotificationsRead(ids: string[] | 'all') {
  if (ids !== 'all' && !ids.length) return;
  applyRead(ids);
  if (ids !== 'all') ids.forEach((id) => closePopup(id));
  try {
    const r = await api.readNotifications(ids);
    set({ unread: r.unread });
  } catch {
    // the next resync corrects it
  }
}

export async function deleteNotification(id: string) {
  const was = get().list.find((n) => n.id === id);
  set({ list: get().list.filter((n) => n.id !== id), unread: was && !was.readAt ? Math.max(0, get().unread - 1) : get().unread });
  closePopup(id);
  try {
    const r = await api.deleteNotification(id);
    set({ unread: r.unread });
  } catch {
    // the next resync corrects it
  }
}

/** Follows a notification's link (and marks it read). */
export function openNotification(n: NotificationDTO) {
  if (!n.readAt) void markNotificationsRead([n.id]);
  closePopup(n.id);
  if (n.link) location.hash = n.link;
}

/* ---------------- live ---------------- */

/** Whether a popup of this kind would show with the user's settings (the server says it too; this covers a change in another tab). */
function popupWanted(kind: NotificationKind): boolean {
  const s = settingsNow().notifications;
  return s.popups !== 'off' && (s.kinds?.[kind]?.popup ?? true);
}

/** System notifications shown by this tab: closed when the note is read or deleted elsewhere (N-17). */
const shown = new Map<string, Notification>();
/** A tab in the background waits this long: another tab in front may have it done (read or deleted) by then. */
export const SYSTEM_NOTICE_DELAY_MS = 1500;

function closeSystemNotice(ids: string[] | 'all') {
  for (const [id, sys] of [...shown]) {
    if (ids !== 'all' && !ids.includes(id)) continue;
    sys.close();
    shown.delete(id);
  }
}

function systemNotice(n: NotificationDTO, stored: boolean) {
  const s = settingsNow().notifications;
  if (!s.system || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible') return;
  setTimeout(() => {
    // Done meanwhile (read, deleted) by another tab, or this tab came to the front: none.
    if (stored && !get().list.some((x) => x.id === n.id && !x.readAt)) return;
    if (document.visibilityState === 'visible') return;
    showSystemNotice(n);
  }, SYSTEM_NOTICE_DELAY_MS);
}

function showSystemNotice(n: NotificationDTO) {
  try {
    // The tag lets the system show one even when several tabs get it.
    const sys = new Notification(notifyTitle(n), { body: notifyBody(n) ?? undefined, tag: n.id, icon: '/icon-192.png' });
    shown.set(n.id, sys);
    sys.onclose = () => shown.delete(n.id);
    sys.onclick = () => {
      window.focus();
      openNotification(n);
      sys.close();
    };
  } catch {
    // not allowed here (some browsers only from a service worker)
  }
}

/** Reacts to one event of the channel (exported for tests). */
export function onUserEvent(ev: UserLiveEvent) {
  switch (ev.type) {
    case 'notification': {
      const n = ev.notification;
      const inView = (n.kind === 'chat.done' || n.kind === 'goal') && linkChat(n.link) !== null && linkChat(n.link) === chatInView();
      if (ev.stored) {
        const list = [n, ...get().list.filter((x) => x.id !== n.id)];
        set({ list, unread: get().unread + (n.readAt ? 0 : 1) });
      }
      // The chat is open in front of the user: read at once, no popup.
      if (inView) {
        if (ev.stored && !n.readAt) void markNotificationsRead([n.id]);
        return;
      }
      if (ev.popup && popupWanted(n.kind)) showPopup(n);
      systemNotice(n, !!ev.stored);
      return;
    }
    case 'notifications.read':
      closeSystemNotice(ev.ids);
      applyRead(ev.ids);
      if (ev.ids !== 'all') ev.ids.forEach((id) => closePopup(id, false));
      return;
    case 'notifications.deleted': {
      closeSystemNotice(ev.ids);
      const gone = new Set(ev.ids);
      const unreadGone = get().list.filter((n) => gone.has(n.id) && !n.readAt).length;
      set({ list: get().list.filter((n) => !gone.has(n.id)), unread: Math.max(0, get().unread - unreadGone) });
      ev.ids.forEach((id) => closePopup(id, false));
      return;
    }
    case 'hello':
      // A new stream: the server knows nothing of this tab's view yet.
      toldViewing = undefined;
      reportViewing(true);
      void loadNotifications();
      return;
    case 'resync':
      void loadNotifications();
      return;
  }
}

const BACKOFF_MS = [1000, 3000, 8000, 20_000, 60_000];
let stop: AbortController | null = null;
let owner: string | null = null;

async function run(signal: AbortSignal) {
  let tries = 0;
  while (!signal.aborted) {
    const opened = Date.now();
    try {
      // `hello` loads the list: what happened while the stream was down is caught up.
      for await (const ev of api.userEvents(signal, NOTIFY_TAB)) onUserEvent(ev);
    } catch {
      // offline, 503 (server full), 429: try again later
    }
    if (signal.aborted) return;
    if (Date.now() - opened > 60_000) tries = 0;
    const ms = BACKOFF_MS[Math.min(tries++, BACKOFF_MS.length - 1)];
    await new Promise<void>((resolve) => {
      const tm = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => (clearTimeout(tm), resolve()), { once: true });
    });
  }
}

/** Starts the channel for this user (once per user; another user empties first). */
export function startNotifications(userId: string) {
  if (owner === userId && stop) return;
  stopNotifications();
  owner = userId;
  stop = new AbortController();
  if (typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel(`vault-notify:${userId}`);
    channel.onmessage = (e: MessageEvent<{ type: string; id: string }>) => {
      if (e.data?.type === 'closed') closePopup(e.data.id, false);
    };
  }
  watchViewing();
  void run(stop.signal);
}

/** Signed out or another user: the channel closes, list and popups are emptied. */
export function stopNotifications() {
  stop?.abort();
  stop = null;
  owner = null;
  unwatch?.();
  unwatch = null;
  toldViewing = undefined;
  channel?.close();
  channel = null;
  set({ list: [], unread: 0, more: false, loaded: false, popups: [] });
}

/** Asks for the system's permission (a click in the settings). */
export async function askSystemPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (typeof Notification === 'undefined') return 'unsupported';
  if (Notification.permission !== 'default') return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}
