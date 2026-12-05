import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { fileDocName, normalizeEol, toDiskText } from '@vault/shared';
import { Client, connect, setupAdmin, sleep, startServer, waitFor, type Live, type TestServer } from './helpers.js';

/*
 * Q-156 (2.18.2): notes with CRLF line endings. CodeMirror counts a line break as one character and y-codemirror.next
 * maps its positions 1:1 onto the Y.Text – with "\r\n" in it every edit landed shifted by the "\r" in front of it
 * ("DrXei"). The realtime text holds "\n" only now, the file keeps its line endings.
 */

let server: TestServer;
let admin: Client;
let vaultId: string;
const open: Live[] = [];

const disk = (p: string) => path.join(server.dataDir, 'vaults', vaultId, p);
const ws = () => server.services.workspace as any;
const enc = encodeURIComponent;
/** chokidar's awaitWriteFinish (150 ms) plus processing. */
const settle = () => sleep(600);
const serverText = (id: string) => ws().hocuspocus.documents.get(fileDocName(vaultId, id))?.getText('content').toString() ?? null;

async function create(p: string, content: string) {
  const r = await admin.post(`/vaults/${vaultId}/files`, { path: p, type: 'file', content });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.entry.id as string;
}
async function live(id: string) {
  const l = await connect(server, admin.token!, fileDocName(vaultId, id));
  open.push(l);
  return l;
}
/** Where CodeMirror puts the cursor: right behind `word` in the editor's text ("\n" line breaks). */
const behind = (l: Live, word: string) => normalizeEol(l.text.toString()).indexOf(word) + word.length;

beforeAll(async () => {
  server = await startServer({ storeDebounceMs: 3000 });
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'CRLF' })).body.vault.id;
  await admin.get(`/vaults/${vaultId}/tree`);
  await server.services.workspace.watcherReady();
});

afterAll(async () => {
  for (const l of open) l.destroy();
  await server.close();
});

describe('toDiskText', () => {
  it('keeps the line endings of the file, also mixed ones; new line breaks take the usual one', () => {
    expect(toDiskText('Eins\r\nZwei\r\n', 'Eins\nZwei\n')).toBe('Eins\r\nZwei\r\n');
    expect(toDiskText('Eins\r\nZwei\r\n', 'Eins\nZwXei\nDrei\n')).toBe('Eins\r\nZwXei\r\nDrei\r\n');
    expect(toDiskText('a\nb\r\nc\r\nd\r\n', 'a\nb\nneu\nc\nd\n')).toBe('a\nb\r\nneu\r\nc\r\nd\r\n');
    expect(toDiskText('a\rb\r', 'a\nb\nc')).toBe('a\rb\rc');
    expect(toDiskText('Eins\r\nZwei\r\n', 'Zwei\n')).toBe('Zwei\r\n');
    expect(toDiskText('LF\n', 'LF\nneu\n')).toBe('LF\nneu\n');
  });
});

