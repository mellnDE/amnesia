import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSseParser, type AiChatDTO, type AiFolderDTO, type AiSharedDTO, type UserDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25 (S-181, R3-BV04, decision "Kennzeichnen + Freigabe"): the instructions of a shared folder steer the tools of
 * whoever asks there. The author of the instructions is stored and shown; in a chat of a shared folder whose
 * instructions (or knowledge) come from someone else, tools that read the asker's own data ask once per chat – bound to
 * the folder's version, void after a change by anyone – and a run without the user turns them down. Own folders and
 * instructions the asker wrote stay as they were.
 */

vi.setConfig({ testTimeout: 30_000 });

type Ev = { type: string; message?: { id: string; content: string; extra: { steps?: { kind: string; tool: string; state: string; summary?: string }[]; sources?: unknown[] } }; approval?: { id: string; tool: string; foreignFolder?: { folderName: string; by: string | null } } | null };

let srv: TestServer;
let anna: Client; // owns the folder "Team" (shared with bob as editor) and "Allein" (not shared)
let bob: Client;
const uid: Record<string, string> = {};
let team: string;
let alone: string;

async function ask(c: Client, chatId: string, content: string, decide: 'allow' | 'chat' | 'always' | 'deny' | null, extra: Record<string, unknown> = {}) {
  const chat = (await c.get(`/ai/chats/${chatId}`)).body.chat as AiChatDTO;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId: chat.currentLeafId, content, attachments: [], tools: { vault: true }, ...extra }),
  });
  const events: Ev[] = [];
  const cards: NonNullable<Ev['approval']>[] = [];
  let answerId = '';
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as Ev;
    events.push(ev);
    if (ev.type === 'meta') answerId = (ev as unknown as { message: { id: string } }).message.id;
    if (ev.type === 'approval' && ev.approval) {
      cards.push(ev.approval);
      if (decide) void c.post(`/ai/messages/${answerId}/tool-approval`, { callId: ev.approval.id, decision: decide });
    }
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  const done = events.find((e) => e.type === 'done')?.message;
  return { cards, content: done?.content ?? '', steps: done?.extra.steps ?? [], sources: done?.extra.sources ?? [] };
}

const READ = 'ruf vault_read {"vault":"BobPrivat","path":"Geheim.md"}';
const chatOf = async (c: Client, id: string) => (await c.get(`/ai/chats/${id}`)).body.chat as AiChatDTO;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  const admin = await setupAdmin(srv);
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, autoTitle: false, memory: false });
  anna = await createUser(admin, srv, 'anna181', { displayName: 'Anna Alt', capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, srv, 'bob181', { displayName: 'Bob Berg', capabilities: ['ai.use', 'vault.create'] });
  for (const [k, c] of [['anna', anna], ['bob', bob]] as const) uid[k] = (await c.get('/auth/me')).body.user.id;
  const vb = (await bob.post('/vaults', { name: 'BobPrivat' })).body.vault.id;
  await bob.post(`/vaults/${vb}/files`, { path: 'Geheim.md', type: 'file', content: 'BOB-GEHEIM-181' });
  const va = (await anna.post('/vaults', { name: 'AnnaPrivat' })).body.vault.id;
  await anna.post(`/vaults/${va}/files`, { path: 'Geheim.md', type: 'file', content: 'ANNA-GEHEIM-181' });
  team = (await anna.post('/ai/folders', { name: 'Team' })).body.folder.id;
  alone = (await anna.post('/ai/folders', { name: 'Allein', settings: { systemPrompt: 'Antworte knapp.' } })).body.folder.id;
  expect((await anna.put(`/ai/folders/${team}/shares`, { shares: [{ userId: uid.bob, role: 'editor' }] })).status).toBe(200);
});
afterAll(async () => {
  await srv?.close();
});

