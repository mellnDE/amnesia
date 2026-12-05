import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.35 (P2, preview A2): the model picker shows where a model comes from as a badge in front of its name – the mark of
 * whose quota it draws from and the sign of how it is reached – instead of "(Abo)" in the name. Everything it makes is
 * removed at the end (Claude Code is uninstalled again, later specs expect that).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let ctx: BrowserContext;
let page: Page;
let claude = '';
let local = '';

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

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
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  // Claude Code from the fake registry, signed in with the code of the fake.
  await api.post('/admin/ai/claude-code/install');
  await expect.poll(async () => (await api.get('/admin/ai/claude-code')).installed, { timeout: 30_000 }).toBeTruthy();
  claude = (await api.post('/admin/ai/connections', { name: 'Claude 2350', type: 'claude-code', baseUrl: 'https://claude.ai' })).connection.id;
  await api.post(`/admin/ai/connections/${claude}/claude/login/start`);
  await api.post(`/admin/ai/connections/${claude}/claude/login/complete`, { code: 'mock-code' });
  const models = (await api.post(`/admin/ai/connections/${claude}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${models.find((m) => m.modelId === 'sonnet')!.id}`, { enabled: true, isDefault: true });
  // The mock LLM of the test server answers on localhost: a server of one's own.
  const base = new URL('/api/v1/_test', page.url()).href;
  local = (await api.post('/admin/ai/connections', { name: 'Mock 2350 lokal', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const mock = (await api.post(`/admin/ai/connections/${local}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${mock.find((m) => m.modelId === 'mock-model')!.id}`, { enabled: true });
});

test.afterAll(async () => {
  if (!page) return;
  if (claude) await api.del(`/admin/ai/connections/${claude}`);
  if (local) await api.del(`/admin/ai/connections/${local}`);
  await api.del('/admin/ai/claude-code');
  await ctx.close();
});

test('the picker: badge instead of "(Abo)", the source in words for screen readers and as tooltip', async () => {
  await page.goto('/#/ai');
  const picker = page.locator('.ai-model-picker');
  await expect(picker.locator('.ai-model-name')).toHaveText('Claude Sonnet');
  const badge = picker.locator('.ai-src');
  await expect(badge).toHaveAttribute('data-source', 'anthropic-plan');
  await expect(badge).toHaveAttribute('title', 'Kontingent: Anthropic (Claude) · Abo über Claude Code');
  await expect(picker).toHaveAttribute('aria-label', /Abo über Claude Code/);
  await picker.click();
  const menu = page.getByRole('menu');
  await expect(menu).not.toContainText('(Abo)');
  await expect(menu.locator('[data-source="local-local"]').first()).toHaveAttribute('aria-label', 'Lokaler Server, kein Kontingent');
  await expect(menu.locator('[data-source="anthropic-plan"]').first()).toBeVisible();
  await page.screenshot({ path: 'docs/plans/2026-11-30-2.35/screens/p2-picker.png', clip: { x: 0, y: 0, width: 1300, height: 520 } });
  await page.keyboard.press('Escape');
});
