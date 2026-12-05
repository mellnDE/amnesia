import zlib from 'node:zlib';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.2, wave 4 – tester C (links and Markdown edge cases): Q-132 new links to names with `#`, `[`, `]`; Q-133
 * relative wikilinks follow a moved note; Q-138 tables keep their cells when a target gets such a name; Q-139/Q-140
 * a link text over a line break and reference links; Q-141 an empty frontmatter block; Q-142/Q-149 sections with
 * setext headings and a rule after a table; Q-148/Q-157/Q-158 long runs of spaces (server and editor stay fast);
 * Q-156 notes with CRLF line endings.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let page: Page;
let vault = '';
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}
/** A plain RGB PNG of w×h. */
function png(w: number, h: number, rgb: [number, number, number]): Buffer {
  const rows: Buffer[] = [];
  for (let y = 0; y < h; y++) {
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) row.set(rgb, 1 + x * 3);
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const PNG_B64 = png(160, 100, [60, 140, 220]).toString('base64');

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'de-DE' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const p = await ctx.newPage();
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

const enc = encodeURIComponent;
const note = (path: string, content: string) => api.post(`/vaults/${vault}/files`, { path, type: 'file', content });
const write = (path: string, content: string) => api.put(`/vaults/${vault}/content?path=${enc(path)}`, { content });
const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${enc(path)}`)).content as string;
const tree = async () => ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path);
const move = (from: string, to: string) => api.patch(`/vaults/${vault}/files`, { from, to });
const backlinks = async (path: string) =>
  ((await api.get(`/vaults/${vault}/links?path=${enc(path)}`)).backlinks as { path: string; count: number }[]).map((b) => `${b.path}:${b.count}`);
const upload = (path: string) =>
  page.request.put(`/api/v1/vaults/${vault}/raw?path=${enc(path)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(PNG_B64, 'base64') });
