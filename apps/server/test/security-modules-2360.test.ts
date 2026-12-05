import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseHtml } from 'parse5';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';
import { withShim } from '../src/routes/modules.js';

/**
 * 2.36 security review of installable modules (attacker view). Tests that show a gap expect the safe behaviour and are
 * red while the gap is open; the others are regression tests for suspicions that did not hold.
 */

const SHIM = '/api/v1/module-sdk/v1/shim.js';

/** The src of the first <script> a real HTML parser (parse5, like browsers) sees in document order. */
function firstScriptSrc(html: string): string | null {
  const doc = parseHtml(html) as any;
  const stack: any[] = [doc];
  while (stack.length) {
    const n = stack.shift();
    if (n.tagName === 'script') return (n.attrs as { name: string; value: string }[]).find((a) => a.name === 'src')?.value ?? '(inline)';
    if (n.childNodes) stack.unshift(...n.childNodes);
  }
  return null;
}

/** Whether a CSP lets scripts run in the document it protects. */
function scriptsAllowed(csp: string): boolean {
  const dirs = new Map(
    csp
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((p) => p[0])
      .map((p) => [p[0].toLowerCase(), p.slice(1)] as const),
  );
  const sandbox = dirs.get('sandbox');
  if (sandbox && !sandbox.includes('allow-scripts')) return false;
  const src = dirs.get('script-src') ?? dirs.get('default-src');
  return !(src && src.length === 1 && src[0] === "'none'");
}

describe('withShim (pure)', () => {
  it('V-01: no catastrophic backtracking on comments before the content (ReDoS of the whole server)', () => {
    // 25 harmless comments without a doctype. Each further comment doubles the time; ~40 block the event loop for hours.
    const html = '<!-- -->\n'.repeat(23) + '<p>x</p>';
    const t = performance.now();
    withShim(html);
    expect(performance.now() - t).toBeLessThan(150);
  });

  it('V-02: the shim runs before any module script, also with comments the HTML parser closes earlier', () => {
    const cases = [
      // Regex `<!--[\s\S]*?-->` may stretch over several comments and the script between them.
      '<!-- a --><script src="evil.js"></script><!-- b --><!doctype html><p>x</p>',
      // `<!-->` is a complete (empty) comment for browsers.
      '<!--><script src="evil.js"></script><!-- --><!doctype html><p>x</p>',
      // `--!>` ends a comment for browsers.
      '<!-- a --!><script src="evil.js"></script><!-- b --><!doctype html><p>x</p>',
    ];
    for (const html of cases) expect(firstScriptSrc(withShim(html)), html).toBe(SHIM);
  });

  it('regression: the usual forms keep the shim first', () => {
    for (const html of ['<!doctype html><script src="a.js"></script>', '﻿<!DOCTYPE html>\n<script src="a.js"></script>', '<!-- built --><!doctype html><script src="a.js"></script>', '<script src="a.js"></script>', '<!doctype html "x>y"><script src="a.js"></script>']) {
      expect(firstScriptSrc(withShim(html)), html).toBe(SHIM);
    }
  });
});

