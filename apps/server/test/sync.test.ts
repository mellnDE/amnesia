import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { fileDocName, treeDocName, type TreeEntry } from '@vault/shared';
import { Client, connect, createUser, setupAdmin, sleep, startServer, waitFor, type Live, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let carol: Client;
let vaultId: string;
let fileId: string;
let ids: Record<string, string>;
const open: Live[] = [];

const diskPath = (p: string) => path.join(server.dataDir, 'vaults', vaultId, p);
async function live(c: Client, name: string) {
  const l = await connect(server, c.token!, name);
  open.push(l);
  return l;
}

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  carol = await createUser(admin, server, 'carol');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
  vaultId = (await alice.post('/vaults', { name: 'Live' })).body.vault.id;
  const entry = (await alice.post(`/vaults/${vaultId}/files`, { path: 'Notiz.md', type: 'file', content: 'Start\n' })).body.entry;
  fileId = entry.id;
  await alice.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'editor' });
  await alice.put(`/vaults/${vaultId}/members/${ids.carol}`, { role: 'viewer' });
  await server.services.workspace.watcherReady();
});

afterAll(async () => {
  for (const l of open) l.destroy();
  await server.close();
});

describe('realtime collaboration', () => {
  it('loads the document content from disk', async () => {
    const a = await live(alice, fileDocName(vaultId, fileId));
    expect(a.authFailed).toBeNull();
    expect(a.text.toString()).toBe('Start\n');
  });

  it('syncs concurrent edits between two editors', async () => {
    const a = await live(alice, fileDocName(vaultId, fileId));
    const b = await live(bob, fileDocName(vaultId, fileId));
    a.text.insert(a.text.length, 'Alice schreibt.\n');
    b.text.insert(0, 'Bob: ');
    await waitFor(() => a.text.toString() === b.text.toString() && a.text.toString().includes('Alice') && a.text.toString().includes('Bob'), 5000, 'convergence');
    expect(a.text.toString()).toBe('Bob: Start\nAlice schreibt.\n');
  });

  it('flushes the document to disk (debounced)', async () => {
    await waitFor(() => fs.readFileSync(diskPath('Notiz.md'), 'utf8') === 'Bob: Start\nAlice schreibt.\n', 5000, 'disk flush');
  });

  it('shares presence through awareness', async () => {
    const a = await live(alice, fileDocName(vaultId, fileId));
    const b = await live(bob, fileDocName(vaultId, fileId));
    a.provider.setAwarenessField('user', { name: 'Alice', color: '#f00' });
    await waitFor(() => [...b.provider.awareness!.getStates().values()].some((s: any) => s.user?.name === 'alice'), 5000, 'awareness (name enforced by server)');
    const online = (await alice.get(`/vaults/${vaultId}/online`)).body.users.map((u: any) => u.displayName).sort();
    expect(online).toEqual(['alice', 'bob']);
  });

  it('keeps viewers read-only: their edits are not applied', async () => {
    const c = await live(carol, fileDocName(vaultId, fileId));
    expect(c.authFailed).toBeNull();
    expect(c.provider.authorizedScope).toBe('readonly');
    const a = await live(alice, fileDocName(vaultId, fileId));
    const before = a.text.toString();
    c.text.insert(0, 'HACK ');
    await sleep(500);
    expect(a.text.toString()).toBe(before);
    const fresh = await live(alice, fileDocName(vaultId, fileId));
    expect(fresh.text.toString()).toBe(before);
  });

  it('rejects users without access and invalid tokens', async () => {
    const outsider = await createUser(admin, server, 'outsider');
    const o = await live(outsider, fileDocName(vaultId, fileId));
    expect(o.authFailed).not.toBeNull();
    const bad = await connect(server, 'invalid-token', fileDocName(vaultId, fileId));
    open.push(bad);
    expect(bad.authFailed).not.toBeNull();
    const wrongDoc = await live(alice, fileDocName(vaultId, 'doesnotexist'));
    expect(wrongDoc.authFailed).not.toBeNull();
  });

  it('disconnects a member immediately when access is revoked', async () => {
    const b = await live(bob, fileDocName(vaultId, fileId));
    expect(b.closed).toBe(false);
    await alice.del(`/vaults/${vaultId}/members/${ids.bob}`);
    await waitFor(() => b.closed, 5000, 'close after revoke');
    const again = await live(bob, fileDocName(vaultId, fileId));
    expect(again.authFailed).not.toBeNull();
    await alice.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'editor' });
  });

  it('downgrading to viewer takes effect on reconnect', async () => {
    const b = await live(bob, fileDocName(vaultId, fileId));
    expect(b.provider.authorizedScope).toBe('read-write');
    await alice.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'viewer' });
    await waitFor(() => b.closed, 5000, 'close after downgrade');
    const again = await live(bob, fileDocName(vaultId, fileId));
    expect(again.provider.authorizedScope).toBe('readonly');
    await alice.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'editor' });
  });
});

