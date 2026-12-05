import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { findOccurrences, ftsQuery, MAX_ALTERNATIVES, MAX_GROUP_DEPTH, parseSearchClauses, searchUnits } from '@vault/shared';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * Q1-08 (2.25, E5): the vault search knows `tag:` together with words, several tags, `-tag:`, `OR` between terms and
 * groups in parentheses – like Obsidian. Path operators, phrases and exclusions stay as they were.
 */
describe('search syntax: parsing (Q1-08)', () => {
  const short = (q: string) => parseSearchClauses(q).map((c) => ({ text: c.text, ...(c.tags.length ? { tags: c.tags } : {}), ...(c.notTags.length ? { notTags: c.notTags } : {}), ...(c.path.length ? { path: c.path } : {}), ...(c.exclude.length ? { exclude: c.exclude } : {}) }));

  it('tag: next to words, several tags, -tag:, # and quotes', () => {
    expect(short('tag:#projekt garten')).toEqual([{ text: 'garten', tags: ['projekt'] }]);
    expect(short('TAG:a tag:"b/c" -tag:#alt wort')).toEqual([{ text: 'wort', tags: ['a', 'b/c'], notTags: ['alt'] }]);
    expect(short('tag:')).toEqual([]);
  });

  it('OR separates alternatives, the space binds stronger; parentheses group', () => {
    expect(short('apfel OR birne')).toEqual([{ text: 'apfel' }, { text: 'birne' }]);
    expect(short('a b OR c')).toEqual([{ text: 'a b' }, { text: 'c' }]);
    expect(short('garten (apfel OR birne)')).toEqual([{ text: 'garten apfel' }, { text: 'garten birne' }]);
    expect(short('(tag:a OR tag:b) -alt')).toEqual([{ text: '', tags: ['a'], exclude: ['alt'] }, { text: '', tags: ['b'], exclude: ['alt'] }]);
    expect(short('path:Projekte (x OR "y z")')).toEqual([{ text: 'x', path: ['Projekte'] }, { text: '"y z"', path: ['Projekte'] }]);
    // Lower-case "or", OR inside quotes and empty sides are no alternatives.
    expect(short('apfel or birne')).toEqual([{ text: 'apfel or birne' }]);
    expect(short('"apfel OR birne"')).toEqual([{ text: '"apfel OR birne"' }]);
    expect(short('OR apfel OR')).toEqual([{ text: 'apfel' }]);
    // Unbalanced parentheses are tolerated; a word may end with ")" outside a group.
    expect(short('(apfel OR birne')).toEqual([{ text: 'apfel' }, { text: 'birne' }]);
    expect(short('f(x) apfel)')).toEqual([{ text: 'f(x) apfel)' }]);
  });

  it('multiplied-out groups are bounded', () => {
    const q = '(a OR b) (c OR d) (e OR f) (g OR h)';
    expect(parseSearchClauses(q).length).toBe(MAX_ALTERNATIVES);
    expect(parseSearchClauses(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' OR ')).length).toBe(MAX_ALTERNATIVES);
  });

  it('the index query and the places ignore tag:, OR and parentheses', () => {
    expect(ftsQuery('tag:x garten')).toBe('"garten"*');
    expect(searchUnits('apfel OR (birne tag:x)')).toEqual({ phrases: [], words: ['apfel', 'birne'] });
    const text = 'Ein Apfel und eine Birne im Garten.';
    expect(findOccurrences(text, 'apfel OR birne').map((o) => text.slice(o.from, o.to))).toEqual(['Apfel', 'Birne']);
    expect(findOccurrences(text, 'tag:obst garten').map((o) => text.slice(o.from, o.to))).toEqual(['Garten']);
    // Within one alternative several words still count where they stand together.
    expect(findOccurrences('eine birne im garten, birne', 'birne im OR xyz').map((o) => o.from)).toEqual([5]);
  });
});

