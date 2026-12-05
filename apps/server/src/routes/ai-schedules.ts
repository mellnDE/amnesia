import type { FastifyInstance, FastifyRequest } from 'fastify';
import { aiScheduleAllowSchema, aiScheduleInputSchema, aiSchedulePatchSchema } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { forbidden } from '../errors.js';

type IdParams = { Params: { id: string } };
type RunParams = { Params: { id: string; runId: string } };

/**
 * Ask AI, 2.22: scheduled tasks of the user (owner only, else 404). Switched off by the admin (Ask AI or "Geplante
 * Aufgaben"): every route but the badge counter answers 403, the runs are skipped.
 */
export async function aiScheduleRoutes(api: FastifyInstance, s: Services) {
  const { ai, scheduler, users } = s;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };
  const requireSchedules = (req: FastifyRequest) => {
    const user = requireAi(req);
    if (!scheduler.enabled()) throw forbidden('Geplante Aufgaben sind abgeschaltet');
    return user;
  };

  // The sidebar's badge: runs that need the user (0 while the feature is off).
  api.get('/ai/schedules/attention', async (req) => {
    const user = requireCan(req, 'ai.use');
    return scheduler.enabled() ? { count: scheduler.attention(user), enabled: true } : { count: 0, enabled: false };
  });

  api.get('/ai/schedules', async (req) => ({ schedules: scheduler.list(requireSchedules(req)) }));

  // The editor's list "Ohne Nachfrage erlaubt": the user's tools that ask first in a chat (and those that run anyway).
  // 2.24 (tab "Zugriff"): `all=1` lists every built-in tool and MCP server of the user (the editor groups them by switch
  // and server), `skills=a,b` adds the tools of these skills (their scripts).
  api.get<{ Querystring: { all?: string; skills?: string } }>('/ai/schedules/tools', async (req) => {
    const skills = (req.query.skills ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10);
    return ai.scheduleToolCatalog(requireSchedules(req), { all: req.query.all === '1', skills });
  });

  api.post('/ai/schedules', async (req) => {
    const user = requireSchedules(req);
    const input = parse(aiScheduleInputSchema, req.body);
    // Only tools of the user's catalog or their grant keys (S-82).
    await scheduler.checkToolKeys(user, input.allowedTools);
    // The scope's folder or note exists (2.24).
    await scheduler.checkScopeExists(user, input.scope);
    const schedule = scheduler.create(user, input);
    users.audit(user.id, 'ai.schedule.create', schedule.id, { name: schedule.name, trigger: schedule.trigger.kind, allowedTools: schedule.allowedTools, scope: schedule.scope });
    return { schedule };
  });

  api.get<IdParams>('/ai/schedules/:id', async (req) => ({ schedule: scheduler.get(requireSchedules(req), req.params.id) }));

  api.patch<IdParams>('/ai/schedules/:id', async (req) => {
    const user = requireSchedules(req);
    const patch = parse(aiSchedulePatchSchema, req.body ?? {});
    const cur = scheduler.get(user, req.params.id);
    if (patch.allowedTools) await scheduler.checkToolKeys(user, patch.allowedTools, cur.allowedTools);
    if (patch.scope && JSON.stringify(patch.scope) !== JSON.stringify(cur.scope)) await scheduler.checkScopeExists(user, patch.scope);
    const schedule = scheduler.update(user, req.params.id, patch);
    if (patch.allowedTools || patch.scope || patch.tools || patch.mcp !== undefined || patch.skills) users.audit(user.id, 'ai.schedule.update', schedule.id, { allowedTools: schedule.allowedTools, scope: schedule.scope, tools: schedule.tools, mcp: schedule.mcp, skills: schedule.skills });
    return { schedule };
  });

  api.delete<IdParams>('/ai/schedules/:id', async (req) => {
    scheduler.remove(requireSchedules(req), req.params.id);
    return { ok: true };
  });

  // "Jetzt ausführen": 429 while the AI is busy for the user, 409 while the task runs.
  api.post<IdParams>('/ai/schedules/:id/run', async (req) => ({ run: await scheduler.runNow(requireSchedules(req), req.params.id) }));

  api.get<IdParams & { Querystring: { limit?: string } }>('/ai/schedules/:id/runs', async (req) => {
    const limit = Number(req.query.limit ?? 50);
    return { runs: scheduler.runs(requireSchedules(req), req.params.id, Number.isFinite(limit) ? limit : 50) };
  });

  api.post<RunParams>('/ai/schedules/:id/runs/:runId/seen', async (req) => {
    scheduler.seen(requireSchedules(req), req.params.id, req.params.runId);
    return { ok: true };
  });

  // "Lauf stoppen" (P1-01): the run going on ends as 'error' „Gestoppt“.
  api.post<RunParams>('/ai/schedules/:id/runs/:runId/stop', async (req) => {
    scheduler.stopRun(requireSchedules(req), req.params.id, req.params.runId);
    return { ok: true };
  });

  // Tools allowed afterwards ("Erlauben" at a call a run turned down).
  api.post<IdParams>('/ai/schedules/:id/allow', async (req) => {
    const user = requireSchedules(req);
    const { keys, runId } = parse(aiScheduleAllowSchema, req.body);
    await scheduler.checkToolKeys(user, keys, scheduler.get(user, req.params.id).allowedTools);
    const schedule = scheduler.allow(user, req.params.id, keys, runId);
    users.audit(user.id, 'ai.schedule.allow', schedule.id, { keys });
    return { schedule };
  });
}
