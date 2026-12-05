import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiChatDTO, type AiChatSummary, type AiLiveEvent, type AiSharedDTO, type AiSharesDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, waitFor, sleep, type TestServer } from './helpers.js';

/**
 * 2.25 (Paket B): shared AI folders and chats. A chat shared with users or groups is read only for them ("viewer"); a
 * folder shared as viewer lets members read every chat in it, fork them and start their own chats there, the role
 * editor also changes the folder's knowledge and instructions. Readers get a cleaned view (no ratings, note contexts
 * and sources only where they may read the note now, tool calls by name and state). Writing stays the owner's. Every
 * question runs with the rights of the one asking. A share removed (or a group left) counts at once.
 */

interface Stream {
  events: AiLiveEvent[];
  abort: () => void;
}

async function openStream(server: TestServer, token: string | null): Promise<Stream> {
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/v1/ai/events`, { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` }, signal: ctl.signal });
  const s: Stream = { events: [], abort: () => ctl.abort() };
  const parser = createSseParser((_e, data) => s.events.push(JSON.parse(data)));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(dec.decode(value, { stream: true }));
      }
    } catch {
      // aborted
    }
  })();
  await waitFor(() => s.events.some((e) => e.type === 'hello'), 3000, 'hello');
  return s;
}

let srv: TestServer;
let admin: Client;
let owner: Client; // anna: owns folders, chats and the vault "Privat"
let bob: Client; // reader / member
let carl: Client; // stranger
const ids: Record<string, string> = {};
let groupId: string;
let vPriv: string; // anna only
let vTeam: string; // anna + bob (viewer)

const db = () => srv.services.db;
const me = async (c: Client) => (await c.get('/auth/me')).body.user.id as string;
let clock = 0;
const at = () => new Date(Date.UTC(2026, 10, 7, 9, 0, 0) + clock++ * 1000).toISOString();
const msg = (chatId: string, id: string, parent: string | null, role: 'user' | 'assistant', content: string, extra: object = {}, attachments: object[] = []) => {
  db().run(
    "INSERT INTO ai_messages (id, chat_id, parent_id, role, content, extra_json, attachments_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'done', ?)",
    id,
    chatId,
    parent,
    role,
    content,
    JSON.stringify(extra),
    JSON.stringify(attachments),
    at(),
  );
  db().run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', id, chatId);
};
const newChat = async (c: Client, body: Record<string, unknown> = {}) => (await c.post('/ai/chats', body)).body.chat as AiChatDTO;
const newFolder = async (c: Client, name: string) => (await c.post('/ai/folders', { name })).body.folder.id as string;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(srv);
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, autoTitle: false, memory: true });
  owner = await createUser(admin, srv, 'anna', { displayName: 'Anna Alt', capabilities: ['ai.use', 'vault.create', 'vault.share'] });
  bob = await createUser(admin, srv, 'bob', { displayName: 'Bob Berg', capabilities: ['ai.use'] });
  carl = await createUser(admin, srv, 'carl', { displayName: 'Carl Cramer', capabilities: ['ai.use'] });
  for (const [k, c] of [['anna', owner], ['bob', bob], ['carl', carl]] as const) ids[k] = await me(c);
  groupId = (await admin.post('/admin/groups', { name: 'Team' })).body.group.id;
  vPriv = (await owner.post('/vaults', { name: 'Privat' })).body.vault.id;
  vTeam = (await owner.post('/vaults', { name: 'Team-Vault' })).body.vault.id;
  expect((await owner.put(`/vaults/${vTeam}/members/${ids.bob}`, { role: 'viewer' })).status).toBe(200);
  await srv.services.workspace.setText(vPriv, 'Geheim.md', 'GEHEIM-INHALT Gehaltsliste 9999');
  await srv.services.workspace.setText(vTeam, 'Team.md', 'TEAM-INHALT Urlaubsplan Juli');
  await srv.services.workspace.setText(vTeam, 'Gesperrt.md', 'GESPERRT-INHALT');
  expect((await owner.post(`/vaults/${vTeam}/protections`, { path: 'Gesperrt.md', password: 'pw-123456', lockRead: true })).status).toBe(200);
});
afterAll(async () => {
  await srv?.close();
});

