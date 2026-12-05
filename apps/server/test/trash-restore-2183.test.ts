import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupAdmin, startServer, type Client, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-193: restoring from the trash moved the history of every file with
 * `UPDATE file_versions … WHERE vault_id = ? AND file_id = ?` – SQLite took the index by vault and path and read every
 * version of the vault per file (46 ms per file with 109 000 versions; 5 000 files blocked the server for 37 s).
 */

let server: TestServer;
let admin: Client;
let vaultId: string;
const N = 300;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Papierkorb groß' })).body.vault.id;
  const dir = path.join(server.dataDir, 'vaults', vaultId, 'Ordner');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < N; i++) fs.writeFileSync(path.join(dir, `Notiz ${i}.md`), `Inhalt ${i} Garten`);
  await admin.get(`/vaults/${vaultId}/tree`);
  // A long history of other files of the vault.
  const db = server.services.db;
  db.transaction(() => {
    for (let i = 0; i < 80_000; i++) db.run('INSERT INTO file_versions (vault_id, file_id, path, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)', vaultId, `alt-${i % 4000}`, `Alt/${i % 4000}.md`, 'früher', null, new Date(i * 1000).toISOString());
  });
}, 120_000);
afterAll(() => server.close());

describe('Q-193: restoring many files from the trash', () => {
  it('moves their history by the index of the file, without a long blockade', { timeout: 120_000 }, async () => {
    expect((await admin.del(`/vaults/${vaultId}/files?path=Ordner`)).status).toBe(200);
    const items = (await admin.get(`/vaults/${vaultId}/trash`)).body.items;
    expect(items[0].versionIds.length).toBe(N);
    const sqls: string[] = [];
    const db = server.services.db;
    const run = db.run.bind(db);
    db.run = (sql: string, ...p: unknown[]) => (sqls.push(sql), run(sql, ...p));
    let r;
    try {
      r = await admin.post(`/vaults/${vaultId}/trash/restore`, { name: items[0].name });
    } finally {
      db.run = run;
    }
    expect(r.status).toBe(200);
    expect(r.body.path).toBe('Ordner');
    const updates = [...new Set(sqls.filter((s) => /UPDATE file_versions/.test(s)))];
    expect(updates.length).toBe(1);
    const plan = db.all<{ detail: string }>('EXPLAIN QUERY PLAN ' + updates[0], 'a', 'b', vaultId).map((x) => x.detail).join(' ');
    expect(plan).toContain('file_versions_file');
    // The plan instead of the time (no flakes on a busy machine): before ~30 ms per file here, 8–9 s in one piece;
    // now ~0.1 s for all.
    // The history is back with the restored files, and they are found again.
    const h = await admin.get(`/vaults/${vaultId}/history?path=${encodeURIComponent('Ordner/Notiz 7.md')}`);
    expect(h.body.versions.length).toBeGreaterThanOrEqual(1);
    const s = await admin.get(`/vaults/${vaultId}/search?q=${encodeURIComponent('path:Ordner Garten')}`);
    expect(s.body.hits.length).toBe(50);
  });

  it('every lookup of versions by file in a vault uses the index by file', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/services/workspace.ts'), 'utf8');
    expect(src).not.toMatch(/file_versions[^'`]*WHERE vault_id = \? AND file_id = \?/);
  });
});
