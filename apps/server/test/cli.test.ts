import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runCli } from '../src/cli.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

let dataDir: string;
let source: string;

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-cli-'));
  source = fs.mkdtempSync(path.join(os.tmpdir(), 'obsidian-vault-'));
  fs.mkdirSync(path.join(source, '.obsidian'));
  fs.writeFileSync(path.join(source, '.obsidian', 'app.json'), '{}');
  fs.mkdirSync(path.join(source, 'Projekte'));
  fs.writeFileSync(path.join(source, 'Projekte', 'Homelab.md'), '# Homelab\nLinks zu [[Index]] #infra');
  fs.writeFileSync(path.join(source, 'Index.md'), 'Start');
  process.env.DATA_DIR = dataDir;
});
afterAll(() => {
  delete process.env.DATA_DIR;
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.rmSync(source, { recursive: true, force: true });
});

it('imports an existing Obsidian vault folder and resets passwords', async () => {
  // Create the owner through a short-lived server.
  let server: TestServer = await startServer({ dataDir });
  await setupAdmin(server);
  await server.stop();

  expect(await runCli(['import', source, '--owner', 'admin', '--name', 'SMB Vault'])).toBe(true);
  expect(process.exitCode ?? 0).toBe(0);
  expect(await runCli(['reset-password', 'admin', 'brand-new-password'])).toBe(true);

  server = await startServer({ dataDir });
  try {
    const c = new Client(server.url);
    await c.login('admin', 'brand-new-password');
    const vault = (await c.get('/vaults')).body.vaults.find((v: any) => v.name === 'SMB Vault');
    expect(vault).toBeTruthy();
    const tree = (await c.get(`/vaults/${vault.id}/tree`)).body.entries.map((e: any) => e.path);
    expect(tree).toEqual(['Index.md', 'Projekte', 'Projekte/Homelab.md']);
    // .obsidian is kept on disk (Obsidian compatibility) but hidden in the app.
    expect(fs.existsSync(path.join(dataDir, 'vaults', vault.id, '.obsidian', 'app.json'))).toBe(true);
    const links = (await c.get(`/vaults/${vault.id}/links?path=Index.md`)).body;
    expect(links.backlinks.map((b: any) => b.path)).toEqual(['Projekte/Homelab.md']);
  } finally {
    await server.stop();
  }
});
