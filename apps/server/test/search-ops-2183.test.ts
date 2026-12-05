import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findOccurrences, ftsQuery, hasExcluded, matchesSearchPath, parseSearchQuery } from '@vault/shared';
import { Indexer } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { setupAdmin, startServer, type Client, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-192: the search operators `path:`/`file:` and `-word` blocked the whole server – FTS5 evaluated the MATCH
 * once per rowid of `rowid IN (…)` (~2 ms per candidate: 23 s for `file:M -masse` in 13 000 notes, a minute for the
 * search over all vaults). The MATCH now runs alone and the path filter is applied to its rowids; same hits.
 */

const WORDS = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor Haus Garten Projekt Notiz Wissen Arbeit Reise Buch Idee Termin masse'.split(' ');
const TOPS = ['Projekte', 'Bereiche', 'Ressourcen', 'Archiv', 'Journal', 'Personen', 'Themen', 'Zettel'];

function fill(ix: Indexer, db: Database, vaultId: string, n: number, seed: number): string[] {
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const paths: string[] = [];
  db.transaction(() => {
    for (let i = 0; i < n; i++) {
      const p = `${TOPS[i % 8]}/Sub ${i % 10}/Notiz ${i}.md`;
      paths.push(p);
      let body = '# T\n\n';
      for (let k = 0; k < 80; k++) body += WORDS[Math.floor(rnd() * WORDS.length)] + (k % 15 ? ' ' : '\n');
      ix.index(vaultId, p, body);
    }
  });
  return paths;
}

/** The search as it was up to 2.18.2 (MATCH with `rowid IN (…)`): the reference for the hits. */
function oldScoped(db: Database, vaultId: string, query: string, limit: number) {
  const ops = parseSearchQuery(query);
  const match = ftsQuery(ops.text);
  const excl = ops.exclude.filter((w) => /[\p{L}\p{N}]/u.test(w)).map((w) => '"' + w.replace(/"/g, '""') + '"*').join(' OR ');
  const scoped = db
    .all<{ path: string; fts_rowid: number }>('SELECT path, fts_rowid FROM note_fts_ids WHERE vault_id = ?', vaultId)
    .filter((r) => matchesSearchPath(r.path, ops))
    .map((r) => Number(r.fts_rowid));
  if (!scoped.length) return [];
  return db
    .all<{ path: string; title: string; body: string }>(
      'SELECT path, title, body FROM note_fts WHERE vault_id = ? AND note_fts MATCH ? AND rowid IN (SELECT value FROM json_each(?)) ORDER BY bm25(note_fts, 0, 0, 5, 1) LIMIT ?',
      vaultId,
      excl ? `(${match}) NOT (${excl})` : match,
      JSON.stringify(scoped),
      limit * 2,
    )
    .filter((r) => !hasExcluded(r.title + '\n' + r.body, ops))
    .slice(0, limit)
    .map((r) => ({ path: r.path, total: findOccurrences(r.body, query.trim()).length }));
}

describe('Q-192: search operators without a MATCH per candidate', () => {
  const db = new Database(':memory:');
  let paths: string[] = [];
  const ix = new Indexer(db, () => paths);
  const sqls: string[] = [];
  beforeAll(() => {
    paths = fill(ix, db, 'v1', 3000, 42);
    fill(ix, db, 'v2', 300, 7); // another vault: its notes never show up
    for (const m of ['all', 'get'] as const) {
      const orig = db[m].bind(db) as (sql: string, ...p: unknown[]) => unknown;
      (db as any)[m] = (sql: string, ...p: unknown[]) => (sqls.push(sql), orig(sql, ...p));
    }
  }, 120_000);

  const QUERIES = ['path:Projekte Garten', 'path:Archiv "Garten Haus"', 'file:M Garten -masse', '-path:Archiv Garten', 'path:"Sub 3" Haus -Idee', 'file:zzz Garten', 'path:sub file:"notiz 1" Reise'];

  it('same hits in the same order as before (also with limit 3)', { timeout: 180_000 }, () => {
    for (const q of QUERIES) {
      for (const limit of [3, 50]) {
        const got = ix.search('v1', q, limit).map((h) => ({ path: h.path, total: h.total ?? 0 }));
        expect(got, q).toEqual(oldScoped(db, 'v1', q, limit));
      }
    }
    expect(ix.search('v1', 'path:Projekte Garten').every((h) => h.path.startsWith('Projekte/') && h.snippet.includes('<mark>'))).toBe(true);
  });

  it('operators alone list paths in order, the excluded words left out', { timeout: 60_000 }, () => {
    const hits = ix.search('v1', 'file:M -masse', 50);
    expect(hits.length).toBe(50);
    const sorted = [...hits.map((h) => h.path)].sort();
    expect(hits.map((h) => h.path)).toEqual(sorted);
    const body = (p: string) => db.get<{ body: string }>('SELECT body FROM note_fts WHERE rowid = (SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?)', 'v1', p)!.body;
    expect(hits.every((h) => !/\bmasse\b/i.test(body(h.path)))).toBe(true);
    // Every note without "masse" in path order (the reference: all notes, filtered here).
    const want = [...paths].sort().filter((p) => !/\bmasse\b/i.test(body(p))).slice(0, 50);
    expect(hits.map((h) => h.path)).toEqual(want);
  });

  it('hidden notes stay out of scoped hits', () => {
    const all = ix.search('v1', 'path:Projekte Garten', 50).map((h) => h.path);
    const hidden = new Set(all.slice(0, 5));
    const got = ix.search('v1', 'path:Projekte Garten', 50, (p) => hidden.has(p)).map((h) => h.path);
    expect(got.some((p) => hidden.has(p))).toBe(false);
    expect(got.length).toBe(50);
  });

  it('read-locked notes do not take the places of visible ones in a plain search (S-29)', () => {
    // The best 2×limit notes for "Garten" locked: before, the cut came first and nothing visible was left.
    const top = ix.search('v1', 'Garten', 100).map((h) => h.path);
    expect(top.length).toBe(100);
    const locked = new Set(top);
    const got = ix.search('v1', 'Garten', 50, (p) => locked.has(p)).map((h) => h.path);
    expect(got.length).toBe(50);
    expect(got.some((p) => locked.has(p))).toBe(false);
    // Nothing locked: the plain query as before.
    expect(ix.search('v1', 'Garten', 50, () => false).map((h) => h.path)).toEqual(top.slice(0, 50));
  });

  it('no MATCH next to `rowid IN (…)` (it ran once per candidate note)', () => {
    // Checked on the statements instead of timed (no flakes on a busy machine; before: ~1 s here, now a few ms).
    sqls.length = 0;
    for (const q of ['path:Projekte Garten', 'file:M -masse', '-masse', 'path:Archiv Garten -Haus']) ix.search('v1', q, 50);
    expect(sqls.some((s) => /MATCH/.test(s))).toBe(true);
    expect(sqls.filter((s) => /MATCH/.test(s) && /json_each|rowid IN/i.test(s))).toEqual([]);
  });
});

describe('Q-192: search over all vaults and the vault search via the API', () => {
  let server: TestServer;
  let admin: Client;
  let a: string;
  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    a = (await admin.post('/vaults', { name: 'Garten' })).body.vault.id;
    const b = (await admin.post('/vaults', { name: 'Zweiter' })).body.vault.id;
    for (const [v, p, c] of [
      [a, 'Archiv/Beet.md', 'Garten im Archiv'],
      [a, 'Projekte/Beet.md', 'Garten im Projekt'],
      [a, 'Projekte/Masse.md', 'Garten mit masse'],
      [b, 'Archiv/Anderes.md', 'Garten woanders'],
    ]) {
      await admin.post(`/vaults/${v}/files`, { path: p, type: 'file', content: c });
    }
  }, 120_000);
  afterAll(() => server.close());

  it('path: and -word over all vaults', async () => {
    const r = await admin.get(`/vaults/search?q=${encodeURIComponent('path:Archiv Garten')}`);
    const hits = r.body.results.flatMap((x: any) => x.hits.map((h: any) => h.path)).sort();
    expect(hits).toEqual(['Archiv/Anderes.md', 'Archiv/Beet.md']);
    const r2 = await admin.get(`/vaults/${a}/search?q=${encodeURIComponent('path:Projekte Garten -masse')}`);
    expect(r2.body.hits.map((h: any) => h.path)).toEqual(['Projekte/Beet.md']);
    const r3 = await admin.get(`/vaults/${a}/search?q=${encodeURIComponent('file:beet')}`);
    expect(r3.body.hits.map((h: any) => h.path)).toEqual(['Archiv/Beet.md', 'Projekte/Beet.md']);
  });
});
