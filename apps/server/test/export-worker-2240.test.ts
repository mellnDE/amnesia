import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { setExportRenderLimits, EXPORT_RENDER_LIMITS } from '../src/services/export-render.js';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * R2-P02 (Prüfung Runde 2, Performance): the export rendered every note in the event loop – a 5 MB note blocked the
 * server ~4 s (every member with export rights could do that). Large notes now render in the export worker. The HTML
 * must be byte for byte what the event loop gives: same links, embeds (also nested and already loaded ones), images
 * (tokens and data URIs), formulas and files in the ZIP.
 */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAMAASsJTYQAAAAASUVORK5CYII=', 'base64');
const P = encodeURIComponent;

describe('export rendering in a worker (R2-P02)', () => {
  let srv: TestServer;
  let admin: Client;
  let v = '';

  beforeAll(async () => {
    srv = await startServer();
    admin = await setupAdmin(srv);
    v = (await admin.post('/vaults', { name: 'Export' })).body.vault.id;
    const files: [string, string][] = [
      ['Start.md', '---\nstatus: offen\n---\n# Start\n\n[[Ziel]] [[Ordner/Tief#Abschnitt]] [[Fehlt]] #tag\n\n![[bild.png]]\n\n![[Eingebettet]]\n\n$$a^2+b^2$$ und $x$\n\n![[doku.pdf]]\n\n| a | b |\n|---|---|\n| 1 | 2 |\n'],
      ['Eingebettet.md', 'Text der Einbettung ![[Ordner/Tief]] ![[bild2.png]]'],
      ['Ordner/Tief.md', '## Abschnitt\n\nTief mit ![[Noch tiefer]] und [[Start]] ![[bild.png]]'],
      ['Noch tiefer.md', 'Ganz unten $y^3$'],
      ['Ziel.md', '# Ziel\n\n![[Eingebettet]]'],
    ];
    for (const [path, content] of files) await admin.post(`/vaults/${v}/files`, { path, type: 'file', content });
    await admin.put(`/vaults/${v}/raw?path=bild.png`, PNG);
    await admin.put(`/vaults/${v}/raw?path=bild2.png`, PNG);
    await admin.put(`/vaults/${v}/raw?path=doku.pdf`, Buffer.from('%PDF-1.4\n%%EOF\n'));
    await waitFor(async () => ((await admin.get(`/vaults/${v}/search?q=Ganz`)).body.hits?.length ?? 0) > 0, 10_000, 'index');
  }, 60_000);
  afterEach(() => setExportRenderLimits(null));
  afterAll(async () => {
    await setExportRenderLimits(null);
    await srv?.close();
  });

  const get = async (url: string) => {
    const r = await admin.req('GET', url, undefined, true);
    return { status: r.status, body: r.body as unknown as Buffer };
  };
  const unzip = (b: Buffer) => Object.entries(unzipSync(new Uint8Array(b))).map(([name, data]) => [name, strFromU8(data)]);

  it('gives the same HTML page, ZIP and multi-note document in the worker as in the event loop', async () => {
    const urls = [
      `/vaults/${v}/export?scope=page&format=html&path=${P('Start.md')}`,
      `/vaults/${v}/export?scope=page&format=html&path=${P('Ziel.md')}`,
      `/vaults/${v}/export?scope=vault&format=zip-html`,
    ];
    await setExportRenderLimits({ workerChars: Number.MAX_SAFE_INTEGER });
    // One after the other: two exports per user at a time (V1-02).
    const all = async () => {
      const out = [];
      for (const u of urls) out.push(await get(u));
      return out;
    };
    const inline = await all();
    await setExportRenderLimits({ workerChars: 0 });
    const worker = await all();
    for (let i = 0; i < urls.length; i++) {
      expect(inline[i].status, urls[i]).toBe(200);
      expect(worker[i].status, urls[i]).toBe(200);
      if (urls[i].includes('zip')) expect(unzip(worker[i].body)).toEqual(unzip(inline[i].body));
      else expect(worker[i].body.toString()).toBe(inline[i].body.toString());
    }
    const page = inline[0].body.toString();
    // The cases are really in there: nested embed, image as data URI, formulas, section links.
    expect(page).toContain('Ganz unten');
    expect(page).toContain('data:image/png;base64');
    expect(page).toContain('katex');
    expect(page).not.toContain('__vault_asset_');
    const zipNames = unzip(inline[2].body).map(([n]) => n);
    expect(zipNames).toEqual(unzip(worker[2].body).map(([n]) => n));
    expect(zipNames).toContain('bild2.png');
  }, 60_000);

  it('a combined document of several notes (the PDF path) is the same as well', async () => {
    // The PDF of a folder or vault is one HTML document of all notes; Chromium is replaced by "the HTML itself".
    const ex = srv.services.exporter as any;
    const orig = { toPdf: ex.toPdf, chromiumPath: ex.chromiumPath };
    ex.toPdf = async (html: string) => Buffer.from(html);
    ex.chromiumPath = () => '/kein/chromium';
    try {
      const make = async () => (await srv.services.exporter.export(v, 'Export', { scope: 'vault', format: 'pdf' } as any)).body.toString();
      await setExportRenderLimits({ workerChars: Number.MAX_SAFE_INTEGER });
      const a = await make();
      await setExportRenderLimits({ workerChars: 0 });
      expect(await make()).toBe(a);
      // Links between notes of the document go to their sections; every image once as data URI.
      expect(a).toContain('href="#note-');
      expect(a.match(/data:image\/png;base64/g)?.length).toBeGreaterThanOrEqual(2);
    } finally {
      Object.assign(ex, orig);
    }
  });

  it('a note that takes too long ends with a clear message; the server keeps answering', async () => {
    await admin.post(`/vaults/${v}/files`, { path: 'Gross.md', type: 'file', content: ('Zeile mit [[Ziel]] und *Text* ' + 'x'.repeat(40) + '\n').repeat(40_000) });
    await setExportRenderLimits({ workerChars: 100_000, timeoutMs: 50 });
    const t0 = Date.now();
    const r = await admin.get(`/vaults/${v}/export?scope=page&format=html&path=${P('Gross.md')}`);
    expect(r.status).toBe(504);
    expect(r.body.error).toBe('export_timeout');
    expect(r.body.message).toContain('„Gross“ braucht zu lange');
    expect(Date.now() - t0).toBeLessThan(5_000);
    // A ZIP is already on its way: the note's page says why and its Markdown file goes along.
    const z = await get(`/vaults/${v}/export?scope=vault&format=zip-html`);
    expect(z.status).toBe(200);
    const files = Object.fromEntries(unzip(z.body));
    expect(files['Gross.html']).toContain('export-error');
    expect(files['Gross.html']).toContain('braucht zu lange');
    expect(files['Gross.md']).toContain('Zeile mit [[Ziel]]');
    // The other notes are rendered as usual.
    expect(files['Start.html']).toContain('Text der Einbettung');
    expect((await admin.get('/health')).status).toBe(200);
    await admin.del(`/vaults/${v}/files?path=Gross.md`);
  }, 60_000);

  it('a note that needs too much memory ends with a clear message', async () => {
    await admin.post(`/vaults/${v}/files`, { path: 'Speicher.md', type: 'file', content: ('- [[Ziel]] Punkt mit **fett** und `code`\n').repeat(60_000) });
    await setExportRenderLimits({ workerChars: 0, heapMb: 16 });
    const r = await admin.get(`/vaults/${v}/export?scope=page&format=html&path=${P('Speicher.md')}`);
    expect(r.status).toBe(413);
    expect(r.body.error).toBe('export_too_large');
    expect(r.body.message).toContain('zu viel Speicher');
    await admin.del(`/vaults/${v}/files?path=Speicher.md`);
  }, 60_000);

  it('limits by default: large notes only, with time and heap', () => {
    expect(EXPORT_RENDER_LIMITS.workerChars).toBeGreaterThan(10_000);
    expect(EXPORT_RENDER_LIMITS.timeoutMs).toBeGreaterThanOrEqual(30_000);
    expect(EXPORT_RENDER_LIMITS.workers).toBeLessThanOrEqual(2);
  });
});
