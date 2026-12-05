import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_LIBRARY_FOLDER_DEPTH, libraryFolderPath, type AiAttachment, type AiLibraryFolder, type AiLibraryPage } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.32 Paket D: folders in "Dateien" and "Dateien ablegen: im eigenen Ordner" of a chat folder. */

let srv: TestServer;
let owner: Client;
let bob: Client;

const upload = async (name: string, data: string, c = owner) => (await c.req('POST', `/ai/library/files?name=${encodeURIComponent(name)}`, Buffer.from(data))).body.file as { id: string };
const chatUpload = async (name: string, data: string, c = owner) => (await c.req('POST', `/ai/files?name=${encodeURIComponent(name)}`, Buffer.from(data))).body.file as AiAttachment;
const send = async (chatId: string, attachments: string[], c = owner) => {
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'Hallo', attachments }) });
  await res.text();
  return res.status;
};
const folders = async (c = owner) => (await c.get('/ai/library/folders')).body.folders as AiLibraryFolder[];
const lib = async (q = '', c = owner) => (await c.get(`/ai/library${q}`)).body as AiLibraryPage;
const mk = async (name: string, parentId: string | null = null, c = owner) => c.post('/ai/library/folders', { name, parentId });

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, autoTitle: false });
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
});
afterAll(() => srv?.close());

