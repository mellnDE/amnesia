import fs from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fileDocName } from '@vault/shared';
import { connect, setupAdmin, sleep, startServer, type Live, type TestServer } from './helpers.js';

/*
 * 2.18.2 (W3A-2): with a browser on a vault, SIGTERM never finished – the /sync WebSocket is upgraded outside fastify,
 * so app.close() waited for it forever (Docker killed the process after 10 s, the database was never closed).
 */

let server: TestServer;
const open: Live[] = [];

afterAll(async () => {
  for (const l of open) l.destroy();
  fs.rmSync(server.dataDir, { recursive: true, force: true });
});

describe('shutdown with open realtime connections', () => {
  it('close() ends while a client is connected, and the typed text is on disk', async () => {
    server = await startServer();
    const admin = await setupAdmin(server);
    const vaultId = (await admin.post('/vaults', { name: 'Ende' })).body.vault.id;
    const r = await admin.post(`/vaults/${vaultId}/files`, { path: 'Offen.md', type: 'file', content: '' });
    const l = await connect(server, admin.token!, fileDocName(vaultId, r.body.entry.id));
    open.push(l);
    l.text.insert(0, 'noch getippt');
    await sleep(50);

    const result = await Promise.race([server.stop().then(() => 'closed'), sleep(4000).then(() => 'hangs')]);
    expect(result).toBe('closed');
    expect(fs.readFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Offen.md'), 'utf8')).toBe('noch getippt');
  });
});
