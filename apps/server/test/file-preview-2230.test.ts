import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { previewFormat, type AiFilePreview } from '@vault/shared';
import { buildPreview, csvPreview, detectDelimiter, PREVIEW_LIMITS } from '../src/services/ai/file-preview.js';
import { cleanHtml, excelDate, formatNumber, parseNumFmt, readSlide } from '../src/services/ai/file-preview-office.js';
import { scanXml, ZipReader } from '../src/services/ai/file-preview-zip.js';
import { ChatWorkspaces } from '../src/services/ai/code-tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.23, Paket C: previews of chat files (docx, xlsx, pptx, csv, text) with their limits (S-89). */

const png = () => sharp({ create: { width: 40, height: 30, channels: 3, background: '#3366cc' } }).png().toBuffer();

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

async function docx(body: string, extra: Zippable = {}, rels = ''): Promise<Buffer> {
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`),
      'word/_rels/document.xml.rels': strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`),
      'docProps/app.xml': strToU8('<?xml version="1.0"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>'),
      ...extra,
    }),
  );
}

const para = (text: string, bold = false) => `<w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function xlsx(): Buffer {
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="inlineStr"><is><t>Anteil</t></is></c></row>
    <row r="2"><c r="A2" s="1"><v>46027</v></c><c r="B2" s="2"><v>52712.5</v></c><c r="C2"><v>2026</v></c><c r="D2" s="3"><v>0.366</v></c></row>
    <row r="4"><c r="A4" t="b"><v>1</v></c><c r="B4" t="str"><v>&lt;b&gt;x&lt;/b&gt;</v></c><c r="E4" t="e"><v>#DIV/0!</v></c></row>
  </sheetData></worksheet>`;
  const big = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${Array.from({ length: 2100 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i}</v></c><c r="BZ${i + 1}"><v>1</v></c></row>`).join('')}</sheetData></worksheet>`;
  return Buffer.from(
    zipSync({
      'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Monate" sheetId="1" r:id="rId1"/><sheet name="Groß" sheetId="2" r:id="rId2"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>'),
      'xl/sharedStrings.xml': strToU8('<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Datum</t></si><si><r><t>Um</t></r><r><t>satz</t></r></si><si><t>Jahr</t><rPh><t>ignored</t></rPh></si></sst>'),
      'xl/styles.xml': strToU8('<?xml version="1.0"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00\\ &quot;€&quot;"/></numFmts><cellXfs count="4"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="10"/></cellXfs></styleSheet>'),
      'xl/worksheets/sheet1.xml': strToU8(sheet),
      'xl/worksheets/sheet2.xml': strToU8(big),
    }),
  );
}

