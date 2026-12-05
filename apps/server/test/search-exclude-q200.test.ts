import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hasExcluded, isLiteralExclude, parseSearchQuery } from '@vault/shared';
import { Indexer, searchBudget, type SearchBudget } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { setupAdmin, startServer, type Client, type TestServer } from './helpers.js';

/*
 * 2.19, Q-200: `Garten -c#` left out every note with a word on "c" – the index (unicode61) splits `c#` into `c`, and the
 * check in the text did the same. Obsidian leaves out only the notes holding "c#" literally. Excluded terms with
 * punctuation are no longer given to the index; the text decides (substring, case and diacritics folded).
 */

describe('Q-200: excluded terms with punctuation in the text', () => {
  it('literal terms: letters/digits together with punctuation', () => {
    expect(isLiteralExclude('c#')).toBe(true);
    expect(isLiteralExclude('node.js')).toBe(true);
    expect(isLiteralExclude('c# code')).toBe(true);
    expect(isLiteralExclude('masse')).toBe(false);
    expect(isLiteralExclude('alter apfel')).toBe(false);
    expect(isLiteralExclude('Äpfel')).toBe(false); // combining marks are no punctuation
    expect(isLiteralExclude('#')).toBe(false); // no letter: not used at all, as before
  });

  it('hasExcluded: "-c#" leaves out "c#" only, case and diacritics folded', () => {
    const q = parseSearchQuery('Garten -c#');
    expect(q.exclude).toEqual(['c#']);
    expect(hasExcluded('Garten mit cool und clever', q)).toBe(false);
    expect(hasExcluded('Garten und C# Code', q)).toBe(true);
    expect(hasExcluded('Garten und Ć#', q)).toBe(true);
    expect(hasExcluded('Garten mit c-Moll', q)).toBe(false);
    // Words without punctuation as before (word start, prefix).
    expect(hasExcluded('Holzbirne', parseSearchQuery('x -birne'))).toBe(false);
    expect(hasExcluded('Birnen', parseSearchQuery('x -birne'))).toBe(true);
  });
});