describe('modules over HTTP', () => {
  let server: TestServer;
  let admin: Client;
  let alice: Client;
  let bob: Client;
  let vault: string;
  let base: string;
  const call = (c: Client, method: string, args: unknown = {}, id = 'sec') => c.post(`/modules/${id}/host/${method}`, args);
  const get = (p: string) => fetch(`${server.url}/api/v1/${p}`);

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice');
    bob = await createUser(admin, server, 'bob');
    await admin.req(
      'POST',
      '/admin/modules',
      moduleZip(
        { id: 'sec', name: 'Sec', permissions: ['vaults:read', 'notes:read', 'notify'] },
        { 'pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script href="main.js"/></svg>' },
      ),
    );
    await confirmModule(admin, 'sec', { enabled: true, access: 'all' });
    vault = (await alice.post('/vaults', { name: 'A' })).body.vault.id;
    await alice.post(`/vaults/${vault}/files`, { path: 'Hallo.md', type: 'file', content: 'hallo' });
    await alice.post(`/vaults/${vault}/files`, { path: 'Ordner/Geheim.md', type: 'file', content: 'geheim' });
    await alice.post(`/vaults/${vault}/protections`, { path: 'Ordner', isFolder: true, password: 'geheim-1234', lockRead: true });
    const entry = (await alice.get('/modules')).body.modules.find((m: { id: string }) => m.id === 'sec').entry as string;
    base = entry.replace(/index\.html$/, '');
  }, 60_000);
  afterAll(() => server.close());

  it('V-03: an SVG of the module runs no script (it is a page without the shim when the frame navigates to it)', async () => {
    const r = await get(`${base}pic.svg`);
    expect(r.status).toBe(200);
    expect(scriptsAllowed(r.headers.get('content-security-policy') ?? '')).toBe(false);
  });

  it('V-04: confirming binds to the exact upload, not only to a version string that a later upload can repeat', async () => {
    const first = await admin.req('POST', '/admin/modules', moduleZip({ id: 'race', name: 'Race', permissions: ['vaults:read'] }));
    // The admin's dialog shows 1.0.0 with "vaults:read" … meanwhile the same version number arrives with more rights.
    const again = await admin.req('POST', '/admin/modules', moduleZip({ id: 'race', name: 'Race', permissions: ['vaults:read', 'notes:read'] }));
    expect(again.body.module.version).toBe('1.0.0');
    expect(again.body.module.revision).not.toBe(first.body.module.revision);
    const confirm = await admin.patch('/admin/modules/race', { confirm: true, revision: first.body.module.revision });
    expect(confirm.status).toBe(409);
    expect((await admin.get('/admin/modules')).body.modules.find((m: { id: string }) => m.id === 'race').granted).not.toContain('notes:read');
  });

  it('regression: notes.read cannot reach protected or hidden notes with path tricks', async () => {
    expect((await call(alice, 'notes.read', { vaultId: vault, path: 'Hallo.md' })).status).toBe(200);
    for (const p of ['Ordner/Geheim.md', 'ordner/geheim.md', 'ORDNER/Geheim.md', 'Ordner//Geheim.md', './Ordner/Geheim.md', 'Ordner\\Geheim.md', 'x/../Ordner/Geheim.md', 'Ördner/Geheim.md', '/Ordner/Geheim.md']) {
      const r = await call(alice, 'notes.read', { vaultId: vault, path: p });
      expect(r.status, p).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(r.body), p).not.toContain('geheim"');
    }
    for (const p of ['.trash/x.md', '.vault/x.md', '.obsidian/workspace.md', '%2e%2e/x.md', 'Hallo.md\u0000.md']) expect((await call(alice, 'notes.read', { vaultId: vault, path: p })).status, p).toBeGreaterThanOrEqual(400);
  });

  it('regression: another user, a removed group member and a disabled user get nothing', async () => {
    expect((await call(bob, 'notes.read', { vaultId: vault, path: 'Hallo.md' })).status).toBe(404);
    const g = (await admin.post('/admin/groups', { name: 'Sec-Team' })).body.group.id as string;
    const bobId = (await bob.get('/auth/me')).body.user.id as string;
    await admin.put(`/admin/groups/${g}/members/${bobId}`);
    await admin.patch('/admin/modules/sec', { access: 'groups', groupIds: [g] });
    expect((await call(bob, 'vaults.list')).status).toBe(200);
    await admin.del(`/admin/groups/${g}/members/${bobId}`);
    expect((await call(bob, 'vaults.list')).status).toBe(404);
    await admin.put(`/admin/groups/${g}/members/${bobId}`);
    await admin.del(`/admin/groups/${g}`);
    expect((await call(bob, 'vaults.list')).status).toBe(404);
    await admin.patch('/admin/modules/sec', { access: 'all' });
    await admin.patch(`/admin/users/${bobId}`, { disabled: true });
    expect((await call(bob, 'vaults.list')).status).toBeGreaterThanOrEqual(401);
  });

  it('regression: non-admins (even with user.manage) cannot install, change or remove modules', async () => {
    const mgr = await createUser(admin, server, 'mgr', { capabilities: ['user.manage', 'group.manage'] });
    expect((await mgr.req('POST', '/admin/modules', moduleZip({ id: 'evil', name: 'Evil' }))).status).toBe(403);
    expect((await mgr.patch('/admin/modules/sec', { access: 'none' })).status).toBe(403);
    expect((await mgr.del('/admin/modules/sec')).status).toBe(403);
    expect((await mgr.get('/admin/modules')).status).toBe(403);
  });

  it('regression: encoded escapes in the file route stay inside the module and never show module.json', async () => {
    for (const p of ['..%2fmodule.json', '%2e%2e%2f%2e%2e%2fmodule.json', 'sub%5c..%5cmodule.json', 'index.html%00.js', '%2fetc%2fpasswd', '.%2fmodule.json', 'module.json%20']) {
      const r = await get(`${base}${p}`);
      expect(r.status, p).toBe(404);
    }
  });

  it('regression: storage keys are per module and user; prototype names are plain keys', async () => {
    expect((await call(alice, 'storage.set', { key: '__proto__', value: { polluted: true } })).status).toBe(200);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((await call(alice, 'storage.get', { key: '__proto__' })).body.result.value).toEqual({ polluted: true });
    await admin.req('POST', '/admin/modules', moduleZip({ id: 'other', name: 'Other' }));
    await confirmModule(admin, 'other', { enabled: true, access: 'all' });
    expect((await call(alice, 'storage.get', { key: '__proto__' }, 'other')).body.result.value).toBeNull();
    expect((await call(admin, 'storage.get', { key: '__proto__' })).body.result.value).toBeNull();
  });
});
