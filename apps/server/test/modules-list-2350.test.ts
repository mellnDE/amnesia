import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BUILTIN_MODULES, moduleManifestSchema } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.35 M1: GET /api/v1/modules lists the built-in modules a user may see. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  // Bob has only his own rights, without Ask AI.
  bob = await createUser(admin, server, 'bob', { capabilities: ['vault.create'] });
}, 60_000);
afterAll(() => server.close());

describe('module list', () => {
  it('needs a session', async () => {
    expect((await new Client(server.url).get('/modules')).status).toBe(401);
  });

  it('without a model connection and without a course: only Start; every built-in manifest is valid v1', async () => {
    const r = await alice.get('/modules');
    expect(r.status).toBe(200);
    expect(r.body.apiVersion).toBe(1);
    expect(r.body.modules.map((m: { id: string }) => m.id)).toEqual(['home']);
    expect(r.body.modules[0]).toEqual({ id: 'home', version: '1.0.0', name: 'Start', icon: 'home', builtin: true, order: 0 });
    for (const m of BUILTIN_MODULES) expect(moduleManifestSchema.safeParse(m).success).toBe(true);
  });

  it('Ask AI appears once a model is set up – only for users with the right ai.use', async () => {
    const ai = server.services.ai as { available: () => boolean };
    const before = ai.available;
    ai.available = () => true;
    try {
      expect((await alice.get('/modules')).body.modules.map((m: { id: string }) => m.id)).toEqual(['home', 'ai']);
      expect((await bob.get('/modules')).body.modules.map((m: { id: string }) => m.id)).toEqual(['home']);
    } finally {
      ai.available = before;
    }
  });

  it('2.36 A1: Lernen appears once the user can open a course – per user, not for everyone', async () => {
    const v = (await alice.post('/vaults', { name: 'Kurs A1' })).body.vault.id as string;
    expect((await alice.put(`/vaults/${v}/settings`, { course: { enabled: true } })).status).toBe(200);
    expect((await alice.get('/modules')).body.modules.map((m: { id: string }) => m.id)).toEqual(['home', 'learn']);
    // Bob has no access to that vault: no Lernen for him.
    expect((await bob.get('/modules')).body.modules.map((m: { id: string }) => m.id)).toEqual(['home']);
    // Switched off again: gone.
    await alice.put(`/vaults/${v}/settings`, { course: { enabled: false } });
    expect((await alice.get('/modules')).body.modules.map((m: { id: string }) => m.id)).toEqual(['home']);
  });

  it('the manifest schema refuses odd ids, a too new API version and unknown fields', () => {
    const ok = { id: 'notes-plus', version: '1.2.0', apiVersion: 1, name: 'Notizen+', icon: 'notebook' };
    expect(moduleManifestSchema.safeParse(ok).success).toBe(true);
    expect(moduleManifestSchema.safeParse({ ...ok, id: 'Bad_Id' }).success).toBe(false);
    expect(moduleManifestSchema.safeParse({ ...ok, apiVersion: 2 }).success).toBe(false);
    expect(moduleManifestSchema.safeParse({ ...ok, evil: true }).success).toBe(false);
    expect(moduleManifestSchema.safeParse({ ...ok, provides: ['learn@1'], permissions: ['net:example.org'] }).success).toBe(true);
  });
});