async function pptx(): Promise<Buffer> {
  const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const sp = (type: string, ...paras: string[]) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="x"/><p:cNvSpPr/><p:nvPr>${type ? `<p:ph type="${type}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody>${paras.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
  return Buffer.from(
    zipSync({
      'ppt/presentation.xml': strToU8(`<?xml version="1.0"?><p:presentation ${P}><p:sldIdLst><p:sldId id="257" r:id="rId3"/><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`),
      'ppt/_rels/presentation.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="x/slide" Target="slides/slide2.xml"/><Relationship Id="rId3" Type="x/slide" Target="slides/slide1.xml"/></Relationships>'),
      'ppt/slides/slide1.xml': strToU8(`<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree>${sp('ctrTitle', 'Umsatz Q1–Q3')}${sp('subTitle', 'Team-Meeting')}</p:spTree></p:cSld></p:sld>`),
      'ppt/slides/slide2.xml': strToU8(`<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree>${sp('title', 'Das Wichtigste')}${sp('', 'Umsatz +14 %', '&lt;script&gt;x')}<p:pic><p:blipFill><a:blip r:embed="rId5"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`),
      'ppt/slides/_rels/slide2.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="x/image" Target="../media/image1.png"/></Relationships>'),
      'ppt/media/image1.png': new Uint8Array(await png()),
    }),
  );
}

/** Sets the declared unpacked size of every entry in the central directory (a lying archive). */
function lieAboutSizes(zip: Buffer, size: number): Buffer {
  const b = Buffer.from(zip);
  for (let p = 0; p < b.length - 4; p++) if (b.readUInt32LE(p) === 0x02014b50) b.writeUInt32LE(size, p + 24);
  return b;
}

describe('file preview: formats', () => {
  it('knows the formats by name', () => {
    expect(previewFormat('a.xlsx')).toBe('xlsx');
    expect(previewFormat('a.DOCX')).toBe('docx');
    expect(previewFormat('a.ppt')).toBe('legacy');
    expect(previewFormat('a.py')).toBe('code');
    expect(previewFormat('README.md')).toBe('markdown');
    expect(previewFormat('x', 'image/webp', 'image')).toBe('image');
    expect(previewFormat('x.svg')).toBe('code');
    expect(previewFormat('Seite – host', 'text/html', 'text')).toBe('text');
    expect(previewFormat('a.bin')).toBe('other');
  });

  it('turns a docx into clean HTML with its pictures', async () => {
    const pic = await png();
    const drawing = `<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="Bild"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    const link = '<w:p><w:hyperlink r:id="rId7"><w:r><w:t>Böser Link</w:t></w:r></w:hyperlink><w:hyperlink r:id="rId8"><w:r><w:t>Guter Link</w:t></w:r></w:hyperlink></w:p>';
    const buf = await docx(
      para('Umsatzbericht Q1–Q3', true) + para('&lt;script&gt;alert(1)&lt;/script&gt; &amp; mehr') + link + drawing,
      { 'word/media/image1.png': new Uint8Array(pic) },
      '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/><Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/x" TargetMode="External"/><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>',
    );
    const p = (await buildPreview({ data: buf, name: 'Bericht.docx' })) as Extract<AiFilePreview, { kind: 'html' }>;
    expect(p.kind).toBe('html');
    expect(p.html).toContain('<strong>Umsatzbericht Q1–Q3</strong>');
    expect(p.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; mehr');
    expect(p.html).not.toMatch(/<script|javascript:/i);
    expect(p.html).toContain('Böser Link');
    expect(p.html).toContain('<a href="https://example.org/x" target="_blank" rel="noopener noreferrer">Guter Link</a>');
    expect(p.html).toMatch(/<img src="data:image\/webp;base64,[A-Za-z0-9+/=]+"/);
    expect(p.pages).toBe(2);
    expect(p.words).toBeGreaterThan(5);
  });

  it('keeps only allowed elements and attributes (XSS)', () => {
    const { html } = cleanHtml(
      '<p onclick="x()" style="color:red">a<img src=x onerror=alert(1)><img src="data:image/svg+xml;base64,PHN2Zz4="><img src="data:image/png;base64,iVBORw0KGgo=" alt="ok"></p>' +
        '<a href="javascript:alert(1)">j</a><a href=" HTTPS://ok.de/">h</a><a href="#footnote-1">f</a><script>alert(2)</script><style>p{}</style>' +
        '<svg><script>alert(3)</script></svg><iframe src="https://x"></iframe><table><tr><td colspan="999999" rowspan="x">c</td></tr></table>' +
        '<div><span class="x">frei</span></div><math><mi>x</mi></math><template><img src=x onerror=alert(4)></template><!-- c --><ol start="3"><li>l</li></ol>',
    );
    expect(html).not.toMatch(/onclick|onerror|style=|<script|<svg|<iframe|<style|<template|<math|javascript:|svg\+xml|<!--/i);
    expect(html).toContain('<p>a<img src="data:image/png;base64,iVBORw0KGgo=" alt="ok"></p>');
    expect(html).toContain('j<a href="HTTPS://ok.de/" target="_blank" rel="noopener noreferrer">h</a>f');
    expect(html).toContain('<td colspan="1000" rowspan="1">c</td>');
    expect(html).toContain('frei');
    expect(html).toContain('<ol start="3"><li>l</li></ol>');
  });

  it('reads an xlsx: shared strings, number formats, sheets, cut at 2000 × 50', async () => {
    const p = (await buildPreview({ data: xlsx(), name: 'Umsatz.xlsx' })) as Extract<AiFilePreview, { kind: 'table' }>;
    expect(p.kind).toBe('table');
    expect(p.sheets.map((s) => s.name)).toEqual(['Monate', 'Groß']);
    const [a, b] = p.sheets;
    expect(a.rows[0]).toEqual(['Datum', 'Umsatz', 'Jahr', 'Anteil', '']);
    expect(a.rows[1]).toEqual(['05.01.2026', '52.712,50 €', '2026', '36,60 %', '']);
    expect(a.numeric[1]).toEqual([1, 2, 3]);
    expect(a.rows[2]).toEqual(['', '', '', '', '']);
    expect(a.rows[3]).toEqual(['WAHR', '<b>x</b>', '', '', '#DIV/0!']);
    expect(a.truncated).toBe(false);
    expect(b.rows.length).toBe(2000);
    expect(b.rows[0].length).toBe(50);
    expect(b.totalRows).toBe(2100);
    expect(b.cols).toBe(78);
    expect(b.truncated).toBe(true);
  });

  it('formats numbers and dates like Excel (de-DE)', () => {
    expect(formatNumber(1234.5, parseNumFmt(4, undefined))).toBe('1.234,50');
    expect(formatNumber(0.5, parseNumFmt(9, undefined))).toBe('50 %');
    expect(formatNumber(0.1 + 0.2, parseNumFmt(0, undefined))).toBe('0,3');
    expect(formatNumber(45000.75, parseNumFmt(22, undefined))).toBe('15.03.2023 18:00');
    expect(formatNumber(0.5, parseNumFmt(165, 'hh:mm'))).toBe('12:00');
    expect(formatNumber(45000, parseNumFmt(166, 'dd/mm/yyyy;@'))).toBe('15.03.2023');
    expect(formatNumber(3, parseNumFmt(167, '[Red]0.0'))).toBe('3,0');
    expect(excelDate(1, { type: 'date', decimals: 0, grouping: false, date: true })).toBe('01.01.1900');
    expect(excelDate(0, { type: 'date', decimals: 0, grouping: false, date: true }, true)).toBe('01.01.1904');
  });

  it('reads a pptx: slides in deck order, title layout, texts and pictures', async () => {
    const p = (await buildPreview({ data: await pptx(), name: 'Präsentation.pptx' })) as Extract<AiFilePreview, { kind: 'slides' }>;
    expect(p.kind).toBe('slides');
    expect(p.total).toBe(2);
    expect(p.slides[0]).toMatchObject({ n: 1, title: 'Umsatz Q1–Q3', texts: ['Team-Meeting'], layout: 'title', images: [] });
    expect(p.slides[1]).toMatchObject({ n: 2, title: 'Das Wichtigste', texts: ['Umsatz +14 %', '<script>x'], layout: 'content' });
    expect(p.slides[1].images[0]).toMatch(/^data:image\/webp;base64,/);
    expect(readSlide('<p:sld><a:p><a:r><a:t>frei</a:t></a:r></a:p></p:sld>').texts).toEqual(['frei']);
  });

  it('reads csv and tsv: delimiter, quotes, numbers, cut rows', () => {
    expect(detectDelimiter('a;b;c\n1;2;3\n"x;y";4;5')).toBe(';');
    expect(detectDelimiter('a,b\n1,2')).toBe(',');
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t');
    const p = csvPreview(Buffer.from('﻿name;preis;text\nKaffee;14,90;"mit ""Bohnen""; und\nZeilen"\nTee;4,20;x\n'), 'daten.csv') as Extract<AiFilePreview, { kind: 'table' }>;
    expect(p.delimiter).toBe(';');
    expect(p.sheets[0].rows).toEqual([
      ['name', 'preis', 'text'],
      ['Kaffee', '14,90', 'mit "Bohnen"; und\nZeilen'],
      ['Tee', '4,20', 'x'],
    ]);
    expect(p.sheets[0].numeric[1]).toEqual([1]);
    const many = csvPreview(Buffer.from(Array.from({ length: 2500 }, (_, i) => `${i},x`).join('\n')), 'v.csv') as Extract<AiFilePreview, { kind: 'table' }>;
    expect(many.sheets[0].rows.length).toBe(2000);
    expect(many.sheets[0].totalRows).toBe(2500);
    expect(many.sheets[0].truncated).toBe(true);
    // Windows-1252 (an Excel export): umlauts survive.
    const latin = csvPreview(Buffer.from([0x4b, 0xe4, 0x73, 0x65, 0x3b, 0x31, 0x0a, 0x42, 0xfc, 0x72, 0x6f, 0x3b, 0x32, 0x0a, 0xd6, 0x6c, 0x3b, 0x33, 0x0a, 0xdf, 0x3b, 0x34]), 'w.csv') as Extract<AiFilePreview, { kind: 'table' }>;
    expect(latin.sheets[0].rows[0][0]).toBe('Käse');
  });

  it('shows text and code with a language, cut at the limit; old formats and binaries have none', async () => {
    expect(await buildPreview({ data: Buffer.from('print(1)\n'), name: 'analyse.py' })).toEqual({ kind: 'text', text: 'print(1)\n', lang: 'python', truncated: false });
    expect(await buildPreview({ data: Buffer.from('# Titel'), name: 'a.md' })).toMatchObject({ kind: 'text', lang: 'markdown', markdown: true });
    const big = (await buildPreview({ data: Buffer.alloc(PREVIEW_LIMITS.textBytes + 10, 'ä'), name: 'x.txt' })) as Extract<AiFilePreview, { kind: 'text' }>;
    expect(big.truncated).toBe(true);
    expect(big.text).not.toMatch(/�/);
    expect(await buildPreview({ data: Buffer.from('xx'), name: 'Angebot.doc' })).toEqual({ kind: 'none', reason: 'legacy' });
    expect(await buildPreview({ data: Buffer.from([1, 0, 2, 0, 3]), name: 'blob.bin' })).toEqual({ kind: 'none', reason: 'unsupported' });
    expect(await buildPreview({ data: Buffer.from('%PDF-1.7 …'), name: 'x.pdf' })).toEqual({ kind: 'pdf' });
    expect(await buildPreview({ data: Buffer.from('kein zip'), name: 'x.xlsx' })).toEqual({ kind: 'none', reason: 'error' });
  });
});

