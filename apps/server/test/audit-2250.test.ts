import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditArea, AUDIT_LABELS, effectiveAuditDays, type AuditEntryDTO } from '@vault/shared';
import { auditAreaSql, csvCell, LoginFailures } from '../src/services/audit-log.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25 (E7): Administration → Protokoll → Ereignisse – filters on the server (area, user, time, text), paging by id,
 * CSV export (all matching rows, CSV injection defused, streamed), retention (setting + AUDIT_RETENTION_DAYS cap) and
 * failed sign-ins summed up per address and minute.
 */

let server: TestServer;
let admin: Client;
let lea: Client;
let leaId: string;

const get = async (q: string): Promise<{ entries: AuditEntryDTO[]; next: number | null }> => {
  const r = await admin.get(`/admin/audit${q}`);
  expect(r.status).toBe(200);
  return r.body;
};
const insert = (at: string, userId: string | null, action: string, target: string | null = null, details: unknown = null) =>
  server.services.db.run('INSERT INTO audit_log (at, user_id, action, target, details) VALUES (?, ?, ?, ?, ?)', at, userId, action, target, details === null ? null : JSON.stringify(details));

beforeAll(async () => {
  server = await startServer({ loginRateLimit: 1000 });
  admin = await setupAdmin(server);
  lea = await createUser(admin, server, 'lea');
  leaId = (await lea.get('/auth/me')).body.user.id;
});
afterAll(() => server.close());

describe('areas', () => {
  it('maps codes to areas, the SQL agrees with auditArea', () => {
    expect(auditArea('login')).toBe('auth');
    expect(auditArea('login.failed')).toBe('auth');
    expect(auditArea('password.change')).toBe('auth');
    expect(auditArea('group.member.add')).toBe('users');
    expect(auditArea('vault.member.set')).toBe('vaults');
    expect(auditArea('protection.unlock')).toBe('vaults');
    expect(auditArea('ai.folder.share')).toBe('ai');
    expect(auditArea('ai.schedule.admin.stop')).toBe('schedules');
    expect(auditArea('settings.update')).toBe('server');
    expect(auditArea('setup')).toBe('server');
    expect(auditArea('something.new')).toBe('server');
    // Every known code: the SQL of its area matches it, no other area's SQL does.
    const db = server.services.db;
    for (const code of [...Object.keys(AUDIT_LABELS), 'something.new', 'loginx', 'ai']) {
      const areas = (['auth', 'users', 'vaults', 'ai', 'schedules', 'server'] as const).filter((a) => {
        const [sql, params] = auditAreaSql(a);
        return !!db.get(`SELECT 1 FROM (SELECT ? AS action) a WHERE ${sql}`, code, ...params);
      });
      expect(areas, code).toEqual([auditArea(code)]);
    }
  });
});

describe('query', () => {
  it('filters by area, user, time and text; pages by id; stays compatible with ?limit=', async () => {
    const t0 = Date.now() - 3 * 86400_000;
    const iso = (h: number) => new Date(t0 + h * 3600_000).toISOString();
    insert(iso(1), leaId, 'vault.create', null, { name: 'Garten' });
    insert(iso(2), leaId, 'ai.schedule.admin.pause', null, { name: 'Inbox sortieren' });
    insert(iso(3), null, 'login.failed', null, { ip: '10.0.0.9', username: 'mallory', attempts: 1 });
    insert(iso(4), leaId, 'group.member.add', null, { note: '100% sicher_' });
    const mark = (await get('?limit=1')).entries[0].id;
    expect((await get('?area=schedules&q=Inbox')).entries.map((e) => e.action)).toEqual(['ai.schedule.admin.pause']);
    expect((await get('?area=auth&q=mallory')).entries.map((e) => [e.action, e.area, e.username])).toEqual([['login.failed', 'auth', null]]);
    expect((await get(`?user=${leaId}&area=vaults`)).entries.every((e) => e.userId === leaId && e.area === 'vaults')).toBe(true);
    expect((await get('?user=system&q=mallory')).entries).toHaveLength(1);
    // German name of the action counts: "Anmeldung fehlgeschlagen".
    expect((await get('?q=Anmeldung%20fehlgeschlagen&q2=x')).entries.some((e) => e.action === 'login.failed')).toBe(true);
    // % and _ are text, not wildcards.
    expect((await get('?q=100%25%20sicher_')).entries.map((e) => e.action)).toEqual(['group.member.add']);
    expect((await get('?q=%25%25%25nix')).entries).toEqual([]);
    // Time.
    const range = await get(`?from=${encodeURIComponent(iso(1.5))}&to=${encodeURIComponent(iso(3.5))}`);
    expect(range.entries.map((e) => e.action)).toEqual(['login.failed', 'ai.schedule.admin.pause']);
    // Broken values: ignored, not an error.
    expect((await admin.get('/admin/audit?from=gestern&area=nix&before=abc')).status).toBe(200);
    // Paging: 2 per page, the cursor goes on, nothing twice.
    const p1 = await get('?limit=2');
    expect(p1.entries).toHaveLength(2);
    expect(p1.next).toBe(p1.entries[1].id);
    const p2 = await get(`?limit=2&before=${p1.next}`);
    expect(p2.entries[0].id).toBeLessThan(p1.entries[1].id);
    const ids = new Set<number>();
    let before: number | null = null;
    do {
      const page: { entries: AuditEntryDTO[]; next: number | null } = await get(`?limit=3${before ? `&before=${before}` : ''}`);
      for (const e of page.entries) {
        expect(ids.has(e.id)).toBe(false);
        ids.add(e.id);
      }
      before = page.next;
    } while (before);
    expect(ids.has(mark)).toBe(true);
    // Compatible: limit clamped like 2.24 (A1-13), `username` still there.
    expect((await get('?limit=-1')).entries).toHaveLength(1);
    expect((await get('?limit=1')).entries[0]).toHaveProperty('username');
  });

  it('target names: user, vault, group, task resolved; unknown ids stay ids', async () => {
    const vault = (await lea.post('/vaults', { name: 'Rezepte' })).body.vault.id;
    insert(new Date().toISOString(), leaId, 'vault.member.set', vault, { role: 'viewer' });
    insert(new Date().toISOString(), null, 'user.update', leaId);
    insert(new Date().toISOString(), null, 'vault.delete', 'weg-123');
    const [gone, user, v] = (await get('?limit=3')).entries;
    expect(v.targetName).toBe('Rezepte');
    expect(user.targetName).toBe('lea (@lea)');
    expect(gone.targetName).toBeNull();
    expect(gone.target).toBe('weg-123');
  });
});

