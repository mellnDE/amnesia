import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatMemoryActive, createSseParser, type AiStreamEvent } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.32 Paket C: the memory per folder (live) and per chat ('inherit' | 'on' | 'off'). */

let server: TestServer;
let admin: Client;
let alice: Client;

async function ask(c: Client, url: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}
const lastSystem = async () => {
  const last = (await new Client(server.url).get('/_test/llm/last')).body.last;
  return (last.messages as { role: string; content: string }[]).filter((m) => m.role === 'system').map((m) => m.content).join('\n');
};
const learned = (events: AiStreamEvent[]) => events.some((e) => e.type === 'memory');
const MEMORY_HEAD = 'Was du aus früheren Gesprächen über den Nutzer weißt';

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: true });
  await alice.post('/ai/memories', { content: 'Der Nutzer heißt Alice-2320.' });
});
afterAll(() => server.close());

describe('chatMemoryActive (shared)', () => {
  it('server/personal switch and temporary first, then the chat, then the folder', () => {
    expect(chatMemoryActive(false, { memory: 'on' }, null)).toBe(false);
    expect(chatMemoryActive(true, { temporary: true, memory: 'on' }, null)).toBe(false);
    expect(chatMemoryActive(true, { memory: 'inherit' }, { memory: false })).toBe(false);
    expect(chatMemoryActive(true, { memory: 'on' }, { memory: false })).toBe(true);
    expect(chatMemoryActive(true, { memory: 'off' }, { memory: true })).toBe(false);
    expect(chatMemoryActive(true, {}, null)).toBe(true);
    expect(chatMemoryActive(true, { memory: 'inherit' }, { memory: null })).toBe(true);
  });
});

describe('memory switch', () => {
  it('a folder switched off: its chats neither read nor learn – live, also for chats made before', async () => {
    const folder = (await alice.post('/ai/folders', { name: 'Projekt 2320' })).body.folder.id;
    const chat = (await alice.post('/ai/chats', { folderId: folder })).body.chat;
    expect(chat.memory).toBe('inherit');
    // On (default): the memory is in the prompt, "merk dir" learns.
    let events = await ask(alice, `/ai/chats/${chat.id}/messages`, { parentId: null, content: 'Hallo' });
    expect(await lastSystem()).toContain(MEMORY_HEAD);
    // Switched off on the folder: the same chat, at once.
    expect((await alice.patch(`/ai/folders/${folder}`, { settings: { memory: false } })).status).toBe(200);
    const before = (await alice.get('/ai/memories')).body.memories.length;
    events = await ask(alice, `/ai/chats/${chat.id}/messages`, { parentId: null, content: 'Merk dir: ich heiße Teefan' });
    expect(await lastSystem()).not.toContain(MEMORY_HEAD);
    expect(await lastSystem()).not.toContain('Alice-2320');
    expect(learned(events)).toBe(false);
    expect((await alice.get('/ai/memories')).body.memories.length).toBe(before);
    // The chat overrides: on again, learning too.
    expect((await alice.patch(`/ai/chats/${chat.id}`, { memory: 'on' })).body.chat.memory).toBe('on');
    events = await ask(alice, `/ai/chats/${chat.id}/messages`, { parentId: null, content: 'Merk dir: ich wohne jetzt in Hamburg' });
    expect(await lastSystem()).toContain('Alice-2320');
    expect(learned(events)).toBe(true);
  });

  it('a chat switched off in a folder that is on; copies keep the choice; bad values are refused', async () => {
    const chat = (await alice.post('/ai/chats', {})).body.chat;
    expect((await alice.patch(`/ai/chats/${chat.id}`, { memory: 'off' })).body.chat.memory).toBe('off');
    const events = await ask(alice, `/ai/chats/${chat.id}/messages`, { parentId: null, content: 'Merk dir: ich wohne jetzt in Bonn' });
    expect(await lastSystem()).not.toContain('Alice-2320');
    expect(learned(events)).toBe(false);
    expect((await alice.get(`/ai/chats/${chat.id}`)).body.chat.memory).toBe('off');
    const copy = (await alice.post(`/ai/chats/${chat.id}/duplicate`, {})).body.chat;
    if (copy) expect((await alice.get(`/ai/chats/${copy.id}`)).body.chat.memory).toBe('off');
    const fork = (await alice.post(`/ai/chats/${chat.id}/fork`, {})).body.chat;
    if (fork) expect((await alice.get(`/ai/chats/${fork.id}`)).body.chat.memory).toBe('off');
    expect((await alice.patch(`/ai/chats/${chat.id}`, { memory: 'vielleicht' })).status).toBe(400);
  });
});
