import { expect, test, type Browser, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25, Prüfrunde „Funktion“: faults found while playing the shared chats through in the real app.
 * R3-F05: moving between an own chat and a chat shared with the user asked for the shared chat's knowledge (404 in
 * the console). R3-F06: the share dialog put the focus on "Fertig" instead of the search field (typing went nowhere).
 */

test.describe.configure({ mode: 'serial' });
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
/** A test user of this spec only (test values for the local E2E server). */
const PIA = { username: 'f2250-pia', password: 'f2250-pia-test-pass', displayName: 'Pia Funk' };

let ownerCtx: BrowserContext;
let piaCtx: BrowserContext;
let a: Page;
let p: Page;
let piaId = '';
let connection = '';
let shared = '';
let own = '';
const notFound: string[] = [];

const apiOf = (pg: Page) => ({
  get: async (url: string) => (await pg.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await pg.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => pg.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => pg.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => pg.request.delete(`/api/v1${url}`, { headers: CSRF }),
});

async function signIn(browser: Browser, user: { username: string; password: string }): Promise<[BrowserContext, Page]> {
  const c = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  const pg = await c.newPage();
  pg.on('pageerror', (e) => {
    throw e;
  });
  pg.on('response', (r) => {
    if (r.status() === 404 && r.url().includes('/api/v1/ai/')) notFound.push(`${r.request().method()} ${new URL(r.url()).pathname}`);
  });
  await pg.goto('/');
  await pg.getByLabel('Benutzername').fill(user.username);
  await pg.getByLabel('Passwort').fill(user.password);
  await pg.getByRole('button', { name: 'Anmelden' }).click();
  await expect(pg.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await apiOf(pg).patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  return [c, pg];
}

async function ask(pg: Page, text: string) {
  const input = pg.getByLabel('Nachricht an die KI');
  await input.fill(text);
  await input.press('Enter');
  await expect(pg.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  [ownerCtx, a] = await signIn(browser, admin);
  const api = apiOf(a);
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  const base = new URL('/api/v1/_test', a.url()).href;
  connection = (await api.post('/admin/ai/connections', { name: 'Mock F2250', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${connection}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  for (const u of (await api.get('/admin/users')).users as { id: string; username: string }[]) if (u.username === PIA.username) await api.del(`/admin/users/${u.id}`);
  piaId = (await api.post('/admin/users', { ...PIA, capabilities: ['ai.use'] })).user.id;
  [piaCtx, p] = await signIn(browser, PIA);
});

test.afterAll(async () => {
  const api = apiOf(a);
  if (shared) await api.del(`/ai/chats/${shared}`);
  if (piaId) await api.del(`/admin/users/${piaId}`);
  if (connection) await api.del(`/admin/ai/connections/${connection}`);
  await piaCtx?.close();
  await ownerCtx?.close();
});

test('R3-F06: the share dialog takes the typing in its search field', async () => {
  shared = (await apiOf(a).post('/ai/chats', { title: 'Geteilt F2250' })).chat.id;
  await a.goto(`/#/ai/${shared}`);
  await ask(a, 'Erste Frage F2250');
  await a.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await a.getByRole('menuitem', { name: 'Teilen …' }).click();
  const dialog = a.getByRole('dialog', { name: 'Chat teilen' });
  const search = dialog.getByLabel('Benutzer oder Gruppe suchen');
  await expect(search).toBeEnabled();
  await expect(search).toBeFocused();
  await a.keyboard.type('f2250-pi');
  await a.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: `${PIA.displayName} entfernen` })).toBeVisible();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
});

test('R3-F05: from an own chat to a shared one and back – no request for the shared chat\'s knowledge', async () => {
  own = (await apiOf(p).post('/ai/chats', {})).chat.id;
  await p.goto(`/#/ai/${own}`);
  await ask(p, 'Eigene Frage F2250');
  await p.goto(`/#/ai/${shared}`);
  await expect(p.locator('.ai-share-banner')).toBeVisible();
  await p.goto(`/#/ai/${own}`);
  await expect(p.locator('.ai-share-banner')).toHaveCount(0);
  await expect(p.getByLabel('Nachricht an die KI')).toBeEnabled();
  // Reload on the own chat: the store may still hold the shared chat for a moment.
  await p.reload();
  await expect(p.getByLabel('Nachricht an die KI')).toBeEnabled();
  await p.goto(`/#/ai/${shared}`);
  await expect(p.locator('.ai-share-banner')).toBeVisible();
  await p.waitForTimeout(500);
  expect(notFound.filter((x) => x.includes(`/ai/chats/${shared}/knowledge`))).toEqual([]);
});
