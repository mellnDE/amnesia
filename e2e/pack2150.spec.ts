import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch, webSearchIcon } from './web-search';

/**
 * 2.15.0: Ask AI in the vault (panel and text actions on a selection), the bulk tools' limit with "Weiter", the
 * title of a new note first, and the fixes in the AI mode (dialogs, header places, web search under the tools).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, viewport = { width: 1400, height: 900 }) {
  const p = await (await browser.newContext({ viewport, locale: 'de-DE' })).newPage();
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
let before = new Set<string>();

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, statusMessages: true } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2150', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, webSearch: { enabled: true, url: `${base}/searxng` } });
  vault = (await api.post('/vaults', { name: 'KI im Vault 2150' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: 'Reise.md', type: 'file', content: 'Das ist eine Notitz mit Fehlern.\n\nDie Fähre ab Kiel fährt jeden Abend um 14 Uhr.\n' });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2150')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.put('/admin/ai/settings', { tools: { maxTurns: 20 }, webSearch: { enabled: false, url: '' } });
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false, statusMessages: true } });
});

const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
const put = (path: string, content: string) => page.request.put(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { headers: CSRF, data: { content } });

/** Opens the note in the editor and selects its line that starts with `start`. */
async function selectLine(start: string) {
  const line = page.locator('.cm-line', { hasText: start }).first();
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await expect(page.locator('.cm-selection-toolbar .sel-ai')).toBeVisible();
}
/** Runs a text action from the "Ask AI" menu of the selection toolbar (submenu: parent, then entry). */
/** A new chat in the AI panel (the button is off while the panel has none yet). */
async function newPanelChat(panel: ReturnType<Page['getByRole']>) {
  await expect(panel.getByLabel('Nachricht an die KI')).toBeVisible();
  const fresh = panel.getByRole('button', { name: 'Neuer Chat' });
  if (await fresh.isEnabled()) await fresh.click();
}

async function textAction(...path: string[]) {
  await page.locator('.cm-selection-toolbar .sel-ai').click();
  for (const name of path) await page.locator('.context-menu').getByText(name, { exact: true }).last().click();
}

test('a new note starts in its title; Tab goes on into the text', async () => {
  await page.goto(`/#/vault/${vault}`);
  await page.getByRole('button', { name: /Neue Notiz erstellen/ }).click();
  const title = page.locator('input.inline-title');
  await expect(title).toBeFocused();
  expect(await title.evaluate((e: HTMLInputElement) => [e.selectionStart, e.selectionEnd, e.value])).toEqual([0, 9, 'Unbenannt']);
  await page.keyboard.type('Packliste');
  await page.keyboard.press('Tab');
  await expect(page.locator('.cm-content')).toBeFocused();
  await expect(page).toHaveURL(/Packliste\.md$/);
  await page.keyboard.type('- Pass');
  await expect.poll(() => read('Packliste.md')).toBe('- Pass');
  // Enter in the title does the same.
  await page.locator('.inline-title').click();
  await page.keyboard.press(`${mod}+A`);
  await page.keyboard.type('Packliste 2');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/Packliste%202\.md$|Packliste 2\.md$/);
  await expect(page.locator('.cm-content')).toBeFocused();
});

test('the header buttons keep their places in a new and an existing chat, also right after loading', async () => {
  await page.goto('/#/ai');
  const places = () => page.evaluate(() => ['Presets', 'Chat-Einstellungen'].map((n) => Math.round(document.querySelector(`.ai-header [aria-label="${n}"]`)!.getBoundingClientRect().x)));
  await page.reload();
  // The settings place is there from the first frame (hidden until the config arrived).
  await expect(page.locator('.ai-header [aria-label="Chat-Einstellungen"]')).toHaveCount(1);
  await expect(page.locator('.ai-model-picker')).toBeVisible();
  const fresh = await places();
  await page.getByLabel('Nachricht an die KI').fill('Hallo Kopfzeile');
  await page.keyboard.press('Enter');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  expect(await places()).toEqual(fresh);
  const id = page.url().split('/').pop()!;
  await page.goto(`/#/ai/${id}`);
  await page.reload();
  await expect(page.locator('.ai-header [aria-label="Weitere Aktionen"]')).toBeVisible();
  expect(await places()).toEqual(fresh);
});

test('the files dialog and the tools dialog have their padding', async () => {
  await page.locator('.ai-header [aria-label="Weitere Aktionen"]').click();
  await page.locator('.context-menu').getByText('Dateien …').click();
  const body = page.locator('.ai-files-dialog .modal-body');
  await expect(body).toBeVisible();
  await expect(body).toHaveCSS('padding-left', '18px');
  await page.keyboard.press('Escape');
});

