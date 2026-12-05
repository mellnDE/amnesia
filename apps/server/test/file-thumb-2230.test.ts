import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildPreview } from '../src/services/ai/file-preview.js';
import { htmlBlocks, pdfSvg, previewSvg, svgToWebp, thumbable, wrap } from '../src/services/ai/file-thumb.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.23 (Nachrüstung): thumbnails of library files – a page in miniature as WebP, cached, owner only (S-89/S-90). */

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const para = (text: string, style = '') => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

function docx(body: string): Buffer {
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
      '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body>${body}</w:body></w:document>`),
    }),
  );
}

function xlsx(): Buffer {
  const rows = Array.from({ length: 30 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}" t="inlineStr"><is><t>Monat ${i + 1}</t></is></c><c r="B${i + 2}"><v>${1000 + i * 37}</v></c><c r="C${i + 2}"><v>${i}</v></c></row>`).join('');
  const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Monat</t></is></c><c r="B1" t="inlineStr"><is><t>Umsatz</t></is></c><c r="C1" t="inlineStr"><is><t>Anteil</t></is></c></row>${rows}</sheetData></worksheet>`;
  return Buffer.from(
    zipSync({
      'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Monate" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/worksheets/sheet1.xml': strToU8(sheet),
    }),
  );
}

async function pptx(): Promise<Buffer> {
  const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const sp = (type: string, ...paras: string[]) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="x"/><p:cNvSpPr/><p:nvPr>${type ? `<p:ph type="${type}"/>` : ''}</p:nvPr></p:nvSpPr><p:txBody>${paras.map((t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`).join('')}</p:txBody></p:sp>`;
  const png = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#3366cc' } }).png().toBuffer();
  return Buffer.from(
    zipSync({
      'ppt/presentation.xml': strToU8(`<?xml version="1.0"?><p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst></p:presentation>`),
      'ppt/_rels/presentation.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="x/slide" Target="slides/slide1.xml"/></Relationships>'),
      'ppt/slides/slide1.xml': strToU8(`<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree>${sp('title', 'Das Wichtigste')}${sp('', 'Umsatz +14 %', '&lt;image href="file:///etc/passwd"/&gt;')}<p:pic><p:blipFill><a:blip r:embed="rId5"/></p:blipFill></p:pic></p:spTree></p:cSld></p:sld>`),
      'ppt/slides/_rels/slide1.xml.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="x/image" Target="../media/image1.png"/></Relationships>'),
      'ppt/media/image1.png': new Uint8Array(png),
    }),
  );
}

/** A small valid PDF with text on its first page (offsets of the xref table computed). */
export function pdf(lines: string[]): Buffer {
  const stream = `BT /F1 18 Tf 72 760 Td (${lines[0]}) Tj ET\n${lines
    .slice(1)
    .map((l, i) => `BT /F1 11 Tf 72 ${720 - i * 16} Td (${l}) Tj ET`)
    .join('\n')}`;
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

const size = async (webp: Buffer) => {
  const m = await sharp(webp).metadata();
  return { format: m.format, width: m.width, height: m.height };
};

/** Mean brightness of a picture (a page with text is not all white, nor all dark). */
const meanOf = async (webp: Buffer) => (await sharp(webp).stats()).channels[0].mean;

describe('file thumbnails: drawing', () => {
  it('knows which files get one', () => {
    expect(thumbable('a.docx')).toBe(true);
    expect(thumbable('a.xlsx')).toBe(true);
    expect(thumbable('a.pptx')).toBe(true);
    expect(thumbable('a.pdf', 'application/pdf', 'text')).toBe(true);
    expect(thumbable('a.csv')).toBe(true);
    expect(thumbable('a.py')).toBe(true);
    expect(thumbable('a.md')).toBe(true);
    expect(thumbable('a.png', 'image/webp', 'image')).toBe(false);
    expect(thumbable('a.zip')).toBe(false);
    expect(thumbable('a.doc')).toBe(false);
  });

  it('wraps words and reads the blocks of a Word page', () => {
    expect(wrap('eins zwei drei vier', 9, 5)).toEqual(['eins zwei', 'drei vier']);
    expect(wrap('a b c d e f', 1, 2)).toEqual(['a', 'b']);
    const blocks = htmlBlocks('<h1>Titel &amp; mehr</h1><p>Text <b>fett</b></p><ul><li><p>Punkt</p></li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>');
    expect(blocks).toEqual([
      { kind: 'h', level: 1, text: 'Titel & mehr' },
      { kind: 'p', text: 'Text fett' },
      { kind: 'li', text: 'Punkt' },
      { kind: 'row', cells: ['A', 'B'], head: true },
      { kind: 'row', cells: ['1', '2'], head: false },
    ]);
  });

  it('draws Word, Excel, PowerPoint, csv, Markdown and code as a WebP 320 px wide', async () => {
    const files: [string, Buffer][] = [
      ['Bericht.docx', docx(para('Quartalsbericht', 'Heading1') + Array.from({ length: 12 }, (_, i) => para(`Absatz ${i}: Der Umsatz stieg im dritten Quartal deutlich, getragen vom neuen Shop.`)).join(''))],
      ['Umsatz.xlsx', xlsx()],
      ['Folien.pptx', await pptx()],
      ['daten.csv', Buffer.from('Name;Wert\nA;1\nB;2\n')],
      ['notiz.md', Buffer.from('# Überschrift\n\n- Punkt eins\n- Punkt zwei\n\nText mit **fett**.')],
      ['skript.py', Buffer.from('import os\n\ndef main():\n    print("hallo")\n')],
    ];
    const out = process.env.THUMB_OUT;
    for (const [name, data] of files) {
      const svg = await previewSvg(await buildPreview({ data, name }));
      expect(svg, name).toBeTruthy();
      const webp = await svgToWebp(svg!);
      const s = await size(webp);
      expect(s.format, name).toBe('webp');
      expect(s.width, name).toBe(320);
      expect(s.height, name).toBe(name.endsWith('.pptx') ? 240 : 452);
      const mean = await meanOf(webp);
      expect(mean, name).toBeGreaterThan(120);
      expect(mean, name).toBeLessThan(254.9);
      if (out) fs.writeFileSync(path.join(out, `${name}.webp`), webp);
    }
  }, 30_000);

  it('escapes every text (no element or reference from a file gets into the SVG)', async () => {
    const svg = await previewSvg(await buildPreview({ data: await pptx(), name: 'x.pptx' }));
    expect(svg).toContain('&lt;image href=&quot;file:///etc/passwd&quot;/&gt;');
    expect(svg).not.toContain('file:///etc/passwd"');
    // The only picture is a re-encoded PNG.
    expect([...svg!.matchAll(/href="([^"]{0,30})/g)].map((m) => m[1].slice(0, 22))).toEqual(['data:image/png;base64,', 'data:image/png;base64,']);
    const md = await previewSvg({ kind: 'text', text: '<svg onload="x"><image href="/etc/passwd"/> \u0001\ud800', lang: '', truncated: false });
    expect(md).not.toMatch(/<svg onload|<image href="\/etc/);
    expect(() => svgToWebp(md!)).not.toThrow();
    await svgToWebp(md!);
  });

  it('draws the text of a PDF’s first page at its places (no canvas)', async () => {
    const svg = await pdfSvg(pdf(['Mietvertrag', 'Zwischen Vermieter und Mieter', 'wird folgender Vertrag geschlossen']), Date.now() + 10_000);
    expect(svg).toContain('Mietvertrag');
    expect(svg).toContain('font-weight="bold"');
    const webp = await svgToWebp(svg!);
    expect(await size(webp)).toEqual({ format: 'webp', width: 320, height: 452 });
    if (process.env.THUMB_OUT) fs.writeFileSync(path.join(process.env.THUMB_OUT, 'vertrag.pdf.webp'), webp);
    // No text on the page: no thumbnail (the type icon stays).
    expect(await pdfSvg(pdf(['']), Date.now() + 10_000)).toBeNull();
  });
});

describe('file thumbnails: route', () => {
  let srv: TestServer;
  let alice: Client;
  let bob: Client;
  const dir = () => path.join(srv.dataDir, 'ai-files');

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    const admin = await setupAdmin(srv);
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
    alice = await createUser(admin, srv, 'alice', { capabilities: ['ai.use'] });
    bob = await createUser(admin, srv, 'bob', { capabilities: ['ai.use'] });
  });
  afterAll(async () => srv?.close());

  const upload = async (name: string, data: Buffer, c = alice) => (await c.req('POST', `/ai/library/files?name=${encodeURIComponent(name)}`, data)).body.file as { id: string };

  it('makes a thumbnail for the owner once, caches it next to the file and deletes it with the file', async () => {
    const f = await upload('notiz.md', Buffer.from('# Hallo\n\nWelt'));
    const r = await alice.req('GET', `/ai/files/${f.id}/thumb`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
    expect(r.headers.get('cache-control')).toBe('private, no-cache'); // 2.24 (F1-17): revalidated with an ETag
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
    const cache = path.join(dir(), `${f.id}.thumb.webp`);
    expect(fs.statSync(cache).size).toBeGreaterThan(100);
    // Served from the cache.
    fs.writeFileSync(cache, Buffer.from('cached'));
    expect(Buffer.from(await (await fetch(`${srv.url}/api/v1/ai/files/${f.id}/thumb`, { headers: { Authorization: `Bearer ${alice.token}` } })).arrayBuffer()).toString()).toBe('cached');
    // Counted in the library's space.
    expect((await alice.get('/ai/library/usage')).body.usage.bytes).toBeGreaterThan(6);
    expect((await alice.req('DELETE', '/ai/library', { ids: [f.id] })).status).toBe(200);
    expect(fs.existsSync(cache)).toBe(false);
  });

  it("answers 404 for someone else's file and makes nothing for it", async () => {
    const f = await upload('geheim.csv', Buffer.from('a;b\n1;2\n'));
    expect((await bob.req('GET', `/ai/files/${f.id}/thumb`)).status).toBe(404);
    expect(fs.existsSync(path.join(dir(), `${f.id}.thumb.webp`))).toBe(false);
    expect((await alice.req('GET', `/ai/files/${f.id}/thumb`)).status).toBe(200);
  });

  it('answers 404 for pictures and files without a thumbnail (remembered as an empty file)', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0a0' } }).png().toBuffer();
    const pic = await upload('bild.png', png);
    expect((await alice.req('GET', `/ai/files/${pic.id}/thumb`)).status).toBe(404);
    expect(fs.existsSync(path.join(dir(), `${pic.id}.thumb.webp`))).toBe(false);
    const broken = await upload('kaputt.docx', Buffer.from('PK\u0003\u0004 nicht wirklich'));
    expect((await alice.req('GET', `/ai/files/${broken.id}/thumb`)).status).toBe(404);
    expect(fs.statSync(path.join(dir(), `${broken.id}.thumb.webp`)).size).toBe(0);
    expect((await alice.req('GET', `/ai/files/${broken.id}/thumb`)).status).toBe(404);
  });

  it('makes thumbnails of uploaded PDFs from their original bytes', async () => {
    const f = await upload('vertrag.pdf', pdf(['Mietvertrag', 'Seite eins']));
    const r = await alice.req('GET', `/ai/files/${f.id}/thumb`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
  });

  it('makes a PDF thumbnail after its preview was opened (cached preview kind "pdf" carries no text)', async () => {
    const f = await upload('rechnung.pdf', pdf(['Rechnung', 'Betrag 42']));
    expect((await alice.req('GET', `/ai/files/${f.id}/preview`)).status).toBe(200);
    const r = await alice.req('GET', `/ai/files/${f.id}/thumb`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/webp');
  });

  it('renaming drops the cached thumbnail (its format follows the extension)', async () => {
    const f = await upload('liste.csv', Buffer.from('a;b\n1;2\n'));
    expect((await alice.req('GET', `/ai/files/${f.id}/thumb`)).status).toBe(200);
    expect((await alice.patch(`/ai/library/${f.id}`, { name: 'liste.txt' })).status).toBe(200);
    expect(fs.existsSync(path.join(dir(), `${f.id}.thumb.webp`))).toBe(false);
  });
});
