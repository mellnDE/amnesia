import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** Security fixes of the bugfix release 2.18.2 (register docs/plans/2026-10-20-bugfixes-2.18.2.md, docs/security/FINDINGS.md). */

let server: TestServer;
let admin: Client;
let owner: Client;
let viewer: Client;
let ids: Record<string, string>;
const P = encodeURIComponent;
const PW = 'pw-123456';

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  owner = await createUser(admin, server, 'owner');
  viewer = await createUser(admin, server, 'viewer');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
});
afterAll(async () => {
  await server.close();
});

async function vaultWith(name: string, files: string[], folders: string[]) {
  const v = (await owner.post('/vaults', { name })).body.vault.id as string;
  await owner.put(`/vaults/${v}/members/${ids.viewer}`, { role: 'viewer' });
  for (const f of folders) expect((await owner.post(`/vaults/${v}/files`, { path: f, type: 'folder' })).status).toBe(200);
  for (const f of files) expect((await owner.post(`/vaults/${v}/files`, { path: f, type: 'file', content: `kanarie ${f}` })).status).toBe(200);
  return v;
}
async function protect(v: string, path: string, lockRead = true) {
  const r = await owner.post(`/vaults/${v}/protections`, { path, password: PW, lockRead });
  expect(r.status).toBe(200);
  const id = r.body.protection.id as string;
  expect((await owner.post(`/vaults/${v}/protections/${id}/unlock`, { password: PW })).status).toBe(200);
  return id;
}
const move = (v: string, from: string, to: string) => owner.patch(`/vaults/${v}/files`, { from, to });
const exists = async (v: string, path: string) => ((await owner.get(`/vaults/${v}/tree`)).body.entries as { path: string }[]).some((e) => e.path === path);

describe('S-61 (Q-11): read-protected content cannot be moved out of its folder protection', () => {
  it('refuses moving an unlocked note out of a read-protected folder; viewers still cannot read it', async () => {
    const v = await vaultWith('Tresor-Move', ['Tresor/Geheim.md'], ['Tresor', 'Offen']);
    await protect(v, 'Tresor');
    const r = await move(v, 'Tresor/Geheim.md', 'Offen/Geheim.md');
    expect(r.status).toBe(409);
    expect(r.body.error?.message ?? r.body.message).toBe('Lesegeschützte Inhalte lassen sich nur innerhalb ihres Schutzes verschieben');
    // Also to the top level and by a rename that changes the folder (case does not help either).
    expect((await move(v, 'Tresor/Geheim.md', 'Geheim.md')).status).toBe(409);
    expect((await move(v, 'tresor/geheim.md', 'Geheim.md')).status).toBe(409);
    expect(await exists(v, 'Tresor/Geheim.md')).toBe(true);
    expect((await viewer.get(`/vaults/${v}/content?path=${P('Tresor/Geheim.md')}`)).status).toBe(423);
  });

  it('refuses moving a sub folder (or a folder holding protected content) out of a read protection, also nested', async () => {
    const v = await vaultWith('Tresor-Nested', ['A/B/C/Tief.md', 'A/B/Note.md'], ['A', 'A/B', 'A/B/C', 'Offen']);
    await protect(v, 'A');
    // A write protection inside the read protection moves along, the outer read protection would be lost.
    await protect(v, 'A/B', false);
    expect((await move(v, 'A/B', 'Offen/B')).status).toBe(409);
    expect((await move(v, 'A/B/C', 'C')).status).toBe(409);
    expect((await move(v, 'A/B/C/Tief.md', 'Offen/Tief.md')).status).toBe(409);
    expect(await exists(v, 'A/B/C/Tief.md')).toBe(true);
  });

  it('allows moves within the protection, into it, and of the protected entry itself (its protection moves along)', async () => {
    const v = await vaultWith('Tresor-Ok', ['Tresor/Geheim.md', 'Tresor/Unter/X.md', 'Frei.md', 'Datei.md'], ['Tresor', 'Tresor/Unter', 'Archiv']);
    await protect(v, 'Tresor');
    expect((await move(v, 'Tresor/Geheim.md', 'Tresor/Unter/Geheim.md')).status).toBe(200);
    expect((await move(v, 'Tresor/Unter/Geheim.md', 'Tresor/Neu.md')).status).toBe(200);
    expect((await move(v, 'Frei.md', 'Tresor/Frei.md')).status).toBe(200);
    // The protected folder itself (and a folder containing it) moves with its protection.
    expect((await move(v, 'Tresor', 'Archiv/Tresor')).status).toBe(200);
    expect((await viewer.get(`/vaults/${v}/content?path=${P('Archiv/Tresor/Neu.md')}`)).status).toBe(423);
    expect((await move(v, 'Archiv', 'Ablage')).status).toBe(200);
    expect((await viewer.get(`/vaults/${v}/content?path=${P('Ablage/Tresor/Neu.md')}`)).status).toBe(423);
    // A protection directly on a note moves along, wherever it goes.
    await protect(v, 'Datei.md');
    expect((await move(v, 'Datei.md', 'Woanders.md')).status).toBe(200);
    expect((await viewer.get(`/vaults/${v}/content?path=${P('Woanders.md')}`)).status).toBe(423);
  });

  it('a move into another read protection still leaves the own one (refused, like copying)', async () => {
    const v = await vaultWith('Tresor-Zwei', ['Eins/Geheim.md'], ['Eins', 'Zwei']);
    await protect(v, 'Eins');
    await protect(v, 'Zwei');
    expect((await move(v, 'Eins/Geheim.md', 'Zwei/Geheim.md')).status).toBe(409);
  });

  it('write-only folder protections do not block moving out (nothing to leak, the move needs the unlock)', async () => {
    const v = await vaultWith('Vorlagen', ['Vorlagen/V.md'], ['Vorlagen']);
    await protect(v, 'Vorlagen', false);
    expect((await move(v, 'Vorlagen/V.md', 'V.md')).status).toBe(200);
  });

  it('the AI move tool goes through the same check', async () => {
    const v = await vaultWith('Tresor-KI', ['Tresor/Geheim.md'], ['Tresor']);
    await protect(v, 'Tresor');
    await expect(server.services.workspace.moveEntry(v, 'Tresor/Geheim.md', 'Geheim.md')).rejects.toMatchObject({ status: 409 });
    expect(await exists(v, 'Tresor/Geheim.md')).toBe(true);
  });
});
