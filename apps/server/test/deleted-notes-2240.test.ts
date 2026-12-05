import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiMessageDTO, type AiStreamEvent, type TreeEntry, type VaultDTO } from '@vault/shared';
import { searchVaults, type KnowledgeDeps } from '../src/services/ai/vault-knowledge.js';
import { Indexer } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * S-131 (2.24, user finding N-05): deleted notes are invisible to the AI – moved to the trash, deleted for good or
 * outside the server. Notes picked as context of an earlier question went to the model again with every later
 * question of the chat; index rows of notes gone meanwhile (not swept yet, or left behind) showed their text in
 * `vault_search` and counted in the vault knowledge.
 */

describe('index: rows of deleted notes (S-131)', () => {
  it('sweeps search rows no note points to, in batches, and leaves the others', async () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    ix.index('v', 'Da.md', 'Bleibt Feldlerche');
    // Left behind (a version before migration 26, a crash): a row without pointer.
    for (let i = 0; i < 7; i++) db.run("INSERT INTO note_fts (vault_id, path, title, body) VALUES ('v', 'Weg.md', 'Weg', 'Geheimwort Zinnoberkrake')");
    expect(db.all("SELECT rowid FROM note_fts WHERE vault_id = 'v' AND note_fts MATCH 'Zinnoberkrake'")).toHaveLength(7);
    expect(await ix.sweepOrphans(5, 2)).toBe(5);
    expect(await ix.sweepOrphans()).toBe(2);
    expect(db.all("SELECT rowid FROM note_fts WHERE note_fts MATCH 'Zinnoberkrake'")).toHaveLength(0);
    expect(ix.search('v', 'Feldlerche', 10).map((h) => h.path)).toEqual(['Da.md']);
    expect(await ix.sweepOrphans()).toBe(0);
  });

  it('knows every path with index rows, not only those with properties', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    ix.index('v', 'A.md', '- [ ] Aufgabe #tag');
    db.run("DELETE FROM note_props WHERE path = 'A.md'");
    expect(ix.indexedPaths('v')).toEqual([]);
    expect(ix.rowPaths('v')).toEqual(['A.md']);
    ix.remove('v', 'A.md');
    expect(ix.rowPaths('v')).toEqual([]);
  });

  it('the vault knowledge counts only notes in the tree (a stale hit is never read)', async () => {
    const files: Record<string, string> = { 'Da.md': 'Fundament Kosten 310 Euro' };
    const deps: KnowledgeDeps = {
      enabled: () => true,
      vaults: () => [{ id: 'v1', name: 'Haus', archived: false, hideFromSearch: false } as VaultDTO],
      tree: async () => Object.keys(files).map((p) => ({ path: p, type: 'file' }) as TreeEntry),
      // The index still knows a note that is gone.
      search: () => [{ path: 'Weg.md', title: 'Weg', snippet: '' }, { path: 'Da.md', title: 'Da', snippet: '' }],
      read: async (_v, p) => (p === 'Weg.md' ? 'Fundament Kosten Zinnoberkrake' : (files[p] ?? null)),
      locked: () => () => false,
    };
    const r = await searchVaults(deps, { id: 'u' } as never, 'Fundament Kosten');
    expect(r.sources.map((s) => s.note?.path)).toEqual(['Da.md']);
    expect(r.block).not.toContain('Zinnoberkrake');
  });
});

