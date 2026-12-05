import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { startServer, type TestServer } from './helpers';
import { staticAllowed, staticCacheControl } from '../src/static-cache';

/** W1-05/W1-08 (2.24): the web client compressed, hashed assets cached for a year, index.html checked, no source maps. */

const JS = 'console.log("vault");\n'.repeat(400);
let server: TestServer;
let web = '';

beforeAll(async () => {
  web = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-web-'));
  fs.mkdirSync(path.join(web, 'assets'));
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>Vault</title><div id="root"></div>');
  fs.writeFileSync(path.join(web, 'manifest.webmanifest'), '{}');
  const js = path.join(web, 'assets', 'index-AbCd12_-.js');
  fs.writeFileSync(js, JS);
  fs.writeFileSync(js + '.br', zlib.brotliCompressSync(JS));
  fs.writeFileSync(js + '.gz', zlib.gzipSync(JS));
  fs.writeFileSync(js + '.map', '{"version":3,"sourcesContent":["// secret comment"]}');
  server = await startServer({ webDir: web });
});

afterAll(async () => {
  await server?.close();
  fs.rmSync(web, { recursive: true, force: true });
});

describe('static web client', () => {
  it('cache rules: hashed assets immutable, everything else checked', () => {
    expect(staticCacheControl('/web/assets/index-AbCd12_-.js')).toBe('public, max-age=31536000, immutable');
    expect(staticCacheControl('/web/assets/index-AbCd12_-.js.br')).toBe('public, max-age=31536000, immutable');
    expect(staticCacheControl('/web/assets/katex-BsYMvHBG.woff2')).toBe('public, max-age=31536000, immutable');
    expect(staticCacheControl('/web/index.html')).toBe('no-cache');
    expect(staticCacheControl('/web/manifest.webmanifest')).toBe('no-cache');
    expect(staticCacheControl('/web/icon-192.png')).toBe('no-cache');
    expect(staticAllowed('/assets/index-AbCd12_-.js')).toBe(true);
    expect(staticAllowed('/assets/index-AbCd12_-.js.map')).toBe(false);
    expect(staticAllowed('/assets/index-AbCd12_-.js.MAP?x=1')).toBe(false);
  });

  it('serves the pre-compressed file the browser accepts, with a year of cache', async () => {
    const br = await fetch(`${server.url}/assets/index-AbCd12_-.js`, { headers: { 'Accept-Encoding': 'br, gzip' } });
    expect(br.status).toBe(200);
    expect(br.headers.get('content-encoding')).toBe('br');
    expect(br.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(br.headers.get('vary')).toMatch(/accept-encoding/i);
    expect(await br.text()).toBe(JS);
    const gz = await fetch(`${server.url}/assets/index-AbCd12_-.js`, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(gz.headers.get('content-encoding')).toBe('gzip');
    expect(await gz.text()).toBe(JS);
  });

  it('index.html and other files are checked on every load', async () => {
    for (const p of ['/', '/manifest.webmanifest']) {
      const r = await fetch(server.url + p);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('no-cache');
    }
    const spa = await fetch(`${server.url}/vault/x`);
    expect(spa.headers.get('cache-control')).toBe('no-cache');
  });

  it('never serves source maps, even if the build made them', async () => {
    const r = await fetch(`${server.url}/assets/index-AbCd12_-.js.map`);
    expect(r.status).toBe(404);
    expect(await r.text()).not.toContain('secret comment');
  });
});