test('the web search sits in the tools popover; the chip shows what is on as icons', async () => {
  await page.goto('/#/ai');
  await expect(page.locator('.ai-chip', { hasText: 'Websuche' })).toHaveCount(0);
  await setWebSearch(page, true);
  await expect(page.locator('.ai-tools-chip')).toHaveAttribute('aria-label', /^Werkzeuge: Websuche/);
  await page.getByLabel('Nachricht an die KI').fill('Mit Suche bitte');
  await page.keyboard.press('Enter');
  await expect(page.locator('.ai-msg-user .ai-msg-flags').last()).toContainText('Mit Websuche');
  await setWebSearch(page, false);
  await expect(webSearchIcon(page)).toHaveCount(0);
  // In the middle of a new chat on a low window the popover stays inside (opens below or scrolls).
  await page.setViewportSize({ width: 1280, height: 620 });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).first().click();
  await page.locator('.ai-tools-chip').click();
  const box = (await page.locator('.ai-mcp-pop').boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(620);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1400, height: 900 });
});

test('the AI panel in the vault: the note goes along, the chat stays in the vault and opens in the AI mode', async () => {
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('.ai-context-chip')).toHaveText('Reise');
  await panel.getByRole('button', { name: 'Fasse diese Notiz zusammen' }).click();
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await expect(panel.locator('.ai-msg-assistant').last()).toContainText('Notitz mit Fehlern');
  await expect(panel.locator('.ai-msg-context')).toContainText('Reise');
  await expect(page).toHaveURL(/Reise\.md$/);
  // Without the note: only the question goes (the × of its chip, 2.24 N-01).
  await panel.getByRole('button', { name: '„Reise“ nicht mitschicken' }).click();
  await panel.getByLabel('Nachricht an die KI').fill('Und allgemein?');
  await panel.getByLabel('Nachricht an die KI').press('Enter');
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveText(/Antwort auf: Und allgemein\?/);
  await expect(panel.locator('.ai-msg-assistant').last()).not.toContainText('Notitz');
  // Ctrl+J closes and opens it again with the same chat.
  await page.keyboard.press(`${mod}+J`);
  await expect(panel).toHaveCount(0);
  await page.keyboard.press(`${mod}+J`);
  await expect(panel.locator('.ai-msg-user')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Im KI-Modus öffnen' }).click();
  await expect(page).toHaveURL(/#\/ai\/[\w-]+$/);
  await expect(page.locator('.ai-msg-user')).toHaveCount(2);
});

test('text actions: a translation as a card, replaced; a fix shown as changes, discarded and accepted', async () => {
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await selectLine('Die Fähre');
  await textAction('Übersetzen', 'Englisch');
  const card = page.locator('.ai-result-card');
  await expect(card).toContainText('[Englisch] Die Fähre ab Kiel fährt jeden Abend um 14 Uhr.');
  await expect(page.locator('.cm-ai-source')).toHaveText('Die Fähre ab Kiel fährt jeden Abend um 14 Uhr.');
  await card.getByRole('button', { name: 'Ersetzen' }).click();
  await expect.poll(() => read('Reise.md')).toContain('[Englisch] Die Fähre');
  await expect(card).toHaveCount(0);

  await selectLine('Das ist eine');
  await textAction('Korrigieren');
  const bar = page.locator('.ai-result-bar');
  await expect(bar).toContainText('Korrigiert · 1 Änderung');
  await expect(page.locator('.cm-ai-del')).toHaveText('Notitz');
  await expect(page.locator('.cm-ai-ins')).toHaveText('Notiz');
  await bar.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(bar).toHaveCount(0);
  expect(await read('Reise.md')).toContain('Notitz');
  await selectLine('Das ist eine');
  await textAction('Korrigieren');
  await bar.getByRole('button', { name: 'Annehmen' }).click();
  await expect.poll(() => read('Reise.md')).toContain('Das ist eine Notiz mit Fehlern.');
  // One undo brings the old text back.
  await page.keyboard.press(`${mod}+Z`);
  await expect.poll(() => read('Reise.md')).toContain('Notitz');
  // Esc closes a card.
  await selectLine('Das ist eine');
  await textAction('Als Stichpunkte');
  await expect(page.locator('.ai-result-card')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.ai-result-card')).toHaveCount(0);
  await put('Reise.md', 'Das ist eine Notitz mit Fehlern.\n\nDie Fähre ab Kiel fährt jeden Abend um 14 Uhr.\n');
});

test('reading view: "Erklären" sends the selection to the AI panel', async () => {
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await page.keyboard.press(`${mod}+E`);
  const p = page.locator('.markdown-body p', { hasText: 'Die Fähre' });
  await p.click({ clickCount: 3 });
  await p.click({ button: 'right' });
  await page.locator('.context-menu').getByText('Ask AI', { exact: true }).click();
  await page.locator('.context-menu').getByText('Erklären', { exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  await expect(panel.locator('.ai-msg-user').last()).toContainText('Erkläre den markierten Text.');
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  const sent = (await api.get('/_test/llm/last')).last.messages.at(-1).content as string;
  expect(sent).toContain('<auswahl');
  expect(sent).toContain('Die Fähre ab Kiel');
  await page.keyboard.press(`${mod}+E`);
});

test('at the tool limit the answer says so and "Weiter" asks on', async () => {
  await api.put('/admin/ai/settings', { tools: { maxTurns: 1 } });
  await page.goto('/#/ai');
  const input = page.getByLabel('Nachricht an die KI');
  // The test before ends in the vault: right after goto its AI panel is still there ("Frag etwas …") and took the
  // question (2.25.1, full run). The input of the AI mode first.
  await expect(input).toHaveAttribute('placeholder', 'Frag mich etwas …');
  await input.fill('ruf vault_list {"vault":"KI im Vault 2150"}; ruf vault_list {"vault":"KI im Vault 2150"}; ruf vault_list {"vault":"KI im Vault 2150"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator('.ai-tool-limit')).toContainText('Die Grenze für Werkzeug-Aufrufe in einer Antwort ist erreicht.');
  await answer.locator('.ai-tool-limit').getByRole('button', { name: 'Weitermachen' }).click();
  await expect(page.locator('.ai-msg-user').last()).toContainText('Mach weiter');
  await api.put('/admin/ai/settings', { tools: { maxTurns: 20 } });
});

test('text before tool calls folds into the steps once the answer goes on; the status line stays at the bottom', async () => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/#/ai');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('zwischentext ruf vault_list {"vault":"KI im Vault 2150"}; ruf note_write {"vault":"KI im Vault 2150","path":"Faltung.md","content":"x"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  // Waiting for the OK: the newest text is the answer, the earlier one is a step; steps, text, card, status line.
  await expect(answer.locator('.ai-approval')).toBeVisible();
  await expect(answer.locator(':scope > .ai-markdown')).toHaveText(['Ich rufe note_write auf.']);
  // While it works the steps show open, with the text from before the first tool.
  await expect(answer.locator('.ai-reasoning.is-live .ai-tl-step.is-note')).toHaveText('Ich rufe vault_list auf.');
  await expect(answer.locator('.ai-reasoning.is-live .ai-reasoning-toggle')).toContainText('Arbeitsschritte · 1 Werkzeug');
  const order = await answer.evaluate((el) =>
    [...el.children].map((c) => (c.classList.contains('ai-reveal') ? (c.firstElementChild?.firstElementChild ?? c) : c)).map((c) => (c.classList.contains('ai-reasoning') ? 'steps' : c.classList.contains('ai-markdown') ? 'text' : c.classList.contains('ai-approval') ? 'card' : c.classList.contains('ai-thinking') ? 'status' : null)).filter(Boolean),
  );
  expect(order).toEqual(['steps', 'text', 'card', 'status']);
  await expect(answer.locator('.ai-thinking')).toContainText('Wartet auf deine Freigabe');
  await answer.getByRole('button', { name: 'Erlauben', exact: true }).click();
  await expect(answer).toHaveAttribute('data-status', 'done');
  // Done: only the final answer shows; the texts in between sit in the steps.
  await expect(answer.locator(':scope > .ai-markdown')).toHaveCount(1);
  await expect(answer.locator(':scope > .ai-markdown')).toContainText('Werkzeug-Antwort');
  await expect(answer.locator('.ai-reasoning')).toHaveCount(1);
  await expect(answer.locator('.ai-reasoning-toggle')).toContainText('2 Werkzeuge');
  if ((await answer.locator('.ai-reasoning-toggle').getAttribute('aria-expanded')) !== 'true') await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-tl-step.is-note')).toHaveText(['Ich rufe vault_list auf.', 'Ich rufe note_write auf.']);
  await answer.getByRole('button', { name: 'Kopieren' }).first().click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.startsWith('Werkzeug-Antwort')).toBe(true);
  expect(copied).not.toContain('Ich rufe');
});

test('the chat follows a long answer; scrolled up, an arrow brings it back down', async () => {
  await page.setViewportSize({ width: 640, height: 420 });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).first().click();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('langsam bitte eine lange Antwort');
  await input.press('Enter');
  const scroller = page.locator('.ai-scroll');
  const gap = () => scroller.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight > el.clientHeight + 150), { timeout: 20_000 }).toBe(true);
  expect(await gap()).toBeLessThan(40);
  await expect(page.getByRole('button', { name: 'Nach unten springen' })).toHaveCount(0);
  // Scrolling up lets go; the arrow appears and follows again.
  await scroller.hover();
  await page.mouse.wheel(0, -400);
  await expect(page.getByRole('button', { name: 'Nach unten springen' })).toBeVisible();
  await page.waitForTimeout(600);
  expect(await gap()).toBeGreaterThan(80);
  await page.getByRole('button', { name: 'Nach unten springen' }).click();
  await expect(page.getByRole('button', { name: 'Nach unten springen' })).toHaveCount(0);
  await page.waitForTimeout(600);
  expect(await gap()).toBeLessThan(40);
  await page.getByRole('button', { name: 'Antwort stoppen' }).click();
  await page.setViewportSize({ width: 1400, height: 900 });
});

