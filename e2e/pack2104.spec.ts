import { expect, test, type Browser, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.10.4/2.10.5: after a jump to another place (a link into another vault, a node of the vault graph) "Back to …" offers
 * the way back while its bar runs down; links inside a vault show nothing. The vault graph
 * grows with every vault, ever more slowly.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, content: string) => page.request.put(`/api/v1${url}`, { headers: CSRF, data: { content } }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
type GalaxyPoint = { label: string; x: number; y: number };
const nodesOf = (canvas: Locator) => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => GalaxyPoint[] }).galaxyNodes());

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
let a: { id: string };
let b: { id: string };

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  a = (await api.post('/vaults', { name: 'Start 2104' })).vault;
  b = (await api.post('/vaults', { name: 'Ziel 2104' })).vault;
  created.push(a.id, b.id);
  await api.put(`/vaults/${a.id}/content?path=Notiz 2104.md`, 'Nach [[Ziel 2104:]] und [[Zweite 2104]].\n');
  await api.put(`/vaults/${a.id}/content?path=Zweite 2104.md`, 'x\n');
  await api.put(`/vaults/${b.id}/content?path=Drüben 2104.md`, 'y\n');
});

test.afterAll(async () => {
  for (const id of created) await api.del(`/vaults/${id}`);
});

const notice = () => page.locator('.back-toast');

test('a link into another vault offers the way back', async () => {
  await page.goto(`/#/vault/${a.id}/${encodeURIComponent('Notiz 2104.md')}`);
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await page.locator('.reading-view a.vault-link', { hasText: 'Ziel 2104' }).click();
  await expect(page).toHaveURL(new RegExp(`#/vault/${b.id}`));
  await expect(notice()).toBeVisible();
  await page.getByRole('button', { name: 'Zurück zu Notiz 2104' }).click();
  await expect(page).toHaveURL(new RegExp(`#/vault/${a.id}/${encodeURIComponent('Notiz 2104.md')}`));
  await expect(notice()).toBeHidden();
});

test('a link inside the vault shows no notice', async () => {
  await page.goto(`/#/vault/${a.id}/${encodeURIComponent('Notiz 2104.md')}`);
  const view = page.locator('.reading-view');
  // The same address as the test before: goto returns at once, the view may still be switching (2.25.1, serial run).
  await expect(async () => {
    if (!(await view.isVisible())) await page.getByRole('button', { name: 'Leseansicht' }).click({ timeout: 1000 });
    await expect(view).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await view.locator('a', { hasText: 'Zweite 2104' }).click();
  await expect(page).toHaveURL(new RegExp(encodeURIComponent('Zweite 2104.md')));
  await page.waitForTimeout(400);
  await expect(notice()).toBeHidden();
});

test('a node of the vault graph offers the way back to the overview; the notice runs out', async () => {
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Vault-Graph' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vault-Graph' });
  const canvas = dialog.locator('canvas.galaxy-canvas');
  await expect.poll(async () => (await nodesOf(canvas)).map((n) => n.label)).toContain('Drüben 2104');

  const at = async () => (await nodesOf(canvas)).find((n) => n.label === 'Drüben 2104')!;
  for (let i = 0; i < 8; i++) {
    const n = await at();
    await page.mouse.move(n.x, n.y);
    if ((await canvas.getAttribute('data-hover')) === 'Drüben 2104') break;
    await page.mouse.wheel(0, -300);
  }
  const n = await at();
  await page.mouse.move(n.x, n.y);
  await expect(canvas).toHaveAttribute('data-hover', 'Drüben 2104');
  await page.mouse.down();
  await page.mouse.up();
  await expect(page).toHaveURL(new RegExp(`#/vault/${b.id}`));
  const back = page.getByRole('button', { name: 'Zurück zu Meine Vaults' });
  await expect(back).toBeVisible();
  // Away from the notice its bar runs down (8 s) and it goes.
  await page.mouse.move(5, 890);
  await expect(notice()).toBeHidden({ timeout: 12_000 });
});
