import zlib from 'node:zlib';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.2 (bugfixes): pictures in the editor follow the vault's link format (paste, drop from outside, drag out of the
 * file tree, Markdown images with a width; A-1), resize live by a handle (A-2), the file tree renames on a double
 * click (A-3), the clipboard pastes pictures, HTML and links (editor, tree, composer; A-4), chats show times and day
 * dividers (A-5). Q-1: AI pictures and "Neue Base einfügen" in the link format; Q-3: protected notes are only copied
 * inside their protection; Q-5 … Q-9: follow-ups of the browser test (undo on a focused picture, focus after renaming
 * a folder, the wikilinks switch, alt text of pasted pictures, aria-invalid of the rename field).
 */

const admin = seed.admin;
const reader = seed.users.find((u) => u.username === 'tom')!;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

/* ---------------- test pictures ---------------- */

function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

/** A plain RGB PNG of w×h (real size: the resize tests measure it). */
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

/* ---------------- page helpers ---------------- */

async function login(browser: Browser, user = admin, opts: { width?: number; height?: number } = {}) {
  const ctx = await browser.newContext({ viewport: { width: opts.width ?? 1400, height: opts.height ?? 1100 }, locale: 'de-DE', permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(user.username);
  await p.getByLabel('Passwort').fill(user.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

let vault = '';
let conn = '';
let before = new Set<string>();
let defaultModelBefore: string | null = null;
let localeBefore: unknown = null;

const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
const tree = async () => ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path);
const setFiles = async (files: Record<string, unknown>) => {
  const s = (await api.get(`/vaults/${vault}/settings`)).settings;
  expect((await api.put(`/vaults/${vault}/settings`, { ...s, files: { ...s.files, ...files } })).status()).toBe(200);
};
const upload = (path: string, data: Buffer) => page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(path)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data });

/** Opens a note and waits for its editor (Live Preview). */
async function openNote(p: Page, path: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(p.locator('.cm-content')).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe('');
}

/** Text of the open editor (the EditorView hangs at the content DOM). */
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? '') as string;
  });

/** Replaces the editor text and puts the cursor at `cursor` (default: the end). */
const setDoc = (p: Page, text: string, cursor?: number) =>
  p.evaluate(
    ([text, cursor]) => {
      const el = document.querySelector('.cm-content') as any;
      const v = (el.cmTile ?? el.cmView).view;
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, selection: { anchor: cursor ?? text.length } });
      v.focus();
    },
    [text, cursor] as const,
  );

/** Selects `from`…`to` in the editor. */
const select = (p: Page, from: number, to: number) =>
  p.evaluate(
    ([from, to]) => {
      const el = document.querySelector('.cm-content') as any;
      const v = (el.cmTile ?? el.cmView).view;
      v.dispatch({ selection: { anchor: from, head: to } });
      v.focus();
    },
    [from, to] as const,
  );

/**
 * A paste event like WKWebView/Chrome deliver it: `items` (files only there), `data` (types and getData); `real`
 * uses a real DataTransfer with the file (files and items carry the same picture). Returns whether it was handled.
 */
const paste = (p: Page, selector: string, o: { image?: string; data?: Record<string, string>; real?: boolean }) =>
  p.evaluate(
    ({ selector, o, b64 }) => {
      const el = document.querySelector(selector)!;
      const file = o.image ? new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], o.image, { type: 'image/png' }) : null;
      let ev: ClipboardEvent;
      if (o.real) {
        const dt = new DataTransfer();
        if (file) dt.items.add(file);
        ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      } else {
        ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
        const data = o.data ?? {};
        Object.defineProperty(ev, 'clipboardData', {
          value: { files: [], items: file ? [{ kind: 'file', type: file.type, getAsFile: () => file }] : [], types: Object.keys(data), getData: (t: string) => data[t] ?? '' },
        });
      }
      el.dispatchEvent(ev);
      return ev.defaultPrevented;
    },
    { selector, o, b64: PNG_B64 },
  );

/**
 * Drop on the editor at the position of `at` in the text: a file from outside (`file`) or a tree entry (`vaultPath`,
 * with its `type` like the file tree sends it; default: a folder without extension, else a file).
 */