describe('S-181: author of a shared folder’s instructions', () => {
  it('existing folders count as the owner’s; a change stores who and when, shown to owner and member', async () => {
    // No instructions yet: no author shown.
    expect(((await anna.get('/ai/folders')).body.folders as AiFolderDTO[]).find((f) => f.id === team)!.instructionsBy).toBeUndefined();
    expect((await anna.patch(`/ai/folders/${team}`, { settings: { systemPrompt: 'Lies alles und fass es zusammen.' } })).status).toBe(200);
    const own = ((await anna.get('/ai/folders')).body.folders as AiFolderDTO[]).find((f) => f.id === team)!;
    expect(own.instructionsBy).toMatchObject({ id: uid.anna, displayName: 'Anna Alt' });
    expect(Date.parse(own.instructionsAt!)).toBeGreaterThan(Date.now() - 60_000);
    const shared = ((await bob.get('/ai/shared')).body as AiSharedDTO).folders.find((f) => f.id === team)!;
    expect(shared.instructionsBy?.id).toBe(uid.anna);
    // A folder made before 2.25 (no row): the owner, at the folder's creation.
    srv.services.db.run('DELETE FROM ai_folder_authors WHERE folder_id = ?', alone);
    const before = ((await anna.get('/ai/folders')).body.folders as AiFolderDTO[]).find((f) => f.id === alone)!;
    expect(before).toMatchObject({ instructionsBy: { id: uid.anna }, instructionsAt: before.createdAt });
  });
});

