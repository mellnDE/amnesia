import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VaultFS } from '../src/services/vault-fs.js';
import { sleep } from './helpers.js';

/*
 * 2.18.3, W5-S2 – Q-197: the spelling check of S-63 listed every folder of a path on every file access where the file
 * system does not tell case apart (macOS, Windows, Docker Desktop), and on Linux too while the vault root held no
 * ASCII entry to probe with: files × folder size. Counted here are the listings, not the time. S-63 must hold.
 */

let dir: string;
let fsx: VaultFS;
let readdirs: string[];
const N = 40;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q197-'));
  fsx = new VaultFS(dir);
  // Vault "v": the usual layout. Vault "u": a root without any ASCII entry (Linux probed nothing there).
  for (const [v, folder] of [
    ['v', 'Ordner/Unter'],
    ['u', 'Übersicht/Ähnliches'],
  ] as const) {
    await fsx.createVaultDir(v);
    fs.mkdirSync(path.join(fsx.root(v), folder), { recursive: true });
    for (let i = 0; i < N; i++) fs.writeFileSync(path.join(fsx.root(v), folder, `N${i}.md`), `n${i}`);
  }
  // Folders changed just now are listed afresh (a change within the same timestamp tick would go unseen).
  await sleep(250);
  readdirs = [];
  const readdir = fsp.readdir;
  vi.spyOn(fsp, 'readdir').mockImplementation(((p: string, ...rest: unknown[]) => {
    readdirs.push(String(p));
    return (readdir as any)(p, ...rest);
  }) as typeof fsp.readdir);
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function accessAll(v: string, folder: string) {
  for (let i = 0; i < N; i++) {
    expect(await fsx.readText(v, `${folder}/N${i}.md`)).toBe(`n${i}`);
    expect((await fsx.stat(v, `${folder}/N${i}.md`))?.type).toBe('file');
  }
  for (let i = 0; i < 10; i++) await fsx.writeText(v, `${folder}/N${i}.md`, `neu ${i}`);
  for (let i = 0; i < 10; i++) expect(await fsx.onDisk(v, `${folder}/N${i}.md`)).toBe(`${folder}/N${i}.md`);
}

describe('Q-197: file accesses do not list the folders of their path each time', () => {
  it('on the file system of this machine', async () => {
    await accessAll('v', 'Ordner/Unter');
    await accessAll('u', 'Übersicht/Ähnliches');
    // A probe per vault and a few listings (folders changed by the writes are listed again) – not two or three per
    // access (before: > 300). Vault "u" on Linux: the vaults directory alone does not prove case sensitivity (K-3).
    expect(readdirs.length, readdirs.join('\n')).toBeLessThanOrEqual(40);
  });

  it('on a case-sensitive file system with a vault root without ASCII entries (Linux)', async () => {
    // Simulated: swapped case is never the same entry. Vault "u" cannot be probed (K-3): its folders are listed, kept.
    (fsx as any).sameEntry = async () => false;
    await accessAll('v', 'Ordner/Unter');
    expect(readdirs.length).toBeLessThanOrEqual(1);
    await accessAll('u', 'Übersicht/Ähnliches');
    expect(await (fsx as any).caseSensitive('u')).toBeNull();
    expect(readdirs.length, readdirs.join('\n')).toBeLessThanOrEqual(40);
  });

  it('where realpath keeps the asked spelling on a case-insensitive mount (glibc): listings are kept', async () => {
    // Simulated like the S-63 test: realpath returns the path as asked, the vault counts as case-insensitive.
    const lstat = fsp.lstat;
    vi.spyOn(fsp, 'realpath').mockImplementation((async (p: string) => {
      await lstat(p);
      return path.resolve(String(p));
    }) as unknown as typeof fsp.realpath);
    (fsx as any).caseSensitive = async () => false;
    await accessAll('v', 'Ordner/Unter');
    // root, Ordner, Unter – listed again only where our own writes changed the folder (before: > 300).
    expect(readdirs.length, readdirs.join('\n')).toBeLessThanOrEqual(30);
  });
});