describe('file preview: limits (S-89)', () => {
  it('refuses files above the size limit before reading them', async () => {
    expect(await buildPreview({ data: Buffer.alloc(PREVIEW_LIMITS.officeBytes + 1), name: 'gross.docx' })).toEqual({ kind: 'none', reason: 'too-large' });
  });

  it('checks the central directory before unpacking: too many entries, too large in sum, lying sizes', async () => {
    const many: Zippable = {};
    for (let i = 0; i < 5001; i++) many[`f${i}.xml`] = strToU8('x');
    expect(await buildPreview({ data: Buffer.from(zipSync(many, { level: 0 })), name: 'viele.xlsx' })).toEqual({ kind: 'none', reason: 'too-large' });
    // Declared 100 MB per entry, three entries: refused from the directory alone.
    const declared = lieAboutSizes(await docx(para('x')), 100 * 1024 * 1024);
    expect(await buildPreview({ data: declared, name: 'bombe.docx' })).toEqual({ kind: 'none', reason: 'too-large' });
    // Declared small, unpacks to 5 MB: stops at the declared size.
    const bomb = Buffer.from(zipSync({ 'xl/workbook.xml': new Uint8Array(5 * 1024 * 1024) }, { level: 9 }));
    expect(bomb.length).toBeLessThan(100_000);
    const lying = lieAboutSizes(bomb, 100);
    expect(() => new ZipReader(lying).read('xl/workbook.xml')).toThrow();
    expect(await buildPreview({ data: lying, name: 'bombe.xlsx' })).toEqual({ kind: 'none', reason: 'too-large' });
    expect(await buildPreview({ data: lieAboutSizes(await docx(para('x')), 10), name: 'luege.docx' })).toEqual({ kind: 'none', reason: 'too-large' });
  });

  it('gives up after the time limit', async () => {
    expect(await buildPreview({ data: xlsx(), name: 'Umsatz.xlsx' }, 0)).toEqual({ kind: 'none', reason: 'timeout' });
  });

  it('reads no entities beyond the five of XML (no DTD, no external entities)', () => {
    const texts: string[] = [];
    scanXml('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;&amp;&#65;&#x42;</a>', { text: (t) => texts.push(t) });
    expect(texts.join('')).toBe('&e;&AB');
  });
});

