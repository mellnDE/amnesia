import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { bookmarkKey, fileDocName, isReservedName, MAX_TEXT_BYTES, reservedNamePart } from '@vault/shared';
import { parseRange } from '../src/routes/files.js';
import { Client, connect, createUser, setupAdmin, sleep, startServer, waitFor, type Live, type TestServer } from './helpers.js';

/*
 * 2.24, audit round 1, area 2 (docs/plans/2026-11-06-pruefung/runde1-vaults.md): V1-02 exports read only what their
 * scope needs, stream ZIPs and are limited; V1-03 text size limit on every write path; V1-05 Range downloads; V1-06
 * version restore with a file as parent; V1-07 bookmark limit; V1-08 skipped import entries; V1-09 Windows names;
 * V1-10 vault deletion in batches; V1-11 one PDF browser.
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let ids: Record<string, string>;
let v: string;
const open: Live[] = [];
const P = encodeURIComponent;
const disk = (p: string, vault = v) => path.join(server.dataDir, 'vaults', vault, p);
const bigText = (bytes: number, tail = 'ENDE-MARKE') => {
  const line = 'Zeile mit Text und einem [[Link]] darin.\n';
  return line.repeat(Math.ceil(bytes / line.length)) + tail;
};

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
  v = (await alice.post('/vaults', { name: 'Härtung' })).body.vault.id;
  await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'viewer' });
  await alice.get(`/vaults/${v}/tree`);
});

afterAll(async () => {
  for (const l of open) l.destroy();
  await server.close();
});

describe('V1-02: exports read only what their scope needs, stream ZIPs and are limited', () => {
  it('a page export reads the page, the notes it embeds and the images it shows – nothing else', async () => {
    await alice.put(`/vaults/${v}/content?path=${P('Export/Seite.md')}`, { content: 'Start ![[Eingebettet]] ![[Export/bild.png]]' });
    await alice.put(`/vaults/${v}/content?path=${P('Export/Eingebettet.md')}`, { content: 'Tiefer ![[Tiefer]]' });
    await alice.put(`/vaults/${v}/content?path=${P('Export/Tiefer.md')}`, { content: 'ganz unten' });
    await alice.put(`/vaults/${v}/content?path=${P('Export/Fremd.md')}`, { content: 'nicht gebraucht' });
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c40000000049454e44ae426082', 'hex');
    await alice.put(`/vaults/${v}/raw?path=${P('Export/bild.png')}`, png);
    await alice.put(`/vaults/${v}/raw?path=${P('Export/gross.png')}`, Buffer.concat([png, Buffer.alloc(200_000)]));

    const ws = server.services.workspace as any;
    const fsx = server.services.fsx as any;
    const readText = ws.readText.bind(ws);
    const readBuffer = fsx.readBuffer.bind(fsx);
    const texts: string[] = [];
    const buffers: string[] = [];
    ws.readText = (vault: string, p: string) => (texts.push(p), readText(vault, p));
    fsx.readBuffer = (vault: string, p: string) => (buffers.push(p), readBuffer(vault, p));
    try {
      const r = await bob.req('GET', `/vaults/${v}/export?scope=page&format=html&path=${P('Export/Seite.md')}`, undefined, true);
      expect(r.status).toBe(200);
      const html = r.body.toString();
      expect(html).toContain('ganz unten');
      expect(html).toContain('data:image/png;base64,');
      expect([...new Set(texts)].sort()).toEqual(['Export/Eingebettet.md', 'Export/Seite.md', 'Export/Tiefer.md']);
      expect(buffers).toEqual(['Export/bild.png']);
    } finally {
      ws.readText = readText;
      fsx.readBuffer = readBuffer;
    }
  });

  it('ZIP exports are streamed (no Content-Length) and complete', async () => {
    const r = await bob.req('GET', `/vaults/${v}/export?scope=folder&path=Export&format=zip-md`, undefined, true);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('application/zip');
    expect(r.headers.get('content-length')).toBeNull();
    const files = unzipSync(new Uint8Array(r.body));
    expect(Object.keys(files).sort()).toEqual(['Export/Eingebettet.md', 'Export/Fremd.md', 'Export/Seite.md', 'Export/Tiefer.md', 'Export/bild.png', 'Export/gross.png']);
    expect(strFromU8(files['Export/Seite.md'])).toBe('Start ![[Eingebettet]] ![[Export/bild.png]]');
    expect(files['Export/gross.png'].length).toBe(fs.statSync(disk('Export/gross.png')).size);

    const site = unzipSync(new Uint8Array((await bob.req('GET', `/vaults/${v}/export?scope=folder&path=Export&format=zip-html`, undefined, true)).body));
    expect(Object.keys(site)).toContain('Export/Seite.html');
    expect(Object.keys(site)).toContain('Export/bild.png');
    expect(strFromU8(site['Export/Seite.html'])).toContain('ganz unten');
    expect(strFromU8(site['index.html'])).toContain('Seite');
  });

  it('a user has at most two exports at a time; the slot is freed when the stream ends', async () => {
    const exporter = server.services.exporter;
    const started = await Promise.all([1, 2].map(() => exporter.export(v, 'Härtung', { scope: 'vault', format: 'zip-md' }, () => false, ids.bob)));
    expect(exporter.active).toBe(2);
    const busy = await bob.req('GET', `/vaults/${v}/export?scope=page&format=md&path=${P('Export/Seite.md')}`, undefined, true);
    expect(busy.status).toBe(429);
    // Another user may still export (the limit per user is reached, not the one of the server).
    expect((await alice.req('GET', `/vaults/${v}/export?scope=page&format=md&path=${P('Export/Seite.md')}`, undefined, true)).status).toBe(200);
    for (const s of started) (s.body as any).destroy();
    await waitFor(() => exporter.active === 0, 3000, 'slots freed');
    const ok = await bob.req('GET', `/vaults/${v}/export?scope=page&format=md&path=${P('Export/Seite.md')}`, undefined, true);
    expect(ok.status).toBe(200);
    expect(ok.body.toString()).toBe('Start ![[Eingebettet]] ![[Export/bild.png]]');
  });

  it('the server as a whole is limited too', async () => {
    const exporter = server.services.exporter;
    await waitFor(() => exporter.active === 0, 3000, 'earlier exports done');
    const before = { ...exporter.limits };
    exporter.limits = { perUser: 5, total: 1 };
    try {
      const held = await exporter.export(v, 'Härtung', { scope: 'vault', format: 'zip-md' }, () => false, ids.alice);
      expect((await bob.req('GET', `/vaults/${v}/export?scope=vault&format=zip-md`, undefined, true)).status).toBe(429);
      (held.body as any).destroy();
      await waitFor(() => exporter.active === 0, 3000, 'slot freed');
    } finally {
      exporter.limits = before;
    }
  });
});

describe('V1-03: text files have one size limit on every write path', () => {
  it('PUT /raw stores a larger text file as a plain file: no document, 413 for /content, beginning indexed', async () => {
    const text = bigText(MAX_TEXT_BYTES + 1000);
    const r = await alice.put(`/vaults/${v}/raw?path=${P('Gross/riesig.md')}`, Buffer.from(text));
    expect(r.status).toBe(200);
    expect(r.body.entry.tooLarge).toBe(true);
    expect(fs.statSync(disk('Gross/riesig.md')).size).toBe(Buffer.byteLength(text));
    const entry = (await bob.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Gross/riesig.md');
    expect(entry.tooLarge).toBe(true);
    expect((await bob.get(`/vaults/${v}/content?path=${P('Gross/riesig.md')}`)).status).toBe(413);
    // No realtime document, not even for the owner.
    const l = await connect(server, alice.token!, fileDocName(v, entry.id));
    open.push(l);
    expect(l.authFailed).toBeTruthy();
    expect(server.services.db.get('SELECT 1 AS x FROM ydocs WHERE name = ?', fileDocName(v, entry.id))).toBeUndefined();
    // Downloadable as it is.
    const raw = await bob.req('GET', `/vaults/${v}/raw?path=${P('Gross/riesig.md')}`, undefined, true);
    expect(raw.status).toBe(200);
    expect(raw.body.length).toBe(Buffer.byteLength(text));
    // The beginning is indexed (its links), the end is not.
    const links = server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note_links WHERE vault_id = ? AND src = ?', v, 'Gross/riesig.md')!.n;
    expect(links).toBeGreaterThan(0);
    expect(links).toBeLessThan(30_000);
    expect((await bob.get(`/vaults/${v}/search?q=${P('ENDE-MARKE')}`)).body.hits).toEqual([]);
  }, 60_000);

  it('PUT /content and PUT /raw of a note refuse more than 10 MB of text as a note', async () => {
    const big = 'ä'.repeat(MAX_TEXT_BYTES / 2 + 10); // under 10 M characters, over 10 MB
    expect((await alice.put(`/vaults/${v}/content?path=${P('Gross/umlaute.md')}`, { content: big })).status).toBe(413);
    expect(fs.existsSync(disk('Gross/umlaute.md'))).toBe(false);
  }, 60_000);

  it('a small text replaces a large file and makes it an ordinary note again', async () => {
    const r = await alice.put(`/vaults/${v}/content?path=${P('Gross/riesig.md')}`, { content: 'jetzt klein' });
    expect(r.status).toBe(200);
    const entry = (await alice.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Gross/riesig.md');
    expect(entry.tooLarge).toBeUndefined();
    expect((await bob.get(`/vaults/${v}/content?path=${P('Gross/riesig.md')}`)).body.content).toBe('jetzt klein');
    const l = await connect(server, alice.token!, fileDocName(v, entry.id));
    open.push(l);
    expect(l.authFailed).toBeNull();
    expect(l.text.toString()).toBe('jetzt klein');
  });

  it('a note grown past the limit in the editor is not stored – the editors get a notice', async () => {
    const id = (await alice.post(`/vaults/${v}/files`, { path: 'Gross/wachsend.md', type: 'file', content: 'klein' })).body.entry.id;
    const l = await connect(server, alice.token!, fileDocName(v, id));
    open.push(l);
    const messages: string[] = [];
    l.provider.on('stateless', ({ payload }: { payload: string }) => messages.push(payload));
    l.text.insert(l.text.length, bigText(MAX_TEXT_BYTES + 10));
    await waitFor(() => messages.some((m) => m.includes('zu groß zum Speichern')), 20_000, 'persist error');
    expect(fs.readFileSync(disk('Gross/wachsend.md'), 'utf8')).toBe('klein');
    // No version of it either.
    expect(server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM file_versions WHERE file_id = ? AND length(content) > 1000000', id)!.n).toBe(0);
    // Shortened again: stored.
    l.text.delete(5, l.text.length - 5);
    await waitFor(() => messages.some((m) => m.includes('persist-ok')), 20_000, 'persist ok');
    expect(fs.readFileSync(disk('Gross/wachsend.md'), 'utf8')).toBe('klein');
    l.destroy();
  }, 60_000);
});

describe('V1-05: GET /raw streams and answers Range requests', () => {
  const data = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
  beforeAll(async () => {
    await alice.put(`/vaults/${v}/raw?path=${P('Medien/clip.mp4')}`, data);
  });
  const get = (range?: string) =>
    fetch(`${server.url}/api/v1/vaults/${v}/raw?path=${P('Medien/clip.mp4')}`, { headers: { Authorization: `Bearer ${bob.token}`, ...(range ? { Range: range } : {}) } });

  it('without Range: 200, the whole file, Accept-Ranges and Content-Length', async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.headers.get('accept-ranges')).toBe('bytes');
    expect(r.headers.get('content-length')).toBe('5000');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(Buffer.from(await r.arrayBuffer()).equals(data)).toBe(true);
  });

  it('a range: 206 with Content-Range and exactly those bytes', async () => {
    const r = await get('bytes=100-199');
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe('bytes 100-199/5000');
    expect(r.headers.get('content-length')).toBe('100');
    expect(Buffer.from(await r.arrayBuffer()).equals(data.subarray(100, 200))).toBe(true);
    const open = await get('bytes=4990-');
    expect(open.status).toBe(206);
    expect(Buffer.from(await open.arrayBuffer()).equals(data.subarray(4990))).toBe(true);
    const suffix = await get('bytes=-10');
    expect(suffix.headers.get('content-range')).toBe('bytes 4990-4999/5000');
    expect(Buffer.from(await suffix.arrayBuffer()).equals(data.subarray(4990))).toBe(true);
  });

  it('a range past the end: 416 with the size', async () => {
    const r = await get('bytes=6000-7000');
    expect(r.status).toBe(416);
    expect(r.headers.get('content-range')).toBe('bytes */5000');
  });

  it('parseRange', () => {
    expect(parseRange(undefined, 10)).toBeNull();
    expect(parseRange('bytes=0-0', 10)).toEqual([0, 0]);
    expect(parseRange('bytes=5-100', 10)).toEqual([5, 9]);
    expect(parseRange('bytes=-3', 10)).toEqual([7, 9]);
    expect(parseRange('bytes=-30', 10)).toEqual([0, 9]);
    expect(parseRange('bytes=0-1,4-5', 10)).toBeNull();
    expect(parseRange('items=0-1', 10)).toBeNull();
    expect(parseRange('bytes=5-2', 10)).toBeNull();
    expect(parseRange('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=-0', 10)).toBe('unsatisfiable');
  });

  it('password protection still applies', async () => {
    await alice.put(`/vaults/${v}/raw?path=${P('Geheim/clip.mp4')}`, data);
    const prot = await alice.post(`/vaults/${v}/protections`, { path: 'Geheim', password: 'geheim-123', lockRead: true });
    expect(prot.status).toBe(200);
    const r = await fetch(`${server.url}/api/v1/vaults/${v}/raw?path=${P('Geheim/clip.mp4')}`, { headers: { Authorization: `Bearer ${bob.token}`, Range: 'bytes=0-9' } });
    expect(r.status).toBe(423);
  });
});

