import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { createSseParser, type AiImageEvent, type AiStreamEvent } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** Fixes of the review after 2.17.0 (register docs/plans/2026-10-15-gesamtpruefung.md, G-xx; security S-54/S-55). */

let server: TestServer;
let admin: Client;
let alice: Client;
let chatModel = '';
const models: Record<string, string> = {};
let vault = '';

async function stream<T>(c: Client, path: string, body: unknown, onEvent: (ev: T, mid: string) => unknown = () => undefined): Promise<T[]> {
  const res = await fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw Object.assign(new Error('http'), { status: res.status, body: await res.json() });
  const events: T[] = [];
  const queue: Promise<unknown>[] = [];
  let mid = '';
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as T & { type: string; message?: { id: string } };
    if (ev.type === 'meta' && ev.message) mid = ev.message.id;
    events.push(ev);
    queue.push(Promise.resolve(onEvent(ev, mid)));
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  await Promise.all(queue);
  return events;
}
async function ask(c: Client, body: Record<string, unknown>, chat?: string) {
  const id = chat ?? ((await c.post('/ai/chats', {})).body.chat.id as string);
  // Tool calls are allowed (the delete and move tools ask).
  const events = await stream<AiStreamEvent>(c, `/ai/chats/${id}/messages`, { parentId: null, ...body }, (ev, mid) => ev.type === 'approval' && ev.approval && c.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: 'allow' }));
  return { chat: id, message: (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }> | undefined)?.message };
}
const image = (c: Client, body: Record<string, unknown>) => stream<AiImageEvent>(c, '/ai/images', body);
const doneOf = (events: AiImageEvent[]) => events.find((e) => e.type === 'done') as Extract<AiImageEvent, { type: 'done' }> | undefined;
const errorOf = (events: AiImageEvent[]) => (events.find((e) => e.type === 'error') as Extract<AiImageEvent, { type: 'error' }> | undefined)?.message;
const tree = async (v: string) => ((await alice.get(`/vaults/${v}/tree`)).body.entries as { path: string }[]).map((e) => e.path);
const png = (w = 64, h = 64) => sharp({ create: { width: w, height: h, channels: 3, background: '#0af' } }).png().toBuffer();

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: `http://127.0.0.1:9/x` } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600, maxParallel: 10, imageGen: { toolApproval: 'auto' }, tools: { vaultWriteEnabled: true } });
  const conn = async (name: string, baseUrl: string) => (await admin.post('/admin/ai/connections', { name, type: 'openai', baseUrl, apiKey: 'geheim-1234' })).body.connection.id as string;
  const enable = async (connId: string, modelId: string) => {
    const list = (await admin.post(`/admin/ai/connections/${connId}/sync`)).body.models as { id: string; modelId: string }[];
    const m = list.find((x) => x.modelId === modelId)!;
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    return m.id;
  };
  const mock = await conn('Mock', `${server.url}/api/v1/_test/llm/v1`);
  chatModel = await enable(mock, 'mock-model');
  await admin.patch(`/admin/ai/models/${chatModel}`, { isDefault: true });
  const img = await conn('OpenAI Bilder', `${server.url}/api/v1/_test/img/openai/v1`);
  models.gpt = await enable(img, 'gpt-image-1');
  models.dalle = await enable(img, 'dall-e-3');
  vault = (await alice.post('/vaults', { name: 'Tresor' })).body.vault.id;
  await alice.post(`/vaults/${vault}/files`, { path: 'Notiz.md', type: 'file', content: '# Notiz\n' });
  await alice.post(`/vaults/${vault}/files`, { path: 'Offen/Plan.md', type: 'file', content: 'offen' });
  await alice.post(`/vaults/${vault}/files`, { path: 'Projekte/Geheim.md', type: 'file', content: 'geheim' });
  await alice.post(`/vaults/${vault}/files`, { path: 'Projekte/Offen.md', type: 'file', content: 'offen' });
  await alice.req('PUT', `/vaults/${vault}/raw?path=${encodeURIComponent('Geheim/foto.png')}`, await png(80, 60));
  expect((await alice.post(`/vaults/${vault}/protections`, { path: 'Geheim', password: 'pw-123456', lockRead: true })).status).toBe(200);
  expect((await alice.post(`/vaults/${vault}/protections`, { path: 'Projekte/Geheim.md', password: 'pw-123456', lockRead: true })).status).toBe(200);
  expect((await alice.post(`/vaults/${vault}/protections`, { path: 'Notiz.md', password: 'pw-123456', lockRead: false })).status).toBe(200);
});
afterAll(async () => {
  await server?.close();
});