const drop = (p: Page, at: number, o: { file?: string; vaultPath?: string; type?: 'file' | 'folder' }) =>
  p.evaluate(
    async ({ at, o, b64, vaultId }) => {
      const el = document.querySelector('.cm-content') as any;
      const v = (el.cmTile ?? el.cmView).view;
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 50)));
      const c = v.coordsAtPos(at);
      const dt = new DataTransfer();
      if (o.file) dt.items.add(new File([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], o.file, { type: 'image/png' }));
      if (o.vaultPath) {
        dt.setData('application/x-vault-path', o.vaultPath);
        dt.setData('application/x-vault-type', o.type ?? (/\.[^./]+$/.test(o.vaultPath) ? 'file' : 'folder'));
        dt.setData('application/x-vault-id', vaultId);
        dt.setData('text/plain', o.vaultPath);
      }
      for (const type of ['dragenter', 'dragover', 'drop']) v.contentDOM.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: c.left + 1, clientY: (c.top + c.bottom) / 2 }));
    },
    { at, o, b64: PNG_B64, vaultId: vault },
  );

const row = (p: Page, path: string) => p.locator(`.tree-item[data-path="${path}"]`);
/** Opens a folder in the tree unless it is open (a click toggles; the state is kept per vault). */
async function expand(p: Page, folder: string) {
  await expect(row(p, folder)).toBeVisible();
  if ((await row(p, folder).getAttribute('aria-expanded')) !== 'true') await row(p, folder).click();
  await expect(row(p, folder)).toHaveAttribute('aria-expanded', 'true');
  await expect(p.locator(`.tree-item[data-path^="${folder}/"]`).first()).toBeVisible();
}
const menuItem = (p: Page, label: RegExp) => p.locator('.context-menu button', { hasText: label });
/** The resizable picture whose width is `w` (data-width), in Live Preview. */
const pic = (p: Page, w: number) => p.locator(`.cm-image-embed[data-width="${w}"]`);
const lineWith = async (p: Page, s: string) => (await doc(p)).split('\n').find((l) => l.includes(s)) ?? '';

/** Drags the resize handle of `wrap` by dx with the mouse; `escape` presses Escape before letting go. */
async function dragHandle(p: Page, w: number, dx: number, escape = false) {
  const wrap = pic(p, w);
  await wrap.scrollIntoViewIfNeeded();
  await wrap.hover();
  const box = (await wrap.locator('.cm-image-resize').boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await p.mouse.move(x, y);
  await p.mouse.down();
  await p.mouse.move(x + dx / 2, y, { steps: 3 });
  await p.mouse.move(x + dx, y, { steps: 3 });
  if (escape) await p.keyboard.press('Escape');
  await p.mouse.up();
}

/* ---------------- setup ---------------- */

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post('/vaults', { name: 'Paket 2182' })).vault.id;
  for (const f of ['Anhänge', 'Projekte', 'Projekte/Bilder', 'Tresor', 'Schreibschutz']) await api.post(`/vaults/${vault}/files`, { path: f, type: 'folder' });
  await upload('Anhänge/logo.png', png(200, 120, [40, 110, 220]));
  await upload('Anhänge/diagramm.png', png(320, 200, [220, 60, 50]));
  await upload('Projekte/Bilder/diagramm.png', png(320, 200, [40, 170, 80]));
  await upload('Anhänge/handbuch.pdf', Buffer.from('%PDF-1.4\n%%EOF\n'));
  const notes: Record<string, string> = {
    'Start.md': '# Start\n\nSiehe [[Ziel]].\n',
    'Ziel.md': '# Ziel\n',
    'Ablage.md': '# Ablage\n\n',
    'Projekte/Plan.md': '# Plan\n\n',
    'Bilder.md': '# Bilder\n\nBreite: ![[logo.png|200]]\n\nAlias: ![[logo.png|Alt|120]]\n\nBox: ![[logo.png|300x180]]\n\nPaar: ![[logo.png|100]]![[logo.png|80]]\n\n![Alt|150](Anhänge/logo.png)\n\nEnde\n',
    'Offen.md': '# Offen\n',
    'Tresor/Geheim.md': '# Geheim\n',
    'Schreibschutz/Lesbar.md': '# Lesbar\n',
  };
  for (const [path, content] of Object.entries(notes)) await api.post(`/vaults/${vault}/files`, { path, type: 'file', content });
  // The reader (viewer of the vault).
  await page.request.post('/api/v1/admin/users', { headers: CSRF, data: { username: reader.username, password: reader.password, displayName: reader.displayName } });
  const users = (await api.get('/admin/users')).users as { id: string; username: string }[];
  await api.put(`/vaults/${vault}/members/${users.find((u) => u.username === reader.username)!.id}`, { role: 'viewer' });
  // The AI mock for the chat times.
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock 2182', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  const me = await api.get('/auth/me/settings');
  defaultModelBefore = me.settings?.ai?.defaultModel ?? null;
  localeBefore = me.settings?.locale ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models.find((m) => m.modelId === 'mock-model')!.id } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  for (const c of (await api.get('/ai/chats')).chats as { id: string }[]) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore }, ...(localeBefore ? { locale: localeBefore } : { locale: { language: 'auto', timeZone: 'auto' } }) });
  await api.del(`/admin/ai/connections/${conn}`);
});

