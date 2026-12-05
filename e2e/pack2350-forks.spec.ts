import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.35 (P1b, preview A2): a fork of a fork. Its bar reads "Original › Fork 1 › Dieser Fork 1.2"; "Alle Forks" opens
 * the whole line as a tree; the original shows its direct forks as chips and the deeper ones behind "+n". Titles are
 * "X · Fork 1.2". Everything it makes is removed at the end.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const CONNECTION = 'Mock 2350 Forks';
let ctx: BrowserContext;
let page: Page;
let before = new Set<string>();
let root = '';
let f1 = '';
let f12 = '';

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const chatIdOf = (p: Page) => new URL(p.url()).hash.replace(/^#\/ai\//, '');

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
  root = (await api.post('/ai/chats', { title: 'Reiseplan 2350' })).chat.id;
  // A chat with a question and an answer (an empty chat shows the greeting, no bar).
  await page.request.post(`/api/v1/ai/chats/${root}/messages`, { headers: CSRF, data: { parentId: null, content: 'Wohin im Frühling?' }, timeout: 60_000 }).then((r) => r.text());
  f1 = (await api.post(`/ai/chats/${root}/fork`)).chat.id;
  await api.post(`/ai/chats/${root}/fork`);
  await api.post(`/ai/chats/${f1}/fork`);
  f12 = (await api.post(`/ai/chats/${f1}/fork`)).chat.id;
});

test.afterAll(async () => {
  if (!page) return;
  for (const c of ((await api.get('/ai/chats')).chats ?? []) as { id: string }[]) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const c of ((await api.get('/admin/ai')).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(`/admin/ai/connections/${c.id}`);
  await ctx.close();
});

test('a fork of a fork: title with path, the line in the bar, the tree behind "Alle Forks"', async () => {
  await page.goto(`/#/ai/${f12}`);
  await expect(page.locator('.ai-header-title')).toHaveText('Reiseplan 2350 · Fork 1.2');
  const bar = page.getByRole('navigation', { name: 'Original und Forks' });
  await expect(bar.locator('.ai-fork-chip')).toHaveCount(3);
  await expect(bar.locator('.ai-fork-sep')).toHaveCount(2);
  await expect(bar.locator('[data-chip="original"]')).toContainText('Reiseplan 2350');
  await expect(bar.locator('[data-chip="mine"]')).toContainText('1');
  await expect(bar.locator('[aria-current="page"]')).toContainText('1.2');
  await bar.getByRole('button', { name: 'Alle Forks (4)' }).click();
  const items = page.getByRole('menuitem').or(page.getByRole('menuitemcheckbox')).or(page.getByRole('menuitemradio'));
  await expect(items).toHaveCount(5);
  await expect(items.nth(2)).toContainText('1.1');
  await items.nth(2).click();
  await expect.poll(() => chatIdOf(page)).not.toBe(f12);
  await expect(page.locator('.ai-header-title')).toHaveText('Reiseplan 2350 · Fork 1.1');
});

test('the original: direct forks as chips, the deeper ones behind "+2"', async () => {
  await page.goto(`/#/ai/${root}`);
  const bar = page.getByRole('navigation', { name: 'Original und Forks' });
  await expect(bar.locator('[aria-current="page"]')).toContainText('Original');
  await expect(bar.locator('[data-chip="mine"]')).toHaveCount(2);
  await expect(bar.locator('.ai-fork-sep')).toHaveCount(0);
  await expect(bar.locator('.ai-fork-more')).toHaveText(/\+2/);
});
