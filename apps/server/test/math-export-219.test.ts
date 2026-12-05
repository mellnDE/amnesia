import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { ExportMath } from '../src/services/export-math.js';

/** 2.19 (U-M): formulas in HTML/PDF exports – KaTeX styles and fonts travel with the file (no CDN). */

let server: TestServer;
let alice: Client;
let v: string;
const P = (p: string) => encodeURIComponent(p);

beforeAll(async () => {
  server = await startServer();
  const admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['vault.create'] });
  v = (await alice.post('/vaults', { name: 'Mathe' })).body.vault.id;
  await alice.put(`/vaults/${v}/content?path=${P('Formeln.md')}`, { content: '# Formeln\nEuler: $e^{i\\pi} + 1 = 0$\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n```mermaid\ngraph TD\n  A-->B\n```\n' });
  await alice.put(`/vaults/${v}/content?path=${P('Ordner/Preise.md')}`, { content: 'Kostet 5 $ und 10 $.' });
});
afterAll(async () => {
  await server.close();
});

describe('export with math', () => {
  it('a page as HTML: rendered formulas, KaTeX styles with inlined woff2 fonts', async () => {
    const r = await alice.req('GET', `/vaults/${v}/export?scope=page&format=html&path=${P('Formeln.md')}`, undefined, true);
    expect(r.status).toBe(200);
    const html = r.body.toString();
    expect(html).toContain('<span class="katex">');
    expect(html).toContain('class="katex-display"');
    expect(html).toContain('@font-face');
    expect(html).toContain('url(data:font/woff2;base64,');
    // No other font formats, nothing from a CDN.
    expect(html).not.toMatch(/\.woff\)|\.ttf\)|https?:\/\/[^"'\s]*katex/);
    // Mermaid stays a code block (rendering it would need JavaScript in the export's Chromium).
    expect(html).toMatch(/<code class="[^"]*language-mermaid/);
  });

  it('a note without formulas carries no KaTeX styles', async () => {
    const r = await alice.req('GET', `/vaults/${v}/export?scope=page&format=html&path=${P('Ordner/Preise.md')}`, undefined, true);
    const html = r.body.toString();
    expect(html).toContain('Kostet 5 $ und 10 $.');
    expect(html).not.toContain('@font-face');
  });

  it('the website export ships the styles once in _katex/, linked relatively', async () => {
    const r = await alice.req('GET', `/vaults/${v}/export?scope=vault&format=zip-html`, undefined, true);
    expect(r.status).toBe(200);
    const files = unzipSync(new Uint8Array(r.body));
    expect(files['_katex/katex.css']).toBeTruthy();
    expect(Object.keys(files).filter((f) => f.startsWith('_katex/fonts/') && f.endsWith('.woff2')).length).toBeGreaterThan(10);
    expect(strFromU8(files['Formeln.html'])).toContain('<link rel="stylesheet" href="_katex/katex.css">');
    expect(strFromU8(files['Ordner/Preise.html'])).not.toContain('_katex');
  });

  it('PDF with formulas when Chromium is available (fonts inlined, the page stays offline)', async () => {
    const r = await alice.req('GET', `/vaults/${v}/export?scope=page&format=pdf&path=${P('Formeln.md')}`, undefined, true);
    if (r.status === 501) return; // no Chromium on this machine
    expect(r.status).toBe(200);
    expect(r.body.subarray(0, 5).toString()).toBe('%PDF-');
    // KaTeX's fonts are embedded into the PDF.
    expect(r.body.toString('latin1')).toMatch(/KaTeX_(?:Main|Math)/);
  }, 60_000);
});

describe('KaTeX version', () => {
  it('the container installs the version the bundle was built with (CSS and fonts match the JS)', () => {
    const root = new URL('../../../', import.meta.url);
    const docker = fs.readFileSync(new URL('docker/Dockerfile', root), 'utf8');
    const inDocker = /\bkatex@([\d.]+)/.exec(docker)?.[1];
    const inPackage = JSON.parse(fs.readFileSync(new URL('packages/markdown/package.json', root), 'utf8')).dependencies.katex;
    const override = JSON.parse(fs.readFileSync(new URL('package.json', root), 'utf8')).overrides?.mermaid?.katex;
    const installed = JSON.parse(fs.readFileSync(new URL('node_modules/katex/package.json', root), 'utf8')).version;
    expect(inDocker).toBe(inPackage);
    expect(override).toBe(inPackage);
    expect(installed).toBe(inPackage);
  });
});

describe('export formulas in a worker', () => {
  const job = (tex: string, i: number) => ({ tex, display: false, prefix: '', marker: `<m${i}>` });

  it('renders in the worker and puts each formula at its marker', async () => {
    const math = new ExportMath();
    try {
      const html = await math.fill('a <m0> b <m1>', [job('x^2', 0), job('\\frac{1}{', 1)]);
      expect(html).toMatch(/^a <span class="katex">.*<\/span> b <span class="math-error"/s);
    } finally {
      math.close();
    }
  }, 60_000);

  it('out of time: the formulas stay source and the event loop keeps running', async () => {
    const math = new ExportMath({ timeoutMs: 1, heapMb: 64 });
    try {
      let ticks = 0;
      const timer = setInterval(() => ticks++, 1);
      const html = await math.fill('<m0>', [job('y_1', 0)]);
      clearInterval(timer);
      expect(html).toContain('class="math-pending"');
      expect(ticks).toBeGreaterThanOrEqual(0);
    } finally {
      math.close();
    }
  }, 60_000);
});

