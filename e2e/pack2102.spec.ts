import { expect, test, type Browser, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.10.2: the vault graph follows changes live (new and removed notes appear and vanish without the view starting
 * over); the [[ suggestions come in sections with icons.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const labelsOf = (canvas: Locator) => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => { label: string }[] }).galaxyNodes().map((n) => n.label));
const viewOf = (canvas: Locator) => canvas.evaluate((c) => (c as unknown as { galaxyView: () => { x: number; y: number; k: number } }).galaxyView());

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const created: string[] = [];

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
});

test.afterAll(async () => {
  for (const id of created) await api.del(`/vaults/${id}`);
});

test('the open vault graph shows new and removed notes live, keeping its view', async () => {
  const v = (await api.post('/vaults', { name: 'Live 2102' })).vault;
  created.push(v.id);
  await page.request.put(`/api/v1/vaults/${v.id}/content?path=Erste.md`, { headers: CSRF, data: { content: 'a\n' } });
  await page.goto('/#/');
  await page.keyboard.press(`${mod}+Shift+G`);
  const canvas = page.getByRole('dialog', { name: 'Vault-Graph' }).locator('canvas.galaxy-canvas');
  await expect.poll(() => labelsOf(canvas)).toContain('Erste');

  // Zoom in a little: the view must stay when the galaxy changes.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -200);
  const view = await viewOf(canvas);

  await page.request.put(`/api/v1/vaults/${v.id}/content?path=Neu live.md`, { headers: CSRF, data: { content: 'b\n' } });
  await expect.poll(() => labelsOf(canvas), { timeout: 8000 }).toContain('Neu live');
  expect(await viewOf(canvas)).toEqual(view);

  await page.request.delete(`/api/v1/vaults/${v.id}/files?path=Erste.md`, { headers: CSRF });
  await expect.poll(() => labelsOf(canvas), { timeout: 8000 }).not.toContain('Erste');
  await page.keyboard.press('Escape');
});

test('the [[ suggestions come in sections with icons', async () => {
  const v = (await api.post('/vaults', { name: 'Vorschlag 2102' })).vault;
  created.push(v.id);
  await page.request.put(`/api/v1/vaults/${v.id}/content?path=Start.md`, { headers: CSRF, data: { content: 'Hallo\n' } });
  await page.request.put(`/api/v1/vaults/${v.id}/content?path=Ordner/Andere.md`, { headers: CSRF, data: { content: 'x\n' } });
  await page.goto(`/#/vault/${v.id}/Start.md`);
  const line = page.locator('.cm-line', { hasText: 'Hallo' });
  await expect(line).toBeVisible();
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[');

  const list = page.locator('.cm-tooltip-autocomplete');
  const option = list.locator('li', { hasText: 'Andere' });
  await expect(option).toBeVisible();
  await expect(option.locator('.cm-vault-completion-icon svg')).toBeVisible();
  await expect(option.locator('.cm-completionDetail')).toHaveText('Ordner');
  await expect(list.locator('completion-section', { hasText: 'Notizen' })).toBeVisible();
  await expect(list.locator('completion-section', { hasText: 'Vaults' })).toBeVisible();
  await page.keyboard.press('Escape');
});