async function setFiles(patch: Record<string, unknown>) {
  const s = (await api.get(`/vaults/${vault}/settings`)).settings;
  Object.assign(s.files, patch);
  expect((await api.put(`/vaults/${vault}/settings`, s)).status()).toBe(200);
}
const row = (p: Page, path: string) => p.locator(`.tree-item[data-path="${path}"]`);
const menu = (p: Page) => p.locator('.context-menu');
const menuItem = (p: Page, name: string) => menu(p).getByRole('menuitem', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*›?$`) });
const clipboard = (p: Page) => p.evaluate(() => navigator.clipboard.readText());
const hashPath = (p: Page) => decodeURIComponent(new URL(p.url()).hash);
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? '') as string;
  });
/** Puts the cursor at `pos` (-1: the end) and focuses the editor. */
const cursor = (p: Page, pos: number) =>
  p.evaluate((pos) => {
    const el = document.querySelector('.cm-content') as any;
    const v = (el.cmTile ?? el.cmView).view;
    v.dispatch({ selection: { anchor: pos < 0 ? v.state.doc.length : pos } });
    v.focus();
  }, pos);

async function openNote(p: Page, path: string) {
  await p.goto(`/#/vault/${vault}/${enc(path)}`);
  await expect(p.locator('.cm-content').or(p.locator('.markdown-body:not(.cm-note-embed)'))).toBeVisible();
  // goto to another address of the same page returns at once: the reading view seen may still be the note before,
  // whose "Bearbeiten" goes away with it (2.25.1, serial full run). Tried again until the editor shows.
  await expect(async () => {
    if (await p.locator('.markdown-body:not(.cm-note-embed)').isVisible()) await p.getByRole('button', { name: 'Bearbeiten' }).click({ timeout: 1000 });
    await expect(p.locator('.cm-content')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(p.locator('.cm-content')).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe('');
}
async function readingView(p: Page) {
  if (await p.locator('.cm-content').isVisible()) await p.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(p.locator('.markdown-body:not(.cm-note-embed)')).toBeVisible();
}
async function palette(p: Page, command: string, option?: RegExp) {
  await p.locator('body').press(`${mod}+p`);
  await p.getByLabel('Befehl suchen').fill(command);
  await p.getByRole('option', { name: new RegExp(command) }).first().click();
  if (option) await p.getByRole('option', { name: option }).first().click();
}
async function expand(p: Page, folder: string) {
  await expect(row(p, folder)).toBeVisible();
  if ((await row(p, folder).getAttribute('aria-expanded')) !== 'true') await row(p, folder).click();
  await expect(row(p, folder)).toHaveAttribute('aria-expanded', 'true');
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post('/vaults', { name: 'Paket 2182 W4C' })).vault.id;
  for (const f of ['L', 'R1', 'R1/Sub', 'R1/Neu', 'T', 'M', 'F', 'E', 'S', 'Vorlagen']) await api.post(`/vaults/${vault}/files`, { path: f, type: 'folder' });
  const notes: Record<string, string> = {
    'L/C# Grundlagen.md': '# C# Grundlagen\n\nInhalt\n',
    'L/Einfuegen.md': 'Start\n\nEnde\n',
    'L/Vervollst.md': 'Hier: \n',
    'R1/Ziel.md': '# Ziel\n',
    'R1/Sub/Bild.md': 'b\n',
    'R1/Sub/Quelle.md': 'Wiki: [[./Bild]] und [[../Ziel]] und [[../Ziel#Ziel|Alias]]\nMd: [z](../Ziel.md) [b](./Bild.md)\n',
    'T/Ziel.md': '# Ziel\n\n## Teil\n\ntext\n',
    'T/Tabelle.md':
      '| Bild | Link |\n|---|---|\n| ![[Bild.png\\|300]] | x |\n| [[Ziel#Teil\\|Alias]] | y |\n\nohne | führend\n--- | ---\n![[Bild.png\\|300]] | [[Ziel#Teil\\|Alias]]\n',
    'M/Ziel.md': '# Ziel\n',
    'M/Ref.md': '# Ref\n',
    'M/Quelle.md': 'Ein [Text über\nzwei Zeilen](Ziel.md "Titel mit \\" drin") Ende.\n\nNoch [x][r] und [Ref][] hier.\n\n[r]: Ref.md\n[ref]: <Ref.md> "T"\n',
    'M/FM.md': '---\ntitle: x\ncode: |\n  ```\n  [y]: Ref.md\n  ```\n---\n[d]: Ziel.md\nText [link][d]\n\n[^1]: siehe #wichtig\n\nFuß[^1]\n',
    'Vorlagen/MitFM.md': '---\ntags:\n  - vorlage\nstatus: neu\n---\n## Aus Vorlage\n',
    'F/Leer.md': '---\n---\n# Titel\n\nEins zwei drei.\n\n## Abschnitt\n\nvier\n',
    'E/Setext.md': 'Vorwort\n\nTitel Eins\n==========\nInhalt eins\n\nZweiter Teil\n------------\nInhalt zwei\n\nEnde\n===\nSchluss\n',
    'E/Zahlen.md': '# Start\n\n## Zahlen\n\n| a | b |\n|---|---|\n| 1 | 2 |\n---\nText nach Linie\n\n- Liste\n  weiter\n---\nNoch dabei\n\n## Andere\n\nnicht dabei\n',
    'E/Einbetten.md': 'A\n\n![[Setext#Titel Eins]]\n\nB\n\n![[Zahlen#Zahlen]]\n\nC\n\n![[CRLFZiel#yaml kommentar]]\n\nD\n\n![[CRLFZiel#Echt]]\n',
  };
  for (const [path, content] of Object.entries(notes)) await note(path, content);
  expect((await upload('T/Bild.png')).status()).toBe(200);
  // CRLF files are written as they are (PUT keeps the text).
  expect((await write('E/CRLFZiel.md', '---\r\ntitle: x\r\n# yaml kommentar\r\n---\r\n# Echt\r\nInhalt echt\r\n')).status()).toBe(200);
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

/* ---------------- Q-132 ---------------- */

test('Q-132: pasted and dropped pictures named "Foto [1].png"/"Rechnung #12.png" show; [[ completion, a click and "Interner Link" for "C# Grundlagen"', async () => {
  await openNote(page, 'L/Einfuegen.md');
  await cursor(page, 5);
  const pasted = await page.evaluate((b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'Foto [1].png', { type: 'image/png' }));
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    document.querySelector('.cm-content')!.dispatchEvent(ev);
    return ev.defaultPrevented;
  }, PNG_B64);
  expect(pasted).toBe(true);
  await expect.poll(() => doc(page)).toContain('Start ![](Foto%20%5B1%5D.png)');
  await page.evaluate(async (b64) => {
    const el = document.querySelector('.cm-content') as any;
    const v = (el.cmTile ?? el.cmView).view;
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
    const c = v.coordsAtPos(v.state.doc.toString().indexOf('Ende') + 2);
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], 'Rechnung #12.png', { type: 'image/png' }));
    for (const type of ['dragenter', 'dragover', 'drop']) v.contentDOM.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: c.left + 1, clientY: (c.top + c.bottom) / 2 }));
  }, PNG_B64);
  await expect.poll(() => doc(page)).toContain('![](Rechnung%20%2312.png)');
  await expect.poll(tree).toEqual(expect.arrayContaining(['L/Foto [1].png', 'L/Rechnung #12.png']));
  await expect.poll(() => read('L/Einfuegen.md')).toContain('![](Rechnung%20%2312.png)');
  await readingView(page);
  const pics = page.locator('.markdown-body img');
  await expect(pics).toHaveCount(2);
  for (const i of [0, 1]) await expect.poll(() => pics.nth(i).evaluate((e: HTMLImageElement) => e.complete && e.naturalWidth)).toBe(160);

  // [[ completion: a Markdown link (a wikilink would be the heading "Grundlagen" of "C").
  await openNote(page, 'L/Vervollst.md');
  await cursor(page, 6);
  await page.keyboard.type('[[Grundl');
  const list = page.locator('.cm-tooltip-autocomplete');
  await expect(list).toBeVisible();
  await list.locator('li', { hasText: 'C# Grundlagen' }).first().click();
  await expect.poll(() => doc(page)).toBe('Hier: [C# Grundlagen](C%23%20Grundlagen.md)\n');
  await cursor(page, -1);
  await page.locator('.cm-md-link', { hasText: 'C# Grundlagen' }).click({ modifiers: [mod] });
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/L/C# Grundlagen.md`);
  expect((await tree()).filter((p) => /(^|\/)C\.md$/.test(p))).toEqual([]);
  // Reading view: the same link opens the note.
  await openNote(page, 'L/Vervollst.md');
  await readingView(page);
  await page.locator('.markdown-body a.internal-link', { hasText: 'C# Grundlagen' }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/L/C# Grundlagen.md`);

  // "Link kopieren → Interner Link" in the tree.
  await expand(page, 'L');
  await row(page, 'L/C# Grundlagen.md').click({ button: 'right' });
  await menuItem(page, 'Link kopieren').hover();
  await menuItem(page, 'Interner Link').click();
  await expect.poll(() => clipboard(page)).toBe('[C# Grundlagen](C%23%20Grundlagen.md)');
  await row(page, 'L/Rechnung #12.png').click({ button: 'right' });
  await menuItem(page, 'Link kopieren').hover();
  await menuItem(page, 'Interner Link').click();
  await expect.poll(() => clipboard(page)).toBe('![](Rechnung%20%2312.png)');
});

