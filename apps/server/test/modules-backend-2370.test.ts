import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ModuleProxy } from '../src/services/module-proxy.js';
import { ModuleRunnerError, ModuleRunnerService } from '../src/services/module-runner.js';

const root = path.resolve(__dirname, '../../..');
const readRepo = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

function serviceBlock(file: string, serviceName: string): string {
  const text = readRepo(file);
  const re = new RegExp(`^ {2}${serviceName}:\\s*$`, 'm');
  const start = text.search(re);
  expect(start, `${file} has ${serviceName} service`).toBeGreaterThan(-1);
  const rest = text.slice(start + 1);
  const end = rest.search(/^( {2}[a-z][\w-]*:\s*$|[a-z][\w-]*:)/m);
  return end < 0 ? rest : rest.slice(0, end);
}

function unixPost(socketPath: string, reqPath: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      {
        socketPath,
        path: reqPath,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length, ...headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        });
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

describe('module-runner configuration (2.37)', () => {
  it('Dockerfile uses node:24-bookworm-slim, tini, root slot-UID pattern, and MODULE_RUNNER_UIDS', () => {
    const docker = readRepo('docker/module-runner/Dockerfile');
    expect(docker).toMatch(/^FROM node:24-bookworm-slim$/m);
    expect(docker).toMatch(/tini/);
    expect(docker).toMatch(/^USER root$/m);
    expect(docker).toMatch(/MODULE_RUNNER_UIDS=\d+(,\d+)+/);
    expect(docker).toContain('ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/runner.mjs"]');
  });

  for (const file of ['docker/docker-compose.yml', 'docker/unraid/docker-compose.yml', 'scripts/testserver/docker-compose.yml']) {
    it(`${file}: module-runner has no network, read-only rootfs, CHOWN/SETUID/SETGID only, no-new-privileges`, () => {
      const block = serviceBlock(file, 'module-runner');
      expect(block).toMatch(/network_mode: none/);
      expect(block).toMatch(/read_only: true/);
      expect(block).toMatch(/no-new-privileges:true/);
      expect(block).toMatch(/cap_drop:\s*(\[ALL\]|\n\s*- ALL)/);
      const added = /cap_add:\s*(?:\[([^\]]*)\]|((?:\n\s*- \w+)+))/.exec(block);
      expect(added).not.toBeNull();
      const caps = (added![1] ?? added![2]).split(/[\s,-]+/).filter(Boolean).sort();
      expect(caps).toEqual(['CHOWN', 'SETGID', 'SETUID']);

      const vault = serviceBlock(file, 'vault');
      expect(vault).toContain('MODULE_RUNNER_SOCKET');
      expect(vault).toContain('MODULE_PROXY_SOCKET');
      expect(vault).toContain('module-runner-sock:/module-runner');
    });
  }

  it('config derives default proxySocket from MODULE_RUNNER_SOCKET', () => {
    const prevRunner = process.env.MODULE_RUNNER_SOCKET;
    const prevProxy = process.env.MODULE_PROXY_SOCKET;
    try {
      process.env.MODULE_RUNNER_SOCKET = '/tmp/mod/run.sock';
      delete process.env.MODULE_PROXY_SOCKET;
      const cfg = loadConfig();
      expect(cfg.modules).toEqual({ runnerSocket: '/tmp/mod/run.sock', proxySocket: '/tmp/mod/proxy.sock' });
    } finally {
      if (prevRunner === undefined) delete process.env.MODULE_RUNNER_SOCKET;
      else process.env.MODULE_RUNNER_SOCKET = prevRunner;
      if (prevProxy === undefined) delete process.env.MODULE_PROXY_SOCKET;
      else process.env.MODULE_PROXY_SOCKET = prevProxy;
    }
  });
});

