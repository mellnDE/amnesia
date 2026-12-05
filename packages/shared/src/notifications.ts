import { z } from 'zod';

/**
 * Notifications (2.32, Paket E): a bell at the top right with a list, popups that run out with a bar, optionally the
 * system's notification (browser, Tauri app). The server stores them per user (30 days, at most 300) – ids, names and a
 * link, never chat contents – and pushes them live over `GET /events`. Texts are German keys with placeholders; the
 * client translates them like every other text (`NOTIFY_TEXTS` lists them all, a test checks the English).
 */

export const NOTIFICATION_KINDS = [
  'streak',
  'schedule.failed',
  'schedule.done',
  'schedule.paused',
  'vault.member',
  'chat.done',
  'goal',
  'share',
  'quota',
  'course',
  'mcp.auth',
  'admin',
  'module',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** Kinds that also pop up with "Popups: nur wichtige" (something failed or waits for the user). */
export const IMPORTANT_KINDS: NotificationKind[] = ['schedule.failed', 'goal', 'mcp.auth', 'admin', 'quota'];

/** Defaults per kind: in the list, as a popup. */
export const NOTIFY_KIND_DEFAULTS: Record<NotificationKind, { list: boolean; popup: boolean }> = {
  streak: { list: true, popup: true },
  'schedule.failed': { list: true, popup: true },
  'schedule.done': { list: true, popup: true },
  'schedule.paused': { list: true, popup: true },
  'vault.member': { list: true, popup: false },
  'chat.done': { list: true, popup: true },
  goal: { list: true, popup: true },
  share: { list: true, popup: false },
  quota: { list: true, popup: true },
  course: { list: true, popup: true },
  'mcp.auth': { list: true, popup: true },
  admin: { list: true, popup: true },
  module: { list: true, popup: true },
};

/** Every text a notification can carry (German keys with placeholders; the client translates them). */
export const NOTIFY_TEXTS = {
  streak: 'Deine Serie läuft heute ab',
  streakBody: '{n} Tage · eine Lektion oder Übung reicht',
  scheduleFailed: 'Geplante Aufgabe „{name}“ fehlgeschlagen',
  scheduleAttention: 'Geplante Aufgabe „{name}“ braucht dich',
  scheduleSkipped: 'Geplante Aufgabe „{name}“ übersprungen',
  scheduleDone: 'Geplante Aufgabe „{name}“ ausgeführt',
  schedulePaused: 'Ein Admin hat deine Aufgabe „{name}“ pausiert',
  vaultMember: '{who} hat dich zum Vault „{name}“ hinzugefügt',
  vaultMemberBody: 'Rolle: {role}',
  chatDone: 'Antwort fertig in „{name}“',
  chatFailed: 'Antwort in „{name}“ fehlgeschlagen',
  goalPaused: 'Ziel in „{name}“ pausiert',
  goalApproval: 'Ziel in „{name}“ wartet auf deine Freigabe',
  goalDone: 'Ziel in „{name}“ erreicht',
  shareChat: '{who} hat den Chat „{name}“ mit dir geteilt',
  shareFolder: '{who} hat den KI-Ordner „{name}“ mit dir geteilt',
  quotaFiles: 'Speicher für Dateien fast voll',
  quotaFilesBody: '{used} von {limit} belegt',
  quotaImages: 'Bilder für heute fast aufgebraucht',
  quotaImagesBody: '{used} von {limit} Bildern',
  courseDone: 'Kurs „{name}“ abgeschlossen',
  badge: 'Neues Abzeichen: {name}',
  mcpAuth: 'MCP-Server „{name}“ braucht eine neue Anmeldung',
  adminClaude: 'Claude-Abo: Anmeldung abgelaufen',
  adminClaudeBody: 'Konto „{name}“ – in Administration › KI neu anmelden',
  adminClaudeCode: 'Neue Claude-Code-Version {version}',
  adminClaudeCodeBody: 'Installiert: {installed}',
  adminAgy: 'Gemini-Abo: Anmeldung abgelaufen',
  adminAgyCli: 'Neue Version der Antigravity CLI {version}',
  adminTaskModel: 'Aufgabenmodell nicht erreichbar',
  adminTaskModelBody: '{name} antwortet nicht – Titel, Gedächtnis und Prüfer bleiben aus, bis es wieder läuft',
  adminLogins: 'Viele fehlgeschlagene Anmeldungen',
  adminLoginsBody: '{n} Fehlversuche in den letzten 10 Minuten',
  // 2.36 B: an installed module's notice (its own text is a parameter, marked with the module's name).
  moduleNotify: 'Modul „{module}“: {title}',
  moduleNotifyBody: '{body}',
} as const;
export type NotifyText = (typeof NOTIFY_TEXTS)[keyof typeof NOTIFY_TEXTS];

export interface NotificationDTO {
  id: string;
  kind: NotificationKind;
  /** German key of NOTIFY_TEXTS with `{placeholders}`. */
  title: string;
  body: string | null;
  params: Record<string, string | number>;
  /** Hash route to open (`#/ai/<chat>`, `#/ai/aufgaben/<task>`, `#/vault/<id>` …); null: none. */
  link: string | null;
  createdAt: string;
  readAt: string | null;
}

/** A notification of the live channel (`GET /events`); `popup: false` = the user switched its popup off. */
export type UserLiveEvent =
  | { type: 'hello'; stamp: string }
  | { type: 'resync'; stamp: string }
  | { type: 'notification'; notification: NotificationDTO; popup: boolean; stored: boolean }
  | { type: 'notifications.read'; ids: string[] | 'all' }
  | { type: 'notifications.deleted'; ids: string[] };

/** Bounds of the store and the channel. */
export const NOTIFY_LIMITS = { keepDays: 30, perUser: 300, page: 50, connectionsPerUser: 8, connectionsTotal: 500, heartbeatMs: 25_000 } as const;

/** A tab's id on the live channel (2.32, N-14): made by the client, only its own connections know it. */
export const NOTIFY_TAB_RE = /^[A-Za-z0-9_-]{8,40}$/;

/** The chat a tab shows in front (`null`: none or the tab is hidden), so that a finished answer is not noted (N-14). */
export const notificationViewingSchema = z
  .object({
    tab: z.string().regex(NOTIFY_TAB_RE),
    chatId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/).nullable(),
  })
  .strict();

