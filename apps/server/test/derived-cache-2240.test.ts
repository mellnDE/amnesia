import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from '../src/db.js';
import { Indexer } from '../src/services/indexer.js';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * R2-P07 (Prüfung Runde 2, Performance): `baseData` and the resolved link rows of a vault are cached per index version
 * and link resolution (20 000 notes: 0.5–1.3 s per base view, `base-data`, graph). The cache holds only data of all
 * notes; read-locked notes are filtered per call – never a session's unlock for another one.
 */
describe('Indexer: derived data per index version (R2-P07)', () => {
  const setup = () => {
    const db = new Database(':memory:');
    const paths = ['A.md', 'B.md', 'Ordner/C.md', 'bild.png'];
    const ix = new Indexer(db, () => paths);
    ix.index('v', 'A.md', '---\nstatus: offen\ntags: [x]\n---\n[[B]] [[C]] [[Fehlt]] ![[bild.png]] #y');
    ix.index('v', 'B.md', '[[A]] [[A]] #z');
    ix.index('v', 'Ordner/C.md', '[[A]]');
    // A fresh indexer on the same database: no cache – what an uncached call gives.
    const fresh = () => new Indexer(db, () => paths);
    return { db, paths, ix, fresh };
  };
  const plain = (m: Map<string, unknown>) => JSON.parse(JSON.stringify([...m]));

  it('gives the same data as without cache, and the same objects while nothing changed', () => {
    const { ix, fresh } = setup();
    const a = ix.baseData('v');
    expect(plain(a)).toEqual(plain(fresh().baseData('v')));
    const b = ix.baseData('v');
    expect(b).not.toBe(a);
    expect(b.get('A.md')).toBe(a.get('A.md'));
    expect(ix.resolvedLinks('v')).toBe(ix.resolvedLinks('v'));
    expect(ix.resolvedLinks('v').find((r) => r.target === 'C')?.resolved).toBe('Ordner/C.md');
    expect(ix.noteTags('v')).toBe(ix.noteTags('v'));
    expect(ix.noteTags('v').get('A.md')).toEqual(a.get('A.md')!.tags);
  });

  it('is up to date after every change: write, remove, folder removed, file list changed', () => {
    const { ix, fresh, paths } = setup();
    ix.baseData('v');
    ix.resolvedLinks('v');
    ix.noteTags('v');
    const check = (label: string) => {
      expect(plain(ix.baseData('v')), label).toEqual(plain(fresh().baseData('v')));
      expect([...ix.resolvedLinks('v')], label).toEqual([...fresh().resolvedLinks('v')]);
      expect([...ix.noteTags('v')], label).toEqual([...fresh().noteTags('v')]);
    };
    ix.index('v', 'B.md', '---\nstatus: fertig\n---\n[[Ordner/C]] #neu');
    check('written');
    ix.remove('v', 'A.md');
    check('removed');
    ix.index('v', 'Ordner/D.md', '[[B]]');
    ix.removePrefix('v', 'Ordner');
    check('folder removed');
    // A new file: the dangling link resolves now. The index rows did not change – the resolver did (invalidate).
    ix.index('v', 'E.md', '[[Fehlt]]');
    expect(ix.baseData('v').get('E.md')?.links).toEqual(['Fehlt']);
    paths.push('Fehlt.md');
    ix.invalidate('v');
    expect(ix.baseData('v').get('E.md')?.links).toEqual(['Fehlt.md']);
    expect(ix.resolvedLinks('v').find((r) => r.src === 'E.md')?.resolved).toBe('Fehlt.md');
    check('resolver');
    ix.forgetVault('v');
    check('vault forgotten');
  });

  it('filters hidden notes per call; the cache keeps all of them', () => {
    const { ix } = setup();
    const hidden = ix.baseData('v', (p) => p === 'A.md');
    expect([...hidden.keys()].sort()).toEqual(['B.md', 'Ordner/C.md']);
    expect([...ix.baseData('v').keys()].sort()).toEqual(['A.md', 'B.md', 'Ordner/C.md']);
    expect(ix.baseData('v', (p) => p.startsWith('Ordner/')).has('Ordner/C.md')).toBe(false);
  });

  it('shares frozen data: a caller cannot change what the next one gets', () => {
    const { ix } = setup();
    const a = ix.baseData('v').get('A.md')!;
    expect(() => {
      (a.props as Record<string, unknown>).status = 'manipuliert';
    }).toThrow();
    expect(() => a.tags.push('t')).toThrow();
    expect(() => {
      (ix.resolvedLinks('v')[0] as { resolved: string | null }).resolved = 'X.md';
    }).toThrow();
    expect(ix.baseData('v').get('A.md')!.props.status).toBe('offen');
  });

  it('keeps a few vaults only (least recently used out)', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => ['N.md']);
    for (let i = 0; i < 6; i++) ix.index(`v${i}`, 'N.md', `#t${i}`);
    const first = ix.baseData('v0').get('N.md');
    for (let i = 1; i < 6; i++) ix.baseData(`v${i}`);
    expect(ix.baseData('v0').get('N.md')).not.toBe(first);
    expect(ix.baseData('v0').get('N.md')).toEqual(first);
    expect((ix as unknown as { baseCache: Map<string, unknown> }).baseCache.size).toBeLessThanOrEqual(4);
  });
});