describe('library folders', () => {
  it('create, nest, rename, move files in and list per folder; search goes over all', async () => {
    const home = (await mk('Homelab')).body.folder as AiLibraryFolder;
    const sub = (await mk('Netzpläne', home.id)).body.folder as AiLibraryFolder;
    expect(sub.parentId).toBe(home.id);
    expect(libraryFolderPath(await folders(), sub.id).map((f) => f.name)).toEqual(['Homelab', 'Netzpläne']);
    const a = await upload('plan.txt', 'A');
    const b = await upload('notiz.txt', 'B');
    expect((await owner.post('/ai/library/move', { ids: [a.id], folderId: sub.id })).body.moved).toBe(1);
    expect((await lib(`?folder=${sub.id}`)).files.map((f) => f.name)).toEqual(['plan.txt']);
    expect((await lib('?folder=root')).files.map((f) => f.id)).toContain(b.id);
    expect((await lib('?folder=root')).files.map((f) => f.id)).not.toContain(a.id);
    // Search without a folder: everything, with the folder of each file.
    const all = await lib('?q=plan');
    expect(all.files.find((f) => f.id === a.id)?.folderId).toBe(sub.id);
    expect((await folders()).find((f) => f.id === sub.id)?.files).toBe(1);
    // Rename, duplicate names on one level refused.
    expect((await owner.patch(`/ai/library/folders/${sub.id}`, { name: 'Pläne' })).body.folder.name).toBe('Pläne');
    expect((await mk('pläne', home.id)).status).toBe(400);
    // Never into itself or below itself.
    expect((await owner.patch(`/ai/library/folders/${home.id}`, { parentId: sub.id })).status).toBe(400);
    expect((await owner.patch(`/ai/library/folders/${home.id}`, { parentId: home.id })).status).toBe(400);
  });

  it('deleting a folder hands files and subfolders to its parent; nothing is deleted', async () => {
    const top = (await mk('Oben')).body.folder as AiLibraryFolder;
    const mid = (await mk('Mitte', top.id)).body.folder as AiLibraryFolder;
    const low = (await mk('Unten', mid.id)).body.folder as AiLibraryFolder;
    const f = await upload('tief.txt', 'T');
    await owner.post('/ai/library/move', { ids: [f.id], folderId: mid.id });
    expect((await owner.del(`/ai/library/folders/${mid.id}`)).status).toBe(200);
    const list = await folders();
    expect(list.find((x) => x.id === mid.id)).toBeUndefined();
    expect(list.find((x) => x.id === low.id)?.parentId).toBe(top.id);
    expect((await lib(`?folder=${top.id}`)).files.map((x) => x.id)).toEqual([f.id]);
  });

  it('bounds: depth, names, foreign folders and files', async () => {
    let parent: string | null = null;
    for (let i = 0; i < AI_LIBRARY_FOLDER_DEPTH; i++) parent = ((await mk(`Ebene ${i}`, parent)).body.folder as AiLibraryFolder).id;
    expect((await mk('zu tief', parent)).status).toBe(400);
    expect((await mk('')).status).toBe(400);
    expect((await mk('x'.repeat(101))).status).toBe(400);
    // Bob: none of the owner's folders, cannot use or change them, cannot move the owner's files.
    const mine = (await mk('Privat')).body.folder as AiLibraryFolder;
    const f = await upload('geheim.txt', 'KANARIE');
    expect(await folders(bob)).toEqual([]);
    expect((await mk('Bobs', mine.id, bob)).status).toBe(404);
    expect((await bob.patch(`/ai/library/folders/${mine.id}`, { name: 'x' })).status).toBe(404);
    expect((await bob.del(`/ai/library/folders/${mine.id}`)).status).toBe(404);
    expect((await bob.post('/ai/library/move', { ids: [f.id], folderId: null })).body.moved).toBe(0);
    const bobs = (await mk('Bobs', null, bob)).body.folder as AiLibraryFolder;
    expect((await owner.post('/ai/library/move', { ids: [f.id], folderId: bobs.id })).status).toBe(404);
    expect(JSON.stringify(await lib(`?folder=${mine.id}`, bob))).not.toContain('KANARIE');
  });

  it('a chat folder with "im eigenen Ordner" files its chats\' uploads into a folder named after it (made on first need)', async () => {
    const aiFolder = (await owner.post('/ai/folders', { name: 'Bewerbung' })).body.folder.id as string;
    const chat = (await owner.post('/ai/chats', { folderId: aiFolder })).body.chat.id as string;
    // Default (root): as before.
    const f1 = await chatUpload('alt.txt', 'eins');
    expect(await send(chat, [f1.id])).toBe(200);
    expect((await lib('?q=alt.txt')).files[0].folderId).toBeNull();
    // Switched to the own folder: live, for the existing chat.
    await owner.patch(`/ai/folders/${aiFolder}`, { settings: { files: 'folder' } });
    const f2 = await chatUpload('anschreiben.txt', 'zwei');
    expect(await send(chat, [f2.id])).toBe(200);
    const made = (await folders()).find((f) => f.aiFolder?.id === aiFolder)!;
    expect(made).toMatchObject({ name: 'Bewerbung', parentId: null, files: 1 });
    expect((await lib(`?folder=${made.id}`)).files.map((f) => f.name)).toEqual(['anschreiben.txt']);
    // The same folder next time; renamed by the user it stays linked.
    await owner.patch(`/ai/library/folders/${made.id}`, { name: 'Bewerbung 2026' });
    const f3 = await chatUpload('lebenslauf.txt', 'drei');
    await send(chat, [f3.id]);
    expect((await lib(`?folder=${made.id}`)).files.map((f) => f.name).sort()).toEqual(['anschreiben.txt', 'lebenslauf.txt']);
    // Deleted by the user: a new one on next need (the name is free again).
    await owner.del(`/ai/library/folders/${made.id}`);
    const f4 = await chatUpload('zeugnis.txt', 'vier');
    await send(chat, [f4.id]);
    const again = (await folders()).find((f) => f.aiFolder?.id === aiFolder)!;
    expect(again.id).not.toBe(made.id);
    expect(again.name).toBe('Bewerbung');
    // Back to the root.
    await owner.patch(`/ai/folders/${aiFolder}`, { settings: { files: 'root' } });
    const f5 = await chatUpload('neu.txt', 'fünf');
    await send(chat, [f5.id]);
    expect((await lib('?q=neu.txt')).files[0].folderId).toBeNull();
  });
});
