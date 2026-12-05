import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/*
 * 2.19 (H1 of the review): embedded PDFs and the PDF tab show the file in a frame WITHOUT the sandbox attribute (it
 * always blocks plugins, and Chromium's PDF viewer is one). The isolation comes from the answer of the raw route
 * instead: CSP `sandbox` (opaque origin, no scripts), the type fixed by the file name, `nosniff`. Also a HTML file named
 * .pdf must never run as a page in the app's origin.
 */

let server: TestServer;
let admin: Client;
let v: string;
const P = encodeURIComponent;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  v = (await admin.post('/vaults', { name: 'PDF' })).body.vault.id;
  expect((await admin.req('PUT', `/vaults/${v}/raw?path=${P('Docs/echt.pdf')}`, Buffer.from('%PDF-1.4\n%%EOF\n'))).status).toBe(200);
  const html = '<!doctype html><html><body><script>parent.document.title = "pwned"</script>Getarnt</body></html>';
  expect((await admin.req('PUT', `/vaults/${v}/raw?path=${P('getarnt.pdf')}`, Buffer.from(html))).status).toBe(200);
});
afterAll(async () => {
  await server.close();
});

describe('H1: PDFs are isolated by the answer, not by the frame', () => {
  for (const file of ['Docs/echt.pdf', 'getarnt.pdf']) {
    it(`${file}: application/pdf by its name, inline, CSP sandbox without any allow-, nosniff`, async () => {
      const r = await admin.req('GET', `/vaults/${v}/raw?path=${P(file)}`, undefined, true);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toBe('application/pdf');
      expect(r.headers.get('x-content-type-options')).toBe('nosniff');
      const csp = r.headers.get('content-security-policy') ?? '';
      expect(csp.split(';').map((d) => d.trim())).toContain('sandbox');
      expect(csp).not.toMatch(/allow-|script-src/);
      expect(csp).toContain("default-src 'none'");
      expect(r.headers.get('content-disposition')).toMatch(/^inline;/);
    });
  }

  it('also as a download (?download=1) the CSP stays', async () => {
    const r = await admin.req('GET', `/vaults/${v}/raw?path=${P('getarnt.pdf')}&download=1`, undefined, true);
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    expect(r.headers.get('content-disposition')).toMatch(/^attachment;/);
  });
});

describe('K5: the export shows PDF, audio and video as links', () => {
  it('HTML export of a note with embeds: links to the files, no player or frame', async () => {
    expect((await admin.req('PUT', `/vaults/${v}/raw?path=${P('ton.mp3')}`, Buffer.from('ID3'))).status).toBe(200);
    expect((await admin.post(`/vaults/${v}/files`, { path: 'Medien.md', type: 'file', content: 'Vor\n\n![[echt.pdf#page=2]]\n\n![[ton.mp3]]\n\nNach' })).status).toBeLessThan(300);
    const r = await admin.req('GET', `/vaults/${v}/export?scope=page&format=html&path=${P('Medien.md')}`, undefined, true);
    expect(r.status).toBe(200);
    const html = String(r.body);
    expect(html).toContain('Nach');
    expect(html).not.toMatch(/<(iframe|audio|video)\b/);
    expect(html).toMatch(/class="embed-file"[^>]*>echt\.pdf</);
    expect(html).toMatch(/class="embed-file"[^>]*>ton\.mp3</);
  });
});

describe('N1: into a frame only a PDF, inline – never a download when a note is opened', () => {
  const get = (path: string, dest?: string, extra = '') =>
    fetch(`${server.url}/api/v1/vaults/${v}/raw?path=${P(path)}${extra}`, { headers: { Authorization: `Bearer ${admin.token}`, ...(dest ? { 'Sec-Fetch-Dest': dest } : {}) } });

  it('a frame asking for something other than a PDF (x.pdf resolved to x.pdf.md) gets 415, no attachment, sandboxed', async () => {
    expect((await admin.req('PUT', `/vaults/${v}/raw?path=${P('x.pdf.md')}`, Buffer.from('# Notiz'))).status).toBe(200);
    for (const dest of ['iframe', 'frame', 'embed', 'object']) {
      const r = await get('x.pdf.md', dest);
      expect(r.status, dest).toBe(415);
      expect(r.headers.get('content-disposition')).toBeNull();
      expect(r.headers.get('content-security-policy')).toContain('sandbox');
    }
    // A PDF as download into a frame: refused too.
    expect((await get('Docs/echt.pdf', 'iframe', '&download=1')).status).toBe(415);
  });

  it('a PDF in a frame and everything outside a frame are answered as before', async () => {
    const pdf = await get('Docs/echt.pdf', 'iframe');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-disposition')).toMatch(/^inline;/);
    const md = await get('x.pdf.md', 'document', '&download=1');
    expect(md.status).toBe(200);
    expect((await get('x.pdf.md', 'image')).status).toBe(200);
  });

  it('error answers carry the sandbox CSP too', async () => {
    const r = await get('fehlt.pdf', 'iframe');
    expect(r.status).toBe(404);
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    const anon = await fetch(`${server.url}/api/v1/vaults/${v}/raw?path=${P('Docs/echt.pdf')}`);
    expect(anon.status).toBeGreaterThanOrEqual(400);
    expect(anon.headers.get('content-security-policy')).toContain('sandbox');
  });
});
