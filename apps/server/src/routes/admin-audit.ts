import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { effectiveAuditDays, NOTIFY_TEXTS } from '@vault/shared';
import { requireCan, type Services } from '../app.js';
import { auditCsvStream, auditFilterOf, loginFailuresOf, queryAudit } from '../services/audit-log.js';
import { ScheduleAdmin, type AdminScheduleFilter } from '../services/ai/schedule-admin.js';

type IdParams = { Params: { id: string } };
type Query = { Querystring: Record<string, string | undefined> };

/**
 * Administration → Protokoll (2.25, E7), admins only: the audit log with filters, paging and CSV, and the overview of
 * every user's scheduled tasks with pause, resume and stop (each an audit entry; the owner's views refresh live).
 */
export async function adminAuditRoutes(api: FastifyInstance, s: Services) {
  const { users, db, config } = s;
  const tasks = new ScheduleAdmin({ db, scheduler: s.scheduler, users });

  /*
   * Compatible with 2.24: `?limit=` alone gives the newest entries (1…1000). New: `before` (id, "Ältere laden"), `area`,
   * `user` (id or 'system'), `from`/`to` (ISO), `q`; the answer carries `next` (cursor) besides `entries`.
   */
  api.get<Query>('/admin/audit', async (req) => {
    requireCan(req, 'admin.settings');
    // Failed sign-ins whose minute is over are in the list (not only after the timer).
    loginFailuresOf(users).flush();
    const q = req.query;
    // 1…1000 (A1-13: a negative limit meant "everything" to SQLite).
    const limit = Math.max(1, Math.min(Math.trunc(Number(q.limit ?? 200)) || 200, 1000));
    const before = q.before !== undefined && /^\d{1,15}$/.test(q.before) ? Number(q.before) : undefined;
    return queryAudit(db, auditFilterOf(q), { before, limit });
  });

  // Everything the filters match as CSV, streamed page by page (at most AUDIT_CSV_MAX rows).
  api.get<Query>('/admin/audit.csv', async (req, reply) => {
    const me = requireCan(req, 'admin.settings');
    loginFailuresOf(users).flush();
    const filter = auditFilterOf(req.query);
    users.audit(me.id, 'audit.export', undefined, filter);
    const day = new Date().toISOString().slice(0, 10);
    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="protokoll-${day}.csv"`);
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    // Async: the event loop runs between two pages of 1000 rows (R3-P04).
    return reply.send(Readable.from(auditCsvStream(db, filter)));
  });

  // People of the user filter (also those without `user.manage` rights of the admin's account).
  api.get('/admin/audit/users', async (req) => {
    requireCan(req, 'admin.settings');
    return { users: db.all<{ id: string; username: string; displayName: string }>('SELECT id, username, display_name AS displayName FROM users ORDER BY display_name COLLATE NOCASE') };
  });

  // Retention: the setting (Admin › Server), the cap from AUDIT_RETENTION_DAYS and what applies.
  api.get('/admin/audit/retention', async (req) => {
    requireCan(req, 'admin.settings');
    const setting = users.getSettings().auditRetentionDays;
    return { setting, envDays: config.auditRetentionDays, maxRows: config.auditMaxRows, effectiveDays: effectiveAuditDays(setting, config.auditRetentionDays) };
  });

  /* ---------------- scheduled tasks of all users (P1-11) ---------------- */

  api.get<Query>('/admin/ai/schedules', async (req) => {
    requireCan(req, 'admin.settings');
    const f = req.query.filter;
    const filter: AdminScheduleFilter = f === 'active' || f === 'paused' || f === 'problems' ? f : 'all';
    return { ...tasks.list({ filter, q: req.query.q }), enabled: s.scheduler.enabled() };
  });

  api.get<IdParams & Query>('/admin/ai/schedules/:id/runs', async (req) => {
    const me = requireCan(req, 'admin.settings');
    return tasks.runs(me, req.params.id, Number(req.query.limit ?? 5));
  });

  api.post<IdParams>('/admin/ai/schedules/:id/pause', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { task, changed } = tasks.pause(me, req.params.id);
    if (changed) {
      users.audit(me.id, 'ai.schedule.admin.pause', task.id, { name: task.name, owner: users.get(task.ownerId)?.username ?? null });
      s.ai.events.scheduleChanged(task.ownerId, task.id);
      // 2.32 (E): the owner hears of it (not when the admin paused their own task).
      if (task.ownerId !== me.id) s.notify.notify(task.ownerId, 'schedule.paused', { title: NOTIFY_TEXTS.schedulePaused, params: { name: task.name.slice(0, 120) }, link: `#/ai/aufgaben/${task.id}` });
    }
    return { ok: true, changed };
  });

  api.post<IdParams>('/admin/ai/schedules/:id/resume', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { task, changed, enabled, note } = tasks.resume(me, req.params.id);
    if (changed) {
      users.audit(me.id, 'ai.schedule.admin.resume', task.id, { name: task.name, owner: users.get(task.ownerId)?.username ?? null, enabled, ...(note ? { note } : {}) });
      s.ai.events.scheduleChanged(task.ownerId, task.id);
    }
    return { ok: true, changed, enabled, ...(note ? { note } : {}) };
  });

  // "Lauf stoppen?": the run going on ends; with `pause` the task is paused right after.
  api.post<IdParams & { Body: { pause?: unknown } | null }>('/admin/ai/schedules/:id/stop', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { task, runId } = tasks.stop(req.params.id);
    const paused = req.body?.pause === true ? tasks.pause(me, req.params.id).changed : false;
    users.audit(me.id, 'ai.schedule.admin.stop', task.id, { name: task.name, owner: users.get(task.ownerId)?.username ?? null, runId, pausedAfter: paused });
    if (paused) users.audit(me.id, 'ai.schedule.admin.pause', task.id, { name: task.name, owner: users.get(task.ownerId)?.username ?? null });
    if (paused && task.ownerId !== me.id) s.notify.notify(task.ownerId, 'schedule.paused', { title: NOTIFY_TEXTS.schedulePaused, params: { name: task.name.slice(0, 120) }, link: `#/ai/aufgaben/${task.id}` });
    s.ai.events.scheduleChanged(task.ownerId, task.id);
    return { ok: true, runId, paused };
  });
}
