import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { can, createShareCodeSchema, groupPolicyPatchSchema, groupSchema, memberRoleSchema, redeemShareCodeSchema } from '@vault/shared';
import { parse, requireCan, userRateKey, vaultAccess, type Services } from '../app.js';
import { forbidden, notFound } from '../errors.js';
import { groupConnections, groupModels, setGroupConnections, setGroupModels } from '../services/group-access.js';

type GroupParams = { Params: { gid: string } };

export async function groupRoutes(api: FastifyInstance, s: Services) {
  const { groups, users, vaults, workspace } = s;

  /** Re-authenticates realtime connections of everybody whose access may have changed. */
  const refreshAccess = (userIds: string[], vaultIds: string[]) => {
    for (const u of new Set(userIds)) for (const v of new Set(vaultIds)) workspace.disconnectUser(u, v);
  };

  /**
   * Rights through a group changed (2.25: members, policy, deleted group): realtime connections re-authenticate with
   * the new rights, live conversations and the AI event channel check "ai.use" again – like a change at the user.
   */
  const refreshRights = (userIds: string[]) => {
    for (const u of new Set(userIds)) {
      workspace.disconnectUser(u);
      s.live.recheckUser(u);
      s.ai.events.recheckUser(u);
    }
    // Shared AI folders and chats through groups (2.25, Paket B): access counts at once (no cache); chats of members in
    // folders they lost go to "ohne Ordner", and `share.changed` tells everyone whose view changed.
    s.ai.sharingChanged(userIds);
  };
  const requireGroup = (gid: string) => {
    if (!groups.get(gid)) throw notFound('Gruppe nicht gefunden');
  };

  /* ================= admin: groups ================= */

  api.get('/admin/groups', async (req) => {
    requireCan(req, 'group.manage');
    return { groups: groups.list() };
  });

  api.post('/admin/groups', async (req) => {
    const me = requireCan(req, 'group.manage');
    const input = parse(groupSchema, req.body);
    const group = groups.create(input.name, input.description);
    users.audit(me.id, 'group.create', group.id, { name: group.name });
    return { group };
  });

  /** The order of the groups (2.25.1, Paket A: dragged in Administration › Gruppen); unknown ids are ignored. */
  api.put('/admin/groups/order', async (req) => {
    const me = requireCan(req, 'group.manage');
    const { ids } = parse(z.object({ ids: z.array(z.string().min(1).max(64)).max(2000) }), req.body);
    const order = groups.reorder(ids);
    users.audit(me.id, 'group.reorder', undefined, { count: order.length });
    return { groups: groups.list() };
  });

  api.patch<GroupParams>('/admin/groups/:gid', async (req) => {
    const me = requireCan(req, 'group.manage');
    const input = parse(groupSchema.partial(), req.body);
    const group = groups.update(req.params.gid, input);
    users.audit(me.id, 'group.update', group.id, input);
    return { group };
  });

  api.delete<GroupParams>('/admin/groups/:gid', async (req) => {
    const me = requireCan(req, 'group.manage');
    const vaultIds = groups.vaultIds(req.params.gid);
    const userIds = groups.delete(req.params.gid);
    refreshAccess(userIds, vaultIds);
    refreshRights(userIds);
    users.audit(me.id, 'group.delete', req.params.gid);
    return { ok: true };
  });

  api.put<{ Params: { gid: string; userId: string } }>('/admin/groups/:gid/members/:userId', async (req) => {
    const me = requireCan(req, 'group.manage');
    groups.addMember(req.params.gid, req.params.userId);
    refreshAccess([req.params.userId], groups.vaultIds(req.params.gid));
    refreshRights([req.params.userId]);
    users.audit(me.id, 'group.member.add', req.params.gid, { userId: req.params.userId });
    return { group: groups.get(req.params.gid) };
  });

  api.delete<{ Params: { gid: string; userId: string } }>('/admin/groups/:gid/members/:userId', async (req) => {
    const me = requireCan(req, 'group.manage');
    groups.removeMember(req.params.gid, req.params.userId);
    refreshAccess([req.params.userId], groups.vaultIds(req.params.gid));
    refreshRights([req.params.userId]);
    users.audit(me.id, 'group.member.remove', req.params.gid, { userId: req.params.userId });
    return { group: groups.get(req.params.gid) };
  });

  /**
   * What the group carries (2.25): rights, quota, tools, pictures per day; for admins also the models (open to all or
   * restricted and granted to the group).
   */
  api.get<GroupParams>('/admin/groups/:gid/policy', async (req) => {
    const me = requireCan(req, 'group.manage');
    requireGroup(req.params.gid);
    return { policy: groups.policies.get(req.params.gid), models: me.isAdmin ? groupModels(s.db, req.params.gid) : [], connections: me.isAdmin ? groupConnections(s.db, req.params.gid) : [] };
  });

  /**
   * Changes the policy. Groups never carry user.manage/group.manage (refused by the schema, S-136). Group managers
   * who are no admins may only switch rights they hold themselves (S-137) and change nothing of the AI part.
   */
  api.patch<GroupParams>('/admin/groups/:gid/policy', async (req) => {
    const me = requireCan(req, 'group.manage');
    requireGroup(req.params.gid);
    const input = parse(groupPolicyPatchSchema, req.body);
    if (!me.isAdmin) {
      if (input.aiQuotaMb !== undefined || input.aiTools !== undefined || input.imageDailyLimit !== undefined || input.models !== undefined || input.connections !== undefined) {
        throw forbidden('Kontingent, Werkzeuge und Modelle einer Gruppe ändert nur ein Administrator');
      }
      if (input.capabilities) {
        const cur = groups.policies.get(req.params.gid).capabilities;
        const changed = [...input.capabilities.filter((c) => !cur.includes(c)), ...cur.filter((c) => !input.capabilities!.includes(c))];
        if (changed.includes('ai.connections')) throw forbidden('Nur Administratoren dürfen diese Rechte vergeben');
        if (changed.some((c) => !me.capabilities.includes(c))) throw forbidden('Du kannst nur Rechte vergeben oder entziehen, die du selbst hast');
      }
    }
    const { models, connections, ...policyPatch } = input;
    const capsBefore = [...groups.policies.get(req.params.gid).capabilities].sort().join(',');
    const policy = groups.policies.set(req.params.gid, policyPatch);
    // 2.25.1: a model/connection that was open to all and is now restricted ("restrict") is audited at the model/connection too.
    if (models) for (const id of setGroupModels(s.db, req.params.gid, models)) users.audit(me.id, 'ai.model.update', id, { access: 'restricted', groups: [req.params.gid] });
    if (connections) for (const id of setGroupConnections(s.db, req.params.gid, connections)) users.audit(me.id, 'ai.connection.update', id, { access: 'restricted', groups: [req.params.gid] });
    // R3-P08: realtime connections depend on the capabilities (vault.read/vault.write) and the vault role – a policy
    // change never touches the role (group_vaults) or membership (shares). Only a change of the capabilities closes the
    // members' collaboration connections; quota, tools, pictures per day and models apply per request/tool call.
    // Live mode and the AI event channel are re-checked in any case (cheap, they close only without "ai.use").
    const members = groups.memberIds(req.params.gid);
    if ([...policy.capabilities].sort().join(',') !== capsBefore) refreshRights(members);
    else
      for (const u of new Set(members)) {
        s.live.recheckUser(u);
        s.ai.events.recheckUser(u);
      }
    users.audit(me.id, 'group.policy', req.params.gid, input);
    return { policy, models: me.isAdmin ? groupModels(s.db, req.params.gid) : [], connections: me.isAdmin ? groupConnections(s.db, req.params.gid) : [] };
  });

  /** Redeem a vault share code for a group (admins only, throttled). */
  api.post<GroupParams>(
    '/admin/groups/:gid/redeem',
    { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `redeem:${req.auth?.user.id ?? req.ip}` } } },
    async (req) => {
      const me = requireCan(req, 'group.manage');
      const { code } = parse(redeemShareCodeSchema, req.body);
      try {
        const { vaultId, role } = groups.redeem(req.params.gid, code, me.id);
        refreshAccess(groups.memberIds(req.params.gid), [vaultId]);
        users.audit(me.id, 'group.vault.link', req.params.gid, { vaultId, role, via: 'code' });
        return { group: groups.get(req.params.gid) };
      } catch (e) {
        users.audit(me.id, 'group.code.failed', req.params.gid, { ip: req.ip });
        throw e;
      }
    },
  );

  /** Group managers can add vaults they own themselves directly. */
  api.put<{ Params: { gid: string; vaultId: string } }>('/admin/groups/:gid/vaults/:vaultId', async (req) => {
    const me = requireCan(req, 'group.manage');
    const { role } = parse(z.object({ role: memberRoleSchema }), req.body);
    if (vaults.roleOf(me.id, req.params.vaultId) !== 'owner' || vaults.directRole(me.id, req.params.vaultId) !== 'owner') {
      throw forbidden('Fremde Vaults können nur über einen Freigabecode des Besitzers hinzugefügt werden');
    }
    // Linking to a group is sharing (A1-05): the same right as inviting members directly.
    if (!can(me, 'vault.share', { role: 'owner' })) throw forbidden('Zum Teilen fehlt dir das Recht „Vaults teilen“');
    groups.linkOwnVault(req.params.gid, req.params.vaultId, role, me.id);
    refreshAccess(groups.memberIds(req.params.gid), [req.params.vaultId]);
    users.audit(me.id, 'group.vault.link', req.params.gid, { vaultId: req.params.vaultId, role, via: 'owner' });
    return { group: groups.get(req.params.gid) };
  });

  /** Group managers may lower a link's role (within what the owner granted) or remove the link. */
  api.patch<{ Params: { gid: string; vaultId: string } }>('/admin/groups/:gid/vaults/:vaultId', async (req) => {
    const me = requireCan(req, 'group.manage');
    const { role } = parse(z.object({ role: memberRoleSchema }), req.body);
    const isOwner = vaults.directRole(me.id, req.params.vaultId) === 'owner';
    groups.setLinkRole(req.params.gid, req.params.vaultId, role, isOwner ? 'owner' : 'admin');
    refreshAccess(groups.memberIds(req.params.gid), [req.params.vaultId]);
    users.audit(me.id, 'group.vault.role', req.params.gid, { vaultId: req.params.vaultId, role });
    return { group: groups.get(req.params.gid) };
  });

  api.delete<{ Params: { gid: string; vaultId: string } }>('/admin/groups/:gid/vaults/:vaultId', async (req) => {
    const me = requireCan(req, 'group.manage');
    groups.unlink(req.params.gid, req.params.vaultId);
    refreshAccess(groups.memberIds(req.params.gid), [req.params.vaultId]);
    users.audit(me.id, 'group.vault.unlink', req.params.gid, { vaultId: req.params.vaultId });
    return { group: groups.get(req.params.gid) };
  });

  /* ================= vault owner: share codes & linked groups ================= */

  api.get<{ Params: { id: string } }>('/vaults/:id/groups', async (req) => {
    const { user, role } = vaultAccess(s, req, req.params.id, 'vault.read');
    const canShare = role === 'owner' && (user.isAdmin || user.capabilities.includes('vault.share'));
    return { groups: groups.linkedGroups(req.params.id), codes: canShare ? groups.activeShareCodes(req.params.id) : [] };
  });

  api.post<{ Params: { id: string } }>('/vaults/:id/share-codes', { config: { rateLimit: { max: 20, timeWindow: '10 minutes', keyGenerator: userRateKey('share-codes') } } }, async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.share');
    const input = parse(createShareCodeSchema, req.body);
    const code = groups.createShareCode(req.params.id, input.role, input.validHours, user.id);
    users.audit(user.id, 'vault.sharecode.create', req.params.id, { role: input.role, validHours: input.validHours, hint: code.hint });
    return { code };
  });

  api.delete<{ Params: { id: string; codeId: string } }>('/vaults/:id/share-codes/:codeId', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.share');
    groups.revokeShareCode(req.params.id, req.params.codeId);
    users.audit(user.id, 'vault.sharecode.revoke', req.params.id, { codeId: req.params.codeId });
    return { codes: groups.activeShareCodes(req.params.id) };
  });

  api.patch<{ Params: { id: string; gid: string } }>('/vaults/:id/groups/:gid', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.share');
    const { role } = parse(z.object({ role: memberRoleSchema }), req.body);
    groups.setLinkRole(req.params.gid, req.params.id, role, 'owner');
    refreshAccess(groups.memberIds(req.params.gid), [req.params.id]);
    users.audit(user.id, 'vault.group.role', req.params.id, { groupId: req.params.gid, role });
    return { groups: groups.linkedGroups(req.params.id) };
  });

  api.delete<{ Params: { id: string; gid: string } }>('/vaults/:id/groups/:gid', async (req) => {
    // Owners may always cut a group link, even without the share capability.
    const { user, role } = vaultAccess(s, req, req.params.id, 'vault.read');
    if (role !== 'owner') throw forbidden();
    if (!groups.linkedGroups(req.params.id).some((g) => g.id === req.params.gid)) throw notFound('Verknüpfung nicht gefunden');
    groups.unlink(req.params.gid, req.params.id);
    refreshAccess(groups.memberIds(req.params.gid), [req.params.id]);
    users.audit(user.id, 'vault.group.unlink', req.params.id, { groupId: req.params.gid });
    return { groups: groups.linkedGroups(req.params.id) };
  });
}
