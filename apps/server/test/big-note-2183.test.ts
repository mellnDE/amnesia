import fs from 'node:fs';
import path from 'node:path';
import { fileDocName } from '@vault/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bigNoteInterval } from '../src/services/workspace.js';
import { connect, setupAdmin, sleep, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-199: a 5 MB note blocked the server for 1–3 s on every store while typing (the index counted its words
 * four times, extracted links and tags, wrote the full text into FTS) and for 1.7 s per search with a hit in it
 * (folding the whole text for the places). Now: one or two counting passes, a fast fold, and a large note is
 * indexed at most every 30 s while it is edited (once more afterwards with what is on disk then).
 */

let server: TestServer;
let admin: Client;
let vaultId: string;
let fileId: string;
const WORDS = 'lorem ipsum dolor sit amet Garten Haus Äpfel Projekt [[Link]] #tag'.split(' ');

beforeAll(async () => {
  server = await startServer({ watchFiles: false });
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Groß' })).body.vault.id;
  let s = '---\ntitle: groß\n---\n';
  for (let i = 0; s.length < 5_000_000; i++) s += WORDS[i % WORDS.length] + (i % 12 ? ' ' : '\n') + (i % 5000 === 0 ? '\n```js\nconst a = 1;\n```\n' : '');
  fs.mkdirSync(path.join(server.dataDir, 'vaults', vaultId), { recursive: true });
  fs.writeFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Groß.md'), s + '\nEnde\n');
  const tree = (await admin.get(`/vaults/${vaultId}/tree`)).body.entries;
  fileId = tree.find((e: any) => e.path === 'Groß.md').id;
}, 120_000);
afterAll(() => server.close());

const search = (q: string) => admin.get(`/vaults/${vaultId}/search?q=${encodeURIComponent(q)}`);

describe('Q-199: a 5 MB note', () => {
  it('a search with hits in it folds the note per distinct character, not per character', { timeout: 120_000 }, async () => {
    // Counted instead of timed (no flakes on a busy machine): Unicode normalization of every character cost ~1 s per
    // search (2 s with an excluded word); the server runs in this process.
    const normalize = String.prototype.normalize;
    let calls = 0;
    String.prototype.normalize = function (this: string, form?: string) {
      calls++;
      return normalize.call(this, form);
    };
    try {
      for (const q of ['Garten', 'Garten -zzz', 'path:Groß Äpfel']) {
        const r = await search(q);
        expect(r.body.hits[0]?.path, q).toBe('Groß.md');
        expect(r.body.hits[0].total).toBe(500);
      }
    } finally {
      String.prototype.normalize = normalize;
    }
    expect(calls).toBeLessThan(10_000);
  });

  it('typing in it indexes at most every 30 s, the last state afterwards', { timeout: 180_000 }, async () => {
    const ix = server.services.indexer;
    const index = ix.index.bind(ix);
    const steps = ix.indexInSteps.bind(ix);
    let calls = 0;
    ix.index = (...a: Parameters<typeof index>) => (calls++, index(...a));
    ix.indexInSteps = (...a: Parameters<typeof steps>) => (calls++, steps(...a));
    const live = await connect(server, admin.token!, fileDocName(vaultId, fileId));
    try {
      // Five stores (debounce 100 ms in tests): the first one indexes, the others not.
      for (const w of ['Kirsche', 'Pflaume', 'Birne', 'Quitte', 'Mirabelle']) {
        live.text.insert(0, w + ' ');
        await waitFor(() => fs.readFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Groß.md'), 'utf8').startsWith(w + ' '), 60_000, 'stored');
        if (w === 'Kirsche') await waitFor(() => calls === 1, 60_000, 'first indexing');
      }
      expect(calls).toBe(1);
      expect((await search('Kirsche')).body.hits.length).toBe(1);
      expect((await search('Mirabelle')).body.hits.length).toBe(0);
      // Once the time is over, the note as it is on disk now.
      (server.services.workspace as any).opts.bigNoteIndexMs = 200;
      live.text.insert(0, 'Holunder ');
      await waitFor(async () => (await search('Holunder')).body.hits.length === 1, 60_000, 'indexed later');
      expect((await search('Mirabelle')).body.hits.length).toBe(1);
    } finally {
      ix.index = index;
      ix.indexInSteps = steps;
      live.destroy();
    }
  });

  it('a move first indexes what waits: a link typed into the large note follows the rename (Q-207)', { timeout: 180_000 }, async () => {
    (server.services.workspace as any).opts.bigNoteIndexMs = 600_000;
    expect((await admin.post(`/vaults/${vaultId}/files`, { path: 'Ziel.md', type: 'file', content: 'Ziel' })).status).toBe(200);
    const live = await connect(server, admin.token!, fileDocName(vaultId, fileId));
    try {
      live.text.insert(0, 'Siehe [[Ziel]] ');
      await waitFor(() => fs.readFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Groß.md'), 'utf8').startsWith('Siehe [[Ziel]] '), 60_000, 'stored');
      // Stored, but not indexed yet (the note was indexed a moment ago).
      expect(server.services.indexer.links(vaultId).some((l) => l.src === 'Groß.md' && l.target === 'Ziel')).toBe(false);
      expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Ziel.md', to: 'Neu.md' })).status).toBe(200);
      await waitFor(() => live.text.toString().startsWith('Siehe [[Neu]] '), 120_000, 'link updated');
    } finally {
      live.destroy();
    }
  });

  it('a small note is indexed on every store as before', { timeout: 120_000 }, async () => {
    const r = await admin.post(`/vaults/${vaultId}/files`, { path: 'Klein.md', type: 'file', content: 'klein' });
    const live = await connect(server, admin.token!, fileDocName(vaultId, r.body.entry.id));
    for (const w of ['Erbse', 'Bohne']) {
      live.text.insert(0, w + ' ');
      await waitFor(async () => (await search(w)).body.hits.length === 1, 60_000, w);
    }
    live.destroy();
    await sleep(10);
  });
});

describe('Q-207: a 4 MB note changed from outside, the interval, the steps', () => {
  it('the interval grows with the size: 30 s, ~2 min for 4.4 MB, at most 5 min', () => {
    expect(bigNoteInterval(600_000)).toBe(30_000);
    expect(bigNoteInterval(4_400_000)).toBe(110_000);
    expect(bigNoteInterval(50_000_000)).toBe(300_000);
  });

  it('indexing in steps leaves the event loop free before the rows are written', async () => {
    const ix = server.services.indexer;
    const db = server.services.db;
    const tx = db.transaction.bind(db);
    let turned = false;
    let seen: boolean | null = null;
    db.transaction = ((fn: () => unknown) => (seen ??= turned, tx(fn))) as typeof db.transaction;
    try {
      const done = ix.indexInSteps(vaultId, 'Schritte.md', 'Text [[Ziel]] #tag');
      setImmediate(() => (turned = true));
      await done;
    } finally {
      db.transaction = tx;
    }
    expect(seen).toBe(true);
    expect(ix.links(vaultId).some((l) => l.src === 'Schritte.md' && l.target === 'Ziel')).toBe(true);
  });

  it('external changes of a large note are indexed at most every so often, like stores', { timeout: 180_000 }, async () => {
    const w = await startServer();
    try {
      await w.services.workspace.watcherReady();
      const wa = await setupAdmin(w);
      const v = (await wa.post('/vaults', { name: 'Extern groß' })).body.vault.id;
      const file = path.join(w.dataDir, 'vaults', v, 'Groß.md');
      const big = 'lorem ipsum Garten\n'.repeat(40_000);
      fs.writeFileSync(file, big);
      await wa.get(`/vaults/${v}/tree`);
      const ix = w.services.indexer;
      const index = ix.index.bind(ix);
      const steps = ix.indexInSteps.bind(ix);
      let calls = 0;
      ix.index = (...a: Parameters<typeof index>) => (calls++, index(...a));
      ix.indexInSteps = (...a: Parameters<typeof steps>) => (calls++, steps(...a));
      const size = async () => (await wa.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Groß.md')?.size;
      try {
        for (const [i, add] of ['eins ', 'zwei zwei '].entries()) {
          fs.writeFileSync(file, add + big);
          const want = Buffer.byteLength(add + big);
          await waitFor(async () => (await size()) === want, 60_000, 'change seen');
          await waitFor(() => calls === 1, 60_000, 'indexed');
          if (i === 0) continue;
          await sleep(500);
        }
        // The first change indexed, the second within the interval not (before: every change, 0.4–0.7 s each).
        expect(calls).toBe(1);
      } finally {
        ix.index = index;
        ix.indexInSteps = steps;
      }
    } finally {
      await w.close();
    }
  });
});

describe('Q-207: indexings of one large note one after the other', () => {
  it('a move waits for a running indexing and the index ends with the newest state', { timeout: 120_000 }, async () => {
    const w = await startServer({ watchFiles: false });
    try {
      const wa = await setupAdmin(w);
      const v = (await wa.post('/vaults', { name: 'Reihe' })).body.vault.id;
      const file = path.join(w.dataDir, 'vaults', v, 'Groß.md');
      const big = 'lorem ipsum Garten\n'.repeat(40_000);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, big);
      const id = (await wa.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Groß.md').id;
      const ws = w.services.workspace as any;
      const ix = w.services.indexer;
      ws.opts.bigNoteIndexMs = 600_000;
      // A: an indexing that is still running (held at its start).
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const steps = ix.indexInSteps.bind(ix);
      ix.indexInSteps = async (...a: Parameters<typeof steps>) => {
        if (a[2].startsWith('Eins')) await gate;
        return steps(...a);
      };
      const c1 = 'Eins ' + big;
      fs.writeFileSync(file, c1);
      const a = ws.indexStored(v, id, 'Groß.md', c1, undefined);
      // The next store within the interval waits for the timer; a move indexes it now – after A.
      const c2 = 'Zwei [[Ziel]] ' + big;
      fs.writeFileSync(file, c2);
      await ws.indexStored(v, id, 'Groß.md', c2, undefined);
      let done = false;
      const pending = ws.indexPendingBig(v).then(() => (done = true));
      await Promise.race([pending, sleep(1500)]);
      expect(done).toBe(false); // before: the move went on while A was still running
      release();
      await pending;
      await a;
      ix.indexInSteps = steps;
      const body = w.services.db.get<{ body: string }>('SELECT body FROM note_fts WHERE rowid = (SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?)', v, 'Groß.md')!.body;
      expect(body.startsWith('Zwei [[Ziel]] ')).toBe(true);
      expect(ix.links(v).some((l) => l.src === 'Groß.md' && l.target === 'Ziel')).toBe(true);
    } finally {
      await w.close();
    }
  });

  it('a deleted large note leaves no pending indexing; a stale note is read again from disk', { timeout: 120_000 }, async () => {
    const w = await startServer({ watchFiles: false });
    try {
      const wa = await setupAdmin(w);
      const v = (await wa.post('/vaults', { name: 'Aufräumen' })).body.vault.id;
      const file = path.join(w.dataDir, 'vaults', v, 'Groß.md');
      const big = 'lorem ipsum Garten\n'.repeat(40_000);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, big);
      const id = (await wa.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Groß.md').id;
      const ws = w.services.workspace as any;
      ws.opts.bigNoteIndexMs = 600_000;
      await ws.indexStored(v, id, 'Groß.md', 'Eins ' + big, undefined);
      await ws.indexStored(v, id, 'Groß.md', 'Zwei ' + big, undefined); // within the interval: a timer
      expect(ws.bigIndexed.get(`${v}/${id}`)?.timer).toBeTruthy();
      expect((await wa.del(`/vaults/${v}/files?path=Groß.md`)).status).toBe(200);
      expect(ws.bigIndexed.has(`${v}/${id}`)).toBe(false);
      // onStale reads the note from disk.
      fs.writeFileSync(path.join(w.dataDir, 'vaults', v, 'Platte.md'), 'Holunder von der Platte');
      w.services.indexer.onStale!(v, 'Platte.md');
      await waitFor(async () => (await wa.get(`/vaults/${v}/search?q=Holunder`)).body.hits.length === 1, 60_000, 'read again');
    } finally {
      await w.close();
    }
  });
});
