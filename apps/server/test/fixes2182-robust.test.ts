import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { fileDocName, MAX_NAME_BYTES } from '@vault/shared';
import { VaultFS } from '../src/services/vault-fs.js';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { Client, connect, setupAdmin, sleep, startServer, waitFor, type Live, type TestServer } from './helpers.js';

/*
 * 2.18.2 Paket RS (Robustheit Server): Q-63 own moves taken for external changes, Q-64 external changes merged without
 * a base, Q-65 long names, Q-69 link update to names a wikilink cannot carry, Q-71 a/b/f races and atomic uploads.
 *
 * A long store debounce (3 s) keeps fresh edits in the live document only – the window in which the bugs lost them.
 */

let server: TestServer;
let admin: Client;
let vaultId: string;
const open: Live[] = [];

const disk = (p: string) => path.join(server.dataDir, 'vaults', vaultId, p);
const ws = () => server.services.workspace as any;
const enc = encodeURIComponent;
/** chokidar's awaitWriteFinish (150 ms) plus processing: let earlier writes settle. */
const settle = () => sleep(600);
const serverText = (id: string) => ws().hocuspocus.documents.get(fileDocName(vaultId, id))?.getText('content').toString() ?? null;

async function create(p: string, content = '') {
  const r = await admin.post(`/vaults/${vaultId}/files`, { path: p, type: 'file', content });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.entry.id as string;
}
async function live(id: string) {
  const l = await connect(server, admin.token!, fileDocName(vaultId, id));
  open.push(l);
  return l;
}

beforeAll(async () => {
  server = await startServer({ storeDebounceMs: 3000 });
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Robust' })).body.vault.id;
  await admin.get(`/vaults/${vaultId}/tree`);
  await server.services.workspace.watcherReady();
});

afterAll(async () => {
  for (const l of open) l.destroy();
  await server.close();
});

describe('Q-64: external change while edits are not stored yet', () => {
  it('a line inserted on disk keeps what was just typed', async () => {
    const id = await create('Q64.md', 'Zeile eins\nZeile zwei\n');
    const l = await live(id);
    await settle();
    l.text.insert(l.text.length, 'frisch getippt');
    await waitFor(() => serverText(id)?.includes('frisch getippt') === true, 3000, 'edit on server');
    // Not stored yet (debounce 3 s): the disk still has the old content.
    expect(fs.readFileSync(disk('Q64.md'), 'utf8')).toBe('Zeile eins\nZeile zwei\n');
    fs.writeFileSync(disk('Q64.md'), 'Extern oben\nZeile eins\nZeile zwei\n');
    await waitFor(() => serverText(id)?.includes('Extern oben') === true, 5000, 'external change merged');
    expect(serverText(id)).toBe('Extern oben\nZeile eins\nZeile zwei\nfrisch getippt');
    await waitFor(() => l.text.toString() === 'Extern oben\nZeile eins\nZeile zwei\nfrisch getippt', 3000, 'client merged');
    // The next store writes both.
    await ws().flush();
    expect(fs.readFileSync(disk('Q64.md'), 'utf8')).toBe('Extern oben\nZeile eins\nZeile zwei\nfrisch getippt');
  });

  it('an external edit of an untouched line is still applied (and a second one, too)', async () => {
    const id = await create('Q64b.md', 'A\nB\nC\n');
    const l = await live(id);
    await settle();
    l.text.insert(0, '>> ');
    await waitFor(() => serverText(id)?.startsWith('>> ') === true, 3000, 'edit on server');
    fs.writeFileSync(disk('Q64b.md'), 'A\nC\n');
    await waitFor(() => serverText(id) === '>> A\nC\n', 5000, 'delete merged');
    await settle();
    fs.writeFileSync(disk('Q64b.md'), 'A\nC\nD\n');
    await waitFor(() => serverText(id) === '>> A\nC\nD\n', 5000, 'second change merged');
  });
});

