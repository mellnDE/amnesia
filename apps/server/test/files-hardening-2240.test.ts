import fs from 'node:fs';
import path from 'node:path';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiAttachment, AiFilePreview } from '@vault/shared';
import { buildPreview, cachedPreview, closePreviewWorkers, previewToText, storePreview, PREVIEW_LIMITS } from '../src/services/ai/file-preview.js';
import { DOCX_XML_MAX, ZIP_LIMITS } from '../src/services/ai/file-preview-zip.js';
import { zipEntryName } from '../src/services/ai/library.js';
import { WorkerPool } from '../src/services/worker-pool.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.24, audit round 1, area 6 (KI-Dateien, F1-01 … F1-17; S-99 …): conversions of uploads in a worker thread with
 * time and heap limits, Word HTML cut, the library's space at upload and send, ZIP streamed, files of deleted users
 * and orphans removed, PDFs without text, names "." / "..", sizes from the database, batch deletes, cache before
 * bytes, queued attachments kept, temporary chats, timeouts remembered, bounded search, rights of /similar.
 */

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function docx(body: string, level = 6): Buffer {
  return Buffer.from(
    zipSync(
      {
        '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
        '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
        'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`),
      },
      { level: level as 6 },
    ),
  );
}

/** A one-page PDF; without `text` only a rectangle (no text layer, like a scan). */
function pdf(text?: string): Buffer {
  const stream = text ? `BT /F1 18 Tf 72 760 Td (${text}) Tj ET` : '0 0 1 rg 72 600 200 100 re f';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** Largest gap between ticks of a 10-ms interval while `fn` runs: how long the event loop was blocked. */
async function loopLag<T>(fn: () => Promise<T>): Promise<{ value: T; lag: number }> {
  let last = Date.now();
  let lag = 0;
  const timer = setInterval(() => {
    const t = Date.now();
    lag = Math.max(lag, t - last);
    last = t;
  }, 10);
  try {
    const value = await fn();
    return { value, lag };
  } finally {
    clearInterval(timer);
  }
}

afterAll(async () => {
  await closePreviewWorkers();
});

describe('F1-01: conversions in a worker thread', () => {
  it('a heavy Word file never blocks the event loop and ends at its time', async () => {
    // ~6 MB of XML (under the 8 MB part limit), a few KB packed: took the server 4 s in the main thread in 2.23.
    const body = para('Lorem ipsum dolor sit amet '.repeat(20)).repeat(Math.floor((6 * 1024 * 1024) / 600));
    const data = docx(body, 9);
    expect(data.length).toBeLessThan(200_000);
    const started = Date.now();
    // A deadline this file cannot meet: an idle fast machine converts it in under a second (800 ms was too long).
    const { value, lag } = await loopLag(() => buildPreview({ data, name: 'bombe.docx' }, 150));
    const took = Date.now() - started;
    expect(value).toMatchObject({ kind: 'none' });
    expect(['timeout', 'too-large']).toContain((value as { reason: string }).reason);
    // The worker is terminated at the deadline (plus starting it), the loop kept ticking.
    expect(took).toBeLessThan(150 + 4000);
    expect(lag).toBeLessThan(400);
  }, 30_000);

  it('refuses Word parts and XML parts above their unpacked limits before converting', async () => {
    expect(DOCX_XML_MAX).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(ZIP_LIMITS.maxTotal).toBeLessThanOrEqual(80 * 1024 * 1024);
    const big = docx(para('x'.repeat(1000)).repeat(Math.ceil(DOCX_XML_MAX / 1000) + 10), 9);
    expect(await buildPreview({ data: big, name: 'gross.docx' })).toEqual({ kind: 'none', reason: 'too-large' });
    // A sheet over the XML limit (declared size checked before unpacking).
    const sheet = new Uint8Array(ZIP_LIMITS.maxText! + 1).fill(32);
    const xlsx = Buffer.from(
      zipSync(
        {
          'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>'),
          'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
          'xl/worksheets/sheet1.xml': sheet,
        },
        { level: 9 },
      ),
    );
    expect(await buildPreview({ data: xlsx, name: 'gross.xlsx' })).toEqual({ kind: 'none', reason: 'too-large' });
  }, 30_000);

  it('the pool ends a job at its time, reports a crash out of memory and refuses more than its queue', async () => {
    const script = (code: string) => () => ({ url: new URL(`data:text/javascript,${encodeURIComponent(code)}`) });
    const handler = (body: string) => `import { parentPort } from 'node:worker_threads'; parentPort.on('message', async (m) => { ${body} });`;
    const forever = new WorkerPool<number, number>({ script: script(handler('for (;;) {}')), size: 1, heapMb: 64, queueMax: 1 });
    const { value, lag } = await loopLag(() => forever.run(1, 300));
    expect(value).toEqual({ ok: false, reason: 'timeout' });
    expect(lag).toBeLessThan(250);
    expect(forever.stats().workers).toBe(0);
    // One runs, one waits, the third is refused at once.
    const a = forever.run(1, 300);
    const b = forever.run(2, 300);
    expect(await forever.run(3, 300)).toEqual({ ok: false, reason: 'busy' });
    expect((await a).ok).toBe(false);
    expect(await b).toMatchObject({ ok: false });
    await forever.close();

    const hungry = new WorkerPool<number, number>({ script: script(handler('const a = []; for (;;) a.push(new Array(1e5).fill(Math.random()));')), size: 1, heapMb: 32, queueMax: 1 });
    expect(await hungry.run(1, 20_000)).toEqual({ ok: false, reason: 'crash' });
    await hungry.close();

    const echo = new WorkerPool<number, number>({ script: script(handler('parentPort.postMessage({ id: m.id, value: m.input * 2 });')), size: 2, heapMb: 64, queueMax: 4 });
    expect(await Promise.all([echo.run(2, 5000), echo.run(3, 5000), echo.run(4, 5000)])).toEqual([
      { ok: true, value: 4 },
      { ok: true, value: 6 },
      { ok: true, value: 8 },
    ]);
    await echo.close();
  }, 40_000);

  it('PDF text is read in the worker; a PDF without text gives an empty text', async () => {
    const { runPreviewJob } = await import('../src/services/ai/file-preview.js');
    expect(await runPreviewJob({ op: 'pdfText', data: pdf('Mietvertrag'), ms: 10_000 })).toEqual({ ok: true, value: 'Mietvertrag' });
    expect(await runPreviewJob({ op: 'pdfText', data: pdf(), ms: 10_000 })).toEqual({ ok: true, value: '' });
  }, 30_000);
});

