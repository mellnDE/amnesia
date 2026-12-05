import type { FastifyInstance, FastifyRequest } from 'fastify';
import { bookmarkOpSchema, type BookmarkItem } from '@vault/shared';
import { parse, vaultAccess, type Services } from '../app.js';
import { bookmarkHidden } from '../services/bookmarks.js';

type VaultParams = { Params: { id: string } };

/**
 * Obsidian's bookmarks (`.obsidian/bookmarks.json`, 2.19). Like all hidden folders the file is reached only through
 * these routes (principle 6a): members read, `vault.write` changes. Bookmarks pointing into read-locked paths are left
 * out of every answer (and are never touched by a change of this user).
 */
export async function bookmarkRoutes(api: FastifyInstance, s: Services) {
  const { workspace, protections } = s;
  const hiddenFor = (req: FastifyRequest, vaultId: string) => bookmarkHidden(protections.lockChecker(vaultId, req.auth?.sessionId ?? null, 'read'));

  api.get<VaultParams>('/vaults/:id/bookmarks', async (req): Promise<{ items: BookmarkItem[]; broken: boolean; unreadable?: true }> => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return workspace.bookmarks.read(req.params.id, hiddenFor(req, req.params.id));
  });

  api.post<VaultParams>('/vaults/:id/bookmarks', async (req): Promise<{ items: BookmarkItem[] }> => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const op = parse(bookmarkOpSchema, req.body);
    return { items: await workspace.bookmarks.apply(req.params.id, op, hiddenFor(req, req.params.id)) };
  });
}
