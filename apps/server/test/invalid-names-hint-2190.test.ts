import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invalidNameReason } from '@vault/shared';
import { createUser, setupAdmin, startServer, type Client, type TestServer } from './helpers.js';

/*
 * 2.19, Q-205 follow-up: files with names the app does not allow ("A: Termin.md") were missing from the tree with a
 * line in the server log only. GET /vaults/:id/invalid-names lists them with the reason (vault settings → Files &
 * links) – only what the session may see: nothing inside a read-protected folder that is locked for it, nothing for
 * someone without access to the vault.
 */

let server: TestServer;
let admin: Client;
let other: Client;
let v: string;
const write = (p: string, c = 'x') => {
  const f = path.join(server.dataDir, 'vaults', v, p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, c);
};

beforeAll(async () => {
  server = await startServer({ watchFiles: false });
  admin = await setupAdmin(server);
  other = await createUser(admin, server, 'andere');
  v = (await admin.post('/vaults', { name: 'Namen' })).body.vault.id;
  await admin.post(`/vaults/${v}/files`, { path: 'Geheim/Offen.md', type: 'file', content: 'x' });
  write('A: Termin.md');
  write('Ordner./Drin.md');
  write('Ordner./B: auch.md'); // below an invalid folder: not listed on its own
  write('Projekt/Frage?.md');
  write('Projekt/Ende ');
  write('Geheim/C: verborgen.md');
  write('.trash/D: weg.md'); // hidden entries are not looked at
  write('Gut.md');
}, 60_000);
afterAll(() => server.close());

describe('Q-205 follow-up: names left out of the tree, listed', () => {
  it('reasons per name', () => {
    expect(invalidNameReason('A: Termin.md')).toEqual({ reason: 'chars', chars: ':' });
    expect(invalidNameReason('a<b>|c?.md')).toEqual({ reason: 'chars', chars: '<>|?' });
    expect(invalidNameReason('Tab\there.md')).toEqual({ reason: 'chars', chars: '^' });
    expect(invalidNameReason('Ordner.')).toEqual({ reason: 'end' });
    expect(invalidNameReason('Ende ')).toEqual({ reason: 'end' });
    expect(invalidNameReason('x'.repeat(256))).toEqual({ reason: 'long' });
    expect(invalidNameReason('Gut.md')).toBeNull();
  });

  it('lists every name the tree leaves out, with type and reason, in path order', async () => {
    const r = await admin.get(`/vaults/${v}/invalid-names`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ total: 5, entries: ALL });
    // The tree itself still leaves them out.
    const tree = (await admin.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path).sort();
    expect(tree.filter((p: string) => ALL.some((e) => e.path === p))).toEqual([]);
  });

  it('nothing inside a read-protected folder that is locked for the session', async () => {
    expect((await admin.post(`/vaults/${v}/protections`, { path: 'Geheim', password: 'pw-123456', lockRead: true })).status).toBe(200);
    await admin.post(`/vaults/${v}/protections/lock`, {});
    const r = await admin.get(`/vaults/${v}/invalid-names`);
    expect(r.body.total).toBe(4);
    expect(r.body.entries.map((e: any) => e.path)).toEqual(['A: Termin.md', 'Ordner.', 'Projekt/Ende ', 'Projekt/Frage?.md']);
    // Unlocked for this session: listed again.
    const pid = (await admin.get(`/vaults/${v}/protections`)).body.protections[0].id;
    await admin.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'pw-123456' });
    expect((await admin.get(`/vaults/${v}/invalid-names`)).body.total).toBe(5);
  });

  it('only for members of the vault', async () => {
    expect([403, 404]).toContain((await other.get(`/vaults/${v}/invalid-names`)).status);
  });
});

const ALL = [
  { path: 'A: Termin.md', type: 'file', reason: 'chars', chars: ':' },
  { path: 'Geheim/C: verborgen.md', type: 'file', reason: 'chars', chars: ':' },
  { path: 'Ordner.', type: 'folder', reason: 'end' },
  { path: 'Projekt/Ende ', type: 'file', reason: 'end' },
  { path: 'Projekt/Frage?.md', type: 'file', reason: 'chars', chars: '?' },
];
