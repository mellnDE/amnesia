import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.3: Ask AI with the fake LLM of the test server (AI_MOCK=1): administration, right, header icon,
 * Spotlight → chat, status line, variants, stop, attachments, sidebar, save as note, settings.
 */

const admin = seed.admin;
const userB = { username: 'aiuser', password: 'dev-aiuser-pass-5141' };
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

async function loginPage(browser: Browser, who = admin) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(who.username);
  await p.getByLabel('Passwort').fill(who.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const patchSettings = (data: unknown) => page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data });
const chats = async () => (await (await page.request.get('/api/v1/ai/chats')).json()).chats as { id: string; title: string; pinned: boolean; folderId: string | null }[];
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==', 'base64');

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  // Starts without connections whatever spec ran before on this server (a shard may run pack2180-live first).
  const left = (await (await page.request.get('/api/v1/admin/ai')).json()).connections as { id: string }[];
  for (const c of left) await page.request.delete(`/api/v1/admin/ai/connections/${c.id}`, { headers: CSRF });
  // The page read "AI available" at login: loaded again, it knows there is no model now.
  if (left.length) await page.reload();
  // Chats other specs left behind ("Mock Titel" from the mock model) would make the sidebar locators ambiguous.
  for (const c of await chats()) await page.request.delete(`/api/v1/ai/chats/${c.id}`, { headers: CSRF });
  await patchSettings({ overview: { searchMode: 'standard' }, ai: { spotlightEnter: true, greeting: true } });
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 230' } })).json()).vault.id;
  const made = await (await page.request.post('/api/v1/admin/users', { headers: CSRF, data: { ...userB, capabilities: [] } })).json();
  // Out of the default group: on a fresh server „Standard“ has Ask AI (2.25); this user starts without it.
  const def = (await (await page.request.get('/api/v1/admin/settings')).json()).settings.defaultGroupId;
  if (def && made.user?.id) await page.request.delete(`/api/v1/admin/groups/${def}/members/${made.user.id}`, { headers: CSRF });
});

test.afterAll(async () => {
  const s = await (await page.request.get('/api/v1/admin/ai')).json();
  for (const c of s.connections) await page.request.delete(`/api/v1/admin/ai/connections/${c.id}`, { headers: CSRF });
  for (const c of await chats()) await page.request.delete(`/api/v1/ai/chats/${c.id}`, { headers: CSRF });
});

test('admin connects an LLM and enables a model', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  await page.getByLabel('Anbieter').selectOption('openai');
  await page.getByLabel('Name', { exact: true }).fill('Testserver');
  await page.getByLabel('Basis-URL').fill(new URL('/api/v1/_test/llm', page.url()).href);
  await page.getByLabel('API-Schlüssel').fill('sk-test-geheim-1234');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.locator('[data-connection="Testserver"]')).toContainText('…1234');
  await expect(page.locator('[data-model="mock-model"]')).toBeVisible();
  // Nothing is enabled yet: no chat icon.
  await page.goto('/#/');
  await expect(page.getByRole('button', { name: 'Ask AI' })).toHaveCount(0);
  await page.goto('/#/admin/ki/verbindungen');
  await page.getByRole('switch', { name: 'mock-model aktivieren' }).click();
  await expect(page.getByRole('switch', { name: 'mock-model aktivieren' })).toBeChecked();
  await page.getByRole('switch', { name: 'mock-vision aktivieren' }).click();
  await expect(page.getByRole('switch', { name: 'mock-vision aktivieren' })).toBeChecked();
  // Recognised by name as able to see images; the admin could change it.
  await expect(page.getByRole('switch', { name: 'mock-vision kann Bilder sehen' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'mock-model kann Bilder sehen' })).not.toBeChecked();
  await page.getByRole('button', { name: 'mock-model als Standard' }).click();
  await expect(page.getByRole('button', { name: 'mock-model als Standard' })).toHaveAttribute('aria-pressed', 'true');
  // The key never reaches the browser.
  const admin = await (await page.request.get('/api/v1/admin/ai')).text();
  expect(admin).not.toContain('geheim');
});

