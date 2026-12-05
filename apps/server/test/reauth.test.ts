import { afterAll, beforeAll, expect, it } from 'vitest';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { treeDocName } from '@vault/shared';
import { Client, createUser, setupAdmin, sleep, startServer, type TestServer } from './helpers.js';

let server: TestServer;
beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => server.close());

it('re-authenticates on the same socket after a server-side close without looping', async () => {
  const admin = await setupAdmin(server);
  const bob = await createUser(admin, server, 'bob');
  const ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
  const v = (await admin.post('/vaults', { name: 'x' })).body.vault.id;
  await admin.put(`/vaults/${v}/members/${ids.bob}`, { role: 'editor' });

  const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl });
  const doc = new Y.Doc();
  let closes = 0;
  const scopes: string[] = [];
  let provider: HocuspocusProvider;
  const make = () => {
    const p = new HocuspocusProvider({
      websocketProvider: socket,
      name: treeDocName(v),
      document: doc,
      token: bob.token!,
      onAuthenticated: ({ scope }) => scopes.push(scope),
      onClose: () => {
        closes++;
        // Re-authenticate the same provider (destroying it would send a Close for the same document name).
        setTimeout(async () => {
          await provider.sendToken();
          provider.startSync();
        }, 100);
      },
    });
    p.attach();
    return p;
  };
  provider = make();
  try {
  await sleep(500);
  await admin.put(`/vaults/${v}/members/${ids.bob}`, { role: 'viewer' });
  await sleep(2000);
  expect(closes).toBe(1);
  // The tree document is always read-only for clients; what matters is a single re-auth.
  expect(scopes).toEqual(['readonly', 'readonly']);
  // Removing the member: one more close, re-auth fails, no loop.
  let failed = 0;
  provider.on('authenticationFailed', () => failed++);
  await admin.del(`/vaults/${v}/members/${ids.bob}`);
  await sleep(1500);
  expect(closes).toBe(2);
  expect(failed).toBe(1);
  } finally {
    provider.destroy();
    socket.destroy();
  }
});
