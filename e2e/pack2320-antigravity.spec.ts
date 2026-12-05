import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.32 Paket G: Gemini plan through the Antigravity CLI (the test server's release list points at itself; with
 * AI_MOCK=1 the "installation" writes a fake CLI that speaks ACP): connection dialog with the risk note, install from
 * the sign-in, sign-in with the code from Google, models, an answer with one of our tools through the bridge (card),
 * limits (/usage), update, only for the owner, test mode "Alle", uninstall.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = 'docs/plans/2026-11-26-2.32/screens';
let page: Page;
let vault = '';
let connId = '';

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => page.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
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
  await api.post('/_test/agy/version', { version: '1.5.18' });
  await page.request.put('/api/v1/admin/ai/settings', { headers: CSRF, data: { enabled: true, rateLimitPerMinute: 600, tools: { vaultEnabled: true } } });
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, toolsVault: true } });
  vault = (await (await api.post('/vaults', { name: 'Gemini 2320' })).json()).vault.id;
});

test.afterAll(async () => {
  for (const c of (await api.get('/admin/ai')).connections.filter((c: { type: string }) => c.type === 'antigravity')) await api.del(`/admin/ai/connections/${c.id}`);
  if (vault) await api.del(`/vaults/${vault}`);
  await page.context().close();
});

test('Gemini plan: dialog with the risk note, install from the sign-in, sign in with the code, models', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  await page.getByLabel('Anbieter').selectOption('antigravity');
  await expect(page.getByLabel('API-Schlüssel')).toBeHidden();
  await expect(page.getByLabel('Basis-URL')).toBeHidden();
  const modal = page.locator('.modal', { has: page.getByLabel('Anbieter') });
  await expect(modal).toContainText('Antigravity CLI von Google');
  await expect(modal.locator('.ai-test-warning')).toContainText('Software von Dritten');
  await expect(page.getByLabel('Gehört zu')).toContainText(`@${admin.username}`);
  await expect(modal.locator('[data-testid="antigravity"]')).toContainText('nicht installiert');
  if (process.env.SCREENS) await modal.screenshot({ path: `${SHOTS}/agy-dialog.png` });
  await page.getByLabel('Name', { exact: true }).fill('Mein Gemini');
  await page.getByRole('button', { name: 'Speichern' }).click();

  const dialog = page.locator('.modal', { hasText: 'Bei Google anmelden' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Anmeldeseite öffnen' })).toBeDisabled();
  await dialog.getByRole('button', { name: /Antigravity CLI installieren/ }).click();
  await expect(dialog.getByRole('button', { name: 'Anmeldeseite öffnen' })).toBeEnabled({ timeout: 15_000 });
  page.context().once('page', (p) => void p.close());
  await dialog.getByRole('button', { name: 'Anmeldeseite öffnen' }).click();
  await expect(dialog.getByRole('button', { name: 'Anmeldeseite erneut öffnen' })).toBeVisible();
  if (process.env.SCREENS) await dialog.screenshot({ path: `${SHOTS}/agy-signin.png` });
  await dialog.getByLabel('Code von Google').fill('mock-code');
  await dialog.getByRole('button', { name: 'Verbinden' }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });

  const card = page.locator('[data-connection="Mein Gemini"]');
  await expect(card).toContainText('Bei Google angemeldet');
  await expect(card).toContainText(/nur für admin/i);
  await expect(page.locator('[data-testid="antigravity"]')).toContainText('Version 1.5.18');
  await expect(page.locator('[data-model="gemini-4-carbon"]')).toBeVisible();
  await expect(page.locator('[data-model="claude-opus-5-5"]')).toContainText(/nur für admin/i);
  // Thinking levels are no models of their own: "gemini-4-neon-high" etc. become "gemini-4-neon".
  await expect(page.locator('[data-model="gemini-4-neon-high"]')).toHaveCount(0);
  // The plan's limits (agy /usage): Gemini as the main windows, Claude/GPT below.
  await expect(card.getByRole('meter', { name: 'Limit Gemini: 5 Stunden' })).toHaveAttribute('aria-valuenow', '60');
  await expect(card.getByRole('meter', { name: 'Limit Claude/GPT: Woche' })).toHaveAttribute('aria-valuenow', '0');
  if (process.env.SCREENS) await page.locator('.settings-content, main').first().screenshot({ path: `${SHOTS}/agy-card.png` });
  expect(JSON.stringify(await api.get('/admin/ai'))).not.toContain('mock-code');
  connId = (await api.get('/admin/ai')).connections.find((c: { name: string }) => c.name === 'Mein Gemini').id;
});