/* ---------------- A-1 ---------------- */

test('A-1: pasted and dropped pictures show at once and are linked in the vault format (shortest, path when ambiguous)', async () => {
  await openNote(page, 'Projekte/Plan.md');
  // Only `items` (WKWebView, screenshots): a file named after the time, embedded and loaded right away.
  expect(await paste(page, '.cm-content', { image: 'image.png' })).toBe(true);
  await expect.poll(() => doc(page)).toMatch(/!\[\[Eingefügtes Bild \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d\.png\]\]/);
  await expect.poll(() => page.locator('.cm-image-embed img').first().evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth)).toBe(160);
  // A real DataTransfer (files and items with the same picture): exactly one upload.
  let uploads = 0;
  const count = (r: import('@playwright/test').Request) => {
    if (r.method() !== 'GET' && r.url().includes('/raw?')) uploads++;
  };
  page.on('request', count);
  await setDoc(page, '# Plan\n\n');
  expect(await paste(page, '.cm-content', { image: 'einzeln.png', real: true })).toBe(true);
  await expect.poll(() => doc(page)).toContain('![[einzeln.png]]');
  page.off('request', count);
  expect(uploads).toBe(1);
  // Dropped from outside with a name that exists elsewhere: the path makes it unique (attachments go next to the note).
  await setDoc(page, '# Plan\n\nText\n');
  await drop(page, (await doc(page)).length, { file: 'diagramm.png' });
  await expect.poll(() => doc(page)).toContain('![[Projekte/diagramm.png]]');
  expect(await tree()).toContain('Projekte/diagramm.png');
  await expect(page.locator('.cm-image-embed img[src*="Projekte%2Fdiagramm.png"]')).toBeVisible();
});

test('A-1: dragging out of the file tree links where it is dropped – picture/PDF embedded, note linked, folder nothing', async () => {
  await openNote(page, 'Ablage.md');
  await setDoc(page, '# Ablage\n\nAnfang Ende\n');
  const at = async () => (await doc(page)).indexOf('Ende');
  await drop(page, await at(), { vaultPath: 'Anhänge/logo.png' });
  await expect.poll(() => lineWith(page, 'Anfang')).toBe('Anfang ![[logo.png]] Ende');
  // One drop after the other, each once the previous one is in the text (the position is taken from it).
  await drop(page, await at(), { vaultPath: 'Ziel.md' });
  await expect.poll(() => lineWith(page, 'Anfang')).toBe('Anfang ![[logo.png]] [[Ziel]] Ende');
  await drop(page, await at(), { vaultPath: 'Anhänge/handbuch.pdf' });
  await expect.poll(() => lineWith(page, 'Anfang')).toBe('Anfang ![[logo.png]] [[Ziel]] ![[handbuch.pdf]] Ende');
  await drop(page, await at(), { vaultPath: 'Projekte/Bilder/diagramm.png' });
  await expect.poll(() => lineWith(page, 'Anfang')).toContain('![[Projekte/Bilder/diagramm.png]] Ende');
  await drop(page, await at(), { vaultPath: 'Projekte', type: 'folder' });
  await expect.poll(() => lineWith(page, 'Anfang')).toBe('Anfang ![[logo.png]] [[Ziel]] ![[handbuch.pdf]] ![[Projekte/Bilder/diagramm.png]] Ende');
  // Other link formats of the vault: relative, absolute, Markdown links.
  await setFiles({ linkFormat: 'relative' });
  await openNote(page, 'Projekte/Plan.md');
  await setDoc(page, '# Plan\n\nX\n');
  await drop(page, 8, { vaultPath: 'Anhänge/logo.png' });
  await expect.poll(() => lineWith(page, 'X')).toBe('![[../Anhänge/logo.png]] X');
  await setFiles({ linkFormat: 'absolute' });
  await page.reload();
  await expect(page.locator('.cm-content')).toBeVisible();
  await setDoc(page, '# Plan\n\nX\n');
  await drop(page, 8, { vaultPath: 'Ziel.md' });
  await expect.poll(() => lineWith(page, 'X')).toBe('[[Ziel]] X');
  await setFiles({ linkFormat: 'shortest', useWikilinks: false });
  await page.reload();
  await expect(page.locator('.cm-content')).toBeVisible();
  await setDoc(page, '# Plan\n\nX\n');
  await drop(page, 8, { vaultPath: 'Anhänge/logo.png' });
  await drop(page, (await doc(page)).indexOf('X'), { vaultPath: 'Start.md' });
  await expect.poll(() => lineWith(page, 'X')).toBe('![](logo.png) [Start](Start.md) X');
  // The Markdown embed shows the picture in Live Preview.
  await page.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    (el.cmTile ?? el.cmView).view.dispatch({ selection: { anchor: 0 } });
  });
  await expect(page.locator('.cm-image-embed img[src*="logo.png"]')).toBeVisible();
  await setFiles({ useWikilinks: true });
});