/* ---------------- Q-133 ---------------- */

test('Q-133: relative wikilinks of a moved note are computed anew; backlinks follow', async () => {
  await setFiles({ linkFormat: 'relative' });
  await expect.poll(() => backlinks('R1/Sub/Bild.md')).toEqual(['R1/Sub/Quelle.md:2']);
  expect((await move('R1/Sub/Quelle.md', 'R1/Neu/Quelle.md')).status()).toBe(200);
  await expect
    .poll(() => read('R1/Neu/Quelle.md'))
    .toBe('Wiki: [[../Sub/Bild]] und [[../Ziel]] und [[../Ziel#Ziel|Alias]]\nMd: [z](../Ziel.md) [b](../Sub/Bild.md)\n');
  await expect.poll(() => backlinks('R1/Sub/Bild.md')).toEqual(['R1/Neu/Quelle.md:2']);
  await expect.poll(() => backlinks('R1/Ziel.md')).toEqual(['R1/Neu/Quelle.md:3']);
  // And back: "./" again.
  expect((await move('R1/Neu/Quelle.md', 'R1/Sub/Quelle.md')).status()).toBe(200);
  await expect.poll(() => read('R1/Sub/Quelle.md')).toMatch(/^Wiki: \[\[\.\/Bild\]\] und \[\[\.\.\/Ziel\]\]/);
  await setFiles({ linkFormat: 'shortest' });
});

/* ---------------- Q-138 ---------------- */

test('Q-138: a table keeps its cells when its picture and note get names with "#"; the picture stays 300 wide', async () => {
  await expect.poll(() => backlinks('T/Ziel.md')).toEqual(['T/Tabelle.md:2']);
  expect((await move('T/Bild.png', 'T/x#.png')).status()).toBe(200);
  expect((await move('T/Ziel.md', 'T/C#.md')).status()).toBe(200);
  await expect
    .poll(() => read('T/Tabelle.md'))
    .toBe(
      '| Bild | Link |\n|---|---|\n| ![x#.png\\|300](x%23.png) | x |\n| [Alias](C%23.md#Teil) | y |\n\nohne | führend\n--- | ---\n![x#.png\\|300](x%23.png) | [Alias](C%23.md#Teil)\n',
    );
  await expect.poll(() => backlinks('T/C#.md')).toEqual(['T/Tabelle.md:2']);
  await openNote(page, 'T/Tabelle.md');
  await readingView(page);
  await expect(page.locator('.markdown-body table')).toHaveCount(2);
  for (const tr of await page.locator('.markdown-body tr').all()) await expect(tr.locator('th, td')).toHaveCount(2);
  const pics = page.locator('.markdown-body img');
  await expect(pics).toHaveCount(2);
  for (const pic of await pics.all()) {
    await expect(pic).toHaveAttribute('width', '300');
    await expect.poll(() => pic.evaluate((e: HTMLImageElement) => e.naturalWidth)).toBe(160);
  }
  const link = page.locator('.markdown-body table a.internal-link', { hasText: 'Alias' }).first();
  await expect(link).toHaveAttribute('data-heading', 'Teil');
  await link.click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/T/C#.md`);
});

