import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withReviewSection, type TreeEntry } from '@vault/shared';
import { Database } from '../src/db.js';
import { changedNotes, keepReviewsFresh, REVIEW_CHECK_MAX, storedReview, storeReview, type ReviewDeps } from '../src/services/ai/note-ai.js';
import { setupAdmin, startServer, type Client, type TestServer } from './helpers.js';

// 2.19.1, B-23: more changed notes than the fingerprint reads: "In Tagesnotiz" must not make the review stale.

const DAY = Date.parse('2026-10-30T00:00:00Z');
const SECTION = '## Tagesrückblick (KI)\n\n- [[N1]]: x.\n';
const review = { day: '2026-10-30', since: 'today' as const, changed: 0, protected: 0, createdAt: 't', items: [], model: '' };

function setup(n: number) {
  const db = new Database(':memory:');
  db.run("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u','u','U','x','t')");
  const notes = new Map<string, { text: string; mtime: number }>();
  for (let i = 0; i < n; i++) notes.set(`N${i}.md`, { text: `Text ${i}`, mtime: DAY + 1000 + i });
  notes.set('Tag.md', { text: '# Tag', mtime: DAY + 500 });
  let reads = 0;
  const deps: ReviewDeps = {
    vaults: [{ id: 'v1', name: 'V' }],
    tree: async () => new Map([...notes].map(([p, x]): [string, TreeEntry] => [p, { path: p, type: 'file', mtime: x.mtime }])),
    locked: () => () => false,
    readText: async (_v, p) => {
      reads++;
      return notes.get(p)?.text ?? null;
    },
    db,
  };
  const insert = () => notes.set('Tag.md', { text: withReviewSection(notes.get('Tag.md')!.text, SECTION), mtime: DAY + 10_000_000 });
  return { db, deps, notes, insert, reads: () => reads };
}
const RANGE = [{ since: 'today' as const, day: review.day, start: DAY }];
const TARGET = { vaultId: 'v1', path: 'Tag.md' };

