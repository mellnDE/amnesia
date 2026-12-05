import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TreeEntry } from '@vault/shared';
import { Indexer } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { VAULT_GRAPH_MAX_FILES, vaultGraph } from '../src/services/vault-graph.js';
import { createUser, setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.20: GET /vaults/:id/graph for the graph view tab – notes with tags and creation time, attachments, links without a
 * note; nothing a read-locked note links to, embeds or is tagged with; only what the file tree shows.
 */

const none = () => false;

function setup(extra: string[] = []) {
  const db = new Database(':memory:');
  const notes: Record<string, string> = {
    'A.md': '[[B]] [[B]] [[A]] ![[bild.png]] [[Fehlt]] [[fehlt]] [[weg.png]] #Projekt #projekt #idee',
    'B.md': 'zurück zu [[A]] und [[Ordner/C]]',
    'Ordner/C.md': '[bericht](bericht.pdf)',
    'Tresor/Geheim.md': '[[A]] [[Geheimnis]] ![[bild.png]] #geheim',
    'Ohne Baum.md': '[[A]]',
  };
  const files = ['bild.png', 'bericht.pdf', 'lose.jpg', ...extra];
  const paths = [...Object.keys(notes), ...files];
  const ix = new Indexer(db, () => paths);
  for (const [p, c] of Object.entries(notes)) ix.index('v', p, c);
  // The tree: everything but "Ohne Baum.md" (indexed, but not a file of the tree any more).
  const tree = new Map<string, TreeEntry>();
  let t = 1000;
  for (const p of [...Object.keys(notes).filter((p) => p !== 'Ohne Baum.md'), ...files]) tree.set(p, { path: p, type: 'file', ctime: (t += 10), mtime: t, size: 1 });
  tree.set('Ordner', { path: 'Ordner', type: 'folder' });
  return { db, ix, tree };
}

describe('vaultGraph', () => {
  it('notes with tags and times, links between notes, attachments, links without a note', () => {
    const { db, ix, tree } = setup();
    const g = vaultGraph(db, ix, 'v', tree, none);
    expect(g.nodes.map((n) => n.path)).toEqual(['A.md', 'B.md', 'Ordner/C.md', 'Tresor/Geheim.md']);
    const a = g.nodes.find((n) => n.path === 'A.md')!;
    // Tags once each, ignoring case (first spelling).
    expect(a).toMatchObject({ title: 'A', tags: ['Projekt', 'idee'], ctime: tree.get('A.md')!.ctime });
    expect(g.nodes.find((n) => n.path === 'B.md')!.tags).toBeUndefined();
    // Note → note once per direction, no self link.
    expect(g.edges.sort()).toEqual([
      ['A.md', 'B.md'],
      ['B.md', 'A.md'],
      ['B.md', 'Ordner/C.md'],
      ['Tresor/Geheim.md', 'A.md'],
    ]);
    // Attachments: linked first, then the rest of the tree.
    expect(g.files.map((f) => f.path)).toEqual(['bericht.pdf', 'bild.png', 'lose.jpg']);
    expect(g.files[0]).toMatchObject({ title: 'bericht.pdf', ctime: tree.get('bericht.pdf')!.ctime });
    expect(g.fileEdges.sort()).toEqual([
      ['A.md', 'bild.png'],
      ['Ordner/C.md', 'bericht.pdf'],
      ['Tresor/Geheim.md', 'bild.png'],
    ]);
    // Ghosts: one per name ignoring case; a missing attachment is none.
    expect(g.ghosts).toEqual([
      { id: '\0ghost:fehlt', title: 'Fehlt', target: 'Fehlt' },
      { id: '\0ghost:geheimnis', title: 'Geheimnis', target: 'Geheimnis' },
    ]);
    expect(g.ghostEdges).toContainEqual(['A.md', '\0ghost:fehlt']);
    expect(g.ghostEdges.filter(([s]) => s === 'A.md')).toHaveLength(1);
    expect(g.truncated).toBe(false);
  });

  it('read-locked notes: a node without tags, links, embeds or ghosts; links to them stay', () => {
    const { db, ix, tree } = setup();
    const g = vaultGraph(db, ix, 'v', tree, (p) => p.startsWith('Tresor/'));
    const locked = g.nodes.find((n) => n.path === 'Tresor/Geheim.md')!;
    expect(locked).toEqual({ path: 'Tresor/Geheim.md', title: 'Geheim', ctime: tree.get('Tresor/Geheim.md')!.ctime, locked: true });
    for (const list of [g.edges, g.fileEdges, g.ghostEdges]) expect(list.some(([s]) => s === 'Tresor/Geheim.md')).toBe(false);
    expect(g.ghosts.map((x) => x.title)).toEqual(['Fehlt']);
    expect(JSON.stringify(g)).not.toContain('geheim"');
    // A locked attachment or note is still a node (the tree shows it), and links of visible notes to it are kept.
    const g2 = vaultGraph(db, ix, 'v', tree, (p) => p === 'B.md');
    expect(g2.edges).toContainEqual(['A.md', 'B.md']);
    expect(g2.edges.some(([s]) => s === 'B.md')).toBe(false);
  });

  it('only what the tree holds; very many attachments are cut (linked ones kept), with a flag', () => {
    const many = Array.from({ length: VAULT_GRAPH_MAX_FILES + 5 }, (_, i) => `Bilder/b${String(i).padStart(5, '0')}.png`);
    const { db, ix, tree } = setup(many);
    const g = vaultGraph(db, ix, 'v', tree, none);
    expect(g.nodes.some((n) => n.path === 'Ohne Baum.md')).toBe(false);
    expect(g.files).toHaveLength(VAULT_GRAPH_MAX_FILES);
    expect(g.files.slice(0, 2).map((f) => f.path)).toEqual(['bericht.pdf', 'bild.png']);
    expect(g.truncated).toBe(true);
  });
});

describe('route', () => {
  let server: TestServer;
  let admin: Client;
  let owner: Client;
  let viewer: Client;
  const PW = 'pw-123456';

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    owner = await createUser(admin, server, 'owner-g20');
    viewer = await createUser(admin, server, 'viewer-g20');
  });
  afterAll(() => server.close());

  it('members only; locked notes without tags and links until unlocked; attachments and ghosts', async () => {
    const users = (await admin.get('/admin/users')).body.users as { id: string; username: string }[];
    const v = (await owner.post('/vaults', { name: 'Graph 2.20' })).body.vault.id as string;
    await owner.put(`/vaults/${v}/members/${users.find((u) => u.username === 'viewer-g20')!.id}`, { role: 'viewer' });
    await owner.post(`/vaults/${v}/files`, { path: 'Tresor', type: 'folder' });
    for (const [path, content] of Object.entries({ 'A.md': '[[B]] ![[foto.png]] [[Neu]] #offen', 'B.md': '', 'Tresor/X.md': '[[A]] [[Verrat]] #geheim' })) {
      expect((await owner.post(`/vaults/${v}/files`, { path, type: 'file', content })).status).toBe(200);
    }
    expect((await owner.post(`/vaults/${v}/files`, { path: 'foto.png', type: 'file' })).status).toBe(200);
    const prot = await owner.post(`/vaults/${v}/protections`, { path: 'Tresor', password: PW, lockRead: true });
    expect(prot.status).toBe(200);
    const g = async (c: Client) => (await c.get(`/vaults/${v}/graph`)).body;
    await waitFor(async () => (await g(viewer)).edges?.length === 1, 10_000, 'graph indexed');
    const seen = await g(viewer);
    expect(seen.nodes.map((n: any) => n.path).sort()).toEqual(['A.md', 'B.md', 'Tresor/X.md']);
    expect(seen.nodes.find((n: any) => n.path === 'A.md').tags).toEqual(['offen']);
    expect(seen.nodes.find((n: any) => n.path === 'Tresor/X.md')).toMatchObject({ locked: true });
    expect(seen.nodes.find((n: any) => n.path === 'Tresor/X.md').tags).toBeUndefined();
    expect(seen.edges).toEqual([['A.md', 'B.md']]);
    expect(seen.files.map((f: any) => f.path)).toEqual(['foto.png']);
    expect(seen.fileEdges).toEqual([['A.md', 'foto.png']]);
    expect(seen.ghosts.map((x: any) => x.title)).toEqual(['Neu']);
    expect(JSON.stringify(seen)).not.toMatch(/Verrat|geheim/);
    // Unlocked in the owner's session: its links and tags too.
    expect((await owner.post(`/vaults/${v}/protections/${prot.body.protection.id}/unlock`, { password: PW })).status).toBe(200);
    const open = await g(owner);
    expect(open.nodes.find((n: any) => n.path === 'Tresor/X.md')).toMatchObject({ tags: ['geheim'] });
    expect(open.nodes.find((n: any) => n.path === 'Tresor/X.md').locked).toBeUndefined();
    expect(open.edges).toContainEqual(['Tresor/X.md', 'A.md']);
    expect(open.ghosts.map((x: any) => x.title).sort()).toEqual(['Neu', 'Verrat']);
    // The viewer's session stays locked.
    expect(JSON.stringify(await g(viewer))).not.toMatch(/Verrat|geheim/);
    const other = await createUser(admin, server, 'other-g20');
    expect((await other.get(`/vaults/${v}/graph`)).status).toBe(404);
  });
});
