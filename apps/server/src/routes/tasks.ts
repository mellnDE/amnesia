import type { FastifyInstance } from 'fastify';
import type { TaskSort, TaskStatusFilter } from '@vault/shared';
import { vaultAccess, type Services } from '../app.js';
import { queryTasks } from '../services/tasks.js';

/**
 * Task overview (2.19, U-T): the tasks of all notes from the index. Read-locked notes are left out (their tasks appear
 * after unlocking). Ticking a task goes through the note's realtime document like any edit (client), not through here.
 */
export async function taskRoutes(api: FastifyInstance, s: Services) {
  const { workspace, protections, db, indexer } = s;

  api.get<{ Params: { id: string }; Querystring: { status?: string; sort?: string; q?: string; limit?: string } }>('/vaults/:id/tasks', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    // The tree (and with it the first index) of a vault not opened since the start.
    await workspace.tree(req.params.id);
    const status: TaskStatusFilter = req.query.status === 'done' || req.query.status === 'all' ? req.query.status : 'open';
    const sort: TaskSort = req.query.sort === 'due' ? 'due' : 'note';
    const limit = Number(req.query.limit) || undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 500) : undefined;
    const hidden = protections.lockChecker(req.params.id, req.auth?.sessionId ?? null, 'read');
    return queryTasks(db, req.params.id, { status, sort, q, limit }, hidden, { owner: indexer, version: indexer.version(req.params.id) });
  });
}
