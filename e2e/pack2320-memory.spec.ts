import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.32 Paket C: the memory per folder (live switch in the folder settings) and per chat ("Wie Ordner", "An", "Aus" in the
 * chat settings); a chip "Gedächtnis aus" in the header while it is off there.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
let ctx: BrowserContext;
let a: Page;
let before = new Set<string>();
let folder = '';
let chat = '';
let savedAi: Record<string, unknown> = {};

const api = {
  get: async (url: string) => (await a.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await a.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await a.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => a.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => a.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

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
  savedAi = (await api.get('/auth/me/settings')).settings.ai;
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, memory: true } });
  const base = new URL('/api/v1/_test', a.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2320 memory', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, memory: true });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  folder = (await api.post('/ai/folders', { name: 'Gedächtnis 2320' })).folder.id;
  chat = (await api.post('/ai/chats', { title: 'Chat 2320', folderId: folder })).chat.id;
});

test.afterAll(async () => {
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.del(`/ai/folders/${folder}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2320 memory')) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch('/auth/me/settings', { ai: savedAi });
  await ctx.close();
});

test('the folder switch turns the memory off for its chats at once; the chat can turn it on again', async () => {
  await a.goto(`/#/ai/${chat}`);
  await expect(a.locator('.ai-header')).toBeVisible();
  await expect(a.locator('.ai-memory-off')).toHaveCount(0);
  // Folder settings: "Für alle Chats im Ordner" → Gedächtnis off.
  await a.goto(`/#/ai/folder/${folder}`);
  await a.getByRole('button', { name: 'Ordner-Einstellungen' }).first().click();
  const dialog = a.locator('.modal', { hasText: 'Ordner-Einstellungen' });
  await expect(dialog.getByText('Für alle Chats im Ordner', { exact: true })).toBeVisible();
  await dialog.getByRole('switch', { name: 'Gedächtnis' }).click({ force: true });
  await expect.poll(async () => ((await api.get('/ai/folders')).folders.find((f: { id: string }) => f.id === folder) as { settings: { memory?: boolean } }).settings.memory).toBe(false);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  // The chat made before: the chip shows.
  await a.goto(`/#/ai/${chat}`);
  await expect(a.locator('.ai-memory-off')).toBeVisible();
  // Chat settings: "Wie Ordner (aus)" → "An".
  await a.locator('.ai-memory-off').click();
  const settings = a.locator('.modal', { hasText: 'Chat-Einstellungen' });
  const group = settings.getByRole('radiogroup', { name: 'Gedächtnis' });
  await expect(group.getByRole('radio', { name: 'Wie Ordner (aus)' })).toBeVisible();
  await group.getByRole('radio', { name: 'An', exact: true }).click();
  await expect.poll(async () => (await api.get(`/ai/chats/${chat}`)).chat.memory).toBe('on');
  await settings.getByRole('button', { name: 'Fertig' }).click();
  await expect(a.locator('.ai-memory-off')).toHaveCount(0);
});