describe('file tree document', () => {
  it('streams tree changes to connected clients and is read-only', async () => {
    const t = await live(bob, treeDocName(vaultId));
    expect(t.provider.authorizedScope).toBe('readonly');
    const entries = t.doc.getMap<TreeEntry>('entries');
    expect(entries.has('Notiz.md')).toBe(true);
    await alice.post(`/vaults/${vaultId}/files`, { path: 'Ordner/Neu.md', type: 'file', content: 'neu' });
    await waitFor(() => entries.has('Ordner/Neu.md') && entries.has('Ordner'), 5000, 'tree add');
    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Ordner/Neu.md', to: 'Ordner/Umbenannt.md' });
    await waitFor(() => !entries.has('Ordner/Neu.md') && entries.has('Ordner/Umbenannt.md'), 5000, 'tree rename');
    await alice.del(`/vaults/${vaultId}/files?path=Ordner`);
    await waitFor(() => !entries.has('Ordner') && !entries.has('Ordner/Umbenannt.md'), 5000, 'tree delete');
    // Client-side tampering is ignored.
    entries.set('Fake.md', { path: 'Fake.md', type: 'file' });
    await sleep(300);
    const t2 = await live(alice, treeDocName(vaultId));
    expect(t2.doc.getMap('entries').has('Fake.md')).toBe(false);
  });

  it('keeps an open document alive across a rename', async () => {
    const id = (await alice.post(`/vaults/${vaultId}/files`, { path: 'Rename.md', type: 'file', content: 'abc' })).body.entry.id;
    const a = await live(alice, fileDocName(vaultId, id));
    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Rename.md', to: 'Renamed.md' });
    a.text.insert(3, 'def');
    await waitFor(() => fs.existsSync(diskPath('Renamed.md')) && fs.readFileSync(diskPath('Renamed.md'), 'utf8') === 'abcdef', 5000, 'write to new path');
    expect(fs.existsSync(diskPath('Rename.md'))).toBe(false);
  });
});

describe('offline cache consistency', () => {
  it('reloading a never-edited document yields the same CRDT items (no duplication with client caches)', async () => {
    const id = (await alice.post(`/vaults/${vaultId}/files`, { path: 'Cache.md', type: 'file', content: 'Einmal\n' })).body.entry.id;
    // First session: the client caches the document state (like y-indexeddb does).
    const first = await live(alice, fileDocName(vaultId, id));
    const cached = Y.encodeStateAsUpdate(first.doc);
    first.destroy();
    // Let the server unload the document.
    await sleep(600);
    await server.services.workspace.flush();
    for (const [name, doc] of server.services.workspace.hocuspocus.documents) if (name.endsWith(id)) await server.services.workspace.hocuspocus.unloadDocument(doc);
    // Second session starts from the cached state, then syncs with the server.
    const doc = new Y.Doc();
    Y.applyUpdate(doc, cached);
    const second = await live(alice, fileDocName(vaultId, id));
    Y.applyUpdate(second.doc, cached);
    await sleep(300);
    expect(second.text.toString()).toBe('Einmal\n');
    const third = await live(bob, fileDocName(vaultId, id));
    expect(third.text.toString()).toBe('Einmal\n');
  });
});

