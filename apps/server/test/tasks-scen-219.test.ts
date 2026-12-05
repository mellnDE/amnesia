import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Database } from '../src/db.js';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.19 (U-T, task overview), scenarios of the review (P6): the task rows follow renames, moved folders, the trash,
 * changes on disk (watcher), a restart, and the update from index format 1 (2.18.3: stamps "1|…", no task rows).
 */

describe('task index: scenarios', () => {
  let server: TestServer;
  let admin: Client;
  let v: string;
  const all = async () => (await admin.get(`/vaults/${v}/tasks?status=all`)).body;
  const rows = () => server.services.db.all<{ path: string; line: number; text: string }>('SELECT path, line, text FROM note_tasks WHERE vault_id = ? ORDER BY path, line', v);
  const paths = () => rows().map((r) => r.path);
  const disk = (p: string) => path.join(server.dataDir, 'vaults', v, p);
  afterAll(async () => server?.close());

  it('rename, folder move, trash, changes on disk, invalid names, restart', async () => {
    server = await startServer({ watchFiles: true, storeDebounceMs: 100 });
    admin = await setupAdmin(server);
    v = (await admin.post('/vaults', { name: 'T' })).body.vault.id;
    await admin.get(`/vaults/${v}/tree`);
    await admin.post(`/vaults/${v}/files`, { path: 'A.md', type: 'file', content: '- [ ] a1\n- [x] a2' });
    await admin.post(`/vaults/${v}/files`, { path: 'F/B.md', type: 'file', content: '- [ ] b1' });
    await admin.post(`/vaults/${v}/files`, { path: 'F/G/C.md', type: 'file', content: '- [ ] c1' });
    await waitFor(async () => (await all()).total === 4, 5000, 'index');

    expect((await admin.patch(`/vaults/${v}/files`, { from: 'A.md', to: 'A2.md' })).status).toBe(200);
    await waitFor(() => paths().join() === 'A2.md,A2.md,F/B.md,F/G/C.md', 5000, 'rename');

    expect((await admin.patch(`/vaults/${v}/files`, { from: 'F', to: 'H/F' })).status).toBe(200);
    await waitFor(() => paths().join() === 'A2.md,A2.md,H/F/B.md,H/F/G/C.md', 5000, 'move');

    expect((await admin.del(`/vaults/${v}/files?path=A2.md`)).status).toBe(200);
    await waitFor(() => !paths().some((p) => p.includes('A2')), 5000, 'trash');
    expect((await all()).tasks.some((t: { path: string }) => t.path.startsWith('.trash'))).toBe(false);

    fs.writeFileSync(disk('H/F/B.md'), '- [ ] b1\n- [ ] b2 extern');
    await waitFor(async () => (await all()).tasks.some((t: { text: string }) => t.text === 'b2 extern'), 8000, 'watch change');
    fs.writeFileSync(disk('X.md'), '- [ ] x extern');
    await waitFor(async () => (await all()).tasks.some((t: { text: string }) => t.text === 'x extern'), 8000, 'watch new');
    fs.rmSync(disk('H'), { recursive: true });
    await waitFor(async () => !(await all()).tasks.some((t: { path: string }) => t.path.startsWith('H/')), 8000, 'watch removed');

    // Names no vault path may have (Q-205) never meet the view tab ":tasks".
    fs.writeFileSync(disk(':tasks'), '- [ ] colon');
    fs.writeFileSync(disk('Y:Z.md'), '- [ ] colon md');
    await new Promise((r) => setTimeout(r, 1500));
    expect(paths()).toEqual(['X.md']);

    await server.stop();
    server = await startServer({ dataDir: server.dataDir, watchFiles: true, storeDebounceMs: 100 });
    admin = new Client(server.url);
    await admin.login('admin', 'admin-password');
    await server.services.workspace.tree(v);
    expect(rows()).toEqual([{ path: 'X.md', line: 0, text: 'x extern' }]);
  });

  it('update from index format 1: every note indexed again, the tasks are there', async () => {
    const dir = server.dataDir;
    await server.stop();
    // A 2.18.3 database: stamps of format 1, no task rows.
    const db = new Database(path.join(dir, 'vault-server.db'));
    db.run("UPDATE note_stamps SET stamp = '1' || substr(stamp, instr(stamp, '|'))");
    db.run('DELETE FROM note_tasks');
    expect(db.all('SELECT stamp FROM note_stamps').every((r: any) => String(r.stamp).startsWith('1|'))).toBe(true);
    db.close();
    server = await startServer({ dataDir: dir, watchFiles: true, storeDebounceMs: 100 });
    admin = new Client(server.url);
    await admin.login('admin', 'admin-password');
    await server.services.workspace.tree(v);
    await waitFor(() => rows().length === 1, 5000, 'reindex after update');
    expect(rows()).toEqual([{ path: 'X.md', line: 0, text: 'x extern' }]);
  });
});
