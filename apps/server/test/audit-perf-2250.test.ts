import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_AREAS, type AuditEntryDTO } from '@vault/shared';
import { auditAreaSql, auditCsv, auditCsvStream } from '../src/services/audit-log.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25, Prüfrunde Performance (R3-P04): Admin › Protokoll with many rows – the CSV export lets the event loop run
 * between pages, area filters walk the ids instead of sorting the whole area, the text search reads the people once,
 * and the hourly retention only walks to the row limit when there are more rows.
 */

let server: TestServer;
let admin: Client;
let leaId: string;

const insertMany = (n: number, action: (i: number) => string, userId: string | null = null) => {
  const db = server.services.db;
  db.transaction(() => {
    for (let i = 0; i < n; i++) db.run('INSERT INTO audit_log (at, user_id, action, target, details) VALUES (?, ?, ?, NULL, ?)', new Date().toISOString(), userId, action(i), JSON.stringify({ n: i }));
  });
};

beforeAll(async () => {
  server = await startServer({ loginRateLimit: 1000 });
  admin = await setupAdmin(server);
  const lea = await createUser(admin, server, 'lea', { displayName: 'Lea Zimmermann' });
  leaId = (await lea.get('/auth/me')).body.user.id;
});
afterAll(async () => {
  await server.close();
});

describe('audit log with many rows (R3-P04)', () => {
  it('the CSV stream gives the event loop a turn between pages, with the same text as auditCsv', async () => {
    insertMany(2500, (i) => (i % 2 ? 'login' : 'vault.create'));
    let ticks = 0;
    let run = true;
    const tick = () => {
      ticks++;
      if (run) setImmediate(tick);
    };
    setImmediate(tick);
    const seen: number[] = [];
    let text = '';
    for await (const chunk of auditCsvStream(server.services.db, {})) {
      seen.push(ticks);
      text += chunk;
    }
    run = false;
    // Header + at least 3 pages of 1000: other work ran between every two of them.
    expect(seen.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThan(seen[i - 1]);
    expect(text).toBe([...auditCsv(server.services.db, {})].join(''));
  });

  it('area filters page along the ids (no index on the action, no sort of the whole area)', () => {
    const db = server.services.db;
    for (const area of AUDIT_AREAS) {
      const [sql, params] = auditAreaSql(area);
      const plan = db.all<{ detail: string }>(`EXPLAIN QUERY PLAN SELECT a.id FROM audit_log a WHERE ${sql} ORDER BY a.id DESC LIMIT 201`, ...params).map((r) => r.detail).join(' | ');
      expect(plan, area).not.toMatch(/TEMP B-TREE|audit_log_action/);
    }
  });

  it('the text search still finds by user name and display name (people read once), not the system rows', async () => {
    insertMany(3, () => 'vault.update', leaId);
    insertMany(2, () => 'settings.update', null);
    const byName = async (q: string) => ((await admin.get(`/admin/audit?q=${encodeURIComponent(q)}&limit=1000`)).body as { entries: AuditEntryDTO[] }).entries;
    for (const q of ['Zimmermann', 'lea']) {
      const hits = await byName(q);
      expect(hits.filter((e) => e.action === 'vault.update')).toHaveLength(3);
      expect(hits.every((e) => e.userId === leaId || JSON.stringify(e.details ?? '').toLowerCase().includes(q.toLowerCase()) || (e.target ?? '').includes(q))).toBe(true);
    }
    expect(await byName('Zimmermann%_')).toEqual([]);
  });

  it('retention by rows: nothing to do below the limit, cut to the newest above it', async () => {
    const db = server.services.db;
    const count = () => Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n);
    const n = count();
    expect(await server.services.users.pruneAudit(0, n)).toBe(0);
    expect(count()).toBe(n);
    const newest = db.get<{ id: number }>('SELECT MAX(id) AS id FROM audit_log')!.id;
    expect(await server.services.users.pruneAudit(0, 10)).toBe(n - 10);
    expect(count()).toBe(10);
    expect(db.get<{ id: number }>('SELECT MAX(id) AS id FROM audit_log')!.id).toBe(newest);
  });

  it('large deletions run in batches with a turn of the event loop between them, same result (R3-P05)', async () => {
    const db = server.services.db;
    const users = server.services.users;
    const count = () => Number(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n);
    const old = new Date(Date.now() - 400 * 86400_000).toISOString();
    db.transaction(() => {
      for (let i = 0; i < 2300; i++) db.run('INSERT INTO audit_log (at, user_id, action) VALUES (?, NULL, ?)', old, 'alt');
    });
    insertMany(2200, () => 'neu');
    const before = count();
    const keep = db.all<{ id: number }>("SELECT id FROM audit_log WHERE action <> 'alt' ORDER BY id DESC LIMIT 1000").map((r) => r.id);

    let ticks = 0;
    let run = true;
    const tick = () => {
      ticks++;
      if (run) setImmediate(tick);
    };
    setImmediate(tick);
    const at: number[] = [];
    // Watch every batch: the DELETE statements of the prune, with the ticks seen so far.
    const orig = db.run.bind(db);
    db.run = ((sql: string, ...params: unknown[]) => {
      if (/^DELETE FROM audit_log/.test(sql)) at.push(ticks);
      return orig(sql, ...(params as never[]));
    }) as typeof db.run;
    let removed: number;
    try {
      removed = await users.pruneAudit(365, 1000, 500);
    } finally {
      db.run = orig;
      run = false;
    }
    // 2300 old rows: 5 batches (the last one short); then the 1200+ rows over 1000: 3 batches – other work ran in between.
    expect(at.length).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < at.length; i++) expect(at[i]).toBeGreaterThan(at[i - 1]);
    expect(removed).toBe(before - 1000);
    expect(count()).toBe(1000);
    expect(db.all<{ id: number }>('SELECT id FROM audit_log ORDER BY id DESC').map((r) => r.id)).toEqual(keep);
    expect(db.get("SELECT 1 FROM audit_log WHERE action = 'alt'")).toBeUndefined();
  });

  it('one retention run at a time (the hourly timer skips while one runs)', async () => {
    const users = server.services.users;
    server.services.db.transaction(() => {
      for (let i = 0; i < 30; i++) server.services.db.run("INSERT INTO audit_log (at, user_id, action) VALUES (?, NULL, 'x')", new Date().toISOString());
    });
    const first = users.pruneAudit(0, 5, 10);
    expect(await users.pruneAudit(0, 5, 10)).toBe(0);
    expect(await first).toBeGreaterThan(0);
    expect(Number(server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n)).toBe(5);
  });
});
