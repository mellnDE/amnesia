import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ArgonGate } from '../src/services/argon-gate.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * Audit 2026-11-06, area 1 (docs/plans/2026-11-06-pruefung/runde1-auth.md): A1-01 … A1-16, FINDINGS S-120 … S-129.
 */
let server: TestServer;
let admin: Client;
let ids: Record<string, string>;

const idOf = async (name: string) => (await admin.get('/admin/users')).body.users.find((u: any) => u.username === name).id as string;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  ids = {};
});

afterAll(async () => {
  await server?.close();
});

describe('A1-01: password change shares the re-auth budget', () => {
  it('wrong current passwords count together with the archive unlock and are throttled', async () => {
    const pia = await createUser(admin, server, 'pia');
    await pia.put('/auth/me/archive-lock', { mode: 'password', currentPassword: 'pia-password' });
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await pia.post('/auth/password', { currentPassword: `falsch-${i}`, newPassword: 'neues-passwort-1' })).status);
    for (let i = 0; i < 2; i++) statuses.push((await pia.post('/archive/unlock', { secret: `falsch-${i}` })).status);
    expect(statuses).toEqual([400, 400, 400, 400, 400]);
    // The budget is used up: the right password is refused as well, on every re-auth path.
    expect((await pia.post('/auth/password', { currentPassword: 'pia-password', newPassword: 'neues-passwort-1' })).status).toBe(429);
    expect((await pia.post('/archive/unlock', { secret: 'pia-password' })).status).toBe(429);
    expect((await pia.put('/auth/me/archive-lock', { mode: 'none', currentPassword: 'pia-password' })).status).toBe(429);
    // The password is unchanged.
    await new Client(server.url).login('pia', 'pia-password');
  });

  it('parallel guesses cannot pass the limit (counted before the check)', async () => {
    const paul = await createUser(admin, server, 'paul');
    const tries = await Promise.all(Array.from({ length: 12 }, (_, i) => paul.post('/auth/password', { currentPassword: `falsch-${i}`, newPassword: 'neues-passwort-1' })));
    expect(tries.filter((r) => r.status === 400).length).toBeLessThanOrEqual(5);
    expect(tries.every((r) => r.status === 400 || r.status === 429)).toBe(true);
  });

  it('the current password has a length limit; a right answer still works', async () => {
    const ria = await createUser(admin, server, 'ria');
    expect((await ria.post('/auth/password', { currentPassword: 'x'.repeat(257), newPassword: 'neues-passwort-1' })).status).toBe(400);
    expect((await ria.post('/auth/password', { currentPassword: 'ria-password', newPassword: 'neues-passwort-1' })).status).toBe(200);
    await new Client(server.url).login('ria', 'neues-passwort-1');
  });
});

describe('A1-02: argon2 runs through a bounded gate; failed logins are limited per IP', () => {
  it('the gate runs at most `concurrency` at once and refuses beyond the queue or the wait', async () => {
    const gate = new ArgonGate(2, 3, 200);
    let running = 0;
    let peak = 0;
    const job = () =>
      gate.run(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 50));
        running--;
        return 1;
      });
    const results = await Promise.allSettled(Array.from({ length: 8 }, job));
    expect(peak).toBe(2);
    expect(results.filter((r) => r.status === 'fulfilled').length).toBe(5);
    expect(results.filter((r) => r.status === 'rejected').every((r) => (r as PromiseRejectedResult).reason.status === 429)).toBe(true);
    // Waiting longer than allowed → 429, and the slot comes back afterwards.
    const slow = new ArgonGate(1, 5, 50);
    const first = slow.run(() => new Promise((r) => setTimeout(r, 200)));
    await expect(slow.run(async () => 1)).rejects.toMatchObject({ status: 429 });
    await first;
    expect(slow.load).toBe(0);
    expect(await slow.run(async () => 2)).toBe(2);
  });

  it('invented user names from one address hit the per-IP limit; a successful login does not count', async () => {
    // A server of its own: the address stays blocked for a while afterwards.
    const own = await startServer({ loginIpFailureLimit: 8 });
    try {
      await setupAdmin(own);
      const tomas = new Client(own.url);
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await tomas.post('/auth/login', { username: `gibtsnicht-${i}`, password: 'x' })).status);
      // Successful logins in between give their attempt back.
      for (let i = 0; i < 5; i++) await new Client(own.url).login('admin', 'admin-password');
      for (let i = 4; i < 8; i++) statuses.push((await tomas.post('/auth/login', { username: `gibtsnicht-${i}`, password: 'x' })).status);
      expect(statuses).toEqual(Array(8).fill(401));
      expect((await tomas.post('/auth/login', { username: 'noch-einer', password: 'x' })).status).toBe(429);
    } finally {
      await own.close();
    }
  });
});