describe('the review over many notes (B-23)', () => {
  it('the suspicion holds: the written note shifts the window, the fingerprint tips', async () => {
    const s = setup(REVIEW_CHECK_MAX + 5);
    const before = (await changedNotes(s.deps, DAY)).fingerprint;
    s.insert();
    expect((await changedNotes(s.deps, DAY)).fingerprint).not.toBe(before);
  });

  it('a review up to date before stays up to date after, without reading more than the window per look', async () => {
    const s = setup(REVIEW_CHECK_MAX + 5);
    storeReview(s.db, 'u', review, (await changedNotes(s.deps, DAY)).fingerprint);
    await keepReviewsFresh(s.deps, 'u', TARGET, RANGE, async () => (s.insert(), { created: false }));
    const look = s.reads();
    const now = await changedNotes(s.deps, DAY);
    expect(s.reads() - look).toBeLessThanOrEqual(REVIEW_CHECK_MAX);
    expect(storedReview(s.db, 'u', 'today', review.day)!.fingerprint).toBe(now.fingerprint);
  });

  it('what someone else changes while it is written keeps the review stale (K3): another note, or the note itself', async () => {
    for (const other of [(n: ReturnType<typeof setup>) => n.notes.set('N0.md', { text: 'neu', mtime: DAY + 20_000_000 }), (n: ReturnType<typeof setup>) => n.notes.set('Tag.md', { text: `${n.notes.get('Tag.md')!.text}\nGetippt`, mtime: DAY + 20_000_000 })]) {
      const s = setup(REVIEW_CHECK_MAX + 5);
      const first = (await changedNotes(s.deps, DAY)).fingerprint;
      storeReview(s.db, 'u', review, first);
      await keepReviewsFresh(s.deps, 'u', TARGET, RANGE, async () => {
        s.insert();
        other(s);
        return { created: false };
      });
      expect(storedReview(s.db, 'u', 'today', review.day)!.fingerprint).toBe(first);
    }
  });

  it('a note another device made while it was written is a change; one this write made is not (R6 K3)', async () => {
    for (const created of [false, true]) {
      const s = setup(REVIEW_CHECK_MAX + 5);
      s.notes.delete('Tag.md');
      const first = (await changedNotes(s.deps, DAY)).fingerprint;
      storeReview(s.db, 'u', review, first);
      await keepReviewsFresh(s.deps, 'u', TARGET, RANGE, async () => {
        s.notes.set('Tag.md', { text: `# Vom Handy\n\nGetippt\n\n${SECTION}`, mtime: DAY + 10_000_000 });
        return { created };
      });
      const stored = storedReview(s.db, 'u', 'today', review.day)!.fingerprint;
      if (created) expect(stored).toBe((await changedNotes(s.deps, DAY)).fingerprint);
      else expect(stored).toBe(first);
    }
  });

  it('a failing comparison after the write leaves it stale and still reports success (R6 K4); so does one before', async () => {
    const s = setup(REVIEW_CHECK_MAX + 5);
    const first = (await changedNotes(s.deps, DAY)).fingerprint;
    storeReview(s.db, 'u', review, first);
    let broken = false;
    const deps = { ...s.deps, readText: (v: string, p: string) => (broken ? Promise.reject(new Error('EIO')) : s.deps.readText(v, p)) };
    const after = await keepReviewsFresh(deps, 'u', TARGET, RANGE, async () => {
      s.insert();
      broken = true;
      return { created: false };
    });
    expect(after).toEqual({ created: false });
    expect(storedReview(s.db, 'u', 'today', review.day)!.fingerprint).toBe(first);
    let wrote = false;
    await keepReviewsFresh(deps, 'u', TARGET, RANGE, async () => {
      wrote = true;
      return { created: false };
    });
    expect(wrote).toBe(true);
  });

  it('each pass reads a note once, also for both ranges (K4)', async () => {
    const s = setup(REVIEW_CHECK_MAX + 5);
    const fp = (await changedNotes(s.deps, DAY)).fingerprint;
    storeReview(s.db, 'u', review, fp);
    storeReview(s.db, 'u', { ...review, since: 'yesterday' }, fp);
    const look = s.reads();
    await keepReviewsFresh(s.deps, 'u', TARGET, [...RANGE, { since: 'yesterday', day: review.day, start: DAY }], async () => (s.insert(), { created: false }));
    expect(s.reads() - look).toBeLessThanOrEqual(2 * (REVIEW_CHECK_MAX + 2));
    expect(storedReview(s.db, 'u', 'yesterday', review.day)!.fingerprint).toBe((await changedNotes(s.deps, DAY)).fingerprint);
  });

  it('a real change afterwards still shows; a review already stale before stays stale', async () => {
    const s = setup(REVIEW_CHECK_MAX + 5);
    storeReview(s.db, 'u', review, (await changedNotes(s.deps, DAY)).fingerprint);
    await keepReviewsFresh(s.deps, 'u', TARGET, RANGE, async () => (s.insert(), { created: false }));
    s.notes.set('N0.md', { text: 'neu', mtime: DAY + 20_000_000 });
    expect(storedReview(s.db, 'u', 'today', review.day)!.fingerprint).not.toBe((await changedNotes(s.deps, DAY)).fingerprint);
    const stale = storedReview(s.db, 'u', 'today', review.day)!.fingerprint;
    await keepReviewsFresh(s.deps, 'u', TARGET, RANGE, async () => (s.insert(), { created: false }));
    expect(storedReview(s.db, 'u', 'today', review.day)!.fingerprint).toBe(stale);
  });
});

describe('over the API (B-23, the repro of the E2E run)', () => {
  let server: TestServer;
  let admin: Client;
  beforeAll(async () => {
    server = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(server);
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, memory: false, autoTitle: false });
  });
  afterAll(() => server?.close());

  it('"In Tagesnotiz" with more changed notes than the window: not stale after it, nor when a later look comes', async () => {
    const vault = (await admin.post('/vaults', { name: 'Viele' })).body.vault.id as string;
    await admin.post(`/vaults/${vault}/files`, { path: 'Tag.md', type: 'file', content: '# Tag\n' });
    for (let i = 0; i < REVIEW_CHECK_MAX + 3; i++) await admin.post(`/vaults/${vault}/files`, { path: `N${i}.md`, type: 'file', content: `Text ${i}` });
    const state = async () => (await admin.get('/ai/daily-review?since=today&timeZone=UTC')).body;
    expect((await admin.post('/ai/daily-review', { since: 'today', timeZone: 'UTC' })).status).toBe(200);
    expect((await state()).stale).toBe(false);
    expect((await admin.post('/ai/daily-review/insert', { vaultId: vault, path: 'Tag.md', since: 'today', timeZone: 'UTC' })).status).toBe(200);
    expect((await state()).stale).toBe(false);
    // A real change still counts.
    await admin.post(`/vaults/${vault}/files`, { path: 'Neu.md', type: 'file', content: 'Neu' });
    expect((await state()).stale).toBe(true);
  }, 60_000);
});