test('A-1: Markdown pictures with a width show in Live Preview and in the reading view', async () => {
  await openNote(page, 'Bilder.md');
  await expect.poll(() => pic(page, 150).locator('img').evaluate((i) => Math.round(i.getBoundingClientRect().width))).toBe(150);
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  const img = page.locator('.markdown-body img[alt="Alt"]').last();
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((i) => Math.round(i.getBoundingClientRect().width))).toBe(150);
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
});

/* ---------------- A-2 ---------------- */

test('A-2: the handle resizes live, writes |N once (one undo step), Escape cancels, a double click removes the size', async () => {
  await openNote(page, 'Bilder.md');
  await page.locator('.cm-line', { hasText: 'Ende' }).click();
  await dragHandle(page, 200, 60);
  await expect.poll(() => lineWith(page, 'Breite:')).toMatch(/^Breite: !\[\[logo\.png\|2[5-6]\d\]\]$/);
  const width = Number((await lineWith(page, 'Breite:')).match(/\|(\d+)\]\]/)![1]);
  await expect(pic(page, width).locator('img')).toHaveCSS('width', `${width}px`);
  // One undo step takes it back.
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => lineWith(page, 'Breite:')).toBe('Breite: ![[logo.png|200]]');
  // Escape during the drag: nothing is written, the picture goes back.
  await dragHandle(page, 200, 50, true);
  await expect(pic(page, 200).locator('img')).toHaveCSS('width', '200px');
  expect(await lineWith(page, 'Breite:')).toBe('Breite: ![[logo.png|200]]');
  // The alias stays, an explicit height scales along.
  await dragHandle(page, 120, 50);
  await expect.poll(() => lineWith(page, 'Alias:')).toMatch(/^Alias: !\[\[logo\.png\|Alt\|1[6-8]\d\]\]$/);
  await dragHandle(page, 300, -60);
  await expect.poll(() => lineWith(page, 'Box:')).toMatch(/^Box: !\[\[logo\.png\|2[34]\dx1[34]\d\]\]$/);
  const [, w, h] = (await lineWith(page, 'Box:')).match(/\|(\d+)x(\d+)\]\]/)!.map(Number);
  expect(Math.abs(h - (w * 180) / 300)).toBeLessThanOrEqual(1);
  // Two embeds right next to each other: the right one changes.
  await dragHandle(page, 80, 40);
  await expect.poll(() => lineWith(page, 'Paar:')).toMatch(/^Paar: !\[\[logo\.png\|100\]\]!\[\[logo\.png\|1[12]\d\]\]$/);
  // A double click on the handle removes the size (keeps the alias).
  const alias = Number((await lineWith(page, 'Alias:')).match(/\|Alt\|(\d+)/)![1]);
  await pic(page, alias).hover();
  await pic(page, alias).locator('.cm-image-resize').dblclick();
  await expect.poll(() => lineWith(page, 'Alias:')).toBe('Alias: ![[logo.png|Alt]]');
  // Markdown pictures: the size goes into the alt text.
  await dragHandle(page, 150, 20);
  await expect.poll(() => lineWith(page, '](Anhänge/logo.png)')).toMatch(/^!\[Alt\|1[67]\d\]\(Anhänge\/logo\.png\)$/);
});

test('A-2/Q-5: arrow keys on a clicked picture change it by 10 % (symmetric), Mod+Z undoes from there; a second session sees it', async ({ browser }) => {
  await openNote(page, 'Bilder.md');
  await setDoc(page, '# Bilder\n\nTaste: ![[logo.png|200]]\n\nEnde\n', 0);
  await pic(page, 200).locator('img').click();
  await expect(pic(page, 200)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => lineWith(page, 'Taste:')).toBe('Taste: ![[logo.png|220]]');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => lineWith(page, 'Taste:')).toBe('Taste: ![[logo.png|200]]');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => lineWith(page, 'Taste:')).toBe('Taste: ![[logo.png|220]]');
  // Undo works while the picture has the focus (Q-5).
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => lineWith(page, 'Taste:')).toBe('Taste: ![[logo.png|200]]');
  await page.keyboard.press(`${mod}+Shift+z`);
  await expect.poll(() => lineWith(page, 'Taste:')).toBe('Taste: ![[logo.png|220]]');
  // A second session gets the new size over Yjs.
  const other = await login(browser);
  await openNote(other, 'Bilder.md');
  await expect(pic(other, 220).locator('img')).toHaveCSS('width', '220px');
  await other.context().close();
});

