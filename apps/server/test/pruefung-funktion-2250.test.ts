import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, leaveDefaultGroup, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25, Prüfrunde „Funktion“ (R3-Fxx): faults found while playing the new features through in the real app, each with
 * its test.
 */

let server: TestServer;
let admin: Client;
let ben: Client;

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  ben = await createUser(admin, server, 'ben', { capabilities: [] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
});
afterAll(() => server.close());

const upload = (c: Client, name: string, size: number) =>
  fetch(`${server.url}/api/v1/ai/files?name=${name}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(size, 65) }).then(async (r) => ({ status: r.status, body: await r.json() }));

describe('R3-F04: quota of a group and attachments not sent yet', () => {
  it('says that unsent attachments fill the space instead of "0 MB of 1 MB"', async () => {
    const benId = (await ben.get('/auth/me')).body.user.id;
    const g = (await admin.post('/admin/groups', { name: 'Kinder' })).body.group;
    await admin.put(`/admin/groups/${g.id}/members/${benId}`);
    await leaveDefaultGroup(admin, benId);
    await admin.patch(`/admin/groups/${g.id}/policy`, { capabilities: ['ai.use'], aiQuotaMb: 1 });
    expect((await upload(ben, 'a.txt', 600_000)).status).toBe(200);
    const second = await upload(ben, 'b.txt', 600_000);
    expect(second.status).toBe(400);
    expect(second.body.message).toContain('in noch nicht gesendeten Anhängen');
    expect(second.body.message).not.toContain('ist voll (0 MB');
  });
});