test('the AI panel after a reload: earlier chats about the note are listed and open again', async () => {
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await page.reload();
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  let panel = page.getByRole('complementary', { name: 'Ask AI' });
  await newPanelChat(panel);
  await panel.getByLabel('Nachricht an die KI').fill('Frage vor dem Neuladen');
  await panel.getByLabel('Nachricht an die KI').press('Enter');
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await page.reload();
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  panel = page.getByRole('complementary', { name: 'Ask AI' });
  // Empty after the reload, the chat is listed under the suggestions.
  await expect(panel.locator('.ai-msg-user')).toHaveCount(0);
  const earlier = panel.locator('.ai-vault-panel-history-item').first();
  await expect(earlier).toContainText('Mock Titel');
  await earlier.click();
  await expect(panel.locator('.ai-msg-user')).toContainText('Frage vor dem Neuladen');
  // The clock lists it as well.
  await panel.getByRole('button', { name: 'Neuer Chat' }).click();
  await panel.getByRole('button', { name: 'Frühere Chats' }).click();
  await expect(page.locator('.context-menu')).toContainText('Zu dieser Notiz');
  await page.locator('.context-menu').getByText('Mock Titel').first().click();
  await expect(panel.locator('.ai-msg-user')).toContainText('Frage vor dem Neuladen');
});