describe('sharing a chat (read only)', () => {
  let chatId: string;
  let fileId: string;
  let otherFileId: string;

  beforeAll(async () => {
    chatId = (await newChat(owner, { title: 'Urlaubsplanung' })).id;
    fileId = (await owner.post('/ai/files?name=plan.txt', Buffer.from('Plan A'))).body.file.id;
    otherFileId = (await owner.post('/ai/files?name=privat.txt', Buffer.from('Privat'))).body.file.id;
    db().run('UPDATE ai_files SET chat_id = ? WHERE id IN (?, ?)', chatId, fileId, otherFileId);
    srv.services.ai.workspaces.replace(chatId, [
      { path: 'out/shown.csv', data: Buffer.from('a,b') },
      { path: 'out/hidden.csv', data: Buffer.from('geheim') },
    ]);
    msg(chatId, 'sq1', null, 'user', 'Wohin im Juli?', {
      context: { vaultId: vPriv, vaultName: 'Privat', path: 'Geheim.md', title: 'Geheim', text: 'GEHEIM-INHALT' },
      contexts: [
        { vaultId: vTeam, vaultName: 'Team-Vault', path: 'Team.md', title: 'Team', text: 'TEAM-INHALT' },
        { vaultId: vTeam, vaultName: 'Team-Vault', path: 'Gesperrt.md', title: 'Gesperrt', text: 'GESPERRT-INHALT' },
      ],
      options: { webSearch: true, skills: [{ id: 'sk', name: 'Geheimskill' }], mcp: ['m1'] },
    }, [{ id: fileId, name: 'plan.txt', mime: 'text/plain', size: 6, kind: 'text' }]);
    msg(chatId, 'sa1', 'sq1', 'assistant', 'Nach Südtirol [1] [2] [3].', {
      sources: [
        { n: 1, title: 'Web', url: 'https://example.org', snippet: 'web', fetched: false },
        { n: 2, title: 'Geheim', url: '', snippet: 'GEHEIM-SNIPPET', fetched: false, note: { vaultId: vPriv, vaultName: 'Privat', path: 'Geheim.md' } },
        { n: 3, title: 'Team', url: '', snippet: 'team', fetched: false, note: { vaultId: vTeam, vaultName: 'Team-Vault', path: 'Team.md' } },
      ],
      steps: [
        { kind: 'tool', id: 't1', source: 'mcp:srv1', sourceName: 'Kalender', tool: 'events', args: '{"q":"ARGS-GEHEIM"}', state: 'done', summary: 'SUMMARY-GEHEIM', output: 'OUTPUT-GEHEIM', notes: [{ vaultId: vPriv, vaultName: 'Privat', path: 'Geheim.md', title: 'Geheim' }] },
        { kind: 'text', from: 0, to: 10 },
      ],
      knowledge: { used: 2, skipped: ['Geheimnotiz'], notes: [{ vaultId: vPriv, vaultName: 'Privat', path: 'Geheim.md' }, { vaultId: vTeam, vaultName: 'Team-Vault', path: 'Team.md' }] },
      memories: [{ id: 'm', content: 'MEMORY-GEHEIM' }],
      pendingApproval: { id: 'x', source: 's', sourceName: 'S', tool: 't', description: 'APPROVAL-GEHEIM', args: '' },
      uiState: { '0': { betrag: 'UISTATE-GEHEIM' } },
    }, [
      { id: otherFileId, name: 'privat.txt', mime: 'text/plain', size: 6, kind: 'text' },
      { id: 'wsfile', name: 'shown.csv', mime: 'text/csv', size: 3, kind: 'file', path: 'out/shown.csv' },
    ]);
    db().run("INSERT INTO ai_feedback (id, message_id, user_id, rating, comment, created_at, updated_at) VALUES ('fbs', 'sa1', ?, -1, 'FEEDBACK-GEHEIM', 't', 't')", ids.anna);
    db().run("UPDATE ai_chats SET system_prompt = 'SYSTEM-GEHEIM' WHERE id = ?", chatId);
    // A file of the owner in the chat but at no message: never readable for readers.
    db().run('UPDATE ai_messages SET attachments_json = ? WHERE id = ?', JSON.stringify([{ id: otherFileId, name: 'privat.txt', mime: 'text/plain', size: 6, kind: 'text' }, { id: 'wsfile', name: 'shown.csv', mime: 'text/csv', size: 3, kind: 'file', path: 'out/shown.csv' }]), 'sa1');
  });

  it('before sharing: the chat is someone else’s (404 everywhere)', async () => {
    for (const url of [`/ai/chats/${chatId}`, `/ai/chats/${chatId}/export`, `/ai/chats/${chatId}/files`, `/ai/chats/${chatId}/forks`, `/ai/files/${fileId}`, `/ai/files/${fileId}/preview`]) expect((await bob.get(url)).status, url).toBe(404);
  });

  it('owner shares with a user: the list, targets, audit; not with oneself, nobody unknown, no foreign group', async () => {
    expect((await owner.put(`/ai/chats/${chatId}/shares`, { shares: [{ userId: ids.anna }] })).status).toBe(400);
    expect((await owner.put(`/ai/chats/${chatId}/shares`, { shares: [{ userId: 'nobody' }] })).status).toBe(404);
    expect((await owner.put(`/ai/chats/${chatId}/shares`, { shares: [{ groupId }] })).status).toBe(404); // anna is no member
    expect((await owner.put(`/ai/chats/${chatId}/shares`, { shares: [{ userId: ids.bob, groupId }] })).status).toBe(400);
    const r = await owner.put<AiSharesDTO>(`/ai/chats/${chatId}/shares`, { shares: [{ userId: ids.bob }] });
    expect(r.status).toBe(200);
    expect(r.body.shares).toEqual([expect.objectContaining({ kind: 'user', id: ids.bob, name: 'Bob Berg', role: 'viewer' })]);
    expect((await owner.get<AiSharesDTO>(`/ai/chats/${chatId}/shares`)).body.shares).toHaveLength(1);
    // Only the owner sees or changes the list.
    expect((await bob.get(`/ai/chats/${chatId}/shares`)).status).toBe(404);
    expect((await bob.put(`/ai/chats/${chatId}/shares`, { shares: [] })).status).toBe(404);
    const audit = db().get<{ action: string }>("SELECT action FROM audit_log WHERE action = 'ai.chat.share' AND target = ?", chatId);
    expect(audit?.action).toBe('ai.chat.share');
    const targets = (await owner.get('/ai/share-targets')).body;
    expect(targets.users.map((u: { id: string }) => u.id)).toContain(ids.bob);
    expect(targets.users.map((u: { id: string }) => u.id)).not.toContain(ids.anna);
    expect(targets.groups).toEqual([]);
    // The owner's list marks the chat as shared.
    const mine = (await owner.get('/ai/chats')).body.chats as AiChatSummary[];
    expect(mine.find((c) => c.id === chatId)?.sharedWith).toBe(1);
  });

  it('the reader gets the cleaned view: no rating, notes only where readable, tools by name, no instructions or cards', async () => {
    const r = await bob.get<{ chat: AiChatDTO }>(`/ai/chats/${chatId}`);
    expect(r.status).toBe(200);
    const c = r.body.chat;
    expect(c.access).toBe('viewer');
    expect(c.owner).toMatchObject({ id: ids.anna, displayName: 'Anna Alt' });
    expect(c.systemPrompt).toBe('');
    const raw = JSON.stringify(c);
    for (const secret of ['GEHEIM-INHALT', 'GEHEIM-SNIPPET', 'ARGS-GEHEIM', 'SUMMARY-GEHEIM', 'OUTPUT-GEHEIM', 'MEMORY-GEHEIM', 'APPROVAL-GEHEIM', 'UISTATE-GEHEIM', 'FEEDBACK-GEHEIM', 'SYSTEM-GEHEIM', 'Geheimskill', 'Geheimnotiz', 'Geheim.md', 'TEAM-INHALT', 'GESPERRT', 'srv1'])
      expect(raw, secret).not.toContain(secret);
    const q = c.messages.find((m) => m.id === 'sq1')!;
    expect(q.extra.context).toBeUndefined();
    expect(q.extra.contexts).toEqual([{ vaultId: vTeam, vaultName: 'Team-Vault', path: 'Team.md', title: 'Team' }]);
    expect(q.extra.options).toEqual({ webSearch: true });
    const a = c.messages.find((m) => m.id === 'sa1')!;
    expect(a.feedback).toBeUndefined();
    expect(a.extra.sources?.map((s) => s.n)).toEqual([1, 3]);
    expect(a.extra.steps?.[0]).toEqual({ kind: 'tool', id: 't1', source: 'mcp', sourceName: 'Kalender', tool: 'events', args: '', state: 'done' });
    expect(a.extra.knowledge).toEqual({ used: 2, skipped: [], notes: [{ vaultId: vTeam, vaultName: 'Team-Vault', path: 'Team.md' }] });
    expect(a.extra.memories).toBeUndefined();
    expect(a.extra.pendingApproval).toBeUndefined();
    expect(a.extra.uiState).toBeUndefined();
    // The owner sees everything as before.
    const own = (await owner.get<{ chat: AiChatDTO }>(`/ai/chats/${chatId}`)).body.chat;
    expect(own.access).toBeUndefined();
    expect(JSON.stringify(own)).toContain('GEHEIM-SNIPPET');
    expect(own.messages.find((m) => m.id === 'sa1')?.feedback).toBeTruthy();
  });

  it('`?since=` works for readers; the owner’s goal and queue only as state', async () => {
    db().run("INSERT INTO ai_chat_goals (chat_id, user_id, goal, created_at, updated_at) VALUES (?, ?, 'ZIEL-GEHEIM', 't', 't')", chatId, ids.anna);
    db().run("INSERT INTO ai_chat_queue (id, chat_id, user_id, content, created_at) VALUES ('sqq', ?, ?, 'WARTESCHLANGE-GEHEIM', 't')", chatId, ids.anna);
    const r = await bob.get(`/ai/chats/${chatId}`);
    expect(JSON.stringify(r.body)).not.toMatch(/ZIEL-GEHEIM|WARTESCHLANGE-GEHEIM/);
    expect(r.body.chat.goal).toMatchObject({ goal: '', status: 'active' });
    expect(r.body.chat.queue).toEqual({ items: [], held: false });
    expect((await bob.get(`/ai/chats/${chatId}?since=${r.body.stamp}`)).body).toEqual({ unchanged: true, stamp: r.body.stamp });
    db().run('DELETE FROM ai_chat_goals WHERE chat_id = ?', chatId);
    db().run('DELETE FROM ai_chat_queue WHERE chat_id = ?', chatId);
  });

  it('files: attachments of its messages and shown workspace files; nothing else of the owner', async () => {
    const files = (await bob.get(`/ai/chats/${chatId}/files`)).body.files;
    expect(files.uploaded.map((f: { id: string }) => f.id)).toEqual([fileId]);
    expect(files.made.map((f: { id: string }) => f.id)).toEqual([otherFileId]);
    expect(files.workspace.map((w: { path: string }) => w.path)).toEqual(['out/shown.csv']);
    expect((await bob.req('GET', `/ai/files/${fileId}`, undefined, true)).body.toString()).toBe('Plan A');
    expect((await bob.get(`/ai/files/${fileId}/preview`)).status).toBe(200);
    expect((await bob.req('GET', `/ai/chats/${chatId}/workspace/file?path=out/shown.csv`, undefined, true)).body.toString()).toBe('a,b');
    expect((await bob.get(`/ai/chats/${chatId}/workspace/file?path=out/hidden.csv`)).status).toBe(404);
    expect((await bob.get(`/ai/chats/${chatId}/workspace/preview?path=out/hidden.csv`)).status).toBe(404);
    // An owner's file in no message of a readable chat stays closed.
    const lone = (await owner.post('/ai/files?name=lone.txt', Buffer.from('Lone'))).body.file.id;
    db().run('UPDATE ai_files SET chat_id = ? WHERE id = ?', chatId, lone);
    expect((await bob.get(`/ai/files/${lone}`)).status).toBe(404);
    expect((await bob.get(`/ai/files/${lone}/thumb`)).status).toBe(404);
    expect((await carl.get(`/ai/files/${fileId}`)).status).toBe(404);
  });

  it('export and the fork bar as reader; export without unreadable note sources', async () => {
    const md = (await bob.get(`/ai/chats/${chatId}/export`)).body as string;
    expect(md).toContain('Nach Südtirol');
    expect(md).toContain('https://example.org');
    expect(md).not.toContain('Geheim');
    expect((await bob.get(`/ai/chats/${chatId}/forks`)).status).toBe(200);
  });

  it('writing stays the owner’s: send, regenerate, edit, rename, delete, feedback, goal, queue, knowledge, shares', async () => {
    const tries: [string, string, unknown?][] = [
      ['POST', `/ai/chats/${chatId}/messages`, { parentId: 'sa1', content: 'Hallo', attachments: [] }],
      ['POST', '/ai/messages/sa1/regenerate', {}],
      ['PATCH', '/ai/messages/sa1', { content: 'x' }],
      ['PATCH', `/ai/chats/${chatId}`, { title: 'Gekapert' }],
      ['DELETE', `/ai/chats/${chatId}`],
      ['PUT', '/ai/messages/sa1/feedback', { rating: 1 }],
      ['PUT', `/ai/chats/${chatId}/goal`, { goal: 'x' }],
      ['POST', `/ai/chats/${chatId}/queue`, { content: 'x' }],
      ['POST', `/ai/chats/${chatId}/knowledge`, { kind: 'vault', vaultId: vTeam }],
      ['PUT', `/ai/chats/${chatId}/shares`, { shares: [] }],
      ['DELETE', `/ai/chats/${chatId}/files/${fileId}`],
      ['DELETE', `/ai/chats/${chatId}/workspace`],
      ['POST', `/ai/chats/${chatId}/clone`, {}],
    ];
    for (const [method, url, body] of tries) {
      const r = await bob.req(method, url, body);
      expect(r.status, `${method} ${url}`).toBeGreaterThanOrEqual(400);
    }
    const c = (await owner.get<{ chat: AiChatDTO }>(`/ai/chats/${chatId}`)).body.chat;
    expect(c.title).toBe('Urlaubsplanung');
    expect(c.messages).toHaveLength(2);
    expect(srv.services.ai.workspaces.list(chatId)).toHaveLength(2);
  });

  it('fork of a shared chat: the reader’s own chat with the cleaned view, no instructions', async () => {
    const r = await bob.post<{ chat: AiChatDTO }>(`/ai/chats/${chatId}/fork`, {});
    expect(r.status).toBe(200);
    const f = r.body.chat;
    expect(f.access).toBeUndefined();
    expect(f.systemPrompt).toBe('');
    expect(f.folderId).toBeNull();
    const raw = JSON.stringify(f);
    for (const secret of ['GEHEIM-SNIPPET', 'OUTPUT-GEHEIM', 'MEMORY-GEHEIM', 'Geheim.md', 'FEEDBACK-GEHEIM']) expect(raw, secret).not.toContain(secret);
    expect(f.messages[1].extra.sources?.map((s) => s.n)).toEqual([1, 3]);
    // In the stored copy too (not only in the answer).
    expect(db().all<{ extra_json: string }>('SELECT extra_json FROM ai_messages WHERE chat_id = ?', f.id).map((m) => m.extra_json).join()).not.toContain('Geheim');
    // The original's fork bar shows bob's fork with name and date to anna.
    const bar = (await owner.get(`/ai/chats/${chatId}/forks`)).body;
    expect(bar.forks).toEqual([expect.objectContaining({ id: null, owner: { id: ids.bob, name: 'Bob Berg' }, mine: false })]);
  });

  it('search finds shared chats (title and text, with owner); strangers find nothing', async () => {
    const hits = (await bob.get('/ai/search?q=Südtirol&limit=20')).body.hits;
    expect(hits).toEqual(expect.arrayContaining([expect.objectContaining({ id: chatId, owner: expect.objectContaining({ id: ids.anna }) })]));
    expect((await carl.get('/ai/search?q=Südtirol')).body.hits).toEqual([]);
    // Text only in `extra` (a note's text) is never searched.
    expect((await bob.get('/ai/search?q=GEHEIM-INHALT')).body.hits).toEqual([]);
  });

  it('"Mit mir geteilt" lists the chat with owner and date; the owner’s folder id stays private', async () => {
    const folder = await newFolder(owner, 'Annas Privatordner');
    await owner.patch(`/ai/chats/${chatId}`, { folderId: folder });
    const r = (await bob.get<AiSharedDTO>('/ai/shared')).body;
    const c = r.chats.find((x) => x.id === chatId)!;
    expect(c).toMatchObject({ access: 'viewer', via: 'chat', folderId: null, owner: { id: ids.anna } });
    expect(c.sharedAt).toBeTruthy();
    expect(r.folders).toEqual([]);
    expect((await bob.get(`/ai/chats/${chatId}`)).body.chat.folderId).toBeNull();
    await owner.patch(`/ai/chats/${chatId}`, { folderId: null });
    expect((await carl.get<AiSharedDTO>('/ai/shared')).body.chats).toEqual([]);
  });

  it('vault panel lists a shared chat about a note only where the reader may read that note', async () => {
    const c2 = (await newChat(owner, { title: 'Zum Teamplan' })).id;
    msg(c2, 'vq1', null, 'user', 'Was steht im Teamplan?', { context: { vaultId: vTeam, vaultName: 'Team-Vault', path: 'Team.md', title: 'Team' } });
    const c3 = (await newChat(owner, { title: 'Zur gesperrten' })).id;
    msg(c3, 'vq2', null, 'user', 'Und hier?', { context: { vaultId: vTeam, vaultName: 'Team-Vault', path: 'Gesperrt.md', title: 'Gesperrt' } });
    await owner.put(`/ai/chats/${c2}/shares`, { shares: [{ userId: ids.bob }] });
    await owner.put(`/ai/chats/${c3}/shares`, { shares: [{ userId: ids.bob }] });
    const list = (await bob.get(`/ai/vault-chats?vaultId=${vTeam}`)).body.chats as { id: string; path: string; owner?: { id: string } }[];
    expect(list.map((c) => c.id)).toEqual([c2]);
    expect(list[0]).toMatchObject({ path: 'Team.md', owner: { id: ids.anna } });
    // The vault without rights: 404 as before.
    expect((await bob.get(`/ai/vault-chats?vaultId=${vPriv}`)).status).toBe(404);
  });

  it('a temporary chat cannot be shared', async () => {
    const t = (await newChat(owner, { temporary: true })).id;
    expect((await owner.put(`/ai/chats/${t}/shares`, { shares: [{ userId: ids.bob }] })).status).toBe(400);
  });

  it('ending the share: gone at once, live `share.changed`, nothing more after that', async () => {
    const live = await openStream(srv, bob.token);
    try {
      await owner.patch(`/ai/chats/${chatId}`, { title: 'Urlaubsplanung 2' });
      await waitFor(() => live.events.some((e) => e.type === 'chat.changed' && e.chatId === chatId), 3000, 'reader hears the rename');
      await owner.put(`/ai/chats/${chatId}/shares`, { shares: [] });
      await waitFor(() => live.events.some((e) => e.type === 'share.changed' && e.chatId === chatId), 3000, 'share.changed');
      expect(db().get("SELECT 1 AS x FROM audit_log WHERE action = 'ai.chat.unshare' AND target = ?", chatId)).toBeTruthy();
      expect((await bob.get(`/ai/chats/${chatId}`)).status).toBe(404);
      expect((await bob.get(`/ai/files/${fileId}`)).status).toBe(404);
      const n = live.events.length;
      await owner.patch(`/ai/chats/${chatId}`, { title: 'Urlaubsplanung 3' });
      await sleep(300);
      expect(live.events.slice(n).filter((e) => 'chatId' in e && e.chatId === chatId)).toEqual([]);
    } finally {
      live.abort();
    }
  });
});

