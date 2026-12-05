import { AI_SCHEDULE_SCOPE_ALL, type AdminScheduleDTO, type AdminScheduleRunDTO, type AdminScheduleStatus, type AiScheduleScope, type AiScheduleTrigger, type UserDTO } from '@vault/shared';
import { now, type Database } from '../../db.js';
import { HttpError, notFound } from '../../errors.js';
import type { UserService } from '../users.js';
import { parseJson } from './ai-util.js';
import type { Scheduler } from './scheduler.js';

/**
 * Administration → Protokoll → Geplante Aufgaben (2.25, E7, P1-11): every user's tasks with their state, the last runs
 * (no prompt, no contents, no chats of others), pausing by the admin (a state of its own, `ai_schedule_admin_pause`, the
 * owner cannot lift it) and stopping a run going on.
 */

export type AdminScheduleFilter = 'all' | 'active' | 'paused' | 'problems';
export const ADMIN_STOP_TEXT = 'Vom Admin gestoppt';
/** Most tasks in the overview (all users together). */
const LIST_MAX = 2000;

type ListRow = {
  id: string;
  name: string;
  user_id: string;
  trigger_json: string;
  enabled: number;
  created_by: 'user' | 'ai';
  next_run_at: string | null;
  scope_json: string | null;
  username: string;
  display_name: string;
  paused_at: string | null;
  paused_by_name: string | null;
  attention: number;
  run_started: string | null;
  run_finished: string | null;
  run_status: string | null;
  run_error: string | null;
};

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function matchesFilter(status: AdminScheduleStatus, f: AdminScheduleFilter): boolean {
  if (f === 'active') return status === 'active' || status === 'running';
  if (f === 'paused') return status === 'paused' || status === 'admin-paused';
  if (f === 'problems') return status === 'error' || status === 'attention';
  return true;
}

export class ScheduleAdmin {
  constructor(
    private deps: { db: Database; scheduler: Scheduler; users: UserService },
  ) {}

  /** The overview: one query for tasks, owners, last run, open "braucht dich" and admin pause (no N+1). */
  list(o: { filter?: AdminScheduleFilter; q?: string } = {}): { schedules: AdminScheduleDTO[]; counts: Record<AdminScheduleFilter, number> } {
    const { db, scheduler } = this.deps;
    const params: unknown[] = [];
    let where = '';
    const q = o.q?.trim().slice(0, 200);
    if (q) {
      const like = `%${likeEscape(q)}%`;
      where = "WHERE s.name LIKE ? ESCAPE '\\' OR u.username LIKE ? ESCAPE '\\' OR u.display_name LIKE ? ESCAPE '\\'";
      params.push(like, like, like);
    }
    const rows = db.all<ListRow>(
      `SELECT s.id, s.name, s.user_id, s.trigger_json, s.enabled, s.created_by, s.next_run_at, e.scope_json,
              u.username, u.display_name, p.paused_at, pb.display_name AS paused_by_name,
              (SELECT COUNT(*) FROM ai_schedule_runs a WHERE a.schedule_id = s.id AND a.needs_attention = 1) AS attention,
              r.started_at AS run_started, r.finished_at AS run_finished, r.status AS run_status, r.error AS run_error
       FROM ai_schedules s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN ai_schedule_extras e ON e.schedule_id = s.id
       LEFT JOIN ai_schedule_admin_pause p ON p.schedule_id = s.id
       LEFT JOIN users pb ON pb.id = p.paused_by
       LEFT JOIN ai_schedule_runs r ON r.id = (SELECT id FROM ai_schedule_runs x WHERE x.schedule_id = s.id ORDER BY x.started_at DESC, x.rowid DESC LIMIT 1)
       ${where}
       ORDER BY u.display_name COLLATE NOCASE, s.name COLLATE NOCASE
       LIMIT ${LIST_MAX}`,
      ...params,
    );
    // Vault names of triggers and scopes in one query.
    const parsed = rows.map((r) => ({ r, trigger: parseJson<AiScheduleTrigger>(r.trigger_json, { kind: 'time', repeat: 'once', tz: '' } as AiScheduleTrigger), scope: parseJson<AiScheduleScope>(r.scope_json, AI_SCHEDULE_SCOPE_ALL) }));
    const vaultIds = [...new Set(parsed.flatMap(({ trigger, scope }) => [trigger.kind !== 'time' ? trigger.vaultId : '', scope.kind !== 'all' ? scope.vaultId : ''].filter(Boolean)))];
    const vaultNames = new Map<string, string>();
    for (let i = 0; i < vaultIds.length; i += 500) {
      const part = vaultIds.slice(i, i + 500);
      for (const v of db.all<{ id: string; name: string }>(`SELECT id, name FROM vaults WHERE id IN (${part.map(() => '?').join(', ')})`, ...part)) vaultNames.set(v.id, v.name);
    }
    const all = parsed.map(({ r, trigger, scope }): AdminScheduleDTO => {
      const live = scheduler.liveRun(r.id);
      const status: AdminScheduleStatus = live ? 'running' : r.paused_at ? 'admin-paused' : !r.enabled ? 'paused' : r.attention > 0 ? 'attention' : r.run_status === 'error' ? 'error' : 'active';
      const vaults: Record<string, string> = {};
      for (const id of [trigger.kind !== 'time' ? trigger.vaultId : '', scope.kind !== 'all' ? scope.vaultId : '']) if (id && vaultNames.has(id)) vaults[id] = vaultNames.get(id)!;
      return {
        id: r.id,
        name: r.name,
        owner: { id: r.user_id, username: r.username, displayName: r.display_name },
        scope,
        trigger,
        vaults,
        enabled: !!r.enabled,
        adminPaused: r.paused_at ? { at: r.paused_at, by: r.paused_by_name } : null,
        running: live ? { runId: live.runId, startedAt: r.run_started ?? now() } : null,
        status,
        nextRunAt: r.next_run_at,
        lastRun: r.run_started ? { startedAt: r.run_started, finishedAt: r.run_finished, status: r.run_status ?? 'done', error: r.run_error } : null,
        attention: r.attention,
        createdBy: r.created_by,
      };
    });
    const counts: Record<AdminScheduleFilter, number> = { all: all.length, active: 0, paused: 0, problems: 0 };
    for (const s of all) for (const f of ['active', 'paused', 'problems'] as const) if (matchesFilter(s.status, f)) counts[f]++;
    const filter = o.filter ?? 'all';
    return { schedules: all.filter((s) => matchesFilter(s.status, filter)), counts };
  }

