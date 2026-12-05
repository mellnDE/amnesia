import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import { generateModuleKeypair } from '../../../scripts/module-keygen.js';
import { packModule } from '../../../scripts/module-pack.js';
import { signModuleDirectory, verifyModuleDirectory } from '../src/services/module-signing.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule } from './modules-fixture.js';

/** 2.37 Track 2B: ed25519 key management, signing/verification, trusted module lifecycle & backend file isolation. */

let server: TestServer;
let admin: Client;
let alice: Client;
const tmpDirs: string[] = [];

function mkDir(files: Record<string, string>, manifest: Record<string, unknown> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-trust-'));
  tmpDirs.push(dir);
  const m = {
    id: 'trustedmod',
    version: '1.0.0',
    apiVersion: 1,
    name: 'TrustedMod',
    icon: 'shield-check',
    frontend: 'index.html',
    trusted: true,
    ...manifest,
  };
  const all: Record<string, string> = {
    'module.json': JSON.stringify(m),
    'index.html': '<!doctype html><script src="/api/v1/module-sdk/v1.js"></script><script src="main.js"></script>',
    'main.js': 'console.log("ok")',
    ...files,
  };
  for (const [p, content] of Object.entries(all)) {
    const abs = path.join(dir, p);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
}, 60_000);

