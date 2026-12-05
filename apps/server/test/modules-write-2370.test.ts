import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  isValidNetPermission,
  MODULE_LIMITS,
  MODULE_PERMISSION_TEXT,
  MODULE_PERMISSIONS,
  moduleManifestProblems,
  moduleManifestSchema,
  parseNetPermission,
  requestedPermissions,
  resolveWidget,
  userSettingsPatchSchema,
} from '@vault/shared';
import { MODULE_SDK_JS } from '../src/module-sdk.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';

/** 2.37 Track 2A: module write/delete rights, confirmWrite guard, net permissions, widgets/commands schemas & host calls. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let vaultId: string;
let readPid: string;
let writePid: string;

const call = (c: Client, method: string, args: unknown = {}, id = 'writer') => c.post(`/modules/${id}/host/${method}`, args);

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');

  vaultId = (await alice.post('/vaults', { name: 'Write Vault' })).body.vault.id;
  await alice.post(`/vaults/${vaultId}/files`, { path: 'Existing.md', type: 'file', content: 'Anfang' });
  await alice.post(`/vaults/${vaultId}/files`, { path: 'Plain.txt', type: 'file', content: 'kein md' });
  await alice.post(`/vaults/${vaultId}/files`, { path: 'SecretRead.md', type: 'file', content: 'top secret' });
  await alice.post(`/vaults/${vaultId}/files`, { path: 'SecretWrite.md', type: 'file', content: 'locked write' });
  readPid = (await alice.post(`/vaults/${vaultId}/protections`, { path: 'SecretRead.md', password: 'pw-read-1234', lockRead: true })).body.protection.id;
  writePid = (await alice.post(`/vaults/${vaultId}/protections`, { path: 'SecretWrite.md', password: 'pw-write-1234', lockRead: false })).body.protection.id;

  // Share vault with bob as viewer (read-only)
  const bobId = (await bob.get('/auth/me')).body.user.id as string;
  await alice.put(`/vaults/${vaultId}/members/${bobId}`, { role: 'viewer' });
}, 60_000);

afterAll(() => server.close());

describe('2.37 shared schemas & validation', () => {
  it('defines notes:write and notes:delete with German texts and warnings', () => {
    expect(MODULE_PERMISSIONS).toContain('notes:write');
    expect(MODULE_PERMISSIONS).toContain('notes:delete');
    expect(MODULE_PERMISSION_TEXT['notes:write'].warn).toBeTruthy();
    expect(MODULE_PERMISSION_TEXT['notes:delete'].warn).toBeTruthy();
  });

  it('validates and normalizes net:<host> permissions strictly', () => {
    expect(isValidNetPermission('net:api.example.com')).toBe(true);
    expect(parseNetPermission('net:API.Example.COM:8443')).toBe('api.example.com:8443');

    for (const bad of [
      'net:*.example.com',
      'net:127.0.0.1',
      'net:192.168.1.1',
      'net:[::1]',
      'net:localhost',
      'net:service.local',
      'net:db.internal',
      'net:sub.localhost',
      'net:1.0.0.127.in-addr.arpa',
      'net:user@example.com',
      'net:example.com/path',
      'net:example.com:0',
      'net:example.com:70000',
      'net:singlelabel',
    ]) {
      expect(isValidNetPermission(bad), bad).toBe(false);
    }

    const m = moduleManifestSchema.parse({
      id: 'netmod',
      version: '1.0.0',
      apiVersion: 1,
      name: 'NetMod',
      icon: 'globe',
      frontend: 'index.html',
      backend: 'server.mjs',
      permissions: ['notes:write', 'net:API.Example.COM', 'net:api.example.com', 'net:b.example.org:443', 'bad:perm'],
    });
    expect(requestedPermissions(m)).toEqual({
      known: ['notes:write', 'storage'],
      net: ['net:api.example.com', 'net:b.example.org:443'],
      unknown: ['bad:perm'],
    });
  });

  it('validates widget and command manifest rules and anti-spoofing', () => {
    const base = { id: 'wmod', version: '1.0.0', apiVersion: 1, name: 'WMod', icon: 'puzzle', frontend: 'index.html' };
    expect(moduleManifestProblems(moduleManifestSchema.parse({ ...base, permissions: ['net:api.example.com'] }))[0]).toMatch(/backend/i);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          commands: [{ id: 'run', title: 'Run', action: { type: 'backend', method: 'do' } }],
        }),
      )[0],
    ).toMatch(/backend/i);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          widgets: [{ id: 'w1', title: 'Evil "Title"', entry: 'w.html' }],
        }),
      )[0],
    ).toMatch(/Anführungszeichen|Steuerzeichen/);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          commands: [{ id: 'c1', title: 'Ok', i18n: { en: { title: 'Line\nBreak' } }, action: { type: 'route', path: 'a' } }],
        }),
      )[0],
    ).toMatch(/Anführungszeichen|Steuerzeichen/);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          widgets: [
            { id: 'dup', title: 'One', entry: 'w1.html' },
            { id: 'dup', title: 'Two', entry: 'w2.html' },
          ],
        }),
      )[0],
    ).toMatch(/Doppelte Widget-ID/);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          widgets: [{ id: 'w1', title: 'BadH', entry: 'w.html', minHeight: 300, defaultHeight: 200, maxHeight: 400 }],
        }),
      )[0],
    ).toMatch(/minHeight/);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          widgets: [{ id: 'w1', title: 'BadE', entry: '../w.html' }],
        }),
      )[0],
    ).toMatch(/HTML-Datei/);
    expect(
      moduleManifestProblems(
        moduleManifestSchema.parse({
          ...base,
          backend: '../evil.js',
        }),
      )[0],
    ).toMatch(/backend/);
  });

  it('supports module widget config in user-settings', () => {
    const patch = userSettingsPatchSchema.safeParse({
      home: {
        widgets: [{ id: 'mw1', type: 'module', enabled: true, size: 'medium', config: { moduleId: 'dash', widgetId: 'stats', height: 320 } }],
      },
    });
    expect(patch.success).toBe(true);
    const resolved = resolveWidget({ id: 'mw1', type: 'module', enabled: true, size: 'medium', config: { moduleId: 'dash', widgetId: 'stats', height: 320 } });
    expect(resolved?.config).toEqual({ moduleId: 'dash', widgetId: 'stats', height: 320 });
  });

  it('exposes write/delete and backend methods in MODULE_SDK_JS', () => {
    expect(MODULE_SDK_JS).toContain("call('notes.create'");
    expect(MODULE_SDK_JS).toContain("call('notes.write'");
    expect(MODULE_SDK_JS).toContain("call('notes.append'");
    expect(MODULE_SDK_JS).toContain("call('notes.delete'");
    expect(MODULE_SDK_JS).toContain("call('backend.call'");
  });
});

describe('2.37 write permissions & host calls', () => {
  it('requires confirmWrite when confirming notes:write or notes:delete', async () => {
    await admin.req('POST', '/admin/modules', moduleZip({ id: 'writer', name: 'Writer', permissions: ['notes:read', 'notes:write'] }));
    const noConfirmWrite = await confirmModule(admin, 'writer', { enabled: true, access: 'all' });
    expect(noConfirmWrite.status).toBe(400);

    const ok = await confirmModule(admin, 'writer', { confirmWrite: true, enabled: true, access: 'all' });
    expect(ok.status).toBe(200);
    expect(ok.body.module.granted).toEqual(['notes:read', 'notes:write']);

    // Update adding notes:delete requires confirmWrite again
    await admin.req('POST', '/admin/modules', moduleZip({ id: 'writer', name: 'Writer', version: '1.1.0', permissions: ['notes:read', 'notes:write', 'notes:delete'] }));
    const missingSecond = await confirmModule(admin, 'writer', { enabled: true });
    expect(missingSecond.status).toBe(400);
    const okSecond = await confirmModule(admin, 'writer', { confirmWrite: true, enabled: true });
    expect(okSecond.status).toBe(200);

    // Module without write/delete grants is refused (403)
    await admin.req('POST', '/admin/modules', moduleZip({ id: 'readonly', name: 'ReadOnly', permissions: ['notes:read'] }));
    await confirmModule(admin, 'readonly', { enabled: true, access: 'all' });
    expect((await call(alice, 'notes.create', { vaultId, path: 'Nope.md', text: 'x' }, 'readonly')).status).toBe(403);
    expect((await call(alice, 'notes.delete', { vaultId, path: 'Existing.md' }, 'readonly')).status).toBe(403);
  });

  it('enforces vault.write, path safety, markdown-only and size limits', async () => {
    // Bob is viewer (read-only) -> 403
    expect((await call(bob, 'notes.create', { vaultId, path: 'Bob.md', text: 'hi' })).status).toBe(403);
    expect((await call(bob, 'notes.write', { vaultId, path: 'Existing.md', text: 'hi' })).status).toBe(403);
    expect((await call(bob, 'notes.append', { vaultId, path: 'Existing.md', text: 'hi' })).status).toBe(403);
    expect((await call(bob, 'notes.delete', { vaultId, path: 'Existing.md' })).status).toBe(403);

    // Carol is non-member -> 404
    const carol = await createUser(admin, server, 'carol');
    expect((await call(carol, 'notes.create', { vaultId, path: 'Carol.md', text: 'hi' })).status).toBe(404);

    // Non-markdown -> 400
    expect((await call(alice, 'notes.create', { vaultId, path: 'Other.txt', text: 'hi' })).status).toBe(400);
    expect((await call(alice, 'notes.write', { vaultId, path: 'Plain.txt', text: 'hi' })).status).toBe(400);

    // Hidden / system folders -> 404
    for (const p of ['.vault/config.md', '.trash/Old.md', '.obsidian/x.md', 'sub/.hidden/Note.md']) {
      expect((await call(alice, 'notes.create', { vaultId, path: p, text: 'x' })).status, p).toBe(404);
    }

    // UTF-8 multi-byte exceeding noteBytes -> 413
    const overBytes = 'ä'.repeat(Math.floor(MODULE_LIMITS.noteBytes / 2) + 10);
    expect((await call(alice, 'notes.create', { vaultId, path: 'TooBig.md', text: overBytes })).status).toBe(413);
  });

  it('never writes/deletes password-protected notes even when unlocked in session', async () => {
    expect((await alice.post(`/vaults/${vaultId}/protections/${readPid}/unlock`, { password: 'pw-read-1234' })).status).toBe(200);
    expect((await alice.post(`/vaults/${vaultId}/protections/${writePid}/unlock`, { password: 'pw-write-1234' })).status).toBe(200);
    // Alice herself can now read SecretRead.md, but the module is still refused
    expect((await alice.get(`/vaults/${vaultId}/content?path=SecretRead.md`)).status).toBe(200);

    expect((await call(alice, 'notes.write', { vaultId, path: 'SecretRead.md', text: 'hacked' })).status).toBe(403);
    expect((await call(alice, 'notes.append', { vaultId, path: 'SecretRead.md', text: 'hacked' })).status).toBe(403);
    expect((await call(alice, 'notes.delete', { vaultId, path: 'SecretRead.md' })).status).toBe(403);
    expect((await call(alice, 'notes.write', { vaultId, path: 'SecretWrite.md', text: 'hacked' })).status).toBe(403);
    expect((await call(alice, 'notes.delete', { vaultId, path: 'SecretWrite.md' })).status).toBe(403);
  });

  it('creates, writes, appends, and deletes notes via CRDT and audits without note content', async () => {
    const c = await call(alice, 'notes.create', { vaultId, path: 'Folder/Neu.md', text: 'Zeile 1' });
    expect(c.status).toBe(200);
    expect(c.body.result).toEqual({ vaultId, path: 'Folder/Neu.md' });
    expect(await server.services.workspace.readText(vaultId, 'Folder/Neu.md')).toBe('Zeile 1');
    // Conflict on duplicate create
    expect((await call(alice, 'notes.create', { vaultId, path: 'Folder/Neu.md', text: 'x' })).status).toBe(409);

    const w = await call(alice, 'notes.write', { vaultId, path: 'Folder/Neu.md', text: 'GeheimText-ABC' });
    expect(w.status).toBe(200);
    expect(await server.services.workspace.readText(vaultId, 'Folder/Neu.md')).toBe('GeheimText-ABC');
    expect((await call(alice, 'notes.write', { vaultId, path: 'Missing.md', text: 'x' })).status).toBe(404);

    const a = await call(alice, 'notes.append', { vaultId, path: 'Folder/Neu.md', text: '\nZeile 2' });
    expect(a.status).toBe(200);
    expect(await server.services.workspace.readText(vaultId, 'Folder/Neu.md')).toBe('GeheimText-ABC\nZeile 2');
    // Combined append over limit -> 413
    const almostMax = 'a'.repeat(MODULE_LIMITS.noteBytes - 5);
    await call(alice, 'notes.write', { vaultId, path: 'Existing.md', text: almostMax });
    expect((await call(alice, 'notes.append', { vaultId, path: 'Existing.md', text: '123456' })).status).toBe(413);

    const d = await call(alice, 'notes.delete', { vaultId, path: 'Folder/Neu.md' });
    expect(d.status).toBe(200);
    expect(await server.services.workspace.readText(vaultId, 'Folder/Neu.md')).toBeNull();
    expect((await call(alice, 'notes.delete', { vaultId, path: 'Folder/Neu.md' })).status).toBe(404);

    // Audit log has entries without exposing note contents
    const logs = server.services.db.all<{ action: string; target: string; details: string }>(
      "SELECT action, target, details FROM audit_log WHERE action IN ('module.note.write', 'module.note.delete') ORDER BY rowid",
    );
    expect(logs.map((l) => l.action)).toContain('module.note.write');
    expect(logs.map((l) => l.action)).toContain('module.note.delete');
    expect(logs.every((l) => !l.details.includes('GeheimText-ABC') && !l.details.includes('Zeile'))).toBe(true);
  });

  it('rejects backend.call cleanly when frontend-only or runner unavailable', async () => {
    expect((await call(alice, 'backend.call', { method: 'ping' })).status).toBe(400);
    await admin.req(
      'POST',
      '/admin/modules',
      moduleZip({ id: 'bmod', name: 'BMod', backend: 'server.mjs' }, { 'server.mjs': 'export async function handle() { return { ok: true }; }' }),
    );
    await confirmModule(admin, 'bmod', { enabled: true, access: 'all' });
    const r = await call(alice, 'backend.call', { method: 'ping' }, 'bmod');
    expect(r.status).toBe(503);
    expect(r.body.error).toBe('runner_unavailable');
  });
});
