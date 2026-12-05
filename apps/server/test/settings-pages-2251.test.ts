import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25.1 (Prüfbericht P2-a): /auth/me tells how many optional pages of Einstellungen › Ask AI (live mode, images,
 * memory) the user gets – the same as the AI config says later, so the settings list never guesses.
 */
vi.setConfig({ testTimeout: 30_000 });

let server: TestServer;
let admin: Client;
let alice: Client;

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
});
afterAll(() => server.close());

/** The optional pages as the settings dialog counts them from the config. */
async function fromConfig(c: Client) {
  const cfg = (await c.get('/ai/config')).body;
  return (cfg.live ? 1 : 0) + (cfg.imageGen ? 1 : 0) + (cfg.memory ? 1 : 0);
}

describe('optional Ask AI settings pages in /auth/me', () => {
  it('match the config: memory on and off', async () => {
    await admin.put('/admin/ai/settings', { memory: true });
    const on = (await alice.get('/auth/me')).body;
    expect(on.user.id).toBeTruthy();
    expect(on.aiSettingsPages).toBe(await fromConfig(alice));
    await admin.put('/admin/ai/settings', { memory: false });
    const off = (await alice.get('/auth/me')).body.aiSettingsPages;
    expect(off).toBe(await fromConfig(alice));
    expect(off).toBe(on.aiSettingsPages - 1);
  });

  it('Ask AI off: none', async () => {
    await admin.put('/admin/ai/settings', { enabled: false });
    expect((await alice.get('/auth/me')).body.aiSettingsPages).toBe(0);
    await admin.put('/admin/ai/settings', { enabled: true });
  });
});
