import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.5: widget groups, search (jump to the hit, Ask AI in the start page search), Spotlight above menus and
 * the selection toolbar, settings gear in the AI view, ChatGPT plan via the fake OpenAI of the test server
 * (AI_MOCK=1), usage statistics, galaxy on the login screen.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => page.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const patchSettings = (data: unknown) => api.patch('/auth/me/settings', data);
const DEFAULT_HOME = {
  home: {
    enabled: true,
    widgets: [
      { id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: {} },
      { id: 'clock', type: 'clock', enabled: true, size: 'medium', config: {} },
    ],
    rotation: { all: false, interval: 600 },
  },
};

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const body = Array.from({ length: 140 }, (_, i) => `Zeile ${i + 1} mit Fülltext.`);
body[119] = 'Hier steht der Sternenstaub ganz weit unten.';

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  const r = await patchSettings({ ...DEFAULT_HOME, overview: { alwaysShowSearch: false }, ai: { inSearch: true, spotlightEnter: true, greeting: true }, spotlight: { position: 'top' } });
  expect(r.ok(), await r.text()).toBe(true);
  const v = await api.post('/vaults', { name: 'Paket 250' });
  expect(v.ok(), await v.text()).toBe(true);
  vaultId = (await v.json()).vault.id;
  await api.put(`/vaults/${vaultId}/content?path=Lang250.md`, { content: `---\ntags: [test]\n---\n# Lang250\n\n${body.join('\n')}\n` });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await (await api.post('/admin/ai/connections', { name: 'Mock 250', type: 'openai', baseUrl: `${base}/llm` })).json()).connection;
  const models = (await (await api.post(`/admin/ai/connections/${conn.id}/sync`)).json()).models as { id: string; modelId: string }[];
  for (const m of models) if (m.modelId === 'mock-model') await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, isDefault: true });
});

test.afterAll(async () => {
  const s = await api.get('/admin/ai');
  for (const c of s.connections) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) await api.del(`/ai/chats/${c.id}`);
  await patchSettings(DEFAULT_HOME);
});

test('widget groups stand side by side, also as a slide of a rotation', async () => {
  const set = await patchSettings({
    home: {
      widgets: [
        { id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: {} },
        { id: 'm1', type: 'text', enabled: true, size: 'medium', stackWithPrev: true, config: { title: 'Links', text: 'Erstes' } },
        { id: 'm2', type: 'text', enabled: true, size: 'medium', groupWithPrev: true, config: { title: 'Rechts', text: 'Zweites' } },
        { id: 's1', type: 'text', enabled: true, size: 'small', config: { title: 'Klein A', text: 'a' } },
        { id: 's2', type: 'text', enabled: true, size: 'small', groupWithPrev: true, config: { title: 'Klein B', text: 'b' } },
      ],
      rotation: { all: false, interval: 600 },
    },
  });
  expect(set.ok(), await set.text()).toBe(true);
  await page.goto('/#/');
  await page.reload();
  const cell = page.locator('.widget-rotating');
  await expect(cell).toHaveClass(/has-groups/);
  await expect(cell).toHaveAttribute('data-active', 'greeting');
  // The greeting sits in the middle of the (taller) cell: space above and below.
  const pane = (await cell.locator('.rotation-pane.active').boundingBox())!;
  const greet = (await cell.locator('.rotation-pane.active .greeting-text').boundingBox())!;
  expect(greet.y - pane.y).toBeGreaterThan(4);
  expect(pane.y + pane.height - (greet.y + greet.height)).toBeGreaterThan(4);
  // Next slide: both medium widgets at once, next to each other.
  await cell.hover();
  await page.keyboard.press('ArrowRight');
  await expect(cell).toHaveAttribute('data-active', 'm1,m2');
  const group = cell.locator('.rotation-pane.active .widget-group');
  const [a, b] = [(await group.locator('.widget').nth(0).boundingBox())!, (await group.locator('.widget').nth(1).boundingBox())!];
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
  expect(b.x).toBeGreaterThan(a.x + a.width - 1);
  expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(2);
  // A standalone group of two small widgets: one element, the cards side by side.
  const small = page.locator('.widget-grid > .widget-group');
  await expect(small.locator('.widget')).toHaveCount(2);
  const [c, d] = [(await small.locator('.widget').nth(0).boundingBox())!, (await small.locator('.widget').nth(1).boundingBox())!];
  expect(Math.abs(c.y - d.y)).toBeLessThanOrEqual(1);

  // Edit mode: group and rotate exclude each other.
  await page.getByRole('button', { name: 'Widgets anpassen' }).click();
  const tools = page.locator('[data-reorder-id="s2"] .widget-tools');
  const groupBtn = tools.getByRole('button', { name: 'Mit vorherigem Widget gruppieren' });
  await expect(groupBtn).toHaveAttribute('aria-pressed', 'true');
  await tools.getByRole('button', { name: 'Mit vorherigem Widget rotieren' }).click();
  await expect(groupBtn).toHaveAttribute('aria-pressed', 'false');
  await expect
    .poll(async () => (await api.get('/auth/me/settings')).settings.home.widgets.find((w: { id: string }) => w.id === 's2'))
    .toMatchObject({ stackWithPrev: true, groupWithPrev: false });
  await page.getByRole('button', { name: 'Fertig' }).click();
  await patchSettings(DEFAULT_HOME);
});

