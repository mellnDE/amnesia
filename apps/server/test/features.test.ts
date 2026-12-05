import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { fileDocName, normalizeShareCode, SHARE_CODE_RE, treeDocName } from '@vault/shared';
import { generateShareCode } from '../src/services/groups.js';
import { Client, connect, createUser, setupAdmin, sleep, startServer, waitFor, type Live, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let carol: Client;
let ids: Record<string, string>;
const open: Live[] = [];
const P = encodeURIComponent;

async function live(c: Client, name: string) {
  const l = await connect(server, c.token!, name);
  open.push(l);
  return l;
}

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  carol = await createUser(admin, server, 'carol');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
});
afterAll(async () => {
  for (const l of open) l.destroy();
  await server.close();
});

/* ================================================================== */

describe('password protection', () => {
  let v: string;
  let pid: string;
  let folderPid: string;
  let fileId: string;

  beforeAll(async () => {
    v = (await alice.post('/vaults', { name: 'Geschützt' })).body.vault.id;
    fileId = (await alice.post(`/vaults/${v}/files`, { path: 'Tagebuch.md', type: 'file', content: 'Geheimer Gedanke #privat' })).body.entry.id;
    await alice.post(`/vaults/${v}/files`, { path: 'Offen.md', type: 'file', content: 'Siehe [[Tagebuch]] und [[Finanzen/Konto]]' });
    await alice.post(`/vaults/${v}/files`, { path: 'Finanzen/Konto.md', type: 'file', content: 'Kontostand vertraulich' });
    await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'editor' });
  });

  it('only the owner can protect, and only existing notes/folders', async () => {
    expect((await bob.post(`/vaults/${v}/protections`, { path: 'Tagebuch.md', password: 'pw-1234' })).status).toBe(403);
    expect((await alice.post(`/vaults/${v}/protections`, { path: 'Nope.md', password: 'pw-1234' })).status).toBe(404);
    expect((await alice.post(`/vaults/${v}/protections`, { path: 'Tagebuch.md', password: 'x' })).status).toBe(400);
    const r = await alice.post(`/vaults/${v}/protections`, { path: 'Tagebuch.md', password: 'pw-1234', lockRead: false });
    expect(r.status).toBe(200);
    pid = r.body.protection.id;
    expect((await alice.post(`/vaults/${v}/protections`, { path: 'Tagebuch.md', password: 'other' })).status).toBe(409);
    const tree = (await alice.get(`/vaults/${v}/tree`)).body.entries;
    expect(tree.find((e: any) => e.path === 'Tagebuch.md').protection).toEqual({ id: pid, lockRead: false });
  });

  it('edit lock: readable, but no writes for anybody (owner included) until unlocked', async () => {
    expect((await alice.get(`/vaults/${v}/content?path=Tagebuch.md`)).body.content).toBe('Geheimer Gedanke #privat');
    for (const c of [alice, bob]) {
      expect((await c.put(`/vaults/${v}/content?path=Tagebuch.md`, { content: 'x' })).status).toBe(423);
      expect((await c.patch(`/vaults/${v}/files`, { from: 'Tagebuch.md', to: 'X.md' })).status).toBe(423);
      expect((await c.del(`/vaults/${v}/files?path=Tagebuch.md`)).status).toBe(423);
    }
  });

  it('realtime: edit lock → read-only, unlocking re-authenticates with write access', async () => {
    const l = await live(bob, fileDocName(v, fileId));
    expect(l.provider.authorizedScope).toBe('readonly');
    expect((await bob.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'falsch' })).status).toBe(400);
    const r = await bob.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'pw-1234' });
    expect(r.status).toBe(200);
    expect(r.body.protections.find((p: any) => p.id === pid).unlocked).toBe(true);
    // Server closed the document for this session; a fresh auth now gets write access.
    await waitFor(() => l.closed, 3000, 'close after unlock');
    const l2 = await live(bob, fileDocName(v, fileId));
    expect(l2.provider.authorizedScope).toBe('read-write');
    // Unlock is per session: Alice is still locked.
    expect((await alice.put(`/vaults/${v}/content?path=Tagebuch.md`, { content: 'x' })).status).toBe(423);
    expect((await bob.put(`/vaults/${v}/content?path=Tagebuch.md`, { content: 'Bob war hier' })).status).toBe(200);
    // Locking again
    await bob.post(`/vaults/${v}/protections/lock`, {});
    expect((await bob.put(`/vaults/${v}/content?path=Tagebuch.md`, { content: 'y' })).status).toBe(423);
  });

  it('read lock on a folder hides content, search hits, tags, backlinks and export entries', async () => {
    const r = await alice.post(`/vaults/${v}/protections`, { path: 'Finanzen', password: 'geld-9876', lockRead: true });
    expect(r.status).toBe(200);
    folderPid = r.body.protection.id;
    for (const c of [alice, bob]) {
      expect((await c.get(`/vaults/${v}/content?path=${P('Finanzen/Konto.md')}`)).status).toBe(423);
      expect((await c.get(`/vaults/${v}/search?q=vertraulich`)).body.hits).toEqual([]);
      expect((await c.get(`/vaults/${v}/history?path=${P('Finanzen/Konto.md')}`)).status).toBe(423);
      expect((await c.post(`/vaults/${v}/files`, { path: 'Finanzen/Neu.md', type: 'file' })).status).toBe(423);
    }
    const zip = await alice.req('GET', `/vaults/${v}/export?scope=vault&format=zip-md`, undefined, true);
    const { unzipSync } = await import('fflate');
    expect(Object.keys(unzipSync(new Uint8Array(zip.body))).sort()).toEqual(['Offen.md', 'Tagebuch.md']);
    // Realtime is refused completely.
    const tree = (await alice.get(`/vaults/${v}/tree`)).body.entries;
    const kontoId = tree.find((e: any) => e.path === 'Finanzen/Konto.md').id;
    const l = await live(alice, fileDocName(v, kontoId));
    expect(l.authFailed).not.toBeNull();
    // After unlocking, everything is available for this session.
    await alice.post(`/vaults/${v}/protections/${folderPid}/unlock`, { password: 'geld-9876' });
    expect((await alice.get(`/vaults/${v}/content?path=${P('Finanzen/Konto.md')}`)).body.content).toBe('Kontostand vertraulich');
    expect((await alice.get(`/vaults/${v}/search?q=vertraulich`)).body.hits.map((h: any) => h.path)).toEqual(['Finanzen/Konto.md']);
    expect((await bob.get(`/vaults/${v}/search?q=vertraulich`)).body.hits).toEqual([]);
  });

  it('protections follow renames and are removed only with the password', async () => {
    await alice.post(`/vaults/${v}/protections/${folderPid}/unlock`, { password: 'geld-9876' });
    expect((await alice.patch(`/vaults/${v}/files`, { from: 'Finanzen', to: 'Geld' })).status).toBe(200);
    const list = (await alice.get(`/vaults/${v}/protections`)).body.protections;
    expect(list.find((p: any) => p.id === folderPid).path).toBe('Geld');
    expect((await bob.get(`/vaults/${v}/content?path=${P('Geld/Konto.md')}`)).status).toBe(423);
    expect((await alice.req('DELETE', `/vaults/${v}/protections/${folderPid}`, { password: 'falsch' })).status).toBe(400);
    expect((await bob.req('DELETE', `/vaults/${v}/protections/${folderPid}`, { password: 'geld-9876' })).status).toBe(403);
    expect((await alice.req('DELETE', `/vaults/${v}/protections/${folderPid}`, { password: 'geld-9876' })).status).toBe(200);
    expect((await bob.get(`/vaults/${v}/content?path=${P('Geld/Konto.md')}`)).status).toBe(200);
  });

  it('throttles password guessing', async () => {
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await carol.post(`/vaults/${v}/protections/${pid}/unlock`, { password: `x${i}` })).status;
    // Carol is not a member → 404 (no oracle); Bob guesses instead.
    expect(last).toBe(404);
    for (let i = 0; i < 6; i++) last = (await bob.post(`/vaults/${v}/protections/${pid}/unlock`, { password: `x${i}` })).status;
    expect(last).toBe(429);
    // Even the right password is refused while throttled.
    expect((await bob.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'pw-1234' })).status).toBe(429);
    const audit = (await admin.get('/admin/audit')).body.entries.filter((e: any) => e.action === 'protection.unlock.failed');
    expect(audit.length).toBeGreaterThanOrEqual(5);
  });
});

