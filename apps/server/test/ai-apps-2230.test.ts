import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_APP_CATEGORIES_MAX, UI_LIMITS, type AiAppCategoryDTO, type AiAppDTO } from '@vault/shared';
import { MIGRATIONS } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.23 (Paket E): "Meine Apps" with own categories, own order, duplicate and "Bearbeiten lassen" with versions. */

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

const VIEW = '{"title":"Testrechner","state":{"a":3},"body":[]}';
const titleOf = (source: string) => (JSON.parse(source) as { title: string }).title;
const list = async (c: Client) => (await c.get('/ai/apps')).body.apps as AiAppDTO[];
const ids = async (c: Client) => (await list(c)).map((a) => a.id);
let tick = 0;
/** A new app; its time is set a second apart from the last one (the same millisecond would leave the order open). */
async function make(c: Client, title: string, kind: 'ui' | 'app' = 'ui', source = VIEW): Promise<AiAppDTO> {
  const app = (await c.post('/ai/apps', { title, kind, source })).body.app as AiAppDTO;
  const at = new Date(Date.UTC(2026, 10, 1, 0, 0, ++tick)).toISOString();
  srv.services.db.run('UPDATE ai_apps SET created_at = ?, updated_at = ? WHERE id = ?', at, at, app.id);
  return { ...app, createdAt: at, updatedAt: at };
}

describe('migration ai_apps_extras', () => {
  it('adds the tables of extras and categories and can run again', () => {
    expect(MIGRATIONS.some((m) => m.includes('CREATE TABLE IF NOT EXISTS ai_app_categories'))).toBe(true);
    // Tables of their own (migrations must be safe to run again – no ALTER TABLE … ADD COLUMN).
    const cols = srv.services.db.all<{ name: string }>('PRAGMA table_info(ai_apps_extras)').map((c) => c.name);
    expect(cols).toEqual(['app_id', 'sort', 'category_id', 'versions_json']);
    const m = MIGRATIONS.find((x) => x.includes('ai_apps_extras'))!;
    expect(m).not.toMatch(/ALTER TABLE/);
    srv.services.db.raw.exec(m);
    const cat = srv.services.db.all<{ name: string }>('PRAGMA table_info(ai_app_categories)').map((c) => c.name);
    expect(cat).toEqual(['id', 'user_id', 'name', 'sort', 'created_at']);
  });
});

