import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { treeDocName } from '@vault/shared';
import { Client, connect, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let vaultId: string;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['vault.create', 'vault.share'] });
  bob = await createUser(admin, server, 'bob');
  vaultId = (await alice.post('/vaults', { name: 'Einstellungen' })).body.vault.id;
  const users = (await admin.get('/admin/users')).body.users;
  await alice.put(`/vaults/${vaultId}/members/${users.find((u: any) => u.username === 'bob').id}`, { role: 'editor' });
});
afterAll(() => server.close());

describe('vault icons', () => {
  it('accepts any icon name of the full set (kebab-case) and the 1.1.1 ids', async () => {
    for (const icon of ['rocket', 'gamepad-2', 'arrow-down-0-1', 'home']) {
      const r = await alice.patch(`/vaults/${vaultId}`, { icon });
      expect(r.status).toBe(200);
      expect(r.body.vault.icon).toBe(icon);
    }
    for (const icon of ['Rocket', 'rocket!', '-x', 'a'.repeat(61), '<svg>']) expect((await alice.patch(`/vaults/${vaultId}`, { icon })).status).toBe(400);
  });
});