/* ================================================================== */

describe('profiles', () => {
  async function png(w = 64, h = 64) {
    return sharp({ create: { width: w, height: h, channels: 3, background: '#8b5cf6' } }).png().toBuffer();
  }

  it('re-encodes uploads to WebP and strips appended payloads (polyglot)', async () => {
    const payload = Buffer.from('<html><script>alert(1)</script></html>');
    const evil = Buffer.concat([await png(), payload]);
    const r = await alice.req('PUT', '/auth/me/avatar', evil);
    expect(r.status).toBe(200);
    expect(r.body.user.avatarVersion).toBeGreaterThan(0);
    const img = await bob.req('GET', `/users/${ids.alice}/avatar?v=${r.body.user.avatarVersion}`, undefined, true);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/webp');
    expect(img.headers.get('x-content-type-options')).toBe('nosniff');
    expect(img.headers.get('content-security-policy')).toContain('sandbox');
    expect(img.body.subarray(8, 12).toString()).toBe('WEBP');
    expect(img.body.includes(Buffer.from('<script>'))).toBe(false);
    const meta = await sharp(img.body).metadata();
    expect([meta.width, meta.height]).toEqual([256, 256]);
  });

  it('rejects SVG, GIF, disguised and oversized files', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>');
    expect((await alice.req('PUT', '/auth/me/avatar', svg)).status).toBe(400);
    const gif = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } }).gif().toBuffer();
    expect((await alice.req('PUT', '/auth/me/avatar', gif)).status).toBe(400);
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>alert(1)</script>')]);
    expect((await alice.req('PUT', '/auth/me/avatar', fakeJpeg)).status).toBe(400);
    const big = Buffer.concat([await png(), Buffer.alloc(2.5 * 1024 * 1024)]);
    expect([400, 413]).toContain((await alice.req('PUT', '/auth/me/avatar', big)).status);
    expect((await new Client(server.url).get(`/users/${ids.alice}/avatar`)).status).toBe(401);
  });

  it('removes the avatar', async () => {
    expect((await alice.req('DELETE', '/auth/me/avatar')).body.user.avatarVersion).toBe(0);
    expect((await bob.get(`/users/${ids.alice}/avatar`)).status).toBe(404);
  });

  it('rejects spoofing characters in display names', async () => {
    expect((await alice.patch('/auth/me', { displayName: '‮nimda' })).status).toBe(400);
    expect((await alice.patch('/auth/me', { displayName: 'Alice A.' })).body.user.displayName).toBe('Alice A.');
  });

  it('invisible users broadcast no presence and are not listed online', async () => {
    const v = (await alice.post('/vaults', { name: 'Presence' })).body.vault.id;
    await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'editor' });
    const watcher = await live(alice, treeDocName(v));
    expect((await bob.patch('/auth/me', { presence: 'invisible' })).body.user.presence).toBe('invisible');
    const b = await live(bob, treeDocName(v));
    b.provider.setAwarenessField('user', { id: ids.bob, name: 'Bob' });
    await sleep(500);
    const visibleIds = [...watcher.provider.awareness!.getStates().values()].map((s: any) => s.user?.id);
    expect(visibleIds).not.toContain(ids.bob);
    expect((await alice.get(`/vaults/${v}/online`)).body.users.map((u: any) => u.userId)).not.toContain(ids.bob);
    await bob.patch('/auth/me', { presence: 'online' });
    const b2 = await live(bob, treeDocName(v));
    b2.provider.setAwarenessField('user', { id: ids.bob, name: 'Bob' });
    await waitFor(() => [...watcher.provider.awareness!.getStates().values()].some((s: any) => s.user?.id === ids.bob), 3000, 'visible again');
  });

  it('users can opt out of invitations; existing shares are kept', async () => {
    const v = (await alice.post('/vaults', { name: 'Einladungen' })).body.vault.id;
    await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'viewer' });
    await bob.patch('/auth/me', { allowInvites: false });
    await carol.patch('/auth/me', { allowInvites: false });
    expect((await alice.put(`/vaults/${v}/members/${ids.carol}`, { role: 'viewer' })).status).toBe(403);
    // Existing membership stays and its role can still be changed.
    expect((await bob.get(`/vaults/${v}`)).status).toBe(200);
    expect((await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'editor' })).status).toBe(200);
    const dir = (await alice.get('/users')).body.users;
    expect(dir.find((u: any) => u.id === ids.carol).allowInvites).toBe(false);
    await bob.patch('/auth/me', { allowInvites: true });
    await carol.patch('/auth/me', { allowInvites: true });
  });
});

