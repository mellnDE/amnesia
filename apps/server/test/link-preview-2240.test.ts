import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Database } from '../src/db.js';
import { LinkPreviewService, cleanText, parseHead } from '../src/services/link-preview.js';
import { setupAdmin, startServer, createUser, type TestServer, type Client } from './helpers.js';

/** Link cards (2.24): metadata, pictures, cache, SSRF guards – against a local fake site, never the internet. */

let site: http.Server;
let base = '';
const hits = new Map<string, number>();
let png: Buffer;
let bigPng: Buffer;

beforeAll(async () => {
  png = await sharp({ create: { width: 800, height: 400, channels: 3, background: { r: 10, g: 120, b: 200 } } }).png().toBuffer();
  bigPng = Buffer.concat([png, Buffer.alloc(6 * 1024 * 1024)]);
  site = http.createServer((req, res) => {
    const url = req.url ?? '/';
    hits.set(url, (hits.get(url) ?? 0) + 1);
    if (url === '/seite') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return void res.end(
        `<!doctype html><html><head><title>Titel aus title</title><base href="/assets/">
        <meta property="og:title" content="Gesamthärte &amp; Karbonathärte">
        <meta name="description" content="Was GH und KH bedeuten">
        <meta property="og:site_name" content="Wasserwerte">
        <meta property="og:image" content="bild.png">
        <link rel="icon" href="/favicon.ico"><link rel="apple-touch-icon" href="/touch.png" sizes="180x180">
        </head><body><p>Text</p></body></html>`,
      );
    }
    if (url === '/nur-title') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return void res.end('<html><head><title>  Nur\n  ein   Titel </title></head><body></body></html>');
    }
    if (url === '/boese') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return void res.end('<html><head><title>&lt;img src=x onerror=alert(1)&gt;Böse\u0000‮Titel</title><meta property="og:description" content="<script>alert(2)</script>"><meta property="og:image" content="javascript:alert(3)"></head></html>');
    }
    if (url === '/gross') {
      // A large page: only the head is needed (1 MB are read at most).
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.write('<html><head><meta property="og:title" content="Groß"></head><body>');
      for (let i = 0; i < 40; i++) res.write('x'.repeat(100_000));
      return void res.end('</body></html>');
    }
    if (url === '/datei.pdf') {
      res.writeHead(200, { 'Content-Type': 'application/pdf' });
      return void res.end('%PDF-1.4');
    }
    if (url === '/assets/bild.png' || url === '/touch.png' || url === '/foto.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return void res.end(png);
    }
    if (url === '/riesig.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return void res.end(bigPng);
    }
    if (url === '/bild.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      return void res.end('<svg xmlns="http://www.w3.org/2000/svg"><image href="http://127.0.0.1/x"/></svg>');
    }
    if (url === '/getarnt.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return void res.end('<html>kein Bild</html>');
    }
    if (url.startsWith('/oembed')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return void res.end(JSON.stringify({ title: 'Javafarn aufbinden', author_name: 'Grünes Becken', thumbnail_url: `${base}/foto.png` }));
    }
    if (url === '/zu-privat') {
      res.writeHead(302, { Location: `http://127.0.0.2:${(site.address() as any).port}/seite` });
      return void res.end();
    }
    if (url === '/zu-zehn') {
      res.writeHead(302, { Location: 'http://10.0.0.1/' });
      return void res.end();
    }
    if (url === '/zu-v6') {
      res.writeHead(302, { Location: `http://[::1]:${(site.address() as any).port}/seite` });
      return void res.end();
    }
    if (url === '/kaputt') {
      res.writeHead(500);
      return void res.end();
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(site.address() as any).port}`;
});

afterAll(() => site.close());

/** The fake site lives on 127.0.0.1: only that address is let through (every other private one stays blocked). */
function service(extra: ConstructorParameters<typeof LinkPreviewService>[2] = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-'));
  const db = new Database(':memory:');
  return { db, dir, svc: new LinkPreviewService(db, dir, { allowAddress: (ip) => ip === '127.0.0.1', oembedUrl: `${base}/oembed`, ...extra }) };
}

describe('link previews: metadata (2.24)', () => {
  it('reads Open Graph tags, resolves addresses against <base>, prefers the touch icon, proxies pictures', async () => {
    const { svc } = service();
    const { preview } = await svc.get(`${base}/seite`);
    expect(preview).toMatchObject({ kind: 'web', provider: null, title: 'Gesamthärte & Karbonathärte', description: 'Was GH und KH bedeuten', siteName: 'Wasserwerte' });
    // Never a third-party address in what the browser gets.
    expect(preview!.image).toMatch(/^\/link-preview\/image\?u=[0-9a-f]{64}$/);
    expect(preview!.favicon).toMatch(/^\/link-preview\/image\?u=[0-9a-f]{64}$/);
    const img = await svc.image(preview!.image!.split('u=')[1]);
    expect((await sharp(img).metadata()).format).toBe('webp');
    expect(hits.get('/assets/bild.png')).toBe(1);
    await svc.image(preview!.favicon!.split('u=')[1]);
    expect(hits.get('/touch.png')).toBe(1);
    expect(hits.get('/favicon.ico')).toBeUndefined();
  });

  it('falls back to <title> (white space collapsed) and the host', async () => {
    const { svc } = service();
    const { preview } = await svc.get(`${base}/nur-title`);
    expect(preview).toMatchObject({ title: 'Nur ein Titel', siteName: '127.0.0.1', description: '' });
    // Without a <link rel=icon>: /favicon.ico of the site.
    expect(preview!.favicon).toMatch(/^\/link-preview\/image/);
  });

  it('keeps HTML in titles as text, drops control and direction characters, ignores javascript: pictures', async () => {
    const { svc } = service();
    const { preview } = await svc.get(`${base}/boese`);
    expect(preview!.title).toBe('<img src=x onerror=alert(1)>Böse Titel');
    expect(preview!.description).toBe('<script>alert(2)</script>');
    expect(preview!.image).toBeNull();
    expect(cleanText('a\u0000b‮c⁦d', 10)).toBe('a b c d');
    expect(cleanText('x'.repeat(400), 300)).toHaveLength(300);
  });

  it('reads only the head of a large page', async () => {
    const { svc } = service();
    const { preview } = await svc.get(`${base}/gross`);
    expect(preview!.title).toBe('Groß');
  });

  it('other files: a card with the file name; a picture address: kind image', async () => {
    const { svc } = service();
    expect((await svc.get(`${base}/datei.pdf`)).preview).toMatchObject({ kind: 'web', title: 'datei.pdf', image: null });
    const pic = (await svc.get(`${base}/foto.png`)).preview!;
    expect(pic).toMatchObject({ kind: 'image', title: 'foto.png' });
    expect(pic.image).toMatch(/^\/link-preview\/image/);
  });

  it('YouTube through oEmbed: only the video id goes out, in its canonical address', async () => {
    const { svc } = service();
    const { preview } = await svc.get('https://youtu.be/Jf4rN7aQx2E?t=42&secret=abc');
    expect(preview).toMatchObject({ kind: 'video', provider: 'youtube', videoId: 'Jf4rN7aQx2E', title: 'Javafarn aufbinden', siteName: 'YouTube · Grünes Becken' });
    const asked = [...hits.keys()].find((k) => k.startsWith('/oembed'))!;
    expect(decodeURIComponent(asked)).toContain('url=https://www.youtube.com/watch?v=Jf4rN7aQx2E');
    expect(asked).not.toContain('secret');
  });

  it('parseHead works on its own', () => {
    const m = parseHead('<head><meta name="twitter:title" content="T"><meta name="twitter:image" content="//cdn.example.org/a.jpg"></head>', 'https://example.org/x');
    expect(m).toMatchObject({ title: 'T', image: 'https://cdn.example.org/a.jpg', favicon: 'https://example.org/favicon.ico' });
  });
});

describe('link previews: SSRF and limits (2.24, S-133)', () => {
  it('refuses the local network without the test exception: localhost, 127.x, 10.x, [::1], other schemes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-'));
    const svc = new LinkPreviewService(new Database(':memory:'), dir);
    for (const url of [`${base}/seite`, `http://localhost:${(site.address() as any).port}/seite`, 'http://10.1.2.3/', 'http://[::1]/', 'http://169.254.169.254/latest/meta-data/']) {
      const r = await svc.get(url);
      expect(r.preview, url).toBeNull();
      expect(r.error, url).toMatch(/lokalen Netz|nicht erreichbar/);
    }
    await expect(svc.get('file:///etc/passwd')).rejects.toThrow(/http/);
    await expect(svc.get('javascript:alert(1)')).rejects.toThrow(/http/);
    await expect(svc.get('http://user:pw@example.org/')).rejects.toThrow(/Zugangsdaten/);
  });

  it('redirects into the local network are refused (checked at every hop)', async () => {
    const { svc } = service();
    for (const p of ['/zu-privat', '/zu-zehn', '/zu-v6']) {
      const r = await svc.get(`${base}${p}`);
      expect(r.preview, p).toBeNull();
      expect(r.error, p).toMatch(/lokalen Netz/);
    }
  });

  it('pictures: size limit, image types only (no SVG), content checked by decoding', async () => {
    const { svc, db } = service();
    const add = (url: string) => {
      const h = crypto.createHash('sha256').update(url).digest('hex');
      db.run('INSERT INTO link_preview_images (hash, url, created_at) VALUES (?, ?, ?)', h, url, Date.now());
      return h;
    };
    await expect(svc.image(add(`${base}/riesig.png`))).rejects.toThrow(/zu groß/);
    await expect(svc.image(add(`${base}/bild.svg`))).rejects.toThrow(/Kein Bild/);
    await expect(svc.image(add(`${base}/getarnt.png`))).rejects.toThrow(/nicht gelesen/);
    await expect(svc.image('0'.repeat(64))).rejects.toThrow(/nicht gefunden/);
    await expect(svc.image('../../etc/passwd')).rejects.toThrow(/Ungültig/);
  });

  it('caches results 7 days and failures 10 minutes; refresh and cachedOnly', async () => {
    let now = Date.now();
    const { svc } = service({ now: () => now });
    hits.clear();
    await svc.get(`${base}/nur-title`);
    await svc.get(`${base}/nur-title`);
    expect(hits.get('/nur-title')).toBe(1);
    // "Neu laden" right after: kept (30 s), later: fetched again.
    await svc.get(`${base}/nur-title`, { refresh: true });
    expect(hits.get('/nur-title')).toBe(1);
    now += 60_000;
    await svc.get(`${base}/nur-title`, { refresh: true });
    expect(hits.get('/nur-title')).toBe(2);
    now += 8 * 24 * 3600_000;
    await svc.get(`${base}/nur-title`);
    expect(hits.get('/nur-title')).toBe(3);
    // A failure is kept briefly.
    expect((await svc.get(`${base}/kaputt`)).error).toMatch(/500/);
    await svc.get(`${base}/kaputt`);
    expect(hits.get('/kaputt')).toBe(1);
    now += 11 * 60_000;
    await svc.get(`${base}/kaputt`);
    expect(hits.get('/kaputt')).toBe(2);
    // AI answers: never a fetch for an address not cached.
    expect(await svc.get(`${base}/seite?neu=1`, { cachedOnly: true })).toEqual({ preview: null });
    expect(hits.get('/seite?neu=1')).toBeUndefined();
    expect((await svc.get(`${base}/nur-title`, { cachedOnly: true })).preview?.title).toBe('Nur ein Titel');
  });

  it('one fetch for parallel requests of the same address', async () => {
    const { svc } = service();
    hits.delete('/seite');
    await Promise.all([svc.get(`${base}/seite`), svc.get(`${base}/seite`), svc.get(`${base}/seite`)]);
    expect(hits.get('/seite')).toBe(1);
  });

  it('the disk cache of pictures stays below its limit', async () => {
    const { svc, dir } = service({ imageCacheMaxBytes: 1 });
    const { preview } = await svc.get(`${base}/seite`);
    await svc.image(preview!.image!.split('u=')[1]);
    await svc.image(preview!.favicon!.split('u=')[1]);
    const files = fs.existsSync(path.join(dir, 'link-previews')) ? fs.readdirSync(path.join(dir, 'link-previews')) : [];
    expect(files.length).toBe(0);
  });
});

