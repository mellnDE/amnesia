import { afterAll, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EVAL_LIMITS, ErrorValue, parseBase, runView, unsafeRegex } from '@vault/bases';
import { ftsQuery, searchUnits } from '@vault/shared';
import { Indexer, INDEX_TEXT_CHARS, LINKS_PER_NOTE, boundedPlaces, searchBudget } from '../src/services/indexer.js';
import { Database } from '../src/db.js';
import { BasesRunner } from '../src/services/bases-runner.js';
import { evaluateBaseView } from '../src/services/bases-view.js';
import { WeatherService } from '../src/services/weather.js';

/*
 * 2.24, audit round 1 area 3 (search, bases, graph): Q1-01 … Q1-11. Formulas never crash or block the process,
 * search and links stay bounded per note, case-only folder renames, punctuation words, tags in any case, a pool for
 * export formulas and a weather cache that shares requests and remembers failures.
 */

const one = (f: string) => {
  const { config } = parseBase(`formulas:\n  q: ${JSON.stringify(f)}\nviews:\n  - type: table\n    name: T\n    order: [file.name, formula.q]\n`);
  const r = runView(config, 0, [{ path: 'a.md', size: 1, ctime: 0, mtime: 0, props: {}, tags: [], links: [] }], {});
  return r.rows[0].getValue('formula.q');
};
const err = (v: unknown) => (v instanceof ErrorValue ? v.message : null);

