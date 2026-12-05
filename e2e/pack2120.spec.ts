import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch, webSearchIcon } from './web-search';

/**
 * 2.12: web search as a tool – the fake LLM calls web_search while thinking ("werkzeug" in the question),
 * the status line shows the search, the answer cites the sources; the admin chooses the kind of search.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => page.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

/** A fresh, empty chat (waits until the previous answer's extras no longer get in the way). */
async function newChat() {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await expect(page.locator('.ai-empty')).toBeVisible();
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await api.patch('/auth/me/settings', { ai: { greeting: true, webSearch: false, think: true, showReasoning: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await (await api.post('/admin/ai/connections', { name: 'Mock 2120', type: 'openai', baseUrl: `${base}/llm` })).json()).connection;
  const models = (await (await api.post(`/admin/ai/connections/${conn.id}/sync`)).json()).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, mode: 'tool' } });
});

test.afterAll(async () => {
  const s = await api.get('/admin/ai');
  for (const c of s.connections) if (c.name === 'Mock 2120') await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) await api.del(`/ai/chats/${c.id}`);
  await api.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
});

test('admin: the kind of web search', async () => {
  await page.goto('/#/admin/ki/websuche');
  // 2.18.1 (W-8): two options – a segmented control.
  const kind = page.getByRole('radiogroup', { name: 'Art der Websuche' });
  await expect(kind.getByRole('radio', { name: 'Das Modell sucht selbst' })).toHaveAttribute('aria-checked', 'true');
  await kind.getByRole('radio', { name: 'Einmal vor der Antwort' }).click();
  await expect.poll(async () => (await api.get('/admin/ai')).settings.webSearch.mode).toBe('before');
  await kind.getByRole('radio', { name: 'Das Modell sucht selbst' }).click();
  await expect.poll(async () => (await api.get('/admin/ai')).settings.webSearch.mode).toBe('tool');
});

test('2.26: admin sets how often the model may search (only when it searches by itself)', async () => {
  await page.goto('/#/admin/ki/websuche');
  const steps = page.getByLabel('Suchschritte je Antwort');
  const per = page.getByLabel('Suchen je Schritt');
  await expect(steps).toHaveValue('8');
  await expect(per).toHaveValue('3');
  await steps.fill('12');
  await steps.press('Enter');
  await per.fill('2');
  await per.press('Enter');
  await expect.poll(async () => (await api.get('/admin/ai')).settings.webSearch).toMatchObject({ searchSteps: 12, searchesPerStep: 2 });
  // One search before the answer: the limits do not apply, the fields are gone.
  const kind = page.getByRole('radiogroup', { name: 'Art der Websuche' });
  await kind.getByRole('radio', { name: 'Einmal vor der Antwort' }).click();
  await expect(steps).toHaveCount(0);
  await kind.getByRole('radio', { name: 'Das Modell sucht selbst' }).click();
  await expect(steps).toHaveValue('12');
  await api.put('/admin/ai/settings', { webSearch: { searchSteps: 8, searchesPerStep: 3 } });
});

test('the model searches by itself and cites what it found', async () => {
  await newChat();
  await setWebSearch(page, true);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Erzähl mit werkzeug mehr');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer.locator('.ai-markdown')).toContainText('Antwort mit Werkzeug: Erzähl mit werkzeug mehr');
  await expect(answer.locator('.ai-sources-note')).toContainText('Gesucht nach „mock suche“');
  await expect(answer.locator('.ai-sources-note')).toContainText('„mehr dazu“');
  await expect(answer.locator('.ai-source')).toHaveCount(4);
  await expect(answer.locator('.ai-markdown a.ai-cite')).toHaveCount(4);
  await expect(answer.locator('.ai-markdown a.ai-cite').nth(2)).toHaveAttribute('href', 'https://example.com/mehr-eins');
  // The thoughts of both turns are kept.
  await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-reasoning-body')).toContainText('Ich suche nach mock suche.');
  await expect(answer.locator('.ai-reasoning-body')).toContainText('Ich suche nach mehr dazu.');
  await setWebSearch(page, false);
});

test('an answer cut off at the token limit says so', async () => {
  await newChat();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Lange Antwort, abgeschnitten');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer.locator('.ai-markdown')).toContainText('Antwort auf: Lange Antwort, abgeschnitten');
  await expect(answer.locator('.ai-truncated')).toContainText('Token-Grenze');
});

test('text before a search folds into the steps, thinking again shows there too', async () => {
  await newChat();
  await setWebSearch(page, true);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Bitte mit werkzeug zwischentext');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator(':scope > .ai-markdown')).toContainText('Antwort mit Werkzeug');
  // 2.15.0 (like ChatGPT): the text before the search folds into the steps once the answer goes on.
  const order = await answer.evaluate((el) => [...el.children].map((c) => (c.classList.contains('ai-reasoning') ? 'thoughts' : c.classList.contains('ai-markdown') ? 'text' : null)).filter(Boolean));
  expect(order).toEqual(['thoughts', 'text']);
  await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-tl-step.is-note')).toHaveText('Ich schaue kurz nach.');
  await expect(answer.locator('.ai-tl-step.is-search')).toContainText('Gesucht nach „mock suche“');
  await expect(answer.locator('.ai-reasoning-body')).toContainText('Die Quellen passen.');
  await setWebSearch(page, false);
});