describe('categories', () => {
  it('creates, renames, sorts and deletes; deleting keeps the apps without category', async () => {
    const a = (await bob.post('/ai/apps/categories', { name: '  Lernen ' })).body.category as AiAppCategoryDTO;
    expect(a.name).toBe('Lernen');
    const b = (await bob.post('/ai/apps/categories', { name: 'Finanzen' })).body.category as AiAppCategoryDTO;
    expect(b.sort).toBeGreaterThan(a.sort);
    expect((await bob.patch(`/ai/apps/categories/${a.id}`, { name: 'Lernen & Schule' })).body.category.name).toBe('Lernen & Schule');
    const order = (await bob.put('/ai/apps/categories/order', { ids: [b.id, a.id] })).body.categories as AiAppCategoryDTO[];
    expect(order.map((c) => c.id)).toEqual([b.id, a.id]);
    expect(((await bob.get('/ai/apps/categories')).body.categories as AiAppCategoryDTO[]).map((c) => c.name)).toEqual(['Finanzen', 'Lernen & Schule']);

    const app = await make(bob, 'Vokabeln');
    expect(app.categoryId).toBeNull();
    const moved = (await bob.patch(`/ai/apps/${app.id}`, { categoryId: a.id })).body.app as AiAppDTO;
    expect(moved.categoryId).toBe(a.id);
    // Moving keeps the time of the last change (it is no change of the app).
    expect(moved.updatedAt).toBe(app.updatedAt);

    expect((await bob.del(`/ai/apps/categories/${a.id}`)).status).toBe(200);
    expect(((await bob.get(`/ai/apps/${app.id}`)).body.app as AiAppDTO).categoryId).toBeNull();
    expect((await bob.patch(`/ai/apps/categories/${a.id}`, { name: 'X' })).status).toBe(404);
    expect((await bob.del(`/ai/apps/${app.id}`)).status).toBe(200);
    await bob.del(`/ai/apps/categories/${b.id}`);
  });

  it('checks names and the limit', async () => {
    expect((await bob.post('/ai/apps/categories', { name: '   ' })).status).toBe(400);
    expect((await bob.post('/ai/apps/categories', { name: 'x'.repeat(41) })).status).toBe(400);
    const db = srv.services.db;
    const uid = (await eve.get('/auth/me')).body.user.id as string;
    db.transaction(() => {
      for (let i = 0; i < AI_APP_CATEGORIES_MAX; i++) db.run('INSERT INTO ai_app_categories (id, user_id, name, sort, created_at) VALUES (?, ?, ?, ?, ?)', `eve-cat-${i}`, uid, `K${i}`, i, new Date().toISOString());
    });
    expect((await eve.post('/ai/apps/categories', { name: 'Eine zu viel' })).status).toBe(409);
    db.run('DELETE FROM ai_app_categories WHERE user_id = ?', uid);
  });

  it('only the owner sees and changes them; apps go only into own categories', async () => {
    const mine = (await bob.post('/ai/apps/categories', { name: 'Privat' })).body.category as AiAppCategoryDTO;
    const app = await make(bob, 'Geheim');
    expect((await eve.get('/ai/apps/categories')).body.categories).toEqual([]);
    expect((await eve.patch(`/ai/apps/categories/${mine.id}`, { name: 'Meins' })).status).toBe(404);
    expect((await eve.del(`/ai/apps/categories/${mine.id}`)).status).toBe(404);
    // Someone else's category for an own app, or someone else's app.
    const theirs = (await eve.post('/ai/apps/categories', { name: 'Eves' })).body.category as AiAppCategoryDTO;
    expect((await bob.patch(`/ai/apps/${app.id}`, { categoryId: theirs.id })).status).toBe(404);
    expect((await bob.put('/ai/apps/order', { ids: [app.id], move: { id: app.id, categoryId: theirs.id } })).status).toBe(404);
    const eves = await make(eve, 'Eves App');
    expect((await bob.put('/ai/apps/order', { ids: [eves.id], move: { id: eves.id, categoryId: mine.id } })).status).toBe(404);
    expect(((await eve.get(`/ai/apps/${eves.id}`)).body.app as AiAppDTO).categoryId).toBeNull();
    // A reorder with someone else's ids ignores them.
    await bob.put('/ai/apps/order', { ids: [eves.id, app.id] });
    expect(((await eve.get(`/ai/apps/${eves.id}`)).body.app as AiAppDTO).sort).toBeNull();
    // The category order of others stays.
    await bob.put('/ai/apps/categories/order', { ids: [theirs.id, mine.id] });
    expect(((await eve.get('/ai/apps/categories')).body.categories as AiAppCategoryDTO[])[0].sort).toBe(0);
    await bob.del(`/ai/apps/${app.id}`);
    await eve.del(`/ai/apps/${eves.id}`);
    await bob.del(`/ai/apps/categories/${mine.id}`);
    await eve.del(`/ai/apps/categories/${theirs.id}`);
  });
});