describe('Q1-01/Q1-02: evaluation budget of the formula language', () => {
  it('the crash formula of the audit is an error, not a fatal "invalid size"', () => {
    const t = Date.now();
    expect(err(one('"ab".repeat(100000).repeat(1000).split("").length'))).toMatch(/zu lang/);
    expect(err(one('"ab".repeat(1000).repeat(100).split("").length'))).toMatch(/Liste zu lang/);
    expect(err(one('"x".repeat(1000).split("").reduce(acc + acc, "a").length'))).toMatch(/zu lang/);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('nested map runs out of steps instead of blocking', () => {
    const t = Date.now();
    expect(err(one('"x".repeat(1200).split("").map("x".repeat(1200).split("").map(value + 1).length).length'))).toMatch(/Rechenbudget/);
    expect(Date.now() - t).toBeLessThan(3000);
    // Normal sizes still work.
    expect(one('"x".repeat(50).split("").map("x".repeat(50).split("").map(value + 1).length).length').toString()).toBe('50');
  });

  it('a view shares one budget over all rows', () => {
    const { config } = parseBase(`formulas:\n  q: ${JSON.stringify('"x".repeat(1000).split("").map("x".repeat(1000).split("").length).length')}\nviews:\n  - type: table\n    name: T\n    filters: 'formula.q > 0'\n`);
    const files = Array.from({ length: 100 }, (_, i) => ({ path: `n${i}.md`, size: 1, ctime: 0, mtime: 0, props: {}, tags: [], links: [] }));
    const t = Date.now();
    const r = runView(config, 0, files, {});
    expect(Date.now() - t).toBeLessThan(5000);
    expect(r.errors.join(' ')).toMatch(/Rechenbudget/);
  });

  it('catastrophic regular expressions are refused, normal ones work', () => {
    expect(unsafeRegex('(a+)+$')).toBe(true);
    expect(unsafeRegex('(a*b?)*')).toBe(true);
    expect(unsafeRegex('(a|a)*b')).toBe(true);
    expect(unsafeRegex('(\\w|\\d)+')).toBe(true);
    expect(unsafeRegex('(x)\\1')).toBe(true);
    expect(unsafeRegex('((ab)+)+')).toBe(true);
    expect(unsafeRegex('^(\\d+)-(\\w+)$')).toBe(false);
    expect(unsafeRegex('(foo|bar)+')).toBe(false);
    expect(unsafeRegex('[a-z]+@[a-z]+\\.de')).toBe(false);
    expect(unsafeRegex('(?:ab){2,5}')).toBe(false);
    const t = Date.now();
    expect(err(one('/(a+)+$/.matches("a".repeat(27) + "b")'))).toMatch(/zu aufwendig/);
    expect(Date.now() - t).toBeLessThan(500);
    expect(one('/^(\\d+)-(\\w+)$/.matches("12-ab")').toString()).toBe('true');
    expect(err(one(`/a/.matches("ab".repeat(${EVAL_LIMITS.regexInput / 2 + 1}))`))).toMatch(/zu lang/);
  });

  it('replace keeps $-substitutions and stays within the string limit', () => {
    expect(one('"a-b-c".replace(/-/g, "$&$&")').toString()).toBe('a--b--c');
    expect(one('"abc".replace(/(b)/, "[$1]")').toString()).toBe('a[b]c');
    expect(one('"abc".replace(/(?<x>b)/, "<$<x>>")').toString()).toBe('a<b>c');
    expect(one('"abc".replace("b", "$$")').toString()).toBe('a$$c');
    expect(err(one('"x".repeat(100000).replace(/x/g, "y".repeat(100))'))).toMatch(/zu lang/);
    expect(err(one('"x".repeat(100000).replace("x", "y".repeat(100))'))).toMatch(/zu lang/);
    expect(err(one('"x".repeat(100000).split("").join("y".repeat(50))'))).toMatch(/zu lang/);
  });

  it('deep nesting is an error', () => {
    const deep = 'list('.repeat(EVAL_LIMITS.depth + 5) + '1' + ')'.repeat(EVAL_LIMITS.depth + 5);
    expect(err(one(deep))).toMatch(/verschachtelt|Rechenbudget|stack/i);
  });
});

describe('Q1-01: server-side views in a worker with time and memory limits', () => {
  const job = (f: string) => ({
    text: `formulas:\n  q: ${JSON.stringify(f)}\nviews:\n  - type: table\n    name: T\n    order: [file.name, formula.q]\n`,
    path: 'x.base',
    limit: 10,
    visible: [{ path: 'a.md', size: 1, ctime: 0, mtime: 0, props: { n: 2 }, tags: [], links: [] }],
    locked: [],
    types: {},
  });
  const runner = new BasesRunner({ timeoutMs: 15_000, heapMb: 128, workers: 1 });
  afterAll(() => runner.close());

  it('rows like before, evaluated in the worker', async () => {
    expect(evaluateBaseView(job('n * 2'))).toMatchObject({ ok: true, rows: [{ name: 'a', path: 'a.md', q: 4 }] });
    expect(await runner.run(job('n * 2'))).toMatchObject({ ok: true, rows: [{ name: 'a', path: 'a.md', q: 4 }] });
  }, 30_000);

  it('a view that takes too long ends its worker; the next one works', async () => {
    const slow = new BasesRunner({ timeoutMs: 1, heapMb: 128, workers: 1 });
    const out = await slow.run(job('n * 2'));
    expect(out).toMatchObject({ ok: false });
    // The event loop was free meanwhile; a fresh worker answers the next view.
    expect(await runner.run(job('n + 1'))).toMatchObject({ ok: true, rows: [{ q: 3 }] });
    slow.close();
  }, 30_000);
});

describe('Q1-03/Q1-04/Q1-08: index bounded per note, tags in any case', () => {
  const db = new Database(':memory:');
  let paths: string[] = [];
  const ix = new Indexer(db, () => paths);

  it('a huge note: indexed text and places are bounded, the search stays fast', () => {
    const big = 'apfel birne '.repeat(Math.ceil((INDEX_TEXT_CHARS * 3) / 12));
    paths = ['Gross.md', 'Klein.md'];
    ix.index('v', 'Gross.md', big);
    ix.index('v', 'Klein.md', 'ein apfel');
    const stored = db.get<{ n: number }>("SELECT length(body) AS n FROM note_fts WHERE path = 'Gross.md'")!.n;
    expect(stored).toBeLessThanOrEqual(INDEX_TEXT_CHARS);
    const t = Date.now();
    const budget = searchBudget();
    const hits = ix.search('v', 'apfel', 50, undefined, budget);
    expect(Date.now() - t).toBeLessThan(1500);
    expect(hits.map((h) => h.path).sort()).toEqual(['Gross.md', 'Klein.md']);
    expect(hits.find((h) => h.path === 'Gross.md')!.matches!.length).toBeGreaterThan(0);
  });

  it('link rows per note: distinct targets first, at most LINKS_PER_NOTE; normal notes unchanged', () => {
    expect(boundedPlaces(['a', 'b', 'a'], (x) => x, 5)).toEqual(['a', 'b', 'a']);
    expect(boundedPlaces(['a', 'a', 'a', 'b', 'c'], (x) => x, 4)).toEqual(['a', 'a', 'b', 'c']);
    expect(boundedPlaces(['a', 'b', 'c', 'd'], (x) => x, 2)).toEqual(['a', 'b']);
    const many = Array.from({ length: 30_000 }, (_, i) => `[[Ziel ${i % 7_000}]]`).join(' ') + ' [[B]]';
    paths = ['Viel.md', 'B.md', 'Normal.md', 'Ziel 1.md'];
    ix.index('v2', 'Viel.md', many);
    ix.index('v2', 'Normal.md', '[[B]] und [[B]] und [[Ziel 1]]');
    const rows = db.get<{ n: number }>("SELECT count(*) AS n FROM note_links WHERE vault_id = 'v2' AND src = 'Viel.md'")!.n;
    expect(rows).toBe(LINKS_PER_NOTE);
    // Backlinks: the counts of normal notes as before, read without every row of the vault.
    const back = ix.backlinks('v2', 'B.md');
    expect(back.find((b) => b.path === 'Normal.md')!.count).toBe(2);
    expect(ix.backlinks('v2', 'Ziel 1.md').map((b) => b.path).sort()).toEqual(['Normal.md', 'Viel.md']);
    const t = Date.now();
    const data = ix.baseData('v2');
    expect(Date.now() - t).toBeLessThan(1000);
    expect(data.get('Normal.md')!.links).toEqual(['B.md', 'Ziel 1.md']);
  });

  it('backlinks of a note named in NFD on disk (Q-70): the link written in NFC still counts', () => {
    const nfd = 'Käse.md'.normalize('NFD');
    paths = [nfd, 'Quelle.md', 'Andere.md'];
    ix.index('v5', 'Quelle.md', 'Siehe [[Käse]].');
    ix.index('v5', 'Andere.md', 'Siehe [[Kasse]].');
    expect(ix.backlinks('v5', nfd).map((b) => b.path)).toEqual(['Quelle.md']);
  });

  it('cross-vault targets only for the universe', () => {
    paths = ['X.md'];
    ix.index('v3', 'X.md', '[[Arbeit:Plan]] [[Lokal]]');
    expect(ix.vaultLinks('v3')).toEqual([{ src: 'X.md', target: 'Arbeit:Plan' }]);
  });

  it('tags: any case, listed once, nested tags too', () => {
    paths = ['T1.md', 'T2.md', 'T3.md'];
    ix.index('v4', 'T1.md', '#Projekt eins');
    ix.index('v4', 'T2.md', '#projekt zwei');
    ix.index('v4', 'T3.md', '#PROJEKT/alt drei');
    expect(ix.notesWithTag('v4', 'projekt')).toEqual(['T1.md', 'T2.md', 'T3.md']);
    expect(ix.notesWithTag('v4', 'Projekt/ALT')).toEqual(['T3.md']);
    const list = ix.tags('v4');
    expect(list.find((x) => x.tag.toLowerCase() === 'projekt')).toEqual({ tag: 'Projekt', count: 2 });
    expect(list.filter((x) => x.tag.toLowerCase() === 'projekt')).toHaveLength(1);
  });
});

describe('Q1-07: words of punctuation only are left out of the query', () => {
  it('ftsQuery', () => {
    expect(ftsQuery('apfel -')).toBe(ftsQuery('apfel'));
    expect(ftsQuery('Projekt & Planung')).toBe(ftsQuery('Projekt Planung'));
    expect(ftsQuery('apfel :')).toBe(ftsQuery('apfel'));
    expect(searchUnits('"-" apfel').phrases).toEqual([]);
  });
  it('search finds the note', () => {
    const db = new Database(':memory:');
    const ix = new Indexer(db, () => ['A.md']);
    ix.index('v', 'A.md', 'Rezept Kuchen mit apfel');
    for (const q of ['apfel -', 'apfel &', 'apfel :', 'Rezept - Kuchen']) expect(ix.search('v', q).map((h) => h.path)).toEqual(['A.md']);
  });
});

describe('Q1-06: case-only folder rename goes via a temporary name', () => {
  it('SubX → subx keeps the notes', async () => {
    const { VaultFS } = await import('../src/services/vault-fs.js');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'q106-'));
    const vfs = new VaultFS(root);
    const vaultRoot = (vfs as any).root('v') as string;
    await fs.mkdir(path.join(vaultRoot, 'SubX'), { recursive: true });
    await fs.writeFile(path.join(vaultRoot, 'SubX', 'Eins.md'), 'x');
    const renames: [string, string][] = [];
    const orig = fs.rename;
    const spy = vi.spyOn(fs, 'rename').mockImplementation(async (a, b) => {
      renames.push([path.basename(String(a)), path.basename(String(b))]);
      return orig(a, b);
    });
    try {
      await vfs.move('v', 'SubX', 'subx');
    } finally {
      spy.mockRestore();
    }
    expect(renames.length).toBe(2);
    expect(renames[0][1]).toMatch(/^\.SubX\.case-/);
    expect(renames[1][1]).toBe('subx');
    expect(await fs.readdir(vaultRoot)).toEqual(['subx']);
    expect(await fs.readFile(path.join(vaultRoot, 'subx', 'Eins.md'), 'utf8')).toBe('x');
    await fs.rm(root, { recursive: true, force: true });
  });
});

describe('Q1-11: weather cache shares requests and remembers failures briefly', () => {
  it('one request for concurrent callers, failures cached', async () => {
    let calls = 0;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 20));
      return new Response('nope', { status: 500 });
    }) as typeof fetch;
    try {
      const w = new WeatherService({ weatherUrl: 'http://127.0.0.1:1/w', geocodingUrl: 'http://127.0.0.1:1/g' });
      const all = await Promise.allSettled([w.geocode('Berlin'), w.geocode('Berlin'), w.geocode('berlin')]);
      expect(all.every((r) => r.status === 'rejected')).toBe(true);
      expect(calls).toBe(1);
      await expect(w.geocode('Berlin')).rejects.toThrow();
      expect(calls).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
