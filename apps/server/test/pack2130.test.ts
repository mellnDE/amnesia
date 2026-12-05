import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.13.0: every place of a search in a note, folders of Ask AI with settings, Claude Code uninstall. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true });
});
afterAll(() => server.close());

/** A model list for the folder presets (no answers needed). */
async function models(): Promise<{ a: string; b: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'modell-a' }, { id: 'modell-b' }] }));
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const url = `http://127.0.0.1:${(srv.address() as any).port}`;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Test', type: 'openai', baseUrl: url, apiKey: 'sk-x' })).body.connection;
  const list = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  const [a, b] = list;
  await admin.patch(`/admin/ai/models/${a.id}`, { enabled: true, isDefault: true });
  // b only for the admin: alice may not use it.
  await admin.patch(`/admin/ai/models/${b.id}`, { enabled: true, access: 'restricted', users: [] });
  return { a: a.id, b: b.id, close: () => srv.close() };
}

describe('Ask AI folders with presets', () => {
  it('stores the presets, refuses models the user may not use and other users\' folders', async () => {
    const m = await models();
    try {
      const folder = (await alice.post('/ai/folders', { name: 'Projekt', settings: { modelId: m.a, think: true, effort: 'high', webSearch: false, systemPrompt: 'Antworte knapp.', params: { contextLength: 8192, temperature: null } } })).body.folder;
      expect(folder.settings).toEqual({ modelId: m.a, think: true, effort: 'high', webSearch: false, systemPrompt: 'Antworte knapp.', params: { contextLength: 8192 } });
      expect((await alice.get('/ai/chats')).body.folders.find((f: any) => f.id === folder.id).settings.effort).toBe('high');
      // A partial change keeps the rest; null clears a value.
      const patched = (await alice.patch(`/ai/folders/${folder.id}`, { settings: { think: null, params: { temperature: 0.3 } } })).body.folder;
      expect(patched.settings).toEqual({ modelId: m.a, effort: 'high', webSearch: false, systemPrompt: 'Antworte knapp.', params: { contextLength: 8192, temperature: 0.3 } });
      expect((await alice.patch(`/ai/folders/${folder.id}`, { settings: { modelId: m.b } })).status).toBe(403);
      expect((await bob.patch(`/ai/folders/${folder.id}`, { name: 'Fremd' })).status).toBe(404);
      expect((await bob.post('/ai/chats', { folderId: folder.id })).status).toBe(404);
      expect((await alice.patch(`/ai/folders/${folder.id}`, { settings: { effort: 'turbo' } })).status).toBe(400);

      // A new chat in the folder copies model and parameters; the instructions apply live (2.19, K3), not copied.
      const chat = (await alice.post('/ai/chats', { folderId: folder.id })).body.chat;
      expect(chat).toMatchObject({ folderId: folder.id, modelId: m.a, systemPrompt: '', params: { contextLength: 8192, temperature: 0.3 } });
      const loose = (await alice.post('/ai/chats', {})).body.chat;
      expect(loose).toMatchObject({ folderId: null, systemPrompt: '', params: { contextLength: null, temperature: null } });
      // Moving it into the folder changes nothing but the folder; changing the folder leaves existing chats alone.
      await alice.patch(`/ai/chats/${loose.id}`, { folderId: folder.id });
      expect((await alice.get(`/ai/chats/${loose.id}`)).body.chat).toMatchObject({ folderId: folder.id, systemPrompt: '' });
      await alice.patch(`/ai/folders/${folder.id}`, { settings: { systemPrompt: 'Neu.' } });
      expect((await alice.get(`/ai/chats/${chat.id}`)).body.chat.systemPrompt).toBe('');
      // An explicit model wins over the folder's.
      expect((await alice.post('/ai/chats', { folderId: folder.id, modelId: m.a })).body.chat.modelId).toBe(m.a);
      // Clearing the template.
      const cleared = (await alice.patch(`/ai/folders/${folder.id}`, { settings: { modelId: null, effort: null, webSearch: null, systemPrompt: '', params: { contextLength: null, temperature: null } } })).body.folder;
      expect(cleared.settings).toEqual({});
    } finally {
      m.close();
    }
  });
});

describe('search lists every place of a note', () => {
  it('returns one snippet per place with its number, also in the start page search', async () => {
    const v = (await alice.post('/vaults', { name: 'Obst' })).body.vault.id as string;
    const filler = 'Lorem ipsum dolor sit amet. '.repeat(6);
    const text = `---\ntags: obst\n---\nEin Apfel am Anfang.\n\n${filler}\n\nIn der Mitte ein <Apfel>.\n\n${filler}\n\nAm Ende: Apfel und Birne.`;
    await alice.post(`/vaults/${v}/files`, { path: 'Obst.md', type: 'file', content: text });
    await alice.post(`/vaults/${v}/files`, { path: 'Andere.md', type: 'file', content: 'Nur Birne.' });

    const hits = (await alice.get(`/vaults/${v}/search?q=apfel`)).body.hits;
    expect(hits.map((h: any) => h.path)).toEqual(['Obst.md']);
    const h = hits[0];
    expect(h.total).toBe(3);
    expect(h.matches.map((m: any) => m.nth)).toEqual([0, 1, 2]);
    expect(h.matches[1].snippet).toContain('&lt;<mark>Apfel</mark>&gt;');
    expect(h.snippet).toBe(h.matches[0].snippet);

    const global = (await alice.get('/vaults/search?q=apfel')).body;
    const mine = (global.results ?? global).find((r: any) => r.vault.id === v);
    expect(mine.hits[0].matches).toHaveLength(3);

    // A phrase in quotes, several words as phrase.
    expect((await alice.get(`/vaults/${v}/search?q=${encodeURIComponent('"apfel und birne"')}`)).body.hits[0].matches).toHaveLength(1);
    // Not side by side: each word counts (3 × Apfel, 1 × Birne).
    expect((await alice.get(`/vaults/${v}/search?q=${encodeURIComponent('apfel birne')}`)).body.hits[0].total).toBe(4);
    expect((await alice.get(`/vaults/${v}/search?q=${encodeURIComponent('ende apfel')}`)).body.hits[0].total).toBe(1);
  });
});
