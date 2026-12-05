import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { can, toolFamilyOf, type EffectiveAccessDTO, type UserDTO } from '@vault/shared';
import { Database, MIGRATIONS, now } from '../src/db.js';
import { GroupPolicies } from '../src/services/group-policies.js';
import { UserService } from '../src/services/users.js';
import { restrictOptions, toolAllowed } from '../src/services/ai/tool-policy.js';
import { autoRunDenied } from '../src/services/ai/chat-runner.js';
import { Client, createUser, leaveDefaultGroup, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25, Paket A: groups with rights. Rights are the union of the user's own and their groups' (never user.manage /
 * group.manage through a group), the library quota is personal first, else the largest of the groups, else the
 * server's; tool families of the groups are taken away on the server. The old "Standardrechte" become the group
 * „Standard“ with every existing user.
 */

const tmpDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-groups-'));
  return { file: path.join(dir, 'db.sqlite'), dir };
};
const addUser = (db: Database, id: string, caps: string[] = []) =>
  db.run('INSERT INTO users (id, username, display_name, password_hash, is_admin, capabilities, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)', id, id, id, 'x', JSON.stringify(caps), now());
const addGroup = (db: Database, id: string, name: string) => db.run('INSERT INTO groups (id, name, description, created_at) VALUES (?, ?, ?, ?)', id, name, '', now());
const join = (db: Database, gid: string, uid: string) => db.run('INSERT INTO group_members (group_id, user_id, added_at) VALUES (?, ?, ?)', gid, uid, now());

