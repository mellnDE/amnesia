import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiImportStartSchema } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { badRequest, forbidden, HttpError } from '../errors.js';
import { ChatImporter } from '../services/ai/chat-import.js';

type IdParams = { Params: { id: string } };

/**
 * Import of chats from a ChatGPT or Claude.ai data export (2.19, K10): upload → preview with the chats found →
 * import of the chosen ones in the background (progress by polling). Users with "ai.use" while Ask AI is on.
 */
export async function aiImportRoutes(api: FastifyInstance, s: Services) {
  const { ai, users } = s;
  const importer = new ChatImporter({
    db: s.db,
    dir: path.join(s.config.dataDir, 'tmp', 'ai-import'),
    retentionDays: () => ai.settings().retentionDays,
    createFolder: (user, name) => ai.createFolder(user, name),
  });

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };
  // Uploads held in memory at once per user (Fastify reads the whole body before the handler): at most two.
  const uploading = new Map<string, number>();
  const UPLOADS_PER_USER = 2;
  const limitUploads = async (req: FastifyRequest, reply: FastifyReply) => {
    const id = req.auth?.user.id;
    if (!id) return;
    const n = uploading.get(id) ?? 0;
    if (n >= UPLOADS_PER_USER) throw new HttpError(429, 'busy', 'Gerade laufen schon Importe. Bitte gleich noch einmal versuchen.');
    uploading.set(id, n + 1);
    reply.raw.once('close', () => {
      const left = (uploading.get(id) ?? 1) - 1;
      if (left > 0) uploading.set(id, left);
      else uploading.delete(id);
    });
  };
  const perUser = (name: string, max: number) => ({ rateLimit: { max, timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest) => `${name}:${req.auth?.user.id ?? req.ip}` } });

  // The upload (ZIP of the export or conversations.json) as application/octet-stream, limited like a vault import.
  api.post<{ Querystring: { name?: unknown } }>('/ai/import/preview', { bodyLimit: s.config.import.maxUploadBytes, onRequest: limitUploads, config: perUser('ai-import', 10) }, async (req) => {
    const user = requireAi(req);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Erwarte die Exportdatei (application/octet-stream)');
    const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 200) : 'conversations.json';
    return { preview: await importer.preview(user, name, req.body) };
  });

  api.delete('/ai/import/preview', async (req) => {
    importer.discard(requireAi(req).id);
    return { ok: true };
  });

  api.post('/ai/import', { config: perUser('ai-import-start', 20) }, async (req) => {
    const user = requireAi(req);
    const input = parse(aiImportStartSchema, req.body);
    const job = importer.start(user, input);
    users.audit(user.id, 'ai.import', undefined, { chats: job.total, folder: job.folderId });
    return { job };
  });

  api.get<IdParams>('/ai/import/jobs/:id', async (req) => ({ job: importer.job(requireAi(req).id, req.params.id) }));
}
