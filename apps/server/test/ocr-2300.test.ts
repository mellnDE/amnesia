import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import type { SearchHit, VaultSearchResult } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { OcrEngineDown, cleanOcrText, tesseractEngine, type OcrEngineImpl } from '../src/services/ocr.js';

/**
 * 2.30 (D): text in pictures for the search. A test engine stands in for Tesseract: it "reads" a picture by its width
 * (each test picture has its own). Covered: hits of kind `image` in the vault search and the search over all vaults,
 * read locks, a renamed picture is not read again, a changed one is, deleted ones go, failures are counted and not
 * retried, the engine "off", the admin's status and reset, Tesseract run as a program (stdin, languages checked).
 */

let srv: TestServer;
let admin: Client;
let bob: Client;
let v = '';
const P = encodeURIComponent;
const TEXTS: Record<number, string> = { 101: 'Rechnung Stromanbieter 2026 Betrag 84 Euro', 102: 'Whiteboard Sprintplanung Kubernetes', 103: 'Geheimer Tresorcode 4711', 104: 'Neue Version nach Änderung' };
let calls: number[] = [];
let failWidth = 0;
const fake: OcrEngineImpl = {
  async check() {
    return { ok: true, languages: ['deu', 'eng'] };
  },
  async recognize(image) {
    const { width = 0 } = await sharp(image).metadata();
    calls.push(width);
    if (width === failWidth) throw new Error('kaputt');
    return TEXTS[width] ?? '';
  },
};
const png = (width: number) => sharp({ create: { width, height: 40, channels: 3, background: { r: width, g: 80, b: 120 } } }).png().toBuffer();
const put = async (c: Client, p: string, body: Buffer) => expect((await c.req('PUT', `/vaults/${v}/raw?path=${P(p)}&overwrite=true`, body)).status).toBe(200);
const search = async (c: Client, q: string) => ((await c.get(`/vaults/${v}/search?q=${P(q)}`)).body.hits ?? []) as SearchHit[];
const images = (hits: SearchHit[]) => hits.filter((h) => h.kind === 'image').map((h) => h.path);

beforeAll(async () => {
  srv = await startServer();
  admin = await setupAdmin(srv);
  bob = await createUser(admin, srv, 'bob', { capabilities: [] });
  srv.services.ocr.useEngine((s) => (s.ocrEngine === 'off' ? null : fake));
  v = (await admin.post('/vaults', { name: 'Bilder OCR' })).body.vault.id;
  await put(admin, 'Belege/rechnung.png', await png(101));
  await put(admin, 'board.jpg', await sharp(await png(102)).jpeg().toBuffer());
  await put(admin, 'Tresor/code.png', await png(103));
  await admin.post(`/vaults/${v}/files`, { path: 'Notiz.md', type: 'file', content: '# Notiz\n\nDie Rechnung liegt als Bild bei.' });
  expect((await admin.post(`/vaults/${v}/protections`, { path: 'Tresor', password: 'pw-12345', lockRead: true })).status).toBe(200);
  const bobId = (await bob.get('/auth/me')).body.user.id;
  expect((await admin.put(`/vaults/${v}/members/${bobId}`, { role: 'viewer' })).status).toBe(200);
});
afterAll(async () => {
  await srv?.close();
});

