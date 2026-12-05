import type { AiScheduleScope, AiScheduleTrigger } from './ai-agents.js';

/**
 * Audit log (Administration → Protokoll, 2.25, E7): readable names of the action codes and the areas they belong to.
 * One table for the server (filter by area, CSV export with German labels) and the web client (`auditLabel` translates
 * the German text with `t()`). Codes logged later without an entry here show their code and count as "Server".
 */

export const AUDIT_AREAS = ['auth', 'users', 'vaults', 'ai', 'schedules', 'server'] as const;
export type AuditArea = (typeof AUDIT_AREAS)[number];

/** Name of an area in the filter (German; the client translates it). */
export const AUDIT_AREA_NAMES: Record<AuditArea, string> = {
  auth: 'Anmeldung & Sitzungen',
  users: 'Benutzer & Gruppen',
  vaults: 'Vaults & Teilen',
  ai: 'KI',
  schedules: 'Geplante Aufgaben',
  server: 'Server',
};

/** Short name of an area on the badge of a row. */
export const AUDIT_AREA_SHORT: Record<AuditArea, string> = {
  auth: 'Anmeldung',
  users: 'Benutzer',
  vaults: 'Vaults',
  ai: 'KI',
  schedules: 'Aufgaben',
  server: 'Server',
};

/**
 * Which codes belong to an area: exact codes and code prefixes. Checked in this order (the first match wins); what
 * matches none is "server". The server turns the same rules into SQL (`auditAreaSql`), so filter and badge agree.
 */
export const AUDIT_AREA_RULES: readonly { area: Exclude<AuditArea, 'server'>; exact: readonly string[]; prefixes: readonly string[] }[] = [
  { area: 'schedules', exact: [], prefixes: ['ai.schedule.'] },
  { area: 'ai', exact: [], prefixes: ['ai.'] },
  { area: 'auth', exact: ['login', 'logout', 'password.change'], prefixes: ['login.', 'session.'] },
  { area: 'users', exact: [], prefixes: ['user.', 'group.', 'invite.', 'profile.'] },
  { area: 'vaults', exact: [], prefixes: ['vault.', 'file.', 'protection.', 'archive.', 'trash.', 'course.'] },
];

export function auditArea(action: string): AuditArea {
  for (const r of AUDIT_AREA_RULES) if (r.exact.includes(action) || r.prefixes.some((p) => action.startsWith(p))) return r.area;
  return 'server';
}

