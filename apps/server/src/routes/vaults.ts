import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { can, createVaultSchema, importVaultQuerySchema, NOTIFY_TEXTS, setMemberSchema, updateVaultSchema, VAULT_ROLE_LABELS } from '@vault/shared';
import { parse, requireCan, requireUser, userRateKey, vaultAccess, type Services } from '../app.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { importArchive } from '../services/vault-import.js';

type VaultParams = { Params: { id: string } };

export async function vaultRoutes(api: FastifyInstance, s: Services) {
  const { vaults, users, workspace, fsx } = s;

  /** The user's vaults with their overview state. Archived vaults only with ?archive=1 (and an unlocked archive). */
  api.get<{ Querystring: { archive?: string } }>('/vaults', async (req) => {
    const user = requireUser(req);
    const archive = req.query.archive === '1';
    if (archive) s.overview.assertArchiveUnlocked(user.id, req.auth!.sessionId);
    return { vaults: s.overview.decorate(user.id, vaults.listForUser(user.id)).filter((v) => !!v.archived === archive) };
  });

  api.post('/vaults', async (req) => {
    const user = requireCan(req, 'vault.create');
    const input = parse(createVaultSchema, req.body);
    const vault = vaults.create(user.id, input.name, input.description);
    await fsx.createVaultDir(vault.id);
    users.audit(user.id, 'vault.create', vault.id, { name: vault.name });
    return { vault };
  });

  /** New vault from an uploaded archive (zip, 7z, rar, tar, …). Same permission as creating a vault. */
  api.post<{ Querystring: { name?: string; description?: string; fileName?: string } }>(
    '/vaults/import',
    { bodyLimit: s.config.import.maxUploadBytes, config: { rateLimit: { max: s.config.import.perTenMinutes, timeWindow: '10 minutes', keyGenerator: userRateKey('vault-import') } } },
    async (req) => {
      const user = requireCan(req, 'vault.create');
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw badRequest('Erwarte eine Archivdatei (application/octet-stream)');
      const q = parse(importVaultQuerySchema, req.query);
      const result = await importArchive(s, user.id, req.body, q);
      users.audit(user.id, 'vault.import', result.vault.id, { name: result.vault.name, files: result.files, notes: result.notes, archive: q.fileName });
      return result;
    },
  );

  api.get<VaultParams>('/vaults/:id', async (req) => {
    const { user, role } = vaultAccess(s, req, req.params.id, 'vault.read');
    const vault = vaults.get(req.params.id, role ?? 'owner')!;
    s.overview.touchOpened(user.id, req.params.id);
    return {
      vault,
      permissions: {
        write: can(user, 'vault.write', { role }),
        settings: can(user, 'vault.settings', { role }),
        share: can(user, 'vault.share', { role }),
        delete: can(user, 'vault.delete', { role }),
      },
    };
  });

  api.patch<VaultParams>('/vaults/:id', async (req) => {
    const input = parse(updateVaultSchema, req.body);
    // Name/description: rename permission; reading mode default is a vault setting.
    if (input.readModeDefault !== undefined || input.icon !== undefined || input.hideFromSearch !== undefined) vaultAccess(s, req, req.params.id, 'vault.settings');
    const { user } = vaultAccess(s, req, req.params.id, input.name !== undefined || input.description !== undefined ? 'vault.rename' : 'vault.read');
    vaults.update(req.params.id, input);
    users.audit(user.id, 'vault.update', req.params.id, input);
    return { vault: vaults.get(req.params.id, vaults.roleOf(user.id, req.params.id) ?? 'owner') };
  });

  api.delete<VaultParams>('/vaults/:id', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.delete');
    // Gone for everyone at once; the rows in batches without blocking the server, the folder asynchronously (V1-10).
    const rows = vaults.delete(req.params.id);
    await workspace.deleteVault(req.params.id);
    await rows;
    await fsx.removeVaultDir(req.params.id);
    users.audit(user.id, 'vault.delete', req.params.id);
    return { ok: true };
  });

  /** Ownership transfer: the new owner must be an active direct member; the previous owner becomes editor. */
  const transfer = (vaultId: string, fromUserId: string, toUserId: string) => {
    const target = users.get(toUserId);
    if (!target || target.disabled) throw notFound('Benutzer nicht gefunden');
    if (vaults.directRole(toUserId, vaultId) === null) throw badRequest('Besitz kann nur an ein direkt eingeladenes Mitglied übertragen werden');
    vaults.transferOwnership(vaultId, toUserId);
    // Open share codes were issued by the previous owner.
    s.groups.revokeAllCodes(vaultId);
    workspace.disconnectUser(fromUserId, vaultId);
    workspace.disconnectUser(toUserId, vaultId);
    users.audit(fromUserId, 'vault.transfer', vaultId, { to: toUserId });
  };

  api.post<VaultParams>('/vaults/:id/transfer', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.settings');
    const { userId } = parse(z.object({ userId: z.string().min(1) }), req.body);
    transfer(req.params.id, user.id, userId);
    return { ok: true };
  });

  /* ---------------- members ---------------- */

  api.get<VaultParams>('/vaults/:id/members', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { members: vaults.members(req.params.id) };
  });

  api.put<{ Params: { id: string; userId: string } }>('/vaults/:id/members/:userId', async (req) => {
    const { role } = parse(setMemberSchema, req.body);
    if (role === 'owner') {
      // Choosing "Besitzer" in the role picker transfers ownership (owner only).
      const { user } = vaultAccess(s, req, req.params.id, 'vault.settings');
      if (req.params.userId === user.id) throw badRequest('Du bist bereits Besitzer');
      transfer(req.params.id, user.id, req.params.userId);
      return { members: vaults.members(req.params.id) };
    }
    const { user } = vaultAccess(s, req, req.params.id, 'vault.share');
    if (req.params.userId === user.id) throw badRequest('Eigene Rolle kann nicht geändert werden');
    const wasMember = !!vaults.directRole(req.params.userId, req.params.id);
    vaults.setMember(req.params.id, req.params.userId, role);
    // 2.32 (E): a new member hears of it (a changed role does not notify).
    if (!wasMember && vaults.directRole(req.params.userId, req.params.id))
      s.notify.notify(req.params.userId, 'vault.member', {
        title: NOTIFY_TEXTS.vaultMember,
        body: NOTIFY_TEXTS.vaultMemberBody,
        params: { who: user.displayName || user.username, name: vaults.get(req.params.id, 'owner')?.name ?? '', role: VAULT_ROLE_LABELS[role] },
        link: `#/vault/${req.params.id}`,
      });
    // Re-authenticate open connections so a downgrade to "viewer" becomes read-only immediately.
    workspace.disconnectUser(req.params.userId, req.params.id);
    users.audit(user.id, 'vault.member.set', req.params.id, { userId: req.params.userId, role });
    return { members: vaults.members(req.params.id) };
  });

  api.delete<{ Params: { id: string; userId: string } }>('/vaults/:id/members/:userId', async (req) => {
    const user = requireUser(req);
    // Members may leave a vault themselves; removing others requires share permission.
    if (req.params.userId === user.id) {
      const role = vaults.directRole(user.id, req.params.id);
      if (!role) throw vaults.roleOf(user.id, req.params.id) ? forbidden('Zugriff besteht über eine Benutzergruppe – nur der Administrator kann ihn entfernen') : notFound('Vault nicht gefunden');
      if (role === 'owner') throw forbidden('Der Besitzer kann den Vault nicht verlassen');
    } else {
      vaultAccess(s, req, req.params.id, 'vault.share');
    }
    if (!vaults.removeMember(req.params.id, req.params.userId)) throw notFound('Mitglied nicht gefunden');
    workspace.disconnectUser(req.params.userId, req.params.id);
    users.audit(user.id, 'vault.member.remove', req.params.id, { userId: req.params.userId });
    return { members: req.params.userId === user.id ? [] : vaults.members(req.params.id) };
  });

  api.get<VaultParams>('/vaults/:id/online', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { users: workspace.onlineUsers(req.params.id) };
  });
}
