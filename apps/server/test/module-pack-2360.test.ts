import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { MODULE_FILE_TYPES, moduleManifestProblems, moduleManifestSchema } from '@vault/shared';
import { cssWarnings, htmlWarnings, localRefs, packModule, PackError } from '../../../scripts/module-pack.js';
import { MODULE_SDK_JS } from '../src/module-sdk.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';

/** 2.36 E: `npm run module:pack`, the example "Dashboard" and the template – packed, checked, installed. */

const ROOT = path.resolve(__dirname, '../../..');
const DASHBOARD = path.join(ROOT, 'modules/examples/dashboard');
const TEMPLATE = path.join(ROOT, 'templates/module-template');

const tmpDirs: string[] = [];
function folder(files: Record<string, string | Buffer>, manifest: Record<string, unknown> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-pack-'));
  tmpDirs.push(dir);
  const m = { id: 'probe', version: '1.0.0', apiVersion: 1, name: 'Probe', icon: 'puzzle', frontend: 'index.html', ...manifest };
  const all: Record<string, string | Buffer> = { 'module.json': JSON.stringify(m), 'index.html': '<!doctype html><script src="/api/v1/module-sdk/v1.js"></script><script src="main.js"></script>', 'main.js': '1', ...files };
  for (const [p, c] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), c);
  }
  return dir;
}
const problemsOf = (dir: string) => {
  try {
    packModule(dir);
    return '';
  } catch (e) {
    expect(e).toBeInstanceOf(PackError);
    return (e as Error).message;
  }
};

afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe('module:pack', () => {
  it('packs the example dashboard: served files only, no warnings, reproducible', () => {
    const r = packModule(DASHBOARD);
    expect(r.manifest).toMatchObject({ id: 'dashboard', permissions: ['vaults:read', 'notes:recent', 'learn:read'], frontend: 'index.html' });
    expect(r.files).toEqual(['module.json', 'index.html', 'main.js', 'style.css', 'widget.html', 'widget.js']);
    expect(r.skipped).toEqual(['README.md']);
    expect(r.warnings).toEqual([]);
    expect(Buffer.from(packModule(DASHBOARD).zip).equals(Buffer.from(r.zip))).toBe(true);
    const back = unzipSync(r.zip);
    expect(Object.keys(back).sort()).toEqual(['index.html', 'main.js', 'module.json', 'style.css', 'widget.html', 'widget.js']);
    expect(JSON.parse(strFromU8(back['module.json'])).id).toBe('dashboard');
  });

  it('the example and the template type-check against vault.d.ts – a call the SDK does not have fails (tsc)', () => {
    const tsc = (...files: string[]) =>
      execFileSync(path.join(ROOT, 'node_modules/.bin/tsc'), ['--noEmit', '--strict', 'false', '--allowJs', '--checkJs', '--skipLibCheck', '--lib', 'es2022,dom,dom.iterable', '--target', 'es2022', '--module', 'esnext', '--types', '', path.join(TEMPLATE, 'vault.d.ts'), ...files], { cwd: ROOT, encoding: 'utf8' });
    expect(() => tsc(path.join(TEMPLATE, 'main.js'), path.join(DASHBOARD, 'main.js'))).not.toThrow();
    const bad = folder({ 'bad.js': 'vault.storage.bar(); vault.vaults.list().then((v) => v[0].secret);' });
    let out = '';
    try {
      tsc(path.join(bad, 'bad.js'));
    } catch (e) {
      out = String((e as { stdout?: string }).stdout);
    }
    expect(out).toMatch(/'bar'/);
    expect(out).toMatch(/'secret'/);
    const js = fs.readFileSync(path.join(DASHBOARD, 'main.js'), 'utf8');
    expect(js).not.toMatch(/\.innerHTML\s*=|insertAdjacentHTML|document\.write|fetch\(|eval\(/);
  });

  it('vault.d.ts names every method the SDK script defines', () => {
    const dts = fs.readFileSync(path.join(TEMPLATE, 'vault.d.ts'), 'utf8');
    const methods = [...MODULE_SDK_JS.matchAll(/(\w+): (?:function|ready|call)\b/g)].map((m) => m[1]);
    expect(methods.length).toBeGreaterThan(12);
    for (const m of methods) expect(dts).toMatch(new RegExp(`\\b${m}\\(`));
  });

  it('packs the template; the types file and README stay out', () => {
    const r = packModule(TEMPLATE);
    expect(r.manifest.id).toBe('mein-modul');
    expect(r.files).toEqual(['module.json', 'index.html', 'main.js', 'style.css']);
    expect(r.skipped.sort()).toEqual(['README.md', 'vault.d.ts']);
    expect(r.warnings).toEqual([]);
  });

  it('refuses what the server would refuse – with every problem at once', () => {
    const msg = problemsOf(folder({}, { permissions: ['evil:write', 'net:example.org'], frontend: 'start.html' }));
    expect(msg).toContain('Unbekannte Rechte: evil:write');
    expect(msg).toContain('Netzwerk-Rechte (net:…) erfordern ein Modul-Backend');
    expect(msg).toContain('Die Einstiegsdatei „start.html“ fehlt');
    expect(problemsOf(folder({}, { id: 'ai' }))).toContain('eingebautes Modul');
    expect(problemsOf(folder({}, { name: 'Böse"Name' }))).toContain('Anführungszeichen');
    expect(problemsOf(folder({}, { frontend: 'main.js' }))).toContain('HTML-Datei');
    expect(problemsOf(folder({}, { id: 'X' }))).toContain('passt nicht zum Schema');
    expect(problemsOf(folder({ 'module.json': '{' }))).toContain('kein gültiges JSON');
    expect(problemsOf(folder({ 'index.html': Buffer.from([0x3c, 0x70, 0x3e, 0xff, 0xfe]) }))).toContain('HTML muss UTF-8 sein');
  });

  it('names the server would not unpack are refused; other module.json files and odd entries stay out (E-01…E-03)', () => {
    expect(problemsOf(folder({ 'con.js': '1' }))).toContain('reservierter Name: con.js');
    expect(problemsOf(folder({ 'a:b.css': 'x' }))).toContain('Ungültiger Dateiname: a:b.css');
    // Two spellings only exist on a case-sensitive file system (Linux; not the default on macOS).
    const clash = folder({ 'img/Logo.png': 'x', 'img/logo.png': 'y' });
    if (fs.readdirSync(path.join(clash, 'img')).length === 2) expect(problemsOf(clash)).toContain('Groß-/Kleinschreibung');
    const r = packModule(folder({ 'sub/module.json': '{}', 'README.md': 'con' }, { frontend: '/./index.html'.replace('/./', '//') }));
    expect(r.skipped).toEqual(['README.md', 'sub/module.json']);
    expect(problemsOf(folder({}, { frontend: '../index.html' }))).toContain('HTML-Datei im Modul');
  });

  it('a link inside the folder is refused (the server would leave it out)', () => {
    const dir = folder({});
    fs.symlinkSync('/etc/hosts', path.join(dir, 'hosts.css'));
    expect(problemsOf(dir)).toContain('Symlinks');
  });

  it('warns about a page pointing at a file that is not in the package, and about blocked things in SVG and CSS', () => {
    const r = packModule(folder({ 'index.html': '<!doctype html><script src="/api/v1/module-sdk/v1.js"></script><script src="mian.js"></script>', 'a.svg': '<svg><script>1</script></svg>', 'b.css': 'p{background:url(https://x.example/a.png)}' }));
    expect(r.warnings.join('\n')).toMatch(/„mian\.js“, das nicht im Paket ist/);
    expect(r.warnings.join('\n')).toMatch(/a\.svg: Inline-Skript/);
    expect(r.warnings.join('\n')).toMatch(/b\.css: Adressen außerhalb/);
  });

  it('leaves out hidden files, node_modules, source maps and types the server does not serve', () => {
    const r = packModule(folder({ '.env': 'SECRET=1', '.git/config': 'x', 'node_modules/x/index.js': 'x', 'main.js.map': '{}', 'notes.txt': 'x', 'src/app.ts': 'x', 'img/logo.svg': '<svg/>' }));
    expect(r.files).toEqual(['module.json', 'img/logo.svg', 'index.html', 'main.js']);
    expect(r.skipped).toEqual(['main.js.map', 'notes.txt', 'src/app.ts']);
  });

  it('warns about what the frame policy blocks', () => {
    const w = htmlWarnings('index.html', '<p style="color:red" onclick="x()">x</p><style>p{}</style><script>alert(1)</script><img src="https://evil.example/x.png">', true);
    expect(w.join('\n')).toMatch(/Inline-Skript/);
    expect(w.join('\n')).toMatch(/Inline-Styles/);
    expect(w.join('\n')).toMatch(/Ereignis-Attribute/);
    expect(w.join('\n')).toMatch(/außerhalb des Moduls/);
    expect(w.join('\n')).toMatch(/SDK fehlt/);
    // Without quotes, in SVG, in CSS (Sonnet E-04).
    expect(htmlWarnings('a.svg', '<svg onload=alert(1)><style>x{}</style></svg>', false).join('\n')).toMatch(/Inline-Styles[\s\S]*Ereignis-Attribute/);
    expect(htmlWarnings('a.html', '<p style=color:red onclick=x()>', false)).toHaveLength(2);
    expect(htmlWarnings('a.html', '<!-- <script src="/api/v1/module-sdk/v1.js"></script> -->', true).join()).toMatch(/SDK fehlt/);
    expect(cssWarnings('a.css', '@import "https://x.example/a.css"; p { background: url(//x.example/b.png) }')).toHaveLength(1);
    expect(cssWarnings('a.css', '/* url(https://x) */ p { background: url(img/a.png) }')).toEqual([]);
    expect(localRefs('sub/p.html', '<link href="../style.css"><script src="m.js?v=1"></script><a href="x.html">x</a><img src="data:image/png;base64,">')).toEqual(['style.css', 'sub/m.js']);
    // Data blocks are no scripts; a page that is not the entry needs no SDK.
    expect(htmlWarnings('x.html', '<script type="application/json">{"a":1}</script><script src="a.js"></script>', false)).toEqual([]);
  });

  it('packer and server share one list of file types and one manifest check', () => {
    for (const ext of ['.html', '.js', '.css', '.svg', '.woff2']) expect(Object.hasOwn(MODULE_FILE_TYPES, ext)).toBe(true);
    for (const ext of ['.wasm', '.map', '.php', '.ts']) expect(Object.hasOwn(MODULE_FILE_TYPES, ext)).toBe(false);
    const m = moduleManifestSchema.parse({ id: 'x1', version: '1.0.0', apiVersion: 1, name: 'X', icon: 'puzzle', backend: '../server.js', frontend: 'index.html' });
    expect(moduleManifestProblems(m)).toEqual(['„backend“ muss ein relativer Pfad zu einer .js- oder .mjs-Datei im Modul sein']);
  });
});

describe('the packed dashboard on a server', () => {
  let server: TestServer;
  let admin: Client;
  let alice: Client;

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice');
  }, 60_000);
  afterAll(() => server.close());

  it('installs, asks for exactly its rights, and its calls work for a user – a right it lacks is refused', async () => {
    const inst = await admin.req('POST', '/admin/modules', Buffer.from(packModule(DASHBOARD).zip));
    expect(inst.status).toBe(200);
    expect(inst.body.module).toMatchObject({ id: 'dashboard', pending: true, requested: ['vaults:read', 'notes:recent', 'learn:read', 'storage'] });
    expect(inst.body.added).toEqual(['vaults:read', 'notes:recent', 'learn:read']);
    expect((await confirmModule(admin, 'dashboard', { enabled: true, access: 'all' })).status).toBe(200);
    const vault = (await alice.post('/vaults', { name: 'Alices Vault' })).body.vault.id;
    await alice.post(`/vaults/${vault}/files`, { path: 'Hallo.md', type: 'file', content: '# Hallo' });
    expect((await alice.post('/modules/dashboard/host/vaults.list', {})).body.result.map((v: { name: string }) => v.name)).toEqual(['Alices Vault']);
    expect((await alice.post('/modules/dashboard/host/notes.recent', { limit: 12 })).status).toBe(200);
    expect((await alice.post('/modules/dashboard/host/learn.stats', {})).body.result).toMatchObject({ due: 0, items: 0 });
    expect((await alice.post('/modules/dashboard/host/storage.set', { key: 'compact', value: true })).status).toBe(200);
    const read = await alice.post('/modules/dashboard/host/notes.read', { vaultId: vault, path: 'Hallo.md' });
    expect(read.status).toBe(403);
    expect(read.body.error).toBe('module_permission');
    // Its page is served with the shim first; the README was never packed.
    const entry = (await alice.get('/modules')).body.modules.find((m: { id: string }) => m.id === 'dashboard').entry as string;
    const page = await fetch(`${server.url}/api/v1/${entry}`);
    expect(await page.text()).toMatch(/^<!doctype html><script src="\/api\/v1\/module-sdk\/v1\/shim\.js"><\/script>/);
    expect((await fetch(`${server.url}/api/v1/${entry.replace(/index\.html$/, 'README.md')}`)).status).toBe(404);
    expect((await fetch(`${server.url}/api/v1/${entry.replace(/index\.html$/, 'main.js')}`)).status).toBe(200);
  });

  it('the server gives the same answer as the packer for a refused manifest', async () => {
    const r = await admin.req('POST', '/admin/modules', moduleZip({ id: 'probe', permissions: ['net:example.org'] }));
    expect(r.status).toBe(400);
    expect(r.body.message).toBe(moduleManifestProblems(moduleManifestSchema.parse({ id: 'probe', version: '1.0.0', apiVersion: 1, name: 'P', icon: 'puzzle', permissions: ['net:example.org'], frontend: 'index.html' }))[0]);
  });
});