describe('CSV', () => {
  it('defuses formulas and quotes every cell', () => {
    expect(csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    for (const c of ['+1', '-1', '@SUM(A1)', '\tx', '\rx']) expect(csvCell(c).startsWith(`"'`)).toBe(true);
    expect(csvCell('normal, mit Komma\nund Zeile')).toBe('"normal, mit Komma\nund Zeile"');
    expect(csvCell(null)).toBe('""');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
  });

  it('exports all entries of the filters (not only a page), with header, area, German label, code; logs the export', async () => {
    insert(new Date().toISOString(), leaId, 'vault.update', null, { name: '=cmd|/C calc!A0' });
    for (let i = 0; i < 1200; i++) insert(new Date(Date.now() - 86400_000 - i).toISOString(), null, 'login.failed', null, { ip: '10.1.1.1', attempts: i });
    const r = await admin.req('GET', '/admin/audit.csv?area=auth', undefined, true);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/csv/);
    expect(r.headers.get('content-disposition')).toMatch(/attachment; filename="protokoll-\d{4}-\d{2}-\d{2}\.csv"/);
    const text = (r.body as Buffer).toString('utf8');
    const lines = text.split('\r\n').filter(Boolean);
    expect(lines[0]).toBe('﻿"Zeit (UTC)","Benutzer","Bereich","Aktion","Aktions-Code","Ziel","Details"');
    // More than one page of 1000.
    expect(lines.filter((l) => l.includes('"login.failed"')).length).toBeGreaterThanOrEqual(1200);
    expect(lines.every((l, i) => i === 0 || l.includes('"Anmeldung & Sitzungen"'))).toBe(true);
    expect(text).toContain('"System","Anmeldung & Sitzungen","Anmeldung fehlgeschlagen","login.failed"');
    expect(text).not.toContain('vault.update');
    const all = (await admin.req('GET', '/admin/audit.csv?q=calc', undefined, true)).body.toString('utf8');
    // The details cell starts with { – no formula; a cell that starts with = gets the apostrophe.
    expect(all).toContain('"Vaults & Teilen","Vault geändert","vault.update"');
    expect(all).toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/);
    expect((await get('?limit=1')).entries[0]).toMatchObject({ action: 'audit.export', details: { q: 'calc' } });
  });

  it('stops at the limit and says so', async () => {
    const { auditCsv } = await import('../src/services/audit-log.js');
    const out = [...auditCsv(server.services.db, {}, 5)].join('');
    const lines = out.split('\r\n').filter(Boolean);
    expect(lines).toHaveLength(1 + 5 + 1);
    expect(lines.at(-1)).toMatch(/gekürzt nach 5 Einträgen/);
  });
});

