import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';
import { MODULE_FRAME_CSP, MODULE_SVG_CSP, withShim } from '../src/routes/modules.js';

/** 2.36 B5: serving module files – token of a switched-on module, own CSP, loadable from the sandbox, shim first. */

let server: TestServer;
let admin: Client;
let alice: Client;
let base: string;

const get = (p: string, headers: Record<string, string> = {}) => fetch(`${server.url}/api/v1/${p}`, { headers });

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  await admin.req(
    'POST',
    '/admin/modules',
    moduleZip(
      {},
      {
        'app.css': 'body{color:red}',
        'pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
        'lib/dep.mjs': 'export const x = 1;',
        '.env': 'SECRET=1',
        'main.js.map': '{}',
        'notes.txt': 'plain',
        'sub/page.html': '<p>no doctype</p>',
        'big.html': '<!doctype html>' + 'x'.repeat(2 * 1024 * 1024 + 1),
      },
    ),
  );
  await confirmModule(admin, 'dash', { enabled: true, access: 'all' });
  const entry = (await alice.get('/modules')).body.modules.find((m: { id: string }) => m.id === 'dash').entry as string;
  base = entry.replace(/index\.html$/, '');
}, 60_000);
afterAll(() => server.close());

describe('module files', () => {
  it('the page: no session needed, module CSP (not the app’s), no X-Frame-Options, CORS/CORP, no-store, shim first', async () => {
    const r = await get(`${base}index.html`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/html/);
    expect(r.headers.get('content-security-policy')).toBe(MODULE_FRAME_CSP);
    expect(MODULE_FRAME_CSP).toContain("connect-src 'none'");
    expect(MODULE_FRAME_CSP).toContain('sandbox allow-scripts');
    expect(MODULE_FRAME_CSP).not.toContain('allow-same-origin');
    expect(MODULE_FRAME_CSP).not.toContain('allow-forms');
    // B-02: the native apps embed from another origin.
    expect(MODULE_FRAME_CSP).toContain('frame-ancestors *');
    expect(r.headers.get('x-frame-options')).toBeNull();
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('x-dns-prefetch-control')).toBe('off');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.text()).toMatch(/^<!doctype html><script src="\/api\/v1\/module-sdk\/v1\/shim\.js"><\/script><html>/);
  });

  it('other files: their type, cached for good; SVG with its own policy without script (S-236)', async () => {
    const css = await get(`${base}app.css`);
    expect(css.headers.get('content-type')).toMatch(/^text\/css/);
    expect(css.headers.get('cache-control')).toContain('immutable');
    expect(css.headers.get('content-security-policy')).toBeNull();
    expect((await get(`${base}lib/dep.mjs`)).headers.get('content-type')).toMatch(/^text\/javascript/);
    const svg = await get(`${base}pic.svg`);
    expect(svg.headers.get('content-security-policy')).toBe(MODULE_SVG_CSP);
    expect(MODULE_SVG_CSP).not.toContain('script-src');
    expect(MODULE_SVG_CSP).toMatch(/sandbox$/);
    // Any html page of the module gets the shim, also without a doctype.
    expect(await (await get(`${base}sub/page.html`)).text()).toMatch(/^<script src="\/api\/v1\/module-sdk\/v1\/shim\.js"><\/script><p>/);
  });

  it('a page over 2 MB is not read for the shim on every load (413)', async () => {
    expect((await get(`${base}big.html`)).status).toBe(413);
  });

  it('hidden files, the manifest, source maps, unknown types and escapes are one plain 404', async () => {
    for (const p of ['.env', 'module.json', 'MODULE.JSON', 'Module.Json', 'main.js.map', 'notes.txt', 'x.wasm', '../../../../etc/passwd', '%2e%2e/%2e%2e/x', 'lib/../../index.html', 'nope.js', '']) {
      const r = await get(`${base}${p}`);
      expect(r.status, p).toBe(404);
    }
  });

  it('a wrong token, an old version’s token or a module switched off: 404', async () => {
    expect((await get('module-files/dash/' + '0'.repeat(32) + '/index.html')).status).toBe(404);
    expect((await get('module-files/dash/not-hex/index.html')).status).toBe(404);
    // Update: the old address goes, the new one works.
    await admin.req('POST', '/admin/modules', moduleZip({ version: '1.0.1' }));
    expect((await get(`${base}index.html`)).status).toBe(404);
    const now = (await alice.get('/modules')).body.modules.find((m: { id: string }) => m.id === 'dash').entry as string;
    expect((await get(now)).status).toBe(200);
    await admin.patch('/admin/modules/dash', { enabled: false });
    expect((await get(now)).status).toBe(404);
  });

  it('the shim: its own script, loadable from the sandbox, takes WebRTC away and gives an in-memory storage', async () => {
    const r = await get('module-sdk/v1/shim.js');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/javascript/);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    const js = await r.text();
    expect(js).toContain('RTCPeerConnection');
    expect(js).toContain('memoryStorage');
  });

  it('withShim puts the script right after the doctype, also with a BOM and spaces', () => {
    const tag = '<script src="/api/v1/module-sdk/v1/shim.js"></script>';
    expect(withShim('<!DOCTYPE html><html></html>')).toBe(`<!DOCTYPE html>${tag}<html></html>`);
    expect(withShim('﻿  <!doctype html>\n<p>')).toBe(`﻿  <!doctype html>${tag}\n<p>`);
    expect(withShim('<p>x</p>')).toBe(`${tag}<p>x</p>`);
    // B-08: a comment before the doctype – the shim still goes after it.
    expect(withShim('<!-- built --><!doctype html><p>')).toBe(`<!-- built --><!doctype html>${tag}<p>`);
  });

});