/** German names of the actions (the web client translates them with `t()`; the CSV export uses them as they are). */
export const AUDIT_LABELS: Record<string, string> = {
  setup: 'Server eingerichtet',
  login: 'Angemeldet',
  // 2.25 (E7): failed sign-ins, summed up per address and minute.
  'login.failed': 'Anmeldung fehlgeschlagen',
  'password.change': 'Passwort geändert',
  'profile.invites': 'Einladungen ins Profil geändert',
  'archive.lock.set': 'Archivschutz geändert',
  'archive.unlock.failed': 'Archiv entsperren fehlgeschlagen',
  'archive.unlock.blocked': 'Archiv entsperren gesperrt (zu viele Fehlversuche)',
  'user.create': 'Benutzer angelegt',
  'user.update': 'Benutzer geändert',
  'user.quota': 'Persönliches Datei-Kontingent geändert',
  'user.delete': 'Benutzer gelöscht',
  'user.vaults.transfer': 'Vaults eines Benutzers übertragen',
  'user.avatar.set': 'Profilbild gesetzt',
  'user.avatar.remove': 'Profilbild entfernt',
  'settings.update': 'Server-Einstellungen geändert',
  'module.install': 'Modul installiert',
  'module.update': 'Modul aktualisiert',
  'module.grant': 'Modulrechte bestätigt',
  'module.access': 'Modulfreigabe geändert',
  'module.enable': 'Modul eingeschaltet',
  'module.disable': 'Modul ausgeschaltet',
  'module.uninstall': 'Modul deinstalliert',
  'module.trust': 'Modul als vertrauenswürdig eingestuft',
  'module.untrust': 'Vertrauensstatus des Moduls entzogen',
  'module.key.add': 'Modul-Signaturschlüssel hinzugefügt',
  'module.key.remove': 'Modul-Signaturschlüssel entfernt',
  'module.note.write': 'Notiz durch Modul geschrieben',
  'module.note.delete': 'Notiz durch Modul gelöscht',
  'settings.import': 'Profil importiert',
  'settings.icon.set': 'Server-Symbol gesetzt',
  'settings.icon.remove': 'Server-Symbol entfernt',
  // 2.25 (E7): the audit log downloaded as CSV.
  'audit.export': 'Protokoll als CSV exportiert',
  'invite.create': 'Einladung erstellt',
  'invite.update': 'Einladung geändert',
  'invite.delete': 'Einladung gelöscht',
  'invite.accept': 'Einladung angenommen',
  'group.create': 'Gruppe erstellt',
  'group.update': 'Gruppe geändert',
  'group.delete': 'Gruppe gelöscht',
  'group.reorder': 'Reihenfolge der Gruppen geändert',
  'group.member.add': 'Mitglied zur Gruppe hinzugefügt',
  'group.member.remove': 'Mitglied aus Gruppe entfernt',
  'group.vault.link': 'Vault mit Gruppe verknüpft',
  'group.vault.role': 'Rolle der Gruppe im Vault geändert',
  'group.vault.unlink': 'Vault von Gruppe gelöst',
  'group.code.failed': 'Freigabecode ungültig',
  'group.policy': 'Rechte der Gruppe geändert',
  'vault.create': 'Vault erstellt',
  'vault.update': 'Vault geändert',
  'vault.delete': 'Vault gelöscht',
  'vault.import': 'Vault importiert',
  'vault.export': 'Vault exportiert',
  'vault.transfer': 'Besitz übertragen',
  'vault.settings': 'Vault-Einstellungen geändert',
  'course.link': 'Kurse verknüpft',
  'course.unlink': 'Kurs-Verknüpfung entfernt',
  'course.area': 'Kurs einem Bereich zugeordnet',
  'course.area.delete': 'Kursbereich gelöscht',
  'course.areas': 'Kursbereiche umgebaut (KI)',
  'vault.snippet': 'CSS-Snippet gespeichert',
  'vault.snippet.delete': 'CSS-Snippet gelöscht',
  'vault.member.set': 'Mitglied eingeladen oder Rolle geändert',
  'vault.member.remove': 'Mitglied entfernt',
  'vault.sharecode.create': 'Freigabecode erstellt',
  'vault.sharecode.revoke': 'Freigabecode widerrufen',
  'vault.group.role': 'Rolle der Gruppe im Vault geändert',
  'vault.group.unlink': 'Verknüpfung mit Gruppe aufgehoben',
  'file.restore': 'Version wiederhergestellt',
  'protection.create': 'Kennwortschutz eingerichtet',
  'protection.update': 'Kennwortschutz geändert',
  'protection.remove': 'Kennwortschutz entfernt',
  'protection.force-remove': 'Kennwortschutz zwangsweise entfernt',
  'protection.unlock': 'Geschützte Notiz entsperrt',
  'protection.unlock.failed': 'Entsperren fehlgeschlagen',
  'protection.unlock.blocked': 'Entsperren gesperrt (zu viele Fehlversuche)',
  'ai.settings.update': 'KI-Einstellungen geändert',
  'ai.embeddings.rebuild': 'Index der ähnlichen Notizen neu aufgebaut',
  'ai.connection.create': 'KI-Verbindung angelegt',
  'ai.connection.update': 'KI-Verbindung geändert',
  'ai.connection.delete': 'KI-Verbindung gelöscht',
  'ai.connection.signin': 'Bei KI-Anbieter angemeldet',
  'ai.connection.signout': 'Bei KI-Anbieter abgemeldet',
  'ai.models.sync': 'Modelle abgeglichen',
  'ai.model.add': 'Modell hinzugefügt',
  'ai.model.update': 'Modell geändert',
  'ai.model.delete': 'Modell entfernt',
  'ai.workflow.add': 'Workflow hinzugefügt',
  'ai.workflow.delete': 'Workflow entfernt',
  'ai.skill.create': 'Skill angelegt',
  'ai.skill.update': 'Skill geändert',
  'ai.skill.delete': 'Skill gelöscht',
  'ai.skill.import': 'Skills importiert',
  'ai.mcp.create': 'MCP-Server angelegt',
  'ai.mcp.update': 'MCP-Server geändert',
  'ai.mcp.delete': 'MCP-Server gelöscht',
  'ai.mcp.import': 'MCP-Server importiert',
  // 2.25 (E7, used by package B): AI folders and chats shared, shares taken back.
  'ai.folder.share': 'KI-Ordner geteilt',
  'ai.folder.unshare': 'Freigabe eines KI-Ordners entzogen',
  'ai.chat.share': 'Chat geteilt',
  'ai.chat.unshare': 'Freigabe eines Chats entzogen',
  // 2.22: scheduled tasks.
  'ai.schedule.create': 'Geplante Aufgabe angelegt',
  'ai.schedule.update': 'Werkzeuge einer geplanten Aufgabe geändert',
  'ai.schedule.allow': 'Werkzeug für eine geplante Aufgabe erlaubt',
  // 2.25 (E7): the admin pauses, resumes or stops a task of another user.
  'ai.schedule.admin.pause': 'Aufgabe vom Admin pausiert',
  'ai.schedule.admin.resume': 'Aufgabe vom Admin fortgesetzt',
  'ai.schedule.admin.stop': 'Lauf vom Admin gestoppt',
  'ai.image.save': 'Bild gespeichert',
  'ai.file.save': 'KI-Datei in Vault gespeichert',
  // 2.19 (K10): chats from a ChatGPT / Claude.ai export.
  'ai.import': 'Chats importiert',
  'ai.live.model': 'Sprachmodell geladen',
  'ai.live.turnModel': 'Sprachmodell geladen',
  'ai.claudecode.install': 'Claude Code installiert',
  'ai.claudecode.uninstall': 'Claude Code entfernt',
  // 2.32 (G): the Antigravity CLI of the Gemini plan.
  'ai.antigravity.install': 'Antigravity CLI installiert',
  'ai.antigravity.uninstall': 'Antigravity CLI entfernt',
};

