import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWatcher, isWatchLimitError, watcherBackend } from '../src/services/file-watcher.js';
import { Client, setupAdmin, sleep, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.18.3, W5-S2 – Q-196: chokidar 5 opens one fs.watch per file; on macOS each is a descriptor, and from ~10 000
 * files on the server ran out of them (EMFILE) and accepted no connections. macOS and Windows now watch natively and
 * recursively (one handle); a watcher that runs out of descriptors or inotify watches is switched off with a warning.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const emfile = () => Object.assign(new Error('EMFILE: too many open files, watch'), { code: 'EMFILE', syscall: 'watch' });

describe('Q-196: watcher backend by platform', () => {
  it('macOS and Windows watch natively, Linux keeps chokidar', () => {
    expect(watcherBackend('darwin')).toBe('native');
    expect(watcherBackend('win32')).toBe('native');
    expect(watcherBackend('linux')).toBe('chokidar');
    expect(watcherBackend('freebsd')).toBe('chokidar');
  });

  it('knows the errors of an exhausted system', () => {
    expect(isWatchLimitError(emfile())).toBe(true);
    expect(isWatchLimitError(Object.assign(new Error('ENOSPC: System limit for number of file watchers reached'), { code: 'ENOSPC' }))).toBe(true);
    expect(isWatchLimitError(Object.assign(new Error('x'), { code: 'ENFILE' }))).toBe(true);
    expect(isWatchLimitError(new Error('Error: EMFILE: too many open files'))).toBe(true);
    expect(isWatchLimitError(Object.assign(new Error('gone'), { code: 'ENOENT' }))).toBe(false);
    expect(isWatchLimitError(null)).toBe(false);
  });
});

describe('Q-196: watcher out of descriptors', () => {
  let server: TestServer;
  let admin: Client;
  const logs: string[] = [];
  const ws = () => server.services.workspace as any;

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    await ws().watcherReady();
  });
  afterAll(async () => {
    await server.close();
  });

  it.each(['native', 'chokidar'] as const)('an EMFILE switches the %s watcher off with a warning, the server keeps answering', async (backend) => {
    await ws().watcher?.close();
    ws().watcher = null;
    ws().opts.watchBackend = backend;
    ws().startWatcher();
    await ws().watcherReady();
    const watcher = ws().watcher;
    expect(watcher).not.toBeNull();
    const realLog = ws().log;
    ws().log = (msg: string) => logs.push(msg);
    try {
      watcher.emit('error', emfile());
      watcher.emit('error', emfile()); // chokidar reports every failed watch: one warning
    } finally {
      ws().log = realLog;
    }
    expect(ws().watcher).toBeNull();
    expect(ws().watcherDisabled).toContain('EMFILE');
    expect(logs.filter((l) => l.startsWith('WARNUNG: Datei-Watcher abgeschaltet'))).toHaveLength(1);
    logs.length = 0;
    // The server goes on without it.
    const v = (await admin.post('/vaults', { name: `Ohne Watcher ${backend}` })).body.vault.id;
    expect((await admin.post(`/vaults/${v}/files`, { path: 'A.md', type: 'file', content: 'a' })).status).toBe(200);
    expect((await admin.get(`/vaults/${v}/content?path=A.md`)).body.content).toBe('a');
    // Other errors are only logged, the watcher stays.
    ws().startWatcher();
    await ws().watcherReady();
    const again = ws().watcher;
    again.emit('error', Object.assign(new Error('EACCES'), { code: 'EACCES' }));
    expect(ws().watcher).toBe(again);
    expect(ws().watcherDisabled).toBeNull();
  });

  it('the native watcher still sees external changes, also of a folder moved in from outside', async () => {
    await ws().watcher?.close();
    ws().watcher = null;
    ws().opts.watchBackend = 'native';
    ws().startWatcher();
    await ws().watcherReady();
    const v = (await admin.post('/vaults', { name: 'Nativ' })).body.vault.id;
    await admin.get(`/vaults/${v}/tree`);
    const disk = (p: string) => path.join(server.dataDir, 'vaults', v, p);
    const tree = async () => ((await admin.get(`/vaults/${v}/tree`)).body.entries as any[]).map((e) => e.path);
    fs.writeFileSync(disk('Extern.md'), 'von außen');
    await waitFor(async () => (await tree()).includes('Extern.md'), 5000, 'external add');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'q196-'));
    fs.mkdirSync(path.join(outside, 'Mappe', 'Unter'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'Mappe', 'Unter', 'Tief.md'), 'tief');
    fs.renameSync(path.join(outside, 'Mappe'), disk('Mappe'));
    await waitFor(async () => (await tree()).includes('Mappe/Unter/Tief.md'), 5000, 'moved-in folder walked');
    fs.rmSync(outside, { recursive: true, force: true });
    // Ignored paths stay out of the tree.
    fs.mkdirSync(disk('.trash'), { recursive: true });
    fs.writeFileSync(disk('.trash/Weg.md'), 'x');
    fs.rmSync(disk('Extern.md'));
    await waitFor(async () => !(await tree()).includes('Extern.md'), 5000, 'external delete');
    await sleep(300);
    expect((await tree()).filter((p) => p.startsWith('.'))).toEqual([]);
  });
});

