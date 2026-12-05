import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Indexer } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { findMentions, linkAdjacency, localGraph, mentionEdits, mentionLink, mentionSnippet, mentionTerms, unlinkEdits, unlinkedMentions } from '../src/services/note-links.js';
import { createUser, setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.19 U-R: local graph of a note and its unlinked mentions (right panel), like Obsidian's local graph and the
 * "Unlinked mentions" of its backlinks pane. 2.20: the web app's local graph is the graph view tab, built from
 * GET /vaults/:id/graph (vault-graph-2200.test.ts); GET /vaults/:id/graph/local stays for API clients.
 */

const none = () => false;
const texts = (body: string, terms: string[]) => findMentions(body, terms).map((o) => o.text);

describe('findMentions', () => {
  it('whole words, any case and diacritics (like the search), aliases, the longest term first', () => {
    const body = 'Holzarten im Vergleich. holzarten! HOLZÄRTEN, Holzartenvergleich, Holzarten-Liste, Hartholzarten.\nDie Sorten Lärche';
    expect(texts(body, ['Holzarten'])).toEqual(['Holzarten', 'holzarten', 'HOLZÄRTEN', 'Holzarten']);
    expect(texts('Gartenhaus Projekt und Projekt Gartenhaus', ['Projekt Gartenhaus', 'Projekt'])).toEqual(['Projekt', 'Projekt Gartenhaus']);
    // Spaces in a title match any run of blanks, not a line break.
    expect(texts('Projekt  Gartenhaus / Projekt\nGartenhaus', ['Projekt Gartenhaus'])).toEqual(['Projekt  Gartenhaus']);
    expect(texts('C++ ist alt, C+++ nicht', ['C++'])).toEqual(['C++', 'C++']);
  });

  it('never inside links, embeds, code, comments, URLs, HTML tags or #tags', () => {
    const body = [
      '[[Holzarten]] und [[Andere|Holzarten]] und ![[Holzarten.png]]',
      '[Holzarten](Holzarten.md) und [x](Holzarten.md) und <https://x.de/Holzarten>',
      '`Holzarten` und %% Holzarten %% und https://example.com/Holzarten',
      '<span title="Holzarten">Holzarten</span> #Holzarten #projekt/Holzarten',
      '```',
      'Holzarten',
      '```',
      '[ref]: https://x.de/Holzarten',
    ].join('\n');
    expect(texts(body, ['Holzarten'])).toEqual(['Holzarten']);
    const o = findMentions(body, ['Holzarten'])[0];
    expect(body.slice(o.from - 1, o.to + 1)).toBe('>Holzarten<');
  });

  it('nor in HTML comments, block ids, e-mail addresses, domains or math (Prüfer U-R K-1)', () => {
    const body = [
      'A <!-- Holzarten --> B <!-- noch',
      'Holzarten -->',
      'Absatz mit Holzarten ^Holzarten',
      'post an holzarten@example.com oder www.holzarten.de und holzarten.de/liste',
      'Formel $Holzarten + 1$ und $$Holzarten$$',
      '$$',
      'Holzarten',
      '$$',
      'Preis 5 $ und Holzarten und 6 $.',
      'Ein Satz. Holzarten am Ende.',
    ].join('\n');
    expect(findMentions(body, ['Holzarten']).map((o) => body.slice(Math.max(0, o.from - 4), o.to + 4))).toEqual(['mit Holzarten ^Ho', 'und Holzarten und', 'tz. Holzarten am ']);
  });

  it('a title with a dot is no domain (Prüfer U-R N-1)', () => {
    expect(texts('Ich nutze Node.js gern.', ['Node.js'])).toEqual(['Node.js']);
    expect(texts('Mit vue.js und Next.js, siehe nodejs.org', ['Vue.js', 'Next.js'])).toEqual(['vue.js', 'Next.js']);
    expect(texts('Weiter zu Ziel.danach und ziel.danach.', ['Ziel.danach'])).toEqual(['Ziel.danach', 'ziel.danach']);
    // A domain that only contains the title stays masked.
    expect(texts('www.holzarten.de und holzarten.de', ['Holzarten'])).toEqual([]);
  });

  it('the masks stay linear (S-65)', () => {
    const body = 'a.'.repeat(100_000) + 'x'.repeat(100_000) + '@' + '<!--'.repeat(20_000) + ' ^'.repeat(50_000);
    const t0 = performance.now();
    findMentions(body, ['Holzarten']);
    expect(performance.now() - t0).toBeLessThan(5000);
  });


  it('linear on long input (no catastrophic patterns)', () => {
    const body = 'Holz '.repeat(200_000) + ' '.repeat(50_000) + '#'.repeat(50_000);
    const t0 = performance.now();
    expect(findMentions(body, ['Holzarten', 'Holz arten']).length).toBe(0);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  it('terms: title and aliases, distinct after folding, with a letter or digit', () => {
    expect(mentionTerms('Holzarten', ['holzarten', 'Hölzer', '  ', '---', 'x'.repeat(201), 'Holz  Arten'])).toEqual(['Holzarten', 'Hölzer', 'Holz Arten']);
  });
});

describe('mentionLink', () => {
  const o = { fromPath: 'Notizen/Quelle.md', allPaths: ['Holz/Holzarten.md', 'Notizen/Quelle.md'], linkFormat: 'shortest' as const, useWikilinks: true };
  it('[[Titel]] for the same text, [[Titel|Text]] otherwise; escaped pipe in tables', () => {
    expect(mentionLink('Holz/Holzarten.md', 'Holzarten', o)).toBe('[[Holzarten]]');
    expect(mentionLink('Holz/Holzarten.md', 'holzarten', o)).toBe('[[Holzarten|holzarten]]');
    expect(mentionLink('Holz/Holzarten.md', 'Hölzer', { ...o, table: true })).toBe('[[Holzarten\\|Hölzer]]');
  });
  it('the vault link format: path when the name is not unique, relative, absolute', () => {
    const two = { ...o, allPaths: [...o.allPaths, 'Alt/Holzarten.md'] };
    expect(mentionLink('Holz/Holzarten.md', 'Holzarten', two)).toBe('[[Holz/Holzarten|Holzarten]]');
    expect(mentionLink('Holz/Holzarten.md', 'Holzarten', { ...o, linkFormat: 'relative' })).toBe('[[../Holz/Holzarten|Holzarten]]');
    expect(mentionLink('Holz/Holzarten.md', 'Holzarten', { ...o, linkFormat: 'absolute' })).toBe('[[Holz/Holzarten|Holzarten]]');
  });
  it('Markdown links when the vault does not use wikilinks or the name cannot be one', () => {
    expect(mentionLink('Holz/Holzarten.md', 'holzarten', { ...o, useWikilinks: false })).toBe('[holzarten](Holzarten.md)');
    expect(mentionLink('Holz/Holz Arten.md', 'Holz Arten', { ...o, useWikilinks: false, linkFormat: 'relative' })).toBe('[Holz Arten](../Holz/Holz%20Arten.md)');
    expect(mentionLink('C# Grundlagen.md', 'c# Grundlagen', { ...o, allPaths: ['C# Grundlagen.md'] })).toBe('[c# Grundlagen](C%23%20Grundlagen.md)');
  });
});

describe('mentionEdits / unlinkEdits', () => {
  const link = (shown: string, table: boolean) => mentionLink('Holzarten.md', shown, { fromPath: 'Q.md', allPaths: ['Holzarten.md', 'Q.md'], linkFormat: 'shortest', useWikilinks: true, table });
  const apply = (text: string, edits: { from: number; to: number; insert: string }[]) => {
    for (const e of [...edits].sort((a, b) => b.from - a.from)) text = text.slice(0, e.from) + e.insert + text.slice(e.to);
    return text;
  };
  const text = '---\ntitle: Holzarten\n---\nHolzarten hier, holzarten da.\n| Holzarten | x |\n';

  it('all places, frontmatter left alone, table rows escaped; undo restores the text', () => {
    const r = mentionEdits(text, ['Holzarten'], 'all', link);
    const next = apply(text, r.edits);
    expect(next).toBe('---\ntitle: Holzarten\n---\n[[Holzarten]] hier, [[Holzarten|holzarten]] da.\n| [[Holzarten]] | x |\n');
    for (const d of r.done) expect(next.slice(d.at, d.at + d.link.length)).toBe(d.link);
    expect(apply(next, unlinkEdits(next, r.done))).toBe(text);
  });

  it('a picked place by number and text; moved text: the place with the same text', () => {
    const one = mentionEdits(text, ['Holzarten'], [{ nth: 1, text: 'holzarten' }], link);
    expect(apply(text, one.edits)).toContain('Holzarten hier, [[Holzarten|holzarten]] da.');
    // A new mention typed in front: number 1 now names "Neu"; the place with the text "holzarten" is linked.
    const moved = text.replace('Holzarten hier', 'Holzarten Neu, Holzarten hier');
    expect(apply(moved, mentionEdits(moved, ['Holzarten'], [{ nth: 1, text: 'holzarten' }], link).edits)).toContain('[[Holzarten|holzarten]] da.');
    expect(mentionEdits(text, ['Holzarten'], [{ nth: 0, text: 'Weg' }], link).edits).toEqual([]);
  });

  it('undo finds a link that moved (text typed in front) and leaves out links no longer there', () => {
    const r = mentionEdits(text, ['Holzarten'], 'all', link);
    const next = 'Neu davor. ' + apply(text, r.edits).replace('| [[Holzarten]] | x |', '| weg | x |');
    expect(apply(next, unlinkEdits(next, r.done))).toBe('Neu davor. ' + text.replace('| Holzarten | x |', '| weg | x |'));
  });
});

/* ------------------------------------------------------------------ */

function graphVault() {
  const db = new Database(':memory:');
  let paths: string[] = [];
  const ix = new Indexer(db, () => paths);
  const notes: Record<string, string> = {
    'A.md': '[[B]] [[C]] [[Fehlt]] #projekt',
    'B.md': '[[D]]',
    'C.md': 'kein Link',
    'D.md': '[[E]]',
    'E.md': '[[F]]',
    'F.md': '',
    'G.md': 'zeigt auf [[A]]',
    'Tresor/Geheim.md': '[[A]] [[Versteckt]] #geheim',
    'Versteckt.md': '',
    'Bild.md': '![[foto.png]]',
  };
  paths = [...Object.keys(notes)];
  for (const [p, c] of Object.entries(notes)) ix.index('v', p, c);
  return { db, ix, notes, setPaths: (p: string[]) => (paths = p) };
}

describe('localGraph', () => {
  const ids = (g: { nodes: { id: string }[] }) => g.nodes.map((n) => n.id).sort();

  it('depth 1–3, both directions; ghosts and tags on request', () => {
    const { db, ix } = graphVault();
    const g1 = localGraph(db, ix, 'v', 'A.md', { depth: 1, tags: false, ghosts: false }, none);
    expect(ids(g1)).toEqual(['A.md', 'B.md', 'C.md', 'G.md', 'Tresor/Geheim.md']);
    expect(g1.nodes.find((n) => n.id === 'A.md')!.depth).toBe(0);
    expect(g1.edges).toContainEqual(['G.md', 'A.md']);
    expect(g1.edges).toContainEqual(['A.md', 'B.md']);
    expect(ids(localGraph(db, ix, 'v', 'A.md', { depth: 2, tags: false, ghosts: false }, none))).toEqual(['A.md', 'B.md', 'C.md', 'D.md', 'G.md', 'Tresor/Geheim.md', 'Versteckt.md']);
    expect(ids(localGraph(db, ix, 'v', 'A.md', { depth: 3, tags: false, ghosts: false }, none))).toContain('E.md');
    const full = localGraph(db, ix, 'v', 'A.md', { depth: 1, tags: true, ghosts: true }, none);
    expect(full.nodes.find((n) => n.kind === 'ghost')).toMatchObject({ title: 'Fehlt', target: 'Fehlt', depth: 1 });
    expect(full.nodes.filter((n) => n.kind === 'tag').map((n) => n.title).sort()).toEqual(['#geheim', '#projekt']);
    // A missing attachment is no ghost note.
    expect(localGraph(db, ix, 'v', 'Bild.md', { depth: 1, tags: false, ghosts: true }, none).nodes).toHaveLength(1);
  });

  it('a read-locked note is a node, but its links and tags stay hidden and the walk does not go through it', () => {
    const { db, ix } = graphVault();
    const hidden = (p: string) => p.startsWith('Tresor/');
    const g = localGraph(db, ix, 'v', 'A.md', { depth: 2, tags: true, ghosts: true }, hidden);
    // Its link to A is not shown (that would reveal its content) – it is not in reach then.
    expect(ids(g)).not.toContain('Tresor/Geheim.md');
    expect(ids(g)).not.toContain('Versteckt.md');
    expect(g.nodes.map((n) => n.title)).not.toContain('#geheim');
    // As the note the graph is about: a locked node, only links from visible notes.
    const own = localGraph(db, ix, 'v', 'Tresor/Geheim.md', { depth: 2, tags: true, ghosts: true }, hidden);
    expect(own.nodes).toEqual([{ id: 'Tresor/Geheim.md', kind: 'note', title: 'Geheim', depth: 0, locked: true }]);
    expect(own.edges).toEqual([]);
    // Reached from a visible link: shown locked, nothing of its own.
    const v = localGraph(db, ix, 'v', 'Versteckt.md', { depth: 1, tags: true, ghosts: true }, hidden);
    expect(ids(v)).toEqual(['Versteckt.md']);
  });

  it('at most `max` notes, the closest first', () => {
    const { db, ix } = graphVault();
    const g = localGraph(db, ix, 'v', 'A.md', { depth: 3, tags: false, ghosts: false, max: 3 }, none);
    expect(g.truncated).toBe(true);
    expect(g.nodes).toHaveLength(3);
    expect(g.nodes.every((n) => n.depth <= 1)).toBe(true);
  });

  it('the cached links follow changes of the index and of the file list', () => {
    const { db, ix, setPaths, notes } = graphVault();
    const first = linkAdjacency(db, ix, 'v');
    expect(linkAdjacency(db, ix, 'v')).toBe(first);
    // One note changed: its links again (the same cache, brought up to date).
    ix.index('v', 'C.md', '[[F]]');
    ix.index('v', 'A.md', '[[B]] [[Fehlt]] #projekt');
    expect(linkAdjacency(db, ix, 'v')).toBe(first);
    expect([...first.in.get('C.md') ?? []]).toEqual([]);
    expect(ids(localGraph(db, ix, 'v', 'C.md', { depth: 1, tags: false, ghosts: false }, none))).toEqual(['C.md', 'F.md']);
    // The same as built from scratch.
    const fresh = linkAdjacency(new Database(':memory:'), new Indexer(db, () => Object.keys(notes)), 'v');
    expect(first).toEqual(fresh);
    // A folder removed: everything again.
    ix.removePrefix('v', 'Tresor');
    expect(linkAdjacency(db, ix, 'v').in.get('A.md')).toEqual(new Set(['G.md']));
    // "Fehlt" created: a note now, no ghost.
    setPaths([...Object.keys(notes), 'Fehlt.md']);
    ix.invalidate('v');
    const g = localGraph(db, ix, 'v', 'A.md', { depth: 1, tags: false, ghosts: true }, none);
    expect(g.nodes.find((n) => n.id === 'Fehlt.md')).toBeTruthy();
    expect(g.nodes.some((n) => n.kind === 'ghost')).toBe(false);
  });
});

describe('unlinkedMentions (index)', () => {
  function vault() {
    const db = new Database(':memory:');
    let paths: string[] = [];
    const ix = new Indexer(db, () => paths);
    const notes: Record<string, string> = {
      'Holz/Holzarten.md': '---\naliases: [Hölzer]\n---\nVergleich',
      'Einkauf.md': 'Schrauben je nach Holzarten wählen. Die HÖLZER sind teuer.',
      'Tagebuch.md': 'im Baumarkt nach holzarten gefragt\n\nnoch einmal Holzarten',
      'Verlinkt.md': 'Siehe [[Holzarten]], und Holzarten im Text',
      'Nur Link.md': '[Holzarten](Holz/Holzarten.md)',
      'Code.md': '`Holzarten` und [[Andere|Holzarten]]',
      'Tresor/Geheim.md': 'Holzarten',
      'Holzartenliste.md': 'Holzartenliste ist kein Treffer',
    };
    paths = Object.keys(notes);
    for (const [p, c] of Object.entries(notes)) ix.index('v', p, c);
    ix.index('w', 'Fremd.md', 'Holzarten im anderen Vault');
    return { db, ix };
  }

  it('notes mentioning title or alias as plain text, in title order with places; locked notes left out', () => {
    const { db, ix } = vault();
    const r = unlinkedMentions(db, ix, 'v', 'Holz/Holzarten.md', {}, (p) => p.startsWith('Tresor/'));
    expect(r.terms).toEqual(['Holzarten', 'Hölzer']);
    // A note that links once and mentions elsewhere is listed with that mention (like Obsidian, Prüfer U-R M-1).
    expect(r.notes.map((n) => n.path)).toEqual(['Einkauf.md', 'Tagebuch.md', 'Verlinkt.md']);
    expect(r.notes[2]).toMatchObject({ count: 1, places: [{ nth: 0, text: 'Holzarten' }] });
    expect(r.notes[2].places[0].snippet).toBe('Siehe [[Holzarten]], und <mark>Holzarten</mark> im Text');
    expect(r.notes[0]).toMatchObject({ count: 2, places: [{ nth: 0, text: 'Holzarten' }, { nth: 1, text: 'HÖLZER' }] });
    expect(r.notes[0].places[0].snippet).toBe('Schrauben je nach <mark>Holzarten</mark> wählen. Die HÖLZER sind teuer.');
    expect(r.notes[1].places.map((p) => p.text)).toEqual(['holzarten', 'Holzarten']);
    expect(r.next).toBeNull();
  });

  it('a long line: the snippet is cut around the mention', () => {
    const body = 'Wort '.repeat(60) + 'die Holzarten hier ' + 'Ende '.repeat(60);
    const snip = mentionSnippet(body, findMentions(body, ['Holzarten'])[0]);
    expect(snip.startsWith('…')).toBe(true);
    expect(snip.endsWith('…')).toBe(true);
    expect(snip.length).toBeLessThan(130);
    expect(snip).toContain('<mark>Holzarten</mark>');
  });

  it('pages: `limit` notes, `next` goes on', () => {
    const { db, ix } = vault();
    const a = unlinkedMentions(db, ix, 'v', 'Holz/Holzarten.md', { limit: 1 }, none);
    expect(a.notes.map((n) => n.path)).toEqual(['Einkauf.md']);
    const b = unlinkedMentions(db, ix, 'v', 'Holz/Holzarten.md', { offset: a.next!, limit: 1 }, none);
    // Title order: "Geheim" before "Tagebuch".
    expect(b.notes.map((n) => n.path)).toEqual(['Tresor/Geheim.md']);
    const c = unlinkedMentions(db, ix, 'v', 'Holz/Holzarten.md', { offset: b.next ?? 99, limit: 1 }, none);
    expect(c.notes.map((n) => n.path)).toEqual(['Tagebuch.md']);
  });

  it('aliases of a read-locked note are not used', () => {
    const { db, ix } = vault();
    const r = unlinkedMentions(db, ix, 'v', 'Holz/Holzarten.md', {}, (p) => p === 'Holz/Holzarten.md');
    expect(r.terms).toEqual(['Holzarten']);
    expect(r.notes[0].count).toBe(1);
  });
});

/* ------------------------------------------------------------------ */
/* Measurement: 10 000 notes                                           */
/* ------------------------------------------------------------------ */

describe('10 000 notes', () => {
  const db = new Database(':memory:');
  let paths: string[] = [];
  const ix = new Indexer(db, () => paths);
  const WORDS = 'lorem ipsum dolor sit amet Haus Garten Projekt Notiz Wissen Arbeit Reise Buch Idee Termin Holz Dach Zaun'.split(' ');
  beforeAll(() => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    db.transaction(() => {
      for (let i = 0; i < 10_000; i++) {
        const p = `Ordner ${i % 20}/Notiz ${i}.md`;
        paths.push(p);
        let body = '';
        for (let k = 0; k < 150; k++) body += WORDS[Math.floor(rnd() * WORDS.length)] + (k % 20 ? ' ' : '\n');
        // ~5 links per note; every 7th note mentions "Gartenhaus" (the note looked for), every 50th links it.
        for (let k = 0; k < 5; k++) body += ` [[Notiz ${Math.floor(rnd() * 10_000)}]]`;
        if (i % 7 === 0) body += '\nDas Gartenhaus steht hinten.';
        if (i % 50 === 0) body += '\n[[Gartenhaus]]';
        ix.index('v', p, body);
      }
      paths.push('Gartenhaus.md');
      ix.index('v', 'Gartenhaus.md', '[[Notiz 1]] [[Notiz 2]]');
    });
  }, 180_000);

  it('unlinked mentions: one page reads its notes only; local graph from cached links', { timeout: 120_000 }, () => {
    const reads: string[] = [];
    const orig = db.get.bind(db) as (sql: string, ...p: unknown[]) => unknown;
    (db as any).get = (sql: string, ...p: unknown[]) => (reads.push(sql), orig(sql, ...p));
    try {
      let t0 = performance.now();
      const first = unlinkedMentions(db, ix, 'v', 'Gartenhaus.md', {}, none);
      const tMentionsCold = performance.now() - t0;
      t0 = performance.now();
      const again = unlinkedMentions(db, ix, 'v', 'Gartenhaus.md', {}, none);
      const tMentions = performance.now() - t0;
      // The index finds every 7th note (mention) and every 50th (link text); the texts decide.
      expect(first.candidates).toBe(Math.ceil(10_000 / 7) + Math.ceil(10_000 / 50) - Math.ceil(10_000 / 350));
      expect(first.notes).toHaveLength(30);
      expect(again.notes).toEqual(first.notes);
      // Bodies read: the page only – plus the candidates without a plain mention (the link alone) on the way – not
      // every one of the 1 600 candidates (two runs).
      expect(reads.filter((q) => q.includes('SELECT body FROM note_fts')).length).toBeLessThanOrEqual(2 * 40);
      t0 = performance.now();
      const g3 = localGraph(db, ix, 'v', 'Gartenhaus.md', { depth: 3, tags: true, ghosts: true }, none);
      const tGraph3 = performance.now() - t0;
      t0 = performance.now();
      const g1 = localGraph(db, ix, 'v', 'Ordner 5/Notiz 5.md', { depth: 1, tags: false, ghosts: true }, none);
      const tGraph1 = performance.now() - t0;
      // One note edited (typing): the cached links are brought up to date, not built again.
      ix.index('v', 'Ordner 3/Notiz 3.md', 'neu [[Gartenhaus]] [[Notiz 9]]');
      t0 = performance.now();
      const g1b = localGraph(db, ix, 'v', 'Gartenhaus.md', { depth: 1, tags: false, ghosts: true }, none);
      const tAfterEdit = performance.now() - t0;
      expect(g1b.nodes.map((n) => n.id)).toContain('Ordner 3/Notiz 3.md');
      expect(g3.truncated).toBe(true);
      expect(g3.nodes.filter((n) => n.kind === 'note')).toHaveLength(300);
      expect(g1.nodes.length).toBeGreaterThan(3);
      console.log(
        `[2.19 U-R] 10 000 notes: mentions ${tMentionsCold.toFixed(0)} ms (first), ${tMentions.toFixed(0)} ms (again); ` +
          `local graph depth 3 ${tGraph3.toFixed(0)} ms (building the link cache), depth 1 ${tGraph1.toFixed(1)} ms, after an edit ${tAfterEdit.toFixed(1)} ms`,
      );
      // Generous bounds (parallel load); the counted reads above are the real check.
      expect(tMentions).toBeLessThan(3000);
      expect(tGraph1).toBeLessThan(1000);
      expect(tAfterEdit).toBeLessThan(1000);
    } finally {
      (db as any).get = orig;
    }
  });
});

/* ------------------------------------------------------------------ */
/* Routes                                                              */
/* ------------------------------------------------------------------ */

describe('routes', () => {
  let server: TestServer;
  let admin: Client;
  let owner: Client;
  let viewer: Client;
  let ids: Record<string, string>;
  const PW = 'pw-123456';
  const P = encodeURIComponent;

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    owner = await createUser(admin, server, 'owner-ur');
    viewer = await createUser(admin, server, 'viewer-ur');
    ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
  });
  afterAll(() => server.close());

  async function vaultWith(name: string, files: Record<string, string>) {
    const v = (await owner.post('/vaults', { name })).body.vault.id as string;
    await owner.put(`/vaults/${v}/members/${ids['viewer-ur']}`, { role: 'viewer' });
    for (const [path, content] of Object.entries(files)) {
      const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
      if (dir) await owner.post(`/vaults/${v}/files`, { path: dir, type: 'folder' });
      expect((await owner.post(`/vaults/${v}/files`, { path, type: 'file', content })).status).toBe(200);
    }
    return v;
  }
  const content = async (v: string, p: string) => (await owner.get(`/vaults/${v}/content?path=${P(p)}`)).body.content as string;

  it('mentions, link one place and all, undo – through the live document; viewers may only read', async () => {
    const v = await vaultWith('Erwähnungen', {
      'Holzarten.md': 'Vergleich',
      'Einkauf.md': 'Holzarten wählen, holzarten kaufen',
      'Tagebuch.md': '| Holzarten | gut |\n|---|---|\n',
    });
    const m = async (c: Client) => (await c.get(`/vaults/${v}/mentions?path=Holzarten.md`)).body;
    await waitFor(async () => (await m(viewer)).notes?.length === 2, 10_000, 'mentions indexed');
    const r = await m(viewer);
    expect(r.notes.map((n: any) => n.path)).toEqual(['Einkauf.md', 'Tagebuch.md']);

    // Viewers: no writing.
    expect((await viewer.post(`/vaults/${v}/mentions/link`, { path: 'Holzarten.md', items: [{ source: 'Einkauf.md' }] })).status).toBe(403);

    const one = await owner.post(`/vaults/${v}/mentions/link`, { path: 'Holzarten.md', items: [{ source: 'Einkauf.md', places: [{ nth: 1, text: 'holzarten' }] }] });
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ linked: 1, failed: [] });
    expect(await content(v, 'Einkauf.md')).toBe('Holzarten wählen, [[Holzarten|holzarten]] kaufen');

    const all = await owner.post(`/vaults/${v}/mentions/link`, { path: 'Holzarten.md', items: [{ source: 'Einkauf.md' }, { source: 'Tagebuch.md' }] });
    expect(all.body.linked).toBe(2);
    expect(await content(v, 'Einkauf.md')).toBe('[[Holzarten]] wählen, [[Holzarten|holzarten]] kaufen');
    expect(await content(v, 'Tagebuch.md')).toBe('| [[Holzarten]] | gut |\n|---|---|\n');
    // Linked: no longer an unlinked mention (the note links it now).
    await waitFor(async () => (await m(owner)).notes?.length === 0, 10_000, 'mentions gone');

    const undo = await owner.post(`/vaults/${v}/mentions/unlink`, { changes: all.body.changes });
    expect(undo.body).toMatchObject({ reverted: 2, failed: [] });
    expect(await content(v, 'Einkauf.md')).toBe('Holzarten wählen, [[Holzarten|holzarten]] kaufen');
    expect(await content(v, 'Tagebuch.md')).toBe('| Holzarten | gut |\n|---|---|\n');
    expect((await viewer.post(`/vaults/${v}/mentions/unlink`, { changes: all.body.changes })).status).toBe(403);
  });

  it('Markdown links when the vault does not use wikilinks', async () => {
    const v = await vaultWith('Erwähnungen MD', { 'Ordner/Holz Arten.md': '', 'Q.md': 'über holz arten' });
    expect((await owner.put(`/vaults/${v}/settings`, { files: { useWikilinks: false } })).status).toBeLessThan(300);
    const r = await owner.post(`/vaults/${v}/mentions/link`, { path: 'Ordner/Holz Arten.md', items: [{ source: 'Q.md' }] });
    expect(r.body.linked).toBe(1);
    expect(await content(v, 'Q.md')).toBe('über [holz arten](Holz%20Arten.md)');
  });

  it('protection: read-locked sources are not listed, write-locked ones are not linked', async () => {
    const v = await vaultWith('Erwähnungen Schutz', { 'Holzarten.md': '', 'Tresor/Geheim.md': 'Holzarten', 'Offen.md': 'Holzarten' });
    const prot = await owner.post(`/vaults/${v}/protections`, { path: 'Tresor', password: PW, lockRead: true });
    expect(prot.status).toBe(200);
    await waitFor(async () => (await viewer.get(`/vaults/${v}/mentions?path=Holzarten.md`)).body.notes?.length === 1, 10_000, 'indexed');
    expect((await viewer.get(`/vaults/${v}/mentions?path=Holzarten.md`)).body.notes.map((n: any) => n.path)).toEqual(['Offen.md']);
    const r = await owner.post(`/vaults/${v}/mentions/link`, { path: 'Holzarten.md', items: [{ source: 'Tresor/Geheim.md' }, { source: 'Offen.md' }] });
    expect(r.body.linked).toBe(1);
    expect(r.body.failed.map((f: any) => f.source)).toEqual(['Tresor/Geheim.md']);
    await owner.post(`/vaults/${v}/protections/${prot.body.protection.id}/unlock`, { password: PW });
    expect(await content(v, 'Tresor/Geheim.md')).toBe('Holzarten');
  });

  it('local graph route: depth, ghosts, tags, locked notes; non-members 404', async () => {
    const v = await vaultWith('Lokaler Graph', { 'A.md': '[[B]] [[Neu]] #tag', 'B.md': '[[C]]', 'C.md': '', 'Tresor/X.md': '[[A]]' });
    await owner.post(`/vaults/${v}/protections`, { path: 'Tresor', password: PW, lockRead: true });
    const g = async (q: string) => (await viewer.get(`/vaults/${v}/graph/local?path=A.md&${q}`)).body;
    await waitFor(async () => (await g('depth=2&ghosts=0')).nodes?.length === 3, 10_000, 'graph indexed');
    expect((await g('depth=2&ghosts=0')).nodes.map((n: any) => n.id).sort()).toEqual(['A.md', 'B.md', 'C.md']);
    const full = await g('depth=1&tags=1');
    expect(full.nodes.map((n: any) => n.title).sort()).toEqual(['#tag', 'A', 'B', 'Neu']);
    expect((await viewer.get(`/vaults/${v}/graph/local?path=Tresor/X.md`)).body.nodes).toEqual([{ id: 'Tresor/X.md', kind: 'note', title: 'X', depth: 0, locked: true }]);
    expect((await viewer.get(`/vaults/${v}/graph/local?path=bild.png`)).status).toBe(400);
    // A note that does not exist (Prüfer U-R K-6).
    expect((await viewer.get(`/vaults/${v}/graph/local?path=Gibt%20es%20nicht.md`)).status).toBe(404);
    expect((await viewer.get(`/vaults/${v}/mentions?path=Gibt%20es%20nicht.md`)).status).toBe(404);
    const other = await createUser(admin, server, 'other-ur');
    expect((await other.get(`/vaults/${v}/graph/local?path=A.md`)).status).toBe(404);
    expect((await other.get(`/vaults/${v}/mentions?path=A.md`)).status).toBe(404);
  });

  it('saving a note keeps the cached links – only that note is read again; a new file rebuilds them (Prüfer U-R M-2)', async () => {
    const v = await vaultWith('Link-Cache', { 'A.md': '[[B]]', 'B.md': '', 'C.md': '' });
    const g = async () => (await owner.get(`/vaults/${v}/graph/local?path=A.md&ghosts=0`)).body;
    await waitFor(async () => (await g()).nodes?.length === 2, 10_000, 'graph indexed');
    const ix = server.services.indexer;
    const orig = ix.links.bind(ix);
    let calls = 0;
    ix.links = (id: string) => (calls++, orig(id));
    try {
      // Saved through the live document: stored on disk, tree entry updated, note indexed again.
      expect((await owner.put(`/vaults/${v}/content?path=A.md`, { content: '[[B]] [[C]]' })).status).toBe(200);
      await waitFor(async () => (await g()).nodes?.length === 3, 10_000, 'edit indexed');
      expect(calls).toBe(0);
      // Another file: the link resolver changes, the links are resolved anew.
      await owner.post(`/vaults/${v}/files`, { path: 'D.md', type: 'file', content: '' });
      await g();
      expect(calls).toBe(1);
    } finally {
      ix.links = orig;
    }
  });
});
