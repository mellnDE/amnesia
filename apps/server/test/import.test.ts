import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { loadConfig } from '../src/config.js';
import { Client, createUser, leaveDefaultGroup, setupAdmin, startServer, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let ids: Record<string, string>;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-import-'));

const zip = (files: Zippable) => Buffer.from(zipSync(files));

/** Builds an archive in any format bsdtar can write, from a { path: content } map. */
function bsdtarArchive(format: string[], files: Record<string, string>, ext: string): Buffer {
  const dir = fs.mkdtempSync(path.join(work, 'src-'));
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  }
  const out = path.join(work, `a-${Math.random().toString(36).slice(2)}.${ext}`);
  const r = spawnSync('bsdtar', ['-c', '-f', out, ...format, '-C', dir, '.']);
  if (r.status !== 0) throw new Error(String(r.stderr));
  return fs.readFileSync(out);
}

const importArchive = (c: Client, data: Buffer, query = '') => c.req('POST', `/vaults/import${query}`, data);
const vaultCount = async () => (await admin.get('/admin/vaults')).body.vaults.length;

beforeAll(async () => {
  const base = loadConfig().import;
  // Small limits so bombs and file floods are cheap to test.
  server = await startServer({ import: { ...base, maxExtractedBytes: 1024 * 1024, maxFiles: 50, maxUploadBytes: 2 * 1024 * 1024, perTenMinutes: 15 } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
});
afterAll(async () => {
  await server.close();
  fs.rmSync(work, { recursive: true, force: true });
});

describe('vault import from archives', () => {
  it('imports a zipped vault folder: unwraps the root folder, indexes notes, keeps .obsidian', async () => {
    const data = zip({
      'Mein Vault/Start.md': strToU8('# Start\nSiehe [[Projekte/Plan]] #wichtig'),
      'Mein Vault/Projekte/Plan.md': strToU8('Plan mit Suchbegriff Zebra'),
      'Mein Vault/Bilder/logo.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      'Mein Vault/.obsidian/app.json': strToU8('{}'),
      '__MACOSX/Mein Vault/._Start.md': strToU8('junk'),
      'Mein Vault/.DS_Store': strToU8('junk'),
    });
    const r = await importArchive(alice, data, '?fileName=export.zip');
    expect(r.status).toBe(200);
    expect(r.body.vault.name).toBe('Mein Vault');
    expect(r.body).toMatchObject({ files: 3, notes: 2 });
    const v = r.body.vault.id;
    expect(r.body.vault.role).toBe('owner');
    const tree = (await alice.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path);
    expect(tree).toEqual(expect.arrayContaining(['Start.md', 'Projekte/Plan.md', 'Bilder/logo.png']));
    expect(tree.some((p: string) => p.includes('MACOSX') || p.includes('DS_Store'))).toBe(false);
    expect(fs.existsSync(path.join(server.dataDir, 'vaults', v, '.obsidian', 'app.json'))).toBe(true);
    expect((await alice.get(`/vaults/${v}/search?q=Zebra`)).body.hits[0].path).toBe('Projekte/Plan.md');
    expect((await alice.get(`/vaults/${v}/links?path=${encodeURIComponent('Projekte/Plan.md')}`)).body.backlinks[0].path).toBe('Start.md');
    // No leftovers in the staging area.
    expect(fs.readdirSync(path.join(server.dataDir, 'tmp'))).toEqual([]);
  });

  it('stores umlauts in composed form (NFC), whatever the archive contains', async () => {
    const r = await importArchive(alice, zip({ ['Ü'.normalize('NFD') + 'bersicht.md']: strToU8('x'), 'Größe.md': strToU8('y') }), '?fileName=u.zip');
    const tree = (await alice.get(`/vaults/${r.body.vault.id}/tree`)).body.entries.map((e: any) => e.path);
    expect(tree).toEqual(expect.arrayContaining(['Übersicht.md'.normalize('NFC'), 'Größe.md'.normalize('NFC')]));
  });

  it('uses the given name, otherwise the archive file name for flat archives', async () => {
    const flat = zip({ 'A.md': strToU8('a'), 'B.md': strToU8('b') });
    expect((await importArchive(alice, flat, '?fileName=Notizen%202024.tar.gz')).body.vault.name).toBe('Notizen 2024');
    expect((await importArchive(alice, flat, '?name=Eigener%20Name&fileName=x.zip')).body.vault.name).toBe('Eigener Name');
  });

  it('reads 7z archives; tar-based ones are off for now (S-36)', async () => {
    const files = { 'Notiz.md': 'Hallo aus 7z', 'Ordner/Unter.md': 'Unter' };
    const seven = await importArchive(alice, bsdtarArchive(['--format', '7zip'], files, '7z'), '?fileName=v.7z');
    expect(seven.status).toBe(200);
    expect(seven.body).toMatchObject({ notes: 2 });
    expect((await alice.get(`/vaults/${seven.body.vault.id}/content?path=Notiz.md`)).body.content).toBe('Hallo aus 7z');
    for (const [format, ext] of [[[], 'tar'], [['-z'], 'tar.gz'], [['-j'], 'tbz2'], [['-J'], 'txz']] as const) {
      const r = await importArchive(alice, bsdtarArchive([...format], files, ext), `?fileName=v.${ext}`);
      expect(r.status, ext).toBe(400);
    }
  });

  it('never writes outside the vault (zip slip) and skips symlinks', async () => {
    const data = zip({
      '../../evil.md': strToU8('evil'),
      '/abs/root.md': strToU8('abs'),
      'ok/../../../escape.md': strToU8('escape'),
      'link.md': [strToU8('/etc/passwd'), { os: 3, attrs: 0o120777 << 16 }],
      'Gut.md': strToU8('gut'),
    });
    const r = await importArchive(alice, data, '?fileName=evil.zip');
    expect(r.status).toBe(200);
    const v = r.body.vault.id;
    const root = path.join(server.dataDir, 'vaults', v);
    const all = fs.readdirSync(root, { recursive: true }).map(String).sort();
    expect(all).toContain('Gut.md');
    expect(all).not.toContain('link.md');
    for (const p of all) expect(path.resolve(root, p).startsWith(root + path.sep)).toBe(true);
    expect(fs.existsSync(path.join(server.dataDir, 'evil.md'))).toBe(false);
    expect(fs.existsSync(path.join(server.dataDir, 'vaults', 'evil.md'))).toBe(false);
    expect(fs.existsSync(path.join(server.dataDir, 'escape.md'))).toBe(false);
  });

  it('stops zip bombs and file floods by the bytes actually unpacked; nothing is left behind', async () => {
    const before = await vaultCount();
    // 3 MB of zeros compress to a few KB – over the 1 MB test limit once unpacked.
    const bomb = zip({ 'big.md': new Uint8Array(3 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(64 * 1024);
    const r = await importArchive(alice, bomb, '?fileName=bomb.zip');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/zu groß/);
    const flood: Zippable = {};
    for (let i = 0; i < 60; i++) flood[`n${i}.md`] = strToU8('x');
    const f = await importArchive(alice, zip(flood), '?fileName=flood.zip');
    expect(f.status).toBe(400);
    expect(f.body.message).toMatch(/zu viele Dateien/);
    expect(await vaultCount()).toBe(before);
    expect(fs.readdirSync(path.join(server.dataDir, 'tmp'))).toEqual([]);
  });

  it('rejects garbage, empty and oversized uploads', async () => {
    const r = await importArchive(alice, Buffer.from('das ist kein archiv'.repeat(50)), '?fileName=x.zip');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Archiv/);
    expect((await alice.req('POST', '/vaults/import', Buffer.alloc(0))).status).toBe(400);
    // Over the upload limit: 413, or the server closes the connection while the client is still sending.
    const big = await importArchive(alice, Buffer.alloc(3 * 1024 * 1024, 1)).then((x) => x.status, () => 413);
    expect(big).toBe(413);
  });

  it('requires the permission to create vaults and is rate limited', async () => {
    // Only Alice's own rights (2.25: not those of the default group).
    await leaveDefaultGroup(admin, ids.alice);
    await admin.patch(`/admin/users/${ids.alice}`, { capabilities: ['vault.share'] });
    expect((await importArchive(alice, zip({ 'A.md': strToU8('a') }))).status).toBe(403);
    await admin.patch(`/admin/users/${ids.alice}`, { capabilities: ['vault.create'] });
    const statuses: number[] = [];
    for (let i = 0; i < 16; i++) statuses.push((await importArchive(admin, zip({ 'A.md': strToU8('a') }))).status);
    expect(statuses).toContain(429);
  });
});