describe('K-5/K-6: lost events and start failures', () => {
  let server: TestServer;
  let admin: Client;
  const ws = () => server.services.workspace as any;

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
  });
  afterAll(async () => {
    await server.close();
  });

  it('the native watcher reports an overflow (no name, or the root itself) as one rescan', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q196-k5-'));
    const w = createWatcher(dir, { backend: 'native', ignored: () => false });
    try {
      let rescans = 0;
      w.on('rescan', () => rescans++);
      const raw = (w as any).watcher as fs.FSWatcher;
      raw.emit('change', 'rename', null);
      raw.emit('change', 'rename', '');
      await sleep(400);
      expect(rescans).toBe(1);
    } finally {
      await w.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a rescan brings the loaded trees in line with the disk', async () => {
    await ws().watcher?.close();
    ws().watcher = null;
    ws().opts.watchBackend = 'native';
    ws().startWatcher();
    await ws().watcherReady();
    const v = (await admin.post('/vaults', { name: 'Rescan' })).body.vault.id;
    await admin.post(`/vaults/${v}/files`, { path: 'Bleibt.md', type: 'file', content: 'b' });
    await admin.post(`/vaults/${v}/files`, { path: 'Weg/Alt.md', type: 'file', content: 'alt' });
    await admin.post(`/vaults/${v}/files`, { path: 'Anders.md', type: 'file', content: 'vorher' });
    await sleep(600);
    const tree = async () => ((await admin.get(`/vaults/${v}/tree`)).body.entries as any[]).map((e) => e.path).sort();
    // Changes the watcher never saw (as when the system dropped its events).
    const watcher = ws().watcher;
    ws().watcher = null;
    const disk = (p: string) => path.join(server.dataDir, 'vaults', v, p);
    fs.rmSync(disk('Weg'), { recursive: true });
    fs.mkdirSync(disk('Neu/Tief'), { recursive: true });
    fs.writeFileSync(disk('Neu/Tief/X.md'), 'x');
    fs.writeFileSync(disk('Anders.md'), 'nachher, länger');
    await sleep(600);
    ws().watcher = watcher;
    expect(await tree()).toContain('Weg/Alt.md');
    watcher.emit('rescan');
    await waitFor(async () => (await tree()).includes('Neu/Tief/X.md') && !(await tree()).includes('Weg/Alt.md'), 5000, 'trees in line');
    expect(await tree()).toEqual(['Anders.md', 'Bleibt.md', 'Neu', 'Neu/Tief', 'Neu/Tief/X.md']);
    await waitFor(async () => (await admin.get(`/vaults/${v}/content?path=Anders.md`)).body.content === 'nachher, länger', 5000, 'changed content');
  });

  it('a watcher that cannot start says so without the hint on handles', async () => {
    await ws().watcher?.close();
    ws().watcher = null;
    ws().opts.watchBackend = 'native';
    const fsx = ws().fsx;
    const realDir = fsx.vaultsDir;
    const logs: string[] = [];
    const realLog = ws().log;
    ws().log = (msg: string) => logs.push(msg);
    try {
      fsx.vaultsDir = path.join(realDir, 'gibt-es-nicht');
      ws().startWatcher();
    } finally {
      fsx.vaultsDir = realDir;
      ws().log = realLog;
    }
    expect(ws().watcher).toBeNull();
    expect(ws().watcherDisabled).toContain('ENOENT');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('konnte nicht gestartet werden');
    expect(logs[0]).not.toContain('Datei-Handles');
  });
});

