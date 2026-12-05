import { expect, test, type Page } from './pw';
import sharp from 'sharp';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.30 (D): text in pictures. The server's "Tesseract" is a stand-in here (e2e/fixtures/fake-tesseract.sh: every
 * picture reads "Quittung Bildtext2300 …"). Administration › Server shows the engine and how far it is; the vault
 * search and Spotlight list the picture with its small image and the found words; a click opens the picture.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let vault = '';
let PNG: Buffer;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'de-DE' })).newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  PNG = await sharp({ create: { width: 64, height: 32, channels: 3, background: { r: 240, g: 240, b: 240 } } }).png().toBuffer();
  vault = (await api.post('/vaults', { name: 'Bilder 2300 OCR' })).vault.id;
  expect((await page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent('Belege/quittung.png')}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: PNG })).status()).toBe(200);
  await api.post(`/vaults/${vault}/files`, { path: 'Notiz.md', type: 'file', content: '# Notiz\n' });
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  await api.put('/admin/settings', { ocrEngine: 'tesseract', ocrLanguages: 'deu+eng' });
});

test('Administration › Server: engine, languages and progress; "Neu erkennen" reads the pictures', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Server' }).click();
  const status = page.locator('.setting-item', { hasText: 'Stand' }).getByRole('status');
  await expect(page.getByRole('heading', { name: 'Text in Bildern' })).toBeVisible();
  await expect(page.getByRole('radiogroup', { name: 'Texterkennung' }).getByRole('radio', { name: 'Tesseract' })).toBeChecked();
  await expect(page.locator('.setting-item', { hasText: 'Sprachen' })).toContainText('Installiert: deu, eng');
  await page.locator('.setting-item', { hasText: 'Stand' }).getByRole('button', { name: 'Neu erkennen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Neu erkennen' }).click();
  await expect(status).toContainText(/\d+ von \d+ Bildern erkannt/, { timeout: 15_000 });
  await expect.poll(async () => (await api.get('/admin/ocr')).status.done, { timeout: 30_000 }).toBeGreaterThan(0);
  // An odd language string is not taken.
  expect((await api.put('/admin/settings', { ocrLanguages: 'deu eng' })).status()).toBe(400);
});

test('the vault search lists the picture with its image and the found words; a click opens it', async () => {
  await expect.poll(async () => (await api.get(`/vaults/${vault}/search?q=bildtext2300`)).hits.map((h: { path: string; kind?: string }) => `${h.path}:${h.kind}`), { timeout: 30_000 }).toEqual(['Belege/quittung.png:image']);
  await page.goto(`/#/vault/${vault}/Notiz.md`);
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.getByRole('button', { name: 'Suche', exact: true }).first().click();
  await page.getByPlaceholder(/Volltextsuche/).fill('bildtext2300');
  const row = page.locator('.palette-item', { hasText: 'quittung.png' });
  await expect(row.locator('.hit-thumb img')).toBeVisible();
  await expect(row).toContainText('Text im Bild');
  await expect(row.locator('.snippet mark')).toHaveText('Bildtext2300');
  await row.click();
  await expect(page).toHaveURL(/quittung\.png/);
});

test('Spotlight finds the picture too, marked "Text im Bild"', async () => {
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+K');
  const spotlight = page.locator('.spotlight');
  await spotlight.getByRole('combobox', { name: 'Vaults durchsuchen' }).fill('bildtext2300');
  const hit = spotlight.locator('.search-hit.is-image', { hasText: 'quittung.png' });
  await expect(hit).toBeVisible();
  await expect(hit.locator('.hit-thumb img')).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`#/vault/${vault}/Belege`));
});

test('engine off: no picture hits', async () => {
  expect((await api.put('/admin/settings', { ocrEngine: 'off' })).status()).toBe(200);
  expect((await api.get(`/vaults/${vault}/search?q=bildtext2300`)).hits).toEqual([]);
});