describe('own order', () => {
  it('pinned first, then the own order (new ones first), then the newest; a move changes the category', async () => {
    const cat = (await bob.post('/ai/apps/categories', { name: 'Werkzeuge' })).body.category as AiAppCategoryDTO;
    const a = await make(bob, 'A');
    const b = await make(bob, 'B');
    const c = await make(bob, 'C');
    // Unsorted: the newest first.
    expect(await ids(bob)).toEqual([c.id, b.id, a.id]);
    const sorted = (await bob.put('/ai/apps/order', { ids: [a.id, b.id, c.id], move: { id: b.id, categoryId: cat.id } })).body.apps as AiAppDTO[];
    expect(sorted.map((x) => x.id)).toEqual([a.id, b.id, c.id]);
    expect(sorted.find((x) => x.id === b.id)!.categoryId).toBe(cat.id);
    expect(sorted.map((x) => x.sort)).toEqual([0, 1, 2]);
    // A new app comes before the sorted ones; a pinned one stays first.
    const d = await make(bob, 'D');
    expect(await ids(bob)).toEqual([d.id, a.id, b.id, c.id]);
    const before = (await list(bob)).find((x) => x.id === c.id)!.updatedAt;
    const pinned = (await bob.patch(`/ai/apps/${c.id}`, { pinned: true })).body.app as AiAppDTO;
    expect(await ids(bob)).toEqual([c.id, d.id, a.id, b.id]);
    // Pinning is no change: "Zuletzt geändert" keeps its place (2.23, only the own order puts pinned ones first).
    expect(pinned.updatedAt).toBe(before);
    // Saving the state never reorders.
    await bob.patch(`/ai/apps/${a.id}`, { state: { a: 9 } });
    expect(await ids(bob)).toEqual([c.id, d.id, a.id, b.id]);
    // Partial lists: named ones first, the rest in its old order.
    expect(((await bob.put('/ai/apps/order', { ids: [b.id] })).body.apps as AiAppDTO[]).map((x) => x.id)).toEqual([c.id, b.id, d.id, a.id]);
    expect((await bob.put('/ai/apps/order', { ids: 'x' })).status).toBe(400);
    expect((await bob.put('/ai/apps/order', { ids: [], move: { id: 'nope', categoryId: null } })).status).toBe(404);
    for (const x of [a, b, c, d]) await bob.del(`/ai/apps/${x.id}`);
    await bob.del(`/ai/apps/categories/${cat.id}`);
  });
});

describe('duplicate', () => {
  it('copies source, state, category and versions right after the original, without the answer block', async () => {
    const cat = (await bob.post('/ai/apps/categories', { name: 'Kopien' })).body.category as AiAppCategoryDTO;
    const a = await make(bob, 'Original');
    const b = await make(bob, 'Danach');
    await bob.put('/ai/apps/order', { ids: [a.id, b.id] });
    await bob.patch(`/ai/apps/${a.id}`, { state: { a: 7 }, categoryId: cat.id, pinned: true });
    const res = await bob.post(`/ai/apps/${a.id}/duplicate`, {});
    expect(res.status).toBe(200);
    const copy = res.body.app as AiAppDTO;
    expect(copy).toMatchObject({ title: 'Original (Kopie)', kind: 'ui', source: VIEW, state: { a: 7 }, categoryId: cat.id, pinned: false, sort: 1 });
    expect(copy.id).not.toBe(a.id);
    const named = (await bob.post(`/ai/apps/${a.id}/duplicate`, { title: 'Zweite' })).body.app as AiAppDTO;
    expect(named.title).toBe('Zweite');
    // The original stays first (pinned), then the copies right behind it, then the rest.
    const after = await list(bob);
    expect(after.map((x) => x.id)).toEqual([a.id, named.id, copy.id, b.id]);
    expect((await eve.post(`/ai/apps/${a.id}/duplicate`, {})).status).toBe(404);
    for (const x of [a, b, copy, named]) await bob.del(`/ai/apps/${x.id}`);
    await bob.del(`/ai/apps/categories/${cat.id}`);
  });
});