export const notificationReadSchema = z.union([z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(300) }).strict(), z.object({ all: z.literal(true) }).strict()]);

/** The user's settings ("Benutzereinstellungen › Benachrichtigungen"). */
export const notificationSettingsShape = {
  /** Popups: all, only important ones (IMPORTANT_KINDS), none. */
  popups: z.enum(['all', 'important', 'off']),
  /** Seconds a popup stays (hover holds it). */
  duration: z.union([z.literal(5), z.literal(8), z.literal(15)]),
  /** Also as the system's notification while the tab is in the background (needs the browser's/app's permission). */
  system: z.boolean(),
  kinds: z.partialRecord(z.enum(NOTIFICATION_KINDS), z.object({ list: z.boolean(), popup: z.boolean() }).partial()),
};

export const NOTIFICATION_SETTINGS_DEFAULTS = {
  popups: 'all' as 'all' | 'important' | 'off',
  duration: 8 as 5 | 8 | 15,
  system: false,
  kinds: {} as Partial<Record<NotificationKind, Partial<{ list: boolean; popup: boolean }>>>,
};
export type NotificationSettings = typeof NOTIFICATION_SETTINGS_DEFAULTS;

/** Whether a kind goes into the list / pops up for these settings. */
export function notifyWants(s: NotificationSettings, kind: NotificationKind): { list: boolean; popup: boolean } {
  const k = { ...NOTIFY_KIND_DEFAULTS[kind], ...(s.kinds?.[kind] ?? {}) };
  const popup = k.popup && s.popups !== 'off' && (s.popups === 'all' || IMPORTANT_KINDS.includes(kind));
  return { list: k.list, popup };
}
