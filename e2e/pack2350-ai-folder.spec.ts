import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.35 (P1c): a folder in the AI column shows at most ten chats, then "Alle n Chats im Ordner" leads to the folder
 * page (same order, a filter field). The open chat beyond the first ten stays visible on its own line. Everything it
 * makes is removed at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const CONNECTION = 'Mock 2350 Ordner';
let ctx: BrowserContext;
let page: Page;
let before = new Set<string>();
let folderId = '';
const ids: string[] = [];

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

const folder = () => page.locator('.ai-folders .ai-folder[data-folder="Ordner 2350"]');

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: CONNECTION, type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  folderId = (await api.post('/ai/folders', { name: 'Ordner 2350' })).folder.id;
  // Oldest first: "Chat 2350 01" ends up last in the column's order.
  for (let i = 1; i <= 12; i++) {
    ids.push((await api.post('/ai/chats', { title: `Chat 2350 ${String(i).padStart(2, '0')}`, folderId })).chat.id);
    await page.waitForTimeout(20);
  }
});

test.afterAll(async () => {
  if (!page) return;
  for (const c of ((await api.get('/ai/chats')).chats ?? []) as { id: string }[]) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  if (folderId) await api.del(`/ai/folders/${folderId}`);
  for (const c of ((await api.get('/admin/ai')).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await ctx.close();
});

test('folder shows ten chats and a link to all of them', async () => {
  await page.goto('/#/ai');
  await expect(folder().locator('.ai-chat-item')).toHaveCount(10);
  await expect(folder().getByText('Chat 2350 12')).toBeVisible();
  await expect(folder().getByText('Chat 2350 02')).toHaveCount(0);
  const all = folder().locator('.ai-folder-all');
  await expect(all).toHaveText(/Alle 12 Chats im Ordner/);
  await all.click();
  await expect(page).toHaveURL(new RegExp(`#/ai/folder/${folderId}`));
  const list = page.locator('.ai-folder-chats .ai-folder-chat');
  await expect(list).toHaveCount(12);
  await expect(list.first()).toContainText('Chat 2350 12');
  await page.getByLabel('Chats im Ordner filtern').fill('2350 0');
  await expect(list).toHaveCount(9);
});

test('the open chat beyond the first ten stays visible on its own line', async () => {
  await page.goto(`/#/ai/${ids[0]}`);
  const extra = folder().locator('.ai-folder-extra .ai-chat-item');
  await expect(extra).toHaveCount(1);
  await expect(extra).toContainText('Chat 2350 01');
  await expect(extra).toHaveClass(/active/);
  await expect(folder().locator('.ai-chat-item')).toHaveCount(11);
});
