import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.7: server colour (administration → Server; login page of new visitors, accent of new accounts) and the
 * test mode "Gehört zu: Alle" of the Claude plan (the E2E server runs with AI_CLAUDE_SHARE_ALL=1).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => page.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const accentOf = (p: Page) => p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim().toUpperCase());

async function login(browser: Browser, username = admin.username, password = admin.password) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(username);
  await p.getByLabel('Passwort').fill(password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
});

test.afterAll(async () => {
  await api.put('/admin/settings', { defaultAccent: '' });
});

test('the server colour greets new visitors and new accounts, existing ones keep theirs', async ({ browser }) => {
  const adminAccent = await accentOf(page);
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Server', exact: true }).click();
  await expect(page.getByText('Serverfarbe')).toBeVisible();
  // 2.18.1: the colour saves by itself (shortly after the click).
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/admin/settings') && r.ok()), page.getByRole('button', { name: 'Akzentfarbe Grün' }).click()]);
  // The admin's own colour does not change.
  expect(await accentOf(page)).toBe(adminAccent);

  // A new visitor sees the server colour on the login page.
  const visitor = await (await browser.newContext({ viewport: { width: 1200, height: 800 }, locale: 'de-DE' })).newPage();
  await visitor.goto('/');
  await expect(visitor.getByLabel('Benutzername')).toBeVisible();
  await expect.poll(() => accentOf(visitor)).toBe('#16A34A');

  // A new account starts with it and can change it.
  expect((await api.post('/admin/users', { username: 'farbe270', password: 'farbe270-password' })).status()).toBe(200);
  await visitor.getByLabel('Benutzername').fill('farbe270');
  await visitor.getByLabel('Passwort').fill('farbe270-password');
  await visitor.getByRole('button', { name: 'Anmelden' }).click();
  await expect(visitor.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect.poll(() => accentOf(visitor)).toBe('#16A34A');
  await visitor.context().close();
});

test('Claude plan: "Gehört zu: Alle" only as a marked test mode', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  await page.getByLabel('Anbieter').selectOption('claude-code');
  const owner = page.getByLabel('Gehört zu');
  await expect(owner.locator('option', { hasText: 'Alle (nur Test)' })).toHaveCount(1);
  await owner.selectOption('*');
  await expect(page.locator('.modal .ai-test-warning')).toContainText('nur für Tests');
  await page.getByLabel('Name', { exact: true }).fill('Test-Claude');
  await page.getByRole('button', { name: 'Speichern' }).click();

  const dialog = page.locator('.modal', { hasText: 'Bei Claude anmelden' });
  await expect(dialog).toContainText('Claude-Testkonto');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  const card = page.locator('[data-connection="Test-Claude"]');
  await expect(card).toContainText('Testmodus: für alle');
  await expect(card).toContainText('für alle (Testmodus)');

  const created = (await api.get('/admin/ai')).connections.find((c: { name: string }) => c.name === 'Test-Claude');
  expect(created).toMatchObject({ sharedAll: true, owner: null });
  await api.del(`/admin/ai/connections/${created.id}`);
});