describe('V1-06: restoring a version whose folder is now a file', () => {
  it('answers 409 with a hint instead of 500', async () => {
    await alice.put(`/vaults/${v}/content?path=${P('D/n.md')}`, { content: 'Version eins' });
    await alice.put(`/vaults/${v}/content?path=${P('D/n.md')}`, { content: 'Version zwei' });
    const versions = (await alice.get(`/vaults/${v}/history?path=${P('D/n.md')}`)).body.versions;
    expect(versions.length).toBeGreaterThan(0);
    await alice.del(`/vaults/${v}/files?path=D`);
    await alice.put(`/vaults/${v}/raw?path=D`, Buffer.from('jetzt eine Datei'));
    expect(fs.statSync(disk('D')).isFile()).toBe(true);
    const r = await alice.post(`/vaults/${v}/history/${versions[0].id}/restore`);
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('Datei statt des Ordners');
  });
});

describe('V1-07: bookmarks have an upper bound', () => {
  it('adding past 1000 entries is refused, removing still works', async () => {
    const items = Array.from({ length: 1000 }, (_, i) => ({ type: 'search', query: `q${i}`, ctime: 1 }));
    fs.mkdirSync(disk('.obsidian'), { recursive: true });
    fs.writeFileSync(disk('.obsidian/bookmarks.json'), JSON.stringify({ items }, null, 2));
    const add = await alice.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'eins zu viel' } });
    expect(add.status).toBe(413);
    expect(add.body.message).toContain('Zu viele Lesezeichen');
    const list = (await alice.get(`/vaults/${v}/bookmarks`)).body.items;
    const rm = await alice.post(`/vaults/${v}/bookmarks`, { op: 'remove', at: [0], key: bookmarkKey(list[0]) });
    expect(rm.status, JSON.stringify(rm.body)).toBe(200);
    expect(rm.body.items.length).toBe(999);
    expect((await alice.post(`/vaults/${v}/bookmarks`, { op: 'add', item: { type: 'search', query: 'passt wieder' } })).status).toBe(200);
  });
});