describe('Q-156: CRLF notes in the realtime document', () => {
  it('the editor text has "\\n" only, typing lands where it was typed, the file stays CRLF', async () => {
    const id = await create('Q156.md', 'Eins\r\nZwei\r\nDrei\r\n');
    const l = await live(id);
    expect(l.text.toString()).toBe('Eins\nZwei\nDrei\n');
    // Click into "Drei", End, type "X" (the tester's repro) – and a new line below.
    l.text.insert(behind(l, 'Drei'), 'X');
    l.text.insert(behind(l, 'DreiX\n'), 'Vier\n');
    await waitFor(() => serverText(id) === 'Eins\nZwei\nDreiX\nVier\n', 3000, 'edit on server');
    await ws().flush();
    expect(fs.readFileSync(disk('Q156.md'), 'utf8')).toBe('Eins\r\nZwei\r\nDreiX\r\nVier\r\n');
    // Readers through the API get the file's content (also while the document is loaded).
    const r = await admin.get(`/vaults/${vaultId}/content?path=Q156.md`);
    expect(r.body.content).toBe('Eins\r\nZwei\r\nDreiX\r\nVier\r\n');
    // Search finds it; no "Externe Änderung" for our own CRLF writes.
    await settle();
    const hist = (await admin.get(`/vaults/${vaultId}/history?path=Q156.md`)).body.versions as { author: string | null }[];
    expect(hist.some((v) => v.author === 'Externe Änderung')).toBe(false);
  });

  it('an unchanged CRLF file is not rewritten (content and mtime stay)', async () => {
    const id = await create('Ruhig.md', 'A\r\nB\r\n');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(disk('Ruhig.md'), past, past);
    const before = fs.statSync(disk('Ruhig.md')).mtimeMs;
    await settle();
    const l = await live(id);
    expect(l.text.toString()).toBe('A\nB\n');
    await ws().flush();
    await sleep(300);
    expect(fs.readFileSync(disk('Ruhig.md'), 'utf8')).toBe('A\r\nB\r\n');
    expect(fs.statSync(disk('Ruhig.md')).mtimeMs).toBe(before);
  });

  it('an external change of a CRLF file is merged with what is not stored yet (Q-64)', async () => {
    const id = await create('Extern.md', 'Zeile eins\r\nZeile zwei\r\n');
    const l = await live(id);
    await settle();
    l.text.insert(behind(l, 'Zeile zwei\n'), 'frisch getippt');
    await waitFor(() => serverText(id)?.includes('frisch getippt') === true, 3000, 'edit on server');
    expect(fs.readFileSync(disk('Extern.md'), 'utf8')).toBe('Zeile eins\r\nZeile zwei\r\n');
    fs.writeFileSync(disk('Extern.md'), 'Extern oben\r\nZeile eins\r\nZeile zwei\r\n');
    await waitFor(() => serverText(id)?.includes('Extern oben') === true, 5000, 'external change merged');
    expect(serverText(id)).toBe('Extern oben\nZeile eins\nZeile zwei\nfrisch getippt');
    await waitFor(() => l.text.toString() === 'Extern oben\nZeile eins\nZeile zwei\nfrisch getippt', 3000, 'client merged');
    await ws().flush();
    expect(fs.readFileSync(disk('Extern.md'), 'utf8')).toBe('Extern oben\r\nZeile eins\r\nZeile zwei\r\nfrisch getippt');
    // One external version (the real external change), nothing else taken for one.
    await settle();
    const hist = (await admin.get(`/vaults/${vaultId}/history?path=Extern.md`)).body.versions as { author: string | null }[];
    expect(hist.filter((v) => v.author === 'Externe Änderung')).toHaveLength(1);
  });

  it('an external LF → CRLF conversion changes nothing in the editor and is kept on disk', async () => {
    const id = await create('Wandel.md', 'a\nb\n');
    const l = await live(id);
    await settle();
    fs.writeFileSync(disk('Wandel.md'), 'a\r\nb\r\n');
    await settle();
    await sleep(300);
    expect(serverText(id)).toBe('a\nb\n');
    l.text.insert(behind(l, 'b'), '!');
    await waitFor(() => serverText(id) === 'a\nb!\n', 3000, 'edit on server');
    await ws().flush();
    expect(fs.readFileSync(disk('Wandel.md'), 'utf8')).toBe('a\r\nb!\r\n');
  });

  it('PUT content and AI-style appends keep the line endings; the link update after a rename too', async () => {
    await create('Ziel.md', 'Ziel\r\n');
    const id = await create('Quelle.md', 'Siehe [[Ziel]]\r\nZweite Zeile\r\n');
    const l = await live(id);
    // Read through the API (CRLF), appended with "\n" like the AI tools do.
    const text = (await admin.get(`/vaults/${vaultId}/content?path=Quelle.md`)).body.content as string;
    expect(text).toBe('Siehe [[Ziel]]\r\nZweite Zeile\r\n');
    expect((await admin.put(`/vaults/${vaultId}/content?path=Quelle.md`, { content: `${text.trimEnd()}\n\nAnhang\n` })).status).toBe(200);
    expect(fs.readFileSync(disk('Quelle.md'), 'utf8')).toBe('Siehe [[Ziel]]\r\nZweite Zeile\r\n\r\nAnhang\r\n');
    expect(l.text.toString().includes('\r')).toBe(false);
    // The repro's PUT with CRLF content.
    expect((await admin.put(`/vaults/${vaultId}/content?path=Quelle.md`, { content: 'Siehe [[Ziel]]\r\nNeu\r\n' })).status).toBe(200);
    await waitFor(() => l.text.toString() === 'Siehe [[Ziel]]\nNeu\n', 3000, 'client got the PUT');
    expect(fs.readFileSync(disk('Quelle.md'), 'utf8')).toBe('Siehe [[Ziel]]\r\nNeu\r\n');
    // Rename with link update (rewriteLinks works on the CRLF text).
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Ziel.md', to: 'Neues Ziel.md' })).status).toBe(200);
    await waitFor(() => l.text.toString() === 'Siehe [[Neues Ziel]]\nNeu\n', 3000, 'link updated');
    await ws().flush();
    expect(fs.readFileSync(disk('Quelle.md'), 'utf8')).toBe('Siehe [[Neues Ziel]]\r\nNeu\r\n');
  });

  it('a stored state from before 2.18.2 with "\\r" in the Y.Text is taken over cleanly, also by an offline copy', async () => {
    const id = await create('Alt.md', 'Alt eins\r\nAlt zwei\r\n');
    const name = fileDocName(vaultId, id);
    // The state an older version stored (Y.Text with "\r\n"), as the server and a client's offline copy hold it.
    const old = new Y.Doc();
    old.getText('content').insert(0, 'Alt eins\r\nAlt zwei\r\n');
    const state = Y.encodeStateAsUpdate(old);
    ws().db.run('INSERT INTO ydocs (name, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET state = excluded.state', name, state, new Date().toISOString());
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl });
    const provider = await new Promise<HocuspocusProvider>((resolve) => {
      const p: HocuspocusProvider = new HocuspocusProvider({ websocketProvider: socket, name, document: doc, token: admin.token!, onSynced: () => resolve(p) });
      p.attach();
    });
    try {
      await waitFor(() => doc.getText('content').toString() === 'Alt eins\nAlt zwei\n', 3000, 'offline copy without "\\r"');
      expect(serverText(id)).toBe('Alt eins\nAlt zwei\n');
      await ws().flush();
      expect(fs.readFileSync(disk('Alt.md'), 'utf8')).toBe('Alt eins\r\nAlt zwei\r\n');
      // A fresh client (no offline copy) sees the same text, nothing doubled.
      const l = await live(id);
      expect(l.text.toString()).toBe('Alt eins\nAlt zwei\n');
    } finally {
      provider.destroy();
      socket.destroy();
    }
  });

  it('a "\\r" sent by a client is taken out of the realtime text', async () => {
    const id = await create('Fremd.md', 'x\n');
    const l = await live(id);
    l.text.insert(1, '\r');
    await waitFor(() => serverText(id) === 'x\r\n', 3000, 'edit on server');
    await ws().flush();
    await waitFor(() => serverText(id) === 'x\n' && l.text.toString() === 'x\n', 3000, '"\\r" removed');
    await ws().flush();
    expect(fs.readFileSync(disk('Fremd.md'), 'utf8')).toBe('x\n');
  });

  it('search hits of a CRLF note are counted on the editor text', async () => {
    await create('Suche.md', 'erste Zeile\r\nzweite Zeile mit Fundwort\r\n');
    const r = await admin.get(`/vaults/${vaultId}/search?q=${enc('Fundwort')}`);
    expect(r.status).toBe(200);
    const hit = (r.body.hits ?? r.body.results ?? r.body).find?.((h: { path: string }) => h.path === 'Suche.md');
    expect(hit).toBeTruthy();
    expect(JSON.stringify(hit)).not.toContain('\\r');
  });
});

describe('toDiskText never changes what the text reads (Prüfer W4-R′)', () => {
  it('a lone CR in a LF file before an inserted or kept line break', async () => {
    const { normalizeEol, toDiskText } = await import('@vault/shared');
    expect(normalizeEol(toDiskText('a\rX\nb', 'a\n\nb'))).toBe('a\n\nb');
    expect(normalizeEol(toDiskText('a\rb\nc\nd', 'a\n\nb\nc\nd'))).toBe('a\n\nb\nc\nd');
    const parts = ['\r', '\n', '\r\n', 'a', 'b', 'X'];
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed);
    for (let n = 0; n < 20000; n++) {
      let disk = '';
      for (let k = rnd() % 8; k > 0; k--) disk += parts[rnd() % parts.length];
      let live = normalizeEol(disk);
      const at = rnd() % (live.length + 1);
      live = rnd() % 2 ? live.slice(0, at) + ['\n', 'Y', '\n\n'][rnd() % 3] + live.slice(at) : live.slice(0, at) + live.slice(at + 1 + (rnd() % 2));
      expect(normalizeEol(toDiskText(disk, live)), JSON.stringify([disk, live])).toBe(live);
    }
  });
});
