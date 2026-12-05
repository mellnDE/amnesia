import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.7: server colour for new accounts and the login page; test mode "Gehört zu: Alle" for the Claude plan. */

function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: '2.1.300' }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

let reg: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;

/** Switches the test mode of the running server (normally set once by AI_CLAUDE_SHARE_ALL). */
const shareAll = (on: boolean) => ((server.services.ai.claude as unknown as { shareAll: boolean }).shareAll = on);

beforeAll(async () => {
  reg = await fakeRegistry();
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url, claudeShareAll: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false });
});
afterAll(async () => {
  await server.close();
  reg.close();
});

describe('server colour', () => {
  it('is set by the admin, shown on the login page and given to new accounts only', async () => {
    expect((await admin.get('/admin/settings')).body.settings.defaultAccent).toBe('');
    expect((await new Client(server.url).get('/info')).body.accent).toBe('');
    expect((await admin.put('/admin/settings', { defaultAccent: 'grün' })).status).toBe(400);
    expect((await alice.put('/admin/settings', { defaultAccent: '#16A34A' })).status).toBe(403);

    const saved = await admin.put('/admin/settings', { defaultAccent: '#16A34A' });
    expect(saved.body.settings.defaultAccent).toBe('#16A34A');
    // Visitors who are not signed in see it on the login page.
    expect((await new Client(server.url).get('/info')).body.accent).toBe('#16A34A');

    // New accounts start with it (admin-created and through an invite) and may change it.
    const bob = await createUser(admin, server, 'bob');
    expect((await bob.get('/auth/me/settings')).body.settings.appearance.accent).toBe('#16A34A');
    await bob.patch('/auth/me/settings', { appearance: { accent: '#DC2626' } });
    expect((await bob.get('/auth/me/settings')).body.settings.appearance.accent).toBe('#DC2626');
    await admin.put('/admin/settings', { invitesEnabled: true });
    const invite = (await admin.post('/admin/invites', { label: 'Farbe' })).body.invite;
    const carol = new Client(server.url);
    const joined = await carol.post(`/invites/${invite.token}/accept`, { username: 'carol', password: 'carol-password' });
    expect(joined.status).toBe(200);
    carol.token = joined.body.token;
    expect((await carol.get('/auth/me/settings')).body.settings.appearance.accent).toBe('#16A34A');

    // Existing accounts keep their own (here: the theme default).
    expect((await alice.get('/auth/me/settings')).body.settings.appearance.accent).toBe('');
    expect((await admin.get('/auth/me/settings')).body.settings.appearance.accent).toBe('');

    await admin.put('/admin/settings', { defaultAccent: '' });
    expect((await new Client(server.url).get('/info')).body.accent).toBe('');
    expect((await createUser(admin, server, 'dave').then((d) => d.get('/auth/me/settings'))).body.settings.appearance.accent).toBe('');
  });
});

describe('Claude plan: test mode "Gehört zu: Alle"', () => {
  let connId: string;
  let modelId: string;

  it('is only offered while the server runs in test mode', async () => {
    await admin.post('/admin/ai/claude-code/install');
    for (let i = 0; i < 100 && (await admin.get('/admin/ai/claude-code')).body.installing; i++) await new Promise((r) => setTimeout(r, 100));
    expect((await admin.get('/admin/ai/claude-code')).body.shareAllAllowed).toBe(true);

    shareAll(false);
    expect((await admin.get('/admin/ai/claude-code')).body.shareAllAllowed).toBe(false);
    const refused = await admin.post('/admin/ai/connections', { name: 'Test-Claude', type: 'claude-code', baseUrl: 'https://claude.ai', sharedAll: true });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('AI_CLAUDE_SHARE_ALL');
    shareAll(true);

    const created = await admin.post('/admin/ai/connections', { name: 'Test-Claude', type: 'claude-code', baseUrl: 'https://claude.ai', sharedAll: true });
    expect(created.status).toBe(200);
    expect(created.body.connection).toMatchObject({ sharedAll: true, owner: null });
    connId = created.body.connection.id;
    expect(JSON.stringify((await admin.get('/admin/audit')).body)).toContain('sharedAll');
  });

  it('lets every user with access use the shared plan, the model access still applies', async () => {
    await admin.post(`/admin/ai/connections/${connId}/claude/login/start`);
    expect((await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'mock-code' })).status).toBe(200);
    const sync = await admin.post(`/admin/ai/connections/${connId}/sync`);
    modelId = sync.body.models.find((m: any) => m.modelId === 'sonnet').id;
    await admin.patch(`/admin/ai/models/${modelId}`, { enabled: true, access: 'all' });

    expect((await alice.get('/ai/config')).body.models.map((m: any) => m.id)).toContain(modelId);
    expect((await admin.get('/ai/config')).body.models.map((m: any) => m.id)).toContain(modelId);
    // Restricted to nobody: the model's access applies like for any other connection.
    await admin.patch(`/admin/ai/models/${modelId}`, { access: 'restricted', users: [], groups: [] });
    expect((await alice.get('/ai/config')).body.models.map((m: any) => m.id)).not.toContain(modelId);
    await admin.patch(`/admin/ai/models/${modelId}`, { access: 'all' });
  });

  it('is closed again as soon as the server leaves test mode', async () => {
    shareAll(false);
    expect((await alice.get('/ai/config')).body.models.map((m: any) => m.id)).not.toContain(modelId);
    expect((await admin.get('/ai/config')).body.models.map((m: any) => m.id)).not.toContain(modelId);
    // Editing it then needs an owner.
    expect((await admin.patch(`/admin/ai/connections/${connId}`, { name: 'Umbenannt' })).status).toBe(400);
    shareAll(true);
  });

  it('signs out when it gets an owner again', async () => {
    const meId = (await alice.get('/auth/me')).body.user.id;
    const moved = await admin.patch(`/admin/ai/connections/${connId}`, { ownerId: meId, sharedAll: false });
    expect(moved.status).toBe(200);
    expect(moved.body.connection).toMatchObject({ sharedAll: false, owner: { id: meId }, oauth: { status: 'signed_out' } });
    expect((await admin.get('/ai/config')).body.models.map((m: any) => m.id)).not.toContain(modelId);
    expect((await alice.get('/ai/config')).body.models.map((m: any) => m.id)).toContain(modelId);
  });
});