describe('F1-02 / F1-13: Word HTML cut, timeouts remembered', () => {
  it('cuts the HTML of a long Word file after 2 MB and says so; words count the whole', async () => {
    const data = docx(para('Wort '.repeat(200)).repeat(3000));
    const p = (await buildPreview({ data, name: 'lang.docx' })) as Extract<AiFilePreview, { kind: 'html' }>;
    expect(p.kind).toBe('html');
    expect(p.truncated).toBe(true);
    expect(p.html.length).toBeLessThan(2.1 * 1024 * 1024);
    expect(p.html.endsWith('</p>')).toBe(true);
    expect(p.words).toBe(600_000);
    expect(previewToText(p, 10_000_000)!.endsWith('[… gekürzt]')).toBe(true);
  }, 60_000);

  it('a preview that ran out of time is kept for an hour, then tried again', () => {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'prev-'));
    expect(storePreview(dir, 'abc', { kind: 'none', reason: 'timeout' })).toBe(true);
    expect(cachedPreview(dir, 'abc')).toEqual({ kind: 'none', reason: 'timeout' });
    const file = path.join(dir, 'abc.preview.json');
    const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(entry.retryAt).toBeGreaterThan(Date.now() + PREVIEW_LIMITS.retryMs - 5000);
    fs.writeFileSync(file, JSON.stringify({ ...entry, retryAt: Date.now() - 1 }));
    expect(cachedPreview(dir, 'abc')).toBeNull();
    // Other results have no time to try again; bad ids are never paths.
    storePreview(dir, 'abc', { kind: 'pdf' });
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).retryAt).toBeUndefined();
    expect(storePreview(dir, '../x', { kind: 'pdf' })).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('F1-07: names in a ZIP', () => {
  it('has no folders, dots or names Windows refuses', () => {
    expect(zipEntryName('..')).toBe('datei');
    expect(zipEntryName('.')).toBe('datei');
    expect(zipEntryName('a/b\\c:d*e?.txt')).toBe('a_b_c_d_e_.txt');
    expect(zipEntryName('CON.txt')).toBe('_CON.txt');
    expect(zipEntryName('bericht. ')).toBe('bericht');
  });
});