describe('V1-08 / V1-09: imports report what they leave out; Windows names', () => {
  it('the import result names skipped entries (case clash, reserved names)', async () => {
    const data = Buffer.from(
      zipSync({
        'Vault/Case.md': strToU8('groß'),
        'Vault/case.md': strToU8('klein'),
        'Vault/CON.md': strToU8('reserviert'),
        'Vault/ok.md': strToU8('gut'),
        'Vault/Ordner/a.md': strToU8('a'),
        'Vault/ordner/b.md': strToU8('b'),
      }),
    );
    const r = await alice.req('POST', '/vaults/import?fileName=v.zip', data);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.files).toBe(3);
    expect(r.body.skipped.count).toBe(3);
    expect(r.body.skipped.entries).toEqual(
      expect.arrayContaining([
        { path: 'case.md', reason: 'case' },
        { path: 'CON.md', reason: 'reserved' },
        { path: 'ordner/b.md', reason: 'case' },
      ].map((e) => ({ ...e, path: `Vault/${e.path}` }))),
    );
    await alice.del(`/vaults/${r.body.vault.id}`);
  });

  it('isReservedName', () => {
    for (const n of ['CON', 'con.md', 'Nul.txt', 'COM1', 'lpt9.tar.gz', 'aux.']) expect(isReservedName(n), n).toBe(true);
    for (const n of ['Console.md', 'CON-Liste.md', 'COM10.md', 'nul2', 'x.con']) expect(isReservedName(n), n).toBe(false);
    expect(reservedNamePart('A/PRN/b.md')).toBe('PRN');
  });

  it('new names Windows reserves are refused on create, upload and rename; existing ones stay usable', async () => {
    for (const p of ['S/CON.md', 'S/nul.txt', 'AUX/x.md'])
      expect((await alice.post(`/vaults/${v}/files`, { path: p, type: 'file', content: '' })).status, p).toBe(400);
    expect((await alice.put(`/vaults/${v}/raw?path=${P('S/com1.png')}`, Buffer.from('x'))).status).toBe(400);
    await alice.post(`/vaults/${v}/files`, { path: 'S/Console.md', type: 'file', content: 'ok' });
    expect((await alice.patch(`/vaults/${v}/files`, { from: 'S/Console.md', to: 'S/PRN.md' })).status).toBe(400);
    // A file with such a name made outside the server (Obsidian on macOS, SMB) is readable and can be renamed away.
    fs.mkdirSync(disk('Alt'), { recursive: true });
    fs.writeFileSync(disk('Alt/CON.md'), 'von außen');
    const tree = await waitFor(async () => (await alice.get(`/vaults/${v}/tree`)).body.entries.some((e: any) => e.path === 'Alt/CON.md'), 10_000, 'external file').then(() => true);
    expect(tree).toBe(true);
    expect((await bob.get(`/vaults/${v}/content?path=${P('Alt/CON.md')}`)).body.content).toBe('von außen');
    expect((await alice.patch(`/vaults/${v}/files`, { from: 'Alt/CON.md', to: 'Alt/Konsole.md' })).status).toBe(200);
  });
});