describe('Bearbeiten lassen with versions', () => {
  it('keeps the original as version 1, shows the new one, switches and keeps the state', async () => {
    const app = await make(bob, 'Rechner');
    await bob.patch(`/ai/apps/${app.id}`, { state: { a: 5 } });
    const res = await bob.post(`/ai/apps/${app.id}/edit`, { ask: 'Mach den Titel anders' });
    expect(res.status).toBe(200);
    const v2 = res.body.app as AiAppDTO;
    expect(titleOf(v2.source)).toBe('Testrechner (geändert)');
    expect(v2.versions).toEqual({ count: 2, current: 1, asks: ['Mach den Titel anders'] });
    // The state stays (the view keeps the values whose variables still exist).
    expect(v2.state).toEqual({ a: 5 });
    // The next change builds on the version shown.
    const v3 = (await bob.post(`/ai/apps/${app.id}/edit`, { ask: 'noch mal' })).body.app as AiAppDTO;
    expect(titleOf(v3.source)).toBe('Testrechner (geändert) (geändert)');
    expect(v3.versions).toMatchObject({ count: 3, current: 2 });
    // Back to the original and forth again.
    const back = (await bob.put(`/ai/apps/${app.id}/version`, { index: 0 })).body.app as AiAppDTO;
    expect(back.source).toBe(VIEW);
    expect(back.versions).toMatchObject({ count: 3, current: 0 });
    expect(((await bob.put(`/ai/apps/${app.id}/version`, { index: 2 })).body.app as AiAppDTO).source).toBe(v3.source);
    expect((await bob.put(`/ai/apps/${app.id}/version`, { index: 3 })).status).toBe(404);
    expect((await bob.put(`/ai/apps/${app.id}/version`, { index: -1 })).status).toBe(400);
    // The list and the start page widget read the version shown.
    expect((await list(bob)).find((x) => x.id === app.id)!.source).toBe(v3.source);
    await bob.del(`/ai/apps/${app.id}`);
  });

  it('keeps at most the limit of versions, the original first', async () => {
    const app = await make(bob, 'Viele');
    let last: AiAppDTO = app;
    for (let i = 0; i < UI_LIMITS.versions + 1; i++) last = (await bob.post(`/ai/apps/${app.id}/edit`, { ask: `Änderung ${i}` })).body.app;
    expect(last.versions!.count).toBe(UI_LIMITS.versions);
    expect(last.versions!.current).toBe(UI_LIMITS.versions - 1);
    expect(((await bob.put(`/ai/apps/${app.id}/version`, { index: 0 })).body.app as AiAppDTO).source).toBe(VIEW);
    await bob.del(`/ai/apps/${app.id}`);
  });

  it('changes mini apps, refuses broken answers and keeps nothing of them', async () => {
    const mini = await make(bob, 'Zähler', 'app', '<title>Zähler</title><p>1</p>');
    const ok = (await bob.post(`/ai/apps/${mini.id}/edit`, { ask: 'anders' })).body.app as AiAppDTO;
    expect(ok.source).toContain('<title>Zähler (geändert)</title>');
    const view = await make(bob, 'Kaputt');
    expect((await bob.post(`/ai/apps/${view.id}/edit`, { ask: 'kaputt-einmal' })).status).toBe(200);
    const always = await bob.post(`/ai/apps/${view.id}/edit`, { ask: 'kaputt-immer' });
    expect(always.status).toBe(400);
    expect(((await bob.get(`/ai/apps/${view.id}`)).body.app as AiAppDTO).versions!.count).toBe(2);
    await bob.del(`/ai/apps/${mini.id}`);
    await bob.del(`/ai/apps/${view.id}`);
  });

  it('only for the owner, checked input, the admin switches apply', async () => {
    const app = await make(bob, 'Meins');
    expect((await eve.post(`/ai/apps/${app.id}/edit`, { ask: 'x' })).status).toBe(404);
    expect((await eve.put(`/ai/apps/${app.id}/version`, { index: 0 })).status).toBe(404);
    expect((await bob.post(`/ai/apps/${app.id}/edit`, { ask: '   ' })).status).toBe(400);
    expect((await bob.post(`/ai/apps/${app.id}/edit`, { ask: 'x', modelId: 'gibt-es-nicht' })).status).toBe(403);
    // Without versions there is nothing to switch to.
    expect((await bob.put(`/ai/apps/${app.id}/version`, { index: 0 })).status).toBe(404);
    await owner.put('/admin/ai/settings', { tools: { uiEnabled: false } });
    try {
      expect((await bob.post(`/ai/apps/${app.id}/edit`, { ask: 'x' })).status).toBe(403);
    } finally {
      await owner.put('/admin/ai/settings', { tools: { uiEnabled: true } });
    }
    // A source of its own (PATCH) is a new original: the versions go.
    await bob.post(`/ai/apps/${app.id}/edit`, { ask: 'x' });
    expect(((await bob.patch(`/ai/apps/${app.id}`, { source: VIEW })).body.app as AiAppDTO).versions).toBeNull();
    await bob.del(`/ai/apps/${app.id}`);
  });
});
