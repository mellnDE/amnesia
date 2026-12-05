import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Database, MIGRATIONS } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** Stand-in for Open-Meteo (forecast + geocoding); latitude 0 answers with an error. */
let stub: http.Server;
let stubUrl = '';
const stubCalls: string[] = [];

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let manager: Client;

beforeAll(async () => {
  stub = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://stub');
    stubCalls.push(url.pathname + url.search);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/search') {
      return res.end(JSON.stringify({ results: [{ name: 'Hamburg', admin1: 'Hamburg', country: 'Deutschland', latitude: 53.55, longitude: 9.99 }, { name: 'Kaputt' }] }));
    }
    if (url.searchParams.get('latitude') === '0.00') {
      res.statusCode = 500;
      return res.end('{}');
    }
    res.end(
      JSON.stringify({
        timezone: 'Europe/Berlin',
        current: { time: '2026-10-06T12:00', temperature_2m: url.searchParams.get('temperature_unit') === 'fahrenheit' ? 61.2 : 16.2, weather_code: 3, is_day: 1 },
        daily: { time: ['2026-10-06', '2026-10-07', '2026-10-08'], weather_code: [3, 61, 0], temperature_2m_max: [19, 20, 14], temperature_2m_min: [13, 14, 10] },
      }),
    );
  });
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r));
  stubUrl = `http://127.0.0.1:${(stub.address() as any).port}`;
  server = await startServer({ weather: { enabled: true, weatherUrl: `${stubUrl}/forecast`, geocodingUrl: `${stubUrl}/search` } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  manager = await createUser(admin, server, 'manager', { capabilities: ['user.manage'] });
});
afterAll(async () => {
  await server.close();
  stub.close();
});

const anon = () => new Client(server.url);

describe('editing invites', () => {
  it('changes label, limit, validity, vaults and status afterwards', async () => {
    await admin.put('/admin/settings', { invitesEnabled: true });
    const vault = (await admin.post('/vaults', { name: 'Team' })).body.vault;
    const invite = (await admin.post('/admin/invites', { label: 'Alt', maxUses: 1 })).body.invite;
    expect(invite).toMatchObject({ disabled: false, status: 'active' });

    // Deactivated: the link stops working, accepting fails.
    let r = await admin.patch(`/admin/invites/${invite.id}`, { disabled: true, label: 'Neu' });
    expect(r.status).toBe(200);
    expect(r.body.invite).toMatchObject({ label: 'Neu', disabled: true, status: 'disabled' });
    expect((await anon().get(`/invites/${invite.token}`)).body.invite.valid).toBe(false);
    expect((await anon().post(`/invites/${invite.token}/accept`, { username: 'erik', password: 'erik-password' })).status).toBe(404);

    // Reactivated with vault access: a registration uses it.
    r = await admin.patch(`/admin/invites/${invite.id}`, { disabled: false, vaults: [{ vaultId: vault.id, role: 'viewer' }] });
    expect(r.body.invite).toMatchObject({ status: 'active', vaults: [{ vaultId: vault.id, role: 'viewer', name: 'Team' }] });
    const erik = anon();
    const accepted = await erik.post(`/invites/${invite.token}/accept`, { username: 'erik', password: 'erik-password' });
    expect(accepted.status).toBe(200);
    erik.token = accepted.body.token;
    expect((await erik.get('/vaults')).body.vaults.map((v: any) => [v.name, v.role])).toEqual([['Team', 'viewer']]);

    // Used up → raise the limit → usable again; lower it below the uses → used up.
    let list = (await admin.get('/admin/invites')).body.invites;
    expect(list.find((i: any) => i.id === invite.id).status).toBe('used-up');
    r = await admin.patch(`/admin/invites/${invite.id}`, { maxUses: 3 });
    expect(r.body.invite).toMatchObject({ maxUses: 3, uses: 1, status: 'active' });
    expect((await admin.patch(`/admin/invites/${invite.id}`, { maxUses: 1 })).body.invite.status).toBe('used-up');
    expect((await admin.patch(`/admin/invites/${invite.id}`, { maxUses: null })).body.invite).toMatchObject({ maxUses: null, status: 'active' });

    // Validity: in the past = expired, extended = active again, null = unlimited.
    expect((await admin.patch(`/admin/invites/${invite.id}`, { expiresAt: new Date(Date.now() - 60_000).toISOString() })).body.invite.status).toBe('expired');
    expect((await anon().get(`/invites/${invite.token}`)).body.invite.valid).toBe(false);
    const later = new Date(Date.now() + 7 * 86_400_000).toISOString();
    expect((await admin.patch(`/admin/invites/${invite.id}`, { expiresAt: later })).body.invite).toMatchObject({ status: 'active', expiresAt: later });
    expect((await admin.patch(`/admin/invites/${invite.id}`, { expiresAt: null })).body.invite.expiresAt).toBeNull();

    list = (await admin.get('/admin/invites')).body.invites;
    expect(list.find((i: any) => i.id === invite.id).usedBy.map((u: any) => u.user.username)).toEqual(['erik']);
  });

  it('checks rights and input', async () => {
    const vault = (await admin.post('/vaults', { name: 'Geheim' })).body.vault;
    const invite = (await manager.post('/admin/invites', { label: 'M' })).body.invite;
    // User managers may edit invites, but not hand out vault access.
    expect((await manager.patch(`/admin/invites/${invite.id}`, { maxUses: 5 })).status).toBe(200);
    expect((await manager.patch(`/admin/invites/${invite.id}`, { vaults: [{ vaultId: vault.id, role: 'editor' }] })).status).toBe(403);
    expect((await alice.patch(`/admin/invites/${invite.id}`, { maxUses: 5 })).status).toBe(403);
    expect((await admin.patch(`/admin/invites/${invite.id}`, { maxUses: 0 })).status).toBe(400);
    expect((await admin.patch(`/admin/invites/${invite.id}`, { token: 'x' })).status).toBe(400);
    expect((await admin.patch(`/admin/invites/${invite.id}`, { vaults: [{ vaultId: 'gibtsnicht', role: 'editor' }] })).status).toBe(400);
    expect((await admin.patch('/admin/invites/gibtsnicht', { maxUses: 2 })).status).toBe(404);
  });
});