describe('Ask AI and deleted notes (S-131)', () => {
  let srv: TestServer;
  let owner: Client;
  let vault = '';
  const last = async () => (await new Client(srv.url).get('/_test/llm/last')).body.last as { messages: { role: string; content: unknown }[] };
  // What we send for the user (the mock's own earlier answers repeat what they were given: the model's text, not ours).
  const sentUser = async () => (await last()).messages.filter((m) => m.role === 'user').map((m) => String(m.content)).join('\n');
  const sentAll = async () => (await last()).messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');

  const send = async (chatId: string, body: Record<string, unknown>) => {
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
    expect(res.status).toBe(200);
    const events: AiStreamEvent[] = [];
    const p = createSseParser((_e, d) => events.push(JSON.parse(d) as AiStreamEvent));
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      p.push(dec.decode(value, { stream: true }));
    }
    p.end();
    const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }> | undefined;
    if (!done) throw new Error(`no answer: ${JSON.stringify(events.filter((e) => e.type === 'error'))}`);
    return done.message as AiMessageDTO;
  };
  const newChat = async () => (await owner.post('/ai/chats', {})).body.chat.id as string;
  const note = (p: string, content: string) => owner.post(`/vaults/${vault}/files`, { path: p, type: 'file', content });
  const inTree = async (p: string) => ((await owner.get(`/vaults/${vault}/tree`)).body.entries as TreeEntry[] | undefined)?.some((e) => e.path === p) ?? false;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    vault = (await owner.post('/vaults', { name: 'Audit' })).body.vault.id;
    await note('Andere.md', 'Einkaufsliste: Milch, Brot.');
  });
  afterAll(() => srv?.close());

  it('a note picked as context and moved to the trash is not sent again with later questions', async () => {
    await note('Kontext.md', 'Codewort: Bernsteinlurch');
    const chat = await newChat();
    const first = await send(chat, { content: 'Lies das', notes: [{ vaultId: vault, path: 'Kontext.md' }] });
    expect(await sentAll()).toContain('Bernsteinlurch');
    expect((await owner.del(`/vaults/${vault}/files?path=Kontext.md`)).body).toMatchObject({ ok: true, trash: 'Kontext.md' });
    await send(chat, { parentId: first.id, content: 'Welches Codewort stand in der Notiz?' });
    const asked = await sentUser();
    expect(asked).not.toContain('Bernsteinlurch');
    // The question itself stays in the history.
    expect(asked).toContain('Lies das');
    // In the trash it stays restorable – only through the trash, never for the AI.
    expect((await owner.get(`/vaults/${vault}/trash`)).body.items.map((i: { name: string }) => i.name)).toContain('Kontext.md');
    // Restored, it is a note again and goes along as before.
    expect((await owner.post(`/vaults/${vault}/trash/restore`, { name: 'Kontext.md' })).status).toBe(200);
    const again = (await owner.get(`/ai/chats/${chat}`)).body.chat.messages.at(-1) as AiMessageDTO;
    await send(chat, { parentId: again.id, content: 'Und jetzt?' });
    expect(await sentAll()).toContain('Bernsteinlurch');
    await owner.del(`/vaults/${vault}/files?path=Kontext.md`);
  });

  it('the open note of the AI panel, deleted for good, is not sent again; nor is the context ring counting it', async () => {
    await owner.put(`/vaults/${vault}/settings`, { files: { deleteMode: 'permanent' } });
    try {
      await note('Offen.md', 'Tresor: Quarzmuschel');
      const chat = await newChat();
      const first = await send(chat, { content: 'Worum geht es?', context: { vaultId: vault, path: 'Offen.md' } });
      expect(await sentAll()).toContain('Quarzmuschel');
      const before = (await owner.post('/ai/context', { chatId: chat, parentId: first.id })).body.usage;
      expect((await owner.del(`/vaults/${vault}/files?path=Offen.md`)).body).toMatchObject({ ok: true, trash: null });
      const after = (await owner.post('/ai/context', { chatId: chat, parentId: first.id })).body.usage;
      expect(before).toBeTruthy();
      expect(JSON.stringify(after.history)).not.toEqual(JSON.stringify(before.history));
      await send(chat, { parentId: first.id, content: 'Und der Tresor?' });
      expect(await sentUser()).not.toContain('Quarzmuschel');
    } finally {
      await owner.put(`/vaults/${vault}/settings`, { files: { deleteMode: 'trash' } });
    }
  });

  it('a note deleted outside the server (Finder, sync) is gone for the history as well', async () => {
    await note('Extern.md', 'Losung: Feuersalamander');
    const chat = await newChat();
    const first = await send(chat, { content: 'Merk dir das', notes: [{ vaultId: vault, path: 'Extern.md' }] });
    expect(await sentAll()).toContain('Feuersalamander');
    fs.rmSync(path.join(srv.dataDir, 'vaults', vault, 'Extern.md'));
    await waitFor(async () => !(await inTree('Extern.md')), 8000, 'external delete in the tree');
    await send(chat, { parentId: first.id, content: 'Wie war die Losung?' });
    expect(await sentUser()).not.toContain('Feuersalamander');
    expect(await sentUser()).toContain('Merk dir das');
  });

  it('vault knowledge and vault tools: trashed notes are never found or read, `.trash` is no path', async () => {
    await note('Geheim.md', 'Das Passwort lautet Zinnoberkrake.');
    expect((await send(await newChat(), { content: 'ruf vault_search {"query":"Zinnoberkrake"}' })).content).toContain('Geheim.md');
    await owner.del(`/vaults/${vault}/files?path=Geheim.md`);
    const k = await send(await newChat(), { content: 'Was weißt du über Zinnoberkrake?', vaultKnowledge: true, tools: { vault: false } });
    expect(k.extra.sources ?? []).toEqual([]);
    expect(await sentAll()).not.toContain('Passwort lautet');
    for (const call of [
      'ruf vault_search {"query":"Zinnoberkrake"}',
      `ruf vault_read {"vault":"Audit","path":"Geheim.md"}`,
      `ruf vault_read {"vault":"Audit","path":".trash/Geheim.md"}`,
      `ruf vault_list {"vault":"Audit","folder":".trash"}`,
    ]) {
      await send(await newChat(), { content: call });
      const sent = await sentAll();
      expect(sent, call).not.toContain('Passwort lautet');
    }
  }, 30_000);

  it('an index row of a note that is gone (not swept yet) shows nothing in vault_search; the sweep removes it', async () => {
    const { indexer, db } = srv.services;
    // Rows the index still has for a note no longer on disk: with a pointer (not swept yet) and a left-behind row.
    indexer.index(vault, 'Verwaist.md', 'Restwort Mondfisch');
    db.run('INSERT INTO note_fts (vault_id, path, title, body) VALUES (?, ?, ?, ?)', vault, 'Alt.md', 'Alt', 'Restwort Mondfisch alt');
    await send(await newChat(), { content: 'ruf vault_search {"query":"Mondfisch"}' });
    expect(await sentAll()).not.toContain('Restwort');
    expect(await indexer.sweepOrphans()).toBe(1);
    expect((await owner.get(`/vaults/${vault}/search?q=Mondfisch`)).body.hits.map((h: { path: string }) => h.path)).toEqual(['Verwaist.md']);
    indexer.remove(vault, 'Verwaist.md');
  });
});
