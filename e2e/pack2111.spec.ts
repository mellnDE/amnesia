import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.11.1 (security release): browser-side findings of docs/security/FINDINGS.md.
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

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const chats: string[] = [];
const vaults: string[] = [];
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
});

test.afterAll(async () => {
  for (const id of chats) await api.del(`/ai/chats/${id}`);
  for (const id of vaults) await api.del(`/vaults/${id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2111')) await api.del(`/admin/ai/connections/${c.id}`);
});

test('S-13: images in AI answers are never loaded, only shown as links', async () => {
  // All specs share one admin: earlier specs may have used up the per-minute AI limit.
  await page.request.put('/api/v1/admin/ai/settings', { headers: CSRF, data: { enabled: true, rateLimitPerMinute: 600 } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2111', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${models.find((m) => m.modelId === 'mock-model')!.id}`, { enabled: true });
  const chat = (await api.post('/ai/chats', { title: 'Bilder 2111' })).chat;
  chats.push(chat.id);

  const leaked: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('leak.example.test')) leaked.push(r.url());
  });
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Bild ![leck](https://leak.example.test/pixel.png?d=geheim)');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant .ai-markdown').last();
  await expect(answer).toContainText('Antwort auf:');
  await expect(answer.getByRole('link', { name: '🖼 leck' })).toBeVisible();
  await page.waitForTimeout(500);
  expect(await page.locator('.ai-markdown img').count()).toBe(0);
  expect(leaked).toEqual([]);
});

test('S-15: links in the editor open only web addresses outside; vault links stay in the app', async () => {
  const target = (await api.post('/vaults', { name: 'Ziel 2111' })).vault;
  const source = (await api.post('/vaults', { name: 'Quelle 2111' })).vault;
  vaults.push(target.id, source.id);
  await api.post(`/vaults/${target.id}/files`, { path: 'Notiz.md', type: 'file', content: 'Ziel erreicht' });
  await api.post(`/vaults/${source.id}/files`, { path: 'Start.md', type: 'file', content: 'Zum [Ziel](obsidian://open?vault=Ziel%202111&file=Notiz) und [Skript](javascript:alert(1))\n' });
  const popups: string[] = [];
  page.on('popup', (p) => popups.push(p.url()));
  page.on('dialog', (d) => {
    popups.push(`dialog:${d.message()}`);
    void d.dismiss();
  });
  await page.goto(`/#/vault/${source.id}/${encodeURIComponent('Start.md')}`);
  const script = page.locator('.cm-md-link', { hasText: 'Skript' });
  await expect(script).toBeVisible();
  await script.click({ modifiers: [mod] });
  await page.waitForTimeout(300);
  expect(popups).toEqual([]);
  await page.locator('.cm-md-link', { hasText: 'Ziel' }).click({ modifiers: [mod] });
  await expect(page).toHaveURL(new RegExp(`#/vault/${target.id}`));
});