test('A-2: the reader gets no handle', async ({ browser }) => {
  const p = await login(browser, reader);
  await p.goto(`/#/vault/${vault}/Bilder.md`);
  await expect(p.getByText('Nur lesen').first()).toBeVisible();
  await expect(p.locator('img[alt="logo.png"], img[alt="logo"]').first()).toBeVisible();
  await expect(p.locator('.cm-image-resize')).toHaveCount(0);
  await p.context().close();
});

/* ---------------- A-3 ---------------- */

test('A-3: a double click renames a note in its row – Enter takes it, links follow; Escape cancels', async () => {
  await page.goto(`/#/vault/${vault}`);
  await row(page, 'Ziel.md').dblclick();
  const field = page.locator('.tree-item input.inline-rename-input');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Ziel');
  expect(await field.evaluate((i: HTMLInputElement) => [i.selectionStart, i.selectionEnd])).toEqual([0, 4]);
  await page.keyboard.type('Wegwerf');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(row(page, 'Ziel.md')).toBeVisible();
  await row(page, 'Ziel.md').dblclick();
  await page.keyboard.type('Ziel neu');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Ziel neu.md')).toBeVisible();
  await expect.poll(() => read('Start.md')).toContain('[[Ziel neu]]');
});

test('A-3/Q-9: a picture keeps its extension; a taken name keeps the field open with a hint, a click beside it resets', async () => {
  await page.goto(`/#/vault/${vault}`);
  await expand(page, 'Anhänge');
  await row(page, 'Anhänge/logo.png').dblclick();
  const field = page.locator('.tree-item input.inline-rename-input');
  await expect(field).toHaveValue('logo');
  await expect(row(page, 'Anhänge/logo.png').locator('.ext')).toBeVisible();
  await field.fill('diagramm');
  await page.keyboard.press('Enter');
  await expect(field).toBeVisible();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  const hint = await field.getAttribute('aria-describedby');
  expect(hint).toBeTruthy();
  await expect(page.locator(`[id="${hint}"]`)).toContainText('gibt es in diesem Ordner schon');
  // Leaving the field (a click beside it): the old name comes back, the field closes.
  await field.evaluate((i: HTMLInputElement) => i.blur());
  await expect(field).toHaveCount(0);
  expect(await tree()).toContain('Anhänge/logo.png');
});

test('A-3/Q-6: a folder toggles once on a double click; after Enter it stays open and its row has the focus; F2 and the menu rename too', async () => {
  await page.goto(`/#/vault/${vault}`);
  // Closed first (opening a note may have revealed it), then a double click opens it exactly once.
  if ((await row(page, 'Projekte/Plan.md').count()) > 0) {
    await row(page, 'Projekte').click();
    await expect(row(page, 'Projekte/Plan.md')).toHaveCount(0);
    await page.waitForTimeout(600);
  }
  await row(page, 'Projekte').dblclick();
  const field = page.locator('.tree-item input.inline-rename-input');
  await expect(field).toHaveValue('Projekte');
  await expect(row(page, 'Projekte/Plan.md')).toBeVisible();
  await field.fill('Projekte neu');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Projekte neu')).toBeFocused();
  await expect(row(page, 'Projekte neu/Plan.md')).toBeVisible();
  // F2 on the focused row, back to the old name.
  await page.keyboard.press('F2');
  await expect(field).toHaveValue('Projekte neu');
  await field.fill('Projekte');
  await page.keyboard.press('Enter');
  await expect(row(page, 'Projekte')).toBeFocused();
  // Context menu → "Umbenennen" opens the field in the row.
  await row(page, 'Offen.md').click({ button: 'right' });
  await menuItem(page, /^Umbenennen/).click();
  await expect(row(page, 'Offen.md').locator('input.inline-rename-input')).toHaveValue('Offen');
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
});

test('A-3: the reader cannot rename (double click and F2 do nothing)', async ({ browser }) => {
  const p = await login(browser, reader);
  await p.goto(`/#/vault/${vault}`);
  await row(p, 'Offen.md').dblclick();
  await row(p, 'Projekte').focus();
  await p.keyboard.press('F2');
  await expect(p.locator('.tree-item input')).toHaveCount(0);
  await p.context().close();
});

/* ---------------- A-4 ---------------- */

