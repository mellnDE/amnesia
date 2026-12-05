import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { assertPathAccess, parse, vaultAccess, type Services } from '../app.js';
import { notFound } from '../errors.js';
import type { TrashRecord } from '../services/trash.js';

type VaultParams = { Params: { id: string } };

const fold = (p: string) => p.normalize('NFC').toLowerCase();

/**
 * Whether this session may see and restore a trash entry (Q-24). Never when a read protection went with the
 * entry (it would come back unprotected). Read protections above it must still exist, still cover the old path and
 * be unlocked – the entry comes back below them; and no read protection over the path may be locked now.
 */
export function trashVisible(s: Services, req: FastifyRequest, vaultId: string, r: TrashRecord): boolean {
  if (r.sealed) return false;
  const sessionId = req.auth?.sessionId ?? null;
  const prots = s.protections.list(vaultId, sessionId);
  for (const id of r.guards) {
    const p = prots.find((x) => x.id === id);
    if (!p || !p.lockRead || !p.isFolder || !p.unlocked || !fold(r.path).startsWith(fold(p.path) + '/')) return false;
  }
  return !s.protections.isLocked(vaultId, sessionId, r.path, 'read');
}

/** The vault trash: list entries deleted through the app and put them back (2.18.2, Q-24). */
export async function trashRoutes(api: FastifyInstance, s: Services) {
  const { workspace, users } = s;

  api.get<VaultParams>('/vaults/:id/trash', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const items = (await workspace.trashItems(req.params.id)).filter((r) => trashVisible(s, req, req.params.id, r));
    return { items: items.map((r) => ({ name: r.name, path: r.path, type: r.type, deletedAt: r.deletedAt, by: r.by, files: r.files, versionIds: r.versionIds })) };
  });

  api.post<VaultParams>('/vaults/:id/trash/restore', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.write');
    const { name } = parse(z.object({ name: z.string().min(1).max(255) }), req.body);
    const path = await workspace.restoreFromTrash(req.params.id, name, (r) => {
      // Hidden entries look like missing ones.
      if (!trashVisible(s, req, req.params.id, r)) throw notFound('Nicht im Papierkorb');
      assertPathAccess(s, req, req.params.id, r.path, 'write');
    });
    users.audit(user.id, 'file.restore', req.params.id, { trash: name, path });
    return { ok: true, path };
  });
}