/** One entry of the audit log as the admin route returns it. */
export interface AuditEntryDTO {
  id: number;
  /** ISO time (UTC). */
  at: string;
  userId: string | null;
  /** null: done by the server ("System") or the user is gone. */
  username: string | null;
  displayName: string | null;
  action: string;
  area: AuditArea;
  target: string | null;
  /** A readable name of the target (vault, user, group, task …) when the server knows it; else null. */
  targetName: string | null;
  details: unknown;
}

/** Filters of the audit log (query of GET /admin/audit and /admin/audit.csv). */
export interface AuditFilter {
  area?: AuditArea;
  /** A user id, or 'system' for entries without a user. */
  user?: string;
  /** ISO times; `from` inclusive, `to` exclusive. */
  from?: string;
  to?: string;
  /** Text in the action (code or name), target or details. */
  q?: string;
}

/** Retention of the audit log (2.25): days of the setting, capped by AUDIT_RETENTION_DAYS when that is set; 0 = unlimited. */
export function effectiveAuditDays(setting: number, envDays: number | null): number {
  if (envDays === null || envDays <= 0) return Math.max(0, setting);
  if (setting <= 0) return envDays;
  return Math.min(setting, envDays);
}

/* ---------------- scheduled tasks of all users (2.25, E7, P1-11) ---------------- */

/** State of a task in the admin overview. */
export type AdminScheduleStatus = 'running' | 'active' | 'paused' | 'admin-paused' | 'error' | 'attention';

export interface AdminScheduleDTO {
  id: string;
  name: string;
  owner: { id: string; username: string; displayName: string };
  /** Where its runs reach and what starts them (no prompt, no contents). */
  scope: AiScheduleScope;
  trigger: AiScheduleTrigger;
  /** Names of the vaults named by scope and trigger (id → name). */
  vaults: Record<string, string>;
  enabled: boolean;
  /** Paused by an admin (the owner cannot switch it on again). */
  adminPaused: { at: string; by: string | null } | null;
  running: { runId: string; startedAt: string } | null;
  status: AdminScheduleStatus;
  nextRunAt: string | null;
  lastRun: { startedAt: string; finishedAt: string | null; status: string; error: string | null } | null;
  /** Runs that wait for the owner (a tool was turned down). */
  attention: number;
  createdBy: 'user' | 'ai';
}

export interface AdminScheduleRunDTO {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  trigger: 'time' | 'manual' | 'note' | 'due';
  status: string;
  error: string | null;
  needsAttention: boolean;
  /** Only for the owner's own tasks (the admin never opens another user's chat). */
  chatId: string | null;
}
