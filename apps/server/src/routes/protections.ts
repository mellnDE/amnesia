import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createProtectionSchema, isIgnoredPath, isTextFile, normalizeVaultPath, unlockSchema, updateProtectionSchema } from '@vault/shared';
import { parse, vaultAccess, type Services } from '../app.js';
import { HttpError, badRequest, notFound } from '../errors.js';

type P = { Params: { id: string; pid: string } };

export async function protectionRoutes(api: FastifyInstance, s: Services) {
  const { protections, workspace, users, fsx } = s;

  api.get<{ Params: { id: string } }>('/vaults/:id/protections', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { protections: protections.list(req.params.id, req.auth!.sessionId) };
  });

  api.post<{ Params: { id: string } }>('/vaults/:id/protections', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.protect');
    const input = parse(createProtectionSchema, req.body);
    const norm = normalizeVaultPath(input.path);
    // Hidden entries (".trash", ".vault" …) are no notes of the vault; ".trash/<name>" holds parked protections (K-1).
    if (!norm || isIgnoredPath(norm)) throw badRequest('Ungültiger Pfad');
    // Spelling on disk (N-24): a protection stored as "notes" for the folder "Notes" would not move or go along with it.
    const path = await fsx.onDisk(req.params.id, norm);
    const st = await fsx.stat(req.params.id, path);
    if (!st) throw notFound('Datei oder Ordner nicht gefunden');
    if (st.type === 'file' && !isTextFile(path)) throw badRequest('Kennwortschutz ist für Notizen und Ordner möglich');
    const protection = await protections.create(req.params.id, path, st.type === 'folder', input.password, input.lockRead, user.id);
    // Protected notes are never embedded (2.19, K4): their vectors go at once.
    s.ai.embeddings?.purgeProtected(req.params.id);
    // A run going on now drops its requests (every part checks the protection again).
    s.ai.embeddings?.cancel();
    await workspace.refreshProtections(req.params.id);
    // Everybody with this document open re-authenticates and becomes read-only (or is locked out).
    workspace.disconnectPath(req.params.id, path);
    users.audit(user.id, 'protection.create', req.params.id, { path, lockRead: input.lockRead });
    return { protection };
  });

  api.post<P>('/vaults/:id/protections/:pid/unlock', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `punlock:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    const { password } = parse(unlockSchema, req.body);
    try {
      const until = await protections.unlock(req.params.id, req.params.pid, password, user.id, req.auth!.sessionId);
      // Open documents of this login session reconnect with the new rights.
      workspace.disconnectSession(req.auth!.sessionId, req.params.id);
      users.audit(user.id, 'protection.unlock', req.params.id, { protection: req.params.pid });
      return { unlockedUntil: until, protections: protections.list(req.params.id, req.auth!.sessionId) };
    } catch (e) {
      // Wrong answers are bounded by the budget and logged each; refusals while locked only once per window (A1-06).
      if (e instanceof HttpError && e.status === 400) users.audit(user.id, 'protection.unlock.failed', req.params.id, { protection: req.params.pid, ip: req.ip });
      if (e instanceof HttpError && e.status === 429) users.auditThrottled(user.id, 'protection.unlock.blocked', req.params.id, { protection: req.params.pid, ip: req.ip });
      throw e;
    }
  });

  api.post<{ Params: { id: string } }>('/vaults/:id/protections/lock', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const { id } = parse(z.object({ id: z.string().optional() }), req.body ?? {});
    protections.lock(req.params.id, req.auth!.sessionId, id);
    workspace.disconnectSession(req.auth!.sessionId, req.params.id);
    return { protections: protections.list(req.params.id, req.auth!.sessionId) };
  });

  api.patch<P>('/vaults/:id/protections/:pid', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.protect');
    const input = parse(updateProtectionSchema, req.body);
    const path = await protections.update(req.params.id, req.params.pid, input.password, user.id, { newPassword: input.newPassword, lockRead: input.lockRead });
    await workspace.refreshProtections(req.params.id);
    workspace.disconnectPath(req.params.id, path);
    users.audit(user.id, 'protection.update', req.params.id, { path, passwordChanged: !!input.newPassword, lockRead: input.lockRead });
    return { protections: protections.list(req.params.id, req.auth!.sessionId) };
  });

  api.delete<P>('/vaults/:id/protections/:pid', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.protect');
    const { password } = parse(unlockSchema, req.body);
    const path = await protections.remove(req.params.id, req.params.pid, password, user.id);
    await workspace.refreshProtections(req.params.id);
    workspace.disconnectPath(req.params.id, path);
    users.audit(user.id, 'protection.remove', req.params.id, { path });
    return { protections: protections.list(req.params.id, req.auth!.sessionId) };
  });
}
