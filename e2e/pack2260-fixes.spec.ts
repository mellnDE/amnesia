import { expect, test, type Browser, type Page } from './pw';
import zlib from 'node:zlib';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.26 bug fixes: keeping a temporary chat (T1), the place in a note after "Zurück" and after reopening a vault (T2).
 */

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
/** A long note with tall blocks: properties, pictures, embeds, link cards and tables (T2). */
function longNote() {
  const out = ['---', 'status: aktiv', 'tags: [a, b, c]', 'autor: Test', 'datum: 2026-11-10', 'quelle: x', '---', '# Lange Notiz', ''];
  for (let i = 1; i <= 40; i++) {
    if (i % 4 === 0) out.push('![[bild.png]]', '');
    if (i % 5 === 0) out.push('![[Ziel]]', '');
    out.push(`## Abschnitt ${i}`, '', `Text zu Abschnitt ${i} mit etwas Inhalt, damit die Zeile nicht leer ist.`, '', `https://seite.linkmock.test/p${i}`, '', '| A | B |', '|---|---|', `| ${i} | x |`, `| ${i} | y |`, '');
  }
  return out.join('\n');
}

/** The first section heading at the top of the editor and how far below the top it is (px). */
async function topSection(p: Page) {
  return p.evaluate(() => {
    const sc = document.querySelector('.cm-scroller') as HTMLElement | null;
    if (!sc) return null;
    const top = sc.getBoundingClientRect().top;
    const h = [...document.querySelectorAll('.cm-content .cm-line')]
      .map((l) => ({ t: (l.textContent ?? '').trim(), r: l.getBoundingClientRect() }))
      .filter((x) => /^#* ?Abschnitt \d+$/.test(x.t))
      .find((x) => x.r.bottom > top + 2);
    return h ? { text: h.t.replace(/^#+ /, ''), y: Math.round(h.r.top - top) } : null;
  });
}

/** Scrolls with the mouse wheel until `section` is the first heading at the top. */
async function wheelTo(p: Page, section: number) {
  await p.locator('.cm-scroller').hover();
  for (let i = 0; i < 120; i++) {
    const at = await topSection(p);
    const n = Number(at?.text.split(' ').pop() ?? 0);
    if (n >= section) break;
    await p.mouse.wheel(0, 150);
    await p.waitForTimeout(50);
  }
  await p.mouse.wheel(0, 40);
  await p.waitForTimeout(600);
}

async function spotlightTo(p: Page, query: string, file: RegExp, note: RegExp) {
  await p.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+K' : 'Control+Shift+K');
  const spot = p.locator('.spotlight');
  await spot.getByRole('combobox', { name: 'Vaults durchsuchen' }).fill(query);
  await spot.getByRole('listbox', { name: 'Paket 2260' }).getByRole('option', { name: note }).first().click();
  await expect(p).toHaveURL(file);
}

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE' });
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

let vault = '';
let conn = '';
let before = new Set<string>();
let defaultModelBefore: string | null = null;

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock 2260', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  const me = await api.get('/auth/me/settings');
  defaultModelBefore = me.settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models.find((m) => m.modelId === 'mock-model')!.id } });
  vault = (await api.post('/vaults', { name: 'Paket 2260' })).vault.id;
  await api.put(`/vaults/${vault}/content?path=${encodeURIComponent('Lang.md')}`, { content: longNote() });
  await api.put(`/vaults/${vault}/content?path=${encodeURIComponent('Ziel.md')}`, { content: '# Ziel\n\nZielwort steht hier.\n\nZweiter Absatz\n\nDritter Absatz\n' });
  await page.request.put(`/api/v1/vaults/${vault}/raw?path=bild.png`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: png(400, 260, [40, 110, 220]) });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  for (const c of (await api.get('/ai/chats')).chats as { id: string }[]) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore } });
  await api.del(`/admin/ai/connections/${conn}`);
});

test('T1: a temporary chat under way can be kept – it stays after leaving it', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await page.getByRole('button', { name: 'Temporärer Chat' }).click();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Erst temporär, dann doch behalten');
  await input.press('Enter');
  await expect(page).toHaveURL(/#\/ai\/[^/]+$/);
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  const id = page.url().split('/').pop()!;
  await page.getByRole('button', { name: 'Behalten' }).click();
  await expect(page.locator('.ai-header .ai-temp-toggle')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Behalten' })).toHaveCount(0);
  // Leaving it no longer deletes it: still in the sidebar and on the server, also after reloading.
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await expect(page.locator(`.ai-chat-item[data-chat="${id}"]`)).toHaveCount(1);
  await page.reload();
  await expect(page.locator(`.ai-chat-item[data-chat="${id}"]`)).toHaveCount(1);
  expect((await page.request.get(`/api/v1/ai/chats/${id}`)).status()).toBe(200);
});

test('T1: "Dauerhaft behalten" in the menu of a temporary chat', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await page.getByRole('button', { name: 'Temporärer Chat' }).click();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Über das Menü behalten');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  const id = page.url().split('/').pop()!;
  await page.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Dauerhaft behalten' }).click();
  await expect(page.locator('.ai-header .ai-temp-toggle')).toHaveCount(0);
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect(page.locator(`.ai-chat-item[data-chat="${id}"]`)).toHaveCount(1);
});

test('T2: "Zurück" after Spotlight and reopening continue exactly where the user was (tall blocks above)', async () => {
  await page.goto(`/#/vault/${vault}/Lang.md`);
  await expect(page.locator('.cm-content')).toContainText('Abschnitt 1');
  await page.waitForTimeout(1000);
  await wheelTo(page, 14);
  const before = (await topSection(page))!;
  expect(before).not.toBeNull();
  await spotlightTo(page, 'Zielwort', /Ziel\.md/, /Ziel/);
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Zurück', exact: true }).click();
  await expect(page).toHaveURL(/Lang\.md/);
  await page.waitForTimeout(1200);
  const back = (await topSection(page))!;

  // 2.25.2: up to the height of the tall block at the top lower (97 px measured).
  expect(back.text).toBe(before.text);
  expect(Math.abs(back.y - before.y)).toBeLessThanOrEqual(8);
  // Reopened (fresh page, nothing cached): the same place, also after "Zurück" (the spot does not drift).
  await page.reload();
  await expect(page.locator('.cm-content')).toContainText('Abschnitt');
  await page.waitForTimeout(1500);
  const again = (await topSection(page))!;
  expect(again.text).toBe(before.text);
  expect(Math.abs(again.y - before.y)).toBeLessThanOrEqual(8);
});

test('T2: a note opened at a search hit continues where the user scrolled to, not at the old hit', async () => {
  await page.goto(`/#/vault/${vault}/Ziel.md`);
  await expect(page.locator('.cm-content')).toContainText('Zielwort');
  await spotlightTo(page, 'Text zu Abschnitt 3 mit', /Lang\.md/, /Lang/);
  await expect.poll(async () => (await topSection(page))?.text).toMatch(/Abschnitt [1-4]$/);
  await page.waitForTimeout(3200);
  await wheelTo(page, 22);
  const before = (await topSection(page))!;
  await page.getByRole('button', { name: 'Zurück', exact: true }).click();
  await expect(page).toHaveURL(/Ziel\.md/);
  await page.getByRole('button', { name: 'Vor', exact: true }).click();
  await expect(page).toHaveURL(/Lang\.md/);
  await page.waitForTimeout(1200);
  const now = (await topSection(page))!;
  expect(now.text).toBe(before.text);
  expect(Math.abs(now.y - before.y)).toBeLessThanOrEqual(8);
});