describe('weather widget backend', () => {
  it('geocodes and returns the weather through the server, cached', async () => {
    expect((await anon().get('/widgets/geocode?q=Hamburg')).status).toBe(401);
    const places = (await alice.get('/widgets/geocode?q=Hamburg')).body.places;
    expect(places).toEqual([{ name: 'Hamburg', region: 'Hamburg', country: 'Deutschland', lat: 53.55, lon: 9.99 }]);
    expect((await alice.get('/widgets/geocode?q=H')).body.places).toEqual([]);

    const before = stubCalls.length;
    const w = (await alice.get('/widgets/weather?lat=53.55&lon=9.99&unit=c')).body.weather;
    expect(w).toMatchObject({ unit: 'c', timezone: 'Europe/Berlin', current: { temperature: 16.2, code: 3, isDay: true } });
    expect(w.daily).toHaveLength(3);
    expect(w.daily[1]).toEqual({ date: '2026-10-07', code: 61, max: 20, min: 14 });
    // Same place (rounded), other user: answered from the cache.
    await bob.get('/widgets/weather?lat=53.551&lon=9.989&unit=c');
    expect(stubCalls.length - before).toBe(1);
    expect((await bob.get('/widgets/weather?lat=53.55&lon=9.99&unit=f')).body.weather.current.temperature).toBe(61.2);
    expect(stubCalls.at(-1)).toContain('temperature_unit=fahrenheit');
  });

  it('reports failures and rejects invalid coordinates', async () => {
    const r = await alice.get('/widgets/weather?lat=0&lon=0');
    expect(r.status).toBe(502);
    expect(r.body.message).toBe('Wetterdienst nicht erreichbar');
    expect((await alice.get('/widgets/weather?lat=95&lon=0')).status).toBe(400);
    expect((await alice.get('/widgets/weather?lat=abc&lon=0')).status).toBe(400);
  });

  it('can be disabled on the server', async () => {
    const off = await startServer({ weather: { enabled: false, weatherUrl: stubUrl, geocodingUrl: stubUrl } });
    try {
      const a = await setupAdmin(off);
      expect((await a.get('/widgets/weather?lat=1&lon=1')).status).toBe(404);
      expect((await new Client(off.url).get('/info')).body.weatherEnabled).toBe(false);
    } finally {
      await off.close();
    }
    expect((await anon().get('/info')).body.weatherEnabled).toBe(true);
  });
});