test('an answer runs through the CLI; our tool goes through the bridge and asks with a card', async () => {
  const model = (await api.get('/admin/ai')).models.find((m: { modelId: string; connectionId: string }) => m.modelId === 'gemini-4-carbon' && m.connectionId === connId);
  await api.patch(`/admin/ai/models/${model.id}`, { enabled: true });
  const chat = (await (await api.post('/ai/chats', { modelId: model.id })).json()).chat;
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Hallo Gemini');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Gemini sagt (gemini-4-carbon): Hallo Gemini', { timeout: 30_000 });
  // Our tool (note_write asks first): the CLI calls it through the bridge, the card shows, the note is written.
  await input.fill('ruf note_write {"vault":"Gemini 2320","path":"Von Gemini.md","content":"Hallo aus dem Abo"}');
  await input.press('Enter');
  const cardEl = page.getByRole('group', { name: /Freigabe für/ });
  await expect(cardEl).toBeVisible({ timeout: 30_000 });
  await cardEl.getByRole('button', { name: 'Erlauben', exact: true }).click();
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
  await expect(answer.locator('.ai-markdown', { hasText: /^Werkzeug-Antwort/ })).toContainText('Von Gemini.md');
  expect(JSON.stringify((await (await page.request.get(`/api/v1/vaults/${vault}/tree`)).json()).entries)).toContain('Von Gemini.md');
  // A picture of the CLI's image tool (G-21/G-23/G-24): attached as WebP under the name without the timestamp, the
  // text names it so and shows no path of the server.
  await input.fill('Mach ein bild vom Wal');
  await input.press('Enter');
  const pic = page.locator('.ai-msg-assistant').last();
  await expect(pic).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
  await expect(pic.locator('.ai-markdown').last()).toContainText('Bild: wal.webp');
  await expect(pic).not.toContainText('file://');
  await expect(pic).not.toContainText('antigravity/accounts');
  const stored = (await (await page.request.get(`/api/v1/ai/chats/${chat.id}`)).json()).chat.messages.at(-1);
  expect(stored.attachments.map((a: { name: string }) => a.name)).toEqual(['wal.webp']);
  expect(stored.content).toContain('`wal.webp`');
  // G-25: the CLI's image tool is a step with the picture's name.
  expect(stored.extra.steps.find((s: { source?: string }) => s.source === 'agy')).toMatchObject({ tool: 'image-generator', state: 'done', summary: 'Bild erzeugt: wal.webp' });
});

test('the CLI shows and installs an update', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  const panel = page.locator('[data-testid="antigravity"]');
  await expect(panel).toContainText('Version 1.5.18');
  await api.post('/_test/agy/version', { version: '1.6.0' });
  await panel.getByRole('button', { name: 'Nach Updates suchen' }).click();
  await expect(panel).toContainText('Update auf 1.6.0 verfügbar');
  await panel.getByRole('button', { name: 'Aktualisieren' }).click();
  await expect(panel).toContainText('Version 1.6.0', { timeout: 15_000 });
});

test('only the owner sees the models; test mode "Alle" opens them to users with access', async ({ browser }) => {
  await api.post('/admin/users', { username: 'gina', password: 'gina-password-2320', capabilities: ['ai.use'] });
  const gina = await login(browser, 'gina', 'gina-password-2320');
  const ids = async () => ((await (await gina.request.get('/api/v1/ai/config')).json()).models as { modelId: string }[]).map((m) => m.modelId);
  expect(await ids()).not.toContain('gemini-4-carbon');
  expect((await api.patch(`/admin/ai/connections/${connId}`, { sharedAll: true, ownerId: null })).status()).toBe(200);
  expect(await ids()).toContain('gemini-4-carbon');
  // Back to one owner (signs out: a plan belongs to one person).
  await api.patch(`/admin/ai/connections/${connId}`, { sharedAll: false, ownerId: (await api.get('/auth/me')).user.id });
  expect(await ids()).not.toContain('gemini-4-carbon');
  await gina.context().close();
});

test('uninstalling removes the CLI and signs the connections out', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  const panel = page.locator('[data-testid="antigravity"]');
  await panel.getByRole('button', { name: 'Antigravity CLI deinstallieren' }).click();
  await page.getByRole('button', { name: 'Deinstallieren' }).last().click();
  await expect(panel).toContainText('nicht installiert');
  await expect(page.locator('[data-connection="Mein Gemini"]')).toContainText('Nicht bei Google angemeldet');
});
