import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.2: sandbox page of the custom widget, recently edited notes. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
});
afterAll(() => server.close());

describe('custom widget sandbox', () => {
  it('is served without login, sandboxed by CSP and frameable', async () => {
    const r = await new Client(server.url).get('/widgets/sandbox');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    const csp = r.headers.get('content-security-policy') ?? '';
    // Opaque origin (no cookies, storage or API session) and no same-origin escape hatch.
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('connect-src https:');
    expect(r.headers.get('x-frame-options')).toBeNull();
    expect(String(r.body)).toContain('vault-widget-ready');
  });
});

describe('recently edited notes', () => {
  it('lists edits separately from openings and needs write access', async () => {
    const v = (await alice.post('/vaults', { name: 'Edits' })).body.vault;
    for (const p of ['A.md', 'B.md']) await alice.put(`/vaults/${v.id}/content?path=${encodeURIComponent(p)}`, { content: `# ${p}\n` });
    await alice.post(`/vaults/${v.id}/recent`, { path: 'A.md', edited: true });
    await new Promise((r) => setTimeout(r, 5));
    await alice.post(`/vaults/${v.id}/recent`, { path: 'B.md' });
    const list = async (mode: string) => (await alice.get(`/auth/me/recent?limit=5&mode=${mode}`)).body.files;
    expect((await list('opened')).map((f: any) => f.path)).toEqual(['B.md', 'A.md']);
    const edited = await list('edited');
    expect(edited.map((f: any) => f.path)).toEqual(['A.md']);
    expect(edited[0].editedAt).toBeTruthy();
    // Opening again keeps the edit time.
    await alice.post(`/vaults/${v.id}/recent`, { path: 'A.md' });
    expect((await list('edited'))[0].editedAt).toBe(edited[0].editedAt);

    // Readers may report openings, but no edits.
    const added = await alice.put(`/vaults/${v.id}/members/${(await bob.get('/auth/me')).body.user.id}`, { role: 'viewer' });
    expect(added.status).toBeLessThan(300);
    expect((await bob.post(`/vaults/${v.id}/recent`, { path: 'A.md' })).status).toBe(200);
    expect((await bob.post(`/vaults/${v.id}/recent`, { path: 'A.md', edited: true })).status).toBe(403);
  });
});
