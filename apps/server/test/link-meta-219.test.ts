import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileDocName } from '@vault/shared';
import { Client, connect, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.19 U-L (Q-37): aliases, outline and block ids for the [[ suggestions – with rights and read protection. */

let server: TestServer;
let admin: Client;
let owner: Client;
let viewer: Client;
let ids: Record<string, string>;
const P = encodeURIComponent;
const PW = 'pw-123456';

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  owner = await createUser(admin, server, 'owner');
  viewer = await createUser(admin, server, 'viewer');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
});
afterAll(async () => {
  await server.close();
});

async function vaultWith(name: string, files: Record<string, string>) {
  const v = (await owner.post('/vaults', { name })).body.vault.id as string;
  await owner.put(`/vaults/${v}/members/${ids.viewer}`, { role: 'viewer' });
  for (const [path, content] of Object.entries(files)) {
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (dir) await owner.post(`/vaults/${v}/files`, { path: dir, type: 'folder' });
    expect((await owner.post(`/vaults/${v}/files`, { path, type: 'file', content })).status).toBe(200);
  }
  return v;
}

async function until<T>(fn: () => Promise<T>, ok: (x: T) => boolean, tries = 100): Promise<T> {
  let x = await fn();
  for (let i = 0; i < tries && !ok(x); i++) {
    await new Promise((r) => setTimeout(r, 50));
    x = await fn();
  }
  return x;
}

describe('GET /vaults/:id/aliases', () => {
  it('lists aliases (list, text with commas, `alias`, any case), not of read-locked notes', async () => {
    const v = await vaultWith('Aliase', {
      'A.md': '---\naliases:\n  - Erstes A\n  - Zweites A\n---\nText',
      'B.md': '---\nalias: Bee, Biene\n---\n',
      'C.md': '---\nAliases: [Cee]\n---\n',
      'Ohne.md': '---\ntitle: alias\n---\nalias im Text',
      'Tresor/Geheim.md': '---\naliases: [Geheimnis]\n---\n',
    });
    const r = await owner.post(`/vaults/${v}/protections`, { path: 'Tresor', password: PW, lockRead: true });
    expect(r.status).toBe(200);
    const sorted = (list: { path: string; alias: string }[]) => [...list].sort((a, b) => a.alias.localeCompare(b.alias));
    const got = await until(
      async () => (await viewer.get(`/vaults/${v}/aliases`)).body.aliases as { path: string; alias: string }[],
      (l) => l?.length >= 5,
    );
    expect(sorted(got)).toEqual([
      { path: 'B.md', alias: 'Bee' },
      { path: 'B.md', alias: 'Biene' },
      { path: 'C.md', alias: 'Cee' },
      { path: 'A.md', alias: 'Erstes A' },
      { path: 'A.md', alias: 'Zweites A' },
    ]);
    // Unlocked in the owner's session: the alias of the protected note is listed there.
    await owner.post(`/vaults/${v}/protections/${r.body.protection.id}/unlock`, { password: PW });
    expect(((await owner.get(`/vaults/${v}/aliases`)).body.aliases as { alias: string }[]).map((a) => a.alias)).toContain('Geheimnis');
  });

  it('non-members get 404', async () => {
    const v = await vaultWith('Aliase-Fremd', { 'A.md': '---\naliases: [x]\n---\n' });
    const other = await createUser(admin, server, 'other-alias');
    expect((await other.get(`/vaults/${v}/aliases`)).status).toBe(404);
  });
});

describe('GET /vaults/:id/outline', () => {
  it('headings and blocks of the live text', async () => {
    const v = await vaultWith('Gliederung', { 'N.md': '# Eins\n\nAbsatz ^abs\n\n## Zwei\n- Punkt\n' });
    const r = await viewer.get(`/vaults/${v}/outline?path=${P('N.md')}`);
    expect(r.status).toBe(200);
    expect(r.body.headings).toEqual([
      { level: 1, text: 'Eins', line: 0 },
      { level: 2, text: 'Zwei', line: 4 },
    ]);
    expect(r.body.blocks).toEqual([
      { kind: 'paragraph', line: 2, end: 2, text: 'Absatz', id: 'abs' },
      { kind: 'list', line: 5, end: 5, text: 'Punkt' },
    ]);
  });

  it('read protection, missing notes, attachments and hidden paths are refused', async () => {
    const v = await vaultWith('Gliederung-Schutz', { 'Tresor/G.md': '# Geheim\n', 'A.md': '' });
    expect((await owner.post(`/vaults/${v}/protections`, { path: 'Tresor', password: PW, lockRead: true })).status).toBe(200);
    expect((await viewer.get(`/vaults/${v}/outline?path=${P('Tresor/G.md')}`)).status).toBe(423);
    expect((await viewer.get(`/vaults/${v}/outline?path=${P('Fehlt.md')}`)).status).toBe(404);
    expect((await viewer.get(`/vaults/${v}/outline?path=${P('bild.png')}`)).status).toBe(400);
    expect((await viewer.get(`/vaults/${v}/outline?path=${P('.obsidian/x.md')}`)).status).toBe(400);
  });
});

describe('POST /vaults/:id/block-id', () => {
  it('writes the id into the live document (connected editors get it), keeps an existing one', async () => {
    const v = await vaultWith('Block', { 'N.md': '# T\n\nErster Absatz\n\n| a |\n|---|\n| 1 |\n' });
    const fileId = ((await owner.get(`/vaults/${v}/tree`)).body.entries as { path: string; id: string }[]).find((e) => e.path === 'N.md')!.id;
    const live = await connect(server, owner.token!, fileDocName(v, fileId));
    try {
      const r = await owner.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 2, text: 'Erster Absatz', id: 'abc123' });
      expect(r.status).toBe(200);
      expect(r.body.id).toBe('abc123');
      await until(async () => live.text.toString(), (t) => t.includes('^abc123'));
      expect(live.text.toString()).toBe('# T\n\nErster Absatz ^abc123\n\n| a |\n|---|\n| 1 |\n');
      // Again (another suggestion list from before): the block keeps its id.
      const again = await owner.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 2, text: 'Erster Absatz', id: 'zzz999' });
      expect(again.body.id).toBe('abc123');
      // A table gets the id on its own line; lines moved meanwhile (typed above) – found by its text.
      live.text.insert(0, 'Neu\n\n');
      await until(async () => (await owner.get(`/vaults/${v}/content?path=${P('N.md')}`)).body.content as string, (t) => t.startsWith('Neu'));
      const t = await owner.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 4, text: '| a |', id: 'tab1' });
      expect(t.body.id).toBe('tab1');
      await until(async () => live.text.toString(), (x) => x.includes('^tab1'));
      expect(live.text.toString()).toBe('Neu\n\n# T\n\nErster Absatz ^abc123\n\n| a |\n|---|\n| 1 |\n\n^tab1\n');
    } finally {
      live.destroy();
    }
    // Stored on disk too (through the normal store).
    const disk = await until(async () => (await owner.get(`/vaults/${v}/content?path=${P('N.md')}`)).body.content as string, (c) => c.includes('^tab1'));
    expect(disk).toContain('Erster Absatz ^abc123');
  });

  it('an id used by another block is not given twice', async () => {
    const v = await vaultWith('Block-Doppelt', { 'N.md': 'a ^abc\n\nb\n' });
    const r = await owner.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 2, text: 'b', id: 'ABC' });
    expect(r.status).toBe(200);
    expect(r.body.id).toMatch(/^[a-z0-9]{6}$/);
    expect((await owner.get(`/vaults/${v}/content?path=${P('N.md')}`)).body.content).toBe(`a ^abc\n\nb ^${r.body.id}\n`);
  });

  it('a block that changed meanwhile: 409, nothing written', async () => {
    const v = await vaultWith('Block-Weg', { 'N.md': 'anders\n' });
    const r = await owner.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 0, text: 'vorher', id: 'abc' });
    expect(r.status).toBe(409);
    expect((await owner.get(`/vaults/${v}/content?path=${P('N.md')}`)).body.content).toBe('anders\n');
  });

  it('readers, write protection and bad input are refused', async () => {
    const v = await vaultWith('Block-Rechte', { 'N.md': 'a\n', 'Schutz/S.md': 'b\n' });
    expect((await viewer.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 0, text: 'a', id: 'abc' })).status).toBe(403);
    const r = await owner.post(`/vaults/${v}/protections`, { path: 'Schutz', password: PW, lockRead: false });
    expect(r.status).toBe(200);
    expect((await owner.post(`/vaults/${v}/block-id`, { path: 'Schutz/S.md', line: 0, text: 'b', id: 'abc' })).status).toBe(423);
    expect((await owner.post(`/vaults/${v}/block-id`, { path: 'N.md', line: 0, text: 'a', id: 'a b' })).status).toBe(400);
    expect((await owner.post(`/vaults/${v}/block-id`, { path: 'Fehlt.md', line: 0, text: 'a', id: 'abc' })).status).toBe(404);
    expect((await owner.get(`/vaults/${v}/content?path=${P('N.md')}`)).body.content).toBe('a\n');
  });
});