test('a hit in the search opens the note at the spot and selects it', async () => {
  await page.goto('/#/');
  await page.reload();
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await page.getByLabel('Vaults durchsuchen').fill('Sternenstaub');
  const hit = page.locator('.search-hit', { hasText: 'Lang250' });
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page).toHaveURL(/Lang250/);
  const line = page.locator('.cm-line', { hasText: 'Sternenstaub' });
  await expect(line).toBeVisible();
  await expect(line).toBeInViewport();
  // The selection is exactly the word (CodeMirror keeps it in its state; the DOM selection mirrors it when focused).
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('Sternenstaub');
});

test('Spotlight lies above context menus and the selection toolbar', async () => {
  await page.goto(`/#/vault/${vaultId}/Lang250.md`);
  const line = page.locator('.cm-line', { hasText: 'Zeile 119 mit' });
  await line.dblclick();
  const toolbar = page.locator('.cm-selection-toolbar');
  await expect(toolbar).toBeVisible();
  expect(await toolbar.evaluate((el) => getComputedStyle(el).zIndex)).toBe('30');
  await page.locator('.tree-item', { hasText: 'Lang250' }).click({ button: 'right' });
  await expect(page.locator('.context-menu').first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+k');
  await expect(page.locator('.spotlight')).toBeVisible();
  // The menu closed; at the toolbar's place the overlay is on top.
  await expect(page.locator('.context-menu')).toHaveCount(0);
  const box = await toolbar.boundingBox();
  if (box) {
    const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('.spotlight-backdrop, .spotlight, .cm-selection-toolbar')?.className ?? '', [box.x + box.width / 2, box.y + box.height / 2]);
    expect(top).not.toContain('cm-selection-toolbar');
  }
  await page.keyboard.press('Escape');
});

