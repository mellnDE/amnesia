import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Indexer } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { fileDocName } from '@vault/shared';
import { Client, connect, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-198: the first access to a vault after a restart indexed every note again, one transaction per note
 * (13 000 notes: 16 s; the search over all vaults and the galaxy waited for every vault one after the other). Notes
 * whose file is unchanged since they were indexed (same index format, mtime and size) are skipped now; the others
 * are indexed in batches. Changes made while the server was off are still picked up.
 */

const N = 600;
let server: TestServer;
let admin: Client;
let vaultId: string;
let dataDir: string;
const disk = (...p: string[]) => path.join(dataDir, 'vaults', vaultId, ...p);
/** Files written by the test get an mtime well in the past: a whole second just now carries no stamp (coarse clocks). */
let aged = 0;
const age = (file: string) => {
  const t = (Date.now() - 3_600_000 + 123 + aged++ * 7) / 1000;
  fs.utimesSync(file, t, t);
};
const search = async (q: string) => (await admin.get(`/vaults/${vaultId}/search?q=${encodeURIComponent(q)}`)).body.hits.map((h: any) => h.path).sort();

/** Restarts the server on the same data and records what the first tree build indexes. */
async function restart() {
  await server.stop();
  server = await startServer({ dataDir, watchFiles: false });
  admin = new Client(server.url);
  await admin.login('admin', 'admin-password');
  const indexed: string[] = [];
  let transactions = 0;
  const ix = server.services.indexer;
  const index = ix.index.bind(ix);
  ix.index = (v, p, c, f) => (indexed.push(p), index(v, p, c, f));
  // Transactions begun (nested ones join the outer one).
  const raw = server.services.db.raw;
  const exec = raw.exec.bind(raw);
  raw.exec = (sql: string) => (/^BEGIN/.test(sql) && transactions++, exec(sql));
  const r = await admin.get(`/vaults/${vaultId}/tree`);
  expect(r.status).toBe(200);
  ix.index = index;
  raw.exec = exec;
  return { indexed: indexed.sort(), transactions };
}

beforeAll(async () => {
  // Without the watcher: notes indexed by its events carry no stamp (indexed again after a restart, once).
  server = await startServer({ watchFiles: false });
  dataDir = server.dataDir;
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Neustart' })).body.vault.id;
  fs.mkdirSync(disk('A'), { recursive: true });
  for (let i = 0; i < N; i++) {
    fs.writeFileSync(disk('A', `Notiz ${i}.md`), `# Notiz ${i}\n\nApfel ${i} [[Notiz ${i + 1}]] #obst\n`);
    age(disk('A', `Notiz ${i}.md`));
  }
  fs.writeFileSync(disk('Geheim.md'), 'Kennwort Tresorinhalt');
  age(disk('Geheim.md'));
  await admin.get(`/vaults/${vaultId}/tree`);
  const p = await admin.post(`/vaults/${vaultId}/protections`, { path: 'Geheim.md', password: 'geheim-1', lockRead: true });
  expect(p.status).toBe(200);
}, 120_000);
afterAll(() => server.close());

describe('Q-198: the first tree after a restart', () => {
  it('indexes nothing again when no note changed', { timeout: 120_000 }, async () => {
    expect(await search('Apfel 17')).toContain('A/Notiz 17.md');
    const { indexed, transactions } = await restart();
    expect(indexed).toEqual([]);
    expect(transactions).toBeLessThan(10);
    // The index is still complete: search, tags, backlinks.
    expect(await search('Apfel 17')).toContain('A/Notiz 17.md');
    expect((await admin.get(`/vaults/${vaultId}/tags`)).body.tags.find((t: any) => t.tag === 'obst')?.count).toBe(N);
    expect(await search('Tresorinhalt')).toEqual([]);
  });

  it('picks up what changed while the server was off', { timeout: 120_000 }, async () => {
    await server.stop();
    fs.writeFileSync(disk('A', 'Notiz 1.md'), '# Notiz 1\n\nBirne statt Apfel, länger als vorher\n');
    age(disk('A', 'Notiz 1.md'));
    age(disk('A', 'Notiz 2.md')); // only another mtime
    fs.rmSync(disk('A', 'Notiz 3.md'));
    fs.writeFileSync(disk('A', 'Neu.md'), 'Kirsche ganz neu');
    age(disk('A', 'Neu.md'));
    const { indexed } = await restart();
    expect(indexed).toEqual(['A/Neu.md', 'A/Notiz 1.md', 'A/Notiz 2.md']);
    expect(await search('Kirsche')).toEqual(['A/Neu.md']);
    expect(await search('Birne')).toEqual(['A/Notiz 1.md']);
    expect(await search('Apfel 3')).not.toContain('A/Notiz 3.md');
    expect(server.services.indexer.indexedPaths(vaultId)).not.toContain('A/Notiz 3.md');
    // The read-protected note stays indexed and hidden as before.
    expect(server.services.indexer.indexedPaths(vaultId)).toContain('Geheim.md');
    expect(await search('Tresorinhalt')).toEqual([]);
  });

  it('a note stored through the server is not indexed again after a restart', { timeout: 120_000 }, async () => {
    const r = await admin.post(`/vaults/${vaultId}/files`, { path: 'A/Gespeichert.md', type: 'file', content: 'Pflaume' });
    expect(r.status).toBe(200);
    await restart();
    // Edited in the editor: stored by the realtime document, indexed with the file it wrote.
    const live = await connect(server, admin.token!, fileDocName(vaultId, r.body.entry.id));
    live.text.insert(live.text.length, ' und Zwetschge');
    await waitFor(async () => (await search('Zwetschge')).length === 1, 60_000, 'stored');
    live.destroy();
    // Stamped – unless its mtime lies on a whole second just before (coarse clocks): then indexed again, by design.
    const stamped = server.services.indexer.stamps(vaultId).has('A/Gespeichert.md');
    if (!stamped) expect(Math.round(fs.statSync(disk('A', 'Gespeichert.md')).mtimeMs) % 1000).toBe(0);
    expect((await restart()).indexed).toEqual(stamped ? [] : ['A/Gespeichert.md']);
    expect(await search('Zwetschge')).toEqual(['A/Gespeichert.md']);
  });

  it('a stamp without its index rows does not count (K-6)', { timeout: 120_000 }, async () => {
    server.services.db.run('DELETE FROM note_props WHERE vault_id = ? AND path = ?', vaultId, 'A/Notiz 5.md');
    expect(server.services.indexer.stamps(vaultId).has('A/Notiz 5.md')).toBe(true);
    expect((await restart()).indexed).toEqual(['A/Notiz 5.md']);
    expect(server.services.indexer.indexedPaths(vaultId)).toContain('A/Notiz 5.md');
  });

  it('another index format (INDEX_FORMAT raised) indexes every note again, in batches', { timeout: 120_000 }, async () => {
    server.services.db.run("UPDATE note_stamps SET stamp = 'alt' || stamp WHERE vault_id = ?", vaultId);
    const { indexed, transactions } = await restart();
    expect(indexed.length).toBe(N + 2); // 600 − 1 deleted + Neu + Gespeichert + Geheim
    // Before: one transaction per note.
    expect(transactions).toBeLessThan(20);
    expect(await search('Pflaume')).toEqual(['A/Gespeichert.md']);
  });
});

describe('Q-198/Q-207: what was read later wins, whatever is written first', () => {
  const body = (db: Database, v: string, p: string) => db.get<{ body: string }>('SELECT body FROM note_fts WHERE rowid = (SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?)', v, p)?.body;

  it('a note read before a newer state was indexed (or removed) is left out', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    const old = ix.mark();
    ix.index('v', 'F/a.md', 'neu'); // read later, written first
    ix.index('v', 'F/a.md', 'alt', undefined, old);
    expect(body(db, 'v', 'F/a.md')).toBe('neu');
    ix.index('anderer', 'F/a.md', 'anderer Vault', undefined, old); // other vault: own order
    expect(body(db, 'anderer', 'F/a.md')).toBe('anderer Vault');
    const beforeRemoval = ix.mark();
    ix.removePrefix('v', 'F');
    ix.index('v', 'F/b.md', 'gelöscht', undefined, beforeRemoval);
    expect(body(db, 'v', 'F/b.md')).toBeUndefined();
    ix.index('v', 'G/b.md', 'woanders', undefined, beforeRemoval);
    expect(body(db, 'v', 'G/b.md')).toBe('woanders');
    // The same mark again (a retry after a rolled-back batch) still counts.
    const m = ix.mark();
    ix.index('v', 'H.md', 'eins', undefined, m);
    ix.index('v', 'H.md', 'eins wieder', undefined, m);
    expect(body(db, 'v', 'H.md')).toBe('eins wieder');
  });

  it('two indexings in steps overlapping: the older one finishing during the newer does not drop the newer', async () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    const older = ix.indexInSteps('v', 'Groß.md', 'Eins alt');
    await new Promise((r) => setImmediate(r));
    const newer = ix.indexInSteps('v', 'Groß.md', 'Zwei [[Ziel]] neu');
    await Promise.all([older, newer]);
    expect(body(db, 'v', 'Groß.md')).toBe('Zwei [[Ziel]] neu');
    expect(ix.links('v').map((l) => l.target)).toEqual(['Ziel']);
  });

  it('after 1 000 removed folders an old state is read again, not dropped; single files leave no folder entry', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    const reread: string[] = [];
    ix.onStale = (v, p) => {
      reread.push(p);
      ix.index(v, p, 'neu von der Platte');
    };
    // Single files (delete, move, unlink): no folder entry, nothing forgotten.
    const early = ix.mark();
    for (let i = 0; i < 1001; i++) ix.removePrefix('v', `Datei ${i}.md`);
    ix.index('v', 'N.md', 'alt gelesen', undefined, early);
    expect(body(db, 'v', 'N.md')).toBe('alt gelesen');
    expect(reread).toEqual([]);
    // 1 001 folders with notes removed: the oldest entries are forgotten – an older state is read again from disk.
    const old = ix.mark();
    for (let i = 0; i < 1001; i++) ix.index('v', `X${i}/a.md`, 'x');
    for (let i = 0; i < 1001; i++) ix.removePrefix('v', `X${i}`);
    ix.index('v', 'M.md', 'alt', undefined, old);
    expect(reread).toEqual(['M.md']);
    expect(body(db, 'v', 'M.md')).toBe('neu von der Platte');
  });

  it('memory: marks bounded, a vault forgotten when deleted', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    const reread: string[] = [];
    ix.onStale = (_v, p) => void reread.push(p);
    const old = ix.mark();
    for (let i = 0; i < 100_001; i++) ix.remove('v', `n${i}.md`);
    expect((ix as any).written.size).toBeLessThanOrEqual(100_000);
    ix.index('v', 'n1.md', 'alt', undefined, old); // its entry was dropped: read again, not written blindly
    expect(reread).toEqual(['n1.md']);
    ix.index('w', 'a.md', 'x');
    ix.forgetVault('v');
    expect([...(ix as any).written.keys()].some((k: string) => k.startsWith('v\0'))).toBe(false);
    expect([...(ix as any).written.keys()]).toContain('w\0a.md');
  });

  it('stamps: same file → unchanged; other size, mtime or none → index again', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => []);
    const file = { mtime: 1_700_000_000_123, size: 4 };
    ix.index('v', 'a.md', 'eins', file);
    ix.index('v', 'b.md', 'zwei');
    const stamps = ix.stamps('v');
    expect(ix.unchanged(stamps.get('a.md'), file)).toBe(true);
    expect(ix.unchanged(stamps.get('a.md'), { ...file, size: 5 })).toBe(false);
    expect(ix.unchanged(stamps.get('a.md'), { ...file, mtime: file.mtime + 1 })).toBe(false);
    expect(ix.unchanged(stamps.get('b.md'), file)).toBe(false);
    // Whole seconds just now (a coarse file system): a change within that second would not show – no stamp.
    const coarse = { mtime: Math.floor(Date.now() / 1000) * 1000, size: 3 };
    ix.index('v', 'c.md', 'neu', coarse);
    expect(ix.unchanged(ix.stamps('v').get('c.md'), coarse)).toBe(false);
    // Compared with the time of reading (K-2): read 0.5 s after a whole-second mtime → none; 5 s after → stamped.
    const whole = Math.floor(Date.now() / 1000) * 1000 - 60_000;
    ix.index('v', 'd.md', 'alt', { mtime: whole, size: 3, readAt: whole + 500 });
    ix.index('v', 'e.md', 'alt', { mtime: whole, size: 3, readAt: whole + 5000 });
    expect(ix.stamps('v').has('d.md')).toBe(false);
    expect(ix.stamps('v').has('e.md')).toBe(true);
    ix.remove('v', 'a.md');
    expect(ix.stamps('v').has('a.md')).toBe(false);
  });
});

describe('Q-198: no import cycle through the index format', () => {
  it('app.ts loads as the first module under tsx (like main.ts and npm run dev)', { timeout: 120_000 }, () => {
    const root = path.resolve(__dirname, '../../..');
    const r = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', "const m = await import('./apps/server/src/app.ts'); console.log(typeof m.buildApp)"], { cwd: root, encoding: 'utf8', timeout: 110_000 });
    expect(r.stderr).not.toMatch(/ReferenceError|before initialization/);
    expect(r.stdout.trim()).toBe('function');
  });
});
