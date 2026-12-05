import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BACKLINKS_WITH_PLACES, Indexer, linkPlaces } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** Paket QE (2.18.2, Welle 3): backlinks with their places (Q-73), search operators (Q-74). */

let server: TestServer;
let alice: Client;
let vaultId: string;

const write = (p: string, content: string) => alice.put(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { content });
const search = async (q: string) => ((await alice.get(`/vaults/${vaultId}/search?q=${encodeURIComponent(q)}`)).body.hits as { path: string; snippet: string; matches?: unknown[] }[]);
const paths = async (q: string) => (await search(q)).map((h) => h.path).sort();
type Backlink = { path: string; count: number; places?: { snippet: string }[] };
const backlinks = async (p: string) => (await alice.get(`/vaults/${vaultId}/links?path=${encodeURIComponent(p)}`)).body.backlinks as Backlink[];

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  const admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  vaultId = (await alice.post('/vaults', { name: 'QE' })).body.vault.id;
  await write('Projekte/Apfel Plan.md', '# Plan\nDer Apfel wächst. Birne auch.\n');
  await write('Projekte/Birnen.md', 'Nur Birne hier.\n');
  await write('Archiv/Apfel alt.md', 'Ein alter Apfel.\n');
  await write('Tagebuch/2026-10-20.md', 'Heute Apfel und Kuchen gegessen.\n');
  await write('Ziel.md', '# Ziel\n');
  await write('Quelle.md', '---\nverweis: "[[Ziel]]"\n---\nErste Zeile ohne.\nHier steht [[Ziel]] und <b> sowie [anders](Ziel.md).\n\n```\n[[Ziel]] im Code\n```\nNoch einmal ![[Ziel]].\n');
  await write('Nur-Eigenschaft.md', '---\nverweis: "[[Ziel]]"\n---\nKein Link im Text.\n');
  await waitFor(async () => (await paths('apfel')).length === 3 && (await backlinks('Ziel.md')).length === 2, 5000, 'indexed');
});
afterAll(() => server.close());

describe('Q-74: search operators path:, file: and -word (on the server)', () => {
  it('path: narrows to notes whose path contains the value (case and diacritics do not matter)', async () => {
    expect(await paths('apfel path:projekte')).toEqual(['Projekte/Apfel Plan.md']);
    expect(await paths('apfel path:"PROJEKTE/"')).toEqual(['Projekte/Apfel Plan.md']);
    expect(await paths('apfel path:nirgends')).toEqual([]);
  });
  it('file: looks at the file name only', async () => {
    expect(await paths('apfel file:alt')).toEqual(['Archiv/Apfel alt.md']);
    // "Projekte" is in the path, not in the name.
    expect(await paths('birne file:projekte')).toEqual([]);
  });
  it('-word leaves notes out that contain it (title or text), also phrases', async () => {
    expect(await paths('apfel -birne')).toEqual(['Archiv/Apfel alt.md', 'Tagebuch/2026-10-20.md']);
    expect(await paths('apfel -kuch')).toEqual(['Archiv/Apfel alt.md', 'Projekte/Apfel Plan.md']);
    expect(await paths('apfel -"alter apfel"')).toEqual(['Projekte/Apfel Plan.md', 'Tagebuch/2026-10-20.md']);
  });
  it('operators alone list the matching notes, without places', async () => {
    expect(await paths('path:projekte')).toEqual(['Projekte/Apfel Plan.md', 'Projekte/Birnen.md']);
    expect(await paths('path:projekte -apfel')).toEqual(['Projekte/Birnen.md']);
    const hits = await search('file:birnen');
    expect(hits.map((h) => [h.path, h.snippet, h.matches])).toEqual([['Projekte/Birnen.md', '', undefined]]);
  });
  it('the places only count the text, not the operators', async () => {
    const [hit] = await search('apfel path:archiv');
    expect(hit.snippet).toBe('Ein alter <mark>Apfel</mark>.');
  });
  it('read-locked notes stay out of operator results', async () => {
    expect((await alice.post(`/vaults/${vaultId}/protections`, { path: 'Archiv', password: 'pw-123456', lockRead: true })).status).toBe(200);
    expect(await paths('path:archiv')).toEqual([]);
    expect(await paths('apfel')).toEqual(['Projekte/Apfel Plan.md', 'Tagebuch/2026-10-20.md']);
  });
});