describe('search syntax: bounds (R3-EV01, Gegenprüfung Welle 1)', () => {
  it('deep parentheses do not overflow the stack, deeper groups are ignored', () => {
    // 5 000 "(" overflowed the recursive parser (RangeError: 500 on the server, an exception in the client).
    expect(() => parseSearchClauses('('.repeat(15_000) + 'a')).not.toThrow();
    expect(parseSearchClauses('('.repeat(15_000) + 'a').map((c) => c.text)).toEqual(['a']);
    expect(() => findOccurrences('a b', '('.repeat(15_000) + 'a OR b' + ')'.repeat(15_000))).not.toThrow();
    // Within the bound groups work as before; the ignored ones close without closing an outer group.
    const deep = '('.repeat(MAX_GROUP_DEPTH + 3) + 'x OR y' + ')'.repeat(MAX_GROUP_DEPTH + 3) + ' z';
    expect(parseSearchClauses(deep).map((c) => c.text)).toEqual(['x z', 'y z']);
    expect(parseSearchClauses('(a OR (b c)) d').map((c) => c.text)).toEqual(['a d', 'b c d']);
  });

  it('a very long query is cut to a bounded number of terms (cheap to parse per hit)', () => {
    const q = '(a OR b OR c OR d OR e OR f OR g OR h) ' + 'tag:x '.repeat(2600);
    const t = performance.now();
    for (let i = 0; i < 20; i++) parseSearchClauses(q);
    // Was ~55 ms per parse (and once more per hit for its places); now well below 1 ms.
    expect((performance.now() - t) / 20).toBeLessThan(10);
    expect(parseSearchClauses(q).length).toBe(MAX_ALTERNATIVES);
  });
});