describe('S-54: a lock holds for every spelling of a path', () => {
  it('the protection service cleans separators as the file layer does', async () => {
    const svc = server.services.protections;
    const locked = svc.lockChecker(vault, null, 'read');
    for (const p of ['Geheim/foto.png', '/Geheim/foto.png', './Geheim/foto.png', 'Geheim//foto.png', 'Geheim\\foto.png', '//geheim/./FOTO.png']) expect(locked(p), p).toBe(true);
    expect(locked('Offen/Plan.md')).toBe(false);
    expect(svc.hasLockedWithin(vault, null, '/Projekte/')).toBe(true);
  });

  it('a picture of the vault behind a lock is not sent to an image service, however it is spelled', async () => {
    for (const path of ['/Geheim/foto.png', 'Geheim//foto.png', './Geheim/foto.png']) await expect(image(alice, { prompt: 'x', modelId: models.gpt, vaultRef: { vaultId: vault, path } }), path).rejects.toMatchObject({ status: 423 });
    await expect(image(alice, { prompt: 'x', modelId: models.gpt, vaultRef: { vaultId: vault, path: '.vault/settings.json' } })).rejects.toMatchObject({ status: 400 });
  });

  it('the image tool cannot read it either ("Vault//Geheim/…")', async () => {
    const r = await ask(alice, { content: 'ruf image_edit {"prompt":"x","images":["vault:Tresor//Geheim/foto.png"]}' });
    expect(r.message?.content).toContain('geschützt');
    expect(r.message?.attachments).toEqual([]);
  });

  it('saving a picture neither writes into a locked folder nor embeds into a locked note', async () => {
    const pic = doneOf(await image(alice, { prompt: 'Möwe', modelId: models.gpt }))!.images[0];
    expect((await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, folder: 'Offen//../Geheim' })).status).toBe(400);
    expect((await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, folder: '/Geheim/' })).status).toBe(423);
    expect((await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, folder: 'Offen', notePath: '/Notiz.md', embed: true })).status).toBe(423);
    const ok = (await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, folder: '/Offen/' })).body;
    expect(ok.path).toBe('Offen/mowe-1.png');
  });
});

describe('S-55: bulk tools keep their hands off folders with locked notes', () => {
  it('note_delete and note_move refuse a folder that holds a locked note, as the file routes do', async () => {
    const del = await ask(alice, { content: 'ruf note_delete json<<<{"vault":"Tresor","paths":["Projekte"]}>>>' });
    expect(del.message?.content).toContain('Projekte: enthält kennwortgeschützte Inhalte');
    expect(await tree(vault)).toEqual(expect.arrayContaining(['Projekte/Geheim.md', 'Projekte/Offen.md']));
    const mv = await ask(alice, { content: 'ruf note_move json<<<{"vault":"Tresor","moves":[{"from":"Projekte","to":"Archiv/Projekte"}]}>>>' });
    expect(mv.message?.content).toContain('enthält kennwortgeschützte Inhalte');
    expect(await tree(vault)).toContain('Projekte/Geheim.md');
    // A target spelled with empty parts is locked too.
    const into = await ask(alice, { content: 'ruf note_move json<<<{"vault":"Tresor","moves":[{"from":"Offen/Plan.md","to":"Geheim//Plan.md"}]}>>>' });
    expect(into.message?.content).toContain('mit Kennwort geschützt');
    expect(await tree(vault)).toContain('Offen/Plan.md');
  });
});