describe('update to 2.25: „Standardrechte“ become the group „Standard“', () => {
  it('makes „Standard“ with the old rights (never the admin-only ones), sets it as default and takes in every user; once', () => {
    const { file, dir } = tmpDb();
    const db = new Database(file);
    // An older server: no default group yet, rights for new users in the setting.
    db.run("DELETE FROM settings WHERE key = 'defaultGroupId'");
    db.run("INSERT INTO settings (key, value) VALUES ('defaultCapabilities', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(['vault.create', 'ai.use', 'user.manage']));
    addUser(db, 'u1', ['vault.share']);
    addUser(db, 'u2', []);
    const users = new UserService(db, 30);
    const id = users.ensureDefaultGroup()!;
    expect(db.get<{ name: string }>('SELECT name FROM groups WHERE id = ?', id)!.name).toBe('Standard');
    expect(users.getSettings().defaultGroupId).toBe(id);
    expect(db.all('SELECT user_id FROM group_members WHERE group_id = ? ORDER BY user_id', id).map((r) => r.user_id)).toEqual(['u1', 'u2']);
    expect(GroupPolicies.for(db).get(id).capabilities).toEqual(['vault.create', 'ai.use']);
    // Personal rights stay; the group's come on top (bewusst: alle Bestandsnutzer bekommen „Standard“).
    const u1 = users.get('u1')!;
    expect(u1.personalCapabilities).toEqual(['vault.share']);
    expect(u1.capabilities.sort()).toEqual(['ai.use', 'vault.create', 'vault.share']);
    expect(users.get('u2')!.capabilities).not.toContain('user.manage');
    // Safe to run again: no second group, no second membership.
    expect(users.ensureDefaultGroup()).toBe(id);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM groups')!.n).toBe(1);
    db.close();
    // The migrations run again (tests reset user_version): nothing breaks, nothing doubles.
    const again = new Database(file);
    again.raw.exec(`PRAGMA user_version = ${MIGRATIONS.length - 1}`);
    again.close();
    const reopened = new Database(file);
    expect(new UserService(reopened, 30).ensureDefaultGroup()).toBe(id);
    expect(reopened.get<{ n: number }>('SELECT COUNT(*) AS n FROM group_members')!.n).toBe(2);
    reopened.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('takes an existing group „Standard“ without vaults; one with vaults stays as it is („Standard (neu)“)', () => {
    for (const linked of [false, true]) {
      const { file, dir } = tmpDb();
      const db = new Database(file);
      db.run("DELETE FROM settings WHERE key = 'defaultGroupId'");
      addUser(db, 'owner');
      addGroup(db, 'g-old', 'standard');
      if (linked) {
        db.run("INSERT INTO vaults (id, name, description, owner_id, created_at, updated_at) VALUES ('v1', 'Privat', '', 'owner', ?, ?)", now(), now());
        db.run("INSERT INTO group_vaults (group_id, vault_id, role, max_role, linked_at) VALUES ('g-old', 'v1', 'viewer', 'viewer', ?)", now());
      }
      const id = new UserService(db, 30).ensureDefaultGroup()!;
      if (linked) {
        expect(id).not.toBe('g-old');
        expect(db.get<{ name: string }>('SELECT name FROM groups WHERE id = ?', id)!.name).toBe('Standard (neu)');
        expect(db.get('SELECT 1 FROM group_members WHERE group_id = ?', 'g-old')).toBeUndefined();
      } else expect(id).toBe('g-old');
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Gegenprüfung: update with a broken setting', () => {
  it('R3-AV06: "defaultCapabilities" that is no list does not stop the start; „Standard“ gets the default rights', () => {
    const { file, dir } = tmpDb();
    const db = new Database(file);
    db.run("DELETE FROM settings WHERE key = 'defaultGroupId'");
    db.run("INSERT INTO settings (key, value) VALUES ('defaultCapabilities', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify({ kaputt: true }));
    addUser(db, 'u1');
    const users = new UserService(db, 30);
    const id = users.ensureDefaultGroup()!;
    expect(GroupPolicies.for(db).get(id).capabilities.length).toBeGreaterThan(0);
    expect(users.get('u1')!.capabilities).toEqual(GroupPolicies.for(db).get(id).capabilities);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('„Standard“ on a fresh installation vs. an update (2.25)', () => {
  it('a fresh installation (no account yet): „Standard“ gets the default rights and „Ask AI verwenden“, not MCP or admin rights', () => {
    const { file, dir } = tmpDb();
    const db = new Database(file);
    db.run("DELETE FROM settings WHERE key = 'defaultGroupId'");
    const users = new UserService(db, 30);
    const id = users.ensureDefaultGroup()!;
    const caps = GroupPolicies.for(db).get(id).capabilities;
    expect(caps).toEqual(['vault.create', 'vault.delete', 'vault.share', 'ai.use']);
    for (const c of ['ai.mcp', 'user.manage', 'group.manage']) expect(caps).not.toContain(c);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM group_members')!.n).toBe(0);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('an update from 2.24 with accounts: „Standard“ keeps exactly the old rights – no "Ask AI" added', () => {
    for (const stored of [null, ['vault.create']]) {
      const { file, dir } = tmpDb();
      const db = new Database(file);
      db.run("DELETE FROM settings WHERE key = 'defaultGroupId'");
      if (stored) db.run("INSERT INTO settings (key, value) VALUES ('defaultCapabilities', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(stored));
      addUser(db, 'admin1', ['user.manage']);
      addUser(db, 'u1');
      const users = new UserService(db, 30);
      const id = users.ensureDefaultGroup()!;
      expect(GroupPolicies.for(db).get(id).capabilities).toEqual(stored ?? ['vault.create', 'vault.delete', 'vault.share']);
      expect(users.get('u1')!.capabilities).not.toContain('ai.use');
      // Running again later (accounts there now) changes nothing.
      expect(users.ensureDefaultGroup()).toBe(id);
      expect(GroupPolicies.for(db).get(id).capabilities).not.toContain('ai.use');
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a fresh server: the setup admin and a user made later – the user may use Ask AI through „Standard“', async () => {
    const fresh = await startServer({ ai: { secretKey: null, mockProvider: true } });
    try {
      const a = await setupAdmin(fresh);
      await a.put('/admin/ai/settings', { enabled: true });
      const c = await createUser(a, fresh, 'neu');
      const me = (await c.get('/auth/me')).body.user as UserDTO;
      expect(me.personalCapabilities).toEqual([]);
      expect(can(me, 'ai.use')).toBe(true);
      expect(me.capabilities).not.toContain('ai.mcp');
      expect((await c.get('/ai/config')).status).toBe(200);
    } finally {
      await fresh.close();
    }
  });
});

describe('GroupPolicies', () => {
  let db: Database;
  let dir: string;
  let p: GroupPolicies;
  beforeAll(() => {
    ({ dir } = tmpDb());
    db = new Database(path.join(dir, 'db.sqlite'));
    p = GroupPolicies.for(db);
    addUser(db, 'u');
    addUser(db, 'solo');
    addGroup(db, 'a', 'A');
    addGroup(db, 'b', 'B');
    join(db, 'a', 'u');
    join(db, 'b', 'u');
    p.invalidate();
  });
  afterAll(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('joins the rights of all groups; admin-only rights never come through a group', () => {
    p.set('a', { capabilities: ['vault.create'] });
    // Stored by hand (old bug, edited database): still not granted.
    db.run(`UPDATE group_policies SET capabilities_json = '["ai.use","group.manage","user.manage"]' WHERE group_id = 'a'`);
    p.set('b', { capabilities: ['ai.mcp'] });
    p.invalidate();
    expect(p.effectiveCapabilities('u', []).sort()).toEqual(['ai.mcp', 'ai.use']);
    expect(p.of('u').caps.get('ai.mcp')).toEqual(['B']);
    expect(can({ isAdmin: false, capabilities: p.effectiveCapabilities('u', []) }, 'group.manage')).toBe(false);
    expect(p.get('a').capabilities).toEqual(['ai.use']);
  });

  it('quota: personal first (also smaller), else the largest group, a group without value has the server value, 0 = none', () => {
    p.set('a', { aiQuotaMb: 100 });
    p.set('b', { aiQuotaMb: null });
    expect(p.quota('u', 500)).toMatchObject({ mb: 500, source: 'server' });
    expect(p.quota('u', 50)).toMatchObject({ mb: 100, source: 'group', groups: ['A'] });
    p.set('b', { aiQuotaMb: 0 });
    expect(p.quota('u', 50)).toMatchObject({ mb: 0, source: 'group', groups: ['B'] });
    p.setPersonalQuota('u', 10);
    expect(p.quota('u', 50)).toMatchObject({ mb: 10, source: 'personal', personalMb: 10 });
    p.setPersonalQuota('u', null);
    expect(p.quota('solo', 77)).toMatchObject({ mb: 77, source: 'server' });
    p.set('b', { aiQuotaMb: null });
  });

  it('pictures per day: the largest of the groups, without value the server value', () => {
    p.set('a', { imageDailyLimit: 5 });
    p.set('b', { imageDailyLimit: null });
    expect(p.imageLimit('u', 3)).toBe(5);
    expect(p.imageLimit('u', 20)).toBe(20);
    expect(p.imageLimit('solo', 20)).toBe(20);
  });

  it('tools: union of the groups, a group with "all allowed" (null) gives everything, no group = everything', () => {
    p.set('a', { aiTools: ['vault', 'web'] });
    p.set('b', { aiTools: ['code'] });
    expect(p.blocked('u').sort()).toEqual(['apps', 'files', 'images', 'mcp', 'skills', 'subagent', 'ui', 'vaultWrite']);
    expect(p.allows('u', 'code')).toBe(true);
    expect(p.allows('u', 'mcp')).toBe(false);
    expect(p.allows('u', null)).toBe(true);
    expect(p.blocked('solo')).toEqual([]);
    p.set('b', { aiTools: null });
    expect(p.blocked('u')).toEqual([]);
    p.set('b', { aiTools: [] });
  });

  it('the cache follows membership changes (invalidate)', () => {
    expect(p.allows('u', 'mcp')).toBe(false);
    db.run("DELETE FROM group_members WHERE group_id = 'a' AND user_id = 'u'");
    p.invalidate();
    expect(p.blocked('u').sort()).toEqual(['apps', 'code', 'files', 'images', 'mcp', 'skills', 'subagent', 'ui', 'vault', 'vaultWrite', 'web']);
    join(db, 'a', 'u');
    p.invalidate();
  });

  it('restrictOptions turns off what the groups do not allow (web search, vault search, MCP, skills)', () => {
    const o = restrictOptions(db, 'u', { webSearch: true, vaultKnowledge: true, mcp: ['x'], skills: [{ id: 's', name: 's' }], tools: { code: true } });
    expect(o.webSearch).toBe(true); // A allows web
    expect(o.vaultKnowledge).toBe(true);
    expect(o.mcp).toEqual([]);
    expect(o.skills).toBeUndefined();
    expect(o.tools).toMatchObject({ code: false, skills: false, images: false, files: false, ui: false, apps: false, vaultWrite: false });
    const solo = { webSearch: true };
    expect(restrictOptions(db, 'solo', solo)).toBe(solo);
  });

  it('toolFamilyOf maps the sources', () => {
    expect(toolFamilyOf('vault', 'vault_read')).toBe('vault');
    expect(toolFamilyOf('vault', 'note_write')).toBe('vaultWrite');
    expect(toolFamilyOf('mcp:abc', 'x')).toBe('mcp');
    expect(toolFamilyOf('files', 'files_search')).toBe('files');
    expect(toolFamilyOf('goal', 'goal_progress')).toBeNull();
    expect(toolFamilyOf('schedules', 'schedule_task')).toBeNull();
  });
});

describe('API: groups with rights', () => {
  let server: TestServer;
  let admin: Client;
  let def: string;
  beforeAll(async () => {
    server = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(server);
    def = (await admin.get('/admin/settings')).body.settings.defaultGroupId;
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  });
  afterAll(() => server.close());

  const userId = async (c: Client) => ((await c.get('/auth/me')).body.user as UserDTO).id;

  it('a fresh server has „Standard“ as default group; the setup admin is no member', async () => {
    const groups = (await admin.get('/admin/groups')).body.groups;
    const std = groups.find((g: any) => g.id === def);
    expect(std).toMatchObject({ name: 'Standard', isDefault: true, members: [] });
    // A fresh installation: „Standard“ also has „Ask AI verwenden“ (not MCP, nothing for admins).
    expect((await admin.get(`/admin/groups/${def}/policy`)).body.policy).toMatchObject({ capabilities: ['vault.create', 'vault.delete', 'vault.share', 'ai.use'], aiTools: null, aiQuotaMb: null });
  });

  it('users made by the admin and by invitation join the default group', async () => {
    const made = await createUser(admin, server, 'gemacht');
    const madeId = await userId(made);
    await admin.put('/admin/settings', { invitesEnabled: true });
    const invite = (await admin.post('/admin/invites', { label: 'x' })).body.invite;
    const r = await new Client(server.url).post(`/invites/${invite.token}/accept`, { username: 'eingeladen', password: 'eingeladen-pw1' });
    expect(r.status).toBe(200);
    const members = (await admin.get('/admin/groups')).body.groups.find((g: any) => g.id === def).members.map((m: any) => m.username);
    expect(members).toEqual(expect.arrayContaining(['gemacht', 'eingeladen']));
    const me = (await made.get('/auth/me')).body.user as UserDTO;
    expect(me.personalCapabilities).toEqual([]);
    expect(me.capabilities).toEqual(['vault.create', 'vault.delete', 'vault.share', 'ai.use']);
    expect(can(me, 'ai.use')).toBe(true);
    expect(me.capabilities).not.toContain('ai.mcp');
    expect((await made.post('/vaults', { name: 'Über die Gruppe' })).status).toBe(200);
    const access = (await admin.get(`/admin/users/${madeId}/access`)).body.access as EffectiveAccessDTO;
    expect(access.groups).toEqual([{ id: def, name: 'Standard', isDefault: true }]);
    expect(access.capabilities.find((c) => c.cap === 'vault.create')).toMatchObject({ personal: false, groups: ['Standard'], effective: true });
    expect(access.tools.allowed).toBeNull();
    expect((await made.get('/auth/me/access')).body.access.userId).toBe(madeId);
  });

  it('the default group: unknown ids refused, it cannot be deleted while default', async () => {
    expect((await admin.put('/admin/settings', { defaultGroupId: 'gibt-es-nicht' })).status).toBe(404);
    expect((await admin.del(`/admin/groups/${def}`)).status).toBe(409);
    const other = (await admin.post('/admin/groups', { name: 'Zweite' })).body.group.id;
    expect((await admin.put('/admin/settings', { defaultGroupId: other })).body.settings.defaultGroupId).toBe(other);
    const neu = await createUser(admin, server, 'nachher');
    expect((await admin.get(`/admin/users/${await userId(neu)}/access`)).body.access.groups.map((g: any) => g.name)).toEqual(['Zweite']);
    expect((await admin.put('/admin/settings', { defaultGroupId: def })).status).toBe(200);
    expect((await admin.del(`/admin/groups/${other}`)).status).toBe(200);
  });

  it('a right through a group works at once and goes at once when the membership ends', async () => {
    const c = await createUser(admin, server, 'kira');
    const id = await userId(c);
    // Out of „Standard“ (it has „Ask AI verwenden“ on a fresh server): only the group below gives the right.
    await leaveDefaultGroup(admin, id);
    expect((await c.get('/ai/config')).status).toBe(403);
    const g = (await admin.post('/admin/groups', { name: 'KI' })).body.group.id;
    expect((await admin.patch(`/admin/groups/${g}/policy`, { capabilities: ['ai.use'] })).status).toBe(200);
    expect((await admin.put(`/admin/groups/${g}/members/${id}`)).status).toBe(200);
    expect((await c.get('/ai/config')).status).toBe(200);
    expect(autoRunDenied(server.services.ai, server.services.users.get(id))).toBeNull();
    expect((await admin.del(`/admin/groups/${g}/members/${id}`)).status).toBe(200);
    expect((await c.get('/ai/config')).status).toBe(403);
    // Scheduled runs and goals load the user again: without the right they do not run.
    expect(autoRunDenied(server.services.ai, server.services.users.get(id))).toBe('Keine Berechtigung für Ask AI');
  });

  it('tool families of the groups: hidden in /ai/config, missing in the catalog of scheduled tasks', async () => {
    const c = await createUser(admin, server, 'tina', { capabilities: ['ai.use', 'vault.create'] });
    const id = await userId(c);
    await c.post('/vaults', { name: 'Tinas Notizen' });
    const user = server.services.users.get(id)!;
    const before = await server.services.ai.scheduleToolCatalog(user, { all: true });
    const keys = (cat: typeof before) => [...cat.tools.map((x) => x.key), ...cat.always.map((x) => `${x.sourceName}:${x.tool}`)];
    expect(keys(before).some((k) => k.includes('vault_read'))).toBe(true);
    const g = (await admin.post('/admin/groups', { name: 'Nur Web' })).body.group.id;
    await admin.patch(`/admin/groups/${g}/policy`, { aiTools: ['web'] });
    await admin.put(`/admin/groups/${g}/members/${id}`);
    const cfg = (await c.get('/ai/config')).body;
    expect(cfg.blockedTools).toEqual(expect.arrayContaining(['vault', 'vaultWrite', 'code', 'mcp', 'files']));
    expect(cfg.tools.vault).toBe(false);
    expect(cfg.mcp.servers).toEqual([]);
    const after = await server.services.ai.scheduleToolCatalog(server.services.users.get(id)!, { all: true });
    expect(keys(after).some((k) => k.includes('vault_read') || k.includes('note_write'))).toBe(false);
    // „Alle erlaubten“ in a second group gives everything back.
    const all = (await admin.post('/admin/groups', { name: 'Alles' })).body.group.id;
    await admin.put(`/admin/groups/${all}/members/${id}`);
    expect((await c.get('/ai/config')).body.blockedTools).toBeUndefined();
  });

  it('quota: the group value applies, a personal value goes first', async () => {
    const c = await createUser(admin, server, 'quinn', { capabilities: ['ai.use'] });
    const id = await userId(c);
    const g = (await admin.post('/admin/groups', { name: 'Viel Platz' })).body.group.id;
    await admin.patch(`/admin/groups/${g}/policy`, { aiQuotaMb: 2048 });
    await admin.put(`/admin/groups/${g}/members/${id}`);
    expect((await c.get('/ai/library/usage')).body.usage.limit).toBe(2048 * 1024 * 1024);
    const r = await admin.put(`/admin/users/${id}/quota`, { aiQuotaMb: 1 });
    expect(r.body.access.quota).toMatchObject({ mb: 1, source: 'personal', groupMb: 2048 });
    expect((await c.get('/ai/library/usage')).body.usage.limit).toBe(1024 * 1024);
    expect((await admin.put(`/admin/users/${id}/quota`, { aiQuotaMb: null })).body.access.quota).toMatchObject({ mb: 2048, source: 'group', groups: ['Viel Platz'] });
  });

  it('a group manager without admin: no admin-only rights, only own rights, nothing of the AI part', async () => {
    const gm = await createUser(admin, server, 'gruppenchef', { capabilities: ['group.manage', 'vault.create'] });
    const g = (await gm.post('/admin/groups', { name: 'Chef-Gruppe' })).body.group.id;
    expect((await gm.patch(`/admin/groups/${g}/policy`, { capabilities: ['group.manage'] })).status).toBe(400);
    expect((await admin.patch(`/admin/groups/${g}/policy`, { capabilities: ['user.manage'] })).status).toBe(400);
    expect((await gm.patch(`/admin/groups/${g}/policy`, { capabilities: ['ai.use'] })).status).toBe(403);
    expect((await gm.patch(`/admin/groups/${g}/policy`, { capabilities: ['vault.create'] })).status).toBe(200);
    expect((await gm.patch(`/admin/groups/${g}/policy`, { aiQuotaMb: 99999 })).status).toBe(403);
    expect((await gm.get(`/admin/groups/${g}/policy`)).body.models).toEqual([]);
    expect((await gm.get('/admin/groups/unbekannt/policy')).status).toBe(404);
    expect((await gm.patch('/admin/groups/unbekannt/policy', { capabilities: [] })).status).toBe(404);
  });

  it('removing a test user from the default group leaves only their own rights', async () => {
    const c = await createUser(admin, server, 'eigen');
    const id = await userId(c);
    await leaveDefaultGroup(admin, id);
    expect((await c.get('/auth/me')).body.user.capabilities).toEqual([]);
  });
});

/**
 * Gegenprüfung Paket A (R3-AV01 … AV05): the families of the groups apply wherever a tool or a picture is made –
 * also at the call of a tool chosen before the change, at the image route, the MCP routes and "Bearbeiten lassen".
 */
describe('Gegenprüfung: families of the groups everywhere on the server', () => {
  type Body = { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] };
  let llm: http.Server;
  let llmUrl = '';
  let onFirst: () => Promise<void> = async () => undefined;
  const seen: Body[] = [];
  let server: TestServer;
  let admin: Client;
  beforeAll(async () => {
    llm = http.createServer(async (req, res) => {
      let raw = '';
      for await (const c of req) raw += c;
      if (req.url?.endsWith('/models')) return void res.end(JSON.stringify({ data: [{ id: 'gp-model' }] }));
      const body = JSON.parse(raw || '{}') as Body;
      seen.push(body);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (x: unknown) => res.write(`data: ${JSON.stringify(x)}\n\n`);
      const names = (body.tools ?? []).map((t) => t.function.name);
      if (names.includes('vault_list') && !body.messages.some((m) => m.role === 'tool')) {
        // The answer chose its tools; the groups change before the call runs.
        await onFirst();
        send({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'vault_list', arguments: '{}' } }] }, finish_reason: 'tool_calls' }] });
      } else {
        send({ choices: [{ delta: { content: 'fertig' } }] });
        send({ choices: [{ delta: {}, finish_reason: 'stop' }] });
      }
      res.end('data: [DONE]\n\n');
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
    llmUrl = `http://127.0.0.1:${(llm.address() as any).port}`;
    server = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(server);
    const conn = (await admin.post('/admin/ai/connections', { name: 'GP', type: 'openai', baseUrl: `${llmUrl}/v1` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
    await admin.patch(`/admin/ai/models/${models[0].id}`, { enabled: true, isDefault: true });
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, autoTitle: false, memory: false, imageGen: { enabled: true }, mcp: { enabled: true, appsEnabled: true } });
  });
  afterAll(async () => {
    await server.close();
    llm.close();
  });

  const asked = async (c: Client, chat: string, body: Record<string, unknown>) => {
    const res = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
    await res.text();
    return res.status;
  };

  it('R3-AV01: a tool chosen before the groups took its family away is refused at the call', async () => {
    const c = await createUser(admin, server, 'vera', { capabilities: ['ai.use', 'vault.create'] });
    const id = ((await c.get('/auth/me')).body.user as UserDTO).id;
    await c.post('/vaults', { name: 'Veras Notizen' });
    const g = (await admin.post('/admin/groups', { name: 'Lesen' })).body.group.id;
    await admin.patch(`/admin/groups/${g}/policy`, { aiTools: ['vault'] });
    await admin.put(`/admin/groups/${g}/members/${id}`);
    onFirst = async () => {
      await admin.patch(`/admin/groups/${g}/policy`, { aiTools: ['web'] });
    };
    const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
    seen.length = 0;
    expect(await asked(c, chat, { content: 'Welche Vaults habe ich?', tools: { vault: true } })).toBe(200);
    onFirst = async () => undefined;
    expect(seen[0].tools?.map((t) => t.function.name)).toContain('vault_list');
    const answer = ((await c.get(`/ai/chats/${chat}`)).body.chat.messages as { role: string; extra: { steps?: { kind: string; tool?: string; state?: string; summary?: string }[] } }[]).find((m) => m.role === 'assistant')!;
    expect(answer.extra.steps?.find((s) => s.kind === 'tool' && s.tool === 'vault_list')).toMatchObject({ state: 'denied', summary: 'Für deine Gruppen gesperrt' });
    const toolMsg = seen[1].messages.find((m) => m.role === 'tool');
    expect(String(toolMsg?.content)).toContain('nicht mehr freigegeben');
    expect(String(toolMsg?.content)).not.toContain('Veras Notizen');
  });

  it('R3-AV02: without "Bilder" the image route, image chats and the config refuse or hide pictures', async () => {
    const c = await createUser(admin, server, 'bea', { capabilities: ['ai.use'] });
    const id = ((await c.get('/auth/me')).body.user as UserDTO).id;
    const before = await c.post('/ai/images', { prompt: 'ein Fuchs' });
    expect(String(before.body?.error?.message ?? before.body?.message ?? '')).not.toContain('Gruppen');
    const g = (await admin.post('/admin/groups', { name: 'Ohne Bilder' })).body.group.id;
    await admin.patch(`/admin/groups/${g}/policy`, { aiTools: ['vault'] });
    await admin.put(`/admin/groups/${g}/members/${id}`);
    const r = await c.post('/ai/images', { prompt: 'ein Fuchs' });
    expect(r.status).toBe(403);
    const cfg = (await c.get('/ai/config')).body;
    expect(cfg.imageGen).toBeNull();
    expect(cfg.models.some((m: { kind: string }) => m.kind === 'image')).toBe(false);
    expect(cfg.blockedTools).toContain('images');
  });

  it('R3-AV03: a skill script needs "Code" too (an own skill would run any Python)', () => {
    const db = server.services.db;
    const users = server.services.users;
    const u = users.list().find((x) => x.username === 'vera')!;
    const g = server.services.groups.create('Nur Skills');
    GroupPolicies.for(db).set(g.id, { aiTools: ['skills'] });
    server.services.groups.addMember(g.id, u.id);
    for (const other of server.services.groups.groupIdsOf(u.id)) if (other !== g.id) server.services.groups.removeMember(other, u.id);
    expect(toolAllowed(db, u.id, { source: 'skills', tool: 'load_skill' })).toBe(true);
    expect(toolAllowed(db, u.id, { source: 'skills', tool: 'run_skill_script' })).toBe(false);
    GroupPolicies.for(db).set(g.id, { aiTools: ['skills', 'code'] });
    expect(toolAllowed(db, u.id, { source: 'skills', tool: 'run_skill_script' })).toBe(true);
  });

  it('R3-AV04/AV05: without "MCP" no MCP routes (settings show nothing); without "Mini-Apps" no "Bearbeiten lassen"', async () => {
    const c = await createUser(admin, server, 'mika', { capabilities: ['ai.use', 'ai.mcp'] });
    const id = ((await c.get('/auth/me')).body.user as UserDTO).id;
    expect((await c.get('/ai/mcp/prompts')).status).toBe(200);
    const app = (await c.post('/ai/apps', { title: 'Zähler', kind: 'app', source: '<p>1</p>' })).body.app;
    const g = (await admin.post('/admin/groups', { name: 'Ohne MCP' })).body.group.id;
    await admin.patch(`/admin/groups/${g}/policy`, { aiTools: ['vault'] });
    await admin.put(`/admin/groups/${g}/members/${id}`);
    expect((await c.get('/ai/mcp/prompts')).status).toBe(403);
    expect((await c.get('/ai/mcp/resources')).status).toBe(403);
    expect((await c.post('/ai/mcp/own', { name: 'x', transport: 'http', url: 'https://example.com/mcp' })).status).toBe(403);
    expect((await c.get('/ai/mcp')).body).toEqual({ servers: [], own: [], canAdd: false });
    expect((await c.put('/ai/messages/irgendwas/mcp-app/call/context', { context: null })).status).toBe(403);
    const edit = await c.post(`/ai/apps/${app.id}/edit`, { ask: 'Mach es blau' });
    expect(edit.status).toBe(403);
    expect(JSON.stringify(edit.body)).toContain('Gruppen');
  });
});
