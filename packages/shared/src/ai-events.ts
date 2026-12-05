/**
 * Live channel of Ask AI (2.25, D1): one server-sent event stream per user (`GET /ai/events`). Events carry ids and a
 * stamp only, never content – a client that hears of a change loads what it shows the usual way (with the usual
 * rights checks). `resync`: events were dropped (a slow connection) – load everything shown again.
 */
export type AiLiveEvent =
  /** Hello on every (re)connect: whatever happened while disconnected was missed, so a client resyncs after a reconnect. */
  | { type: 'hello'; stamp: string }
  /** Messages, answers (throttled while streaming), title, folder, settings, files or knowledge of a chat changed. `meta`: what the list shows changed too (title, place, order). */
  | { type: 'chat.changed'; chatId: string; stamp: string; meta?: boolean }
  /** A chat appeared (new, copy, fork, import, scheduled run). The id is missing when the route does not tell it. */
  | { type: 'chat.created'; chatId?: string; stamp: string }
  | { type: 'chat.deleted'; chatId: string; stamp: string }
  /** Folders changed (created, renamed, ordered, deleted, knowledge or instructions). */
  | { type: 'folder.changed'; folderId?: string; stamp: string }
  /** Sharing changed (2.25, package B): what the user may see changed – the lists are loaded again. */
  | { type: 'share.changed'; chatId?: string; folderId?: string; stamp: string }
  | { type: 'goal'; chatId: string; stamp: string }
  | { type: 'queue'; chatId: string; stamp: string }
  | { type: 'schedule.changed'; scheduleId?: string; stamp: string }
  /** Events were dropped for this connection: everything shown should be loaded again. */
  | { type: 'resync'; stamp: string };

export type AiLiveEventType = AiLiveEvent['type'];

/** Limits of the live channel (server; the client backs off on its own). */
export const AI_EVENTS_LIMITS = {
  /** Open connections per user: a new one closes the oldest. */
  perUser: 8,
  /** Open connections in total: more are refused (503) – the client falls back to polling and tries again later. */
  total: 500,
  /** A comment line keeps proxies from closing a quiet stream; rights and session are checked on each beat, too. */
  heartbeatMs: 25_000,
  /** At most one `chat.changed` per chat and this time (an answer streaming), the last one is never lost. */
  throttleMs: 1000,
  /** Reconnect hint (`retry:`) for EventSource clients. */
  retryMs: 5000,
} as const;