describe('Q-63: own rename/move is no external change', () => {
  it('typing right after a rename survives the watcher event at the new path', async () => {
    const id = await create('Q63 alt.md', 'Inhalt\n');
    const l = await live(id);
    await settle();
    const r = await admin.patch(`/vaults/${vaultId}/files`, { from: 'Q63 alt.md', to: 'Q63 neu.md' });
    expect(r.status).toBe(200);
    // Our own move is known to the watcher filter.
    expect(ws().lastWritten.get(disk('Q63 neu.md'))).toBeTruthy();
    l.text.insert(l.text.length, 'direkt nach dem Umbenennen');
    await waitFor(() => serverText(id)?.includes('direkt nach dem Umbenennen') === true, 3000, 'edit on server');
    await sleep(1200); // the watcher's "add" for the new path has been handled
    expect(serverText(id)).toBe('Inhalt\ndirekt nach dem Umbenennen');
    expect(l.text.toString()).toBe('Inhalt\ndirekt nach dem Umbenennen');
    const versions = (await admin.get(`/vaults/${vaultId}/history?path=${enc('Q63 neu.md')}`)).body.versions as any[];
    expect(versions.filter((v) => v.author === 'Externe Änderung')).toEqual([]);
  });

  it('moving a folder with an open note does not touch it either', async () => {
    const id = await create('Q63 Ordner/Offen.md', 'eins\n');
    const l = await live(id);
    await settle();
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Q63 Ordner', to: 'Q63 Ziel/Q63 Ordner' })).status).toBe(200);
    l.text.insert(l.text.length, 'zwei');
    await waitFor(() => serverText(id)?.includes('zwei') === true, 3000, 'edit on server');
    await sleep(1200);
    expect(serverText(id)).toBe('eins\nzwei');
  });
});

