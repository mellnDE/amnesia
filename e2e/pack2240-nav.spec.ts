import { expect, test, type Browser, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.24, user findings: N-01 – the × on the note chip of the AI panel removes the open note from the context (until
 * another note is opened; "+ <Notiz>" puts it back), the note chips of the AI mode go with their ×; N-02 – keyboard
 * through the results of the start page's search and of Spotlight (combobox: arrows, Home/End, Enter, Tab, hover).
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
let vault2 = '';
let before = new Set<string>();
let settingsBefore: { ai: { inSearch: boolean; spotlightEnter: boolean }; spotlight: { searchChats: boolean } } | null = null;

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  settingsBefore = (await api.get('/auth/me/settings')).settings;
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2240 Nav', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  vault = (await api.post('/vaults', { name: 'Navi Alpha 2240' })).vault.id;
  vault2 = (await api.post('/vaults', { name: 'Navi Beta 2240' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: 'Reiseplan.md', type: 'file', content: 'Die Fähre nach Kiel.\n' });
  await api.post(`/vaults/${vault}/files`, { path: 'Koffer.md', type: 'file', content: 'Zahnbürste und Socken.\n' });
  // Five places of the word: three shown, "+ 2 weitere Fundstellen".
  await api.post(`/vaults/${vault}/files`, { path: 'Kompass.md', type: 'file', content: 'Kompassrose eins.\n\nZwei Kompassrose.\n\nDrei Kompassrose.\n\nVier Kompassrose.\n\nFünf Kompassrose.\n' });
  await api.post(`/vaults/${vault2}/files`, { path: 'Karte.md', type: 'file', content: 'Eine Kompassrose auf der Karte.\n' });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  if (settingsBefore) await api.patch('/auth/me/settings', { ai: { inSearch: settingsBefore.ai.inSearch, spotlightEnter: settingsBefore.ai.spotlightEnter }, spotlight: { searchChats: settingsBefore.spotlight.searchChats } });
  await api.del(`/vaults/${vault}`);
  await api.del(`/vaults/${vault2}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2240 Nav')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
});

test('N-01: × on the note chip of the panel takes the note out until another note is opened, "+" puts it back', async () => {
  await page.goto(`/#/vault/${vault}/Reiseplan.md`);
  await page.reload();
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  const chip = panel.locator('.ai-context-chip.is-note');
  await expect(chip).toHaveText('Reiseplan');
  const remove = panel.getByRole('button', { name: '„Reiseplan“ nicht mitschicken' });
  const addBack = panel.getByRole('button', { name: '„Reiseplan“ wieder mitschicken' });
  await remove.click();
  await expect(chip).toHaveCount(0);
  await expect(addBack).toBeVisible();
  // The question goes without the note.
  const input = panel.getByLabel('Nachricht an die KI');
  await expect(input).toBeFocused();
  await input.fill('Ohne Notiz bitte');
  await input.press('Enter');
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await expect(panel.locator('.ai-msg-context')).toHaveCount(0);
  // Closing and opening the panel keeps it out (same note).
  await page.keyboard.press(`${mod}+J`);
  await expect(panel).toHaveCount(0);
  await page.keyboard.press(`${mod}+J`);
  await expect(addBack).toBeVisible();
  await expect(chip).toHaveCount(0);
  // "+" puts it back: the next question carries it.
  await addBack.click();
  await expect(chip).toHaveText('Reiseplan');
  await input.fill('Mit Notiz bitte');
  await input.press('Enter');
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await expect(panel.locator('.ai-msg-context')).toHaveCount(1);
  await expect(panel.locator('.ai-msg-context')).toContainText('Reiseplan');
  // Out again, then another note: that one goes along; back on the first, it goes along again.
  await remove.click();
  await expect(chip).toHaveCount(0);
  await page.goto(`/#/vault/${vault}/Koffer.md`);
  await expect(chip).toHaveText('Koffer');
  await page.goto(`/#/vault/${vault}/Reiseplan.md`);
  await expect(chip).toHaveText('Reiseplan');
  await page.keyboard.press(`${mod}+J`);
  await expect(panel).toHaveCount(0);
});

test('N-01: the note chips of the AI mode go with their ×', async () => {
  await page.goto('/#/ai');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Lies @Koffer');
  const option = page.locator('#ai-note-menu').getByRole('option', { name: /Koffer/ });
  await expect(option).toBeVisible();
  await input.press('Enter');
  const chips = page.locator('.ai-note-chip');
  await expect(chips).toHaveCount(1);
  await page.getByRole('button', { name: '„Koffer“ entfernen' }).click();
  await expect(chips).toHaveCount(0);
  await input.fill('');
});

/** The options of a result list in visual order, and which one is highlighted. */
async function walk(field: Locator, list: Locator) {
  const options = list.getByRole('option');
  const n = await options.count();
  expect(n).toBeGreaterThan(5);
  const activeIndex = async () => {
    const id = await field.getAttribute('aria-activedescendant');
    if (!id) return -1;
    const ids = await options.evaluateAll((els) => els.map((e) => e.id));
    return ids.indexOf(id);
  };
  return { options, n, activeIndex };
}

test('N-02: keyboard through the start page search – arrows, Home/End, Enter on "weitere", Tab, hover', async () => {
  await api.patch('/auth/me/settings', { ai: { inSearch: false }, spotlight: { searchChats: false } });
  await page.goto('/');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+f');
  const field = page.getByRole('combobox', { name: 'Vaults durchsuchen' });
  await expect(field).toBeFocused();
  await page.keyboard.type('Kompassrose');
  const list = page.getByRole('listbox', { name: 'Suchergebnisse' });
  await expect(list.locator('.search-hit-more')).toBeVisible();
  await expect(field).toHaveAttribute('aria-expanded', 'true');
  await expect(field).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!);
  const { options, n, activeIndex } = await walk(field, list);
  // Every option once, in visual order, the focus stays in the input.
  const tops: number[] = [];
  for (let i = 0; i < n; i++) {
    await page.keyboard.press('ArrowDown');
    expect(await activeIndex()).toBe(i);
    await expect(options.nth(i)).toHaveAttribute('aria-selected', 'true');
    await expect(options.nth(i)).toHaveClass(/is-active/);
    tops.push((await options.nth(i).boundingBox())!.y);
  }
  await expect(field).toBeFocused();
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);
  // Past the last: back in the input; ↑ from the input takes the last.
  await page.keyboard.press('ArrowDown');
  await expect(field).not.toHaveAttribute('aria-activedescendant', /.+/);
  await expect(list.locator('[aria-selected="true"]')).toHaveCount(0);
  await page.keyboard.press('ArrowUp');
  expect(await activeIndex()).toBe(n - 1);
  await page.keyboard.press('Home');
  expect(await activeIndex()).toBe(0);
  await page.keyboard.press('End');
  expect(await activeIndex()).toBe(n - 1);
  // A visible ring on the highlighted one (light and dark).
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const shadow = await options.nth(n - 1).evaluate((e) => getComputedStyle(e).boxShadow);
    expect(shadow).toMatch(/inset/);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  // Hover highlights the option under the pointer; the arrows continue from there (no second highlight).
  const box = (await options.nth(2).boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.move(box.x + 50, box.y + box.height / 2);
  expect(await activeIndex()).toBe(2);
  await page.keyboard.press('ArrowDown');
  expect(await activeIndex()).toBe(3);
  await expect(list.locator('[aria-selected="true"]')).toHaveCount(1);
  // Enter on "+ 2 weitere Fundstellen": the places come in, the highlight stays at its spot, the focus in the input.
  const more = list.locator('.search-hit-more');
  const moreAt = (await options.evaluateAll((els) => els.findIndex((e) => e.classList.contains('search-hit-more'))));
  await page.keyboard.press('Home');
  for (let i = 0; i < moreAt; i++) await page.keyboard.press('ArrowDown');
  expect(await activeIndex()).toBe(moreAt);
  await page.keyboard.press('Enter');
  await expect(more).toHaveCount(0);
  await expect(field).toBeFocused();
  expect(await options.count()).toBe(n + 1);
  expect(await activeIndex()).toBe(moreAt);
  await expect(options.nth(moreAt)).toHaveClass(/search-hit-place/);
  // Results are no tab stops: Tab goes from the input to its clear button.
  expect(await options.evaluateAll((els) => els.every((e) => e.getAttribute('tabindex') === '-1'))).toBe(true);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Suche leeren' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  // Typing goes on in the input and starts over.
  await page.keyboard.type(' ');
  await expect(field).not.toHaveAttribute('aria-activedescendant', /.+/);
  // Enter on a vault opens it.
  await field.fill('Navi Beta');
  await expect(list.locator('.vault-row', { hasText: 'Navi Beta 2240' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(list.locator('.vault-row.is-active')).toHaveText(/Navi Beta 2240/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#/vault/${vault2}`));
});

test('N-02: keyboard through Spotlight – the Ask AI row first, Enter opens the highlighted hit, Tab skips the results', async () => {
  await api.patch('/auth/me/settings', { ai: { inSearch: true, spotlightEnter: true }, spotlight: { searchChats: false } });
  await page.goto('/');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+K`);
  const spotlight = page.locator('.spotlight');
  const field = spotlight.getByRole('combobox', { name: 'Vaults durchsuchen' });
  await expect(field).toBeFocused();
  await field.fill('Kompassrose');
  const list = spotlight.getByRole('listbox', { name: 'Suchergebnisse' });
  await expect(list.locator('.search-hit-more')).toBeVisible();
  const { options, n, activeIndex } = await walk(field, list);
  await page.keyboard.press('ArrowDown');
  expect(await activeIndex()).toBe(0);
  await expect(options.first()).toHaveClass(/spotlight-ai/);
  for (let i = 1; i < n; i++) {
    await page.keyboard.press('ArrowDown');
    expect(await activeIndex()).toBe(i);
  }
  await page.keyboard.press('ArrowDown');
  expect(await activeIndex()).toBe(-1);
  await page.keyboard.press('ArrowUp');
  expect(await activeIndex()).toBe(n - 1);
  await page.keyboard.press('Home');
  expect(await activeIndex()).toBe(0);
  await expect(field).toBeFocused();
  // Tab: the clear button, not a result.
  await page.keyboard.press('Tab');
  await expect(spotlight.getByRole('button', { name: 'Suche leeren' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  // Enter on a highlighted note hit opens it (not the AI, although Enter asks it without a highlight).
  await page.keyboard.press('Home');
  const hitAt = await options.evaluateAll((els) => els.findIndex((e) => e.classList.contains('search-hit') && e.textContent?.includes('Karte')));
  expect(hitAt).toBeGreaterThan(0);
  for (let i = 0; i < hitAt; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`#/vault/${vault2}/Karte\\.md`));
  await expect(spotlight).toBeHidden();
});