describe('ModuleRunnerService & ModuleProxy (2.37)', () => {
  let tmpDir: string;
  let runnerSock: string;
  let proxySockAllowed: string;
  let proxySockStrict: string;
  let runnerProc: ChildProcess;
  let proxyAllowed: ModuleProxy;
  let proxyStrict: ModuleProxy;
  let runner: ModuleRunnerService;
  let runnerStrict: ModuleRunnerService;
  let mockServer: http.Server;
  let mockPort: number;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmr-t-'));
    runnerSock = path.join(tmpDir, 'r.sock');
    proxySockAllowed = path.join(tmpDir, 'pa.sock');
    proxySockStrict = path.join(tmpDir, 'ps.sock');

    mockServer = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ hello: 'world', auth: req.headers.authorization ?? null }));
        return;
      }
      if (req.url === '/redirect-private') {
        res.writeHead(302, { Location: 'http://127.0.0.2/secret' });
        res.end();
        return;
      }
      if (req.url === '/redirect-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/redirect-ungranted') {
        res.writeHead(302, { Location: 'https://example.org/stolen' });
        res.end();
        return;
      }
      if (req.url === '/redirect-ok') {
        res.writeHead(302, { Location: '/ok' });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    mockPort = (mockServer.address() as { port: number }).port;

    proxyAllowed = new ModuleProxy(proxySockAllowed, { allowAddress: (ip) => ip === '127.0.0.1' });
    proxyStrict = new ModuleProxy(proxySockStrict);
    await proxyAllowed.start();
    await proxyStrict.start();

    runnerProc = spawn(process.execPath, [path.join(root, 'docker/module-runner/runner.mjs'), '--socket', runnerSock, '--parent-pid', String(process.pid)], {
      env: { ...process.env, VAULT_TEST_SECRET: 'must-not-leak', MODULE_RUNNER_PARALLEL: '2' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (let i = 0; i < 60 && !fs.existsSync(runnerSock); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(fs.existsSync(runnerSock)).toBe(true);

    runner = new ModuleRunnerService(runnerSock, proxyAllowed);
    runnerStrict = new ModuleRunnerService(runnerSock, proxyStrict);
  });

  afterAll(async () => {
    runnerProc?.kill('SIGTERM');
    await runner?.close();
    await runnerStrict?.close();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  async function makeModuleDir(name: string, files: Record<string, string>): Promise<string> {
    const dir = path.join(tmpDir, 'mods', name);
    await fsp.mkdir(dir, { recursive: true });
    for (const [rel, content] of Object.entries(files)) {
      const full = path.join(dir, rel);
      await fsp.mkdir(path.dirname(full), { recursive: true });
      await fsp.writeFile(full, content, 'utf8');
    }
    return dir;
  }

  it('handles unconfigured socket cleanly', async () => {
    const unconfigured = new ModuleRunnerService(null);
    expect(unconfigured.known()).toBe(false);
    expect(await unconfigured.status()).toEqual({ configured: false, ok: false });
    await expect(
      unconfigured.invoke({
        moduleId: 'demo',
        revision: 'abc',
        entry: 'backend.mjs',
        moduleDir: tmpDir,
        method: 'ping',
        payload: {},
        userId: 'u1',
        allowedHosts: [],
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('reports health, invokes ESM backend with ctx.userId, strips secrets & excluded files', async () => {
    const st = await runner.status(true);
    expect(st).toMatchObject({ configured: true, ok: true, node: process.version, isolation: 'none' });
    expect(runner.known()).toBe(true);

    const modDir = await makeModuleDir('basic', {
      'module.json': JSON.stringify({ id: 'basic' }),
      'module.sig': 'sig',
      '.env': 'SECRET=1',
      'backend.mjs.map': '{}',
      'backend.mjs': `
        import fs from 'node:fs';
        export default async function(method, payload, ctx) {
          const files = fs.readdirSync('.');
          return {
            method,
            echo: payload,
            userId: ctx.userId,
            moduleId: ctx.moduleId,
            leakedEnv: process.env.VAULT_TEST_SECRET ?? null,
            files,
          };
        }
      `,
    });

    const res = await runner.invoke({
      moduleId: 'basic',
      revision: 'rev1',
      entry: 'backend.mjs',
      moduleDir: modDir,
      method: 'greet',
      payload: { name: 'Ada' },
      userId: 'opaque-user-123',
      allowedHosts: [],
    });

    expect(res).toEqual({
      method: 'greet',
      echo: { name: 'Ada' },
      userId: 'opaque-user-123',
      moduleId: 'basic',
      leakedEnv: null,
      files: ['backend.mjs'],
    });
  });

  it('supports named handle() export and blocks ctx.fetch when no network hosts are granted', async () => {
    const modDir = await makeModuleDir('no-net', {
      'backend.mjs': `
        export async function handle(method, payload, ctx) {
          try {
            await ctx.fetch('https://example.org/');
            return { allowed: true };
          } catch (err) {
            return { allowed: false, message: err.message };
          }
        }
      `,
    });

    const res = await runner.invoke({
      moduleId: 'no-net',
      revision: 'rev1',
      entry: 'backend.mjs',
      moduleDir: modDir,
      method: 'check',
      payload: null,
      userId: 'u1',
      allowedHosts: [],
    });

    expect(res).toEqual({ allowed: false, message: 'Netzwerkzugriff nicht erlaubt' });
  });

  it('allows ctx.fetch to granted host (with test allowAddress) and follows safe relative redirects', async () => {
    const modDir = await makeModuleDir('net-ok', {
      'backend.mjs': `
        export default async function(method, payload, ctx) {
          const r1 = await ctx.fetch(payload.url, { headers: { Authorization: 'Bearer api-secret' } });
          const r2 = await ctx.fetch(payload.redirectUrl);
          return {
            status1: r1.status,
            data1: await r1.json(),
            status2: r2.status,
            data2: await r2.json(),
          };
        }
      `,
    });

    const res = await runner.invoke({
      moduleId: 'net-ok',
      revision: 'rev1',
      entry: 'backend.mjs',
      moduleDir: modDir,
      method: 'fetch',
      payload: {
        url: `http://127.0.0.1:${mockPort}/ok`,
        redirectUrl: `http://127.0.0.1:${mockPort}/redirect-ok`,
      },
      userId: 'u1',
      allowedHosts: [`net:127.0.0.1:${mockPort}`],
    });

    expect(res).toEqual({
      status1: 200,
      data1: { hello: 'world', auth: 'Bearer api-secret' },
      status2: 200,
      data2: { hello: 'world', auth: null },
    });
  });

  it('blocks 127.0.0.1 by SSRF even when explicitly listed in allowedHosts', async () => {
    const modDir = await makeModuleDir('ssrf-loopback', {
      'backend.mjs': `
        export default async function(method, payload, ctx) {
          await ctx.fetch(payload.url);
        }
      `,
    });

    await expect(
      runnerStrict.invoke({
        moduleId: 'ssrf-loopback',
        revision: 'rev1',
        entry: 'backend.mjs',
        moduleDir: modDir,
        method: 'fetch',
        payload: { url: `http://127.0.0.1:${mockPort}/ok` },
        userId: 'u1',
        allowedHosts: [`net:127.0.0.1:${mockPort}`],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'ssrf_blocked' });
  });

  it('blocks ungranted host with 403 and blocks redirects to private IPs or ungranted hosts', async () => {
    const modDir = await makeModuleDir('ssrf-redirect', {
      'backend.mjs': `
        export default async function(method, payload, ctx) {
          await ctx.fetch(payload.url);
        }
      `,
    });

    // Ungranted host -> 403
    await expect(
      runner.invoke({
        moduleId: 'ssrf-redirect',
        revision: 'rev1',
        entry: 'backend.mjs',
        moduleDir: modDir,
        method: 'fetch',
        payload: { url: 'https://example.org/data' },
        userId: 'u1',
        allowedHosts: [`net:127.0.0.1:${mockPort}`],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'host_not_allowed' });

    // Redirect to 127.0.0.2 (even if 127.0.0.2 is in allowedHosts!) -> 403 ssrf_blocked
    await expect(
      runner.invoke({
        moduleId: 'ssrf-redirect',
        revision: 'rev1',
        entry: 'backend.mjs',
        moduleDir: modDir,
        method: 'fetch',
        payload: { url: `http://127.0.0.1:${mockPort}/redirect-private` },
        userId: 'u1',
        allowedHosts: [`net:127.0.0.1:${mockPort}`, 'net:127.0.0.2'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'ssrf_blocked' });

    // Redirect to cloud metadata 169.254.169.254 -> 403
    await expect(
      runner.invoke({
        moduleId: 'ssrf-redirect',
        revision: 'rev1',
        entry: 'backend.mjs',
        moduleDir: modDir,
        method: 'fetch',
        payload: { url: `http://127.0.0.1:${mockPort}/redirect-metadata` },
        userId: 'u1',
        allowedHosts: [`net:127.0.0.1:${mockPort}`, 'net:169.254.169.254'],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'ssrf_blocked' });

    // Redirect to ungranted external host -> 403 host_not_allowed
    await expect(
      runner.invoke({
        moduleId: 'ssrf-redirect',
        revision: 'rev1',
        entry: 'backend.mjs',
        moduleDir: modDir,
        method: 'fetch',
        payload: { url: `http://127.0.0.1:${mockPort}/redirect-ungranted` },
        userId: 'u1',
        allowedHosts: [`net:127.0.0.1:${mockPort}`],
      }),
    ).rejects.toMatchObject({ status: 403, code: 'host_not_allowed' });
  });

  it('rejects invalid, revoked, and exhausted proxy tokens', async () => {
    const invalid = await unixPost(proxySockAllowed, '/fetch', { url: `http://127.0.0.1:${mockPort}/ok` }, { Authorization: 'Bearer invalid-token' });
    expect(invalid.status).toBe(401);

    const grant = proxyAllowed.issue('tok-test', [`net:127.0.0.1:${mockPort}`], 10_000);
    grant.revoke();
    const revoked = await unixPost(proxySockAllowed, '/fetch', { url: `http://127.0.0.1:${mockPort}/ok` }, { Authorization: `Bearer ${grant.token}` });
    expect(revoked.status).toBe(401);

    // Exhaust 10-request budget
    const g2 = proxyAllowed.issue('tok-budget', [`net:127.0.0.1:${mockPort}`], 10_000);
    try {
      for (let i = 0; i < 10; i++) {
        const r = await unixPost(proxySockAllowed, '/fetch', { url: `http://127.0.0.1:${mockPort}/ok` }, { Authorization: `Bearer ${g2.token}` });
        expect(r.status).toBe(200);
      }
      const r11 = await unixPost(proxySockAllowed, '/fetch', { url: `http://127.0.0.1:${mockPort}/ok` }, { Authorization: `Bearer ${g2.token}` });
      expect(r11.status).toBe(429);
    } finally {
      g2.revoke();
    }
  });

  it('enforces timeout and keeps runner healthy afterward', async () => {
    const modDir = await makeModuleDir('slow', {
      'backend.mjs': `
        export default async function() {
          await new Promise((r) => setTimeout(r, 10_000));
          return { ok: true };
        }
      `,
    });

    await expect(
      runner.invoke({
        moduleId: 'slow',
        revision: 'rev1',
        entry: 'backend.mjs',
        moduleDir: modDir,
        method: 'wait',
        payload: {},
        userId: 'u1',
        allowedHosts: [],
        timeoutMs: 600,
      }),
    ).rejects.toMatchObject({ status: 504, code: 'timeout' });

    const health = await runner.status(true);
    expect(health.ok).toBe(true);
  });

  it('evict() stops an active invocation cleanly and works when idle', async () => {
    await runner.evict('nonexistent');

    const modDir = await makeModuleDir('evictable', {
      'backend.mjs': `
        export default async function() {
          await new Promise((r) => setTimeout(r, 10_000));
          return { ok: true };
        }
      `,
    });

    const pending = runner.invoke({
      moduleId: 'evictable',
      revision: 'rev1',
      entry: 'backend.mjs',
      moduleDir: modDir,
      method: 'hold',
      payload: {},
      userId: 'u1',
      allowedHosts: [],
      timeoutMs: 10_000,
    });

    await new Promise((r) => setTimeout(r, 200));
    await runner.evict('evictable');

    await expect(pending).rejects.toBeInstanceOf(ModuleRunnerError);
  });
});
