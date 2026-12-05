import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch } from './web-search';

/**
 * 2.16.0: the Claude plan with all tools (fake Claude Code CLI with AI_MOCK=1, which asks the server's MCP bridge like
 * the real one): notes with the approval card, the web search while thinking, the steps and the AI panel in the vault.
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

let vault = '';
let conn = '';
let before = new Set<string>();

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false, statusMessages: true, showReasoning: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, mode: 'tool' } });
  // Claude Code from the fake registry (the fake CLI), signed in with the code of the fake.
  await api.post('/admin/ai/claude-code/install');
  await expect.poll(async () => (await api.get('/admin/ai/claude-code')).installed, { timeout: 30_000 }).toBeTruthy();
  conn = (await api.post('/admin/ai/connections', { name: 'Claude 2160', type: 'claude-code', baseUrl: 'https://claude.ai' })).connection.id;
  await api.post(`/admin/ai/connections/${conn}/claude/login/start`);
  await api.post(`/admin/ai/connections/${conn}/claude/login/complete`, { code: 'mock-code' });
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${models.find((m) => m.modelId === 'sonnet')!.id}`, { enabled: true, isDefault: true, thinking: true });
  vault = (await api.post('/vaults', { name: 'Claude 2160' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: 'Reise.md', type: 'file', content: '# Reise\nFähre ab Kiel, dann Zug nach Bodø.\n' });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  await api.del(`/admin/ai/connections/${conn}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  // Later specs expect Claude Code not to be installed (pack260 installs it through the UI).
  await api.del('/admin/ai/claude-code');
  await api.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
});

test('the Claude plan has the tools: chip, steps, approval card, a note written', async () => {
  await page.goto('/#/ai');
  const chip = page.locator('.ai-tools-chip');
  await expect(chip).toBeVisible();
  await expect(chip).toHaveAttribute('title', 'Werkzeuge für deine Fragen');
  await expect(chip.locator('[data-tool="vault"]')).toHaveCount(1);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('zwischentext ruf vault_list {"vault":"Claude 2160"}; ruf note_write {"vault":"Claude 2160","path":"Von Claude.md","content":"Hallo aus Claude Code"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  // While Claude Code waits for the OK: steps (the text before the first tool), the newest text, the card, the status line.
  await expect(answer.locator('.ai-approval')).toBeVisible();
  await expect(answer.locator('.ai-approval-tool')).toHaveText('Notiz schreiben');
  await expect(answer.locator(':scope > .ai-markdown')).toHaveText(['Ich rufe note_write auf.']);
  await expect(answer.locator('.ai-reasoning.is-live .ai-tl-step.is-note')).toHaveText('Ich rufe vault_list auf.');
  await expect(answer.locator('.ai-thinking')).toContainText('Wartet auf deine Freigabe');
  await answer.getByRole('button', { name: 'Erlauben', exact: true }).click();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator(':scope > .ai-markdown')).toHaveCount(1);
  await expect(answer.locator(':scope > .ai-markdown')).toContainText('Werkzeug-Antwort');
  await expect(answer.locator('.ai-reasoning-toggle')).toContainText(/Hat \d+ s gearbeitet · 2 Werkzeuge/);
  // Our note tools with their names (2.16.0), durations in the language of the interface.
  if ((await answer.locator('.ai-reasoning-toggle').getAttribute('aria-expanded')) !== 'true') await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-tl-name')).toHaveText(['Notizen auflisten', 'Notiz schreiben']);
  await expect(answer.locator('.ai-tl-ms').first()).toHaveText(/^(< )?\d+,\d s$/);
  expect((await api.get(`/vaults/${vault}/content?path=${encodeURIComponent('Von Claude.md')}`)).content).toBe('Hallo aus Claude Code');
});

test('the Claude plan searches the web while thinking and cites the sources', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await setWebSearch(page, true);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Erzähl mit werkzeug zwischentext mehr');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator(':scope > .ai-markdown')).toContainText('Antwort mit Werkzeug');
  await expect(answer.locator('.ai-markdown a.ai-cite').first()).toBeVisible();
  await expect(answer.locator('.ai-sources-note')).toContainText('Gesucht nach „mock suche“');
  await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-tl-step.is-note')).toHaveText('Ich schaue kurz nach.');
  await expect(answer.locator('.ai-tl-step.is-search')).toContainText('Gesucht nach „mock suche“');
  await expect(answer.locator('.ai-reasoning-body')).toContainText('Die Quellen passen.');
  await setWebSearch(page, false);
});

test('the AI panel in the vault: Claude reads the note with a tool', async () => {
  await page.goto('/');
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await page.reload();
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  await expect(panel).toBeVisible();
  // Wide enough: the editor moves aside instead of being covered by the panel (2.16.0).
  // (after the slide-in, 2.16.0)
  await expect
    .poll(async () => (await page.locator('.view-content').evaluate((el) => el.getBoundingClientRect().right)) - (await panel.evaluate((el) => el.getBoundingClientRect().left)))
    .toBeLessThanOrEqual(1);
  const input = panel.getByLabel('Nachricht an die KI');
  await input.fill('ruf vault_read {"vault":"Claude 2160","path":"Reise.md"}');
  await input.press('Enter');
  const answer = panel.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator(':scope > .ai-markdown')).toContainText('Zug nach Bodø');
  await expect(answer.locator('.ai-reasoning-toggle')).toContainText('1 Werkzeug');
});

test('the AI panel can be dragged wider and slides in and out', async () => {
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await page.reload();
  await page.evaluate(() => localStorage.removeItem('vault.width.aiPanel'));
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(380);
  await expect.poll(() => panel.evaluate((el) => el.getAnimations().length)).toBe(0);
  // The grip at its left edge, like the side columns: wider, kept per device, the editor moves along.
  const grip = page.getByRole('separator', { name: 'Breite des KI-Panels ändern' });
  const box = (await grip.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x - 96, box.y + 100, { steps: 6 });
  await page.mouse.up();
  await expect.poll(() => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(480);
  expect(await page.evaluate(() => localStorage.getItem('vault.width.aiPanel'))).toBe('480');
  const editorRight = await page.locator('.view-content').evaluate((el) => el.getBoundingClientRect().right);
  expect(editorRight).toBeLessThanOrEqual((await panel.evaluate((el) => el.getBoundingClientRect().left)) + 1);
  // Closing slides it out (still there for a moment, inert), then it is gone; it opens with the width it had.
  await panel.getByRole('button', { name: 'KI-Panel schließen' }).click();
  await expect(page.locator('.ai-vault-panel.is-closing')).toHaveCount(1);
  await expect(page.locator('.ai-vault-panel')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect.poll(() => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(480);
  await grip.dblclick();
  await expect.poll(() => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(380);
});