describe('Q-200: vault search', () => {
  const db = new Database(':memory:');
  let paths: string[] = [];
  const ix = new Indexer(db, () => paths);
  const sqls: string[] = [];
  beforeAll(() => {
    const notes: [string, string][] = [
      ['Garten/Cool.md', 'Garten mit cool'],
      ['Garten/Clever.md', 'Garten clever geplant'],
      ['Garten/Csharp.md', 'Garten und C# Code'],
      ['Garten/Code.md', 'Garten und C#-Code im Beet'],
      ['Archiv/Alt.md', 'Garten alt mit c'],
      ['Archiv/Node.md', 'Garten mit node.js'],
    ];
    // Many more notes with "c#": the search still finds the rest (ranked before them or not).
    for (let i = 0; i < 300; i++) notes.push([`Viel/C ${String(i).padStart(3, '0')}.md`, 'Garten Garten Garten c# ' + 'x '.repeat(i % 7)]);
    paths = notes.map(([p]) => p);
    db.transaction(() => {
      for (const [p, c] of notes) ix.index('v1', p, c);
      ix.index('v2', 'Anderes.md', 'Garten cool');
    });
    for (const m of ['all', 'get'] as const) {
      const orig = db[m].bind(db) as (sql: string, ...p: unknown[]) => unknown;
      (db as any)[m] = (sql: string, ...p: unknown[]) => (sqls.push(sql), orig(sql, ...p));
    }
  });
  const found = (q: string, limit = 50, hidden?: (p: string) => boolean) => ix.search('v1', q, limit, hidden).map((h) => h.path).sort();

  it('"Garten -c#" keeps notes with words on "c"', () => {
    expect(found('Garten -c#')).toEqual(['Archiv/Alt.md', 'Archiv/Node.md', 'Garten/Clever.md', 'Garten/Cool.md']);
    expect(found('Garten -C#', 2).length).toBe(2);
  });

  it('phrases with punctuation, several terms, words alongside', () => {
    // "C#-Code" is not "c# code".
    expect(found('path:Garten/ Garten -"c# code"')).toEqual(['Garten/Clever.md', 'Garten/Code.md', 'Garten/Cool.md']);
    expect(found('Garten -c# -node.js')).toEqual(['Archiv/Alt.md', 'Garten/Clever.md', 'Garten/Cool.md']);
    expect(found('Garten -c# -clever')).toEqual(['Archiv/Alt.md', 'Archiv/Node.md', 'Garten/Cool.md']);
  });

  it('with path operators and as operators alone (list in path order)', () => {
    expect(found('path:Garten Garten -c#')).toEqual(['Garten/Clever.md', 'Garten/Cool.md']);
    expect(ix.search('v1', '-c#', 50).map((h) => h.path)).toEqual(['Archiv/Alt.md', 'Archiv/Node.md', 'Garten/Clever.md', 'Garten/Cool.md']);
    expect(ix.search('v1', 'path:Garten -c#', 50).map((h) => h.path)).toEqual(['Garten/Clever.md', 'Garten/Cool.md']);
  });

  it('hidden notes stay hidden', () => {
    expect(found('Garten -c#', 50, (p) => p === 'Garten/Cool.md')).toEqual(['Archiv/Alt.md', 'Archiv/Node.md', 'Garten/Clever.md']);
    expect(ix.search('v1', '-c#', 50, (p) => p.startsWith('Archiv/')).map((h) => h.path)).toEqual(['Garten/Clever.md', 'Garten/Cool.md']);
  });

  it('the MATCH runs once, never next to `rowid IN (…)` (W5-S1)', () => {
    sqls.length = 0;
    ix.search('v1', 'Garten -c#', 50);
    expect(sqls.filter((s) => /MATCH/.test(s))).toHaveLength(1);
    expect(sqls.filter((s) => /json_each|rowid IN/i.test(s))).toEqual([]);
    // Texts are read one by one for the literal check, at most every candidate once.
    expect(sqls.filter((s) => /WHERE rowid = \?/.test(s)).length).toBeLessThanOrEqual(306);
    sqls.length = 0;
    ix.search('v1', '-c#', 3);
    expect(sqls.filter((s) => /MATCH/.test(s))).toEqual([]);
    // Path order: Archiv/Alt, Archiv/Node, Garten/Clever – three texts read, then the limit.
    expect(sqls.filter((s) => /WHERE rowid = \?/.test(s))).toHaveLength(3);
  });
});

describe('Q-200: search over all vaults and the vault search via the API', () => {
  let server: TestServer;
  let admin: Client;
  let a: string;
  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    a = (await admin.post('/vaults', { name: 'Garten' })).body.vault.id;
    const b = (await admin.post('/vaults', { name: 'Zweiter' })).body.vault.id;
    for (const [v, p, c] of [
      [a, 'Cool.md', 'Garten mit cool'],
      [a, 'Csharp.md', 'Garten und C# Code'],
      [b, 'Clever.md', 'Garten clever'],
      [b, 'Sharp.md', 'Garten c#'],
    ]) {
      await admin.post(`/vaults/${v}/files`, { path: p, type: 'file', content: c });
    }
  }, 120_000);
  afterAll(() => server.close());

  it('"Garten -c#" in one vault and over all vaults', async () => {
    const r = await admin.get(`/vaults/${a}/search?q=${encodeURIComponent('Garten -c#')}`);
    expect(r.body.hits.map((h: any) => h.path)).toEqual(['Cool.md']);
    const all = await admin.get(`/vaults/search?q=${encodeURIComponent('Garten -c#')}`);
    expect(all.body.results.flatMap((x: any) => x.hits.map((h: any) => h.path)).sort()).toEqual(['Clever.md', 'Cool.md']);
  });
});