describe('file preview: routes', () => {
  let srv: TestServer;
  let alice: Client;
  let bob: Client;
  let chatId: string;
  const dir = () => path.join(srv.dataDir, 'ai-files');
  /** A file of a tool in alice's chat (like saveToolFiles stores it). */
  const store = (userId: string, name: string, data: Buffer, chat: string | null = chatId) => {
    const id = `t${Math.random().toString(36).slice(2, 12)}`;
    fs.mkdirSync(dir(), { recursive: true });
    fs.writeFileSync(path.join(dir(), id), data);
    srv.services.db.run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, ?, ?, 'application/octet-stream', ?, 'file', NULL, ?)", id, userId, chat, name, data.length, Date.now());
    return id;
  };

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    const admin = await setupAdmin(srv);
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
    alice = await createUser(admin, srv, 'alice', { capabilities: ['ai.use'] });
    bob = await createUser(admin, srv, 'bob', { capabilities: ['ai.use'] });
    chatId = (await alice.post('/ai/chats', {})).body.chat.id;
  });
  afterAll(async () => srv?.close());

  const userId = async (c: Client) => (await c.get('/auth/me')).body.user.id as string;

  it('previews a file of the owner and caches it next to the file until it is deleted', async () => {
    const id = store(await userId(alice), 'Umsatz.xlsx', xlsx());
    const r = await alice.get(`/ai/files/${id}/preview`);
    expect(r.status).toBe(200);
    expect(r.body.preview.kind).toBe('table');
    expect(r.headers.get('cache-control')).toContain('no-store');
    expect(fs.existsSync(path.join(dir(), `${id}.preview.json`))).toBe(true);
    // Served from the cache (the bytes are gone, the preview stays).
    fs.writeFileSync(path.join(dir(), id), 'anders');
    expect((await alice.get(`/ai/files/${id}/preview`)).body.preview.kind).toBe('table');
    expect((await alice.del(`/ai/chats/${chatId}/files/${id}`)).status).toBe(200);
    expect(fs.existsSync(path.join(dir(), `${id}.preview.json`))).toBe(false);
  });

  it("answers 404 for someone else's file or chat", async () => {
    const id = store(await userId(alice), 'Bericht.docx', await docx(para('geheim')));
    expect((await bob.get(`/ai/files/${id}/preview`)).status).toBe(404);
    expect(fs.existsSync(path.join(dir(), `${id}.preview.json`))).toBe(false);
    new ChatWorkspaces(path.join(srv.dataDir, 'ai-work')).replace(chatId, [{ path: 'out/daten.csv', data: Buffer.from('a;b\n1;2\n') }]);
    expect((await bob.get(`/ai/chats/${chatId}/workspace/preview?path=out%2Fdaten.csv`)).status).toBe(404);
    const ok = await alice.get(`/ai/chats/${chatId}/workspace/preview?path=out%2Fdaten.csv`);
    expect(ok.status).toBe(200);
    expect(ok.body.preview).toMatchObject({ kind: 'table', delimiter: ';' });
    expect((await alice.get(`/ai/chats/${chatId}/workspace/preview?path=..%2F..%2Fetc%2Fpasswd`)).status).toBe(404);
  });

  it('previews uploaded text and PDFs (the original bytes)', async () => {
    const up = (await alice.req('POST', '/ai/files?name=notiz.md', Buffer.from('# Hallo\n\nWelt'))).body.file;
    expect((await alice.get(`/ai/files/${up.id}/preview`)).body.preview).toMatchObject({ kind: 'text', markdown: true, text: '# Hallo\n\nWelt' });
  });
});
