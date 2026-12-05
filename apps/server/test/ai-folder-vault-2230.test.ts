import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent, type TreeEntry, type VaultDTO } from '@vault/shared';
import { type KnowledgeDeps } from '../src/services/ai/vault-knowledge.js';
import { FolderKnowledge } from '../src/services/ai/folder-knowledge.js';
import { Database } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.23, Paket A: a whole vault as a folder's knowledge – searched per question, protected notes never. */

/** A vault in memory: tree, texts, protections (like ai-knowledge-219). */
const fakeDeps = (files: Record<string, string>, locked: string[] = []): KnowledgeDeps => {
  const tree: TreeEntry[] = Object.keys(files).map((p) => ({ path: p, type: 'file', size: files[p].length }));
  for (const e of tree) if (locked.includes(e.path)) e.protection = { id: e.path, lockRead: true };
  const lockedFn = (p: string) => locked.includes(p);
  return {
    enabled: () => true,
    vaults: () => [{ id: 'v1', name: 'Haus', archived: false, hideFromSearch: true, owner: { id: 'u' }, role: 'owner' } as VaultDTO],
    tree: async () => tree,
    search: (_v, q, limit, hidden) =>
      Object.keys(files)
        .filter((p) => !hidden(p) && q.toLowerCase().split(' ').every((w) => files[p].toLowerCase().includes(w)))
        .slice(0, limit)
        .map((p) => ({ path: p, title: p, snippet: '' })),
    read: async (_v, p) => files[p] ?? null,
    locked: () => lockedFn,
  };
};

const memDb = () => {
  const db = new Database(':memory:');
  db.run("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u','u','U','x','t')");
  db.run("INSERT INTO ai_folders (id, user_id, name, sort, created_at) VALUES ('f','u','F',0,'t')");
  return db;
};
const user = { id: 'u' } as never;

describe('whole vault in a folder knowledge: per question', () => {
  const files = {
    'Fundament.md': '# Fundament\nPunktfundament mit 9 Betonteilen, Kosten 310 Euro.',
    'Dach.md': '# Dach\nBitumen, Kosten 120 Euro.',
    'Geheim.md': 'Fundament Kosten streng geheim 9999 Euro',
    '.obsidian/x.md': 'Fundament Kosten versteckt 7777',
    'Lang.md': `# Lang\n${'Fundament Kosten Absatz. '.repeat(3000)}`,
  };

  it('searches the vault (also one hidden from the search) and sends only fitting notes as <notiz>; protected ones never', async () => {
    const db = memDb();
    db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, sort, created_at) VALUES ('k','f','vault','v1',0,'t')");
    const fk = new FolderKnowledge(db, fakeDeps(files, ['Geheim.md']));
    const r = await fk.forQuestion(user, 'f', 'Was kostet das Fundament?', 20_000);
    expect(r.material).toContain('<notiz vault="Haus" pfad="Fundament.md">');
    expect(r.material).toContain('Punktfundament');
    expect(r.material).not.toContain('9999');
    expect(r.material).not.toContain('7777');
    expect(r.material).not.toContain('Bitumen');
    expect(r.rule).toContain('ganzen Vaults');
    expect(r.info).toMatchObject({ used: 1, skipped: [] });
    expect(r.info!.notes!.map((n) => n.path)).toContain('Fundament.md');
    // Within the budget, also with a very long note among the hits.
    expect(r.material!.length).toBeLessThan(20_000 + 1000);
    // The list: the vault without a fixed share, its searchable notes (protected and hidden ones not counted).
    const list = await fk.list(user, 'f');
    expect(list.items).toEqual([expect.objectContaining({ kind: 'vault', title: 'Haus', state: 'ok', size: 0, notes: 3 })]);
    expect(list.chars).toBe(0);
  });

  it('keeps room for vault hits when fixed entries would fill the budget; a hit already in the knowledge is not read twice', async () => {
    const db = memDb();
    db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, path, sort, created_at) VALUES ('a','f','note','v1','Lang.md',0,'t')");
    db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, sort, created_at) VALUES ('b','f','vault','v1',1,'t')");
    const fk = new FolderKnowledge(db, fakeDeps(files, ['Geheim.md']));
    const r = await fk.forQuestion(user, 'f', 'Fundament Kosten', 10_000);
    expect(r.material).toContain('pfad="Lang.md"');
    expect(r.material).toContain('pfad="Fundament.md"');
    expect(r.material!.match(/pfad="Lang\.md"/g)).toHaveLength(1);
    expect(r.material!.length).toBeLessThan(10_000 + 1500);
    expect(r.info).toMatchObject({ used: 2, searched: true });
  });

  it('uses the semantic search when given (its hits count), never its protected paths, and falls back when it fails', async () => {
    const db = memDb();
    db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, sort, created_at) VALUES ('k','f','vault','v1',0,'t')");
    const asked: string[] = [];
    const fk = new FolderKnowledge(db, fakeDeps(files, ['Geheim.md']), {
      semantic: async (_v, q, _limit, hidden) => {
        asked.push(q);
        return ['Dach.md', 'Geheim.md', '.obsidian/x.md'].filter((p) => !hidden(p) || p === 'Geheim.md');
      },
    });
    const r = await fk.forQuestion(user, 'f', 'Womit wird abgedeckt?', 20_000);
    expect(asked).toEqual(['Womit wird abgedeckt?']);
    expect(r.material).toContain('Bitumen');
    expect(r.material).not.toContain('9999');
    const broken = new FolderKnowledge(db, fakeDeps(files), {
      semantic: async () => {
        throw new Error('model down');
      },
    });
    const r2 = await broken.forQuestion(user, 'f', 'Fundament Kosten', 20_000);
    expect(r2.material).toContain('Punktfundament');
  });

  it('a vault without rights any more is left out (neutral name), never searched; the list says "missing"', async () => {
    const db = memDb();
    db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, sort, created_at) VALUES ('k','f','vault','v2',0,'t')");
    let searched = 0;
    const deps = fakeDeps(files);
    const fk = new FolderKnowledge(db, { ...deps, search: (...a) => (searched++, deps.search(...a)) });
    const r = await fk.forQuestion(user, 'f', 'Fundament Kosten', 20_000);
    expect(r.material).toBeNull();
    expect(r.info).toMatchObject({ used: 0, skipped: ['Vault'] });
    expect(searched).toBe(0);
    expect((await fk.list(user, 'f')).items[0]).toMatchObject({ kind: 'vault', state: 'missing', title: 'Vault', vaultName: '' });
  });
});