describe('base-data, graph and base views with the cache (R2-P07)', () => {
  let srv: TestServer;
  let admin: Client;
  let other: Client;
  let v = '';
  let pid = '';

  beforeAll(async () => {
    srv = await startServer();
    admin = await setupAdmin(srv);
    // A second login of the same user: its own session, its own unlocks.
    other = new Client(srv.url);
    await other.login('admin', 'admin-password');
    v = (await admin.post('/vaults', { name: 'Cache' })).body.vault.id;
    await admin.post(`/vaults/${v}/files`, { path: 'Offen.md', type: 'file', content: '---\nprio: 1\n---\n[[Tresor/Geheim]] [[Ziel]] #offen' });
    await admin.post(`/vaults/${v}/files`, { path: 'Tresor/Geheim.md', type: 'file', content: '---\ngeheim: ja\n---\n[[Offen]] #geheim' });
    await admin.post(`/vaults/${v}/files`, { path: 'Alle.base', type: 'file', content: 'views:\n  - type: table\n    name: T\n    order: [file.name, prio, geheim]\n' });
    pid = (await admin.post(`/vaults/${v}/protections`, { path: 'Tresor', password: 'pw-12345', lockRead: true })).body.protection.id;
    await waitFor(async () => ((await admin.get(`/vaults/${v}/base-data`)).body.files as { path: string; props?: object }[]).some((f) => f.path === 'Offen.md' && f.props && 'prio' in f.props), 10_000, 'index');
  }, 60_000);
  afterAll(() => srv?.close());

  const files = async (c: Client) => Object.fromEntries(((await c.get(`/vaults/${v}/base-data`)).body.files as { path: string; props?: Record<string, unknown>; tags?: string[]; links?: string[] }[]).map((f) => [f.path, f]));
  const graph = async (c: Client) => (await c.get(`/vaults/${v}/graph`)).body as { nodes: { path: string; locked?: boolean; tags?: string[] }[]; edges: [string, string][]; ghosts: { target: string }[] };

  it('never shows a locked note through the cache – unlocked in one session, still locked in the other', async () => {
    for (let i = 0; i < 2; i++) {
      const f = await files(admin);
      expect(f['Tresor/Geheim.md'].props).toEqual({});
      expect(f['Tresor/Geheim.md'].tags).toBeUndefined();
      const g = await graph(admin);
      expect(g.nodes.find((n) => n.path === 'Tresor/Geheim.md')).toMatchObject({ locked: true });
      expect(g.edges.some(([s]) => s === 'Tresor/Geheim.md')).toBe(false);
    }
    expect((await admin.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'pw-12345' })).status).toBe(200);
    expect((await files(admin))['Tresor/Geheim.md'].props).toEqual({ geheim: 'ja' });
    expect((await graph(admin)).edges).toContainEqual(['Tresor/Geheim.md', 'Offen.md']);
    // The other session: unchanged.
    expect((await files(other))['Tresor/Geheim.md'].props).toEqual({});
    expect((await graph(other)).edges.some(([s]) => s === 'Tresor/Geheim.md')).toBe(false);
    // Base views on the server never use a session's unlocks.
    const ui = (await admin.post('/ai/ui-data', { sources: { a: { vault: 'Cache', base: 'Alle.base' } } })).body.results.a;
    expect(JSON.stringify(ui.rows)).not.toContain('ja');
  });

  it('follows writes, renames, new files and deletions', async () => {
    await admin.put(`/vaults/${v}/content?path=Offen.md`, { content: '---\nprio: 2\n---\n[[Ziel]] #neu' });
    await waitFor(async () => (await files(admin))['Offen.md'].props?.prio === 2, 10_000, 'write');
    expect((await files(admin))['Offen.md'].tags).toEqual(['neu']);
    expect((await graph(admin)).ghosts.map((g) => g.target)).toContain('Ziel');
    // The link target appears: resolved now (the file list changed, not the linking note).
    await admin.post(`/vaults/${v}/files`, { path: 'Ziel.md', type: 'file', content: 'da' });
    await waitFor(async () => ((await files(admin))['Offen.md'].links ?? []).includes('Ziel.md'), 10_000, 'new file');
    expect((await graph(admin)).edges).toContainEqual(['Offen.md', 'Ziel.md']);
    // Renamed.
    await admin.patch(`/vaults/${v}/files`, { from: 'Offen.md', to: 'Umbenannt.md' });
    await waitFor(async () => !!(await files(admin))['Umbenannt.md']?.props?.prio, 10_000, 'rename');
    expect((await files(admin))['Offen.md']).toBeUndefined();
    expect((await graph(admin)).nodes.some((n) => n.path === 'Offen.md')).toBe(false);
    // Deleted.
    await admin.del(`/vaults/${v}/files?path=Umbenannt.md`);
    await waitFor(async () => !(await files(admin))['Umbenannt.md'], 10_000, 'delete');
    expect((await graph(admin)).nodes.some((n) => n.path === 'Umbenannt.md')).toBe(false);
  });
});