describe('pictures: limit, gallery, chats (G-03 … G-09)', () => {
  it('G-03/G-12: deleting pictures does not give the day’s pictures back', async () => {
    const used = (await alice.get('/ai/config')).body.imageGen.usedToday as number;
    await admin.put('/admin/ai/settings', { imageGen: { dailyLimit: used + 1 } });
    const pic = doneOf(await image(alice, { prompt: 'eins', modelId: models.gpt }))!.images[0];
    expect((await alice.del(`/ai/images/${pic.id}`)).status).toBe(200);
    expect(errorOf(await image(alice, { prompt: 'zwei', modelId: models.gpt }))).toContain('Tageslimit');
    expect((await alice.get('/ai/config')).body.imageGen.usedToday).toBe(used + 1);
    await admin.put('/admin/ai/settings', { imageGen: { dailyLimit: 0 } });
  });

  it('G-04: parallel requests cannot pass the limit together', async () => {
    const used = (await alice.get('/ai/config')).body.imageGen.usedToday as number;
    await admin.put('/admin/ai/settings', { imageGen: { dailyLimit: used + 2 } });
    const all = await Promise.all(Array.from({ length: 5 }, (_, i) => image(alice, { prompt: `langsam ${i}`, modelId: models.gpt }).catch(() => [] as AiImageEvent[])));
    expect(all.filter((ev) => doneOf(ev)).length).toBe(2);
    await admin.put('/admin/ai/settings', { imageGen: { dailyLimit: 0 } });
  });

  it('G-04: picture requests count for the parallel answers of a user', async () => {
    await admin.put('/admin/ai/settings', { maxParallel: 1 });
    const slow = image(alice, { prompt: 'langsam', modelId: models.gpt });
    await new Promise((r) => setTimeout(r, 100));
    await expect(image(alice, { prompt: 'zweites', modelId: models.gpt })).rejects.toMatchObject({ status: 429 });
    expect(doneOf(await slow)).toBeTruthy();
    // Done: the slot is free again.
    expect(doneOf(await image(alice, { prompt: 'drittes', modelId: models.gpt }))).toBeTruthy();
    await admin.put('/admin/ai/settings', { maxParallel: 10 });
  });

  it('G-05: deleting a chat keeps its pictures in the gallery; a temporary chat leaves nothing', async () => {
    const r = await ask(alice, { content: 'Ein Leuchtturm', modelId: models.gpt });
    const id = r.message!.attachments[0].id;
    expect((await alice.del(`/ai/chats/${r.chat}`)).status).toBe(200);
    const kept = (await alice.get(`/ai/images/${id}`)).body.image;
    expect(kept).toMatchObject({ id, chatId: null, prompt: 'Ein Leuchtturm' });
    expect((await alice.req('GET', `/ai/files/${id}`)).status).toBe(200);
    // The nightly cleanup leaves it as a picture without chat.
    server.services.ai.cleanup();
    expect((await alice.req('GET', `/ai/files/${id}`)).status).toBe(200);
    const temp = (await alice.post('/ai/chats', { temporary: true })).body.chat.id as string;
    const t = await ask(alice, { content: 'Ein Boot', modelId: models.gpt }, temp);
    const tid = t.message!.attachments[0].id;
    expect((await alice.del(`/ai/chats/${temp}`)).status).toBe(200);
    expect((await alice.req('GET', `/ai/files/${tid}`)).status).toBe(404);
    expect((await alice.req('GET', `/ai/images/${tid}`)).status).toBe(404);
  });

  it('G-08: the gallery pages through pictures of the same moment without skipping', async () => {
    const r = await image(alice, { prompt: 'Vier Kiesel', modelId: models.gpt, params: { n: 4 } });
    expect(doneOf(r)?.images).toHaveLength(4);
    const db = (server.services as any).db;
    // As in a tight loop: the same millisecond for all four.
    const at = '2026-01-01T00:00:00.000Z';
    for (const i of doneOf(r)!.images) db.run('UPDATE ai_images SET created_at = ? WHERE file_id = ?', at, i.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = server.services.ai.gallery((await alice.get('/auth/me')).body.user.id, { q: 'Vier Kiesel', limit: 1, ...(cursor ? { cursor } : {}) });
      seen.push(...page.images.map((i) => i.id));
      cursor = page.next;
    } while (cursor);
    expect(seen.sort()).toEqual(doneOf(r)!.images.map((i) => i.id).sort());
  });

  // 2.23: pictures are in the library "Dateien" – the copy uses the same ones instead of copying them.
  it('G-09: a copied chat points to the same pictures (library) and keeps the edit inputs', async () => {
    const first = await ask(alice, { content: 'Ein Leuchtturm', modelId: models.gpt });
    const src = first.message!.attachments[0].id;
    const edit = await ask(alice, { content: 'Mach den Himmel violett', modelId: models.gpt, image: { refs: [src] } }, first.chat);
    expect(edit.message?.extra.image).toMatchObject({ inputs: [src] });
    const copy = (await alice.post(`/ai/chats/${first.chat}/clone`)).body.chat;
    const answers = copy.messages.filter((m: any) => m.role === 'assistant');
    const copied = answers[0].attachments[0].id;
    expect(copied).toBe(src);
    expect(answers[1].extra.image.inputs).toEqual([copied]);
    expect(server.services.db.get('SELECT 1 FROM ai_file_uses WHERE file_id = ? AND chat_id = ?', src, copy.id)).toBeTruthy();
  });

  it('G-06: the edit tool takes a model that can edit when none is named', async () => {
    await admin.put('/admin/ai/settings', { imageGen: { defaultModel: models.dalle } });
    const r = await ask(alice, { content: 'ruf image_edit {"prompt":"mit Mond","images":["vault:Tresor/Offen/mowe-1.png"]}' });
    expect(r.message?.attachments).toHaveLength(1);
    expect((await admin.get('/_test/img/last')).body.openai).toMatchObject({ path: 'edits', body: { model: 'gpt-image-1' } });
    await admin.put('/admin/ai/settings', { imageGen: { defaultModel: models.gpt } });
  });
});

