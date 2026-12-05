import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeGroupOrder } from '../src/services/groups.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25.1, Paket A: the groups in Administration › Gruppen can be dragged; the order is stored (`group_order`) and used
 * wherever groups are listed (admin list, linked groups of a vault, share targets of AI folders and chats).
 */

describe('mergeGroupOrder', () => {
  it('takes the known ids as sent and keeps the others behind them', () => {
    expect(mergeGroupOrder(['a', 'b', 'c'], ['c', 'a', 'b'])).toEqual(['c', 'a', 'b']);
    // Unknown and doubled ids are dropped, missing ones follow in their current order.
    expect(mergeGroupOrder(['a', 'b', 'c', 'd'], ['x', 'c', 'c', 'a'])).toEqual(['c', 'a', 'b', 'd']);
    expect(mergeGroupOrder(['a', 'b'], [])).toEqual(['a', 'b']);
    expect(mergeGroupOrder([], ['a'])).toEqual([]);
  });
});

describe('PUT /admin/groups/order', () => {
  let server: TestServer;
  let admin: Client;
  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
  });
  afterAll(() => server.close());

  const names = async (c: Client = admin) => ((await c.get('/admin/groups')).body.groups as { name: string }[]).map((g) => g.name);
  const idOf = async (name: string) => ((await admin.get('/admin/groups')).body.groups as { id: string; name: string }[]).find((g) => g.name === name)!.id;

  it('stores the order, puts new groups last and forgets deleted ones', async () => {
    for (const name of ['Zeta', 'Alpha', 'Mitte']) expect((await admin.post('/admin/groups', { name })).status).toBe(200);
    // Without an order: by name (the default group „Standard“ among them).
    expect(await names()).toEqual(['Alpha', 'Mitte', 'Standard', 'Zeta']);

    const ids = await Promise.all(['Zeta', 'Standard', 'Alpha', 'Mitte'].map(idOf));
    const r = await admin.put('/admin/groups/order', { ids });
    expect(r.status).toBe(200);
    expect(r.body.groups.map((g: { name: string }) => g.name)).toEqual(['Zeta', 'Standard', 'Alpha', 'Mitte']);
    expect(await names()).toEqual(['Zeta', 'Standard', 'Alpha', 'Mitte']);

    // A new group comes last, not by name.
    await admin.post('/admin/groups', { name: 'Beta' });
    expect(await names()).toEqual(['Zeta', 'Standard', 'Alpha', 'Mitte', 'Beta']);

    // Only part of the list (another tab knew fewer groups): the rest keeps its order behind.
    await admin.put('/admin/groups/order', { ids: [await idOf('Beta'), 'unbekannt'] });
    expect(await names()).toEqual(['Beta', 'Zeta', 'Standard', 'Alpha', 'Mitte']);

    // A deleted group drops out of the order (cascade), the others keep theirs.
    expect((await admin.del(`/admin/groups/${await idOf('Zeta')}`)).status).toBe(200);
    expect(await names()).toEqual(['Beta', 'Standard', 'Alpha', 'Mitte']);

    // Written to the log.
    const log = (await admin.get('/admin/audit?limit=50')).body.entries as { action: string }[];
    expect(log.some((e) => e.action === 'group.reorder')).toBe(true);
  });

  it('is used for the share targets and refused without group.manage; bad bodies are 400', async () => {
    // Share targets (AI folders/chats) of an admin list every group in the same order.
    await admin.put('/admin/ai/settings', { enabled: true });
    const targets = (await admin.get('/ai/share-targets')).body.groups.map((g: { name: string }) => g.name);
    expect(targets).toEqual(await names());

    const plain = await createUser(admin, server, 'ohnerecht', { capabilities: [] });
    expect((await plain.put('/admin/groups/order', { ids: [] })).status).toBe(403);
    expect((await admin.put('/admin/groups/order', { ids: 'x' })).status).toBe(400);
    expect((await admin.put('/admin/groups/order', { ids: Array.from({ length: 2001 }, (_, i) => `g${i}`) })).status).toBe(400);
    expect((await admin.put('/admin/groups/order', { ids: [''] })).status).toBe(400);
  });

  it('orders the groups linked to a vault the same way', async () => {
    const vault = (await admin.post('/vaults', { name: 'Reihenfolge' })).body.vault;
    const alpha = await idOf('Alpha');
    const beta = await idOf('Beta');
    for (const gid of [alpha, beta]) {
      const code = (await admin.post(`/vaults/${vault.id}/share-codes`, { role: 'viewer' })).body.code.code;
      const r = await admin.post(`/admin/groups/${gid}/redeem`, { code });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    }
    const linked = async () => ((await admin.get(`/vaults/${vault.id}/groups`)).body.groups as { name: string }[]).map((g) => g.name);
    expect(await linked()).toEqual(['Beta', 'Alpha']);
    await admin.put('/admin/groups/order', { ids: [alpha, beta] });
    expect(await linked()).toEqual(['Alpha', 'Beta']);
  });
});