describe('Q-73: backlinks with the places of the links', () => {
  it('lists every line with the link, the link marked, code left out; links only in properties without places', async () => {
    const list = await backlinks('Ziel.md');
    const q = list.find((b) => b.path === 'Quelle.md')!;
    expect(q.places).toEqual([
      { snippet: 'Hier steht <mark>[[Ziel]]</mark> und &lt;b&gt; sowie <mark>[anders](Ziel.md)</mark>.' },
      { snippet: 'Noch einmal <mark>![[Ziel]]</mark>.' },
    ]);
    const p = list.find((b) => b.path === 'Nur-Eigenschaft.md')!;
    expect(p.count).toBe(1);
    expect(p.places).toBeUndefined();
  });
  it('read-locked sources are not listed (no place of their text)', async () => {
    await write('Geheim/Notiz.md', 'Geheimer Satz mit [[Ziel]].\n');
    await waitFor(async () => (await backlinks('Ziel.md')).length === 3, 5000, 'indexed');
    expect((await alice.post(`/vaults/${vaultId}/protections`, { path: 'Geheim', password: 'pw-123456', lockRead: true })).status).toBe(200);
    const list = await backlinks('Ziel.md');
    expect(list.map((b) => b.path).sort()).toEqual(['Nur-Eigenschaft.md', 'Quelle.md']);
    expect(JSON.stringify(list)).not.toContain('Geheimer');
  });
  it('cuts long lines around the link and marks only links to the note', () => {
    const line = 'wort '.repeat(60) + '[[Ziel|Alias]] ' + 'ende '.repeat(60) + '[[Anders]]';
    const [place] = linkPlaces(line, (t) => t === 'Ziel');
    expect(place.snippet.startsWith('…')).toBe(true);
    expect(place.snippet.endsWith('…')).toBe(true);
    expect(place.snippet).toContain('<mark>[[Ziel|Alias]]</mark>');
    expect(place.snippet).not.toContain('Anders');
    expect(place.snippet.length).toBeLessThan(220);
    expect(linkPlaces('[[Anders]]\n`[[Ziel]]`', (t) => t === 'Ziel')).toEqual([]);
  });
});