describe('link previews: routes (2.24)', () => {
  let server: TestServer;
  let admin: Client;
  let user: Client;
  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    user = await createUser(admin, server, 'lena');
  });
  afterAll(() => server.close());

  it('needs a session; bad addresses are 400; the local network gives no card', async () => {
    const anon = new (user.constructor as any)(server.url) as Client;
    expect((await anon.get(`/link-preview?url=${encodeURIComponent('https://example.org/')}`)).status).toBe(401);
    expect((await anon.get('/link-preview/image?u=' + '0'.repeat(64))).status).toBe(401);
    expect((await user.get(`/link-preview?url=${encodeURIComponent('javascript:alert(1)')}`)).status).toBe(400);
    const r = await user.get(`/link-preview?url=${encodeURIComponent(`${base}/seite`)}`);
    expect(r.status).toBe(200);
    expect(r.body.preview).toBeNull();
    expect(r.body.error).toMatch(/lokalen Netz/);
    expect((await user.get('/link-preview/image?u=' + '0'.repeat(64))).status).toBe(404);
  });

  it('admin switch: off = 403, nothing fetched; /info tells the clients', async () => {
    expect((await user.get('/info')).body.linkPreviews).toBe(true);
    expect((await admin.put('/admin/settings', { linkPreviews: false })).body.settings.linkPreviews).toBe(false);
    expect((await user.get('/info')).body.linkPreviews).toBe(false);
    const r = await user.get(`/link-preview?url=${encodeURIComponent('https://example.org/')}`);
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('link_previews_off');
    expect((await user.get('/link-preview/image?u=' + '0'.repeat(64))).status).toBe(403);
    // Only admins switch it.
    expect((await user.put('/admin/settings', { linkPreviews: true })).status).toBe(403);
    await admin.put('/admin/settings', { linkPreviews: true });
  });

  it('rate limited per user (60 per minute)', async () => {
    const other = await createUser(admin, server, 'ratte');
    let limited = 0;
    for (let i = 0; i < 62; i++) if ((await other.get(`/link-preview?url=${encodeURIComponent('javascript:x')}`)).status === 429) limited++;
    expect(limited).toBe(2);
  });

  it('user settings know the two switches', async () => {
    const s = (await user.get('/auth/me/settings')).body.settings;
    expect(s.editor.linkPreviews).toBe(true);
    expect(s.editor.playVideos).toBe(false);
    const p = await user.patch('/auth/me/settings', { editor: { playVideos: true, linkPreviews: false } });
    expect(p.body.settings.editor).toMatchObject({ playVideos: true, linkPreviews: false });
  });
});
