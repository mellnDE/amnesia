import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chatSnippet } from '../src/services/ai/ai-service.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.10.1: Spotlight finds the user's own Ask AI chats (`/ai/search`), the setting `spotlight.searchChats`. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true });
});
afterAll(() => server.close());

/** A chat with one message, written straight into the database (no model needed). */
async function chat(c: Client, title: string, content: string, extra: { temporary?: boolean } = {}) {
  const id = (await c.post('/ai/chats', { title, ...extra })).body.chat.id as string;
  server.services.db.run("INSERT INTO ai_messages (id, chat_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)", `m-${id}`, id, content, new Date().toISOString());
  return id;
}

describe('chat search', () => {
  it('finds own chats by title and message, without archived, temporary and other users\' chats', async () => {
    const rezept = await chat(alice, 'Kochen', 'Wie backe ich einen <Apfelkuchen> mit Zimt?');
    const titel = await chat(alice, 'Apfelkuchen-Plan', 'Etwas anderes');
    const archived = await chat(alice, 'Alt', 'Apfelkuchen von früher');
    await alice.patch(`/ai/chats/${archived}`, { archived: true });
    await chat(alice, 'Temp', 'Apfelkuchen temporär', { temporary: true });
    await chat(bob, 'Bob', 'Apfelkuchen von Bob');

    const hits = (await alice.get('/ai/search?q=apfelkuchen')).body.hits;
    expect(hits.map((h: any) => h.id).sort()).toEqual([rezept, titel].sort());
    const h = hits.find((x: any) => x.id === rezept);
    expect(h.title).toBe('Kochen');
    // Escaped text, the match marked.
    expect(h.snippet).toContain('&lt;<mark>Apfelkuchen</mark>&gt;');
    expect((await alice.get('/ai/search?q=a')).body.hits).toEqual([]);
    // Wildcards are taken literally.
    expect((await alice.get('/ai/search?q=%25%25')).body.hits).toEqual([]);
  });

  it('needs Ask AI', async () => {
    // Own rights only (out of „Standard“, which has Ask AI on a fresh server).
    const carol = await createUser(admin, server, 'carol', { capabilities: [] });
    expect((await carol.get('/ai/search?q=apfel')).status).toBe(403);
  });

  it('cuts long messages round the match', () => {
    const s = chatSnippet(`${'a '.repeat(100)}Treffer ${'b '.repeat(100)}`, 'treffer');
    expect(s.startsWith('…')).toBe(true);
    expect(s.endsWith('…')).toBe(true);
    expect(s).toContain('<mark>Treffer</mark>');
    expect(s.length).toBeLessThan(200);
  });

  it('shows plain text instead of markdown', () => {
    expect(chatSnippet('## Antwort\n- Die **Hauptstadt** ist [Paris](https://x.y) und `code`', 'paris')).toBe('Antwort Die Hauptstadt ist <mark>Paris</mark> und code');
  });

  it('is on by default and can be switched off', async () => {
    expect((await alice.get('/auth/me/settings')).body.settings.spotlight?.searchChats ?? true).toBe(true);
    expect((await alice.patch('/auth/me/settings', { spotlight: { searchChats: false } })).status).toBe(200);
    expect((await alice.get('/auth/me/settings')).body.settings.spotlight.searchChats).toBe(false);
  });
});