/* ---------------- Q-139 / Q-140 / Q-151 ---------------- */

test('Q-139/Q-140/Q-151: link text over a line break, reference links (click, backlink, rename), definitions after the frontmatter', async () => {
  await expect.poll(() => backlinks('M/Ziel.md')).toEqual(['M/FM.md:1', 'M/Quelle.md:1']);
  await expect.poll(() => backlinks('M/Ref.md')).toEqual(['M/Quelle.md:2']);
  // Footnotes do not hide tags.
  await expect.poll(async () => ((await api.get(`/vaults/${vault}/tags`)).tags as { tag: string }[]).map((t) => t.tag)).toContain('wichtig');
  // Reading view: a reference link opens the note in the vault, no browser tab.
  const popups: string[] = [];
  page.on('popup', (p) => popups.push(p.url()));
  await openNote(page, 'M/Quelle.md');
  await readingView(page);
  await expect(page.locator('.markdown-body a.internal-link', { hasText: /^x$/ })).toBeVisible();
  await page.locator('.markdown-body a.internal-link', { hasText: /^x$/ }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/M/Ref.md`);
  expect(popups).toEqual([]);
  // Renaming adjusts the multi-line link, the definitions; the YAML in the frontmatter stays.
  expect((await move('M/Ziel.md', 'M/Ziel neu.md')).status()).toBe(200);
  expect((await move('M/Ref.md', 'M/Ref neu.md')).status()).toBe(200);
  await expect
    .poll(() => read('M/Quelle.md'))
    .toBe('Ein [Text über\nzwei Zeilen](Ziel%20neu.md "Titel mit \\" drin") Ende.\n\nNoch [x][r] und [Ref][] hier.\n\n[r]: Ref%20neu.md\n[ref]: <Ref neu.md> "T"\n');
  await expect.poll(() => read('M/FM.md')).toBe('---\ntitle: x\ncode: |\n  ```\n  [y]: Ref.md\n  ```\n---\n[d]: Ziel%20neu.md\nText [link][d]\n\n[^1]: siehe #wichtig\n\nFuß[^1]\n');
  await expect.poll(() => backlinks('M/Ref neu.md')).toEqual(['M/Quelle.md:2']);
});

/* ---------------- Q-141 ---------------- */

test('Q-141: an empty frontmatter block takes the template\'s properties and tags; the table of contents skips it', async () => {
  await openNote(page, 'F/Leer.md');
  await cursor(page, -1);
  await palette(page, 'Vorlage einfügen', /MitFM/);
  await expect
    .poll(() => read('F/Leer.md'))
    .toBe('---\ntags:\n  - vorlage\nstatus: neu\n---\n# Titel\n\nEins zwei drei.\n\n## Abschnitt\n\nvier\n## Aus Vorlage\n');
  await palette(page, 'Inhaltsverzeichnis einfügen');
  await expect(page.locator('.toast', { hasText: '2 Einträgen' })).toBeVisible();
  await expect.poll(() => read('F/Leer.md')).toContain('<!-- toc -->\n- [[#Abschnitt]]\n- [[#Aus Vorlage]]\n<!-- /toc -->');
  expect((await read('F/Leer.md')).match(/^---$/gm)).toHaveLength(2);
  // A tag goes into the empty block, not into a second one.
  await note('F/Leer2.md', '---\n---\nText\n');
  await openNote(page, 'F/Leer2.md');
  await page.getByRole('button', { name: 'Tag hinzufügen' }).click();
  await page.keyboard.type('neu');
  await page.keyboard.press('Enter');
  await expect.poll(() => read('F/Leer2.md')).toBe('---\ntags:\n  - neu\n---\nText\n');
  await expect(page.locator('.statusbar')).toContainText('1 Wort');
});

/* ---------------- Q-142 / Q-149 ---------------- */

test('Q-142/Q-149: sections of setext headings; a rule after a table or list is no heading; a YAML comment in CRLF frontmatter is none', async () => {
  await openNote(page, 'E/Einbetten.md');
  await readingView(page);
  const embeds = page.locator('.markdown-body .embed-note');
  await expect(embeds).toHaveCount(4);
  await expect(embeds.nth(0)).toContainText('Inhalt eins');
  await expect(embeds.nth(0)).toContainText('Zweiter Teil');
  await expect(embeds.nth(0)).not.toContainText('Schluss');
  await expect(embeds.nth(1).locator('table')).toHaveCount(1);
  await expect(embeds.nth(1).locator('hr')).toHaveCount(2);
  await expect(embeds.nth(1)).toContainText('Text nach Linie');
  await expect(embeds.nth(1)).toContainText('Noch dabei');
  await expect(embeds.nth(1)).not.toContainText('nicht dabei');
  await expect(embeds.nth(2)).toContainText('Abschnitt „yaml kommentar“ in „CRLFZiel“ nicht gefunden');
  await expect(embeds.nth(3)).toContainText('Inhalt echt');
});

/* ---------------- Q-148 / Q-157 / Q-158 ---------------- */

test('Q-148/Q-157/Q-158: 50 000 spaces in a heading and a paragraph: the server answers, the editor opens and types fast, the TOC folds the spaces', async () => {
  const sp = ' '.repeat(50_000);
  await note('S/Lang.md', `# Kopf\n\n## a${sp}b\n\nx a${sp}b\n\n### c${sp}#${sp}\n\nEnde\n`);
  await note('S/Embed.md', 'Vor\n\n![[Lang#a b]]\n\nNach\n');
  // Another request right after it (indexing runs) answers within a second.
  let t = Date.now();
  await api.get(`/vaults/${vault}/tree`);
  expect(Date.now() - t).toBeLessThan(1000);
  t = Date.now();
  await api.get(`/vaults/${vault}/search?q=Kopf`);
  expect(Date.now() - t).toBeLessThan(1000);
  await openNote(page, 'S/Lang.md');
  const ms = await page.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    const v = (el.cmTile ?? el.cmView).view;
    const t0 = performance.now();
    v.dispatch({ changes: { from: v.state.doc.length, insert: 'z' } });
    v.dispatch({ changes: { from: v.state.doc.toString().indexOf('x a') + 1, insert: 'y' } });
    return performance.now() - t0;
  });
  expect(ms).toBeLessThan(500);
  await expect.poll(() => read('S/Lang.md')).toMatch(/Ende\nz$/);
  await cursor(page, 7);
  await palette(page, 'Inhaltsverzeichnis einfügen');
  await expect(page.locator('.toast', { hasText: 'Inhaltsverzeichnis mit 2 Einträgen' })).toBeVisible();
  await expect.poll(() => doc(page), { timeout: 20_000 }).toContain('<!-- toc -->\n- [[#a b]]\n  - [[#c]]\n<!-- /toc -->');
  await openNote(page, 'S/Embed.md');
  await readingView(page);
  await expect(page.locator('.markdown-body .embed-note')).toContainText('xy a');
});