test('narrow input: tools and thinking as single symbols in one line', async () => {
  // A model that thinks, so that the thinking switch shows; the web search on, so that a tool counts.
  const models = (await api.get('/admin/ai')).models as { id: string; modelId: string; isDefault: boolean; enabled: boolean }[];
  const reasoner = models.find((m) => m.modelId === 'mock-reasoner' && m.enabled)!;
  const standard = models.find((m) => m.isDefault)!;
  await api.patch(`/admin/ai/models/${reasoner.id}`, { isDefault: true });
  await page.goto(`/#/vault/${vault}/Reise.md`);
  await page.reload();
  if (!(await page.getByRole('complementary', { name: 'Ask AI' }).isVisible())) await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  await newPanelChat(panel);
  await setWebSearch(page, true);
  const chip = panel.locator('.ai-tools-chip');
  await expect(chip.locator('.ai-tools-count')).toBeVisible();
  await expect(chip.locator('span', { hasText: 'Werkzeuge' })).toBeHidden();
  expect((await chip.boundingBox())!.width).toBeLessThanOrEqual(32);
  const think = panel.locator('.ai-think');
  await expect(think).toBeVisible();
  await expect(think.locator('.ai-think-main > span').first()).toBeHidden();
  expect(Math.abs((await think.boundingBox())!.y - (await chip.boundingBox())!.y)).toBeLessThan(4);
  // Its switch in the tools menu (panel default: on, so its icon is on the chip); the menu fits the narrow panel (B-16).
  await expect(chip.locator('[data-tool="knowledge"]')).toHaveCount(1);
  await chip.click();
  const pop = panel.locator('.ai-mcp-pop');
  await expect(pop.locator('[data-tool="knowledge"]:is([data-tool="vault"] + *, [data-tool="vault"] + [data-tool="files"] + *)')).toContainText('Vor jeder Antwort suchen');
  const popBox = (await pop.boundingBox())!;
  expect(popBox.x).toBeGreaterThanOrEqual(0);
  expect(popBox.x + popBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await chip.click();
  // The send button stays in the same line (it wrapped below with the former "Vault-Wissen" button).
  const mid = (b: { y: number; height: number } | null) => b!.y + b!.height / 2;
  expect(Math.abs(mid(await panel.locator('.ai-send').boundingBox()) - mid(await chip.boundingBox()))).toBeLessThan(4);
  await setWebSearch(page, false);
  await api.patch(`/admin/ai/models/${standard.id}`, { isDefault: true });
});
