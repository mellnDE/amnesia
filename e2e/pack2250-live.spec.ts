import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25 (D1, R2-F08): the live channel. Two tabs of the same browser show the same chat: a question asked in tab A
 * shows up in tab B with its answer – without B getting the focus or becoming visible again (that was R2-F05's
 * fallback). Renaming and deleting in A reach B's list and view at once, too.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let ctx: BrowserContext;
let a: Page;
let b: Page;
let before = new Set<string>();
let chatId = '';

const api = {
  get: async (url: string) => (await a.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await a.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await a.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => a.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => a.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

/** Counts focus and visibility events of a page (B must catch up without them). */
const watchReturn = (p: Page) =>
  p.evaluate(() => {
    (window as unknown as { __returns: number }).__returns = 0;
    const count = () => (window as unknown as { __returns: number }).__returns++;
    window.addEventListener('focus', count);
    document.addEventListener('visibilitychange', count);
  });
const returns = (p: Page) => p.evaluate(() => (window as unknown as { __returns: number }).__returns);

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  a = await ctx.newPage();
  a.on('pageerror', (e) => {
    throw e;
  });
  await a.goto('/');
  await a.getByLabel('Benutzername').fill(admin.username);
  await a.getByLabel('Passwort').fill(admin.password);
  await a.getByRole('button', { name: 'Anmelden' }).click();
  await expect(a.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', a.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2250 live', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  chatId = (await api.post('/ai/chats', { title: 'Live 2250' })).chat.id;
  b = await ctx.newPage();
  b.on('pageerror', (e) => {
    throw e;
  });
});

test.afterAll(async () => {
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2250 live')) await api.del(`/admin/ai/connections/${c.id}`);
  await ctx.close();
});

test('R2-F08: a question asked in tab A shows up in tab B with its answer, without B coming back to the window', async () => {
  // Each tab opens its live stream (headers arrive at once; the body stays open).
  const live = (p: Page) => p.waitForResponse((r) => r.url().includes('/api/v1/ai/events') && r.status() === 200);
  const bLive = live(b);
  await b.goto(`/#/ai/${chatId}`);
  await expect(b.locator('.ai-chat-item.active .ai-chat-title')).toHaveText('Live 2250');
  const aLive = live(a);
  await a.goto(`/#/ai/${chatId}`);
  await expect(a.locator('.ai-chat-item.active .ai-chat-title')).toHaveText('Live 2250');
  await Promise.all([aLive, bLive]);
  await watchReturn(b);
  const input = a.getByLabel('Nachricht an die KI');
  await input.fill('Wie hoch ist der Leuchtturm 2250?');
  await input.press('Enter');
  await expect(a.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await expect(b.locator('.ai-msg-user').last()).toContainText('Wie hoch ist der Leuchtturm 2250?');
  await expect(b.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await expect(b.locator('.ai-msg-assistant').last()).toContainText('Leuchtturm');
  expect(await returns(b)).toBe(0);
});

test('renaming in tab A reaches the list and the header of tab B', async () => {
  await watchReturn(b);
  await api.patch(`/ai/chats/${chatId}`, { title: 'Umbenannt 2250' });
  await expect(b.locator('.ai-header-title')).toHaveText('Umbenannt 2250');
  await expect(b.locator('.ai-chat-item .ai-chat-title', { hasText: 'Umbenannt 2250' })).toBeVisible();
  // A chat made in A appears in B's list.
  await api.post('/ai/chats', { title: 'Neu aus A 2250' });
  await expect(b.locator('.ai-chat-item .ai-chat-title', { hasText: 'Neu aus A 2250' })).toBeVisible();
  expect(await returns(b)).toBe(0);
});

test('deleting in tab A takes the chat out of tab B (view and list)', async () => {
  await api.del(`/ai/chats/${chatId}`);
  await expect(b.locator('.ai-chat-item .ai-chat-title', { hasText: 'Umbenannt 2250' })).toHaveCount(0);
  await expect(b.locator('.ai-header-title')).toHaveCount(0);
  await expect(b.getByText('Der Chat wurde inzwischen gelöscht.')).toBeVisible();
});