describe('A1-03 / A1-04: deleting users with vaults, transfer by the admin', () => {
  it('a refused delete has no side effects (the Claude sign-out runs only after every check)', async () => {
    const olga = await createUser(admin, server, 'olga', { capabilities: ['vault.create'] });
    ids.olga = await idOf('olga');
    await olga.post('/vaults', { name: 'Olgas Vault' });
    const spy = vi.spyOn(server.services.ai, 'ownerDeleted');
    expect((await admin.del(`/admin/users/${ids.olga}`)).status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
    // A transfer to a disabled or unknown account is refused before anything happens, too.
    await createUser(admin, server, 'zoe');
    ids.zoe = await idOf('zoe');
    await admin.patch(`/admin/users/${ids.zoe}`, { disabled: true });
    expect((await admin.del(`/admin/users/${ids.olga}?transferTo=${ids.zoe}`)).status).toBe(400);
    expect((await admin.del(`/admin/users/${ids.olga}?transferTo=nope`)).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('only admins transfer; the receiver owns the vaults, the admin gains no access', async () => {
    const um = await createUser(admin, server, 'um', { capabilities: ['user.manage'] });
    await createUser(admin, server, 'nina');
    ids.nina = await idOf('nina');
    expect((await um.post(`/admin/users/${ids.olga}/transfer-vaults`, { to: ids.nina })).status).toBe(403);
    expect((await um.del(`/admin/users/${ids.olga}?transferTo=${ids.nina}`)).status).toBe(403);
    expect((await admin.post(`/admin/users/${ids.olga}/transfer-vaults`, { to: ids.olga })).status).toBe(400);
    const r = await admin.post(`/admin/users/${ids.olga}/transfer-vaults`, { to: ids.nina });
    expect(r.body).toEqual({ transferred: 1 });
    const vault = (await admin.get('/admin/vaults')).body.vaults.find((v: any) => v.name === 'Olgas Vault');
    expect(vault.owner.id).toBe(ids.nina);
    expect((await admin.get(`/vaults/${vault.id}`)).status).toBe(404);
    const audit = (await admin.get('/admin/audit?limit=20')).body.entries;
    expect(audit.some((e: any) => e.action === 'user.vaults.transfer' && e.target === ids.olga)).toBe(true);
    // Now the account can be deleted.
    expect((await admin.del(`/admin/users/${ids.olga}`)).status).toBe(200);
  });

  it('delete with transferTo moves the vaults and deletes in one step', async () => {
    const max = await createUser(admin, server, 'max', { capabilities: ['vault.create'] });
    const v = (await max.post('/vaults', { name: 'Max Vault' })).body.vault.id;
    const maxId = await idOf('max');
    expect((await admin.del(`/admin/users/${maxId}?transferTo=${ids.nina}`)).status).toBe(200);
    const nina = new Client(server.url);
    await nina.login('nina', 'nina-password');
    expect((await nina.get(`/vaults/${v}`)).body.vault.role).toBe('owner');
  });
});

describe('A1-05: group sharing needs vault.share and respects allow_invites', () => {
  it('a group manager without vault.share cannot link own vaults; users who decline invitations are not added', async () => {
    const gm = await createUser(admin, server, 'gm', { capabilities: ['group.manage', 'vault.create'] });
    const gid = (await gm.post('/admin/groups', { name: 'Team-A1-05' })).body.group.id;
    const own = (await gm.post('/vaults', { name: 'GM Vault' })).body.vault.id;
    expect((await gm.put(`/admin/groups/${gid}/vaults/${own}`, { role: 'editor' })).status).toBe(403);
    const shy = await createUser(admin, server, 'shy');
    await shy.patch('/auth/me', { allowInvites: false });
    const shyId = await idOf('shy');
    expect((await gm.put(`/admin/groups/${gid}/members/${shyId}`)).status).toBe(403);
    expect((await admin.put(`/admin/groups/${gid}/members/${shyId}`)).status).toBe(403);
    expect((await gm.put(`/admin/groups/${gid}/members/${ids.nina}`)).status).toBe(200);
  });
});

describe('A1-06 / A1-13: audit log', () => {
  it('blocked unlock attempts are logged once per window; the limit is clamped', async () => {
    const lea = await createUser(admin, server, 'lea');
    await lea.put('/auth/me/archive-lock', { mode: 'pin', pin: '135790', currentPassword: 'lea-password' });
    const before = (await admin.get('/admin/audit?limit=1')).body.entries[0].id;
    for (let i = 0; i < 20; i++) await lea.post('/archive/unlock', { secret: '000000' });
    const rows = server.services.db.all('SELECT action FROM audit_log WHERE id > ?', before).map((r) => r.action);
    expect(rows.filter((a) => a === 'archive.unlock.failed')).toHaveLength(5);
    expect(rows.filter((a) => a === 'archive.unlock.blocked')).toHaveLength(1);
    expect((await admin.get('/admin/audit?limit=-1')).body.entries).toHaveLength(1);
    expect((await admin.get('/admin/audit?limit=0')).body.entries.length).toBeGreaterThan(1);
  });

  it('retention removes old entries and keeps at most maxRows', async () => {
    const { db, users } = server.services;
    db.run("INSERT INTO audit_log (at, user_id, action) VALUES ('2000-01-01T00:00:00.000Z', NULL, 'alt')");
    await users.pruneAudit(180, 0);
    expect(db.get("SELECT 1 FROM audit_log WHERE action = 'alt'")).toBeUndefined();
    for (let i = 0; i < 5; i++) users.audit(null, `neu-${i}`);
    await users.pruneAudit(0, 3);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM audit_log')!.n).toBe(3);
    expect(db.all('SELECT action FROM audit_log ORDER BY id').map((r) => r.action)).toEqual(['neu-2', 'neu-3', 'neu-4']);
  });
});

describe('A1-07 / A1-08 / A1-09: races', () => {
  it('concurrent creation of one user name: one 200, the others 409', async () => {
    const res = await Promise.all(Array.from({ length: 3 }, () => admin.post('/admin/users', { username: 'race', password: 'race-password' })));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409, 409]);
  });

  it('two concurrent setups create one admin', async () => {
    const fresh = await startServer();
    try {
      const [a, b] = await Promise.all([new Client(fresh.url).post('/setup', { username: 'erst', password: 'erst-password' }), new Client(fresh.url).post('/setup', { username: 'zweit', password: 'zweit-password' })]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(fresh.services.users.count()).toBe(1);
    } finally {
      await fresh.close();
    }
  });

  it('two admins removing each other (with a password) leave one active admin', async () => {
    const fresh = await startServer();
    try {
      const a = await setupAdmin(fresh);
      await a.post('/admin/users', { username: 'admin2', password: 'admin2-password', isAdmin: true });
      const b = new Client(fresh.url);
      await b.login('admin2', 'admin2-password');
      const aId = (await a.get('/auth/me')).body.user.id;
      const bId = (await b.get('/auth/me')).body.user.id;
      await Promise.all([a.patch(`/admin/users/${bId}`, { disabled: true, password: 'neu-passwort-1' }), b.patch(`/admin/users/${aId}`, { disabled: true, password: 'neu-passwort-2' })]);
      expect(fresh.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND disabled = 0')!.n).toBe(1);
    } finally {
      await fresh.close();
    }
  });
});

describe('A1-10: sessions', () => {
  it('the cookie is renewed with the sliding expiry (at most daily); sessions end after 180 days', async () => {
    const login = await fetch(`${server.url}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'nina', password: 'nina-password' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    const { db, users } = server.services;
    const sid = db.get<{ id: string }>('SELECT id FROM sessions ORDER BY created_at DESC LIMIT 1')!.id;
    const old = new Date(Date.now() - 120_000).toISOString();
    db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', old, sid);
    // Just issued: no renewal yet.
    let r = await fetch(`${server.url}/api/v1/auth/me`, { headers: { cookie } });
    expect(r.headers.get('set-cookie')).toBeNull();
    // A day later the next extension sends the cookie again, with the new expiry.
    (users as any).cookieRenewedAt.set(sid, Date.now() - 2 * 86400_000);
    db.run('UPDATE sessions SET last_seen_at = ? WHERE id = ?', old, sid);
    r = await fetch(`${server.url}/api/v1/auth/me`, { headers: { cookie } });
    const renewed = r.headers.get('set-cookie') ?? '';
    expect(renewed).toContain(cookie);
    expect(renewed).toMatch(/HttpOnly/i);
    expect(new Date(/Expires=([^;]+)/i.exec(renewed)![1]).getTime()).toBeGreaterThan(Date.now() + 29 * 86400_000);
    // Absolute maximum: a session started 181 days ago is not extended beyond it.
    db.run('UPDATE sessions SET created_at = ?, last_seen_at = ? WHERE id = ?', new Date(Date.now() - 181 * 86400_000).toISOString(), old, sid);
    expect((await fetch(`${server.url}/api/v1/auth/me`, { headers: { cookie } })).status).toBe(200);
    expect((await fetch(`${server.url}/api/v1/auth/me`, { headers: { cookie } })).status).toBe(401);
  });
});

describe("A1-11 / A1-12: links and codes die with their creator's right", () => {
  it('an invite of a user manager who lost the right no longer registers accounts', async () => {
    await admin.put('/admin/settings', { invitesEnabled: true });
    const inviter = await createUser(admin, server, 'inviter', { capabilities: ['user.manage'] });
    const invite = (await inviter.post('/admin/invites', {})).body.invite;
    expect((await new Client(server.url).get(`/invites/${invite.token}`)).body.invite.valid).toBe(true);
    await admin.patch(`/admin/users/${await idOf('inviter')}`, { capabilities: [] });
    expect((await new Client(server.url).get(`/invites/${invite.token}`)).body.invite.valid).toBe(false);
    expect((await new Client(server.url).post(`/invites/${invite.token}/accept`, { username: 'neuling', password: 'neuling-password' })).status).toBe(404);
    expect((await admin.get('/admin/invites')).body.invites.find((i: any) => i.id === invite.id).status).toBe('disabled');
  });

  it('a share code is refused once the issuer lost vault.share', async () => {
    const owner = await createUser(admin, server, 'codeowner', { capabilities: ['vault.create', 'vault.share'] });
    const v = (await owner.post('/vaults', { name: 'Code Vault' })).body.vault.id;
    const code = (await owner.post(`/vaults/${v}/share-codes`, { role: 'viewer', validHours: 1 })).body.code.code;
    const gid = (await admin.post('/admin/groups', { name: 'Team-A1-12' })).body.group.id;
    await admin.patch(`/admin/users/${await idOf('codeowner')}`, { capabilities: ['vault.create'] });
    expect((await admin.post(`/admin/groups/${gid}/redeem`, { code })).status).toBe(400);
    await admin.patch(`/admin/users/${await idOf('codeowner')}`, { capabilities: ['vault.create', 'vault.share'] });
    expect((await admin.post(`/admin/groups/${gid}/redeem`, { code })).status).toBe(200);
  });
});

describe('A1-14: download tickets are bounded', () => {
  it('at most 20 open tickets per user', async () => {
    const v = (await admin.post('/vaults', { name: 'Tickets' })).body.vault.id;
    const res: number[] = [];
    for (let i = 0; i < 21; i++) res.push((await admin.post('/downloads', { path: `/api/v1/vaults/${v}/export` })).status);
    expect(res.slice(0, 20).every((st) => st === 200)).toBe(true);
    expect(res[20]).toBe(429);
  });
});

describe('A1-15: lists without a query per entry', () => {
  it('invites and groups are read with a fixed number of queries', async () => {
    const { db, invites, groups } = server.services;
    const count = (fn: () => unknown) => {
      let n = 0;
      const all = db.all.bind(db);
      const get = db.get.bind(db);
      const spyAll = vi.spyOn(db, 'all').mockImplementation((...a: any[]) => (n++, (all as any)(...a)));
      const spyGet = vi.spyOn(db, 'get').mockImplementation((...a: any[]) => (n++, (get as any)(...a)));
      fn();
      spyAll.mockRestore();
      spyGet.mockRestore();
      return n;
    };
    await admin.post('/admin/invites', { label: 'n' });
    await admin.post('/admin/groups', { name: 'N+1' });
    const before = { i: count(() => invites.list()), g: count(() => groups.list()) };
    for (let i = 0; i < 5; i++) await admin.post('/admin/invites', { label: `n${i}` });
    for (let i = 0; i < 5; i++) await admin.post('/admin/groups', { name: `N+1-${i}` });
    expect(count(() => invites.list())).toBe(before.i);
    expect(count(() => groups.list())).toBe(before.g);
  });
});

describe('A1-16: archive PIN', () => {
  it('new PINs need 6 digits; repeated rounds of wrong answers wait longer', async () => {
    const kai = await createUser(admin, server, 'kai');
    expect((await kai.put('/auth/me/archive-lock', { mode: 'pin', pin: '1234', currentPassword: 'kai-password' })).status).toBe(400);
    expect((await kai.put('/auth/me/archive-lock', { mode: 'pin', pin: '123456', currentPassword: 'kai-password' })).status).toBe(200);
    const kaiId = await idOf('kai');
    const { db } = server.services;
    const age = (minutes: number) => db.run("UPDATE archive_failures SET at = strftime('%Y-%m-%dT%H:%M:%fZ', at, ?) WHERE user_id = ?", `-${minutes} minutes`, kaiId);
    const unlock = async (secret: string) => (await kai.post('/archive/unlock', { secret })).status;
    for (let i = 0; i < 5; i++) expect(await unlock('000000')).toBe(400);
    expect(await unlock('123456')).toBe(429);
    // 16 minutes later: one more round of five.
    age(16);
    for (let i = 0; i < 5; i++) expect(await unlock('000000')).toBe(400);
    // The second lock lasts 30 minutes: 16 minutes are not enough this time.
    age(16);
    expect(await unlock('123456')).toBe(429);
    age(16);
    expect(await unlock('123456')).toBe(200);
  });
});