test('only users with the right see Ask AI', async ({ browser }) => {
  const p = await loginPage(browser, userB);
  // 2.33: the archive is in the account menu; Ask AI would be in the app bar.
  await expect(p.getByRole('button', { name: 'Ask AI' })).toHaveCount(0);
  await p.getByRole('button', { name: 'Konto' }).first().click();
  await expect(p.getByRole('menuitem', { name: 'Archiv' })).toBeVisible();
  await p.keyboard.press('Escape');
  await p.goto('/#/ai');
  await expect(p.getByText('Keine Berechtigung')).toBeVisible();
  // Granted in the user dialog of the administration.
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Benutzer', exact: true }).click();
  await page.getByRole('row', { name: 'aiuser bearbeiten' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('switch', { name: 'Ask AI verwenden' }).click();
  await expect(dialog.getByRole('switch', { name: 'Ask AI verwenden' })).toBeChecked();
  await expect.poll(async () => (await (await page.request.get('/api/v1/admin/users')).json()).users.find((u: any) => u.username === 'aiuser').capabilities).toContain('ai.use');
  await page.keyboard.press('Escape');
  await p.goto('/#/');
  await p.reload();
  await expect(p.getByRole('button', { name: 'Ask AI' })).toBeVisible();
  await p.close();
});

test('the header icon opens an empty chat with the greeting of the start page', async () => {
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await expect(page.locator('.ai-greeting .greeting-text')).toContainText(/admin/i);
  await expect(page.getByLabel('Nachricht an die KI')).toBeVisible();
  await expect(page.getByRole('button', { name: /Modell wählen: Mock-model|Modell wählen: mock-model/i })).toBeVisible();
});

test('Enter in Spotlight hands the question to the chat', async () => {
  await page.goto('/#/');
  await page.keyboard.press('ControlOrMeta+Shift+k');
  const spot = page.locator('.spotlight');
  await spot.getByLabel('Vaults durchsuchen').fill('Wie spät ist es auf dem Mars?');
  await expect(spot.locator('.spotlight-ai')).toContainText('Wie spät ist es auf dem Mars?');
  // Record whether the chat input glides in from the search field.
  await page.evaluate(() => {
    const w = window as unknown as { glided?: boolean };
    new MutationObserver(() => {
      if (document.querySelector('.ai-composer.from-spotlight')) w.glided = true;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  });
  await spot.getByLabel('Vaults durchsuchen').press('Enter');
  await expect(page).toHaveURL(/#\/ai\/[\w-]+$/);
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await expect(page.locator('.ai-msg-user .ai-bubble')).toHaveText('Wie spät ist es auf dem Mars?');
  // Status line until the first token (the fake model waits 400 ms).
  await expect(page.locator('.ai-status')).toBeVisible();
  await expect(page.locator('.ai-msg-assistant .ai-markdown')).toHaveText('Antwort auf: Wie spät ist es auf dem Mars?');
  expect(await page.evaluate(() => (window as unknown as { glided?: boolean }).glided)).toBe(true);
  await expect(page.locator('.ai-chat-item.active')).toContainText('Mock Titel');
});

test('regenerate and edit create variants', async () => {
  const answer = page.locator('.ai-msg-assistant').last();
  await answer.hover();
  await answer.getByRole('button', { name: 'Antwort neu erzeugen' }).click();
  await page.locator('.context-menu').getByText('Mit mock-vision').click();
  await expect(answer.locator('.ai-variant-count')).toHaveText('2/2');
  await answer.getByRole('button', { name: 'Vorherige Variante' }).click();
  await expect(answer.locator('.ai-variant-count')).toHaveText('1/2');

  const question = page.locator('.ai-msg-user').last();
  await question.hover();
  await question.getByRole('button', { name: 'Nachricht bearbeiten' }).click();
  await question.getByLabel('Nachricht bearbeiten').fill('Und auf der Venus?');
  await question.getByRole('button', { name: 'Senden' }).click();
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Und auf der Venus?');
  await expect(page.locator('.ai-msg-user .ai-variant-count')).toHaveText('2/2');
});

test('a running answer can be stopped', async () => {
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Erzähl bitte langsam');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant.is-streaming .ai-markdown')).toContainText('weiter');
  await page.getByRole('button', { name: 'Antwort stoppen' }).click();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'stopped');
  await expect(page.locator('.ai-stopped')).toHaveText('Gestoppt');
});

test('images go to vision models, text files as context', async () => {
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await page.getByRole('button', { name: /Modell wählen/ }).click();
  await page.locator('.context-menu').getByText('mock-vision').click();
  await page.locator('.ai-composer input[type=file]').setInputFiles([
    { name: 'punkt.png', mimeType: 'image/png', buffer: PNG },
    { name: 'liste.md', mimeType: 'text/markdown', buffer: Buffer.from('- Milch\n- Brot') },
  ]);
  await expect(page.locator('.ai-composer .ai-attachment:not(.is-busy)')).toHaveCount(2);
  await page.getByLabel('Nachricht an die KI').fill('Was siehst du?');
  await page.getByLabel('Nachricht an die KI').press('Enter');
  await expect(page.locator('.ai-msg-assistant .ai-markdown')).toHaveText('Antwort auf: Was siehst du?');
  await expect(page.locator('.ai-msg-user .ai-attachment img')).toBeVisible();
  const last = (await (await page.request.get('/api/v1/_test/llm/last')).json()).last;
  const content = last.messages.at(-1).content;
  expect(content.find((p: any) => p.type === 'image_url').image_url.url).toMatch(/^data:image\/webp;base64,/);
  expect(content.find((p: any) => p.type === 'text').text).toContain('- Milch');
});

test('sidebar: rename, pin, folders, search, delete', async () => {
  const item = page.locator('.ai-chat-item.active');
  await item.click({ button: 'right' });
  await page.locator('.context-menu').getByText('Umbenennen …').click();
  await page.getByRole('dialog').getByRole('textbox').fill('Bilderchat');
  await page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
  await expect(item).toContainText('Bilderchat');
  await item.click({ button: 'right' });
  await page.locator('.context-menu').getByText('Anpinnen').click();
  await expect(page.locator('.ai-group', { hasText: 'Angepinnt' })).toContainText('Bilderchat');

  await page.locator('.ai-chat-item', { hasText: 'Mock Titel' }).click({ button: 'right' });
  await page.locator('.context-menu').getByText('In Ordner verschieben').hover();
  await page.locator('.context-menu').getByText('Neuer Ordner …').click();
  await page.getByRole('dialog').getByRole('textbox').fill('Weltraum');
  await page.getByRole('dialog').getByRole('button', { name: 'Erstellen' }).click();
  await expect(page.locator('[data-folder="Weltraum"]')).toContainText('Mock Titel');

  await page.getByLabel('Chats durchsuchen').fill('Venus');
  await expect(page.locator('.ai-chat-list .ai-chat-item')).toHaveCount(1);
  await expect(page.locator('.ai-chat-list .ai-chat-item')).toContainText('Mock Titel');
  await page.getByLabel('Chats durchsuchen').fill('');

  const list = await chats();
  expect(list.find((c) => c.title === 'Bilderchat')?.pinned).toBe(true);
  expect(list.find((c) => c.title === 'Mock Titel')?.folderId).toBeTruthy();

  await page.locator('.ai-chat-item', { hasText: 'Bilderchat' }).click({ button: 'right' });
  await page.locator('.context-menu').getByText('Löschen').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Löschen' }).click();
  await expect(page.locator('.ai-chat-item', { hasText: 'Bilderchat' })).toHaveCount(0);
  await expect(page).toHaveURL(/#\/ai$/);
});

test('a chat can be saved as a note', async () => {
  await page.locator('.ai-chat-item', { hasText: 'Mock Titel' }).click({ button: 'right' });
  await page.locator('.context-menu').getByText('Als Notiz speichern …').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Vault').selectOption({ label: 'Paket 230' });
  await dialog.getByLabel('Pfad').fill('KI/Mars.md');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(page).toHaveURL(new RegExp(`#/vault/${vaultId}/`));
  const md = await (await page.request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent('KI/Mars.md')}`)).json();
  expect(md.content).toContain('# Mock Titel');
  expect(md.content).toContain('Antwort auf: Und auf der Venus?');
});

test('Ask AI settings: default model', async () => {
  // The AI mode was open before (its config loaded): a new chat must still use the default picked now (2.25.1, full run).
  await page.goto('/#/ai');
  await expect(page.getByRole('button', { name: /Modell wählen:/ })).toBeVisible();
  await page.goto('/#/');
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Ask AI' }).click();
  await page.getByLabel('Standardmodell').selectOption({ label: 'mock-vision' });
  await expect.poll(async () => (await (await page.request.get('/api/v1/ai/config')).json()).defaultModel).toBe(
    (await (await page.request.get('/api/v1/ai/config')).json()).models.find((m: any) => m.name === 'mock-vision').id,
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Ask AI' }).click();
  await expect(page.getByRole('button', { name: /Modell wählen: mock-vision/ })).toBeVisible();
  await patchSettings({ ai: { defaultModel: '' } });
});
