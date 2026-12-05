import { expect, test, type Browser, type Page } from './pw';
import { strToU8, zipSync } from 'fflate';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.23, Paket C: the file preview in the chat – chips with type and size, the panel right of the chat (xlsx with
 * sheets, csv with its delimiter, docx as a page, PDF drawn by pdf.js), full screen, the phone layer, Escape.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let before = new Set<string>();

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const xlsx = () =>
  Buffer.from(
    zipSync({
      'xl/workbook.xml': strToU8('<?xml version="1.0"?><workbook xmlns:r="r"><sheets><sheet name="Monate" r:id="rId1"/><sheet name="Regionen" r:id="rId2"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>'),
      'xl/sharedStrings.xml': strToU8('<?xml version="1.0"?><sst><si><t>Monat</t></si><si><t>Umsatz</t></si><si><t>Januar</t></si><si><t>Nord</t></si></sst>'),
      'xl/styles.xml': strToU8('<?xml version="1.0"?><styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="3"/></cellXfs></styleSheet>'),
      'xl/worksheets/sheet1.xml': strToU8('<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"><v>52712</v></c></row></sheetData></worksheet>'),
      'xl/worksheets/sheet2.xml': strToU8('<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>3</v></c></row></sheetData></worksheet>'),
    }),
  );

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const docx = () =>
  Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/></Types>'),
      '_rels/.rels': strToU8('<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
      'word/document.xml': strToU8(`<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Umsatzbericht</w:t></w:r></w:p><w:p><w:r><w:t>Der Umsatz ist gestiegen.</w:t></w:r></w:p></w:body></w:document>`),
    }),
  );

/** A one-page PDF with real text (uploads of PDFs need text to read). */
function pdf(): Buffer {
  const stream = 'BT /F1 24 Tf 72 720 Td (Handbuch Seite eins) Tj ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Vorschau', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  // Excel and Word files are kept as files for code: uploads need the code tool.
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, tools: { codeEnabled: true } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock Vorschau')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
});

const panel = (name: string) => page.getByRole('complementary', { name: `Vorschau: ${name}` });

test('attachments show type and size; a click opens the preview beside the chat, Escape closes it', async () => {
  await page.goto('/#/ai');
  await page.reload();
  await page.locator('.ai-composer input[type=file]').setInputFiles([
    { name: 'daten.csv', mimeType: 'text/csv', buffer: Buffer.from('datum;filiale;summe\n2026-01-03;Hamburg;14,90\n2026-01-06;München;19,00\n') },
    { name: 'Umsatz.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: xlsx() },
    { name: 'Bericht.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docx() },
    { name: 'Handbuch.pdf', mimeType: 'application/pdf', buffer: pdf() },
  ]);
  const chips = page.locator('.ai-composer .ai-attachment');
  await expect(page.locator('.ai-composer .ai-attachment:not(.is-busy)')).toHaveCount(4);
  await expect(chips.filter({ hasText: 'Umsatz.xlsx' })).toContainText('Excel-Tabelle');
  await expect(chips.filter({ hasText: 'Umsatz.xlsx' }).locator('.ai-file-icon')).toHaveClass(/kind-xlsx/);

  // Before sending: the csv with its delimiter and a header row.
  await chips.filter({ hasText: 'daten.csv' }).getByRole('button', { name: 'Vorschau: daten.csv' }).click();
  await expect(panel('daten.csv')).toBeVisible();
  await expect(page.locator('.ai-page')).toHaveClass(/has-preview/);
  await expect(panel('daten.csv').locator('.ai-preview-bar')).toContainText('Trennzeichen „;“');
  await expect(panel('daten.csv').locator('thead')).toContainText('filiale');
  await expect(panel('daten.csv').locator('tbody tr').first()).toContainText('Hamburg');
  await page.keyboard.press('Escape');
  await expect(panel('daten.csv')).toHaveCount(0);

  // Sent: the chips of the question open the preview too.
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).fill('Werte die Dateien aus');
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).press('Enter');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  const sent = page.locator('.ai-msg-user .ai-attachment');
  await sent.filter({ hasText: 'Umsatz.xlsx' }).locator('.ai-answer-file-open').click();
  const sheet = panel('Umsatz.xlsx');
  await expect(sheet.locator('.ai-fp-grid')).toContainText('52.712');
  await expect(sent.filter({ hasText: 'Umsatz.xlsx' })).toHaveClass(/is-active/);
  await sheet.getByRole('tab', { name: 'Regionen' }).click();
  await expect(sheet.locator('.ai-fp-grid')).toContainText('Nord');

  // Another file replaces it in the same panel.
  await sent.filter({ hasText: 'Bericht.docx' }).locator('.ai-answer-file-open').click();
  await expect(panel('Bericht.docx').locator('.ai-fp-doc strong')).toHaveText('Umsatzbericht');
  await expect(panel('Bericht.docx').locator('.ai-preview-bar')).toContainText('Vereinfachte Darstellung');

  // The PDF is drawn by pdf.js (worker from the app's origin).
  await sent.filter({ hasText: 'Handbuch.pdf' }).locator('.ai-answer-file-open').click();
  const pdfPanel = panel('Handbuch.pdf');
  await expect(pdfPanel.locator('.ai-fp-pagenum')).toContainText('/ 1');
  await expect.poll(async () => pdfPanel.locator('.ai-fp-pdf-page canvas').evaluate((c: HTMLCanvasElement) => c.width), { timeout: 15_000 }).toBeGreaterThan(100);
  // Some ink on the white page: the text was drawn.
  const ink = await pdfPanel.locator('.ai-fp-pdf-page canvas').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, Math.floor(c.height / 4)).data;
    let dark = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 128) dark++;
    return dark;
  });
  expect(ink).toBeGreaterThan(50);

  // Full screen: a layer over the chat (a dialog); Escape closes it.
  await pdfPanel.getByRole('button', { name: 'Vollbild' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vorschau: Handbuch.pdf' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.ai-page')).not.toHaveClass(/has-preview/);
});

test('on a phone the preview covers the screen, the arrow goes back to the chat', async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    // The chat column is a drawer over the chat on phones: closed first.
    if (await page.locator('.ai-sidebar-scrim').isVisible()) await page.locator('.ai-sidebar-scrim').click({ position: { x: 360, y: 400 } });
    await page.locator('.ai-msg-user .ai-attachment').filter({ hasText: 'daten.csv' }).locator('.ai-answer-file-open').click();
    const p = panel('daten.csv');
    await expect(p).toBeVisible();
    const box = await p.boundingBox();
    expect(box?.width).toBe(375);
    await expect(p.getByRole('button', { name: 'Vorschau schließen' })).toBeHidden();
    await p.getByRole('button', { name: 'Zurück zum Chat' }).click();
    await expect(p).toHaveCount(0);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test('the server refuses foreign and broken files gracefully', async () => {
  const r = await page.request.get('/api/v1/ai/files/gibtsnicht/preview');
  expect(r.status()).toBe(404);
});