describe('picture text in the search (2.30, D)', () => {
  it('reads every picture once and finds it by its text, after the notes; the snippet marks the words', async () => {
    await srv.services.ocr.drain();
    expect(calls.sort()).toEqual([101, 102, 103]);
    expect(srv.services.ocr.status()).toMatchObject({ engine: 'tesseract', available: true, total: 3, done: 3, failed: 0 });
    const hits = await search(admin, 'rechnung');
    expect(hits[0]).toMatchObject({ path: 'Notiz.md' });
    const img = hits.find((h) => h.kind === 'image')!;
    expect(img).toMatchObject({ path: 'Belege/rechnung.png', title: 'rechnung.png' });
    expect(img.snippet).toContain('<mark>Rechnung</mark>');
    expect(images(await search(admin, 'sprintplanung kubernetes'))).toEqual(['board.jpg']);
    expect(images(await search(admin, '"betrag 84"'))).toEqual(['Belege/rechnung.png']);
    expect(images(await search(admin, 'rechnung -strom'))).toEqual([]);
    expect(images(await search(admin, 'tag:x rechnung'))).toEqual([]);
    expect(images(await search(admin, 'kubernetes path:Belege'))).toEqual([]);
  });

  it('the text has the rights of its vault: read-locked pictures and other users without access stay out', async () => {
    expect(images(await search(admin, 'tresorcode'))).toEqual([]);
    expect(images(await search(bob, 'tresorcode'))).toEqual([]);
    expect(images(await search(bob, 'whiteboard'))).toEqual(['board.jpg']);
    const eve = await createUser(admin, srv, 'eve', { capabilities: [] });
    expect((await eve.get(`/vaults/${v}/search?q=whiteboard`)).status).toBe(404);
    const all = ((await eve.get('/vaults/search?q=whiteboard')).body.results ?? []) as VaultSearchResult[];
    expect(all).toEqual([]);
  });

  it('the search over all vaults lists picture hits too', async () => {
    const all = (await admin.get('/vaults/search?q=sprintplanung')).body.results as VaultSearchResult[];
    expect(all.find((r) => r.vault.id === v)!.hits.map((h) => [h.path, h.kind])).toEqual([['board.jpg', 'image']]);
  });

  it('renamed: not read again; changed: read again; deleted: gone', async () => {
    calls = [];
    expect((await admin.patch(`/vaults/${v}/files`, { from: 'board.jpg', to: 'Archiv/board-alt.jpg' })).status).toBe(200);
    await srv.services.ocr.drain();
    expect(calls).toEqual([]);
    expect(images(await search(admin, 'sprintplanung'))).toEqual(['Archiv/board-alt.jpg']);
    await new Promise((r) => setTimeout(r, 20));
    await put(admin, 'Belege/rechnung.png', await png(104));
    await srv.services.ocr.drain();
    expect(calls).toEqual([104]);
    // The old text is gone (the file name is searched as well, so "rechnung" would still find it).
    expect(images(await search(admin, 'stromanbieter'))).toEqual([]);
    expect(images(await search(admin, 'änderung'))).toEqual(['Belege/rechnung.png']);
    expect((await admin.req('DELETE', `/vaults/${v}/files?path=${P('Belege/rechnung.png')}`)).status).toBe(200);
    await srv.services.ocr.drain();
    expect(images(await search(admin, 'änderung'))).toEqual([]);
    expect(srv.services.db.get('SELECT 1 FROM attachment_text WHERE path = ?', 'Belege/rechnung.png')).toBeUndefined();
  });

  it('a failing picture is counted and not tried again until it changes; a decompression bomb fails safely', async () => {
    calls = [];
    failWidth = 105;
    await put(admin, 'kaputt.png', await png(105));
    // 7500 x 7000 px (52 Mpx, small as PNG): over the limit, sharp refuses it before decoding.
    await put(admin, 'bombe.png', await sharp({ create: { width: 7500, height: 7000, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png({ compressionLevel: 9 }).toBuffer());
    await srv.services.ocr.drain();
    expect(calls).toEqual([105]);
    expect(srv.services.ocr.status().failed).toBe(2);
    await srv.services.ocr.tick();
    expect(calls).toEqual([105]);
    failWidth = 0;
  });

  it('the engine itself failing (server unreachable) pauses; no picture is marked unreadable; then it goes on', async () => {
    const down: OcrEngineImpl = {
      check: fake.check,
      recognize: async () => {
        throw new OcrEngineDown('Verbindung fehlgeschlagen: ETIMEDOUT');
      },
    };
    srv.services.ocr.useEngine((s) => (s.ocrEngine === 'off' ? null : down));
    const before = srv.services.ocr.status().failed;
    await put(admin, 'pause.png', await png(106));
    await srv.services.ocr.tick();
    const st = srv.services.ocr.status();
    expect(st.failed).toBe(before);
    expect(st.paused?.reason).toBe('Verbindung fehlgeschlagen: ETIMEDOUT');
    expect(srv.services.db.get('SELECT 1 FROM attachment_text WHERE path = ?', 'pause.png')).toBeUndefined();
    // Back again: a reset (or the end of the pause) reads the picture.
    srv.services.ocr.useEngine((s) => (s.ocrEngine === 'off' ? null : fake));
    srv.services.ocr.reset();
    await srv.services.ocr.drain();
    expect(srv.services.db.get<{ failed: number }>('SELECT failed FROM attachment_text WHERE path = ?', 'pause.png')?.failed).toBe(0);
    expect(srv.services.ocr.status().paused).toBeUndefined();
  });

  it('engine off: no picture hits, nothing read; the admin sees the status and can reset', async () => {
    expect((await admin.put('/admin/settings', { ocrEngine: 'off' })).status).toBe(200);
    expect(images(await search(admin, 'sprintplanung'))).toEqual([]);
    calls = [];
    await put(admin, 'neu.png', await png(102));
    await srv.services.ocr.tick();
    expect(calls).toEqual([]);
    expect((await admin.get('/admin/ocr')).body.status).toMatchObject({ engine: 'off', available: false });
    expect((await bob.get('/admin/ocr')).status).toBe(403);
    expect((await bob.post('/admin/ocr/reset', {})).status).toBe(403);
    expect((await admin.put('/admin/settings', { ocrEngine: 'tesseract', ocrLanguages: 'deu+eng' })).status).toBe(200);
    expect((await admin.post('/admin/ocr/reset', {})).status).toBe(200);
    await srv.services.ocr.drain();
    expect(images(await search(admin, 'sprintplanung')).sort()).toEqual(['Archiv/board-alt.jpg', 'neu.png']);
  });

  it('settings: languages only as codes; the vision model only by an admin and only one that sees pictures', async () => {
    expect((await admin.put('/admin/settings', { ocrLanguages: 'deu; rm -rf /' })).status).toBe(400);
    expect((await admin.put('/admin/settings', { ocrLanguages: '../deu' })).status).toBe(400);
    expect((await admin.put('/admin/settings', { ocrEngine: 'vision', ocrVisionModelId: 'gibt-es-nicht' })).status).toBe(400);
    expect((await admin.get('/admin/settings')).body.settings).toMatchObject({ ocrEngine: 'tesseract', ocrLanguages: 'deu+eng', ocrVisionModelId: null, ocrVisionBy: null });
  });

  it('a deleted vault takes its picture text with it', async () => {
    const tmp = (await admin.post('/vaults', { name: 'Wegwerf OCR' })).body.vault.id;
    expect((await admin.req('PUT', `/vaults/${tmp}/raw?path=x.png`, await png(102))).status).toBe(200);
    expect((await admin.put('/admin/settings', { ocrEngine: 'tesseract' })).status).toBe(200);
    await srv.services.ocr.drain();
    expect(srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM attachment_text WHERE vault_id = ?', tmp)!.n).toBe(1);
    expect((await admin.req('DELETE', `/vaults/${tmp}`)).status).toBe(200);
    await srv.services.ocr.tick();
    expect(srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM attachment_text WHERE vault_id = ?', tmp)!.n).toBe(0);
    const orphans = srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM attachment_fts WHERE rowid NOT IN (SELECT fts_rowid FROM attachment_text WHERE fts_rowid IS NOT NULL)')!.n;
    expect(orphans).toBe(0);
  });
});

describe('Tesseract as a program', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tess-'));
  const bin = path.join(dir, 'tesseract');
  // A stand-in: lists languages, else writes its arguments and the size of stdin.
  fs.writeFileSync(bin, `#!/bin/sh\nif [ "$1" = "--list-langs" ]; then printf 'List of available languages (3):\\ndeu\\neng\\nosd\\n'; exit 0; fi\nn=$(wc -c | tr -d ' ')\necho "args: $*"\necho "bytes: $n"\n`, { mode: 0o755 });

  it('checks installed languages; picture on stdin, text on stdout, no shell', async () => {
    expect(await tesseractEngine('deu+eng', bin).check()).toEqual({ ok: true, languages: ['deu', 'eng'] });
    expect(await tesseractEngine('deu+fra', bin).check()).toMatchObject({ ok: false, reason: 'Sprache nicht installiert: fra' });
    const out = await tesseractEngine('deu+eng', bin).recognize(Buffer.alloc(1234), AbortSignal.timeout(5000));
    expect(out).toContain('args: stdin stdout -l deu+eng --psm 3');
    expect(out).toContain('bytes: 1234');
    await expect(tesseractEngine('deu;id', bin).recognize(Buffer.alloc(1), AbortSignal.timeout(5000))).rejects.toThrow('Ungültige Sprachen');
  });

  it('missing program: "not installed", no crash', async () => {
    expect(await tesseractEngine('deu', path.join(dir, 'fehlt')).check()).toMatchObject({ ok: false, reason: 'Tesseract ist auf dem Server nicht installiert' });
  });

  it('cleans the text: control and direction characters out, spaces folded, bounded', () => {
    expect(cleanOcrText('  A‮B \t  C\u0007\r\n\n\n\nD  ')).toBe('AB C\n\nD');
    expect(cleanOcrText('x'.repeat(30_000))).toHaveLength(20_000);
  });
});