describe('Q-65: long names', () => {
  const long = (bytes: number, ext = '.md') => 'a'.repeat(bytes - ext.length) + ext;

  it('new names over the limit are refused with 400 and a clear message (create, rename, upload)', async () => {
    const tooLong = long(MAX_NAME_BYTES + 1);
    const r = await admin.post(`/vaults/${vaultId}/files`, { path: tooLong, type: 'file', content: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Name ist zu lang/);
    const umlauts = 'ä'.repeat(110) + '.md'; // 113 characters, 223 bytes
    expect((await admin.post(`/vaults/${vaultId}/files`, { path: umlauts, type: 'file' })).status).toBe(400);
    expect((await admin.post(`/vaults/${vaultId}/files`, { path: 'Q65/' + 'b'.repeat(MAX_NAME_BYTES + 5), type: 'folder' })).status).toBe(400);
    await create('Q65 kurz.md', 'k');
    const mv = await admin.patch(`/vaults/${vaultId}/files`, { from: 'Q65 kurz.md', to: tooLong });
    expect(mv.status).toBe(400);
    expect(fs.existsSync(disk('Q65 kurz.md'))).toBe(true);
    const up = await admin.req('PUT', `/vaults/${vaultId}/raw?path=${enc(long(MAX_NAME_BYTES + 1, '.png'))}`, Buffer.from('png'));
    expect(up.status).toBe(400);
    // Exactly at the limit is fine.
    await create(long(MAX_NAME_BYTES), 'genau');
  });

  it('an existing file with a long name (from Obsidian/SMB) can still be saved and moved to the trash', async () => {
    const name = long(250); // 250 bytes: the old tmp name ".<name>.<pid>.tmp" exceeded 255
    fs.writeFileSync(disk(name), 'von außen');
    await settle();
    const put = await admin.put(`/vaults/${vaultId}/content?path=${enc(name)}`, { content: 'gespeichert' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(fs.readFileSync(disk(name), 'utf8')).toBe('gespeichert');
    // A second one with the same name in the trash needs " 1": shortened to fit instead of 500.
    expect((await admin.del(`/vaults/${vaultId}/files?path=${enc(name)}`)).status).toBe(200);
    fs.writeFileSync(disk(name), 'nochmal');
    await settle();
    const del = await admin.del(`/vaults/${vaultId}/files?path=${enc(name)}`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    const trash = fs.readdirSync(disk('.trash')).filter((n) => n.startsWith('aaaa'));
    expect(trash.length).toBe(2);
    for (const n of trash) expect(Buffer.byteLength(n)).toBeLessThanOrEqual(255);
    // Restoring both: the second one needs a free name with " 1" again.
    const items = (await admin.get(`/vaults/${vaultId}/trash`)).body.items as any[];
    for (const it of items.filter((i) => i.path === name)) {
      const res = await admin.post(`/vaults/${vaultId}/trash/restore`, { name: it.name });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
    }
    const restored = fs.readdirSync(path.join(server.dataDir, 'vaults', vaultId)).filter((n) => n.startsWith('aaaa') && Buffer.byteLength(n) > 240);
    expect(restored.length).toBe(2);
  });

  it('the atomic write uses a short, unique tmp name next to the file', async () => {
    const fsx = new VaultFS(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-fs-')));
    await fsx.createVaultDir('v');
    const spy = vi.spyOn(fsp, 'writeFile');
    try {
      await fsx.writeText('v', long(254), 'x');
      const tmp = path.basename(String(spy.mock.calls[0]![0]));
      expect(tmp).toMatch(/^\.vs-[0-9a-f]+\.tmp$/);
      expect(tmp.length).toBeLessThan(40);
    } finally {
      spy.mockRestore();
    }
  });

  it('a failing store is reported to the editors (persist-error) and cleared after the next good one (persist-ok)', async () => {
    const id = await create('Q65 Schreibschutz/Notiz.md', 'start');
    const l = await live(id);
    const messages: any[] = [];
    l.provider.on('stateless', ({ payload }: { payload: string }) => messages.push(JSON.parse(payload)));
    await settle();
    const dir = disk('Q65 Schreibschutz');
    fs.chmodSync(dir, 0o555);
    try {
      l.text.insert(l.text.length, ' geändert');
      await waitFor(() => serverText(id)?.endsWith(' geändert') === true, 3000, 'edit on server');
      await ws().flush();
      await waitFor(() => messages.some((m) => m.type === 'persist-error'), 3000, 'persist-error');
      const err = messages.find((m) => m.type === 'persist-error');
      expect(Object.keys(err).sort()).toEqual(['message', 'type']);
      expect(err.message).toBe('Speichern fehlgeschlagen – die Änderungen sind noch nicht in der Datei');
      // An editor that opens the note only now is told as well (right on connect, not only by the next failing store).
      ws().hocuspocus.flushPendingStores();
      await sleep(100);
      await waitFor(() => ws().persistChains.size === 0, 3000, 'stores done');
      const late: any[] = [];
      const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl });
      const provider = new HocuspocusProvider({ websocketProvider: socket, name: fileDocName(vaultId, id), document: new Y.Doc(), token: admin.token!, onStateless: ({ payload }) => late.push(JSON.parse(payload)) });
      provider.attach();
      try {
        await waitFor(() => late.some((m) => m.type === 'persist-error'), 1000, 'persist-error for a late editor');
        expect(late[0]).toEqual(err);
      } finally {
        provider.destroy();
        socket.destroy();
      }
    } finally {
      fs.chmodSync(dir, 0o755);
    }
    await ws().flush();
    await waitFor(() => messages.some((m) => m.type === 'persist-ok'), 3000, 'persist-ok');
    expect(messages.at(-1)).toEqual({ type: 'persist-ok' });
    expect(fs.readFileSync(disk('Q65 Schreibschutz/Notiz.md'), 'utf8')).toBe('start geändert');
  });
});

describe('Q-65: a failed store does not lose the content', () => {
  it('the document stays in memory while its store fails, and its state is kept as a version', async () => {
    const id = await create('Q65 Halten/Notiz.md', 'start');
    const name = fileDocName(vaultId, id);
    const l = await live(id);
    await settle();
    const dir = disk('Q65 Halten');
    fs.chmodSync(dir, 0o555);
    try {
      l.text.insert(l.text.length, ' nicht verlieren');
      await waitFor(() => serverText(id)?.endsWith(' nicht verlieren') === true, 3000, 'edit on server');
      // The regular (debounced) store of Hocuspocus, which unloads the document afterwards when nobody is connected.
      ws().hocuspocus.flushPendingStores();
      const versions = () => server.services.db.all<{ content: string; author: string }>('SELECT content, author FROM file_versions WHERE file_id = ? ORDER BY id DESC', id);
      await waitFor(() => versions()[0]?.author === 'Sicherung: Speichern fehlgeschlagen', 3000, 'backup version');
      // Backup in the history right away (survives a restart, where the file on disk wins on load).
      expect(versions()[0]).toEqual({ content: 'start nicht verlieren', author: 'Sicherung: Speichern fehlgeschlagen' });
      // Last editor gone: Hocuspocus would unload the document – and the next load would take the old file.
      l.destroy();
      await waitFor(() => ws().hocuspocus.documents.get(name)?.getConnectionsCount() === 0, 3000, 'no connections');
      await ws().hocuspocus.unloadDocument(ws().hocuspocus.documents.get(name));
      await sleep(300);
      expect(ws().hocuspocus.documents.has(name)).toBe(true);
    } finally {
      fs.chmodSync(dir, 0o755);
    }
    // Writable again: reopening shows the edit, and an unload now stores it first.
    const again = await live(id);
    expect(again.text.toString()).toBe('start nicht verlieren');
    // Last editor gone again: the unload stores first (it succeeds now), then the document goes.
    again.destroy();
    await waitFor(() => !ws().hocuspocus.documents.has(name), 5000, 'unloaded after a good store');
    expect(fs.readFileSync(disk('Q65 Halten/Notiz.md'), 'utf8')).toBe('start nicht verlieren');
  });
});

describe('Q-69: rename to a name with "#" keeps links working', () => {
  it('[[Ziel]] becomes a Markdown link with encoded target, not [[Ziel#1]]', async () => {
    await create('Q69 Ziel.md', 'Ziel');
    await create('Q69 Quelle.md', 'Siehe [[Q69 Ziel]].');
    await sleep(100);
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Q69 Ziel.md', to: 'Q69 Ziel#1.md' })).status).toBe(200);
    const text = (await admin.get(`/vaults/${vaultId}/content?path=${enc('Q69 Quelle.md')}`)).body.content;
    expect(text).toBe('Siehe [Q69 Ziel#1](Q69%20Ziel%231.md).');
    const back = (await admin.get(`/vaults/${vaultId}/links?path=${enc('Q69 Ziel#1.md')}`)).body;
    expect(JSON.stringify(back)).toContain('Q69 Quelle.md');
  });
});

describe('Q-71: races and atomic uploads', () => {
  it('a) two renames (or rename + delete) of the same file at once: the loser gets 404, never 500', async () => {
    for (let i = 0; i < 5; i++) {
      await create(`Q71a-${i}.md`, 'x');
      const [a, b] = await Promise.all([
        admin.patch(`/vaults/${vaultId}/files`, { from: `Q71a-${i}.md`, to: `Q71a-${i} B.md` }),
        admin.patch(`/vaults/${vaultId}/files`, { from: `Q71a-${i}.md`, to: `Q71a-${i} C.md` }),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 404]);
      await create(`Q71d-${i}.md`, 'x');
      const [m, d] = await Promise.all([
        admin.patch(`/vaults/${vaultId}/files`, { from: `Q71d-${i}.md`, to: `Q71d-${i} neu.md` }),
        admin.del(`/vaults/${vaultId}/files?path=${enc(`Q71d-${i}.md`)}`),
      ]);
      expect([m.status, d.status].sort()).toEqual([200, 404]);
    }
  });

  it('b) PUT /content during a rename lands in the renamed file, no duplicate at the old path', async () => {
    for (let i = 0; i < 5; i++) {
      await create(`Q71b-${i}.md`, 'alt');
      const [mv, put] = await Promise.all([
        admin.patch(`/vaults/${vaultId}/files`, { from: `Q71b-${i}.md`, to: `Q71b-${i} neu.md` }),
        admin.put(`/vaults/${vaultId}/content?path=${enc(`Q71b-${i}.md`)}`, { content: `neu ${i}` }),
      ]);
      expect(mv.status).toBe(200);
      expect(put.status).toBe(200);
      await ws().flush();
      expect(fs.existsSync(disk(`Q71b-${i}.md`)), `duplicate in round ${i}`).toBe(false);
      expect(fs.readFileSync(disk(`Q71b-${i} neu.md`), 'utf8')).toBe(`neu ${i}`);
    }
  });

  it('b) PUT /content during a rename into a write-protected folder: 423, nothing written past the protection', async () => {
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Q71 Tresor', type: 'folder' });
    await create('Q71 offen.md', 'vorher');
    const prot = await admin.post(`/vaults/${vaultId}/protections`, { path: 'Q71 Tresor', password: 'Testkennwort-123', lockRead: false });
    expect(prot.status).toBe(200);
    expect((await admin.post(`/vaults/${vaultId}/protections/${prot.body.protection.id}/unlock`, { password: 'Testkennwort-123' })).status).toBe(200);
    // A second session of the same user without the unlock.
    const other = new Client(server.url);
    await other.login('admin', 'admin-password');
    // Hold the vault queue so the rename runs first and the PUT (already checked for the old path) after it.
    let release!: () => void;
    const gate = ws().serial(vaultId, () => new Promise<void>((r) => (release = r)));
    const mv = admin.patch(`/vaults/${vaultId}/files`, { from: 'Q71 offen.md', to: 'Q71 Tresor/Q71 offen.md' });
    await sleep(100);
    const put = other.put(`/vaults/${vaultId}/content?path=${enc('Q71 offen.md')}`, { content: 'am Schutz vorbei' });
    await sleep(100);
    release();
    await gate;
    expect((await mv).status).toBe(200);
    expect((await put).status).toBe(423);
    await ws().flush();
    expect(fs.readFileSync(disk('Q71 Tresor/Q71 offen.md'), 'utf8')).toBe('vorher');
    expect(fs.existsSync(disk('Q71 offen.md'))).toBe(false);
  });

  it('f) overwriting an upload is atomic: a failed write leaves the old file intact and no tmp file', async () => {
    const fsx = new VaultFS(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-fs-')));
    await fsx.createVaultDir('v');
    await fsx.writeBuffer('v', 'bild.png', Buffer.from('ALTES BILD'));
    const real = fsp.writeFile;
    const spy = vi.spyOn(fsp, 'writeFile').mockImplementation(async (file: any, data: any) => {
      // Half written, then the disk is full.
      await real(file, Buffer.from(data).subarray(0, 3));
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    try {
      await expect(fsx.writeBuffer('v', 'bild.png', Buffer.from('NEUES BILD'), true)).rejects.toThrow(/ENOSPC/);
    } finally {
      spy.mockRestore();
    }
    const dir = path.dirname(fsx.resolve('v', 'bild.png')[1]);
    expect(fs.readFileSync(path.join(dir, 'bild.png'), 'utf8')).toBe('ALTES BILD');
    expect(fs.readdirSync(dir)).toEqual(['bild.png']);
    await fsx.writeBuffer('v', 'bild.png', Buffer.from('NEUES BILD'), true);
    expect(fs.readFileSync(path.join(dir, 'bild.png'), 'utf8')).toBe('NEUES BILD');
  });
});

describe('Prüfer RS: follow-ups', () => {
  const versionsOf = (id: string) => server.services.db.all<{ content: string; author: string }>('SELECT content, author FROM file_versions WHERE file_id = ? ORDER BY id', id);
  const failWrites = () => vi.spyOn(ws().fsx, 'writeText').mockRejectedValue(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));

  it('RS-1: a store before the watcher saw an external change merges it instead of overwriting it', async () => {
    const id = await create('RS1.md', 'eins\nzwei\n');
    const l = await live(id);
    await settle();
    l.text.insert(l.text.length, 'getippt');
    await waitFor(() => serverText(id)?.endsWith('getippt') === true, 3000, 'edit on server');
    fs.writeFileSync(disk('RS1.md'), 'extern\neins\nzwei\n');
    await ws().flush(); // well before the watcher event (awaitWriteFinish 150 ms)
    const both = 'extern\neins\nzwei\ngetippt';
    expect(fs.readFileSync(disk('RS1.md'), 'utf8')).toBe(both);
    expect(serverText(id)).toBe(both);
    await sleep(1000); // the watcher event changes nothing any more
    expect(serverText(id)).toBe(both);
    expect(versionsOf(id).some((v) => v.author === 'Externe Änderung' && v.content === 'extern\neins\nzwei\n')).toBe(true);
  });

  it('RS-1: an external write between reading and replacing the file is merged, too (check right before the rename)', async () => {
    const id = await create('RS1b.md', 'A\n');
    const l = await live(id);
    await settle();
    l.text.insert(l.text.length, 'B');
    await waitFor(() => serverText(id) === 'A\nB', 3000, 'edit on server');
    const real = ws().fsx.writeText.bind(ws().fsx);
    let once = false;
    vi.spyOn(ws().fsx, 'writeText').mockImplementation(async (...args: any[]) => {
      if (!once && args[1] === 'RS1b.md') {
        once = true;
        fs.writeFileSync(disk('RS1b.md'), 'extern\nA\n'); // lands after persistNow read the file
      }
      return real(...args);
    });
    await ws().flush();
    expect(fs.readFileSync(disk('RS1b.md'), 'utf8')).toBe('extern\nA\nB');
    expect(serverText(id)).toBe('extern\nA\nB');
  });

  it('K2: realtime edits arriving while the history snapshot is written do not shift the merge', async () => {
    const id = await create('K2.md', 'eins\nzwei\n');
    const l = await live(id);
    await settle();
    l.text.insert(l.text.length, 'getippt');
    await waitFor(() => serverText(id)?.endsWith('getippt') === true, 3000, 'edit on server');
    const doc = ws().hocuspocus.documents.get(fileDocName(vaultId, id));
    const real = ws().snapshot.bind(ws());
    let once = false;
    vi.spyOn(ws(), 'snapshot').mockImplementation(async (...args: any[]) => {
      if (!once && args[1] === id && args[4] !== 'Externe Änderung') {
        once = true;
        doc.getText('content').insert(0, 'RT '); // an edit from another editor arrives meanwhile
      }
      return real(...args);
    });
    fs.writeFileSync(disk('K2.md'), 'eins\nzwei\nENDE\n');
    await ws().flush();
    vi.restoreAllMocks();
    expect(once).toBe(true);
    expect(serverText(id)).toBe('RT eins\nzwei\nENDE\ngetippt');
    expect(fs.readFileSync(disk('K2.md'), 'utf8')).toBe('RT eins\nzwei\nENDE\ngetippt');
    await sleep(800); // the watcher event merges nothing twice
    expect(serverText(id)).toBe('RT eins\nzwei\nENDE\ngetippt');
  });

  it('K2: the check before the rename runs again before every retry of the rename', async () => {
    const fsx = new VaultFS(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-fs-')));
    await fsx.createVaultDir('v');
    await fsx.writeText('v', 'n.md', 'alt');
    const realRename = fsp.rename;
    let busy = 2;
    vi.spyOn(fsp, 'rename').mockImplementation(async (a: any, b: any) => {
      if (busy-- > 0) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      return realRename(a, b);
    });
    let checks = 0;
    await fsx.writeText('v', 'n.md', 'neu', async () => {
      checks++;
    });
    vi.restoreAllMocks();
    expect(checks).toBe(3);
    expect(fs.readFileSync(fsx.resolve('v', 'n.md')[1], 'utf8')).toBe('neu');
  });

  it('RS-5: a store that starts during a move writes at the new path, no copy at the old one', async () => {
    const id = await create('RS5 alt.md', 'x');
    const l = await live(id);
    await settle();
    l.text.insert(1, 'y');
    await waitFor(() => serverText(id) === 'xy', 3000, 'edit on server');
    const fsx = ws().fsx;
    const realMove = fsx.move.bind(fsx);
    const realWrite = fsx.writeText.bind(fsx);
    // The store starts right after the flush of the move, and its write is slow.
    vi.spyOn(fsx, 'writeText').mockImplementation(async (...args: any[]) => {
      await sleep(150);
      return realWrite(...args);
    });
    vi.spyOn(fsx, 'move').mockImplementation(async (...args: any[]) => {
      l.text.insert(2, 'z');
      await waitFor(() => serverText(id) === 'xyz', 3000, 'second edit');
      void ws().persist(fileDocName(vaultId, id), ws().hocuspocus.documents.get(fileDocName(vaultId, id)));
      await sleep(20);
      return realMove(...args);
    });
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'RS5 alt.md', to: 'RS5 neu.md' })).status).toBe(200);
    vi.restoreAllMocks();
    await ws().flush();
    await sleep(300);
    expect(fs.existsSync(disk('RS5 alt.md'))).toBe(false);
    expect(fs.readFileSync(disk('RS5 neu.md'), 'utf8')).toBe('xyz');
  });

  it('RS-6: a timer stores failed documents again and unloads them; deleted ones are not held', async () => {
    clearInterval(ws().retryTimer);
    ws().retryTimer = null;
    ws().opts.persistRetryMs = 300;
    try {
      const id = await create('RS6.md', 'a');
      const name = fileDocName(vaultId, id);
      const l = await live(id);
      await settle();
      const spy = failWrites();
      l.text.insert(1, ' b');
      await waitFor(() => serverText(id) === 'a b', 3000, 'edit on server');
      await ws().flush();
      // No regular store left that could succeed later: only the timer may store it again.
      ws().hocuspocus.flushPendingStores();
      await sleep(100);
      await waitFor(() => ws().persistChains.size === 0, 3000, 'stores done');
      expect(ws().failedStores.has(name)).toBe(true);
      l.destroy();
      await waitFor(() => ws().hocuspocus.documents.get(name)?.getConnectionsCount() === 0, 3000, 'no connections');
      await ws().hocuspocus.unloadDocument(ws().hocuspocus.documents.get(name));
      await sleep(700); // the timer tried again (still failing): kept
      expect(ws().hocuspocus.documents.has(name)).toBe(true);
      spy.mockRestore();
      await waitFor(() => !ws().hocuspocus.documents.has(name), 3000, 'stored and unloaded by the timer');
      expect(fs.readFileSync(disk('RS6.md'), 'utf8')).toBe('a b');
      expect(ws().failedStores.has(name)).toBe(false);

      // Deleted while its store fails: nothing to hold.
      const id2 = await create('RS6 weg.md', 'w');
      const name2 = fileDocName(vaultId, id2);
      const l2 = await live(id2);
      await settle();
      failWrites();
      l2.text.insert(1, '!');
      await waitFor(() => serverText(id2) === 'w!', 3000, 'edit on server');
      await ws().flush();
      ws().hocuspocus.flushPendingStores();
      await sleep(100);
      await waitFor(() => ws().persistChains.size === 0, 3000, 'stores done');
      expect(ws().failedStores.has(name2)).toBe(true);
      vi.restoreAllMocks();
      server.services.db.run('DELETE FROM files WHERE id = ?', id2); // registry row gone (as after a delete)
      l2.destroy(); // last editor gone: unloaded although its store had failed
      await waitFor(() => !ws().hocuspocus.documents.has(name2), 5000, 'unloaded');
      expect(ws().failedStores.has(name2)).toBe(false);
    } finally {
      ws().opts.persistRetryMs = 60_000;
    }
  });

  it('RS-7: at most one forced backup version per history interval and file', async () => {
    const id = await create('RS7.md', 'v0');
    const l = await live(id);
    await settle();
    for (const [i, fail] of [[1, true], [2, false], [3, true], [4, true]] as const) {
      const spy = fail ? failWrites() : null;
      l.text.insert(l.text.length, String(i));
      await waitFor(() => serverText(id)?.endsWith(String(i)) === true, 3000, 'edit on server');
      await ws().flush();
      spy?.mockRestore();
    }
    expect(versionsOf(id).filter((v) => v.author === 'Sicherung: Speichern fehlgeschlagen').map((v) => v.content)).toEqual(['v01']);
    await ws().flush();
  });

  it('RS-8: restoring a version may use the long names of its old path; a move keeps an NFD name', async () => {
    const folder = 'L'.repeat(230);
    fs.mkdirSync(disk(folder));
    fs.writeFileSync(disk(`${folder}/Notiz.md`), 'alt');
    await settle();
    expect((await admin.put(`/vaults/${vaultId}/content?path=${enc(`${folder}/Notiz.md`)}`, { content: 'mit Verlauf' })).status).toBe(200);
    const fileId = server.services.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, `${folder}/Notiz.md`)!.id;
    expect((await admin.del(`/vaults/${vaultId}/files?path=${enc(folder)}`)).status).toBe(200);
    const versionId = server.services.db.get<{ v: number }>('SELECT MAX(id) AS v FROM file_versions WHERE file_id = ?', fileId)!.v;
    const r = await admin.post(`/vaults/${vaultId}/history/${versionId}/restore`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(fs.readFileSync(disk(`${folder}/Notiz.md`), 'utf8')).toBe('mit Verlauf');

    const nfc = 'ä'.repeat(100) + '.md'; // 203 bytes in NFC, 303 in NFD
    fs.writeFileSync(disk(nfc.normalize('NFD')), 'nfd');
    await admin.post(`/vaults/${vaultId}/files`, { path: 'RS8 Ziel', type: 'folder' });
    await settle();
    const mv = await admin.patch(`/vaults/${vaultId}/files`, { from: nfc.normalize('NFD'), to: `RS8 Ziel/${nfc}` });
    expect(mv.status, JSON.stringify(mv.body)).toBe(200);
  });

  it('RS-9: rename retries on EBUSY, the replaced file keeps its mode, old tmp files are swept', async () => {
    const fsx = new VaultFS(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-fs-')));
    await fsx.createVaultDir('v');
    const dir = path.dirname(fsx.resolve('v', 'x.png')[1]);
    await fsx.writeBuffer('v', 'x.png', Buffer.from('eins'));
    fs.chmodSync(path.join(dir, 'x.png'), 0o640);
    const realRename = fsp.rename;
    let busy = 2;
    vi.spyOn(fsp, 'rename').mockImplementation(async (a: any, b: any) => {
      if (busy-- > 0) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      return realRename(a, b);
    });
    await fsx.writeBuffer('v', 'x.png', Buffer.from('zwei'), true);
    vi.restoreAllMocks();
    expect(fs.readFileSync(path.join(dir, 'x.png'), 'utf8')).toBe('zwei');
    expect(fs.statSync(path.join(dir, 'x.png')).mode & 0o777).toBe(0o640);
    fs.mkdirSync(path.join(dir, 'Unter'));
    const old = path.join(dir, 'Unter', '.vs-0123456789ab.tmp');
    const fresh = path.join(dir, '.vs-ba9876543210.tmp');
    const other = path.join(dir, '.notiz.md.123.tmp');
    for (const f of [old, fresh, other]) fs.writeFileSync(f, 'x');
    const twoHours = (Date.now() - 2 * 3_600_000) / 1000;
    fs.utimesSync(old, twoHours, twoHours);
    fs.utimesSync(other, twoHours, twoHours);
    expect(await fsx.sweepTmp('v')).toBe(1);
    expect([fs.existsSync(old), fs.existsSync(fresh), fs.existsSync(other)]).toEqual([false, true, true]);
  });
});

afterEach(() => vi.restoreAllMocks());