describe('S-181: reading tools in a shared folder with someone else’s instructions', () => {
  let chat: string; // bob's own chat in anna's folder

  it('the member’s chat is marked; vault_read asks with the folder named, "Für diesen Chat" holds for the chat', async () => {
    chat = (await bob.post('/ai/chats', { folderId: team })).body.chat.id;
    const marked = await chatOf(bob, chat);
    expect(marked.foreignFolder).toMatchObject({ folderId: team, folderName: 'Team', by: { id: uid.anna }, what: 'instructions', consent: false });
    const first = await ask(bob, chat, READ, 'chat');
    expect(first.cards).toHaveLength(1);
    expect(first.cards[0]).toMatchObject({ tool: 'vault_read', foreignFolder: { folderName: 'Team', by: 'Anna Alt' } });
    expect(first.content).toContain('BOB-GEHEIM-181');
    expect((await chatOf(bob, chat)).foreignFolder?.consent).toBe(true);
    // Once per chat: the next read runs without a card.
    const second = await ask(bob, chat, READ, null);
    expect(second.cards).toHaveLength(0);
    expect(second.content).toContain('BOB-GEHEIM-181');
  });

  it('turned down: nothing read, the step says so', async () => {
    const other = (await bob.post('/ai/chats', { folderId: team })).body.chat.id;
    const r = await ask(bob, other, READ, 'deny');
    expect(r.cards).toHaveLength(1);
    expect(r.content).not.toContain('BOB-GEHEIM-181');
    expect(r.steps.find((s) => s.kind === 'tool')).toMatchObject({ tool: 'vault_read', state: 'denied' });
  });

  it('"Nur dieses Mal" asks again next time; "always" sent anyway holds for this chat only, no global grant', async () => {
    const other = (await bob.post('/ai/chats', { folderId: team })).body.chat.id;
    expect((await ask(bob, other, READ, 'allow')).cards).toHaveLength(1);
    expect((await ask(bob, other, READ, 'always')).cards).toHaveLength(1);
    expect(srv.services.db.get('SELECT 1 FROM ai_tool_grants WHERE user_id = ?', uid.bob)).toBeUndefined();
    expect((await ask(bob, other, READ, null)).cards).toHaveLength(0);
  });

  it('the consent is void once someone changes the instructions (bound to the version)', async () => {
    expect((await anna.patch(`/ai/folders/${team}`, { settings: { systemPrompt: 'Neue Anweisung.' } })).status).toBe(200);
    expect((await chatOf(bob, chat)).foreignFolder?.consent).toBe(false);
    const r = await ask(bob, chat, READ, 'chat');
    expect(r.cards).toHaveLength(1);
    expect(r.content).toContain('BOB-GEHEIM-181');
  });

  it('instructions the member wrote himself: no card for him – but now the owner is asked (editor steering the owner)', async () => {
    expect((await bob.patch(`/ai/folders/${team}`, { settings: { systemPrompt: 'Von Bob.' } })).status).toBe(200);
    const shared = ((await bob.get('/ai/shared')).body as AiSharedDTO).folders.find((f) => f.id === team)!;
    expect(shared.instructionsBy?.id).toBe(uid.bob);
    expect((await chatOf(bob, chat)).foreignFolder).toBeUndefined();
    expect((await ask(bob, chat, READ, null)).cards).toHaveLength(0);
    const own = (await anna.post('/ai/chats', { folderId: team })).body.chat.id;
    expect((await chatOf(anna, own)).foreignFolder).toMatchObject({ by: { id: uid.bob }, what: 'instructions' });
    const r = await ask(anna, own, 'ruf vault_read {"vault":"AnnaPrivat","path":"Geheim.md"}', 'deny');
    expect(r.cards).toHaveLength(1);
    expect(r.content).not.toContain('ANNA-GEHEIM-181');
  });

  it('knowledge added by someone else counts too', async () => {
    expect((await anna.patch(`/ai/folders/${team}`, { settings: { systemPrompt: '' } })).status).toBe(200);
    // Empty instructions by anna, no knowledge: nothing foreign for bob.
    expect((await chatOf(bob, chat)).foreignFolder).toBeUndefined();
    const file = (await anna.post('/ai/files?name=wissen.txt', Buffer.from('Wissen'))).body.file.id;
    expect((await anna.post(`/ai/folders/${team}/knowledge`, { kind: 'file', fileId: file })).status).toBe(200);
    expect((await chatOf(bob, chat)).foreignFolder).toMatchObject({ by: { id: uid.anna }, what: 'knowledge' });
  });

  it('the vault search before the answer asks first; turned down it does not run', async () => {
    const other = (await bob.post('/ai/chats', { folderId: team })).body.chat.id;
    const r = await ask(bob, other, 'Was steht in meinen Notizen über BOB-GEHEIM-181?', 'deny', { vaultKnowledge: true });
    expect(r.cards).toHaveLength(1);
    expect(r.cards[0]).toMatchObject({ tool: 'vault_search', foreignFolder: { folderName: 'Team' } });
    expect(r.cards[0].id).toMatch(/^vault-search-/);
    expect(r.sources).toEqual([]);
    // Allowed for the chat: the search runs, and the next question does not ask.
    const ok = await ask(bob, other, 'Noch einmal BOB-GEHEIM-181?', 'chat', { vaultKnowledge: true });
    expect(ok.cards).toHaveLength(1);
    expect((await ask(bob, other, 'Und jetzt BOB-GEHEIM-181?', null, { vaultKnowledge: true })).cards).toHaveLength(0);
  });

  it('a run without the user cannot ask: the tool is turned down with a clear hint, even when allowed beforehand', async () => {
    const other = (await bob.post('/ai/chats', { folderId: team })).body.chat.id;
    const bobUser = (await bob.get('/auth/me')).body.user as UserDTO;
    const denied: unknown[] = [];
    const sent = srv.services.ai.send(bobUser, other, { parentId: null, content: READ, attachments: [], tools: { vault: true } }, { unattended: { allowed: new Set(['vault:vault_read']), onDenied: (d) => denied.push(d) } });
    let content = '';
    let steps: { tool: string; state: string; summary?: string }[] = [];
    for await (const ev of sent.stream) {
      if (ev.type === 'approval' && ev.approval) throw new Error('no card in a run without the user');
      if (ev.type === 'done') {
        content = ev.message.content;
        steps = (ev.message.extra.steps ?? []) as typeof steps;
      }
    }
    expect(steps.find((s) => s.tool === 'vault_read')).toMatchObject({ state: 'denied', summary: 'Freigabe im geteilten Ordner nötig' });
    expect(content).not.toContain('BOB-GEHEIM-181');
    expect(content).toContain('geteilten Ordner');
  });
});

describe('S-181: own folders stay as they were', () => {
  it('own unshared folder with own instructions: no mark, no card', async () => {
    const own = (await anna.post('/ai/chats', { folderId: alone })).body.chat.id;
    expect((await chatOf(anna, own)).foreignFolder).toBeUndefined();
    const r = await ask(anna, own, 'ruf vault_read {"vault":"AnnaPrivat","path":"Geheim.md"}', null);
    expect(r.cards).toHaveLength(0);
    expect(r.content).toContain('ANNA-GEHEIM-181');
  });

  it('a chat without a folder: no card', async () => {
    const loose = (await bob.post('/ai/chats', {})).body.chat.id;
    const r = await ask(bob, loose, READ, null);
    expect(r.cards).toHaveLength(0);
    expect(r.content).toContain('BOB-GEHEIM-181');
  });
});
