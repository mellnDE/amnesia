import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { requireCan, type Services } from '../app.js';
import { forbidden, notFound } from '../errors.js';
import { FilePreviews } from '../services/ai/file-preview.js';
import { AiFiles } from '../services/ai/file-store.js';
import { FileThumbs } from '../services/ai/file-thumb.js';

type IdParams = { Params: { id: string } };

/**
 * Ask AI, 2.23: previews of chat files (uploads, files made by tools, the workspace of code runs) as JSON. Owner only
 * (someone else's file or chat: 404, through the same lookups as the downloads) – since 2.25 (Paket B) also readers of
 * a shared chat, for the files its messages show (attachments, shown workspace files).
 */
export async function aiPreviewRoutes(api: FastifyInstance, s: Services) {
  const { ai } = s;
  const dir = path.join(s.config.dataDir, 'ai-files');
  // Cache files written here count to the user's space (F1-08, ai_file_derived).
  const files = new AiFiles({ db: s.db, dir, settings: () => ai.settings(), codeUsable: () => ai.codeUsable(), libraryGrew: (u) => ai.quotaUsed(u, 'files') });
  const previews = new FilePreviews(dir, (id) => files.noteDerived(id));
  const thumbs = new FileThumbs(dir, previews, undefined, (id) => files.noteDerived(id));

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  api.get<IdParams>('/ai/files/:id/preview', async (req, reply) => {
    const user = requireAi(req);
    // A file attached in a chat shared with the caller is read as its owner's (2.25, Paket B); anything else 404.
    const owner = ai.fileReader(user, req.params.id) ?? user.id;
    // Owner check without the bytes; they are read only when nothing is cached (F1-10).
    files.fileMeta(owner, req.params.id);
    reply.header('Cache-Control', 'private, no-store');
    return {
      preview: await previews.forFile(req.params.id, () => {
        const f = ai.fileData(owner, req.params.id);
        return { data: f.data, name: f.name, mime: f.mime, kind: f.kind };
      }),
    };
  });

  // A page in miniature for the tiles of the library (2.23): WebP, made once and cached; 404 when there is none
  // (pictures, unsupported types, unreadable files) – the web shows the type icon then.
  api.get<IdParams>('/ai/files/:id/thumb', async (req, reply) => {
    const user = requireAi(req);
    const owner = ai.fileReader(user, req.params.id) ?? user.id;
    const meta = files.fileMeta(owner, req.params.id);
    const webp = await thumbs.forFile(req.params.id, meta, () => {
      const f = ai.fileData(owner, req.params.id);
      return { data: f.data, name: f.name, mime: f.mime, kind: f.kind };
    });
    if (!webp) throw notFound('Keine Vorschau');
    // Revalidated (F1-17): a rename makes a new thumbnail, the browser must not keep the old one for a day.
    reply.header('Cache-Control', 'private, no-cache');
    let etag = '';
    try {
      const st = fs.statSync(path.join(dir, `${req.params.id}.thumb.webp`));
      etag = `"t${Math.round(st.mtimeMs).toString(36)}-${st.size.toString(36)}"`;
    } catch {
      // not cached (written failed): no validator
    }
    if (etag) {
      reply.header('ETag', etag);
      if (req.headers['if-none-match'] === etag) return reply.code(304).send();
    }
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.type('image/webp').send(webp);
  });

  api.get<IdParams & { Querystring: { path?: string } }>('/ai/chats/:id/workspace/preview', async (req, reply) => {
    const user = requireAi(req);
    const rel = String(req.query.path ?? '');
    const f = ai.workspaceFile(user.id, req.params.id, rel);
    reply.header('Cache-Control', 'private, no-store');
    return { preview: await previews.forWorkspace(req.params.id, rel, { data: f.data, name: f.name }) };
  });
}
