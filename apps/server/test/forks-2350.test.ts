import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiChatDTO, AiChatForks } from '@vault/shared';
import { MIGRATIONS } from '../src/db.js';
import { forkTitle } from '../src/services/ai/chat-store.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.35 (P1b): a fork of a fork. Every fork knows the first chat of its line (`root_chat_id`) and its path ("1.2"); the
 * bar shows the whole line from any of its chats, titles read "X · Fork 1.2" instead of "X (Fork) (Fork)", and a fork
 * of someone else is shown with owner, date and path only (S-233). Old rows are filled by the migration.
 */

describe('fork lines (2.35 P1b)', () => {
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
    bob = await createUser(owner, srv, 'bob', { displayName: 'Bob Berg', capabilities: ['ai.use'] });
  });
  afterAll(async () => {
    await srv?.close();
  });

  const db = () => srv.services.db;
  const store = () => (srv.services.ai as unknown as { chatStore: { chatAccess: (u: { id: string }, c: string) => string | null } }).chatStore;
  const me = async (c: Client) => (await c.get('/auth/me')).body.user.id as string;
  const chat = async (c: Client, title: string) => (await c.post('/ai/chats', { title })).body.chat.id as string;
  const fork = async (id: string, c = owner) => (await c.post(`/ai/chats/${id}/fork`, {})).body.chat as AiChatDTO;
  const bar = async (id: string, c = owner) => (await c.get(`/ai/chats/${id}/forks`)).body as AiChatForks;

  it('titles: the source title without earlier fork endings, plus the path', () => {
    expect(forkTitle('Reiseplan', '1')).toBe('Reiseplan · Fork 1');
    expect(forkTitle('Reiseplan · Fork 1', '1.2')).toBe('Reiseplan · Fork 1.2');
    expect(forkTitle('Heizung (Fork) (Fork)', '3')).toBe('Heizung · Fork 3');
    expect(forkTitle('', '1')).toBe('Chat · Fork 1');
    expect(forkTitle('x'.repeat(300), '1.2.3')).toHaveLength(200);
    expect(forkTitle('Variante Berlin', '1.1')).toBe('Variante Berlin · Fork 1.1');
  });

  it('a fork of a fork: numbered path, the whole line from every chat of it', async () => {
    const root = await chat(owner, 'Reiseplan');
    const f1 = await fork(root);
    const f2 = await fork(root);
    const f11 = await fork(f1.id);
    const f12 = await fork(f1.id);
    expect([f1.title, f2.title, f11.title, f12.title]).toEqual(['Reiseplan · Fork 1', 'Reiseplan · Fork 2', 'Reiseplan · Fork 1.1', 'Reiseplan · Fork 1.2']);
    // The direct source stays the source (the "Fork ab hier" line names it).
    expect(f12.forkOf).toMatchObject({ chatId: f1.id, title: 'Reiseplan · Fork 1' });
    for (const id of [root, f1.id, f12.id]) {
      const b = await bar(id);
      expect(b.original).toMatchObject({ id: root, title: 'Reiseplan', current: id === root });
      expect(b.forks.map((f) => [f.id, f.path])).toEqual([
        [f1.id, '1'],
        [f2.id, '2'],
        [f11.id, '1.1'],
        [f12.id, '1.2'],
      ]);
      expect(b.forks.filter((f) => f.current).map((f) => f.id)).toEqual(id === root ? [] : [id]);
    }
  });

  it('a fork in between deleted: the line keeps its original and paths; a new fork goes on counting', async () => {
    const root = await chat(owner, 'Mitte');
    const f1 = await fork(root);
    const f11 = await fork(f1.id);
    expect((await owner.del(`/ai/chats/${f1.id}`)).status).toBe(200);
    const b = await bar(f11.id);
    expect(b.original).toMatchObject({ id: root, title: 'Mitte' });
    expect(b.forks.map((f) => [f.id, f.path])).toEqual([[f11.id, '1.1']]);
    // "1" stays taken while "1.1" lives: the next fork of the original is "2".
    const f2 = await fork(root);
    expect(f2.title).toBe('Mitte · Fork 2');
    expect((await bar(f11.id)).forks.map((f) => f.path)).toEqual(['1.1', '2']);
    const f111 = await fork(f11.id);
    expect(f111.title).toBe('Mitte · Fork 1.1.1');
  });

  it('the original deleted: forks keep "Original gelöscht", a fork of them starts a line of its own', async () => {
    const root = await chat(owner, 'Weg 2350');
    const f1 = await fork(root);
    const f11 = await fork(f1.id);
    expect((await owner.del(`/ai/chats/${root}`)).status).toBe(200);
    const top = await bar(f1.id);
    expect(top.original).toBeUndefined();
    expect(top.forks.map((f) => f.id)).toEqual([f1.id]);
    // The fork below shows its direct source as before 2.35 – without paths of the line that lost its start.
    const below = await bar(f11.id);
    expect(below.original).toMatchObject({ id: f1.id });
    expect(below.forks.map((f) => [f.id, f.path])).toEqual([[f11.id, undefined]]);
    const again = await fork(f11.id);
    expect(again.title).toBe('Weg 2350 · Fork 1');
  });

  it('S-233: someone else’s forks in the line show owner, date and path – no id, no title', async () => {
    const root = await chat(owner, 'Geteilt 2350');
    const bobId = await me(bob);
    const s = store();
    const before = s.chatAccess;
    s.chatAccess = (u, c) => (c === root && u.id === bobId ? 'viewer' : before.call(s, u, c));
    let b1: AiChatDTO;
    let b11: AiChatDTO;
    try {
      b1 = await fork(root, bob);
      b11 = await fork(b1.id, bob);
      expect(b11.title).toBe('Geteilt 2350 · Fork 1.1');
    } finally {
      s.chatAccess = before;
    }
    const mine = await fork(root);
    const view = await bar(root);
    expect(view.forks.map((f) => f.path)).toEqual(['1', '1.1', '2']);
    for (const f of view.forks.filter((x) => !x.mine)) {
      expect(f.id).toBeNull();
      expect(f.title).toBeUndefined();
      expect(f.owner.id).toBe(bobId);
    }
    expect(JSON.stringify(view)).not.toContain(b1.id);
    expect(JSON.stringify(view)).not.toContain(b11.id);
    expect(view.forks.find((f) => f.mine)).toMatchObject({ id: mine.id, path: '2' });
    // Bob without access to the original: his line from his fork – the original without title, owner's fork left out.
    const bobView = await bar(b11.id, bob);
    expect(bobView.original).toMatchObject({ id: root });
    expect(bobView.original?.title).toBeUndefined();
    expect(bobView.forks.map((f) => f.id)).toEqual([b1.id, b11.id]);
    expect(JSON.stringify(bobView)).not.toContain(mine.id);
  });

  it('S-233: a fork of someone’s fork whose start the caller never saw: no id, owner or path of that start', async () => {
    const carol = await createUser(owner, srv, 'carol2350', { displayName: 'Carol Chor', capabilities: ['ai.use'] });
    const bobId = await me(bob);
    const carolId = await me(carol);
    const root = await chat(owner, 'Privat 2350');
    const s = store();
    const before = s.chatAccess;
    let b1: AiChatDTO;
    let c1: AiChatDTO;
    // Bob may read the owner's chat and forks it; Carol may read Bob's fork only.
    s.chatAccess = (u, c) => ((c === root && u.id === bobId) || (b1 && c === b1.id && u.id === carolId) ? 'viewer' : before.call(s, u, c));
    try {
      b1 = await fork(root, bob);
      c1 = await fork(b1.id, carol);
      const view = await bar(c1.id, carol);
      expect(view.original).toMatchObject({ id: b1.id });
      expect(JSON.stringify(view)).not.toContain(root);
      // Bob's title came from the original he could read (as in 2.25); the original itself is not named.
      expect(view.original?.owner.id).toBe(bobId);
      expect(view.forks.every((f) => f.path === undefined)).toBe(true);
      expect(view.forks.map((f) => f.id)).toEqual([c1.id]);
    } finally {
      s.chatAccess = before;
    }
  });

  it('migration: old rows get root and path from their source links, safe to run again', async () => {
    const root = await chat(owner, 'Alt');
    const f1 = await fork(root);
    const f2 = await fork(root);
    const f11 = await fork(f1.id);
    const ids = [f1.id, f2.id, f11.id];
    const marks = ids.map(() => '?').join(',');
    const expected = db().all(`SELECT chat_id, root_chat_id, fork_seq, fork_path FROM ai_chat_forks WHERE chat_id IN (${marks}) ORDER BY chat_id`, ...ids);
    db().run(`UPDATE ai_chat_forks SET root_chat_id = NULL, fork_seq = NULL, fork_path = NULL WHERE chat_id IN (${marks})`, ...ids);
    const sql = MIGRATIONS.find((m) => m.includes('fork_path'))!.replace(/ALTER TABLE[^;]*;/g, '');
    db().raw.exec(sql);
    db().raw.exec(sql);
    expect(db().all(`SELECT chat_id, root_chat_id, fork_seq, fork_path FROM ai_chat_forks WHERE chat_id IN (${marks}) ORDER BY chat_id`, ...ids)).toEqual(expected);
    expect((await bar(f11.id)).forks.map((f) => f.path)).toEqual(['1', '2', '1.1']);
  });
});