  private task(id: string): { id: string; name: string; user_id: string; enabled: number } {
    const r = this.deps.db.get<{ id: string; name: string; user_id: string; enabled: number }>('SELECT id, name, user_id, enabled FROM ai_schedules WHERE id = ?', id);
    if (!r) throw notFound('Aufgabe nicht gefunden');
    return r;
  }

  /** The last runs of a task: time, trigger, duration, result. The chat only for the owner (the admin's own task). */
  runs(viewer: UserDTO, id: string, limit: number): { runs: AdminScheduleRunDTO[]; more: boolean } {
    const task = this.task(id);
    const n = Math.max(5, Math.min(Math.trunc(limit) || 5, 50));
    const rows = this.deps.db.all<{ id: string; chat_id: string | null; trigger_info_json: string; status: string; needs_attention: number; error: string | null; started_at: string; finished_at: string | null }>(
      'SELECT id, chat_id, trigger_info_json, status, needs_attention, error, started_at, finished_at FROM ai_schedule_runs WHERE schedule_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?',
      id,
      n + 1,
    );
    const own = viewer.id === task.user_id;
    return {
      runs: rows.slice(0, n).map((r) => ({
        id: r.id,
        startedAt: r.started_at,
        finishedAt: r.finished_at,
        trigger: parseJson<{ kind: AdminScheduleRunDTO['trigger'] }>(r.trigger_info_json, { kind: 'manual' }).kind ?? 'manual',
        status: r.status,
        error: r.error,
        needsAttention: !!r.needs_attention,
        chatId: own ? r.chat_id : null,
      })),
      more: rows.length > n,
    };
  }

  /** Pauses a task for its owner: switched off and marked; a run going on ends after its current turn. */
  pause(admin: UserDTO, id: string): { task: { id: string; name: string; ownerId: string }; changed: boolean } {
    const { db } = this.deps;
    const t = this.task(id);
    const changed = db.transaction(() => {
      if (db.get('SELECT 1 FROM ai_schedule_admin_pause WHERE schedule_id = ?', id)) return false;
      db.run('INSERT INTO ai_schedule_admin_pause (schedule_id, paused_by, paused_at, was_enabled) VALUES (?, ?, ?, ?)', id, admin.id, now(), t.enabled);
      db.run('UPDATE ai_schedules SET enabled = 0, next_run_at = NULL, updated_at = ? WHERE id = ?', now(), id);
      return true;
    });
    return { task: { id, name: t.name, ownerId: t.user_id }, changed };
  }

  /**
   * Lifts the admin pause. A task that was on before is switched on again the owner's way (next run from now, due dates
   * from now); one that cannot run any more (a single time in the past) stays off – the owner switches it on with a new
   * time. `enabled`: whether it runs again.
   */
  resume(admin: UserDTO, id: string): { task: { id: string; name: string; ownerId: string }; changed: boolean; enabled: boolean; note?: string } {
    const { db, scheduler, users } = this.deps;
    const t = this.task(id);
    const p = db.get<{ was_enabled: number }>('SELECT was_enabled FROM ai_schedule_admin_pause WHERE schedule_id = ?', id);
    const info = { id, name: t.name, ownerId: t.user_id };
    if (!p) return { task: info, changed: false, enabled: !!t.enabled };
    db.run('DELETE FROM ai_schedule_admin_pause WHERE schedule_id = ?', id);
    if (!p.was_enabled) return { task: info, changed: true, enabled: false };
    const owner = users.get(t.user_id);
    if (!owner) return { task: info, changed: true, enabled: false };
    try {
      scheduler.update(owner, id, { enabled: true }, { byAdmin: true });
      return { task: info, changed: true, enabled: true };
    } catch (e) {
      // E.g. "Der Zeitpunkt liegt in der Vergangenheit": the pause is gone, the task stays off.
      void admin;
      return { task: info, changed: true, enabled: false, note: e instanceof HttpError ? e.message : String(e) };
    }
  }

  /** Stops the run going on (it ends as 'error' „Vom Admin gestoppt“); 404 when none runs. */
  stop(id: string): { task: { id: string; name: string; ownerId: string }; runId: string } {
    const t = this.task(id);
    const live = this.deps.scheduler.liveRun(id);
    if (!live || !this.deps.scheduler.stopByAdmin(id, ADMIN_STOP_TEXT)) throw notFound('Kein laufender Lauf');
    return { task: { id, name: t.name, ownerId: t.user_id }, runId: live.runId };
  }
}