describe('Q-197: S-63 holds with kept listings', () => {
  beforeEach(async () => {
    fs.mkdirSync(path.join(fsx.root('v'), 'Straße'));
    fs.writeFileSync(path.join(fsx.root('v'), 'Straße', 'G.md'), 'kanarie');
    fs.mkdirSync(path.join(fsx.root('v'), 'Strasse2'));
    fs.writeFileSync(path.join(fsx.root('v'), 'Strasse2', 'G.md'), 'offen');
    await sleep(250);
  });

  for (const mode of ['native realpath', 'realpath keeps the spelling'] as const) {
    it(`another spelling stays 404 after the listings are kept (${mode})`, async () => {
      if (mode === 'realpath keeps the spelling') {
        const lstat = fsp.lstat;
        vi.spyOn(fsp, 'realpath').mockImplementation((async (p: string) => {
          await lstat(p);
          return path.resolve(String(p));
        }) as unknown as typeof fsp.realpath);
        (fsx as any).caseSensitive = async () => false;
      }
      // Warm: the root listing ("Ordner", "Straße", "Strasse2") is kept.
      for (let i = 0; i < 5; i++) expect(await fsx.readText('v', 'Straße/G.md')).toBe('kanarie');
      for (const alias of ['Strasse/G.md', 'STRASSE/G.md', 'strasse/g.md']) {
        expect(await fsx.readText('v', alias), alias).toBeNull();
        expect(await fsx.stat('v', alias), alias).toBeNull();
        await expect(fsx.writeText('v', alias, 'überschrieben'), alias).rejects.toMatchObject({ status: 404 });
      }
      expect(fs.readFileSync(path.join(fsx.root('v'), 'Straße', 'G.md'), 'utf8')).toBe('kanarie');
      // Renamed outside after the listing was kept: the old name does not open the way to the entry now on disk.
      expect(await fsx.readText('v', 'Strasse2/G.md')).toBe('offen');
      fs.renameSync(path.join(fsx.root('v'), 'Strasse2'), path.join(fsx.root('v'), 'Straße2'));
      expect(await fsx.readText('v', 'Strasse2/G.md')).toBeNull();
      expect(await fsx.readText('v', 'Straße2/G.md')).toBe('offen');
    });
  }
});

describe('K-2/K-3: the probes behind the spelling check fail closed', () => {
  it('a probe entry replaced by a symlink does not count as "realpath shows the spelling" (glibc follows links)', async () => {
    const root = (await fsx.createVaultDir('k'), fsx.root('k'));
    fs.mkdirSync(path.join(root, 'Notes'));
    fs.mkdirSync(path.join(root, 'Straße'));
    fs.writeFileSync(path.join(root, 'Straße', 'G.md'), 'kanarie');
    // Simulated glibc on a case-insensitive mount: the asked spelling stays, only symlinks are resolved.
    const { lstat, realpath } = { lstat: fsp.lstat, realpath: fsp.realpath };
    vi.spyOn(fsp, 'realpath').mockImplementation((async (p: string) => {
      const st = await lstat(p);
      return st.isSymbolicLink() ? realpath(p) : path.resolve(String(p));
    }) as unknown as typeof fsp.realpath);
    (fsx as any).caseSensitive = async () => false;
    expect(await fsx.readText('k', 'Straße/G.md')).toBe('kanarie');
    // The probe entry becomes a symlink to a folder of the same name in another case elsewhere.
    const elsewhere = path.join(dir, 'elsewhere');
    fs.mkdirSync(path.join(elsewhere, 'NOTES'), { recursive: true });
    fs.rmSync(path.join(root, 'Notes'), { recursive: true });
    fs.symlinkSync(path.join(elsewhere, 'NOTES'), path.join(root, 'Notes'));
    for (const alias of ['Strasse/G.md', 'STRASSE/G.md']) expect(await fsx.readText('k', alias), alias).toBeNull();
    expect(await (fsx as any).realpathShowsSpelling('k')).toBe(false);
  });
});