describe('Q-200: the text bound of the literal check', () => {
  const db = new Database(':memory:');
  let paths: string[] = [];
  const ix = new Indexer(db, () => paths);
  beforeAll(() => {
    paths = [];
    db.transaction(() => {
      for (const v of ['a', 'b']) {
        for (let i = 0; i < 40; i++) {
          const p = `N ${String(i).padStart(2, '0')}.md`;
          if (v === 'a') paths.push(p);
          ix.index(v, p, `Garten ${i % 2 ? 'c#' : 'cool'} ` + 'x'.repeat(1000));
        }
      }
    });
  });

  it('reached: the hits so far and `truncated`; not reached: no flag', () => {
    const small = searchBudget(5_000);
    const hits = ix.search('a', 'Garten -c#', 50, undefined, small);
    expect(small.truncated).toBe(true);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.length).toBeLessThan(20);
    const big = searchBudget();
    expect(ix.search('a', 'Garten -c#', 50, undefined, big)).toHaveLength(20);
    expect(big.truncated).toBe(false);
    // Operators alone (path order) too.
    const small2 = searchBudget(5_000);
    expect(ix.search('a', '-c#', 50, undefined, small2).length).toBeLessThan(20);
    expect(small2.truncated).toBe(true);
    // Without a literal term nothing is read and nothing truncated.
    const none = searchBudget(0);
    expect(ix.search('a', 'Garten -cool', 50, undefined, none)).toHaveLength(20);
    expect(none.truncated).toBe(false);
  });

  it('one budget shared by several vaults: what the first used up is gone for the second', () => {
    const shared = searchBudget(30_000);
    const first = ix.search('a', 'Garten -c#', 50, undefined, shared).length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(20);
    expect(shared.truncated).toBe(true);
    expect(ix.search('b', 'Garten -c#', 50, undefined, shared)).toHaveLength(0);
  });
});

describe('Q-200: `truncated` in the vault search and the search over all vaults', () => {
  let server: TestServer;
  let admin: Client;
  let a: string;
  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    a = (await admin.post('/vaults', { name: 'Eins' })).body.vault.id;
    const b = (await admin.post('/vaults', { name: 'Zwei' })).body.vault.id;
    for (const v of [a, b]) await admin.post(`/vaults/${v}/files`, { path: 'N.md', type: 'file', content: 'Garten cool' });
  }, 120_000);
  afterAll(() => server.close());

  it('passed on when the bound was reached; one budget per request over all vaults', async () => {
    const ix = server.services.indexer;
    const orig = ix.search.bind(ix);
    const seen: (SearchBudget | undefined)[] = [];
    let exhaust = false;
    ix.search = (vaultId: string, q: string, limit?: number, hidden?: (p: string) => boolean, budget?: SearchBudget) => {
      seen.push(budget);
      if (exhaust && budget) budget.truncated = true;
      return orig(vaultId, q, limit, hidden, budget);
    };
    try {
      const plain = await admin.get(`/vaults/${a}/search?q=${encodeURIComponent('Garten -c#')}`);
      expect(plain.body).toEqual({ hits: [expect.objectContaining({ path: 'N.md' })] });
      const all = await admin.get(`/vaults/search?q=${encodeURIComponent('Garten -c#')}`);
      expect(all.body.truncated).toBeUndefined();
      expect(all.body.results).toHaveLength(2);
      // The same budget object for both vaults of the request.
      const global = seen.slice(-2);
      expect(global[0]).toBeDefined();
      expect(global[0]).toBe(global[1]);
      exhaust = true;
      expect((await admin.get(`/vaults/${a}/search?q=${encodeURIComponent('Garten -c#')}`)).body.truncated).toBe(true);
      expect((await admin.get(`/vaults/search?q=${encodeURIComponent('Garten -c#')}`)).body.truncated).toBe(true);
    } finally {
      ix.search = orig;
    }
  });
});