test('Ask AI in the start page search: row, Enter hands over, can be switched off', async () => {
  await page.goto('/#/');
  await page.reload();
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  const field = page.getByLabel('Vaults durchsuchen');
  await expect(field).toHaveAttribute('placeholder', 'Suchen oder die KI fragen …');
  await field.fill('Was ist Sternenstaub?');
  const row = page.locator('.page .spotlight-ai');
  await expect(row).toContainText('Was ist Sternenstaub?');
  await page.evaluate(() => {
    const w = window as unknown as { glided?: boolean };
    new MutationObserver(() => {
      if (document.querySelector('.ai-composer.from-spotlight')) w.glided = true;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  });
  await field.press('Enter');
  await expect(page).toHaveURL(/#\/ai\/[\w-]+$/);
  await expect(page.locator('.ai-msg-user .ai-bubble')).toHaveText('Was ist Sternenstaub?');
  await expect(page.locator('.ai-msg-assistant .ai-markdown')).toHaveText('Antwort auf: Was ist Sternenstaub?');
  expect(await page.evaluate(() => (window as unknown as { glided?: boolean }).glided)).toBe(true);

  // Off: no row (also not in Spotlight), Enter opens the first hit.
  await patchSettings({ ai: { inSearch: false } });
  await page.goto('/#/');
  await page.reload();
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await field.fill('Sternenstaub');
  await expect(page.locator('.search-hit', { hasText: 'Lang250' })).toBeVisible();
  await expect(page.locator('.spotlight-ai')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+k');
  await page.locator('.spotlight').getByLabel('Vaults durchsuchen').fill('Sternenstaub');
  await expect(page.locator('.spotlight .search-hit').first()).toBeVisible();
  await expect(page.locator('.spotlight .spotlight-ai')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await field.press('Enter');
  await expect(page).toHaveURL(/Lang250/);
  await patchSettings({ ai: { inSearch: true } });
});

test('the AI view has the settings gear at the bottom left (2.13.1: a row above the account)', async () => {
  await page.goto('/#/ai');
  const gear = page.locator('.ai-sidebar-foot').getByRole('button', { name: 'Einstellungen', exact: true });
  await expect(gear).toBeVisible();
  // The page's own entry (a slight zoom) must be over before measuring.
  await page.locator('.ai-page').evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
  const g = (await gear.boundingBox())!;
  const side = (await page.locator('.ai-sidebar').boundingBox())!;
  expect(g.x - side.x).toBeLessThan(40);
  await gear.click();
  await expect(page.locator('.settings-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  // Collapsed, the rail carries it at the same place.
  await page.getByRole('button', { name: 'Seitenleiste umschalten' }).click();
  const g2 = (await page.locator('.ai-sidebar.is-rail .ai-sidebar-foot').getByRole('button', { name: 'Einstellungen', exact: true }).boundingBox())!;
  expect([Math.round(g2.x), Math.round(g2.y)]).toEqual([Math.round(g.x), Math.round(g.y)]);
  await page.getByRole('button', { name: 'Seitenleiste umschalten' }).click();
});

test('ChatGPT plan: sign in, models, answers and the limit status', async () => {
  await page.goto('/#/admin/ki/verbindungen');
  await page.getByRole('button', { name: 'Verbindung hinzufügen' }).click();
  await page.getByLabel('Anbieter').selectOption('chatgpt');
  await expect(page.getByLabel('API-Schlüssel')).toBeHidden();
  await page.getByLabel('Name', { exact: true }).fill('Mein ChatGPT');
  // The fake OpenAI lives on the test server: its address replaces api.openai.com (under "Erweitert").
  await expect(page.getByLabel('Basis-URL')).toBeHidden();
  await page.getByText('Erweitert', { exact: true }).click();
  await page.getByLabel('Basis-URL').fill(new URL('/api/v1/_test/chatgpt/v1', page.url()).href);
  await page.getByRole('button', { name: 'Speichern' }).click();
  // Saving opens the sign-in right away.
  const dialog = page.locator('.modal', { hasText: 'Bei ChatGPT anmelden' });
  await expect(dialog).toBeVisible();
  const popup = page.waitForEvent('popup');
  await dialog.getByRole('button', { name: 'Anmeldeseite öffnen' }).click();
  const signin = await popup;
  await signin.waitForLoadState();
  const { callback } = JSON.parse(await signin.locator('body').innerText());
  await signin.close();
  expect(callback).toMatch(/^http:\/\/127\.0\.0\.1:1455\/auth\/callback\?code=/);
  await dialog.getByLabel('Adresse nach der Anmeldung').fill(callback);
  await dialog.getByRole('button', { name: 'Verbinden' }).click();
  const card = page.locator('[data-connection="Mein ChatGPT"]');
  await expect(card).toContainText('Angemeldet als mock@example.com');
  await expect(card.locator('.badge-ok')).toHaveText('Verbunden');
  await expect(card).toContainText('Nutzung bei ChatGPT ansehen');
  await expect(page.locator('[data-model="gpt-mock"]')).toBeVisible();
  await expect(page.locator('[data-model="gpt-hidden"]')).toHaveCount(0);
  expect(JSON.stringify(await api.get('/admin/ai'))).not.toContain('refresh-');

  const model = (await api.get('/admin/ai')).models.find((m: { modelId: string }) => m.modelId === 'gpt-mock');
  await api.patch(`/admin/ai/models/${model.id}`, { enabled: true });
  const chat = (await (await api.post('/ai/chats', { modelId: model.id })).json()).chat;
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Hallo Abo');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('ChatGPT sagt: Hallo Abo');
  await input.fill('Bitte über das limit');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('Nutzungslimit des ChatGPT-Abos');

  await page.goto('/#/admin/ki/verbindungen');
  await expect(card.locator('.badge-warn')).toContainText('Limit erreicht seit');
});

test('usage statistics in the AI tab', async () => {
  // Its own page of the register since beta.4.
  await page.goto('/#/admin/ki/statistik');
  const stats = page.locator('.ai-stats');
  await stats.scrollIntoViewIfNeeded();
  await expect(stats.getByRole('heading', { name: 'Statistik' })).toBeVisible();
  const requests = stats.locator('.stat-tile', { hasText: 'Anfragen' }).locator('.stat-tile-value');
  await expect.poll(async () => Number((await requests.innerText()).replace(/\D/g, ''))).toBeGreaterThanOrEqual(3);
  await expect(stats.locator('.ai-stats-plan')).toContainText('Limit erreicht seit');
  await expect(stats.locator('.ai-stats-table').first()).toContainText(/admin/i);
  await stats.getByRole('radio', { name: 'Modell', exact: true }).click();
  await expect(stats.locator('.ai-stats-table').first()).toContainText('GPT Mock · Mein ChatGPT');
  await stats.getByRole('radio', { name: 'Art', exact: true }).click();
  await expect(stats.locator('.ai-stats-table').first()).toContainText('Antworten');
  await stats.getByRole('radio', { name: '7 Tage' }).click();
  await expect(stats.locator('.day-chart svg')).toBeVisible();
  const bar = stats.locator('.day-chart-bar').last();
  await bar.hover();
  await expect(stats.locator('.day-chart-tip')).toContainText('Anfragen');
});

test('the login screen shows a galaxy of notes that can be dragged and zoomed', async ({ browser }) => {
  const p = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await expect(p.getByLabel('Benutzername')).toBeVisible();
  const canvas = p.locator('canvas.galaxy-canvas');
  await expect(canvas).toBeVisible();
  const nodes = () => canvas.evaluate((el) => (el as unknown as { galaxyNodes: () => { label: string; x: number; y: number }[] }).galaxyNodes());
  // A node away from the card.
  const card = (await p.locator('.card').boundingBox())!;
  const free = (await nodes()).find((n) => n.x > 20 && n.x < 1260 && n.y > 20 && n.y < 780 && (n.x < card.x - 30 || n.x > card.x + card.width + 30))!;
  expect(free).toBeTruthy();
  // It moves slowly on its orbit.
  await p.waitForTimeout(800);
  const moved = (await nodes()).find((n) => n.label === free.label)!;
  expect(Math.hypot(moved.x - free.x, moved.y - free.y)).toBeGreaterThan(0.2);
  // Hover names it, dragging moves it, it springs back afterwards.
  await p.mouse.move(moved.x, moved.y);
  await expect(canvas).toHaveAttribute('data-hover', moved.label);
  await p.mouse.down();
  await p.mouse.move(moved.x + 120, moved.y + 60, { steps: 6 });
  await p.waitForTimeout(100);
  const dragged = (await nodes()).find((n) => n.label === free.label)!;
  expect(Math.hypot(dragged.x - (moved.x + 120), dragged.y - (moved.y + 60))).toBeLessThan(25);
  await p.mouse.up();
  await p.waitForTimeout(1500);
  const back = (await nodes()).find((n) => n.label === free.label)!;
  expect(Math.hypot(back.x - moved.x, back.y - moved.y)).toBeLessThan(40);
  // Zooming in spreads the galaxy.
  const spread = (list: { x: number }[]) => Math.max(...list.map((n) => n.x)) - Math.min(...list.map((n) => n.x));
  const before = spread(await nodes());
  // Beside the card (the card takes its own wheel events).
  await p.mouse.move(card.x - 60, card.y + card.height / 2);
  for (let i = 0; i < 4; i++) await p.mouse.wheel(0, -200);
  await expect.poll(async () => spread(await nodes())).toBeGreaterThan(before * 1.5);
  // The form still works on top of it.
  await p.getByLabel('Benutzername').fill(admin.username);
  await expect(p.getByLabel('Benutzername')).toHaveValue(admin.username);
  await p.context().close();
});
