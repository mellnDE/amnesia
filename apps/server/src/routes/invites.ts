import type { FastifyInstance, FastifyRequest } from 'fastify';
import { acceptInviteSchema, createInviteSchema, updateInviteSchema } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { forbidden, notFound } from '../errors.js';
import { startSession } from './auth.js';

export async function inviteRoutes(api: FastifyInstance, s: Services) {
  const { users, invites } = s;

  /* ---------------- management ---------------- */

  api.get('/admin/invites', async (req) => {
    const me = requireCan(req, 'user.manage');
    // Links that grant vault access are admin business: user managers could otherwise register accounts with them.
    return { invites: invites.list().filter((i) => me.isAdmin || !i.vaults.length) };
  });

  const assertManageable = (me: { isAdmin: boolean }, id: string) => {
    if (!me.isAdmin && invites.hasVaults(id)) throw forbidden('Nur Administratoren dürfen Vault-Zugänge per Einladung vergeben');
  };

  api.post('/admin/invites', async (req) => {
    const me = requireCan(req, 'user.manage');
    const input = parse(createInviteSchema, req.body);
    // Vault access through an invite would let user managers reach any vault with an account they control.
    if (input.vaults.length && !me.isAdmin) throw forbidden('Nur Administratoren dürfen Vault-Zugänge per Einladung vergeben');
    const invite = invites.create(me.id, input);
    users.audit(me.id, 'invite.create', invite.id, { label: invite.label, expiresAt: invite.expiresAt, maxUses: invite.maxUses, vaults: input.vaults });
    return { invite };
  });

  api.patch<{ Params: { id: string } }>('/admin/invites/:id', async (req) => {
    const me = requireCan(req, 'user.manage');
    const input = parse(updateInviteSchema, req.body);
    if (input.vaults !== undefined && !me.isAdmin) throw forbidden('Nur Administratoren dürfen Vault-Zugänge per Einladung vergeben');
    assertManageable(me, req.params.id);
    const invite = invites.update(req.params.id, input, me.id);
    users.audit(me.id, 'invite.update', invite.id, input);
    return { invite };
  });

  api.delete<{ Params: { id: string } }>('/admin/invites/:id', async (req) => {
    const me = requireCan(req, 'user.manage');
    assertManageable(me, req.params.id);
    if (!invites.delete(req.params.id)) throw notFound('Einladung nicht gefunden');
    users.audit(me.id, 'invite.delete', req.params.id);
    return { ok: true };
  });

  /* ---------------- public (registration) ---------------- */

  const enabled = () => {
    if (!users.getSettings().invitesEnabled) throw notFound('Einladungen sind deaktiviert');
  };

  api.get<{ Params: { token: string } }>('/invites/:token', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    enabled();
    return { invite: invites.info(req.params.token) };
  });

  api.post<{ Params: { token: string } }>(
    '/invites/:token/accept',
    { config: { rateLimit: { max: s.config.loginRateLimit, timeWindow: '5 minutes', keyGenerator: (req: FastifyRequest) => req.ip } } },
    async (req, reply) => {
      enabled();
      const input = parse(acceptInviteSchema, req.body);
      const user = await invites.accept(req.params.token, input);
      return startSession(s, req, reply, user.id);
    },
  );
}