/* ================================================================== */

describe('ownership transfer via role', () => {
  it('choosing "owner" for a member transfers the vault', async () => {
    const v = (await alice.post('/vaults', { name: 'Übergabe' })).body.vault.id;
    await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'editor' });
    expect((await bob.put(`/vaults/${v}/members/${ids.bob}`, { role: 'owner' })).status).toBe(403);
    expect((await alice.put(`/vaults/${v}/members/${ids.carol}`, { role: 'owner' })).status).toBe(400);
    const r = await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'owner' });
    expect(r.status).toBe(200);
    expect(r.body.members.find((m: any) => m.role === 'owner').user.id).toBe(ids.bob);
    expect((await alice.get(`/vaults/${v}`)).body.vault.role).toBe('editor');
  });
});

/* ================================================================== */

describe('groups & share codes', () => {
  let v: string;
  let g: string;
  let fileId: string;

  beforeAll(async () => {
    v = (await alice.post('/vaults', { name: 'Team Wissen' })).body.vault.id;
    fileId = (await alice.post(`/vaults/${v}/files`, { path: 'Start.md', type: 'file', content: 'Hallo Team' })).body.entry.id;
  });

  it('generates well-formed 80-bit codes', () => {
    const codes = new Set(Array.from({ length: 200 }, generateShareCode));
    expect(codes.size).toBe(200);
    for (const c of codes) expect(c).toMatch(SHARE_CODE_RE);
    const c = [...codes][0];
    expect(normalizeShareCode(c.toLowerCase().replace(/-/g, ' '))).toBe(c);
  });

  it('only admins manage groups', async () => {
    expect((await alice.post('/admin/groups', { name: 'Team' })).status).toBe(403);
    const r = await admin.post('/admin/groups', { name: 'Team' });
    expect(r.status).toBe(200);
    g = r.body.group.id;
    expect((await admin.post('/admin/groups', { name: 'team' })).status).toBe(409);
    await admin.put(`/admin/groups/${g}/members/${ids.carol}`);
  });

  it('owner creates a share code, admin redeems it once, group members get access', async () => {
    expect((await bob.post(`/vaults/${v}/share-codes`, { role: 'viewer' })).status).toBe(404);
    const r = await alice.post(`/vaults/${v}/share-codes`, { role: 'viewer', validHours: 1 });
    expect(r.status).toBe(200);
    const code = r.body.code.code as string;
    expect(code).toMatch(SHARE_CODE_RE);
    // The plaintext code is never listed again.
    const listed = (await alice.get(`/vaults/${v}/groups`)).body.codes;
    expect(listed).toHaveLength(1);
    expect(listed[0].code).toBeUndefined();
    expect(listed[0].hint).toBe(code.slice(-4));
    // Owner cannot redeem it for a group himself.
    expect((await alice.post(`/admin/groups/${g}/redeem`, { code })).status).toBe(403);
    expect((await carol.get(`/vaults/${v}`)).status).toBe(404);
    const red = await admin.post(`/admin/groups/${g}/redeem`, { code: code.toLowerCase() });
    expect(red.status).toBe(200);
    expect(red.body.group.vaults.map((x: any) => [x.name, x.role])).toEqual([['Team Wissen', 'viewer']]);
    // Group member has viewer access now.
    expect((await carol.get(`/vaults/${v}`)).body.vault.role).toBe('viewer');
    expect((await carol.put(`/vaults/${v}/content?path=Start.md`, { content: 'x' })).status).toBe(403);
    expect((await carol.get('/vaults')).body.vaults.map((x: any) => x.id)).toContain(v);
    const members = (await alice.get(`/vaults/${v}/members`)).body.members;
    expect(members.find((m: any) => m.user.id === ids.carol).viaGroup.name).toBe('Team');
    // Single use.
    expect((await admin.post(`/admin/groups/${g}/redeem`, { code })).status).toBe(400);
    // The admin still has no read access to the vault itself.
    expect((await admin.get(`/vaults/${v}`)).status).toBe(404);
  });

  it('revoked and garbage codes fail with the same generic message', async () => {
    const r = await alice.post(`/vaults/${v}/share-codes`, { role: 'editor' });
    await alice.del(`/vaults/${v}/share-codes/${r.body.code.id}`);
    const a = await admin.post(`/admin/groups/${g}/redeem`, { code: r.body.code.code });
    const b = await admin.post(`/admin/groups/${g}/redeem`, { code: 'VSC-AAAA-BBBB-CCCC-DDDD' });
    expect(a.status).toBe(400);
    expect(b.status).toBe(400);
    expect(a.body.message).toBe(b.body.message);
  });

  it('expired codes cannot be redeemed', async () => {
    const r = await alice.post(`/vaults/${v}/share-codes`, { role: 'editor' });
    server.services.db.run('UPDATE vault_share_codes SET expires_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), r.body.code.id);
    expect((await admin.post(`/admin/groups/${g}/redeem`, { code: r.body.code.code })).status).toBe(400);
  });

  it('highest role wins; admin may only lower within the granted role', async () => {
    expect((await admin.patch(`/admin/groups/${g}/vaults/${v}`, { role: 'editor' })).status).toBe(400);
    await alice.put(`/vaults/${v}/members/${ids.carol}`, { role: 'editor' });
    expect((await carol.get(`/vaults/${v}`)).body.vault.role).toBe('editor');
    await alice.del(`/vaults/${v}/members/${ids.carol}`);
    expect((await carol.get(`/vaults/${v}`)).body.vault.role).toBe('viewer');
    // Owner may raise the group's role.
    await alice.patch(`/vaults/${v}/groups/${g}`, { role: 'editor' });
    expect((await carol.get(`/vaults/${v}`)).body.vault.role).toBe('editor');
  });

  it('group members cannot leave themselves; unlinking revokes access live', async () => {
    expect((await carol.del(`/vaults/${v}/members/${ids.carol}`)).status).toBe(403);
    const l = await live(carol, fileDocName(v, fileId));
    expect(l.authFailed).toBeNull();
    expect((await alice.del(`/vaults/${v}/groups/${g}`)).status).toBe(200);
    await waitFor(() => l.closed, 3000, 'disconnect after unlink');
    expect((await carol.get(`/vaults/${v}`)).status).toBe(404);
  });

  it('admins add their own vaults directly, foreign vaults only via code', async () => {
    const own = (await admin.post('/vaults', { name: 'Admin Vault' })).body.vault.id;
    expect((await admin.put(`/admin/groups/${g}/vaults/${own}`, { role: 'editor' })).status).toBe(200);
    expect((await carol.get(`/vaults/${own}`)).body.vault.role).toBe('editor');
    expect((await admin.put(`/admin/groups/${g}/vaults/${v}`, { role: 'editor' })).status).toBe(403);
  });

  it('removing a member or deleting the group revokes access', async () => {
    const own = (await admin.get('/vaults')).body.vaults.find((x: any) => x.name === 'Admin Vault').id;
    await admin.del(`/admin/groups/${g}/members/${ids.carol}`);
    expect((await carol.get(`/vaults/${own}`)).status).toBe(404);
    await admin.put(`/admin/groups/${g}/members/${ids.carol}`);
    expect((await carol.get(`/vaults/${own}`)).status).toBe(200);
    await admin.del(`/admin/groups/${g}`);
    expect((await carol.get(`/vaults/${own}`)).status).toBe(404);
  });

  it('throttles code redemption', async () => {
    const g2 = (await admin.post('/admin/groups', { name: 'Brute' })).body.group.id;
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await admin.post(`/admin/groups/${g2}/redeem`, { code: generateShareCode() })).status;
    expect(last).toBe(429);
  });

  it('transferring ownership revokes open share codes', async () => {
    const v2 = (await alice.post('/vaults', { name: 'Codes' })).body.vault.id;
    await alice.post(`/vaults/${v2}/share-codes`, { role: 'viewer' });
    await alice.put(`/vaults/${v2}/members/${ids.bob}`, { role: 'editor' });
    await alice.put(`/vaults/${v2}/members/${ids.bob}`, { role: 'owner' });
    expect((await bob.get(`/vaults/${v2}/groups`)).body.codes).toEqual([]);
  });
});

describe('awareness sanitizing', () => {
  it('overrides spoofed identity and unsafe colors', async () => {
    const v = (await alice.post('/vaults', { name: 'Spoof' })).body.vault.id;
    await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'editor' });
    const watcher = await live(alice, treeDocName(v));
    const b = await live(bob, treeDocName(v));
    b.provider.setAwarenessField('user', { id: ids.admin, name: 'Admin', color: 'red; background-image: url(https://evil.example/x)' });
    await waitFor(() => [...watcher.provider.awareness!.getStates().values()].some((s: any) => s.user?.id === ids.bob), 3000, 'bob state');
    const st = [...watcher.provider.awareness!.getStates().values()].find((s: any) => s.user?.id === ids.bob) as any;
    expect(st.user.name).toBe('bob');
    expect(st.user.color).toBe('#8b5cf6');
    expect([...watcher.provider.awareness!.getStates().values()].some((s: any) => s.user?.name === 'Admin' && s.user?.id === ids.admin)).toBe(false);
  });
});