describe('Q-196: real descriptor limit (child process with ulimit -n 256, 400 files)', () => {
  /** Starts the server in a child process with few descriptors and reports whether it answers. */
  function run(backend: 'native' | 'chokidar' | 'default') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'q196-limit-'));
    const vault = path.join(dir, 'vaults', 'Viele');
    fs.mkdirSync(vault, { recursive: true });
    for (let i = 0; i < 400; i++) fs.writeFileSync(path.join(vault, `N${i}.md`), `n${i}`);
    const script = path.join(dir, 'run.mts');
    fs.writeFileSync(
      script,
      // The indexer is loaded first so an import cycle with app.ts (VERSION) cannot stop the child before it starts.
      `import ${JSON.stringify(path.join(here, '../src/services/indexer.ts'))};
import { buildApp } from ${JSON.stringify(path.join(here, '../src/app.ts'))};
import { loadConfig } from ${JSON.stringify(path.join(here, '../src/config.ts'))};
const config = loadConfig({ dataDir: ${JSON.stringify(dir)}, port: 0, host: '127.0.0.1', webDir: null, logLevel: 'silent' });
const { app, services, close } = await buildApp(config);
const ws = services.workspace as any;
if (${JSON.stringify(backend)} !== 'default') {
  await ws.watcher?.close();
  ws.watcher = null;
  ws.opts.watchBackend = ${JSON.stringify(backend)};
  ws.startWatcher();
}
await ws.watcherReady();
await app.listen({ port: 0, host: '127.0.0.1' });
const port = (app.server.address() as any).port;
await new Promise((r) => setTimeout(r, 500));
let ok = 0;
for (let i = 0; i < 5; i++) {
  const r = await fetch('http://127.0.0.1:' + port + '/api/v1/health').then((res) => res.status, (e) => String(e?.cause?.code ?? e));
  if (r === 200) ok++;
}
console.log(JSON.stringify({ ok, disabled: ws.watcherDisabled }));
await Promise.race([close(), new Promise((r) => setTimeout(r, 2000))]);
process.exit(0);
`,
    );
    const tsx = path.join(here, '../../../node_modules/.bin/tsx');
    const r = spawnSync('sh', ['-c', `ulimit -n 256 && exec "${tsx}" "${script}"`], { encoding: 'utf8', timeout: 25_000 });
    fs.rmSync(dir, { recursive: true, force: true });
    const line = r.stdout.trim().split('\n').pop() ?? '';
    try {
      return JSON.parse(line) as { ok: number; disabled: string | null };
    } catch {
      throw new Error(`child failed: ${r.status} ${r.stdout} ${r.stderr}`);
    }
  }

  it('the server answers with the platform watcher', () => {
    const r = run('default');
    expect(r.ok).toBe(5);
    // macOS/Windows: one handle for the whole tree, nothing to switch off. Linux: inotify needs no descriptors.
    expect(r.disabled).toBeNull();
  });

  it('the server answers also where chokidar runs out of descriptors (macOS: one per file)', () => {
    const r = run('chokidar');
    expect(r.ok).toBe(5);
    if (process.platform === 'darwin') expect(r.disabled).toContain('EMFILE');
  });
});
