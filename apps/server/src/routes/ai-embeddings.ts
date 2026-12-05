import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can, isMarkdown, SIMILAR_NOTES_MAX, type EmbeddingStatusDTO, type SimilarNotesDTO } from '@vault/shared';
import { parse, requireCan, vaultAccess, type Services } from '../app.js';
import { badRequest, notFound } from '../errors.js';
import { embeddingModels } from '../services/ai/embeddings.js';

/**
 * Similar notes over embeddings (2.19, K4): the panel's list for a note (vault readers; nothing goes to a model – only
 * stored vectors are compared) and the admin's view of the index (progress, rebuild, pause, embedding models).
 */
export async function aiEmbeddingRoutes(api: FastifyInstance, s: Services) {
  const { ai, indexer, protections, users, fsx } = s;
  const service = () => {
    if (!ai.embeddings) throw notFound('Ähnliche Notizen sind nicht verfügbar');
    return ai.embeddings;
  };

  api.get<{ Params: { id: string }; Querystring: { path?: unknown; limit?: unknown } }>('/vaults/:id/similar', async (req): Promise<SimilarNotesDTO> => {
    const vaultId = req.params.id;
    vaultAccess(s, req, vaultId, 'vault.read');
    if (typeof req.query.path !== 'string' || !req.query.path) throw badRequest('Pfad fehlt');
    const [path] = fsx.resolve(vaultId, req.query.path);
    // An AI function (F1-15): users without Ask AI get nothing (like Ask AI switched off), not an error in the panel.
    if (!ai.settings().enabled || !isMarkdown(path) || !can(req.auth!.user, 'ai.use')) return { state: 'off', items: [] };
    // What this session may not read stays out – the note itself too.
    const hidden = protections.lockChecker(vaultId, req.auth?.sessionId ?? null, 'read');
    if (hidden(path)) return { state: 'protected', items: [] };
    const limit = Math.min(SIMILAR_NOTES_MAX, Math.max(1, Math.floor(Number(req.query.limit) || 10)));
    // Notes it links already are left out ("Verlinken" would add nothing).
    const exclude = new Set(indexer.outgoing(vaultId, path).filter((o) => o.resolved).map((o) => o.path));
    return service().similar(vaultId, path, { limit, hidden, exclude });
  });

  /** The index, plus what the page warns about (K6) and offers (the models for suggestions, whether each stays local, B-19). */
  const adminStatus = (): EmbeddingStatusDTO => ({ ...service().status(), embeddingLocal: ai.embeddingLocal(), ghostModels: ai.ghostChoices() });

  api.get('/admin/ai/embeddings', async (req) => {
    requireCan(req, 'admin.settings');
    return adminStatus();
  });

  api.post('/admin/ai/embeddings/rebuild', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { vaultId } = parse(z.object({ vaultId: z.string().min(1).max(64).optional() }), req.body ?? {});
    service().rebuild(vaultId);
    users.audit(me.id, 'ai.embeddings.rebuild', vaultId);
    return adminStatus();
  });

  api.post('/admin/ai/embeddings/pause', async (req) => {
    requireCan(req, 'admin.settings');
    const { paused } = parse(z.object({ paused: z.boolean() }), req.body);
    service().setPaused(paused);
    return adminStatus();
  });

  api.get<{ Querystring: { connectionId?: unknown } }>('/admin/ai/embeddings/models', async (req) => {
    requireCan(req, 'admin.settings');
    const id = typeof req.query.connectionId === 'string' ? req.query.connectionId.slice(0, 64) : '';
    if (!id) throw badRequest('Verbindung fehlt');
    return { models: await embeddingModels(await ai.connectionConfig(id)) };
  });
}
