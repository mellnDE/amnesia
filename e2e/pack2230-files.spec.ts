import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.23.0 (package B): files of code runs. The mock ("zeig-dateien") makes two pictures with run_code and shows only
 * chart.png with show_files: one picture under the answer, the step "Dateien zeigen", and the link to the other file
 * in the working folder (only because there is one).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

let before = new Set<string>();

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, statusMessages: true, toolsCode: true } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Dateien', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, tools: { codeEnabled: true, codeApproval: 'ask' } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del('/ai/tool-grants');
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock Dateien')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false, statusMessages: true } });
});

test('only the shown picture stands under the answer; the other one is a click away in the working folder', async () => {
  test.skip(!(await api.get('/admin/ai/sandbox')).sandbox?.ok, 'no sandbox');
  await page.goto('/#/ai');
  await page.reload();
  const input = page.getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill('zeig-dateien');
  await input.press('Enter');
  const card = page.getByRole('group', { name: /Freigabe für/ });
  await expect(card).toContainText('Python ausführen');
  await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  // One picture (chart.png), not the check picture.
  await expect(answer.locator('.ai-gen-grid img')).toHaveCount(1);
  await expect(answer.locator('.ai-gen-grid img')).toHaveAttribute('alt', 'chart.webp');
  // The step of show_files with its own name.
  await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-tl-tool', { hasText: 'Dateien zeigen' })).toContainText('chart.png');
  // The rest stays in the working folder: the link opens the files dialog.
  const more = answer.getByRole('button', { name: '1 weitere Datei im Arbeitsordner' });
  await expect(more).toBeVisible();
  await more.click();
  const dialog = page.getByRole('dialog', { name: 'Dateien in diesem Chat' });
  await expect(dialog).toContainText('pruef.png');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('an answer whose files are all shown has no link to more files', async () => {
  test.skip(!(await api.get('/admin/ai/sandbox')).sandbox?.ok, 'no sandbox');
  await page.goto('/#/ai');
  await page.reload();
  const input = page.getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill('ruf run_code <<<open("nur.txt","w").write("1")>>>');
  await input.press('Enter');
  await page.getByRole('group', { name: /Freigabe für/ }).getByRole('button', { name: 'Erlauben', exact: true }).click();
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator('.ai-answer-files')).toContainText('nur.txt');
  await expect(answer.locator('.ai-answer-more')).toHaveCount(0);
});
