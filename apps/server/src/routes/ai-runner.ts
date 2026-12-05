import type { FastifyInstance, FastifyRequest } from 'fastify';
import { aiGoalPatchSchema, aiGoalSetSchema, aiQueueAddSchema, aiQueueOrderSchema, aiQueuePatchSchema } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { forbidden } from '../errors.js';
import { stream } from './ai.js';

type IdParams = { Params: { id: string } };
type ItemParams = { Params: { id: string; itemId: string } };

/**
 * Ask AI, 2.22: the queue of a chat (questions written while an answer runs), interrupting an answer with a
 * correction, and goals (/goal). The work itself is done by `ChatRunner` (services/ai/chat-runner.ts).
 */
export async function aiRunnerRoutes(api: FastifyInstance, s: Services) {
  const { ai, runner, scheduler } = s;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  /* ---------------- queue ---------------- */

  api.get<IdParams>('/ai/chats/:id/queue', async (req) => ({ queue: runner.queue(requireAi(req).id, req.params.id) }));

  /** Queued – or sent at once when nothing runs in the chat (`sent` holds the new messages then). */
  api.post<IdParams>('/ai/chats/:id/queue', async (req) => runner.add(requireAi(req), req.params.id, parse(aiQueueAddSchema, req.body), req.auth?.sessionId ?? null));

  api.patch<ItemParams>('/ai/chats/:id/queue/:itemId', async (req) => ({ queue: runner.patchItem(requireAi(req).id, req.params.id, req.params.itemId, parse(aiQueuePatchSchema, req.body).content) }));

  api.delete<ItemParams>('/ai/chats/:id/queue/:itemId', async (req) => ({ queue: runner.removeItem(requireAi(req).id, req.params.id, req.params.itemId) }));

  api.put<IdParams>('/ai/chats/:id/queue/order', async (req) => ({ queue: runner.order(requireAi(req).id, req.params.id, parse(aiQueueOrderSchema, req.body).ids) }));

  api.post<IdParams>('/ai/chats/:id/queue/resume', async (req) => ({ queue: await runner.resume(requireAi(req), req.params.id) }));

  /* ---------------- goal ---------------- */

  /**
   * Tools a goal may allow beforehand (2.24, V9): the catalog of scheduled tasks – every built-in tool and MCP server
   * of the user that asks first, with the tools of the chosen skills.
   */
  api.get<{ Querystring: { skills?: string } }>('/ai/goal-tools', async (req) => {
    const user = requireAi(req);
    if (!ai.settings().automation.goals) throw forbidden('Ziele sind deaktiviert');
    const skills = (req.query.skills ?? '').split(',').filter(Boolean).slice(0, 20);
    return ai.scheduleToolCatalog(user, { all: true, skills });
  });

  // Keys allowed beforehand are checked like a task's (S-133): only the user's catalog, own MCP servers, readable vaults.
  api.put<IdParams>('/ai/chats/:id/goal', async (req) => {
    const user = requireAi(req);
    const input = parse(aiGoalSetSchema, req.body);
    if (input.allowedTools?.length) await scheduler.checkToolKeys(user, input.allowedTools);
    return { goal: await runner.setGoal(user, req.params.id, input) };
  });

  api.patch<IdParams>('/ai/chats/:id/goal', async (req) => {
    const user = requireAi(req);
    const patch = parse(aiGoalPatchSchema, req.body);
    if (patch.allowedTools?.length) await scheduler.checkToolKeys(user, patch.allowedTools, runner.goal(user.id, req.params.id)?.allowedTools ?? []);
    return { goal: await runner.patchGoal(user, req.params.id, patch) };
  });

  api.delete<IdParams>('/ai/chats/:id/goal', async (req) => {
    runner.clearGoal(requireAi(req).id, req.params.id);
    return { ok: true };
  });

  /* ---------------- interrupt ---------------- */

  /** Stops the answer and sends the correction as an answer to its partial text; streamed like a question. */
  api.post<IdParams>('/ai/messages/:id/interrupt', async (req, reply) => {
    const user = requireAi(req);
    const input = parse(aiQueueAddSchema, req.body);
    return stream(req, reply, await runner.interrupt(user, req.params.id, input, req.auth?.sessionId ?? null));
  });
}