describe('V1-10: deleting a vault', () => {
  it('is gone at once; its rows go in batches without blocking the server', async () => {
    const big = (await alice.post('/vaults', { name: 'Groß zum Löschen' })).body.vault.id;
    for (let i = 0; i < 60; i++) await alice.put(`/vaults/${big}/content?path=${P(`n${i}.md`)}`, { content: `# N${i}\n${'[[x]] #tag '.repeat(40)}` });
    const count = (table: string) => server.services.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE vault_id = ?`, big)!.n;
    expect(count('note_links')).toBeGreaterThan(1000);
    const vaults = server.services.vaults;
    vaults.purgeBatch = 100;
    let ticks = 0;
    const timer = setInterval(() => ticks++, 0);
    try {
      const deleting = alice.del(`/vaults/${big}`);
      await waitFor(() => !vaults.exists(big), 3000, 'hidden');
      // Gone for everyone while the rows are still being removed.
      expect((await alice.get('/vaults')).body.vaults.some((x: any) => x.id === big)).toBe(false);
      expect((await alice.get(`/vaults/${big}/tree`)).status).toBe(404);
      const done = await deleting;
      expect(done.status, JSON.stringify(done.body)).toBe(200);
    } finally {
      clearInterval(timer);
      vaults.purgeBatch = 2000;
    }
    expect(ticks).toBeGreaterThan(5); // the event loop ran between the batches
    for (const t of ['note_links', 'note_tags', 'note_props', 'note_fts_ids', 'files', 'file_versions']) expect(count(t), t).toBe(0);
    expect(server.services.db.get('SELECT 1 AS x FROM vaults WHERE id = ?', big)).toBeUndefined();
    expect(server.services.db.get("SELECT 1 AS x FROM settings WHERE key LIKE 'vault.deleting.%'")).toBeUndefined();
    expect(fs.existsSync(path.join(server.dataDir, 'vaults', big))).toBe(false);
  }, 60_000);

  it('a deletion a restart interrupted is finished at the next start', async () => {
    const s2 = await startServer();
    let dataDir = s2.dataDir;
    try {
      const a = await setupAdmin(s2);
      const id = (await a.post('/vaults', { name: 'Halb gelöscht' })).body.vault.id;
      await a.put(`/vaults/${id}/content?path=a.md`, { content: '[[b]]' });
      s2.services.db.run('INSERT INTO settings (key, value) VALUES (?, ?)', `vault.deleting.${id}`, 'true');
      dataDir = s2.dataDir;
      await s2.stop();
      const s3 = await startServer({ dataDir });
      try {
        expect(s3.services.vaults.exists(id)).toBe(false);
        await waitFor(() => !s3.services.db.get('SELECT 1 AS x FROM vaults WHERE id = ?', id), 5000, 'purged');
        await waitFor(() => !fs.existsSync(path.join(dataDir, 'vaults', id)), 5000, 'folder removed');
      } finally {
        await s3.close();
      }
    } finally {
      await s2.close();
    }
  }, 30_000);
});

describe('V1-11: PDF exports share one browser', () => {
  it('two exports, one launch (when Chromium is available)', async () => {
    await alice.put(`/vaults/${v}/content?path=${P('Pdf.md')}`, { content: '# PDF\n\nText' });
    const first = await alice.req('GET', `/vaults/${v}/export?scope=page&format=pdf&path=${P('Pdf.md')}`, undefined, true);
    if (first.status === 501) return; // no Chromium on this machine
    expect(first.status).toBe(200);
    const second = await alice.req('GET', `/vaults/${v}/export?scope=page&format=pdf&path=${P('Pdf.md')}`, undefined, true);
    expect(second.status).toBe(200);
    expect(second.body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(server.services.exporter.browserLaunches).toBe(1);
    await sleep(10);
  }, 90_000);
});