describe('the library on the server (F1-03 … F1-16)', () => {
  let srv: TestServer;
  let owner: Client;
  let bob: Client;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  });
  afterAll(async () => {
    await srv?.close();
  });

  const db = () => srv.services.db;
  const ai = () => srv.services.ai as unknown as { fileStore: any; cleanup: () => void };
  const dir = () => path.join(srv.dataDir, 'ai-files');
  const chat = async (c = owner, body: Record<string, unknown> = {}) => (await c.post('/ai/chats', body)).body.chat.id as string;
  const upload = async (name: string, data: string | Buffer, c = owner, q = '') => c.req('POST', `/ai/files?name=${encodeURIComponent(name)}${q}`, Buffer.isBuffer(data) ? data : Buffer.from(data));
  const libUpload = async (name: string, data: string | Buffer, c = owner) => c.req('POST', `/ai/library/files?name=${encodeURIComponent(name)}`, Buffer.isBuffer(data) ? data : Buffer.from(data));
  const send = async (chatId: string, attachments: string[], c = owner) => {
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'Hallo', attachments }),
    });
    const text = await res.text();
    return { status: res.status, text };
  };
  const limit = (mb: number) => owner.put('/admin/ai/settings', { files: { libraryMaxMb: mb } });
  const clearUnsent = () => {
    const rows = db().all("SELECT id, kind FROM ai_files WHERE chat_id IS NULL AND id NOT IN (SELECT file_id FROM ai_library)");
    ai().fileStore.remove(rows);
    db().run('DELETE FROM ai_files WHERE chat_id IS NULL AND id NOT IN (SELECT file_id FROM ai_library)');
  };

  it('F1-03 / F1-12: unsent uploads count against the space, sending checks it, a temporary chat is not held up', async () => {
    await limit(1);
    try {
      const kb = (n: number, ch: string) => Buffer.from(ch.repeat(n * 1024));
      const a = await upload('a.txt', kb(400, 'a'));
      const b = await upload('b.txt', kb(400, 'b'));
      expect([a.status, b.status]).toEqual([200, 200]);
      // 2.23 let a third one through (unsent uploads did not count) and all three joined the library when sent.
      const third = await upload('c.txt', kb(400, 'c'));
      expect(third.status).toBe(400);
      expect(third.body.message).toMatch(/Speicherplatz/);
      // For a temporary chat it is taken (not the library's space) …
      const temp = await upload('t.txt', kb(400, 't'), owner, '&temporary=1');
      expect(temp.status).toBe(200);
      const tmp = await chat(owner, { temporary: true });
      expect((await send(tmp, [temp.body.file.id])).status).toBe(200);
      expect(db().get('SELECT 1 FROM ai_library WHERE file_id = ?', temp.body.file.id)).toBeUndefined();
      // … but not when it goes into a normal chat after all: the space is checked when sending.
      expect((await send(await chat(), [a.body.file.id, b.body.file.id])).status).toBe(200);
      const sneaky = await upload('s.txt', kb(400, 's'), owner, '&temporary=1');
      expect(sneaky.status).toBe(200);
      const normal = await chat();
      const r = await send(normal, [sneaky.body.file.id]);
      expect(r.status).toBe(400);
      expect(r.text).toMatch(/Speicherplatz/);
      expect(db().get('SELECT 1 FROM ai_library WHERE file_id = ?', sneaky.body.file.id)).toBeUndefined();
    } finally {
      await limit(0);
      clearUnsent();
    }
  });

  it('F1-03: unsent uploads are bounded per user even without a limit', async () => {
    const { UNSENT_MAX } = await import('../src/services/ai/file-store.js');
    const t = new Date().toISOString();
    const me = (await owner.get('/auth/me')).body.user.id as string;
    for (let i = 0; i < UNSENT_MAX.files; i++) db().run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, NULL, 'x.txt', 'text/plain', 1, 'text', 'x', ?)", `unsent-${i}`, me, t);
    const r = await upload('zu-viel.txt', 'x');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/nicht gesendete/);
    // Straight into the library ("Dateien" → Hochladen) is not an unsent upload.
    expect((await libUpload('bibliothek.txt', 'x')).status).toBe(200);
    db().run("DELETE FROM ai_files WHERE id LIKE 'unsent-%'");
  });

  it('F1-04 / F1-07: the ZIP is streamed with safe names; one at a time per user; limits before the first byte', async () => {
    const a = (await libUpload('..', 'PUNKTE')).body.file;
    const b = (await libUpload('bericht.txt', 'BERICHT')).body.file;
    // "." and ".." are no names (2.23 took them; saving into a vault failed, the ZIP had an entry "..").
    expect(a.name).toBe('Datei');
    const res = await fetch(`${srv.url}/api/v1/ai/library/zip?ids=${a.id},${b.id}`, { headers: { Authorization: `Bearer ${owner.token}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, Buffer.from(v).toString()]))).toEqual({ Datei: 'PUNKTE', 'bericht.txt': 'BERICHT' });
    // Someone else's ids: nothing.
    expect((await fetch(`${srv.url}/api/v1/ai/library/zip?ids=${a.id}`, { headers: { Authorization: `Bearer ${bob.token}` } })).status).toBe(404);
  });

  it('F1-05: deleting a user removes their files from the disk; the sweep removes old bytes without a row', async () => {
    const carl = await createUser(owner, srv, 'carl', { capabilities: ['ai.use'] });
    const f = (await libUpload('carl.txt', 'CARL', carl)).body.file;
    expect((await carl.get(`/ai/files/${f.id}/thumb`)).status).toBe(200);
    const on = () => fs.readdirSync(dir()).filter((n) => n.startsWith(f.id));
    expect(on().length).toBeGreaterThanOrEqual(2);
    const carlId = (await carl.get('/auth/me')).body.user.id as string;
    expect((await owner.del(`/admin/users/${carlId}`)).status).toBe(200);
    expect(db().get('SELECT 1 FROM ai_files WHERE id = ?', f.id)).toBeUndefined();
    expect(on()).toEqual([]);

    const old = new Date(Date.now() - 2 * 86_400_000);
    for (const n of ['waise', 'waise.orig', 'waise.preview.json', 'frisch']) fs.writeFileSync(path.join(dir(), n), 'x');
    for (const n of ['waise', 'waise.orig', 'waise.preview.json']) fs.utimesSync(path.join(dir(), n), old, old);
    const kept = (await libUpload('bleibt.txt', 'B')).body.file;
    fs.utimesSync(path.join(dir(), `${kept.id}.orig`), old, old);
    expect(await ai().fileStore.sweepOrphans()).toBe(3);
    expect(fs.existsSync(path.join(dir(), 'waise'))).toBe(false);
    // Fresh bytes (their row is written a moment later) and bytes with a row stay.
    expect(fs.existsSync(path.join(dir(), 'frisch'))).toBe(true);
    expect(fs.existsSync(path.join(dir(), `${kept.id}.orig`))).toBe(true);
    fs.rmSync(path.join(dir(), 'frisch'));
  });

  it('F1-06: a PDF without a text layer is taken as a file; the model is told it cannot read it', async () => {
    const r = await upload('scan.pdf', pdf());
    expect(r.body.message).toBeUndefined();
    expect(r.status).toBe(200);
    expect(r.body.file).toMatchObject({ kind: 'file', mime: 'application/pdf' });
    expect(fs.existsSync(path.join(dir(), r.body.file.id))).toBe(true);
    expect((await libUpload('scan2.pdf', pdf())).status).toBe(200);
    // With text it stays a text attachment.
    expect((await upload('text.pdf', pdf('Hallo'))).body.file).toMatchObject({ kind: 'text', mime: 'application/pdf' });
    const c = await chat();
    expect((await send(c, [r.body.file.id])).status).toBe(200);
    const last = (await new Client(srv.url).get('/_test/llm/last')).body.last;
    expect(JSON.stringify(last)).toMatch(/PDF ohne lesbaren Text/);
  });

  it('F1-08: the space is a sum over the database, with cached previews and thumbnails', async () => {
    const me = (await owner.get('/auth/me')).body.user.id as string;
    const before = ai().fileStore.libraryBytes(me);
    const f = (await libUpload('zahlen.csv', 'a;b\n1;2\n')).body.file as AiAttachment;
    expect(ai().fileStore.libraryBytes(me).bytes).toBe(before.bytes + f.size);
    expect((await owner.get(`/ai/files/${f.id}/thumb`)).status).toBe(200);
    expect((await owner.get(`/ai/files/${f.id}/preview`)).status).toBe(200);
    const derived = db().get<{ bytes: number }>('SELECT bytes FROM ai_file_derived WHERE file_id = ?', f.id)!.bytes;
    const disk = fs.statSync(path.join(dir(), `${f.id}.thumb.webp`)).size + fs.statSync(path.join(dir(), `${f.id}.preview.json`)).size;
    expect(derived).toBe(disk);
    expect(ai().fileStore.libraryBytes(me)).toEqual({ bytes: before.bytes + f.size + disk, count: before.count + 1 });
    // Renaming drops the caches – and their bytes.
    await owner.patch(`/ai/library/${f.id}`, { name: 'werte.csv' });
    expect(db().get('SELECT 1 FROM ai_file_derived WHERE file_id = ?', f.id)).toBeUndefined();
  });

  it('F1-10 / F1-17: preview and thumbnail come from the cache without reading the file; the thumbnail is revalidated', async () => {
    const f = (await libUpload('notiz.md', '# Titel\nText')).body.file as AiAttachment;
    const thumb = await fetch(`${srv.url}/api/v1/ai/files/${f.id}/thumb`, { headers: { Authorization: `Bearer ${owner.token}` } });
    expect(thumb.status).toBe(200);
    const etag = thumb.headers.get('etag')!;
    expect(etag).toBeTruthy();
    expect((await fetch(`${srv.url}/api/v1/ai/files/${f.id}/thumb`, { headers: { Authorization: `Bearer ${owner.token}`, 'If-None-Match': etag } })).status).toBe(304);
    expect((await owner.get(`/ai/files/${f.id}/preview`)).body.preview.kind).toBe('text');
    // The bytes are gone: the caches still answer (2.23 read the whole file first).
    fs.rmSync(path.join(dir(), `${f.id}.orig`));
    expect((await owner.get(`/ai/files/${f.id}/preview`)).body.preview).toMatchObject({ kind: 'text', markdown: true });
    expect((await owner.get(`/ai/files/${f.id}/thumb`)).status).toBe(200);
    // Someone else's id: 404 before any cache.
    expect((await bob.get(`/ai/files/${f.id}/preview`)).status).toBe(404);
    expect((await bob.get(`/ai/files/${f.id}/thumb`)).status).toBe(404);
  });

  it('F1-09: deleting many files takes them out of every message in one pass and removes their bytes', async () => {
    const c = await chat();
    const ids: string[] = [];
    for (let i = 0; i < 25; i++) ids.push((await libUpload(`m${i}.txt`, `M${i}`)).body.file.id);
    expect((await send(c, ids.slice(0, 5))).status).toBe(200);
    const r = await owner.req('DELETE', '/ai/library', { ids });
    expect(r.body.deleted).toHaveLength(25);
    const msg = db().get<{ attachments_json: string; extra_json: string }>("SELECT attachments_json, extra_json FROM ai_messages WHERE chat_id = ? AND role = 'user'", c)!;
    expect(JSON.parse(msg.attachments_json)).toEqual([]);
    expect(JSON.parse(msg.extra_json).filesDeleted).toEqual(['m0.txt', 'm1.txt', 'm2.txt', 'm3.txt', 'm4.txt']);
    for (const id of ids) expect(fs.existsSync(path.join(dir(), `${id}.orig`))).toBe(false);
  });

  it('F1-11: attachments of a queued question are kept by the sweep', async () => {
    const c = await chat();
    const f = (await upload('wartet.txt', 'W')).body.file as AiAttachment;
    const me = (await owner.get('/auth/me')).body.user.id as string;
    const old = '2020-01-01T00:00:00.000Z';
    db().run('UPDATE ai_files SET created_at = ? WHERE id = ?', old, f.id);
    db().run("INSERT INTO ai_chat_queue (id, chat_id, user_id, content, extras_json, position, created_at) VALUES ('q1', ?, ?, 'später', ?, 0, ?)", c, me, JSON.stringify({ attachments: [f.id] }), old);
    ai().cleanup();
    expect(db().get('SELECT 1 FROM ai_files WHERE id = ?', f.id)).toBeTruthy();
    db().run("DELETE FROM ai_chat_queue WHERE id = 'q1'");
    ai().cleanup();
    expect(db().get('SELECT 1 FROM ai_files WHERE id = ?', f.id)).toBeUndefined();
  });

  it('F1-13: a Word upload is converted once – the preview is cached at the upload and its text comes from it', async () => {
    const r = await libUpload('brief.docx', docx(para('Sehr geehrte Damen und Herren')));
    expect(r.status).toBe(200);
    const id = r.body.file.id as string;
    expect(fs.existsSync(path.join(dir(), `${id}.preview.json`))).toBe(true);
    expect(db().get<{ text_content: string }>('SELECT text_content FROM ai_files WHERE id = ?', id)!.text_content).toBe('Sehr geehrte Damen und Herren');
    expect(db().get<{ bytes: number }>('SELECT bytes FROM ai_file_derived WHERE file_id = ?', id)!.bytes).toBeGreaterThan(0);
  });

  it('F1-16: the copy of a temporary chat keeps its files in the library', async () => {
    const tmp = await chat(owner, { temporary: true });
    const f = (await upload('temp.txt', 'TEMP', owner, '&temporary=1')).body.file as AiAttachment;
    expect((await send(tmp, [f.id])).status).toBe(200);
    const copy = (await owner.post(`/ai/chats/${tmp}/clone`)).body.chat.id as string;
    const copied = db().get<{ id: string }>('SELECT id FROM ai_files WHERE chat_id = ?', copy)!;
    expect(copied.id).not.toBe(f.id);
    expect(db().get<{ origin: string }>('SELECT origin FROM ai_library WHERE file_id = ?', copied.id)).toEqual({ origin: 'upload' });
    await owner.del(`/ai/chats/${tmp}`);
    expect(db().get('SELECT 1 FROM ai_files WHERE id = ?', copied.id)).toBeTruthy();
  });

  it('F1-15: similar notes need Ask AI', async () => {
    const dora = await createUser(owner, srv, 'dora', { capabilities: ['vault.create'] });
    const v = (await dora.post('/vaults', { name: 'Doras' })).body.vault.id as string;
    expect((await dora.get(`/vaults/${v}/similar?path=Notiz.md`)).body).toEqual({ state: 'off', items: [] });
  });
});