/* ---------------- Q-156 ---------------- */

test('Q-156: typing in a CRLF note goes where the cursor is; the file keeps CRLF; a template stays CRLF; an untouched CRLF file stays the same', async () => {
  expect((await write('F/CRLF.md', 'Eins\r\nZwei\r\nDrei\r\n')).status()).toBe(200);
  expect((await write('F/Leer CRLF.md', '---\r\n---\r\nText\r\n')).status()).toBe(200);
  expect((await write('F/Unberührt.md', 'A\r\nB\r\n\r\n# C\r\nD')).status()).toBe(200);
  await openNote(page, 'F/Unberührt.md');
  await openNote(page, 'F/CRLF.md');
  expect(await doc(page)).toBe('Eins\nZwei\nDrei\n');
  await page.locator('.cm-line', { hasText: 'Drei' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type('X');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Vier');
  await expect.poll(() => read('F/CRLF.md')).toBe('Eins\r\nZwei\r\nDreiX\r\nVier\r\n');
  await openNote(page, 'F/Leer CRLF.md');
  await cursor(page, -1);
  await palette(page, 'Vorlage einfügen', /MitFM/);
  await expect.poll(() => read('F/Leer CRLF.md')).toBe('---\r\ntags:\r\n  - vorlage\r\nstatus: neu\r\n---\r\nText\r\n## Aus Vorlage\r\n');
  expect(await read('F/Unberührt.md')).toBe('A\r\nB\r\n\r\n# C\r\nD');
});
