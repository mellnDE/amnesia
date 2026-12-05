import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.10.1: the vault graph opens from anywhere by its shortcut, fades out when it closes, reaches the galaxy
 * settings, grows with what it shows; Spotlight finds the user's own Ask AI chats (switchable).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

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
const chats: string[] = [];

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
});

test.afterAll(async () => {
  await api.patch('/auth/me/settings', { spotlight: { searchChats: true } });
  for (const id of created) await api.del(`/vaults/${id}`);
  for (const id of chats) await api.del(`/ai/chats/${id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2101')) await api.del(`/admin/ai/connections/${c.id}`);
});

test('the vault graph opens by its shortcut from a vault, reaches the galaxy settings and fades out', async () => {
  const v = (await api.post('/vaults', { name: 'Graph 2101' })).vault;
  created.push(v.id);
  await page.goto(`/#/vault/${v.id}`);
  await expect(page).toHaveTitle(/Graph 2101/);

  const dialog = page.getByRole('dialog', { name: 'Vault-Graph' });
  await page.keyboard.press(`${mod}+Shift+G`);
  await expect(dialog).toBeVisible();
  const size = Number(await dialog.locator('canvas.galaxy-canvas').getAttribute('data-size'));
  expect(size).toBeGreaterThanOrEqual(0.38);
  expect(size).toBeLessThanOrEqual(1);

  // The settings open above the graph; Esc closes them first, then the graph.
  await dialog.getByRole('button', { name: 'Einstellungen der Graph-Ansicht' }).click();
  await expect(page.getByLabel('Graphenanordnung')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Graphenanordnung')).toBeHidden();
  await expect(dialog).toBeVisible();

  // Closing fades out instead of vanishing at once.
  await page.keyboard.press('Escape');
  await expect(page.locator('.vault-galaxy.is-closing')).toBeAttached();
  await expect(dialog).toBeHidden();

  // The shortcut toggles: open, open again closes.
  await page.keyboard.press(`${mod}+Shift+G`);
  await expect(dialog).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+G`);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`#/vault/${v.id}`));
});

test('Spotlight finds the own AI chats, unless switched off', async () => {
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2101', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${models.find((m) => m.modelId === 'mock-model')!.id}`, { enabled: true });
  const chat = (await api.post('/ai/chats', { title: 'Zebrastreifen 2101' })).chat;
  chats.push(chat.id);

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+K`);
  const spotlight = page.locator('.spotlight');
  await spotlight.getByRole('combobox', { name: 'Vaults durchsuchen' }).fill('Zebrastreifen');
  const hit = spotlight.locator('.search-chat', { hasText: 'Zebrastreifen 2101' });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`#/ai/${chat.id}`));
  await expect(spotlight).toBeHidden();

  // Switched off in the settings: no chats in Spotlight.
  await page.goto('/');
  await openAppSettings(page);
  // 2.18.1: the section is called "Suche".
  await page.locator('.settings-nav').getByRole('button', { name: 'Suche', exact: true }).click();
  await page.getByLabel('KI-Chats durchsuchen').click();
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.spotlight.searchChats).toBe(false);
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+Shift+K`);
  await spotlight.getByRole('combobox', { name: 'Vaults durchsuchen' }).fill('Zebrastreifen');
  await expect(spotlight.getByText('Textstellen')).toBeVisible();
  await expect(spotlight.locator('.search-chat')).toHaveCount(0);
  await expect(spotlight.getByText('KI-Chats', { exact: true })).toHaveCount(0);
});

test('"Einfügen … → Interner Link" suggests the notes of the vault and other vaults, like Obsidian', async () => {
  const src = (await api.post('/vaults', { name: 'Link Quelle 2101' })).vault;
  const dst = (await api.post('/vaults', { name: 'Link Ziel 2101' })).vault;
  created.push(src.id, dst.id);
  await page.request.put(`/api/v1/vaults/${src.id}/content?path=Start.md`, { headers: CSRF, data: { content: 'Hallo\n' } });
  await page.request.put(`/api/v1/vaults/${src.id}/content?path=Nachbar.md`, { headers: CSRF, data: { content: 'x\n' } });
  await page.request.put(`/api/v1/vaults/${dst.id}/content?path=Ordner/Zielnotiz.md`, { headers: CSRF, data: { content: '# Ziel\n' } });

  await page.goto(`/#/vault/${src.id}/Start.md`);
  const line = page.locator('.cm-line', { hasText: 'Hallo' });
  await expect(line).toBeVisible();
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.locator('.cm-line').last().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Einfügen …' }).hover();
  await page.getByRole('menuitem', { name: 'Interner Link [[ ]]' }).click();

  // The suggestions open at once: notes of this vault and the other vaults.
  const list = page.locator('.cm-tooltip-autocomplete');
  await expect(list.getByText('Nachbar', { exact: true })).toBeVisible();
  await page.keyboard.type('Link Ziel');
  const vaultOption = list.getByText('Link Ziel 2101:', { exact: true });
  await expect(vaultOption).toBeVisible();
  await vaultOption.click();
  // Then the notes of that vault.
  await expect(list.getByText('Zielnotiz', { exact: true })).toBeVisible();
  await list.getByText('Zielnotiz', { exact: true }).click();
  await expect(page.locator('.cm-content')).toContainText('[[Link Ziel 2101:Zielnotiz]]');
});
