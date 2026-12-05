import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiAttachment } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.26 (T1): a temporary chat already under way can be kept – it becomes a normal chat in place. */
describe('keeping a temporary chat (T1)', () => {
  let srv: TestServer;
  let owner: Client;
  let bob: Client;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  });
  afterAll(async () => {
    await srv?.close();
  });

  const db = () => srv.services.db;
  const chat = async (c = owner, body: Record<string, unknown> = {}) => (await c.post('/ai/chats', body)).body.chat.id as string;
  const upload = async (name: string, data: string | Buffer, c = owner, q = '') => c.req('POST', `/ai/files?name=${encodeURIComponent(name)}${q}`, Buffer.isBuffer(data) ? data : Buffer.from(data));
  const send = async (chatId: string, attachments: string[] = [], c = owner) => {
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'Hallo', attachments }),
    });
    return { status: res.status, text: await res.text() };
  };
  const listed = async (id: string, c = owner) => ((await c.get('/ai/chats')).body.chats as { id: string }[]).some((x) => x.id === id);

  it('keeps the chat in place: same id, same messages, listed, no longer temporary', async () => {
    const id = await chat(owner, { temporary: true });
    expect((await send(id)).status).toBe(200);
    expect(await listed(id)).toBe(false);
    const before = (await owner.get(`/ai/chats/${id}`)).body.chat;
    const r = await owner.post(`/ai/chats/${id}/keep`);
    expect(r.status).toBe(200);
    expect(r.body.chat.id).toBe(id);
    expect(r.body.chat.temporary).toBe(false);
    expect(r.body.chat.messages.map((m: { id: string }) => m.id)).toEqual(before.messages.map((m: { id: string }) => m.id));
    expect(await listed(id)).toBe(true);
    // Keeping a normal chat changes nothing.
    expect((await owner.post(`/ai/chats/${id}/keep`)).body.chat.temporary).toBe(false);
  });

  it('is not removed by the cleanup of temporary chats any more', async () => {
    const id = await chat(owner, { temporary: true });
    await owner.post(`/ai/chats/${id}/keep`);
    db().run("UPDATE ai_chats SET updated_at = '2000-01-01T00:00:00.000Z', created_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", id);
    (srv.services.ai as unknown as { cleanup: () => void }).cleanup();
    expect(db().get('SELECT 1 FROM ai_chats WHERE id = ?', id)).toBeTruthy();
  });

  it('its files join the library and stay after deleting the chat', async () => {
    const id = await chat(owner, { temporary: true });
    const f = (await upload('behalten.txt', 'BEHALTEN', owner, '&temporary=1')).body.file as AiAttachment;
    expect((await send(id, [f.id])).status).toBe(200);
    expect(db().get('SELECT 1 FROM ai_library WHERE file_id = ?', f.id)).toBeUndefined();
    await owner.post(`/ai/chats/${id}/keep`);
    expect(db().get<{ origin: string }>('SELECT origin FROM ai_library WHERE file_id = ?', f.id)).toEqual({ origin: 'upload' });
    expect(db().get('SELECT 1 FROM ai_file_uses WHERE file_id = ? AND chat_id = ?', f.id, id)).toBeTruthy();
    await owner.del(`/ai/chats/${id}`);
    expect(db().get('SELECT 1 FROM ai_files WHERE id = ?', f.id)).toBeTruthy();
  });

  it('refuses when the files would go past the library space – the chat stays temporary', async () => {
    await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } });
    try {
      const id = await chat(owner, { temporary: true });
      const f = (await upload('gross.txt', Buffer.from('x'.repeat(1100 * 1024)), owner, '&temporary=1')).body.file as AiAttachment;
      expect((await send(id, [f.id])).status).toBe(200);
      const r = await owner.post(`/ai/chats/${id}/keep`);
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/Speicherplatz/);
      expect(db().get<{ temporary: number }>('SELECT temporary FROM ai_chats WHERE id = ?', id)).toEqual({ temporary: 1 });
    } finally {
      await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
    }
  });

  it("someone else's chat is not found", async () => {
    const id = await chat(owner, { temporary: true });
    expect((await bob.post(`/ai/chats/${id}/keep`)).status).toBe(404);
    expect(db().get<{ temporary: number }>('SELECT temporary FROM ai_chats WHERE id = ?', id)).toEqual({ temporary: 1 });
  });
});