describe('G-07: Claude plan – a stop while waiting for a slot', () => {
  it('leaves the queue without starting the CLI; the next run gets the slot', async () => {
    const { ClaudeCode } = await import('../src/services/ai/claude-code.js');
    const os = await import('node:os');
    const cc = new ClaudeCode(os.tmpdir(), 'http://127.0.0.1:9') as unknown as { slot: (id: string, signal?: AbortSignal) => Promise<(() => void) | null> };
    const a = await cc.slot('c');
    const b = await cc.slot('c');
    expect(a && b).toBeTruthy();
    const stop = new AbortController();
    const waiting = cc.slot('c', stop.signal);
    const next = cc.slot('c');
    stop.abort();
    expect(await waiting).toBeNull();
    a!();
    const got = await next;
    expect(got).toBeTruthy();
    // Stopped before: no slot at all.
    expect(await cc.slot('c', AbortSignal.abort())).toBeNull();
    b!();
    got!();
  });
});

describe('G-10: moving to another vault leaves hidden contents where they are', () => {
  it('a moved folder that holds a hidden folder stays with it, the copied files go', async () => {
    const other = (await alice.post('/vaults', { name: 'Ablage' })).body.vault.id as string;
    await alice.post(`/vaults/${vault}/files`, { path: 'Reise/Plan.md', type: 'file', content: 'plan' });
    await alice.post(`/vaults/${vault}/files`, { path: 'Reise/Tage/Montag.md', type: 'file', content: 'mo' });
    await alice.post(`/vaults/${vault}/files`, { path: 'Reise/Fotos/Notiz.md', type: 'file', content: 'f' });
    // Made outside the server (e.g. by a sync tool): the tree never shows it, the tool cannot copy it.
    const hidden = path.join(server.dataDir, 'vaults', vault, 'Reise', 'Tage', '.sync');
    fs.mkdirSync(hidden, { recursive: true });
    fs.writeFileSync(path.join(hidden, 'state.json'), '{}');
    const r = await ask(alice, { content: 'ruf note_copy json<<<{"from_vault":"Tresor","to_vault":"Ablage","paths":["Reise"],"move":true}>>>' });
    expect(r.message?.content).toContain('3 Dateien');
    expect(r.message?.content).toContain('versteckte Inhalte');
    expect(await tree(other)).toEqual(expect.arrayContaining(['Reise/Plan.md', 'Reise/Tage/Montag.md', 'Reise/Fotos/Notiz.md']));
    // The source keeps only the folders on the way to the hidden one, and the hidden one itself.
    const left = (await tree(vault)).filter((p) => p.startsWith('Reise'));
    expect(left.sort()).toEqual(['Reise', 'Reise/Tage']);
    expect(fs.existsSync(path.join(hidden, 'state.json'))).toBe(true);
  });

  it('without hidden contents the folder goes as a whole (one entry in the trash)', async () => {
    await alice.post(`/vaults/${vault}/files`, { path: 'Kurz/A.md', type: 'file', content: 'a' });
    await alice.post(`/vaults/${vault}/files`, { path: 'Kurz/Unter/B.md', type: 'file', content: 'b' });
    const r = await ask(alice, { content: 'ruf note_copy json<<<{"from_vault":"Tresor","to_vault":"Ablage","paths":["Kurz"],"move":true}>>>' });
    expect(r.message?.content).not.toContain('versteckte Inhalte');
    expect((await tree(vault)).some((p) => p.startsWith('Kurz'))).toBe(false);
    const trash = (await alice.get(`/vaults/${vault}/history/deleted`)).body;
    expect(JSON.stringify(trash)).toContain('Kurz');
  });
});

describe('G-13: the unused column is gone', () => {
  it('ai_connections has no options_json after migration 23', () => {
    const cols = (server.services.db.all('PRAGMA table_info(ai_connections)') as { name: string }[]).map((c) => c.name);
    expect(cols).not.toContain('options_json');
    expect(cols).toContain('headers_json');
  });
});
