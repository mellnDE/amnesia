import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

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
  vaultId = (await alice.post('/vaults', { name: 'Reisen' })).body.vault.id;
  const users = (await admin.get('/admin/users')).body.users;
  await alice.put(`/vaults/${vaultId}/members/${users.find((u: any) => u.username === 'bob').id}`, { role: 'editor' });
});
afterAll(() => server.close());

describe('vault icon', () => {
  it('defaults to null, can be set and reset by the owner', async () => {
    expect((await alice.get(`/vaults/${vaultId}`)).body.vault.icon).toBeNull();
    const r = await alice.patch(`/vaults/${vaultId}`, { icon: 'plane' });
    expect(r.status).toBe(200);
    expect(r.body.vault.icon).toBe('plane');
    expect((await alice.get('/vaults')).body.vaults.find((v: any) => v.id === vaultId).icon).toBe('plane');
    expect((await bob.get('/vaults')).body.vaults.find((v: any) => v.id === vaultId).icon).toBe('plane');
    expect((await alice.patch(`/vaults/${vaultId}`, { icon: null })).body.vault.icon).toBeNull();
  });

  it('rejects unknown icons and members without the settings right', async () => {
    expect((await alice.patch(`/vaults/${vaultId}`, { icon: 'javascript:alert(1)' })).status).toBe(400);
    expect((await bob.patch(`/vaults/${vaultId}`, { icon: 'star' })).status).toBe(403);
  });
});

describe('overview layouts', () => {
  it('still accepts the legacy "folder" layout', async () => {
    const r = await alice.post('/vault-groups', { name: 'Alt', layout: 'folder' });
    expect(r.status).toBe(200);
  });
});