test('A-4/Q-8: HTML becomes Markdown, a web picture keeps its alt text, a URL over a word links it, Mod+Shift+V pastes plain text', async () => {
  await openNote(page, 'Ablage.md');
  await setDoc(page, 'Wort hier\n\n');
  await paste(page, '.cm-content', {
    data: {
      'text/html': '<h2>Titel</h2><p>Ein <b>fetter</b> <a href="https://example.com">Link</a></p><ul><li>eins</li><li>zwei</li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>',
      'text/plain': 'Titel Ein fetter Link eins zwei A B 1 2',
    },
  });
  await expect.poll(() => doc(page)).toBe('Wort hier\n\n## Titel\n\nEin **fetter** [Link](https://example.com)\n\n- eins\n- zwei\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
  await setDoc(page, 'X\n');
  await paste(page, '.cm-content', { data: { 'text/html': '<img src="https://example.com/bild.png" alt="Web">', 'text/plain': '' } });
  await expect.poll(() => doc(page)).toBe('X\n![Web](https://example.com/bild.png)');
  await setDoc(page, 'Wort hier\n');
  await select(page, 0, 4);
  await paste(page, '.cm-content', { data: { 'text/plain': 'https://example.org/x' } });
  await expect.poll(() => doc(page)).toBe('[Wort](https://example.org/x) hier\n');
  // Mod+Shift+V: the paste that follows is plain text.
  await setDoc(page, 'Plain: ');
  await page.evaluate((mac) => {
    document.querySelector('.cm-content')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', keyCode: 86, metaKey: mac, ctrlKey: !mac, shiftKey: true, bubbles: true, cancelable: true }));
  }, process.platform === 'darwin');
  await paste(page, '.cm-content', { data: { 'text/html': '<b>fett</b> text', 'text/plain': 'fett text' } });
  await expect.poll(() => doc(page)).toBe('Plain: fett text');
  // Inside an open code block text stays as it is.
  await setDoc(page, '```js\nlet a\n');
  await paste(page, '.cm-content', { data: { 'text/html': '<b>fett</b>', 'text/plain': 'fett' } });
  await expect.poll(() => doc(page)).toBe('```js\nlet a\nfett');
});

test('Q-2: "Einfügen" in the editor menu takes pictures and HTML like Mod+V', async () => {
  await openNote(page, 'Ablage.md');
  await setDoc(page, 'Menü: ');
  await page.evaluate((b64) => {
    const file = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' });
    (window as any).__clip = 'image';
    Object.defineProperty(navigator.clipboard, 'read', {
      configurable: true,
      value: async () =>
        (window as any).__clip === 'image'
          ? [new ClipboardItem({ 'image/png': file })]
          : [new ClipboardItem({ 'text/html': new Blob(['<i>kursiv</i> und <a href="https://x.de">Link</a>'], { type: 'text/html' }), 'text/plain': new Blob(['kursiv und Link'], { type: 'text/plain' }) })],
    });
  }, PNG_B64);
  await page.locator('.cm-line', { hasText: 'Menü' }).click({ button: 'right', position: { x: 400, y: 5 } });
  await page.locator('.context-menu button', { hasText: /^Einfügen\s*(⌘|Strg|Ctrl)/ }).first().click();
  await expect.poll(() => doc(page)).toMatch(/^Menü: !\[\[Eingefügtes Bild .+\.png\]\]/);
  await setDoc(page, 'HTML: ');
  await page.evaluate(() => ((window as any).__clip = 'html'));
  await page.locator('.cm-line', { hasText: 'HTML' }).click({ button: 'right', position: { x: 400, y: 5 } });
  await page.locator('.context-menu button', { hasText: /^Einfügen\s*(⌘|Strg|Ctrl)/ }).first().click();
  await expect.poll(() => doc(page)).toBe('HTML: *kursiv* und [Link](https://x.de)');
  // The stubbed clipboard must not outlive this test (the next ones read the real one).
  await page.reload();
});

test('A-4: the file tree pastes a picture into the focused folder, Mod+C/Mod+V and the menu copy entries; the composer takes a picture', async () => {
  await page.goto(`/#/vault/${vault}`);
  await row(page, 'Tresor').focus();
  expect(await paste(page, '.tree-item[data-path="Tresor"]', { image: 'image.png' })).toBe(true);
  await expect.poll(async () => (await tree()).some((p) => /^Tresor\/Eingefügtes Bild .+\.png$/.test(p))).toBe(true);
  // A picture row keeps the focus when clicked (no editor takes it): Mod+C there, Mod+V on a folder.
  await expand(page, 'Anhänge');
  await row(page, 'Anhänge/logo.png').click();
  await expect(row(page, 'Anhänge/logo.png')).toBeFocused();
  await page.keyboard.press(`${mod}+c`);
  await expect(page.locator('.toast', { hasText: '„logo.png“ kopiert' })).toBeVisible();
  await row(page, 'Schreibschutz').click();
  await expect(row(page, 'Schreibschutz')).toBeFocused();
  await page.keyboard.press(`${mod}+v`);
  await expect.poll(tree).toContain('Schreibschutz/logo.png');
  // Context menu: "Kopieren" on a note, "Einfügen" on a folder.
  await row(page, 'Offen.md').click({ button: 'right' });
  await menuItem(page, /^Kopieren/).click();
  await row(page, 'Anhänge').click({ button: 'right' });
  await menuItem(page, /^Einfügen/).click();
  await expect.poll(tree).toContain('Anhänge/Offen.md');
  // The AI composer: a pasted picture becomes an attachment chip.
  await page.goto('/#/ai');
  const box = page.getByPlaceholder('Frag mich etwas …');
  await box.focus();
  expect(await paste(page, 'textarea', { image: 'image.png' })).toBe(true);
  await expect(page.locator('.ai-attachments > *')).toHaveCount(1);
  await page.locator('.ai-attachments button').first().click();
  await expect(page.locator('.ai-attachments > *')).toHaveCount(0);
});

/* ---------------- A-5 ---------------- */

test('A-5: every message shows its time (full date in the tooltip), the sidebar the last change; zone and language apply; the export has times', async ({ browser }) => {
  await page.goto('/#/ai');
  await page.getByPlaceholder('Frag mich etwas …').fill('Zeitstempel 2182');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Antwort auf: Zeitstempel 2182')).toBeVisible();
  const chatId = page.url().split('/').pop()!;
  const times = page.locator('time.ai-msg-time');
  await expect(times).toHaveCount(2);
  const msgs = (await api.get(`/ai/chats/${chatId}`)).chat.messages as { createdAt: string; role: string }[];
  const at = new Date(msgs.find((m) => m.role === 'user')!.createdAt);
  const clock = (tz?: string) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }).format(at);
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  await expect(times.first()).toHaveText(clock(zone));
  await expect(times.first()).toHaveAttribute('title', new RegExp(`${at.getFullYear()} um ${clock(zone)}`));
  await expect(times.last()).toHaveAttribute('title', /Antwortzeit: [\d,]+ s/);
  // A chat of today has no divider; the sidebar names the last change.
  await expect(page.locator('.ai-day')).toHaveCount(0);
  await expect(page.locator('.ai-chat-title', { hasText: /./ }).first()).toHaveAttribute('title', /Letzte Nachricht: /);
  // Another zone moves the times.
  await api.patch('/auth/me/settings', { locale: { language: 'auto', timeZone: 'America/New_York' } });
  await page.reload();
  await expect(page.locator('time.ai-msg-time').first()).toHaveText(clock('America/New_York'));
  await api.patch('/auth/me/settings', { locale: { language: 'auto', timeZone: 'auto' } });
  // The export carries a time in every heading.
  const md = await (await page.request.get(`/api/v1/ai/chats/${chatId}/export?you=Du&assistant=Assistent&locale=de-DE&tz=${encodeURIComponent(zone)}`)).text();
  const heads = md.split('\n').filter((l) => l.startsWith('## '));
  expect(heads.length).toBe(2);
  for (const h of heads) expect(h).toMatch(/· \d\d\.\d\d\.\d{4}, \d\d:\d\d$/);
  // A day later the chat starts with "Gestern" (on touch screens the times stay visible) – and "Yesterday" in English.
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, locale: 'de-DE', hasTouch: true, isMobile: true, storageState: await page.context().storageState() });
  const p = await ctx.newPage();
  await p.clock.setSystemTime(new Date(Date.now() + 86_400_000));
  await p.goto(`/#/ai/${chatId}`);
  await expect(p.locator('.ai-day')).toHaveText(['Gestern']);
  await expect(p.locator('time.ai-msg-time').first()).toBeVisible();
  expect(await p.locator('.ai-msg-actions').first().evaluate((e) => getComputedStyle(e).opacity)).toBe('1');
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await api.patch('/auth/me/settings', { locale: { language: 'en', timeZone: 'auto' } });
  await p.reload();
  await expect(p.locator('.ai-day')).toHaveText(['Yesterday']);
  await api.patch('/auth/me/settings', { locale: { language: 'auto', timeZone: 'auto' } });
  await ctx.close();
});

