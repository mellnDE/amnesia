import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_APPS_MAX, UI_LIMITS, createSseParser, splitUiBlocks } from '@vault/shared';
import { MIGRATIONS } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.20 extra 3: the gallery "Meine Apps" – rights, limits, origin check, what survives a deleted chat or user. */

let srv: TestServer;
let owner: Client;
let bob: Client;
let eve: Client;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  eve = await createUser(owner, srv, 'eve', { capabilities: ['ai.use'] });
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
});
afterAll(() => srv?.close());

/** A chat with an answer holding a view (mock "zeig-ansicht"). */
async function answerWithView(c: Client) {
  const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'zeig-ansicht bitte' }) });
  let done: { id: string; content: string } | null = null;
  let user = '';
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as { type: string; message?: { id: string; content: string }; userMessage?: { id: string } };
    if (ev.type === 'done') done = ev.message!;
    if (ev.type === 'meta') user = ev.userMessage!.id;
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done: end } = await reader.read();
    if (end) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  const answer = done! as { id: string; content: string };
  const block = splitUiBlocks(answer.content).find((s) => s.kind === 'ui')!;
  return { chat, answer, user, source: block.kind === 'md' ? '' : block.source };
}

describe('ai_apps', () => {
  it('has a migration that creates the table', () => {
    expect(MIGRATIONS.some((m) => m.includes('CREATE TABLE IF NOT EXISTS ai_apps'))).toBe(true);
    const cols = srv.services.db.all<{ name: string }>('PRAGMA table_info(ai_apps)').map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['id', 'user_id', 'title', 'kind', 'source', 'state_json', 'chat_id', 'message_id', 'block', 'pinned', 'created_at', 'updated_at']));
  });

  it('pins a view from an answer, lists, patches and deletes it (owner only)', async () => {
    const { chat, answer, source, user } = await answerWithView(bob);
    expect(source).toContain('"body"');
    const created = await bob.post('/ai/apps', { title: 'Rechner', kind: 'ui', source, state: { a: 3 }, origin: { messageId: answer.id, block: 0 } });
    expect(created.status).toBe(200);
    const app = created.body.app;
    expect(app).toMatchObject({ title: 'Rechner', kind: 'ui', state: { a: 3 }, pinned: false, origin: { chatId: chat, messageId: answer.id, block: 0 } });
    expect(typeof app.chatTitle).toBe('string');
    // The same block again (second click, another tab): the existing app, no copy.
    const again = await bob.post('/ai/apps', { title: 'Rechner 2', kind: 'ui', source, origin: { messageId: answer.id, block: 0 } });
    expect(again.body.app.id).toBe(app.id);

    // Someone else's answer as origin, or a question instead of an answer.
    expect((await eve.post('/ai/apps', { title: 'X', kind: 'ui', source, origin: { messageId: answer.id, block: 0 } })).status).toBe(404);
    expect((await bob.post('/ai/apps', { title: 'X', kind: 'ui', source, origin: { messageId: user, block: 0 } })).status).toBe(400);
    expect((await bob.post('/ai/apps', { title: 'X', kind: 'ui', source, origin: { messageId: 'nope', block: 0 } })).status).toBe(404);

    // Others see nothing of it.
    expect((await eve.get('/ai/apps')).body.apps).toHaveLength(0);
    expect((await eve.get(`/ai/apps/${app.id}`)).status).toBe(404);
    expect((await eve.patch(`/ai/apps/${app.id}`, { title: 'Meins' })).status).toBe(404);
    expect((await eve.del(`/ai/apps/${app.id}`)).status).toBe(404);

    // Pinned first; state saves do not reorder.
    const second = (await bob.post('/ai/apps', { title: 'Zweite', kind: 'app', source: '<h1>Hi</h1>' })).body.app;
    expect(second.origin).toBeNull();
    expect((await bob.get('/ai/apps')).body.apps.map((a: { id: string }) => a.id)).toEqual([second.id, app.id]);
    const pinned = await bob.patch(`/ai/apps/${app.id}`, { pinned: true, title: '  Zinsrechner ' });
    expect(pinned.body.app).toMatchObject({ pinned: true, title: 'Zinsrechner' });
    const before = pinned.body.app.updatedAt;
    const st = await bob.patch(`/ai/apps/${app.id}`, { state: { a: 5 } });
    expect(st.body.app).toMatchObject({ state: { a: 5 }, updatedAt: before });
    expect((await bob.get('/ai/apps')).body.apps.map((a: { id: string }) => a.id)).toEqual([app.id, second.id]);
    expect((await bob.patch(`/ai/apps/${app.id}`, { state: null })).body.app.state).toBeNull();

    expect((await bob.del(`/ai/apps/${second.id}`)).status).toBe(200);
    expect((await bob.get(`/ai/apps/${second.id}`)).status).toBe(404);

    // The chat goes, the app stays without origin (like a saved note).
    expect((await bob.del(`/ai/chats/${chat}`)).status).toBe(200);
    const kept = (await bob.get(`/ai/apps/${app.id}`)).body.app;
    expect(kept).toMatchObject({ title: 'Zinsrechner', origin: null, chatTitle: null, source });
  });

  it('checks the limits', async () => {
    const big = 'x'.repeat(UI_LIMITS.uiSource + 1);
    expect((await bob.post('/ai/apps', { title: 'Groß', kind: 'ui', source: big })).status).toBe(400);
    // A mini app may be larger than a view.
    const ok = await bob.post('/ai/apps', { title: 'Groß', kind: 'app', source: big });
    expect(ok.status).toBe(200);
    expect((await bob.post('/ai/apps', { title: 'Zu groß', kind: 'app', source: 'x'.repeat(UI_LIMITS.appSource + 1) })).status).toBe(400);
    expect((await bob.post('/ai/apps', { title: 'Stand', kind: 'ui', source: '{}', state: { s: 'y'.repeat(UI_LIMITS.state) } })).status).toBe(400);
    expect((await bob.patch(`/ai/apps/${ok.body.app.id}`, { state: { s: 'y'.repeat(UI_LIMITS.state) } })).status).toBe(400);
    // A new source must fit the app's own kind.
    const view = (await bob.post('/ai/apps', { title: 'V', kind: 'ui', source: '{}' })).body.app;
    expect((await bob.patch(`/ai/apps/${view.id}`, { source: big })).status).toBe(400);
    expect((await bob.post('/ai/apps', { title: '', kind: 'ui', source: '{}' })).status).toBe(400);
    expect((await bob.post('/ai/apps', { title: 'Art', kind: 'html', source: '{}' })).status).toBe(400);
  });

  it(`keeps at most ${AI_APPS_MAX} apps per user`, async () => {
    const db = srv.services.db;
    const uid = (await eve.get('/auth/me')).body.user.id as string;
    const t = new Date().toISOString();
    db.transaction(() => {
      for (let i = 0; i < AI_APPS_MAX; i++) db.run("INSERT INTO ai_apps (id, user_id, title, kind, source, created_at, updated_at) VALUES (?, ?, 'a', 'ui', '{}', ?, ?)", `eve-${i}`, uid, t, t);
    });
    expect((await eve.post('/ai/apps', { title: 'Eine zu viel', kind: 'ui', source: '{}' })).status).toBe(409);
    // Others are not affected.
    expect((await bob.post('/ai/apps', { title: 'Noch eine', kind: 'ui', source: '{}' })).status).toBe(200);
  });

  it('marks kinds the admin switched off and refuses new ones', async () => {
    const app = (await bob.post('/ai/apps', { title: 'Spiel', kind: 'app', source: '<p>x</p>' })).body.app;
    await owner.put('/admin/ai/settings', { tools: { appsEnabled: false } });
    try {
      expect((await bob.post('/ai/apps', { title: 'Spiel 2', kind: 'app', source: '<p>x</p>' })).status).toBe(403);
      expect((await bob.get(`/ai/apps/${app.id}`)).body.app.off).toBe(true);
      const views = (await bob.get('/ai/apps')).body.apps.filter((a: { kind: string }) => a.kind === 'ui');
      expect(views.every((a: { off?: boolean }) => !a.off)).toBe(true);
    } finally {
      await owner.put('/admin/ai/settings', { tools: { appsEnabled: true } });
    }
  });

  it('needs ai.use and goes with its user', async () => {
    // Own rights only (out of „Standard“, which has Ask AI on a fresh server).
    const carol = await createUser(owner, srv, 'carol', { capabilities: [] });
    expect((await carol.get('/ai/apps')).status).toBe(403);
    expect((await carol.post('/ai/apps', { title: 'X', kind: 'ui', source: '{}' })).status).toBe(403);
    const uid = (await eve.get('/auth/me')).body.user.id as string;
    expect((await owner.del(`/admin/users/${uid}`)).status).toBe(200);
    expect(srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_apps WHERE user_id = ?', uid)!.n).toBe(0);
  });
});