describe('Prüfer QE: operators -path:/-file:, cheap operator-only queries, backlinks capped', () => {
  it('-path: and -file: leave notes out by path', async () => {
    expect(await paths('apfel -path:tagebuch')).toEqual(['Projekte/Apfel Plan.md']);
    expect(await paths('apfel -file:plan')).toEqual(['Tagebuch/2026-10-20.md']);
    expect(await paths('path:projekte -file:birnen')).toEqual(['Projekte/Apfel Plan.md']);
  });

  it('a query of operators only reads no note texts and stays fast on a large vault', () => {
    const db = new Database(':memory:');
    const files: string[] = [];
    const indexer = new Indexer(db, () => files);
    const filler = 'Wort '.repeat(1500);
    db.transaction(() => {
      for (let i = 0; i < 1500; i++) {
        const p = `Ordner${i % 10}/Notiz ${i}.md`;
        files.push(p);
        indexer.index('v', p, `${i % 3 === 0 ? 'Geheimwort ' : ''}${filler}`);
      }
    });
    const sql: string[] = [];
    const all = db.all.bind(db);
    db.all = ((q: string, ...args: unknown[]) => {
      sql.push(q);
      return all(q, ...(args as []));
    }) as typeof db.all;
    const t0 = performance.now();
    const hits = indexer.search('v', '-geheimwort', 50);
    const scoped = indexer.search('v', 'path:ordner3 -geheimwort', 50);
    const ms = performance.now() - t0;
    expect(hits).toHaveLength(50);
    expect(hits.every((h) => h.snippet === '' && !h.matches)).toBe(true);
    // Every hit really lacks the word (i % 3 !== 0), in path order.
    for (const h of [...hits, ...scoped]) expect(Number(/Notiz (\d+)/.exec(h.path)![1]) % 3).not.toBe(0);
    expect(hits.map((h) => h.path)).toEqual([...hits.map((h) => h.path)].sort());
    expect(scoped.every((h) => h.path.startsWith('Ordner3/'))).toBe(true);
    // No note text was read: only paths and rowids.
    expect(sql.some((q) => /\bbody\b/.test(q))).toBe(false);
    expect(ms).toBeLessThan(300);
  });

  it('places only for the first 50 backlink sources', () => {
    const db = new Database(':memory:');
    const files = ['Ziel.md', ...Array.from({ length: 60 }, (_, i) => `Q${String(i).padStart(2, '0')}.md`)];
    const indexer = new Indexer(db, () => files);
    indexer.index('v', 'Ziel.md', '# Ziel');
    for (const p of files.slice(1)) indexer.index('v', p, `Siehe [[Ziel]].`);
    const list = indexer.backlinks('v', 'Ziel.md');
    expect(list).toHaveLength(60);
    expect(list.filter((b) => b.places).length).toBe(BACKLINKS_WITH_PLACES);
    expect(list[0].places).toEqual([{ snippet: 'Siehe <mark>[[Ziel]]</mark>.' }]);
    expect(list[59].places).toBeUndefined();
  });
});

describe('Prüfer QE (S-65 Rest): Markdown links as Obsidian writes them', () => {
  it('targets with parentheses and the link around an image are backlinks, and renaming rewrites them', async () => {
    await write('Notiz (2).md', '# Zwei\n');
    await write('Klammern.md', 'Erst [n](Notiz%20(2).md) dann [![img](bild.png)](Notiz%20(2).md).\n');
    await waitFor(async () => (await backlinks('Notiz (2).md')).length === 1, 5000, 'indexed');
    const [b] = await backlinks('Notiz (2).md');
    expect(b).toMatchObject({ path: 'Klammern.md', count: 2 });
    expect(b.places).toEqual([{ snippet: 'Erst <mark>[n](Notiz%20(2).md)</mark> dann <mark>[![img](bild.png)](Notiz%20(2).md)</mark>.' }]);
    expect((await alice.patch(`/vaults/${vaultId}/files`, { from: 'Notiz (2).md', to: 'Notiz 3.md' })).status).toBe(200);
    const read = async () => (await alice.get(`/vaults/${vaultId}/content?path=Klammern.md`)).body.content as string;
    await waitFor(async () => (await read()).includes('Notiz%203'), 5000, 'links rewritten');
    expect(await read()).toBe('Erst [n](Notiz%203.md) dann [![img](bild.png)](Notiz%203.md).\n');
  });
});

describe('QE′: backlink places of links over a line break or with code in their text', () => {
  it('each link is marked on the line it starts on; links in code or comments are none', () => {
    const is = (t: string) => t === 'Ziel.md';
    expect(linkPlaces('Vorher [a](\nZiel.md) nachher', is)).toEqual([{ snippet: 'Vorher <mark>[a](</mark>' }]);
    expect(linkPlaces('[`code`](Ziel.md "a`b`c")', is)).toEqual([{ snippet: '<mark>[`code`](Ziel.md &quot;a`b`c&quot;)</mark>' }]);
    // Links in %% comments count like in Obsidian (Q-175, links-2183.test.ts); code hides them.
    expect(linkPlaces('`[a](Ziel.md)` %% [b](Ziel.md) %%\n```\n[c](Ziel.md)\n```', is)).toEqual([{ snippet: '`[a](Ziel.md)` %% <mark>[b](Ziel.md)</mark> %%' }]);
  });
});
