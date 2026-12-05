import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { aiLibraryFolderCreateSchema, aiLibraryFolderPatchSchema, aiLibraryIdsSchema, aiLibraryMoveSchema, aiLibraryQuerySchema, aiLibraryRenameSchema } from '@vault/shared';
import { createLibraryFolder, deleteLibraryFolder, libraryFolders, moveLibraryFiles, updateLibraryFolder } from '../services/ai/library-folders.js';
import { parse, requireCan, type Services } from '../app.js';
import { badRequest, forbidden } from '../errors.js';
import { AiFiles } from '../services/ai/file-store.js';
import { AiLibrary } from '../services/ai/library.js';

type IdParams = { Params: { id: string } };

/**
 * Ask AI, 2.23: the file library (page "Dateien"). Owner only: someone else's file is unknown (404) or skipped.
 * Downloads, previews and saving into a vault use the routes of /ai/files.
 */
export async function aiLibraryRoutes(api: FastifyInstance, s: Services) {
  const { ai } = s;
  const files = new AiFiles({ db: s.db, dir: path.join(s.config.dataDir, 'ai-files'), settings: () => ai.settings(), codeUsable: () => ai.codeUsable(), libraryGrew: (u) => ai.quotaUsed(u, 'files') });
  const library = new AiLibrary({ db: s.db, files });

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  api.get('/ai/library', async (req) => {
    const user = requireAi(req);
    return library.list(user.id, parse(aiLibraryQuerySchema, req.query));
  });

  api.get('/ai/library/usage', async (req) => ({ usage: library.usage(requireAi(req).id) }));

  /* ---------------- folders (2.32, D): own only; someone else's id is unknown (404) ---------------- */

  api.get('/ai/library/folders', async (req) => ({ folders: libraryFolders(s.db, requireAi(req).id) }));

  api.post('/ai/library/folders', async (req) => {
    const user = requireAi(req);
    const input = parse(aiLibraryFolderCreateSchema, req.body);
    return { folder: createLibraryFolder(s.db, user.id, input.name, input.parentId ?? null) };
  });

  api.patch<IdParams>('/ai/library/folders/:id', async (req) => {
    const user = requireAi(req);
    return { folder: updateLibraryFolder(s.db, user.id, req.params.id, parse(aiLibraryFolderPatchSchema, req.body)) };
  });

  // Its files and subfolders go one level up; nothing is deleted with it.
  api.delete<IdParams>('/ai/library/folders/:id', async (req) => {
    deleteLibraryFolder(s.db, requireAi(req).id, req.params.id);
    return { ok: true };
  });

  api.post('/ai/library/move', async (req) => {
    const user = requireAi(req);
    const input = parse(aiLibraryMoveSchema, req.body);
    return { moved: moveLibraryFiles(s.db, user.id, input.ids, input.folderId) };
  });

  // The chats and folders a deletion would take the files out of (the confirmation names them).
  api.post('/ai/library/uses', async (req) => {
    const user = requireAi(req);
    return library.uses(user.id, parse(aiLibraryIdsSchema, req.body).ids);
  });

  api.get<{ Querystring: { ids?: string } }>('/ai/library/zip', async (req, reply) => {
    const user = requireAi(req);
    const { ids } = parse(aiLibraryIdsSchema, { ids: String(req.query.ids ?? '').split(',').filter(Boolean) });
    // Streamed (F1-04); limits and the owner check come before the first byte.
    const zip = library.zip(user.id, ids);
    reply.header('Content-Disposition', `attachment; filename="Dateien.zip"`);
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Cache-Control', 'private, no-store');
    return reply.type('application/zip').send(zip);
  });

  // "Hochladen" on the page: straight into the library, without a chat.
  api.post<{ Querystring: { name?: string } }>('/ai/library/files', { bodyLimit: 101 * 1024 * 1024 }, async (req) => {
    const user = requireAi(req);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    const file = await ai.upload(user, String(req.query.name ?? 'Datei'), req.body, { library: true });
    return { file: library.get(user.id, file.id) };
  });

  api.patch<IdParams>('/ai/library/:id', async (req) => {
    const user = requireAi(req);
    return { file: library.rename(user.id, req.params.id, parse(aiLibraryRenameSchema, req.body).name) };
  });

  // Deletes files everywhere: from every message that carries them, folders' knowledge, the pictures, the disk.
  api.delete('/ai/library', async (req) => {
    const user = requireAi(req);
    const { ids } = parse(aiLibraryIdsSchema, req.body);
    const deleted = files.deleteEverywhere(user.id, ids, { onlyLibrary: true });
    // Many files are removed from the disk in the background (F1-09); the answer waits for them without blocking.
    await files.settled();
    return { deleted };
  });
}