describe('retention', () => {
  it('effective days: setting, capped by AUDIT_RETENTION_DAYS; 0 = unlimited', () => {
    expect(effectiveAuditDays(365, null)).toBe(365);
    expect(effectiveAuditDays(0, null)).toBe(0);
    expect(effectiveAuditDays(365, 180)).toBe(180);
    expect(effectiveAuditDays(90, 180)).toBe(90);
    expect(effectiveAuditDays(0, 180)).toBe(180);
    expect(effectiveAuditDays(30, 0)).toBe(30);
  });

  it('default 365 days, set in Admin › Server, shown with the cap; hourly prune uses it', async () => {
    expect((await admin.get('/admin/settings')).body.settings.auditRetentionDays).toBe(365);
    expect((await admin.get('/admin/audit/retention')).body).toMatchObject({ setting: 365, envDays: null, effectiveDays: 365, maxRows: 200_000 });
    expect((await admin.put('/admin/settings', { auditRetentionDays: 30 })).status).toBe(200);
    expect((await admin.put('/admin/settings', { auditRetentionDays: -1 })).status).toBe(400);
    expect((await admin.get('/admin/audit/retention')).body.effectiveDays).toBe(30);
    // The public /info does not tell it.
    expect((await new Client(server.url).get('/info')).body).not.toHaveProperty('auditRetentionDays');
    insert(new Date(Date.now() - 40 * 86400_000).toISOString(), null, 'alt-40');
    insert(new Date(Date.now() - 20 * 86400_000).toISOString(), null, 'alt-20');
    const { users, config } = server.services;
    await users.pruneAudit(effectiveAuditDays(users.getSettings().auditRetentionDays, config.auditRetentionDays), config.auditMaxRows);
    expect(server.services.db.get("SELECT 1 FROM audit_log WHERE action = 'alt-40'")).toBeUndefined();
    expect(server.services.db.get("SELECT 1 FROM audit_log WHERE action = 'alt-20'")).toBeTruthy();
    await admin.put('/admin/settings', { auditRetentionDays: 365 });
  });

  it('AUDIT_RETENTION_DAYS caps the setting', async () => {
    const capped = await startServer({ auditRetentionDays: 90 });
    try {
      const a = await setupAdmin(capped);
      expect((await a.get('/admin/audit/retention')).body).toMatchObject({ setting: 365, envDays: 90, effectiveDays: 90 });
    } finally {
      await capped.close();
    }
  });
});

describe('failed sign-ins', () => {
  it('the first of a minute at once, the rest of the minute as one entry; no password', () => {
    const written: Record<string, unknown>[] = [];
    let t = 1_000_000;
    const f = new LoginFailures((d) => written.push(d), () => t);
    f.record('10.0.0.1', 'admin');
    expect(written).toEqual([{ ip: '10.0.0.1', username: 'admin', attempts: 1 }]);
    for (let i = 0; i < 500; i++) {
      t += 100;
      f.record('10.0.0.1', i % 2 ? 'admin' : `user${i}`);
    }
    // A brute-force wave of 50 s: still one entry.
    expect(written).toHaveLength(1);
    t += 15_000;
    f.flush();
    expect(written).toHaveLength(2);
    expect(written[1]).toMatchObject({ ip: '10.0.0.1', attempts: 500, summary: true, seconds: 60 });
    expect((written[1].usernames as string[]).length).toBe(10);
    expect(written[1].moreUsernames).toBeGreaterThan(0);
    // Next minute: again one at once.
    f.record('10.0.0.1', 'admin');
    expect(written).toHaveLength(3);
    f.close();
  });

  it('many addresses: one entry each up to 100, the rest in one', () => {
    const written: Record<string, unknown>[] = [];
    let t = 0;
    const f = new LoginFailures((d) => written.push(d), () => t);
    for (let i = 0; i < 1000; i++) f.record(`10.0.${i >> 8}.${i & 255}`, 'root');
    expect(written).toHaveLength(100);
    t += 61_000;
    f.flush();
    expect(written).toHaveLength(101);
    expect(written[100]).toMatchObject({ ip: '*', addresses: 900, attempts: 900 });
    f.close();
  });

  it('the login route logs `login.failed` with the name tried (never the password), area auth', async () => {
    const before = (await get('?limit=1')).entries[0].id;
    for (let i = 0; i < 3; i++) expect((await new Client(server.url).post('/auth/login', { username: 'Lea\u0007 ', password: 'falsch-geheim-123' })).status).toBe(401);
    expect((await new Client(server.url).post('/auth/login', { username: 'niemand', password: 'falsch-geheim-123' })).status).toBe(401);
    const rows = server.services.db.all<{ action: string; details: string; user_id: string | null }>('SELECT action, details, user_id FROM audit_log WHERE id > ?', before);
    const failed = rows.filter((r) => r.action === 'login.failed');
    // One address (127.0.0.1): the first at once, the others wait for the end of the minute.
    expect(failed).toHaveLength(1);
    expect(JSON.parse(failed[0].details)).toMatchObject({ username: 'lea', attempts: 1 });
    expect(failed[0].user_id).toBeNull();
    expect(JSON.stringify(rows)).not.toContain('falsch-geheim');
    // Successful sign-in: no failure entry.
    await new Client(server.url).login('lea', 'lea-password');
  });
});