describe('recently opened notes', () => {
  it('lists reachable notes only and follows renames and deletes', async () => {
    const v1 = (await alice.post('/vaults', { name: 'Eins' })).body.vault;
    const v2 = (await alice.post('/vaults', { name: 'Zwei' })).body.vault;
    for (const [v, p] of [
      [v1.id, 'A.md'],
      [v1.id, 'Ordner/B.md'],
      [v2.id, 'C.md'],
    ]) {
      await alice.put(`/vaults/${v}/content?path=${encodeURIComponent(p)}`, { content: `# ${p}\n` });
    }
    const touch = (c: Client, v: string, p: string) => c.post(`/vaults/${v}/recent`, { path: p });
    expect((await touch(alice, v1.id, 'A.md')).status).toBe(200);
    await new Promise((r) => setTimeout(r, 5));
    await touch(alice, v1.id, 'Ordner/B.md');
    await new Promise((r) => setTimeout(r, 5));
    await touch(alice, v2.id, 'C.md');
    // Not a member → 404, nothing stored.
    expect((await touch(bob, v1.id, 'A.md')).status).toBe(404);
    const recent = async (c: Client, limit = 10) => (await c.get(`/auth/me/recent?limit=${limit}`)).body.files.map((f: any) => `${f.vaultName}:${f.path}`);
    expect(await recent(alice)).toEqual(['Zwei:C.md', 'Eins:Ordner/B.md', 'Eins:A.md']);
    expect(await recent(alice, 1)).toEqual(['Zwei:C.md']);
    expect(await recent(bob)).toEqual([]);

    // Folder rename moves the entries, deleting removes them.
    await alice.patch(`/vaults/${v1.id}/files`, { from: 'Ordner', to: 'Neu' });
    await alice.del(`/vaults/${v1.id}/files?path=A.md`);
    expect(await recent(alice)).toEqual(['Zwei:C.md', 'Eins:Neu/B.md']);

    // Archived vaults are left out (also while the archive is not locked).
    await alice.put(`/vaults/${v2.id}/state`, { archived: true });
    expect(await recent(alice)).toEqual(['Eins:Neu/B.md']);
    await alice.put(`/vaults/${v2.id}/state`, { archived: false });

    // Losing access hides the entries; deleting the vault removes them.
    const bobId = (await bob.get('/auth/me')).body.user.id;
    await alice.put(`/vaults/${v1.id}/members/${bobId}`, { role: 'viewer' });
    await touch(bob, v1.id, 'Neu/B.md');
    expect(await recent(bob)).toEqual(['Eins:Neu/B.md']);
    await alice.del(`/vaults/${v1.id}/members/${bobId}`);
    expect(await recent(bob)).toEqual([]);
    await alice.del(`/vaults/${v2.id}`);
    expect(server.services.db.get('SELECT COUNT(*) AS n FROM recent_files WHERE vault_id = ?', v2.id)!.n).toBe(0);
  });

  it('ignores non-notes and keeps at most 50 entries per user', async () => {
    const v = (await bob.post('/vaults', { name: 'Viele' })).body.vault;
    await bob.put(`/vaults/${v.id}/content?path=x.md`, { content: 'x' });
    await bob.post(`/vaults/${v.id}/recent`, { path: 'bild.png' });
    expect(server.services.db.get("SELECT COUNT(*) AS n FROM recent_files WHERE path = 'bild.png'")!.n).toBe(0);
    const bobId = (await bob.get('/auth/me')).body.user.id;
    for (let i = 0; i < 55; i++) server.services.recent.touch(bobId, v.id, `n${i}.md`);
    expect(server.services.db.get('SELECT COUNT(*) AS n FROM recent_files WHERE user_id = ?', bobId)!.n).toBe(50);
  });
});

describe('start page widgets in the personal settings', () => {
  it('has defaults and stores the widget list as a whole', async () => {
    const d = (await alice.get('/auth/me/settings')).body.settings;
    expect(d.home.enabled).toBe(true);
    expect(d.home.widgets.map((w: any) => w.id)).toEqual(['spacer-top', 'greeting', 'spacer-bottom']);
    const widgets = [
      { id: 'w', type: 'weather', enabled: true, size: 'small', config: { place: 'Hamburg', lat: 53.55, lon: 9.99 } },
      { id: 't', type: 'text', enabled: false, size: 'large', config: { title: 'Hallo {name}', text: '**fett**' } },
    ];
    const r = await alice.patch('/auth/me/settings', { home: { widgets } });
    expect(r.status).toBe(200);
    expect(r.body.settings.home.widgets).toMatchObject([
      { id: 'w', config: { place: 'Hamburg', unit: 'c', forecast: true } },
      { id: 't', enabled: false, config: { title: 'Hallo {name}' } },
    ]);
    await alice.patch('/auth/me/settings', { home: { enabled: false } });
    const s = (await alice.get('/auth/me/settings')).body.settings.home;
    expect(s.enabled).toBe(false);
    expect(s.widgets).toHaveLength(2);
    for (const bad of [
      { home: { widgets: [{ id: 'x', type: 'nope', enabled: true, size: 'small', config: {} }] } },
      { home: { widgets: [{ id: 'x', type: 'clock', enabled: true, size: 'huge', config: {} }] } },
      { home: { widgets: [{ id: 'x', type: 'greeting', enabled: true, size: 'small', config: { morningFrom: '25:00' } }] } },
      { home: { widgets: Array.from({ length: 41 }, (_, i) => ({ id: `c${i}`, type: 'clock', enabled: true, size: 'small', config: {} })) } },
    ]) {
      expect((await alice.patch('/auth/me/settings', bad)).status).toBe(400);
    }
  });
});

describe('upgrade 2.0 → 2.1', () => {
  it('adds the invite status and the recent files table to an existing database', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-mig-'));
    const file = path.join(dir, 'db.sqlite');
    const raw = new DatabaseSync(file);
    raw.exec('PRAGMA foreign_keys = ON');
    for (const sql of MIGRATIONS.slice(0, 8)) raw.exec(sql);
    raw.exec('PRAGMA user_version = 8');
    raw.exec("INSERT INTO invites (id, token, created_at, vaults) VALUES ('i1', 'tok', '2026-01-01T00:00:00.000Z', '[]')");
    raw.close();
    const db = new Database(file);
    expect(db.get('PRAGMA user_version')!.user_version).toBe(MIGRATIONS.length);
    expect(db.get("SELECT disabled FROM invites WHERE id = 'i1'")!.disabled).toBe(0);
    expect(db.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'recent_files'")!.n).toBe(1);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