describe('external changes (SMB / Obsidian desktop)', () => {
  it('merges an external edit into an open document without losing concurrent edits', async () => {
    const id = (await alice.post(`/vaults/${vaultId}/files`, { path: 'Extern.md', type: 'file', content: 'Zeile 1\nZeile 2\n' })).body.entry.id;
    const a = await live(alice, fileDocName(vaultId, id));
    // Someone edits the file on the share …
    fs.writeFileSync(diskPath('Extern.md'), 'Zeile 1 (extern)\nZeile 2\n');
    await waitFor(() => a.text.toString() === 'Zeile 1 (extern)\nZeile 2\n', 8000, 'external merge');
    // … and a live edit afterwards is still written back to disk.
    a.text.insert(a.text.length, 'Zeile 3\n');
    await waitFor(() => fs.readFileSync(diskPath('Extern.md'), 'utf8') === 'Zeile 1 (extern)\nZeile 2\nZeile 3\n', 5000, 'write back');
  });

  it('picks up files created and deleted outside the server', async () => {
    const t = await live(alice, treeDocName(vaultId));
    const entries = t.doc.getMap<TreeEntry>('entries');
    fs.mkdirSync(diskPath('Extern'), { recursive: true });
    fs.writeFileSync(diskPath('Extern/Von SMB.md'), 'Hallo von außen #extern');
    await waitFor(() => entries.has('Extern/Von SMB.md'), 8000, 'external add');
    expect(entries.get('Extern/Von SMB.md')!.id).toBeTruthy();
    await waitFor(async () => (await alice.get(`/vaults/${vaultId}/search?q=außen`)).body.hits.length === 1, 5000, 'index external');
    fs.rmSync(diskPath('Extern/Von SMB.md'));
    await waitFor(() => !entries.has('Extern/Von SMB.md'), 8000, 'external delete');
  });

  it('applies edits made while the document was closed when it is opened again', async () => {
    const id = (await alice.post(`/vaults/${vaultId}/files`, { path: 'Offline.md', type: 'file', content: 'v1' })).body.entry.id;
    const a = await live(alice, fileDocName(vaultId, id));
    a.text.insert(2, ' live');
    await waitFor(() => fs.readFileSync(diskPath('Offline.md'), 'utf8') === 'v1 live', 5000, 'flush');
    a.destroy();
    await sleep(400);
    fs.writeFileSync(diskPath('Offline.md'), 'v2 extern');
    await sleep(400);
    const b = await live(bob, fileDocName(vaultId, id));
    expect(b.text.toString()).toBe('v2 extern');
  });

  it('ignores hidden folders like .obsidian', async () => {
    fs.mkdirSync(diskPath('.obsidian'), { recursive: true });
    fs.writeFileSync(diskPath('.obsidian/app.json'), '{}');
    await sleep(500);
    const tree = (await alice.get(`/vaults/${vaultId}/tree`)).body.entries.map((e: any) => e.path);
    expect(tree.some((p: string) => p.startsWith('.obsidian'))).toBe(false);
  });
});

describe('rate limiting', () => {
  it('throttles repeated failed logins per user', async () => {
    const c = new Client(server.url);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await c.post('/auth/login', { username: 'victim', password: 'wrong' })).status;
    expect(last).toBe(429);
    // Other usernames are not affected.
    expect((await c.post('/auth/login', { username: 'alice', password: 'alice-password' })).status).toBe(200);
  });
});

describe('persistence', () => {
  it('survives a server restart (CRDT state + files)', async () => {
    const content = fs.readFileSync(diskPath('Notiz.md'), 'utf8');
    for (const l of open.splice(0)) l.destroy();
    await server.stop();
    // Start a second server on the same data directory; afterAll cleans it up.
    server = await startServer({ dataDir: server.dataDir });
    const c = new Client(server.url);
    await c.login('alice', 'alice-password');
    const l = await live(c, fileDocName(vaultId, fileId));
    expect(l.text.toString()).toBe(content);
    // The search index is rebuilt lazily after the restart; under load this can take a moment.
    let hits: string[] = [];
    for (let i = 0; i < 40 && !hits.includes('Notiz.md'); i++) {
      hits = (await c.get(`/vaults/${vaultId}/search?q=Alice`)).body.hits.map((h: any) => h.path);
      if (!hits.includes('Notiz.md')) await sleep(100);
    }
    expect(hits).toContain('Notiz.md');
  });
});