describe('search syntax: vault search (Q1-08)', () => {
  let srv: TestServer;
  let admin: Client;
  let vid = '';
  let other = '';
  const search = async (q: string, id = vid) => (await admin.get(`/vaults/${id}/search?q=${encodeURIComponent(q)}`)).body as { hits: { path: string; matches?: unknown[]; snippet: string }[] };
  const paths = async (q: string, id = vid) => (await search(q, id)).hits.map((h) => h.path).sort();

  beforeAll(async () => {
    srv = await startServer();
    admin = await setupAdmin(srv);
    vid = (await admin.post('/vaults', { name: 'Syntax' })).body.vault.id;
    other = (await admin.post('/vaults', { name: 'Nachbar' })).body.vault.id;
    const notes: Record<string, string> = {
      'P1.md': '---\ntags: [Projekt]\n---\nDer Garten braucht Wasser.',
      'P2.md': 'Ein #projekt über den Apfel. #dringend',
      'P3.md': 'Unterprojekt #projekt/alt im Garten',
      'G1.md': 'Nur Garten, kein Tag.',
      'B1.md': 'Birne ohne Tag #obst',
      'Archiv/P4.md': '#projekt Garten im Archiv',
      'Tresor/P5.md': '#projekt Garten geheim',
    };
    await admin.post(`/vaults/${vid}/files`, { path: 'Tresor/.keep.md', type: 'file', content: 'x' });
    for (const [path, content] of Object.entries(notes)) await admin.post(`/vaults/${vid}/files`, { path, type: 'file', content });
    // More tagged notes than text hits per page (the tag pane lists all of them).
    for (let i = 0; i < 60; i++) await admin.post(`/vaults/${vid}/files`, { path: `Viele/V${i}.md`, type: 'file', content: `#masse Notiz ${i}` });
    await admin.post(`/vaults/${other}/files`, { path: 'N1.md', type: 'file', content: '#projekt Garten nebenan' });
    expect((await admin.post(`/vaults/${vid}/protections`, { path: 'Tresor', password: 'pw-12345', lockRead: true })).status).toBe(200);
    await waitFor(async () => (await search('tag:masse')).hits.length === 60 && (await search('birne')).hits.length === 1, 15_000, 'index');
  }, 90_000);
  afterAll(() => srv?.close());

  it('tag: alone lists every tagged note (nested, any case), more than one page of text hits', async () => {
    expect(await paths('tag:projekt')).toEqual(['Archiv/P4.md', 'P1.md', 'P2.md', 'P3.md']);
    expect(await paths('tag:#PROJEKT/alt')).toEqual(['P3.md']);
    expect((await search('tag:masse')).hits.length).toBe(60);
  });

  it('tag: with words: tag filter and full text, with places', async () => {
    const r = await search('tag:#projekt garten');
    expect(r.hits.map((h) => h.path).sort()).toEqual(['Archiv/P4.md', 'P1.md', 'P3.md']);
    expect(r.hits.every((h) => (h.matches?.length ?? 0) > 0 && h.snippet.includes('<mark>'))).toBe(true);
    expect(await paths('garten tag:projekt -path:Archiv')).toEqual(['P1.md', 'P3.md']);
  });

  it('several tags, -tag: and OR', async () => {
    expect(await paths('tag:projekt tag:dringend')).toEqual(['P2.md']);
    expect(await paths('garten -tag:projekt')).toEqual(['G1.md']);
    expect(await paths('-tag:projekt -tag:masse')).toEqual(['B1.md', 'G1.md']);
    expect(await paths('apfel OR birne')).toEqual(['B1.md', 'P2.md']);
    expect(await paths('tag:obst OR tag:dringend')).toEqual(['B1.md', 'P2.md']);
    expect(await paths('birne OR tag:dringend')).toEqual(['B1.md', 'P2.md']);
    expect(await paths('tag:projekt (apfel OR wasser)')).toEqual(['P1.md', 'P2.md']);
    // Path operators, phrases and exclusions as before.
    expect(await paths('"braucht wasser"')).toEqual(['P1.md']);
    expect(await paths('garten -archiv -tresor')).toEqual(['G1.md', 'P1.md', 'P3.md']);
  });

  it('an OR query ranks text hits first and keeps one hit per note', async () => {
    const hits = (await search('garten OR tag:projekt')).hits.map((h) => h.path);
    expect(new Set(hits).size).toBe(hits.length);
    expect(hits.sort()).toEqual(['Archiv/P4.md', 'G1.md', 'P1.md', 'P2.md', 'P3.md']);
  });

  it('read-locked notes stay out (tags, OR, the search over all vaults) and the plain search ranks in the vault', async () => {
    for (const q of ['tag:projekt', 'tag:projekt garten', 'geheim OR garten', 'geheim', 'tag:projekt OR geheim']) {
      expect((await paths(q)).some((p) => p.startsWith('Tresor/P5'))).toBe(false);
    }
    const all = (await admin.get(`/vaults/search?q=${encodeURIComponent('tag:projekt garten')}`)).body as { results: { vault: { id: string }; hits: { path: string }[] }[] };
    const mine = all.results.find((r) => r.vault.id === vid)!;
    expect(mine.hits.length).toBe(3);
    expect(mine.hits.some((h) => h.path.startsWith('Tresor/'))).toBe(false);
    expect(all.results.find((r) => r.vault.id === other)?.hits.map((h) => h.path)).toEqual(['N1.md']);
    // R2-P06 stays: words alone (also with OR) rank within the vault, never over every vault of the server.
    const db = srv.services.db;
    const spy = vi.spyOn(db, 'all');
    await search('garten OR apfel');
    const sqls = spy.mock.calls.map((c) => String(c[0]));
    spy.mockRestore();
    expect(sqls.some((q) => /FROM note_fts WHERE note_fts MATCH/.test(q))).toBe(false);
    // Alternatives of words alone are one MATCH (one ranking), not one per alternative.
    expect(sqls.filter((q) => /note_fts MATCH \? ORDER BY score/.test(q)).length).toBe(1);
  });

  it('tags without text and exclusions: word, phrase and literal (Q-200)', async () => {
    expect(await paths('tag:projekt -wasser')).toEqual(['Archiv/P4.md', 'P2.md', 'P3.md']);
    expect(await paths('tag:projekt -"im archiv"')).toEqual(['P1.md', 'P2.md', 'P3.md']);
    expect(await paths('tag:projekt -#dringend')).toEqual(['Archiv/P4.md', 'P1.md', 'P3.md']);
    expect(await paths('tag:projekt path:Archiv')).toEqual(['Archiv/P4.md']);
  });
});
