import { expect, test, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch, webSearchIcon } from './web-search';

/**
 * 2.4: Ask AI with the fake LLM and fake SearXNG of the test server (AI_MOCK=1): dialog layout, thoughts,
 * web search with sources, follow-up questions, memory, temporary chats, edited answers, copies,
 * suggestions, admin settings.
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

async function send(text: string) {
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill(text);
  await input.press('Enter');
}

const lastAnswer = () => page.locator('.ai-msg-assistant').last();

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
  await api.patch('/auth/me/settings', { ai: { greeting: true, memory: true, memoryAuto: false, followUps: true, webSearch: false, think: true, showReasoning: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await (await api.post('/admin/ai/connections', { name: 'Mock 240', type: 'openai', baseUrl: `${base}/llm` })).json()).connection;
  const models = (await (await api.post(`/admin/ai/connections/${conn.id}/sync`)).json()).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { memory: true, followUps: true, webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, queryGeneration: true, mode: 'before' } });
});

test.afterAll(async () => {
  const s = await api.get('/admin/ai');
  for (const c of s.connections) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) await api.del(`/ai/chats/${c.id}`);
  await api.del('/ai/memories');
  await api.put('/admin/ai/settings', { webSearch: { enabled: false, url: '' } });
});

test('admin: thinking column and web search settings', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  // Recognised by name as a reasoning model.
  await expect(page.getByRole('switch', { name: 'mock-reasoner kann nachdenken' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'mock-model kann nachdenken' })).not.toBeChecked();
  await page.getByRole('button', { name: 'Websuche', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Websuche aktivieren' })).toBeChecked();
  await page.getByRole('button', { name: 'Testen', exact: true }).last().click();
  await expect(page.getByText('SearXNG funktioniert: 2 Treffer')).toBeVisible();
  // Engines of the instance: a click adds one to the setting (the API ignores the GUI's cookie choice).
  await page.getByRole('button', { name: 'Verfügbare laden' }).click();
  await page.locator('.ai-engine-list .ai-chip', { hasText: 'bing' }).click();
  await expect(page.locator('.ai-engine-list .ai-chip.is-on')).toHaveText('bing');
  await expect.poll(async () => (await api.get('/admin/ai')).settings.webSearch.engines).toBe('bing');
  await page.locator('.ai-engine-list .ai-chip', { hasText: 'bing' }).click();
  await expect.poll(async () => (await api.get('/admin/ai')).settings.webSearch.engines).toBe('');
  // The model dialog: content with padding, buttons in the footer.
  await page.getByRole('button', { name: 'Verbindungen & Modelle' }).click();
  await page.getByRole('button', { name: 'mock-reasoner einstellen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.modal-body')).toBeVisible();
  await expect(dialog.locator('.modal-footer').getByRole('button', { name: 'Fertig' })).toBeVisible();
  await expect(dialog.getByRole('switch', { name: 'Kann nachdenken' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
});

test('empty chat: suggestions fill the input, chat settings have the dialog layout', async () => {
  await newChat();
  await page.locator('.ai-suggestion', { hasText: 'Erkläre mir ein Konzept einfach' }).click();
  await expect(page.getByLabel('Nachricht an die KI')).toHaveValue('Erkläre mir ein Konzept einfach');
  await page.getByLabel('Nachricht an die KI').press('Enter');
  await expect(lastAnswer().locator('.ai-markdown')).toHaveText('Antwort auf: Erkläre mir ein Konzept einfach');

  await page.getByRole('button', { name: 'Chat-Einstellungen' }).click();
  const dialog = page.getByRole('dialog');
  const body = dialog.locator('.modal-body');
  await expect(body).toBeVisible();
  expect(await body.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft))).toBeGreaterThanOrEqual(16);
  await expect(dialog.locator('.modal-footer').getByRole('button', { name: 'Fertig' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('follow-up questions are sent with a click', async () => {
  const items = lastAnswer().locator('.ai-followup');
  await expect(items).toHaveCount(3);
  await items.first().click();
  await expect(page.locator('.ai-msg-user .ai-bubble').last()).toHaveText('Folgefrage eins?');
  await expect(lastAnswer().locator('.ai-markdown')).toHaveText('Antwort auf: Folgefrage eins?');
  // Only the last answer offers follow-ups.
  await expect(page.locator('.ai-followups')).toHaveCount(1);
});

test('thoughts of reasoning models are shown collapsed', async () => {
  // Other specs on the shared server switch the admin's default off (pack2182-w*): back to the default "think".
  await api.patch('/auth/me/settings', { ai: { think: true } });
  await newChat();
  await page.reload();
  await expect(page.getByRole('button', { name: /^Nachdenken/ })).toHaveCount(0);
  await page.getByRole('button', { name: /Modell wählen/ }).click();
  await page.locator('.context-menu').getByText('mock-reasoner').click();
  const think = page.getByRole('button', { name: /^Nachdenken/ });
  await expect(think).toHaveAttribute('aria-pressed', 'true');
  await send('Bitte denk gut nach');
  const toggle = lastAnswer().locator('.ai-reasoning-toggle');
  await expect(toggle).toContainText(/Hat \d+ s nachgedacht/);
  await expect(lastAnswer().locator('.ai-markdown').last()).toHaveText('Antwort auf: Bitte denk gut nach');
  await expect(lastAnswer().locator('.ai-reasoning-body')).toHaveCount(0);
  await toggle.click();
  await expect(lastAnswer().locator('.ai-reasoning-body')).toContainText('Ich überlege kurz, was gemeint ist.');
  // Switching thinking off is sent with the question.
  await think.click();
  await expect(think).toHaveAttribute('aria-pressed', 'false');
});

test('web search shows sources and links citations', async () => {
  await newChat();
  await setWebSearch(page, true);
  await send('Was gibt es Neues?');
  const answer = lastAnswer();
  await expect(answer.locator('.ai-markdown')).toContainText('Antwort auf: Was gibt es Neues?');
  await expect(answer.locator('.ai-sources-note')).toContainText('Gesucht nach „mock suche“');
  await expect(answer.locator('.ai-source')).toHaveCount(2);
  await expect(answer.locator('.ai-source').first()).toContainText('Erste Quelle');
  await expect(answer.locator('.ai-source').first()).toContainText('example.com');
  const cite = answer.locator('.ai-markdown a.ai-cite');
  await expect(cite).toHaveText('1');
  await expect(cite).toHaveAttribute('href', 'https://example.com/eins');
  await expect(page.locator('.ai-msg-user .ai-msg-flags').last()).toContainText('Mit Websuche');
  await setWebSearch(page, false);
});

test('memory: learned from a chat, undone, managed in the settings', async () => {
  await newChat();
  await send('Merk dir: ich heiße Testi');
  const note = lastAnswer().locator('.ai-remembered');
  await expect(note).toContainText('Gemerkt: Der Nutzer heißt Testi.');
  // The next chat knows it.
  await newChat();
  await send('Wer bin ich?');
  await expect(lastAnswer().locator('.ai-markdown')).toHaveText('Antwort auf: Wer bin ich? (Ich weiß: Testi)');

  // Managed in the settings: edit and delete.
  await newChat();
  await send('Merk dir: ich heiße Undo');
  await expect(lastAnswer().locator('.ai-remembered')).toContainText('Der Nutzer heißt Undo.');
  await lastAnswer().locator('.ai-remembered').getByRole('button', { name: 'Rückgängig' }).click();
  await expect(lastAnswer().locator('.ai-remembered')).toHaveCount(0);
  await newChat();
  await send('Merk dir: ich heiße Zweitname');
  await lastAnswer().getByRole('button', { name: 'Gedächtnis verwalten' }).click();
  // 2.21: in groups by category (each its own list).
  const list = page.getByRole('group', { name: 'Einträge im Gedächtnis' });
  await expect(list.locator('li')).toHaveCount(2);
  await expect(list).not.toContainText('Undo');
  const testi = list.locator('li', { hasText: 'Der Nutzer heißt Testi.' });
  await expect(testi.locator('.badge')).toHaveText('gelernt');
  await testi.getByRole('button', { name: 'Eintrag bearbeiten' }).click();
  await list.getByRole('textbox', { name: 'Eintrag bearbeiten' }).fill('Der Nutzer heißt Tessa.');
  await list.getByRole('textbox', { name: 'Eintrag bearbeiten' }).press('Enter');
  await expect(list).toContainText('Der Nutzer heißt Tessa.');
  await list.locator('li', { hasText: 'Zweitname' }).getByRole('button', { name: 'Eintrag löschen' }).click();
  await expect(list.locator('li')).toHaveCount(1);
  await page.getByLabel('Neuer Eintrag').fill('Ich mag kurze Antworten.');
  await page.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect(list.locator('li')).toHaveCount(2);
  const memories = (await api.get('/ai/memories')).memories.map((m: { content: string }) => m.content);
  expect(memories.sort()).toEqual(['Der Nutzer heißt Tessa.', 'Ich mag kurze Antworten.']);
  // Switched off: not given to the model.
  await page.getByRole('switch', { name: 'Gedächtnis verwenden' }).click();
  await expect(page.getByRole('switch', { name: 'Gedächtnis verwenden' })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await newChat();
  await send('Wer bin ich jetzt?');
  await expect(lastAnswer().locator('.ai-markdown')).toHaveText('Antwort auf: Wer bin ich jetzt?');
  await api.patch('/auth/me/settings', { ai: { memory: true } });
});

test('a temporary chat is not listed and deleted when left', async () => {
  await newChat();
  await page.getByRole('button', { name: 'Temporärer Chat' }).click();
  // The ghost switch turns into the "Temporär" pill at the right of the header (2.8.2).
  await expect(page.getByRole('button', { name: 'Temporärer Chat' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ai-header .ai-temp-toggle.is-on')).toHaveText('Temporär');
  await send('Ganz geheim');
  await expect(lastAnswer().locator('.ai-markdown')).toContainText('Antwort auf: Ganz geheim');
  const id = page.url().split('/').pop()!;
  await expect(page.locator('.ai-header .ai-temp-toggle.is-static')).toHaveText('Temporär');
  await expect(page.locator('.ai-chat-item', { hasText: 'Ganz geheim' })).toHaveCount(0);
  expect((await api.get('/ai/chats')).chats.some((c: { id: string }) => c.id === id)).toBe(false);
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect.poll(async () => (await page.request.get(`/api/v1/ai/chats/${id}`)).status()).toBe(404);
  // The next new chat is a normal one again after leaving the chat view.
  await page.goto('/#/');
  await page.goto('/#/ai');
  await expect(page.locator('.ai-temp-toggle')).toHaveCount(0);
});

test('answers can be corrected, chats duplicated', async () => {
  await newChat();
  await send('Original');
  const answer = lastAnswer();
  await expect(answer.locator('.ai-markdown')).toContainText('Antwort auf: Original');
  await answer.hover();
  await answer.getByRole('button', { name: 'Antwort bearbeiten' }).click();
  await answer.getByLabel('Antwort bearbeiten').fill('Korrigierte Antwort');
  await answer.getByRole('button', { name: 'Speichern' }).click();
  await expect(answer.locator('.ai-markdown')).toHaveText('Korrigierte Antwort');
  await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
  await page.locator('.context-menu').getByText('Duplizieren').click();
  await expect(page.locator('.ai-chat-item.active')).toContainText('(Kopie)');
  await expect(lastAnswer().locator('.ai-markdown')).toHaveText('Korrigierte Antwort');
});

test('a setting typed and closed with Esc is kept', async () => {
  await page.goto('/#/');
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Ask AI' }).click();
  await page.getByLabel('Über mich & Anweisungen').fill('Ich mag Beispiele.');
  // No blur: the dialog closes while the field still has the focus.
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-modal')).toHaveCount(0);
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.ai.systemPrompt).toBe('Ich mag Beispiele.');
  await api.patch('/auth/me/settings', { ai: { systemPrompt: '' } });
});

test('chat settings can be set before the first message', async () => {
  await newChat();
  await page.getByRole('button', { name: 'Chat-Einstellungen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Gilt für den neuen Chat');
  await dialog.getByLabel('System-Prompt').fill('Du bist ein Pirat.');
  await dialog.getByRole('tab', { name: 'Parameter' }).click();
  await dialog.getByLabel('Temperatur', { exact: true }).fill('0.3');
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByRole('button', { name: 'Chat-Einstellungen' })).toHaveClass(/active/);
  await send('Ahoi');
  await expect(lastAnswer().locator('.ai-markdown')).toContainText('Antwort auf: Ahoi');
  const last = (await api.get('/_test/llm/last')).last;
  expect(last.messages[0].content).toContain('Du bist ein Pirat.');
  expect(last.temperature).toBe(0.3);
  // Stored with the chat; the next new chat starts without them.
  await page.getByRole('button', { name: 'Chat-Einstellungen' }).click();
  await expect(page.getByRole('dialog').getByLabel('System-Prompt')).toHaveValue('Du bist ein Pirat.');
  await page.getByRole('dialog').getByRole('button', { name: 'Fertig' }).click();
  await newChat();
  await expect(page.getByRole('button', { name: 'Chat-Einstellungen' })).not.toHaveClass(/active/);
});
