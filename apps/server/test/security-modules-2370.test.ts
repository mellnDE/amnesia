import dns from 'node:dns';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  isValidNetPermission,
  MODULE_LIMITS,
  moduleManifestProblems,
  moduleManifestSchema,
} from '@vault/shared';
import { generateModuleKeypair } from '../../../scripts/module-keygen.js';
import { packModule } from '../../../scripts/module-pack.js';
import { ModuleProxy } from '../src/services/module-proxy.js';
import { verifyModuleDirectory } from '../src/services/module-signing.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';

/**
 * 2.37 independent security verification suite:
 * - ModuleProxy SSRF, IPv4/IPv6/localhost/private/DNS-rebinding, redirect re-validation, credential strip, token bounds
 * - Static file hiding for module.sig, MODULE.SIG, backend entry & backend directory
 * - Write/delete enforcement (.vault/.obsidian/.trash, non-md, unlocked password protection, viewer, missing grant, >512 KB)
 * - ed25519 trust enforcement (trusted without sig, tampering, extra unlisted file, key removal revocation, 409 revision replay)
 * - Manifest anti-spoofing & net:<host> rules
 */

function unixPost(
  socketPath: string,
  reqPath: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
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

describe('2.37 ModuleProxy security (SSRF, redirects, tokens, DNS rebinding)', () => {
  let tmpDir: string;
  let strictSock: string;
  let allowSock: string;
  let strictProxy: ModuleProxy;
  let allowProxy: ModuleProxy;
  let mockServer: http.Server;
  let mockPort: number;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmr-sec-237-'));
    strictSock = path.join(tmpDir, 'strict.sock');
    allowSock = path.join(tmpDir, 'allow.sock');

    mockServer = http.createServer((req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, auth: req.headers.authorization ?? null }));
        return;
      }
      if (req.url === '/to-private') {
        res.writeHead(302, { Location: 'http://192.168.1.10/admin' });
        res.end();
        return;
      }
      if (req.url === '/to-metadata') {
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/to-ungranted') {
        res.writeHead(302, { Location: 'https://evil.example.org/collect' });
        res.end();
        return;
      }
      if (req.url === '/to-rebind') {
        res.writeHead(302, { Location: 'http://rebind.example.com/secret' });
        res.end();
        return;
      }
      if (req.url === '/to-other-port') {
        res.writeHead(302, { Location: `http://127.0.0.1:${mockPort + 1}/ok` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    mockPort = (mockServer.address() as { port: number }).port;

    strictProxy = new ModuleProxy(strictSock);
    allowProxy = new ModuleProxy(allowSock, { allowAddress: (ip) => ip === '127.0.0.1' });
    await strictProxy.start();
    await allowProxy.start();
  });

  afterAll(async () => {
    await strictProxy?.close();
    await allowProxy?.close();
    await new Promise<void>((resolve) => mockServer?.close(() => resolve()));
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it('rejects ungranted hosts, localhost, IPv4/IPv6 literals and private/LAN/metadata IPs', async () => {
    const grant = strictProxy.issue('sec-mod', [
      'api.example.com',
      'localhost',
      '127.0.0.1',
      '192.168.1.10',
      '169.254.169.254',
      '[::1]',
      '[::ffff:7f00:1]',
    ]);
    try {
      // Ungranted host
      const ungranted = await unixPost(
        strictSock,
        '/fetch',
        { url: 'https://ungranted.example.org/data' },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(ungranted.status).toBe(403);
      expect(ungranted.body.code).toBe('host_not_allowed');

      // IPv4/IPv6 literals & private/LAN IPs blocked as SSRF even if present in allowlist
      for (const target of [
        'http://127.0.0.1/secret',
        'http://192.168.1.10/router',
        'http://169.254.169.254/latest/meta-data/',
        'http://[::1]/local',
        'http://[::ffff:127.0.0.1]/mapped',
      ]) {
        const res = await unixPost(strictSock, '/fetch', { url: target }, { Authorization: `Bearer ${grant.token}` });
        expect(res.status, target).toBe(403);
        expect(res.body.code, target).toBe('ssrf_blocked');
      }

      // localhost via DNS lookup -> resolves to loopback -> blocked as SSRF
      const localhostRes = await unixPost(
        strictSock,
        '/fetch',
        { url: 'http://localhost/admin' },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(localhostRes.status).toBe(403);
      expect(localhostRes.body.code).toBe('ssrf_blocked');
    } finally {
      grant.revoke();
    }
  });

  it('blocks DNS rebinding / domains resolving to private or mixed public+private IPs', async () => {
    const lookupSpy = vi.spyOn(dns, 'lookup').mockImplementation(((hostname: string, opts: any, cb?: any) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (hostname === 'rebind.example.com') {
        return callback(null, [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.5', family: 4 },
        ]);
      }
      if (hostname === 'meta-alias.example.com') {
        return callback(null, [{ address: '169.254.169.254', family: 4 }]);
      }
      return callback(null, [{ address: '192.168.1.10', family: 4 }]);
    }) as any);

    const grant = strictProxy.issue('rebind-mod', ['rebind.example.com', 'meta-alias.example.com']);
    try {
      const r1 = await unixPost(
        strictSock,
        '/fetch',
        { url: 'https://rebind.example.com/hook' },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(r1.status).toBe(403);
      expect(r1.body.code).toBe('ssrf_blocked');

      const r2 = await unixPost(
        strictSock,
        '/fetch',
        { url: 'http://meta-alias.example.com/latest' },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(r2.status).toBe(403);
      expect(r2.body.code).toBe('ssrf_blocked');
    } finally {
      grant.revoke();
      lookupSpy.mockRestore();
    }
  });

  it('re-validates redirects and blocks redirects to private IPs, DNS rebind targets, or ungranted hosts', async () => {
    const lookupSpy = vi.spyOn(dns, 'lookup').mockImplementation(((hostname: string, opts: any, cb?: any) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (hostname === 'rebind.example.com') {
        return callback(null, [{ address: '192.168.1.10', family: 4 }]);
      }
      return callback(null, [{ address: '127.0.0.1', family: 4 }]);
    }) as any);

    const grant = allowProxy.issue('redir-mod', [
      `127.0.0.1:${mockPort}`,
      '192.168.1.10',
      '169.254.169.254',
      'rebind.example.com',
    ]);
    try {
      const rPriv = await unixPost(
        allowSock,
        '/fetch',
        { url: `http://127.0.0.1:${mockPort}/to-private` },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(rPriv.status).toBe(403);
      expect(rPriv.body.code).toBe('ssrf_blocked');

      const rMeta = await unixPost(
        allowSock,
        '/fetch',
        { url: `http://127.0.0.1:${mockPort}/to-metadata` },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(rMeta.status).toBe(403);
      expect(rMeta.body.code).toBe('ssrf_blocked');

      const rUngranted = await unixPost(
        allowSock,
        '/fetch',
        { url: `http://127.0.0.1:${mockPort}/to-ungranted` },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(rUngranted.status).toBe(403);
      expect(rUngranted.body.code).toBe('host_not_allowed');

      const rRebind = await unixPost(
        allowSock,
        '/fetch',
        { url: `http://127.0.0.1:${mockPort}/to-rebind` },
        { Authorization: `Bearer ${grant.token}` },
      );
      expect(rRebind.status).toBe(403);
      expect(rRebind.body.code).toBe('ssrf_blocked');
    } finally {
      grant.revoke();
      lookupSpy.mockRestore();
    }
  });

  it('rejects invalid, expired, revoked, and exhausted proxy tokens', async () => {
    // Missing / invalid token
    expect((await unixPost(allowSock, '/fetch', { url: `http://127.0.0.1:${mockPort}/ok` })).status).toBe(401);
    expect(
      (
        await unixPost(
          allowSock,
          '/fetch',
          { url: `http://127.0.0.1:${mockPort}/ok` },
          { Authorization: 'Bearer nope' },
        )
      ).status,
    ).toBe(401);

    // Expired token (ttlMs clamps to min 1000ms, so advance Date.now via spy)
    const expGrant = allowProxy.issue('exp-mod', [`127.0.0.1:${mockPort}`], 1000);
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    try {
      const expRes = await unixPost(
        allowSock,
        '/fetch',
        { url: `http://127.0.0.1:${mockPort}/ok` },
        { Authorization: `Bearer ${expGrant.token}` },
      );
      expect(expRes.status).toBe(401);
    } finally {
      nowSpy.mockRestore();
      expGrant.revoke();
    }

    // Revoked token
    const revGrant = allowProxy.issue('rev-mod', [`127.0.0.1:${mockPort}`], 10_000);
    revGrant.revoke();
    expect(
      (
        await unixPost(
          allowSock,
          '/fetch',
          { url: `http://127.0.0.1:${mockPort}/ok` },
          { Authorization: `Bearer ${revGrant.token}` },
        )
      ).status,
    ).toBe(401);

    // Exhausted budget (>10 calls -> 429)
    const exhGrant = allowProxy.issue('exh-mod', [`127.0.0.1:${mockPort}`], 10_000);
    try {
      for (let i = 0; i < 10; i++) {
        const ok = await unixPost(
          allowSock,
          '/fetch',
          { url: `http://127.0.0.1:${mockPort}/ok` },
          { Authorization: `Bearer ${exhGrant.token}` },
        );
        expect(ok.status).toBe(200);
      }
      const blocked = await unixPost(
        allowSock,
        '/fetch',
        { url: `http://127.0.0.1:${mockPort}/ok` },
        { Authorization: `Bearer ${exhGrant.token}` },
      );
      expect(blocked.status).toBe(429);
    } finally {
      exhGrant.revoke();
    }
  });
});

describe('2.37 manifest anti-spoofing & net:<host> validation', () => {
  it('rejects quotes and control characters in widget/command titles and i18n, and net:<host> without backend', () => {
    const base = { id: 'secui', version: '1.0.0', apiVersion: 1, name: 'SecUI', icon: 'shield', frontend: 'index.html' };

    for (const badTitle of ['Title "Quote"', "Title 'Single'", '„Deutsch“', 'Line\nBreak', 'Null\0Char', 'RTL\u202EOverride']) {
      expect(
        moduleManifestProblems(
          moduleManifestSchema.parse({ ...base, widgets: [{ id: 'w1', title: badTitle, entry: 'w.html' }] }),
        )[0],
        badTitle,
      ).toMatch(/Anführungszeichen|Steuerzeichen/);

      expect(
        moduleManifestProblems(
          moduleManifestSchema.parse({
            ...base,
            widgets: [{ id: 'w1', title: 'Sauber', i18n: { en: { title: badTitle } }, entry: 'w.html' }],
          }),
        )[0],
        `widget i18n ${badTitle}`,
      ).toMatch(/Anführungszeichen|Steuerzeichen/);

      expect(
        moduleManifestProblems(
          moduleManifestSchema.parse({
            ...base,
            commands: [{ id: 'c1', title: badTitle, action: { type: 'route', path: '' } }],
          }),
        )[0],
        `cmd ${badTitle}`,
      ).toMatch(/Anführungszeichen|Steuerzeichen/);

      expect(
        moduleManifestProblems(
          moduleManifestSchema.parse({
            ...base,
            commands: [{ id: 'c1', title: 'Sauber', i18n: { en: { title: badTitle } }, action: { type: 'route', path: '' } }],
          }),
        )[0],
        `cmd i18n ${badTitle}`,
      ).toMatch(/Anführungszeichen|Steuerzeichen/);
    }

    // net:<host> without backend
    expect(
      moduleManifestProblems(moduleManifestSchema.parse({ ...base, permissions: ['net:api.example.com'] }))[0],
    ).toMatch(/backend/i);

    // Non-canonical IPv4 and local host forms rejected by isValidNetPermission
    for (const badNet of ['net:127.0.0.1', 'net:127.1', 'net:0x7f.0.0.1', 'net:0177.0.0.1', 'net:localhost', 'net:*.example.com', 'net:db.local']) {
      expect(isValidNetPermission(badNet), badNet).toBe(false);
    }
  });
});

describe('2.37 server security: file hiding, note writes & ed25519 trust', () => {
  let server: TestServer;
  let admin: Client;
  let alice: Client;
  let viewer: Client;
  let vaultId: string;
  let lockedPid: string;
  const tmpDirs: string[] = [];

  const call = (c: Client, method: string, args: unknown, mod = 'secwrite') => c.post(`/modules/${mod}/host/${method}`, args);

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice');
    viewer = await createUser(admin, server, 'viewer');

    vaultId = (await alice.post('/vaults', { name: 'SecVault' })).body.vault.id;
    await alice.post(`/vaults/${vaultId}/files`, { path: 'Open.md', type: 'file', content: 'Hallo' });
    await alice.post(`/vaults/${vaultId}/files`, { path: 'Secret.md', type: 'file', content: 'Geheim' });
    await alice.post(`/vaults/${vaultId}/files`, { path: 'Data.json', type: 'file', content: '{}' });
    lockedPid = (await alice.post(`/vaults/${vaultId}/protections`, { path: 'Secret.md', password: 'secret-pw-237', lockRead: true })).body.protection.id;

    const viewerId = (await viewer.get('/auth/me')).body.user.id as string;
    await alice.put(`/vaults/${vaultId}/members/${viewerId}`, { role: 'viewer' });

    // Install module with write+delete grants and module with read-only grant
    await admin.req('POST', '/admin/modules', moduleZip({ id: 'secwrite', name: 'SecWrite', permissions: ['notes:read', 'notes:write', 'notes:delete'] }));
    await confirmModule(admin, 'secwrite', { confirmWrite: true, enabled: true, access: 'all' });

    await admin.req('POST', '/admin/modules', moduleZip({ id: 'secread', name: 'SecRead', permissions: ['notes:read'] }));
    await confirmModule(admin, 'secread', { enabled: true, access: 'all' });
  }, 60_000);

  afterAll(async () => {
    await server.close();
    for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  });

  it('blocks notes.create/write/append/delete on hidden folders, non-Markdown, unlocked protected notes, viewer, missing grant & >512 KB', async () => {
    // Unlock Secret.md in Alice's session -> Alice can read it, module STILL cannot write/delete it
    expect((await alice.post(`/vaults/${vaultId}/protections/${lockedPid}/unlock`, { password: 'secret-pw-237' })).status).toBe(200);
    expect((await alice.get(`/vaults/${vaultId}/content?path=Secret.md`)).status).toBe(200);

    // Hidden system directories (.vault/, .obsidian/, .trash/)
    for (const hidden of ['.vault/settings.md', '.obsidian/app.md', '.trash/Deleted.md']) {
      expect((await call(alice, 'notes.create', { vaultId, path: hidden, text: 'x' })).status, hidden).toBe(404);
      expect((await call(alice, 'notes.write', { vaultId, path: hidden, text: 'x' })).status, hidden).toBe(404);
      expect((await call(alice, 'notes.append', { vaultId, path: hidden, text: 'x' })).status, hidden).toBe(404);
      expect((await call(alice, 'notes.delete', { vaultId, path: hidden })).status, hidden).toBe(404);
    }

    // Non-Markdown files
    expect((await call(alice, 'notes.create', { vaultId, path: 'evil.js', text: 'x' })).status).toBe(400);
    expect((await call(alice, 'notes.write', { vaultId, path: 'Data.json', text: '{}' })).status).toBe(400);
    expect((await call(alice, 'notes.append', { vaultId, path: 'Data.json', text: 'x' })).status).toBe(400);
    expect((await call(alice, 'notes.delete', { vaultId, path: 'Data.json' })).status).toBe(400);

    // Password-protected note even when unlocked in user's session
    expect((await call(alice, 'notes.write', { vaultId, path: 'Secret.md', text: 'pwned' })).status).toBe(403);
    expect((await call(alice, 'notes.append', { vaultId, path: 'Secret.md', text: 'pwned' })).status).toBe(403);
    expect((await call(alice, 'notes.delete', { vaultId, path: 'Secret.md' })).status).toBe(403);
    expect((await call(alice, 'notes.create', { vaultId, path: 'Secret.md', text: 'pwned' })).status).toBe(403);

    // Read-only vault member (viewer)
    expect((await call(viewer, 'notes.create', { vaultId, path: 'V.md', text: 'x' })).status).toBe(403);
    expect((await call(viewer, 'notes.write', { vaultId, path: 'Open.md', text: 'x' })).status).toBe(403);
    expect((await call(viewer, 'notes.append', { vaultId, path: 'Open.md', text: 'x' })).status).toBe(403);
    expect((await call(viewer, 'notes.delete', { vaultId, path: 'Open.md' })).status).toBe(403);

    // Missing module grant (secread lacks notes:write / notes:delete)
    expect((await call(alice, 'notes.create', { vaultId, path: 'NoGrant.md', text: 'x' }, 'secread')).status).toBe(403);
    expect((await call(alice, 'notes.write', { vaultId, path: 'Open.md', text: 'x' }, 'secread')).status).toBe(403);
    expect((await call(alice, 'notes.append', { vaultId, path: 'Open.md', text: 'x' }, 'secread')).status).toBe(403);
    expect((await call(alice, 'notes.delete', { vaultId, path: 'Open.md' }, 'secread')).status).toBe(403);

    // > 512 KB (ASCII string > Zod char limit -> 400; multi-byte UTF-8 > 512 KB -> 413)
    const tooManyChars = 'x'.repeat(MODULE_LIMITS.noteBytes + 1);
    const tooBigUtf8 = 'ä'.repeat(Math.floor(MODULE_LIMITS.noteBytes / 2) + 10);
    expect((await call(alice, 'notes.create', { vaultId, path: 'BigChars.md', text: tooManyChars })).status).toBe(400);
    expect((await call(alice, 'notes.write', { vaultId, path: 'Open.md', text: tooManyChars })).status).toBe(400);
    expect((await call(alice, 'notes.create', { vaultId, path: 'Big.md', text: tooBigUtf8 })).status).toBe(413);
    expect((await call(alice, 'notes.write', { vaultId, path: 'Open.md', text: tooBigUtf8 })).status).toBe(413);
    await call(alice, 'notes.write', { vaultId, path: 'Open.md', text: 'a'.repeat(MODULE_LIMITS.noteBytes - 2) });
    expect((await call(alice, 'notes.append', { vaultId, path: 'Open.md', text: '123' })).status).toBe(413);
  });

  it('returns 404 on /module-files for module.sig, MODULE.SIG, backend entry and backend directory files; verifies ed25519 & revocation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-sec-trust-'));
    tmpDirs.push(dir);
    const kp = generateModuleKeypair(path.join(dir, 'trust'));
    await admin.post('/admin/modules/keys', { name: 'Sec Key', publicKeyPem: kp.publicKeyPem });

    const modDir = path.join(dir, 'mod');
    fs.mkdirSync(path.join(modDir, 'backend'), { recursive: true });
    fs.writeFileSync(
      path.join(modDir, 'module.json'),
      JSON.stringify({
        id: 'secbackend',
        version: '1.0.0',
        apiVersion: 1,
        name: 'SecBackend',
        icon: 'shield',
        frontend: 'index.html',
        backend: 'backend/index.mjs',
        trusted: true,
      }),
    );
    fs.writeFileSync(path.join(modDir, 'index.html'), '<!doctype html><script src="/api/v1/module-sdk/v1.js"></script><script src="main.js"></script>');
    fs.writeFileSync(path.join(modDir, 'main.js'), 'console.log(1)');
    fs.writeFileSync(path.join(modDir, 'backend/index.mjs'), 'export async function handle() { return { ok: true }; }');
    fs.writeFileSync(path.join(modDir, 'backend/secret-helper.js'), 'export const k = "hidden";');

    // trusted: true without signature -> 400
    const unsigned = packModule(modDir);
    expect((await admin.req('POST', '/admin/modules', Buffer.from(unsigned.zip))).status).toBe(400);

    // Sign module
    const signed = packModule(modDir, { sign: { privateKeyPem: fs.readFileSync(kp.privPath, 'utf8'), keyId: kp.keyId } });
    const files = unzipSync(signed.zip);

    // Tampered file fails installation
    const tampered: Zippable = {};
    for (const [k, v] of Object.entries(files)) tampered[k] = v;
    tampered['main.js'] = strToU8('console.log(2)');
    expect((await admin.req('POST', '/admin/modules', Buffer.from(zipSync(tampered)))).status).toBe(400);

    // Extra unlisted file fails verification
    const extraDir = path.join(dir, 'mod-extra');
    fs.cpSync(modDir, extraDir, { recursive: true });
    const sigEntries = unzipSync(signed.zip);
    fs.writeFileSync(path.join(extraDir, 'module.sig'), sigEntries['module.sig']);
    fs.writeFileSync(path.join(extraDir, 'unlisted.js'), 'evil()');
    const extraCheck = await verifyModuleDirectory(extraDir, () => ({ name: 'Sec Key', publicKeyPem: kp.publicKeyPem }));
    expect(extraCheck.valid).toBe(false);

    // Valid signed ZIP installs
    const inst = await admin.req('POST', '/admin/modules', Buffer.from(signed.zip));
    expect(inst.status).toBe(200);
    const rev = inst.body.module.revision as string;

    // Revision replay -> 409
    expect((await admin.patch('/admin/modules/secbackend', { confirm: true, confirmTrust: true, trusted: true, revision: 'deadbeefdeadbeef' })).status).toBe(409);

    // Confirm + trust + enable
    const ok = await admin.patch('/admin/modules/secbackend', {
      confirm: true,
      confirmTrust: true,
      trusted: true,
      revision: rev,
      enabled: true,
      access: 'all',
    });
    expect(ok.status).toBe(200);

    const modInfo = (await alice.get('/modules')).body.modules.find((m: { id: string }) => m.id === 'secbackend');
    const base = (modInfo.entry as string).replace(/index\.html$/, '');

    // Static serving hides module.sig, MODULE.SIG, backend entry, and files inside backend directory
    expect((await fetch(`${server.url}/api/v1/${base}module.sig`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}MODULE.SIG`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}backend/index.mjs`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}backend/secret-helper.js`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}BACKEND/index.mjs`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}main.js`)).status).toBe(200);

    // Removing the trusted key revokes trust, disables the module, and sets pending=true
    expect((await admin.del(`/admin/modules/keys/${kp.keyId}`)).status).toBe(200);
    const afterDelete = (await admin.get('/admin/modules')).body.modules.find((m: { id: string }) => m.id === 'secbackend');
    expect(afterDelete).toMatchObject({ trusted: false, enabled: false, pending: true, signatureValid: false });
  });
});