describe('whole vault in a folder knowledge: API (2.23)', () => {
  let srv: TestServer;
  let owner: Client;
  let bob: Client;
  let bobId = '';
  let haus = '';
  let privat = '';
  const sentUser = async () => {
    const last = (await new Client(srv.url).get('/_test/llm/last')).body.last as { messages: { role: string; content: string }[] };
    return String(last.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
  };
  const ask = async (c: Client, folderId: string, content: string) => {
    const chat = (await c.post('/ai/chats', { folderId })).body.chat.id as string;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
    expect(res.status).toBe(200);
    const events: AiStreamEvent[] = [];
    const p = createSseParser((_e, d) => events.push(JSON.parse(d) as AiStreamEvent));
    p.push(await res.text());
    p.end();
    const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }> | undefined;
    if (!done) throw new Error(JSON.stringify(events.filter((e) => e.type === 'error')));
    return done.message;
  };

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
    bobId = (await bob.get('/auth/me')).body.user.id;
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    haus = (await owner.post('/vaults', { name: 'Haus' })).body.vault.id;
    for (const [p, c] of [
      ['Gartenhaus/Fundament.md', '# Fundament\nPunktfundament mit 9 Betonteilen, Kosten 310 Euro.'],
      ['Gartenhaus/Budget.md', 'Fundament Kosten streng geheim 9999 Euro'],
      ['Start.md', 'Willkommen'],
    ])
      await owner.post(`/vaults/${haus}/files`, { path: p, type: 'file', content: c });
    expect((await owner.post(`/vaults/${haus}/protections`, { path: 'Gartenhaus/Budget.md', password: 'pw-1234', lockRead: true })).status).toBe(200);
    privat = (await owner.post('/vaults', { name: 'Privat' })).body.vault.id;
    await owner.post(`/vaults/${privat}/files`, { path: 'Tagebuch.md', type: 'file', content: 'Fundament heute gegossen' });
  });
  afterAll(() => srv?.close());

  it('adds a readable vault once, lists it for the picker as added, and sends its fitting notes – never protected ones', async () => {
    const folder = (await owner.post('/ai/folders', { name: 'Bau' })).body.folder.id as string;
    const base = `/ai/folders/${folder}/knowledge`;
    const picks = (await owner.get(`${base}/vaults`)).body.items as { vaultId: string; notes: number; added: boolean; shared: boolean }[];
    expect(picks.find((v) => v.vaultId === haus)).toMatchObject({ notes: 2, added: false, shared: false });
    const added = await owner.post(base, { kind: 'vault', vaultId: haus });
    expect(added.status).toBe(200);
    expect(added.body.items).toEqual([expect.objectContaining({ kind: 'vault', vaultId: haus, title: 'Haus', state: 'ok', notes: 2, size: 0 })]);
    // A second time: still one entry.
    expect((await owner.post(base, { kind: 'vault', vaultId: haus })).body.items).toHaveLength(1);
    expect(srv.services.db.get("SELECT COUNT(*) AS n FROM ai_folder_knowledge WHERE folder_id = ? AND kind = 'vault'", folder)).toEqual({ n: 1 });
    expect(((await owner.get(`${base}/vaults`)).body.items as { vaultId: string; added: boolean }[]).find((v) => v.vaultId === haus)?.added).toBe(true);
    const answer = await ask(owner, folder, 'Was kostet das Fundament?');
    expect(answer.extra.knowledge).toMatchObject({ used: 1, skipped: [] });
    expect(answer.extra.knowledge?.notes?.map((n) => n.path)).toContain('Gartenhaus/Fundament.md');
    const sent = await sentUser();
    expect(sent).toContain('<wissen ordner="Bau"');
    expect(sent).toContain('Punktfundament');
    expect(sent).not.toContain('9999');
    expect(sent).not.toContain('Budget.md');
  });

  it("refuses someone else's vault (404) and someone else's folder (404); losing the rights leaves it out ('missing')", async () => {
    const bobFolder = (await bob.post('/ai/folders', { name: 'Bob' })).body.folder.id as string;
    const base = `/ai/folders/${bobFolder}/knowledge`;
    expect((await bob.post(base, { kind: 'vault', vaultId: privat })).status).toBe(404);
    expect(((await bob.get(`${base}/vaults`)).body.items as { vaultId: string }[]).map((v) => v.vaultId)).not.toContain(privat);
    const ownerFolder = (await owner.post('/ai/folders', { name: 'Fremd' })).body.folder.id as string;
    expect((await bob.get(`/ai/folders/${ownerFolder}/knowledge/vaults`)).status).toBe(404);
    expect((await bob.post(`/ai/folders/${ownerFolder}/knowledge`, { kind: 'vault', vaultId: haus })).status).toBe(404);
    // Shared with bob as viewer: he may add it (read only), then loses it.
    expect((await owner.put(`/vaults/${privat}/members/${bobId}`, { role: 'viewer' })).status).toBe(200);
    expect(((await bob.get(`${base}/vaults`)).body.items as { vaultId: string; shared: boolean; readOnly: boolean }[]).find((v) => v.vaultId === privat)).toMatchObject({ shared: true, readOnly: true });
    expect((await bob.post(base, { kind: 'vault', vaultId: privat })).status).toBe(200);
    expect((await owner.del(`/vaults/${privat}/members/${bobId}`)).status).toBeLessThan(300);
    const list = (await bob.get(base)).body.items;
    expect(list).toEqual([expect.objectContaining({ kind: 'vault', state: 'missing', vaultName: '' })]);
    expect(list[0].title).not.toBe('Privat');
    const answer = await ask(bob, bobFolder, 'Wann wurde das Fundament gegossen?');
    expect(answer.extra.knowledge).toMatchObject({ used: 0, skipped: ['Vault'] });
    expect(await sentUser()).not.toContain('heute gegossen');
  });

  it('validates the input: a vault entry needs a vault id', async () => {
    const folder = (await owner.post('/ai/folders', { name: 'Leer' })).body.folder.id as string;
    expect((await owner.post(`/ai/folders/${folder}/knowledge`, { kind: 'vault' })).status).toBe(400);
    expect((await owner.post(`/ai/folders/${folder}/knowledge`, { kind: 'vault', vaultId: 'gibt-es-nicht' })).status).toBe(404);
  });

  it('R2-F07: the vault picker of a new chat lists only readable vaults (nothing added); without Ask AI none', async () => {
    const picks = (await owner.get('/ai/knowledge/vaults')).body.items as { vaultId: string; notes: number; added: boolean }[];
    expect(picks.find((v) => v.vaultId === haus)).toMatchObject({ notes: 2, added: false });
    // bob lost his share of "Privat" above: not offered.
    expect(((await bob.get('/ai/knowledge/vaults')).body.items as { vaultId: string }[]).map((v) => v.vaultId)).not.toContain(privat);
    // Own rights only (out of „Standard“, which has Ask AI on a fresh server).
    const noAi = await createUser(owner, srv, 'carla', { capabilities: [] });
    expect((await noAi.get('/ai/knowledge/vaults')).status).toBe(403);
  });
});