describe('sharing a folder', () => {
  let folder: string;
  let annaChat: string;

  beforeAll(async () => {
    folder = await newFolder(owner, 'Praxis-Wissen');
    await owner.patch(`/ai/folders/${folder}`, { settings: { systemPrompt: 'ORDNER-ANWEISUNG-42' } });
    await owner.post(`/ai/folders/${folder}/knowledge`, { kind: 'note', vaultId: vPriv, path: 'Geheim.md' });
    await owner.post(`/ai/folders/${folder}/knowledge`, { kind: 'note', vaultId: vTeam, path: 'Team.md' });
    const kf = (await owner.post('/ai/files?name=wissen.txt', Buffer.from('DATEI-WISSEN Öffnungszeiten 8-18'))).body.file.id;
    expect((await owner.post(`/ai/folders/${folder}/knowledge`, { kind: 'file', fileId: kf })).status).toBe(200);
    annaChat = (await newChat(owner, { title: 'Annas Ordnerchat', folderId: folder })).id;
    msg(annaChat, 'fq1', null, 'user', 'Ordnerfrage');
    await owner.post('/ai/memories', { content: 'ANNA-GEDAECHTNIS Lieblingsfarbe Grün' });
  });

  it('viewer: lists the folder and its chats, reads them, starts own chats there; not someone else', async () => {
    const r = await owner.put<AiSharesDTO>(`/ai/folders/${folder}/shares`, { shares: [{ userId: ids.bob, role: 'viewer' }] });
    expect(r.status).toBe(200);
    expect(r.body.shares[0]).toMatchObject({ kind: 'user', id: ids.bob, role: 'viewer' });
    expect((await owner.get('/ai/folders')).body.folders.find((f: { id: string }) => f.id === folder).sharedWith).toBe(1);
    const shared = (await bob.get<AiSharedDTO>('/ai/shared')).body;
    expect(shared.folders).toEqual([expect.objectContaining({ id: folder, name: 'Praxis-Wissen', role: 'viewer', owner: expect.objectContaining({ id: ids.anna }) })]);
    expect(shared.chats.find((c) => c.id === annaChat)).toMatchObject({ via: 'folder', folderId: folder });
    expect((await bob.get(`/ai/chats/${annaChat}`)).status).toBe(200);
    expect((await carl.get(`/ai/chats/${annaChat}`)).status).toBe(404);
    expect((await carl.post('/ai/chats', { folderId: folder })).status).toBe(404);
    // Knowledge: listed for viewers (notes they may not read without name), not changed.
    const k = (await bob.get(`/ai/folders/${folder}/knowledge`)).body;
    expect(JSON.stringify(k)).not.toContain('Geheim');
    expect(k.items).toHaveLength(3);
    expect((await bob.post(`/ai/folders/${folder}/knowledge`, { kind: 'vault', vaultId: vTeam })).status).toBe(404);
    expect((await bob.patch(`/ai/folders/${folder}`, { settings: { systemPrompt: 'x' } })).status).toBe(404);
  });

  it('a member’s question runs with the member’s rights: folder instructions and readable knowledge, not anna’s notes or memory', async () => {
    const own = await newChat(bob, { folderId: folder, title: 'Bobs Frage' });
    expect(own.folderId).toBe(folder);
    const r = await bob.post(`/ai/chats/${own.id}/messages`, { parentId: null, content: 'Was gilt hier?', attachments: [] });
    expect(r.status).toBe(200);
    const last = JSON.stringify((await bob.get('/_test/llm/last')).body.last);
    expect(last).toContain('ORDNER-ANWEISUNG-42');
    expect(last).toContain('TEAM-INHALT');
    expect(last).toContain('DATEI-WISSEN');
    expect(last).not.toContain('GEHEIM-INHALT');
    expect(last).not.toContain('Geheim.md');
    expect(last).not.toContain('ANNA-GEDAECHTNIS');
    // The chat is bob's; anna reads it as viewer in her folder (in her list, marked with its owner).
    expect(db().get<{ user_id: string }>('SELECT user_id FROM ai_chats WHERE id = ?', own.id)?.user_id).toBe(ids.bob);
    const annas = (await owner.get('/ai/chats')).body.chats as AiChatSummary[];
    expect(annas.find((c) => c.id === own.id)).toMatchObject({ access: 'viewer', owner: { id: ids.bob }, folderId: folder });
    expect((await owner.get(`/ai/chats/${own.id}`)).body.chat.access).toBe('viewer');
    expect((await owner.patch(`/ai/chats/${own.id}`, { title: 'Annas Titel' })).status).toBe(404);
    // Anna asks in her own chat: her memory, her notes.
    await owner.post(`/ai/chats/${annaChat}/messages`, { parentId: 'fq1', content: 'Und bei mir?', attachments: [] });
    const mine = JSON.stringify((await owner.get('/_test/llm/last')).body.last);
    expect(mine).toContain('GEHEIM-INHALT');
    expect(mine).toContain('ANNA-GEDAECHTNIS');
  });

  it('moving an own chat into the shared folder works; into a foreign unshared one not', async () => {
    const c = await newChat(bob, { title: 'Zum Verschieben' });
    expect((await bob.patch(`/ai/chats/${c.id}`, { folderId: folder })).status).toBe(200);
    const private2 = await newFolder(owner, 'Nicht geteilt');
    expect((await bob.patch(`/ai/chats/${c.id}`, { folderId: private2 })).status).toBe(404);
  });

  it('moving a chat out of the shared folder: its readers lose it at once and hear share.changed (R3-BV05)', async () => {
    const c = await newChat(owner, { title: 'Wandert aus', folderId: folder });
    expect((await bob.get(`/ai/chats/${c.id}`)).status).toBe(200);
    const live = await openStream(srv, bob.token);
    try {
      expect((await owner.patch(`/ai/chats/${c.id}`, { folderId: null })).status).toBe(200);
      await waitFor(() => live.events.some((e) => e.type === 'share.changed' && e.chatId === c.id), 3000, 'share.changed after the move');
      expect((await bob.get(`/ai/chats/${c.id}`)).status).toBe(404);
      // A stranger's move attempt tells nobody anything.
      const n = live.events.length;
      expect((await carl.patch(`/ai/chats/${annaChat}`, { folderId: null })).status).toBe(404);
      await sleep(200);
      expect(live.events.slice(n).filter((e) => e.type === 'share.changed')).toEqual([]);
    } finally {
      live.abort();
    }
  });

  it('editor: changes instructions and knowledge only – no rename, no model, no sharing, no delete', async () => {
    await owner.put(`/ai/folders/${folder}/shares`, { shares: [{ userId: ids.bob, role: 'editor' }] });
    expect(db().get("SELECT 1 AS x FROM audit_log WHERE action = 'ai.folder.share' AND target = ?", folder)).toBeTruthy();
    const p = await bob.patch(`/ai/folders/${folder}`, { settings: { systemPrompt: 'NEUE-ANWEISUNG' } });
    expect(p.status).toBe(200);
    expect(p.body.folder.settings.systemPrompt).toBe('NEUE-ANWEISUNG');
    expect((await bob.patch(`/ai/folders/${folder}`, { name: 'Umbenannt' })).status).toBe(403);
    expect((await bob.patch(`/ai/folders/${folder}`, { settings: { modelId: 'x' } })).status).toBe(403);
    const add = await bob.post(`/ai/folders/${folder}/knowledge`, { kind: 'vault', vaultId: vTeam });
    expect(add.status).toBe(200);
    // A vault bob cannot read: 404 as for anyone.
    expect((await bob.post(`/ai/folders/${folder}/knowledge`, { kind: 'vault', vaultId: vPriv })).status).toBe(404);
    const item = (add.body.items as { id: string; kind: string }[]).find((i) => i.kind === 'vault')!;
    expect((await bob.del(`/ai/folders/${folder}/knowledge/${item.id}`)).status).toBe(200);
    expect((await bob.get(`/ai/folders/${folder}/shares`)).status).toBe(404);
    expect((await bob.put(`/ai/folders/${folder}/shares`, { shares: [{ userId: ids.carl }] })).status).toBe(404);
    await bob.del(`/ai/folders/${folder}`);
    expect(db().get('SELECT 1 AS x FROM ai_folders WHERE id = ?', folder)).toBeTruthy();
    await owner.patch(`/ai/folders/${folder}`, { settings: { systemPrompt: 'ORDNER-ANWEISUNG-42' } });
  });

  it('through a group: members read; leaving the group ends it at once, their chats leave the folder', async () => {
    await admin.put(`/admin/groups/${groupId}/members/${ids.anna}`);
    await admin.put(`/admin/groups/${groupId}/members/${ids.carl}`);
    expect((await owner.get('/ai/share-targets')).body.groups.map((g: { id: string }) => g.id)).toEqual([groupId]);
    await owner.put(`/ai/folders/${folder}/shares`, { shares: [{ userId: ids.bob, role: 'viewer' }, { groupId, role: 'viewer' }] });
    expect((await carl.get(`/ai/chats/${annaChat}`)).status).toBe(200);
    const carlChat = await newChat(carl, { folderId: folder, title: 'Carls Chat' });
    expect((await bob.get(`/ai/chats/${carlChat.id}`)).status).toBe(200);
    const live = await openStream(srv, carl.token);
    try {
      await admin.del(`/admin/groups/${groupId}/members/${ids.carl}`);
      // At once, no cache: the next request is refused.
      expect((await carl.get(`/ai/chats/${annaChat}`)).status).toBe(404);
      expect((await carl.get<AiSharedDTO>('/ai/shared')).body.folders).toEqual([]);
      await waitFor(() => live.events.some((e) => e.type === 'share.changed'), 3000, 'share.changed after leaving');
      // Carl's own chat stays his, now "ohne Ordner"; the folder's owner does not read it any more.
      const c = (await carl.get<{ chat: AiChatDTO }>(`/ai/chats/${carlChat.id}`)).body.chat;
      expect(c.folderId).toBeNull();
      expect((await owner.get(`/ai/chats/${carlChat.id}`)).status).toBe(404);
      // Events about the folder's chats reach carl no more.
      const n = live.events.length;
      await owner.patch(`/ai/chats/${annaChat}`, { title: 'Neu benannt' });
      await sleep(300);
      expect(live.events.slice(n).filter((e) => 'chatId' in e && e.chatId === annaChat)).toEqual([]);
    } finally {
      live.abort();
    }
  });

  it('revoking the folder: member’s chats go to "ohne Ordner", no folder context from then on', async () => {
    const bobChats = db().all<{ id: string }>('SELECT id FROM ai_chats WHERE user_id = ? AND folder_id = ?', ids.bob, folder);
    expect(bobChats.length).toBeGreaterThan(0);
    const live = await openStream(srv, bob.token);
    try {
      await owner.put(`/ai/folders/${folder}/shares`, { shares: [] });
      await waitFor(() => live.events.some((e) => e.type === 'share.changed' && e.folderId === folder), 3000, 'share.changed');
    } finally {
      live.abort();
    }
    expect(db().get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_chats WHERE user_id = ? AND folder_id = ?', ids.bob, folder)?.n).toBe(0);
    expect(db().get("SELECT 1 AS x FROM audit_log WHERE action = 'ai.folder.unshare' AND target = ?", folder)).toBeTruthy();
    expect((await bob.get(`/ai/chats/${annaChat}`)).status).toBe(404);
    // Even if a chat were left in the folder (old data), a question no longer gets its instructions.
    db().run('UPDATE ai_chats SET folder_id = ? WHERE id = ?', folder, bobChats[0].id);
    const parent = db().get<{ current_leaf_id: string }>('SELECT current_leaf_id FROM ai_chats WHERE id = ?', bobChats[0].id)?.current_leaf_id ?? null;
    await bob.post(`/ai/chats/${bobChats[0].id}/messages`, { parentId: parent, content: 'Noch da?', attachments: [] });
    const last = JSON.stringify((await bob.get('/_test/llm/last')).body.last);
    expect(last).not.toContain('ORDNER-ANWEISUNG-42');
    expect(last).not.toContain('DATEI-WISSEN');
    db().run('UPDATE ai_chats SET folder_id = NULL WHERE id = ?', bobChats[0].id);
  });

  it('deleting a shared folder: members’ chats stay theirs without folder', async () => {
    const f2 = await newFolder(owner, 'Kurzlebig');
    await owner.put(`/ai/folders/${f2}/shares`, { shares: [{ userId: ids.bob }] });
    const c = await newChat(bob, { folderId: f2 });
    expect((await owner.del(`/ai/folders/${f2}`)).status).toBe(200);
    expect((await bob.get(`/ai/chats/${c.id}`)).body.chat.folderId).toBeNull();
    expect(db().get('SELECT 1 AS x FROM ai_folder_shares WHERE folder_id = ?', f2)).toBeUndefined();
  });
});

describe('without ai.use', () => {
  it('a reader whose right "ai.use" was taken gets no AI routes at all (also shared chats)', async () => {
    const dora = await createUser(admin, srv, 'dora', { capabilities: ['ai.use'] });
    const doraId = await me(dora);
    const c = (await newChat(owner, { title: 'Für Dora' })).id;
    await owner.put(`/ai/chats/${c}/shares`, { shares: [{ userId: doraId }] });
    expect((await dora.get(`/ai/chats/${c}`)).status).toBe(200);
    await admin.patch(`/admin/users/${doraId}`, { capabilities: [] });
    expect((await dora.get(`/ai/chats/${c}`)).status).toBe(403);
    expect((await dora.get('/ai/shared')).status).toBe(403);
  });
});

describe('performance', () => {
  it('200 shared chats: /ai/shared, /ai/chats and chatAccess per request stay fast', async () => {
    const perf = await createUser(admin, srv, 'perf', { capabilities: ['ai.use'] });
    const perfId = await me(perf);
    const folder = await newFolder(owner, 'Viele');
    const t = '2026-11-07T10:00:00.000Z';
    db().transaction(() => {
      for (let i = 0; i < 200; i++) {
        db().run('INSERT INTO ai_chats (id, user_id, folder_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', `pf${i}`, ids.anna, i % 2 ? folder : null, `Chat ${i}`, t, t);
        if (i % 2 === 0) db().run('INSERT INTO ai_chat_shares (chat_id, user_id, created_at) VALUES (?, ?, ?)', `pf${i}`, perfId, t);
      }
    });
    await owner.put(`/ai/folders/${folder}/shares`, { shares: [{ userId: perfId }] });
    const time = async (fn: () => Promise<unknown>, n = 10) => {
      await fn();
      const t0 = performance.now();
      for (let i = 0; i < n; i++) await fn();
      return (performance.now() - t0) / n;
    };
    const shared = await time(() => perf.get('/ai/shared'));
    const list = (await perf.get<AiSharedDTO>('/ai/shared')).body;
    expect(list.chats.filter((c) => c.id.startsWith('pf'))).toHaveLength(200);
    const ownerList = await time(() => owner.get('/ai/chats'));
    const store = (srv.services.ai as unknown as { chatStore: { chatAccess: (u: { id: string }, c: string) => string | null } }).chatStore;
    const t0 = performance.now();
    for (let i = 0; i < 2000; i++) expect(store.chatAccess({ id: perfId }, `pf${i % 200}`)).toBe('viewer');
    const access = (performance.now() - t0) / 2000;
    const read = await time(() => perf.get('/ai/chats/pf1'));
    console.log(`[perf B] /ai/shared (200 chats) ${shared.toFixed(1)} ms, owner /ai/chats ${ownerList.toFixed(1)} ms, chatAccess ${(access * 1000).toFixed(0)} µs, GET shared chat ${read.toFixed(1)} ms`);
    expect(shared).toBeLessThan(150);
    expect(access).toBeLessThan(2);
  });
});