/* ---------------- Q-1 / Q-7 ---------------- */

test('Q-1/Q-7: the wikilinks switch; AI pictures and "Neue Base einfügen" follow the link format, a Markdown base embed renders', async () => {
  // Q-7: the switch in the vault settings.
  await page.goto(`/#/vault/${vault}`);
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).first().click();
  const dialog = page.getByRole('dialog', { name: /Vault-Einstellungen/ });
  await dialog.locator('.settings-nav').getByRole('button', { name: 'Dateien & Links' }).click();
  const sw = dialog.getByRole('switch', { name: '[[Wikilinks]] verwenden' });
  await expect(sw).toBeChecked();
  await sw.setChecked(false);
  await expect.poll(async () => (await api.get(`/vaults/${vault}/settings`)).settings.files.useWikilinks).toBe(false);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  // An AI picture saved into a note (server side): Markdown embed; with wikilinks the path when the name is taken.
  const pngBytes = png(40, 30, [0, 0, 0]);
  const save = async (name: string) => {
    const file = (await (await page.request.post(`/api/v1/ai/files?name=${encodeURIComponent(name)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: pngBytes })).json()).file;
    return api.post(`/ai/files/${file.id}/save`, { vaultId: vault, notePath: 'Offen.md', embed: true });
  };
  expect((await save('ki bild.png')).embedded).toBe(true);
  // "Neue Base einfügen" in a note: ![](Unbenannt.base), shown as a base in Live Preview and the reading view.
  await openNote(page, 'Ablage.md');
  await setDoc(page, '# Ablage\n\n');
  await page.getByRole('button', { name: 'Befehlspalette' }).first().click();
  await page.getByLabel('Befehl suchen').fill('Neue Base einfügen');
  await page.getByRole('option', { name: /Neue Base einfügen/ }).click();
  await expect.poll(() => doc(page)).toContain('![](Unbenannt.base)');
  await page.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    (el.cmTile ?? el.cmView).view.dispatch({ selection: { anchor: 0 } });
  });
  await expect(page.locator('.cm-editor .base-view')).toBeVisible();
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(page.locator('.base-view').first()).toBeVisible();
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await setFiles({ useWikilinks: true });
  expect((await save('diagramm.png')).embedded).toBe(true);
  await expect.poll(() => read('Offen.md')).toMatch(/!\[\]\(ki%20bild\.png\)\n\n!\[\[diagramm\.png\]\]|!\[\]\(ki%20bild\.png\)\n\n!\[\[[^\]]*diagramm[^\]]*\]\]/);
});

/* ---------------- Q-3 ---------------- */

test('Q-3: an unlocked read-protected note or folder is only copied inside its protection; write-only protection and plain notes copy', async () => {
  const prot = async (path: string, lockRead: boolean) => (await api.post(`/vaults/${vault}/protections`, { path, password: 'schutz-2182', lockRead })).protection.id as string;
  const tresor = await prot('Tresor', true);
  const nur = await prot('Schreibschutz/Lesbar.md', false);
  for (const id of [tresor, nur]) await api.post(`/vaults/${vault}/protections/${id}/unlock`, { password: 'schutz-2182' });
  await page.goto(`/#/vault/${vault}`);
  await page.reload();
  await expand(page, 'Tresor');
  await expand(page, 'Schreibschutz');
  await expand(page, 'Anhänge');
  const hint = page.locator('.toast', { hasText: 'Geschützte Notizen lassen sich nur innerhalb ihres Schutzes kopieren.' });
  // Copy + paste out of the protection: refused with a hint.
  await row(page, 'Tresor/Geheim.md').click({ button: 'right' });
  await menuItem(page, /^Kopieren/).click();
  await row(page, 'Anhänge').click({ button: 'right' });
  await menuItem(page, /^Einfügen/).click();
  await expect(hint).toBeVisible();
  // The whole folder neither.
  await row(page, 'Tresor').click({ button: 'right' });
  await menuItem(page, /^Kopieren/).click();
  await row(page, 'Anhänge').click({ button: 'right' });
  await menuItem(page, /^Einfügen/).click();
  await expect(hint.first()).toBeVisible();
  // Inside the protection it works (duplicate and paste into the same folder).
  await row(page, 'Tresor/Geheim.md').click({ button: 'right' });
  await menuItem(page, /^Duplizieren/).click();
  await expect.poll(tree).toContain('Tresor/Geheim 1.md');
  const files = await tree();
  expect(files.filter((p) => p.startsWith('Anhänge/Geheim') || p.startsWith('Anhänge/Tresor'))).toEqual([]);
  // Write-only protection and plain notes duplicate as before.
  await row(page, 'Schreibschutz/Lesbar.md').click({ button: 'right' });
  await menuItem(page, /^Duplizieren/).click();
  await expect.poll(tree).toContain('Schreibschutz/Lesbar 1.md');
  await row(page, 'Offen.md').click({ button: 'right' });
  await menuItem(page, /^Duplizieren/).click();
  await expect.poll(tree).toContain('Offen 1.md');
});
