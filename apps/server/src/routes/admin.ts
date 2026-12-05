import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ADMIN_ONLY_CAPABILITIES, createUserSchema, serverSettingsSchema, updateUserSchema, userQuotaSchema, type Capability, type ServerSettings } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { processAvatar, processIcon } from '../services/avatars.js';
import { effectiveAccess } from '../services/group-access.js';

/**
 * Capabilities only full admins may hand out (prevents privilege escalation by user managers).
 * group.manage is included because group managers can add themselves to groups and thereby gain
 * access to every vault linked to those groups.
 */
const ADMIN_ONLY_CAPS: readonly Capability[] = ADMIN_ONLY_CAPABILITIES;

/** Accounts only full admins may change: admins and holders of admin-only rights (else: take over → escalate). */
const privileged = (u: { isAdmin: boolean; capabilities: readonly Capability[] } | null | undefined) => !!u && (u.isAdmin || u.capabilities.some((c) => ADMIN_ONLY_CAPS.includes(c)));

const isAdminAssignedCap = (c: Capability) => ADMIN_ONLY_CAPS.includes(c) || c === 'ai.connections';

export async function adminRoutes(api: FastifyInstance, s: Services) {
  const { users, vaults, workspace } = s;

  api.get('/admin/users', async (req) => {
    requireCan(req, 'user.manage');
    return { users: users.list() };
  });

  api.post('/admin/users', async (req) => {
    const me = requireCan(req, 'user.manage');
    const input = parse(createUserSchema, req.body);
    if (!me.isAdmin && (input.isAdmin || input.capabilities?.some(isAdminAssignedCap))) throw forbidden('Nur Administratoren dürfen diese Rechte vergeben');
    const user = await users.create(input);
    users.audit(me.id, 'user.create', user.id, { username: user.username });
    return { user };
  });

  api.patch<{ Params: { id: string } }>('/admin/users/:id', async (req) => {
    const me = requireCan(req, 'user.manage');
    const input = parse(updateUserSchema, req.body);
    const target = users.get(req.params.id);
    if (!me.isAdmin) {
      if (privileged(target)) throw forbidden('Administratoren können nur von Administratoren bearbeitet werden');
      const connChanged = input.capabilities !== undefined && Boolean(target?.capabilities.includes('ai.connections')) !== input.capabilities.includes('ai.connections');
      if (input.isAdmin !== undefined || connChanged || input.capabilities?.some((c) => ADMIN_ONLY_CAPS.includes(c))) {
        throw forbidden('Nur Administratoren dürfen diese Rechte vergeben');
      }
    }
    if (target && target.id === me.id && input.disabled) throw badRequest('Du kannst dich nicht selbst deaktivieren');
    const user = await users.update(req.params.id, input);
    users.audit(me.id, 'user.update', user.id, { ...input, password: input.password ? '***' : undefined });
    // Capability / status changes take effect on open realtime connections immediately.
    if (input.disabled || input.capabilities || input.isAdmin !== undefined || input.password) workspace.disconnectUser(user.id);
    // Live conversations (S-58): disabled or a new password ends them; changed rights end them without Ask AI.
    if (input.disabled || input.password) s.live.endUser(user.id);
    else if (input.capabilities || input.isAdmin !== undefined) s.live.recheckUser(user.id);
    // Live channel of Ask AI (D1): the same.
    if (input.disabled || input.password) {
      s.ai.events.endUser(user.id);
      s.notify.events.endUser(user.id);
    }
    else if (input.capabilities || input.isAdmin !== undefined) s.ai.events.recheckUser(user.id);
    return { user };
  });

  /**
   * Moves every vault of a user to another active account (A1-04), e.g. before deleting it. Admins only: whoever
   * receives a vault can read it. The admin gains no access by it (unless they choose themselves as receiver).
   * The previous owner stays an editor (as with a transfer by the owner); open share codes are revoked.
   */
  const transferVaults = (fromId: string, toId: string): string[] => {
    users.assertTransferTarget(fromId, toId);
    const ids = users.ownedVaultIds(fromId);
    s.db.transaction(() => {
      for (const id of ids) {
        vaults.transferOwnership(id, toId);
        s.groups.revokeAllCodes(id);
      }
    });
    return ids;
  };
  const afterTransfer = (me: { id: string }, fromId: string, toId: string, ids: string[]) => {
    for (const id of ids) {
      workspace.disconnectUser(fromId, id);
      workspace.disconnectUser(toId, id);
    }
    if (ids.length) users.audit(me.id, 'user.vaults.transfer', fromId, { to: toId, vaults: ids });
  };

  api.post<{ Params: { id: string } }>('/admin/users/:id/transfer-vaults', async (req) => {
    const me = requireCan(req, 'user.manage');
    if (!me.isAdmin) throw forbidden('Nur Administratoren dürfen Vaults übertragen');
    const { to } = parse(z.object({ to: z.string().min(1).max(64) }), req.body);
    if (!users.get(req.params.id)) throw notFound('Benutzer nicht gefunden');
    const ids = transferVaults(req.params.id, to);
    afterTransfer(me, req.params.id, to, ids);
    return { transferred: ids.length };
  });

  /** `?transferTo=<userId>` (admins): the user's vaults go to that account in the same transaction as the delete. */
  api.delete<{ Params: { id: string }; Querystring: { transferTo?: string } }>('/admin/users/:id', async (req) => {
    const me = requireCan(req, 'user.manage');
    const target = users.get(req.params.id);
    if (target?.id === me.id) throw badRequest('Du kannst dich nicht selbst löschen');
    if (privileged(target) && !me.isAdmin) throw forbidden();
    const transferTo = req.query.transferTo || undefined;
    if (transferTo && !me.isAdmin) throw forbidden('Nur Administratoren dürfen Vaults übertragen');
    // Every check before anything irreversible (A1-03): the Claude sign-out of ownerDeleted cannot be undone.
    users.assertDeletable(req.params.id, transferTo);
    // Before the delete: the connections lose their owner with it (ON DELETE SET NULL) and could not be found then.
    if (target) await s.ai.ownerDeleted(target.id);
    let moved: string[] = [];
    // Their AI files (F1-05): the rows go with the user (cascade), the bytes on disk are removed after the delete.
    const aiFiles = target ? s.ai.userFiles(target.id) : [];
    // Vaults moved and the account deleted together (checks repeated inside): a failed delete moves nothing.
    users.delete(req.params.id, transferTo ? () => void (moved = transferVaults(req.params.id, transferTo)) : undefined);
    await s.ai.removeFiles(aiFiles);
    if (transferTo) afterTransfer(me, req.params.id, transferTo, moved);
    workspace.disconnectUser(req.params.id);
    s.live.endUser(req.params.id);
    s.ai.events.endUser(req.params.id);
    s.notify.events.endUser(req.params.id);
    users.audit(me.id, 'user.delete', req.params.id, { username: target?.username, transferTo });
    return { ok: true };
  });

  /** Profile pictures of other users (user managers may not touch administrators). */
  const avatarTarget = (req: Parameters<typeof requireCan>[0], id: string) => {
    const me = requireCan(req, 'user.manage');
    const target = users.get(id);
    if (!target) throw notFound('Benutzer nicht gefunden');
    if (privileged(target) && !me.isAdmin) throw forbidden('Administratoren können nur von Administratoren bearbeitet werden');
    return { me, target };
  };

  api.put<{ Params: { id: string } }>('/admin/users/:id/avatar', { bodyLimit: 3 * 1024 * 1024 }, async (req) => {
    const { me, target } = avatarTarget(req, req.params.id);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    const user = users.setAvatar(target.id, await processAvatar(req.body));
    users.audit(me.id, 'user.avatar.set', target.id);
    workspace.disconnectUser(target.id); // presence shows the new picture after re-auth
    return { user };
  });

  api.delete<{ Params: { id: string } }>('/admin/users/:id/avatar', async (req) => {
    const { me, target } = avatarTarget(req, req.params.id);
    const user = users.setAvatar(target.id, null);
    users.audit(me.id, 'user.avatar.remove', target.id);
    workspace.disconnectUser(target.id);
    return { user };
  });

  /** Where a user's rights come from (2.25): own rights, groups, quota, tools, models – the user dialog. */
  api.get<{ Params: { id: string } }>('/admin/users/:id/access', async (req) => {
    requireCan(req, 'user.manage');
    const target = users.get(req.params.id);
    if (!target) throw notFound('Benutzer nicht gefunden');
    return { access: effectiveAccess(s.db, target, s.ai.settings().files.libraryMaxMb ?? 0, users.getSettings().defaultGroupId), groupIds: s.groups.groupIdsOf(target.id) };
  });

  /** Personal space of the library (2.25): goes before the groups, also when smaller; null = from the groups. */
  api.put<{ Params: { id: string } }>('/admin/users/:id/quota', async (req) => {
    const me = requireCan(req, 'user.manage');
    const target = users.get(req.params.id);
    if (!target) throw notFound('Benutzer nicht gefunden');
    if (privileged(target) && !me.isAdmin) throw forbidden('Administratoren können nur von Administratoren bearbeitet werden');
    const { aiQuotaMb } = parse(userQuotaSchema, req.body);
    users.policies.setPersonalQuota(target.id, aiQuotaMb);
    users.audit(me.id, 'user.quota', target.id, { aiQuotaMb });
    return { access: effectiveAccess(s.db, users.get(target.id)!, s.ai.settings().files.libraryMaxMb ?? 0, users.getSettings().defaultGroupId) };
  });

  api.get('/admin/settings', async (req) => {
    requireCan(req, 'admin.settings');
    return { settings: users.getSettings() };
  });

  api.put('/admin/settings', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const input = parse(serverSettingsSchema, req.body);
    // The default group (2.25) must exist; null = none.
    if (input.defaultGroupId && !users.existingGroup(input.defaultGroupId)) throw notFound('Gruppe nicht gefunden');
    // 2.30 (D): the vision model of the picture text runs with the access of the admin who picks it (and counts for
    // them); only an admin picks one, and only a model they may use that sees pictures.
    const patch: Partial<ServerSettings> = { ...input };
    if (input.ocrVisionModelId !== undefined) {
      if (input.ocrVisionModelId) {
        if (!me.isAdmin) throw forbidden('Nur Admins wählen das Vision-Modell');
        const why = s.ai.visionProblem(me, input.ocrVisionModelId);
        if (why) throw badRequest(why);
      }
      patch.ocrVisionBy = input.ocrVisionModelId ? me.id : null;
    }
    const settings = users.updateSettings(patch);
    users.audit(me.id, 'settings.update', undefined, input);
    return { settings };
  });

  /** 2.30 (D): what the picture text recognition does (engine, availability, progress). */
  api.get('/admin/ocr', async (req) => {
    requireCan(req, 'admin.settings');
    return { status: await s.ocr.statusNow() };
  });

  /** 2.30 (D): read every picture again ("Neu erkennen"), e.g. after installing languages. */
  api.post('/admin/ocr/reset', async (req) => {
    const me = requireCan(req, 'admin.settings');
    s.ocr.reset();
    void s.ocr.tick();
    users.audit(me.id, 'settings.update', undefined, { ocr: 'reset' });
    return { status: s.ocr.status() };
  });

  api.put('/admin/settings/icon', { bodyLimit: 3 * 1024 * 1024 }, async (req) => {
    const me = requireCan(req, 'admin.settings');
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    const iconVersion = users.setIcon(await processIcon(req.body));
    users.audit(me.id, 'settings.icon.set');
    return { iconVersion };
  });

  api.delete('/admin/settings/icon', async (req) => {
    const me = requireCan(req, 'admin.settings');
    users.setIcon(null);
    users.audit(me.id, 'settings.icon.remove');
    return { iconVersion: 0 };
  });

  /**
   * Public (the login page shows it before anyone is signed in). Always a server-generated WebP,
   * served with a fixed type, nosniff and a sandboxing CSP – like profile pictures.
   */
  api.get('/branding/icon', async (req, reply) => {
    const icon = users.icon();
    if (!icon) throw notFound('Kein Server-Icon');
    const etag = `"icon-${icon.version}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'public, max-age=86400');
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('Content-Disposition', 'inline; filename="icon.webp"');
    if (req.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply.type('image/webp').send(icon.data);
  });

  api.get('/admin/vaults', async (req) => {
    requireCan(req, 'admin.settings');
    return { vaults: vaults.listAll() };
  });

  // GET /admin/audit moved to routes/admin-audit.ts (2.25, E7: filters, paging, CSV).
}