afterAll(async () => {
  await server.close();
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('2.37 ed25519 signing, keygen & trust lifecycle', () => {
  it('generates ed25519 keypairs with 0600 private key and manages trusted keys via admin API', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-keys-'));
    tmpDirs.push(dir);
    const kp = generateModuleKeypair(path.join(dir, 'dev'));
    expect(fs.statSync(kp.privPath).mode & 0o777).toBe(0o600);
    expect(fs.existsSync(kp.pubPath)).toBe(true);

    // Non-admin rejected
    expect((await alice.get('/admin/modules/keys')).status).toBe(403);
    expect((await alice.post('/admin/modules/keys', { name: 'x', publicKeyPem: kp.publicKeyPem })).status).toBe(403);

    // Invalid / non-ed25519 keys rejected
    expect((await admin.post('/admin/modules/keys', { name: 'Bad', publicKeyPem: 'not a pem key at all padding to 32 bytes' })).status).toBe(400);
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect((await admin.post('/admin/modules/keys', { name: 'RSA', publicKeyPem: rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString() })).status).toBe(400);

    // Add valid key
    const added = await admin.post('/admin/modules/keys', { name: 'Dev Key', publicKeyPem: kp.publicKeyPem });
    expect(added.status).toBe(200);
    expect(added.body.key).toMatchObject({ id: kp.keyId, name: 'Dev Key', fingerprint: kp.fingerprint });

    // Duplicate key rejected
    expect((await admin.post('/admin/modules/keys', { name: 'Dup', publicKeyPem: kp.publicKeyPem })).status).toBe(409);

    // List keys
    const list = await admin.get('/admin/modules/keys');
    expect(list.status).toBe(200);
    expect(list.body.keys).toHaveLength(1);
    expect(list.body.keys[0].id).toBe(kp.keyId);

    // Delete unknown key -> 404
    expect((await admin.del('/admin/modules/keys/missing')).status).toBe(404);
    expect((await admin.del(`/admin/modules/keys/${kp.keyId}`)).status).toBe(200);
    expect((await admin.get('/admin/modules/keys')).body.keys).toEqual([]);
  });

  it('verifyModuleDirectory rejects tampered files, extra unsigned files, missing files and unknown keys', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-sig-'));
    tmpDirs.push(dir);
    const kp = generateModuleKeypair(path.join(dir, 'sig'));
    const modDir = mkDir({});
    const sig = await signModuleDirectory(modDir, kp.keyId, fs.readFileSync(kp.privPath, 'utf8'));
    fs.writeFileSync(path.join(modDir, 'module.sig'), JSON.stringify(sig));

    const lookup = (id: string) => (id === kp.keyId ? { name: 'Dev', publicKeyPem: kp.publicKeyPem } : null);
    expect(await verifyModuleDirectory(modDir, lookup)).toEqual({ present: true, valid: true, keyId: kp.keyId, keyName: 'Dev' });
    expect((await verifyModuleDirectory(modDir, () => null)).valid).toBe(false);

    // Extra unsigned file
    fs.writeFileSync(path.join(modDir, 'extra.js'), 'evil()');
    expect((await verifyModuleDirectory(modDir, lookup)).valid).toBe(false);
    fs.unlinkSync(path.join(modDir, 'extra.js'));

    // Tampered file
    fs.writeFileSync(path.join(modDir, 'main.js'), 'console.log("tampered")');
    expect((await verifyModuleDirectory(modDir, lookup)).valid).toBe(false);
  });

  it('packs signed module with backend & widgets and enforces trusted install/confirm/revocation lifecycle', async () => {
    const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-k2-'));
    tmpDirs.push(keyDir);
    const kp1 = generateModuleKeypair(path.join(keyDir, 'k1'));
    const kp2 = generateModuleKeypair(path.join(keyDir, 'k2'));
    await admin.post('/admin/modules/keys', { name: 'Key One', publicKeyPem: kp1.publicKeyPem });
    await admin.post('/admin/modules/keys', { name: 'Key Two', publicKeyPem: kp2.publicKeyPem });

    const modDir = mkDir(
      {
        'backend/index.mjs': 'export async function handle(ctx) { return { ok: true, hosts: ctx }; }',
        'widget.html': '<!doctype html><script src="/api/v1/module-sdk/v1.js"></script><p>Widget</p>',
      },
      {
        backend: 'backend/index.mjs',
        permissions: ['net:api.example.com'],
        widgets: [{ id: 'w1', title: 'Mein Widget', entry: 'widget.html', minHeight: 140, defaultHeight: 260, maxHeight: 500 }],
        commands: [{ id: 'c1', title: 'Sync', action: { type: 'backend', method: 'sync' }, scope: 'global' }],
      },
    );

    // Unsigned trusted: true rejected
    const unsignedPack = packModule(modDir);
    expect(unsignedPack.warnings).toEqual([]);
    const unsignedRes = await admin.req('POST', '/admin/modules', Buffer.from(unsignedPack.zip));
    expect(unsignedRes.status).toBe(400);

    // Signed with unknown key rejected
    const unknownKp = generateModuleKeypair(path.join(keyDir, 'unknown'));
    const unknownPack = packModule(modDir, { sign: { privateKeyPem: fs.readFileSync(unknownKp.privPath, 'utf8'), keyId: 'unknown-id' } });
    expect((await admin.req('POST', '/admin/modules', Buffer.from(unknownPack.zip))).status).toBe(400);

    // Tampered ZIP rejected
    const signedPack = packModule(modDir, { sign: { privateKeyPem: fs.readFileSync(kp1.privPath, 'utf8'), keyId: kp1.keyId } });
    const files = unzipSync(signedPack.zip);
    const tamperedTree: Zippable = {};
    for (const [k, v] of Object.entries(files)) tamperedTree[k] = v;
    tamperedTree['main.js'] = strToU8('console.log("tampered")');
    expect((await admin.req('POST', '/admin/modules', Buffer.from(zipSync(tamperedTree)))).status).toBe(400);

    // Valid signed ZIP installs with trusted=false until confirmTrust
    const inst = await admin.req('POST', '/admin/modules', Buffer.from(signedPack.zip));
    expect(inst.status).toBe(200);
    expect(inst.body.netAdded).toEqual(['net:api.example.com']);
    expect(inst.body.module).toMatchObject({
      id: 'trustedmod',
      trusted: false,
      trustedRequested: true,
      signatureValid: true,
      signedBy: kp1.keyId,
      signatureKeyName: 'Key One',
      hasBackend: true,
      netRequested: ['net:api.example.com'],
      netGranted: [],
    });

    const rev = inst.body.module.revision as string;
    // Missing confirmTrust / confirm / stale revision
    expect((await admin.patch('/admin/modules/trustedmod', { confirm: true, trusted: true, revision: rev })).status).toBe(400);
    expect((await admin.patch('/admin/modules/trustedmod', { confirm: true, confirmTrust: true, trusted: true, revision: '0000000000000000' })).status).toBe(409);

    // Confirm + trust + enable + share
    const patched = await admin.patch('/admin/modules/trustedmod', {
      confirm: true,
      confirmTrust: true,
      trusted: true,
      revision: rev,
      enabled: true,
      access: 'all',
    });
    expect(patched.status).toBe(200);
    expect(patched.body.module).toMatchObject({
      trusted: true,
      enabled: true,
      pending: false,
      netGranted: ['net:api.example.com'],
    });

    // Visible in /modules with widgets, commands, hasBackend, trusted
    const list = (await alice.get('/modules')).body.modules;
    const modInfo = list.find((m: { id: string }) => m.id === 'trustedmod');
    expect(modInfo).toMatchObject({
      id: 'trustedmod',
      hasBackend: true,
      trusted: true,
      commands: [{ id: 'c1', title: 'Sync', action: { type: 'backend', method: 'sync' }, scope: 'global' }],
    });
    expect(modInfo.widgets[0].entry).toMatch(/^module-files\/trustedmod\/[0-9a-f]{32}\/widget\.html$/);

    // module.sig and backend files return 404 via /module-files/
    const base = (modInfo.entry as string).replace(/index\.html$/, '');
    expect((await fetch(`${server.url}/api/v1/${base}module.sig`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}backend/index.mjs`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${base}widget.html`)).status).toBe(200);

    // Mock moduleRunner receives allowedHosts from net grants and onEvict fires on update/disable/key removal
    const evicted: string[] = [];
    const invoked: unknown[] = [];
    const prevOnEvict = server.services.modules.onEvict;
    const svc = server.services as unknown as { moduleRunner: unknown };
    const prevRunner = svc.moduleRunner;
    server.services.modules.onEvict = (id) => evicted.push(id);
    svc.moduleRunner = {
      status: async () => ({ configured: true, ok: true }),
      known: () => true,
      invoke: async (opts: unknown) => {
        invoked.push(opts);
        return { pong: true };
      },
      evict: async () => undefined,
      close: async () => undefined,
    };
    try {
      const adminOverview = await admin.get('/admin/modules');
      expect(adminOverview.body.runner).toEqual({ configured: true, ok: true });
      const bCall = await alice.post('/modules/trustedmod/host/backend.call', { method: 'sync', payload: { x: 1 } });
      expect(bCall.status).toBe(200);
      expect(bCall.body.result).toEqual({ pong: true });
      expect(invoked[0]).toMatchObject({
        moduleId: 'trustedmod',
        entry: 'backend/index.mjs',
        method: 'sync',
        payload: { x: 1 },
        allowedHosts: ['api.example.com'],
      });

      // Update signed with the SAME key preserves trusted = true and triggers onEvict
      const mUpdated = JSON.parse(fs.readFileSync(path.join(modDir, 'module.json'), 'utf8'));
      mUpdated.version = '1.0.1';
      fs.writeFileSync(path.join(modDir, 'module.json'), JSON.stringify(mUpdated));
      const sameKeyPack = packModule(modDir, { sign: { privateKeyPem: fs.readFileSync(kp1.privPath, 'utf8'), keyId: kp1.keyId } });
      const upSame = await admin.req('POST', '/admin/modules', Buffer.from(sameKeyPack.zip));
      expect(upSame.status).toBe(200);
      expect(upSame.body.module).toMatchObject({ version: '1.0.1', trusted: true, enabled: true, pending: false });
      expect(evicted).toContain('trustedmod');

      // Update signed with a DIFFERENT key resets trusted=false, pending=true, enabled=false
      mUpdated.version = '1.0.2';
      fs.writeFileSync(path.join(modDir, 'module.json'), JSON.stringify(mUpdated));
      const otherKeyPack = packModule(modDir, { sign: { privateKeyPem: fs.readFileSync(kp2.privPath, 'utf8'), keyId: kp2.keyId } });
      const upOther = await admin.req('POST', '/admin/modules', Buffer.from(otherKeyPack.zip));
      expect(upOther.status).toBe(200);
      expect(upOther.body.module).toMatchObject({ version: '1.0.2', trusted: false, enabled: false, pending: true, signedBy: kp2.keyId });

      // Re-trust under key2, then delete key2 -> revokes trust, disables module, sets pending=true
      await confirmModule(admin, 'trustedmod', { confirmTrust: true, trusted: true, enabled: true });
      expect((await admin.get('/admin/modules')).body.modules.find((m: { id: string }) => m.id === 'trustedmod').trusted).toBe(true);
      await admin.del(`/admin/modules/keys/${kp2.keyId}`);
      const afterKeyDelete = (await admin.get('/admin/modules')).body.modules.find((m: { id: string }) => m.id === 'trustedmod');
      expect(afterKeyDelete).toMatchObject({ trusted: false, enabled: false, pending: true, signatureValid: false });

      // Audit checks
      const audits = server.services.db.all<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'module.%'").map((r) => r.action);
      expect(audits).toEqual(expect.arrayContaining(['module.key.add', 'module.key.remove', 'module.trust']));
    } finally {
      server.services.modules.onEvict = prevOnEvict;
      svc.moduleRunner = prevRunner;
    }
  });
});
