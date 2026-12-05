import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.6: Claude plan through Claude Code (installed from the fake npm registry of the test server, which
 * writes a fake CLI with AI_MOCK=1): install, update, sign-in with the code, answers, limits, only for the
 * owner. Galaxy with the new easter eggs.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => page.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
};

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
  page.on('pageerror', (e) => {
    throw e;
  });
  await api.post('/_test/npm/version', { version: '2.1.300' });
  // The specs before this one send many messages as admin: lift the per-minute limit so it cannot bite here.
  await page.request.put('/api/v1/admin/ai/settings', { headers: CSRF, data: { enabled: true, rateLimitPerMinute: 600 } });
});

test('Claude plan: install Claude Code, sign in with the code, answer, limits', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  await page.getByLabel('Anbieter').selectOption('claude-code');
  await expect(page.getByLabel('API-Schlüssel')).toBeHidden();
  await expect(page.getByLabel('Basis-URL')).toBeHidden();
  await expect(page.getByLabel('Gehört zu')).toContainText(`@${admin.username}`);
  const panel = page.locator('.modal [data-testid="claude-code"]');
  await expect(panel).toContainText('nicht installiert');
  await page.getByLabel('Name', { exact: true }).fill('Mein Claude');
  await page.getByRole('button', { name: 'Speichern' }).click();

  // Saving opens the sign-in; Claude Code is installed from there first.
  const dialog = page.locator('.modal', { hasText: 'Bei Claude anmelden' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Anmeldeseite öffnen' })).toBeDisabled();
  await dialog.getByRole('button', { name: /Claude Code installieren/ }).click();
  await expect(dialog.getByRole('button', { name: 'Anmeldeseite öffnen' })).toBeEnabled({ timeout: 15_000 });

  page.context().once('page', (p) => void p.close());
  await dialog.getByRole('button', { name: 'Anmeldeseite öffnen' }).click();
  await expect(dialog.getByRole('button', { name: 'Anmeldeseite erneut öffnen' })).toBeVisible();
  await dialog.getByLabel('Code von Anthropic').fill('mock-code');
  await dialog.getByRole('button', { name: 'Verbinden' }).click();
  await expect(dialog).toBeHidden();

  const card = page.locator('[data-connection="Mein Claude"]');
  await expect(card).toContainText('Angemeldet als claude@example.com');
  await expect(card).toContainText(/nur für admin/i);
  await expect(card.locator('.badge-ok')).toHaveText('Verbunden');
  await expect(page.locator('[data-testid="claude-code"]')).toContainText('Version 2.1.300');
  await expect(page.locator('[data-model="sonnet"]')).toBeVisible();
  await expect(page.locator('[data-model="sonnet"]')).toContainText(/nur für admin/i);
  expect(JSON.stringify(await api.get('/admin/ai'))).not.toContain('mock-code');

  const model = (await api.get('/admin/ai')).models.find((m: { modelId: string }) => m.modelId === 'sonnet');
  await api.patch(`/admin/ai/models/${model.id}`, { enabled: true });
  const chat = (await (await api.post('/ai/chats', { modelId: model.id })).json()).chat;
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Hallo Claude');
  // In the full run the machine is busy: the CLI (a Node script here) starts slowly, so wait for the request
  // and give the answer more time.
  const sent = page.waitForResponse((r) => r.url().includes('/messages') && r.request().method() === 'POST');
  await input.press('Enter');
  expect((await sent).status()).toBe(200);
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Claude sagt (sonnet): Hallo Claude', { timeout: 30_000 });

  // The plan's limits came with the answer.
  await page.goto('/#/admin/ki/verbindungen');
  const limits = card.locator('.plan-limits');
  const row = (label: string) => limits.locator('.plan-limit').filter({ has: page.locator('.plan-limit-label', { hasText: new RegExp(`^${label.replace(/[()]/g, '\\$&')}$`) }) });
  await expect(row('5 Stunden')).toContainText('42 %');
  await expect(row('Woche')).toContainText('13 %');
  await page.getByRole('button', { name: 'Statistik', exact: true }).click();
  await expect(page.locator('.ai-stats-plan', { hasText: 'Mein Claude' }).locator('.plan-limits')).toBeVisible();
  await page.getByRole('button', { name: 'Verbindungen & Modelle' }).click();
  // On request the current values come from claude.ai (through the CLI), with the weekly limit of Opus alone.
  await limits.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(row('5 Stunden')).toContainText('37 %');
  await expect(row('Woche (Opus)')).toContainText('4 %');
});

test('Claude Code shows and installs an update', async () => {
  const panel = page.locator('[data-testid="claude-code"]');
  await expect(panel).toContainText('Version 2.1.300');
  await api.post('/_test/npm/version', { version: '2.1.301' });
  await panel.getByRole('button', { name: 'Nach Updates suchen' }).click();
  await expect(panel).toContainText('Update auf 2.1.301 verfügbar');
  await panel.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(panel).toContainText('Version 2.1.301', { timeout: 15_000 });
  await expect(panel.locator('.badge-ok')).toHaveText('aktuell');
});

test('only the owner sees the models of the Claude plan', async ({ browser }) => {
  await api.post('/admin/users', { username: 'bea', password: 'bea-password-260', capabilities: ['ai.use'] });
  const bea = await login(browser, 'bea', 'bea-password-260');
  const config = await (await bea.request.get('/api/v1/ai/config')).json();
  expect(config.models.map((m: { modelId: string }) => m.modelId)).not.toContain('sonnet');
  const mine = await api.get('/ai/config');
  expect(mine.models.map((m: { modelId: string }) => m.modelId)).toContain('sonnet');
  await bea.context().close();
});

test('the galaxy holds the new easter eggs and has five arms of themes', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  const canvas = p.locator('canvas.galaxy-canvas');
  await expect(canvas).toBeVisible();
  const labels = await canvas.evaluate((el) => (el as unknown as { galaxyNodes: () => { label: string }[] }).galaxyNodes().map((n) => n.label));
  for (const l of ['Resident Evil', 'K-Pop', 'ILLIT – Magnetic', 'Runeterra', 'Rusty Lake']) expect(labels).toContain(l);
  // The dust is drawn by WebGL on its own layer below the interactive canvas (hidden only when the shaders fail).
  expect(await p.locator('canvas.galaxy-layer').count()).toBe(2);
  await expect(p.locator('canvas.galaxy-layer').nth(1)).toBeVisible();
  await p.context().close();
});

test('the galaxy glows in the light as well: WebGL dust with clouds, tinted sky and a shining card', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'de-DE', colorScheme: 'light' })).newPage();
  await p.goto('/');
  await expect(p.locator('canvas.galaxy-canvas')).toBeVisible();
  await expect(p.locator('canvas.galaxy-layer').nth(1)).toBeVisible();
  // The back layer paints a tinted sky in the light: its corners are not empty.
  await expect
    .poll(() => p.locator('canvas.galaxy-layer').first().evaluate((el) => (el as HTMLCanvasElement).getContext('2d')!.getImageData(2, 2, 1, 1).data[3]))
    .toBeGreaterThan(0);
  expect(await p.locator('.card').evaluate((el) => getComputedStyle(el).boxShadow)).toContain('60px');
  await p.context().close();
});
