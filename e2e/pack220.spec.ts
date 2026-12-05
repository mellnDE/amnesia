import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.2: vault context menu, page context menu, start page shortcuts, smooth search closing, search
 * position (Spotlight), Esc while editing widgets, widget rotation, custom widget sandbox, special-day
 * greetings, language and time zone.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

async function loginPage(browser: Browser, opts: { viewport?: { width: number; height: number }; at?: Date } = {}) {
  const p = await (await browser.newContext({ viewport: opts.viewport ?? { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  if (opts.at) await p.clock.install({ time: opts.at });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const settings = async () => (await (await page.request.get('/api/v1/auth/me/settings')).json()).settings;
const patchSettings = (data: unknown) => page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data });
const DEFAULT_WIDGETS = [
  { id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: {} },
  { id: 'clock', type: 'clock', enabled: true, size: 'medium', config: {} },
  { id: 'weather', type: 'weather', enabled: false, size: 'medium', config: {} },
];
const RESET = {
  overview: { alwaysShowSearch: false, searchMode: 'standard' },
  spotlight: { position: 'top', dockOnHome: false },
  locale: { language: 'auto', timeZone: 'auto' },
  hotkeys: {},
  home: { enabled: true, hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: false, rotation: { all: false, interval: 12 }, presets: [], widgets: DEFAULT_WIDGETS },
};
const menu = (p: Page) => p.locator('.context-menu');

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  await patchSettings(RESET);
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 220', description: 'Alt' } })).json()).vault.id;
  await page.request.put(`/api/v1/vaults/${vaultId}/content?path=Notiz220.md`, { headers: CSRF, data: { content: '# Notiz220\n\nSuchwort Zebrastreifen.\n' } });
});

test.afterAll(async () => {
  await patchSettings(RESET);
});

test('vault context menu: manage → rename and change the description', async () => {
  await page.goto('/#/');
  await page.reload();
  const card = page.locator('.vault-card', { hasText: 'Paket 220' });
  await card.click({ button: 'right' });
  await menu(page).getByText('Vault verwalten').hover();
  await menu(page).getByText('Umbenennen …').click();
  const dialog = page.locator('.modal', { hasText: 'Vault umbenennen' });
  await dialog.getByRole('textbox').fill('Paket 220 neu');
  await dialog.getByRole('button', { name: 'Umbenennen' }).click();
  const renamed = page.locator('.vault-card', { hasText: 'Paket 220 neu' });
  await expect(renamed).toBeVisible();

  await renamed.click({ button: 'right' });
  await menu(page).getByText('Vault verwalten').hover();
  await menu(page).getByText('Beschreibung ändern …').click();
  const desc = page.locator('.modal', { hasText: 'Beschreibung ändern' });
  await desc.locator('textarea').fill('Neue Beschreibung\nmit zwei Zeilen');
  await desc.locator('textarea').press('ControlOrMeta+Enter');
  await expect(renamed).toContainText('Neue Beschreibung');
  const v = (await (await page.request.get('/api/v1/vaults')).json()).vaults.find((x: any) => x.id === vaultId);
  expect(v).toMatchObject({ name: 'Paket 220 neu', description: 'Neue Beschreibung\nmit zwei Zeilen' });
});

test('right-click on the page and shortcuts create vaults and groups', async () => {
  await patchSettings({ home: { showVaultsHeader: false } });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toHaveCount(0);
  // A free spot: the padding of the page body.
  await page.locator('main.page-body').click({ button: 'right', position: { x: 3, y: 3 } });
  await expect(menu(page).getByText('Neuer Vault')).toBeVisible();
  await expect(menu(page).getByText('Neue Gruppe')).toBeVisible();
  await menu(page).getByText('Neuer Vault').click();
  await expect(page.locator('.modal', { hasText: 'Neuer Vault' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.keyboard.press('ControlOrMeta+Alt+n');
  await expect(page.locator('.modal', { hasText: 'Neuer Vault' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Alt+g');
  const group = page.locator('.modal', { hasText: 'Neue Gruppe' });
  await expect(group).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(group).toHaveCount(0);
  await patchSettings({ home: { showVaultsHeader: true } });
});

test('a changed shortcut shows up in the tooltips right away', async () => {
  await page.reload();
  const magnifier = page.getByRole('button', { name: 'Suche öffnen' });
  const before = await magnifier.getAttribute('title');
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Tastenkürzel' }).click();
  await page.locator('[data-command="home.search"] .hotkey-chip').click();
  await page.keyboard.press('ControlOrMeta+Shift+J');
  await expect(page.locator('[data-command="home.search"] .hotkey-chip')).toContainText('J');
  await page.keyboard.press('Escape');
  await expect(page.locator('.settings-modal')).toHaveCount(0);
  await expect(magnifier).toHaveAttribute('title', /J\)$/);
  expect(await magnifier.getAttribute('title')).not.toBe(before);
  await page.keyboard.press('ControlOrMeta+Shift+J');
  await expect(page.getByLabel('Vaults durchsuchen')).toBeFocused();
  await page.keyboard.press('Escape');
  await patchSettings({ hotkeys: {} });
});

test('the search closes smoothly and the weather does not reload', async () => {
  let weatherCalls = 0;
  await page.route('**/api/v1/widgets/weather*', (route) => {
    weatherCalls++;
    return route.fulfill({
      json: { weather: { unit: 'c', timezone: 'Europe/Berlin', current: { time: '2026-10-08T12:00', temperature: 17.4, code: 1, isDay: true }, daily: [{ date: '2026-10-08', code: 1, min: 9, max: 18 }] } },
    });
  });
  await patchSettings({ home: { widgets: [...DEFAULT_WIDGETS.slice(0, 2), { id: 'weather', type: 'weather', enabled: true, size: 'medium', config: { place: 'Hamburg', lat: 53.55, lon: 9.99 } }] } });
  await page.reload();
  await expect(page.locator('.weather-temp')).toHaveText('17°C');
  const field = page.getByLabel('Vaults durchsuchen');
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await field.fill('Paket');
  await expect(page.locator('.home-widgets')).toHaveCount(0);
  await field.fill('');
  await field.press('Escape');
  // The field fades out (still mounted while closing) …
  await expect(page.locator('.overview-search-wrap')).toHaveClass(/is-closing/);
  await expect(page.locator('.overview-search-wrap')).toHaveCount(0);
  // … and the weather is back at once from the cache, without a new request.
  await expect(page.locator('.weather-temp')).toHaveText('17°C', { timeout: 300 });
  expect(weatherCalls).toBe(1);
  await page.unroute('**/api/v1/widgets/weather*');
  await patchSettings({ home: { widgets: DEFAULT_WIDGETS } });
});

test('Spotlight at the top and at the bottom lies above the page', async () => {
  await patchSettings({ spotlight: { position: 'top' } });
  await page.reload();
  const card = page.locator('.vault-section').first();
  const y = (await card.boundingBox())!.y;
  // 2.5: the start page always has its own search; Spotlight opens with its global shortcut.
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+k');
  const spot = page.locator('.spotlight');
  await expect(spot).toHaveClass(/spotlight-top/);
  await expect(spot.getByLabel('Vaults durchsuchen')).toBeFocused();
  await spot.getByLabel('Vaults durchsuchen').fill('Zebrastreifen');
  await expect(spot.locator('.search-hit', { hasText: 'Notiz220' })).toBeVisible();
  expect(Math.abs((await card.boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await page.keyboard.press('Escape');
  await expect(spot).toHaveCount(0);

  // At the bottom edge; no docked bar on the start page any more.
  await patchSettings({ spotlight: { position: 'bottom' } });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+k');
  await expect(spot).toHaveClass(/spotlight-bottom/);
  const d = (await spot.boundingBox())!;
  expect(d.y + d.height).toBeGreaterThan(900 - 60);
  await page.keyboard.press('Escape');
  await patchSettings({ spotlight: { position: 'top', dockOnHome: false } });

  // Spotlight from inside a vault (global shortcut) opens a result.
  await page.goto(`/#/vault/${vaultId}`);
  await expect(page.locator('.workspace')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+k');
  await expect(spot).toBeVisible();
  await spot.getByLabel('Vaults durchsuchen').fill('Zebrastreifen');
  await spot.locator('.search-hit', { hasText: 'Notiz220' }).click();
  await expect(spot).toHaveCount(0);
  await expect(page).toHaveURL(/Notiz220/);
  await page.goto('/#/');
});

test('Esc while editing widgets asks to save or discard', async () => {
  await page.reload();
  const greeting = page.locator('[data-reorder-id="greeting"]');
  await greeting.hover();
  // The pencil stays hidden while hovering the widgets themselves.
  await expect(page.locator('.widgets-edit')).toHaveCSS('opacity', '0');
  await greeting.click({ button: 'right' });
  await menu(page).getByText('Widgets bearbeiten').click();
  await expect(page.locator('.home-widgets.customizing')).toBeVisible();
  await page.locator('[data-reorder-id="clock"]').getByRole('button', { name: 'Widget entfernen' }).click();
  await expect.poll(async () => (await settings()).home.widgets.map((w: any) => w.id)).toEqual(['greeting', 'weather']);
  await page.keyboard.press('Escape');
  const ask = page.locator('.modal', { hasText: 'Änderungen an den Widgets speichern?' });
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.locator('.home-widgets.customizing')).toHaveCount(0);
  await expect(page.locator('[data-reorder-id="clock"]')).toBeVisible();
  await expect.poll(async () => (await settings()).home.widgets.map((w: any) => w.id)).toEqual(['greeting', 'clock', 'weather']);
});

test('custom widget: HTML with variables, JavaScript sealed off in the sandbox', async () => {
  const js = [
    "let p = 'blocked'; try { p = String(parent.document.title); } catch (e) {}",
    "let c = 'blocked'; try { c = document.cookie === '' ? 'empty' : 'set'; } catch (e) {}",
    "let s = 'blocked'; try { localStorage.setItem('x', '1'); s = 'open'; } catch (e) {}",
    "const el = document.getElementById('out'); el.dataset.parent = p; el.dataset.cookie = c; el.dataset.storage = s;",
  ].join('\n');
  await patchSettings({ home: { widgets: [{ id: 'custom', type: 'custom', enabled: true, size: 'large', config: { html: '<p id="out">Hallo {username}</p>', css: 'p { color: rgb(1, 2, 3); }', js } }] } });
  await page.reload();
  const out = page.frameLocator('.custom-widget-frame').locator('#out');
  await expect(out).toHaveText(`Hallo ${admin.username}`);
  await expect(out).toHaveCSS('color', 'rgb(1, 2, 3)');
  await expect(out).toHaveAttribute('data-parent', 'blocked');
  await expect(out).not.toHaveAttribute('data-cookie', 'set');
  await expect(out).toHaveAttribute('data-storage', 'blocked');
  await patchSettings({ home: { widgets: DEFAULT_WIDGETS } });
});

test('special days, rotation, time zone and language', async ({ browser }) => {
  await patchSettings({
    locale: { timeZone: 'Asia/Tokyo' },
    home: {
      rotation: { all: false, interval: 5 },
      widgets: [
        { id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: { showTime: false, showDate: false } },
        { id: 'clock', type: 'clock', enabled: true, size: 'medium', config: { showDate: false } },
        { id: 'text', type: 'text', enabled: true, size: 'medium', stackWithPrev: true, config: { title: 'Zweite Seite', text: 'Rotiert' } },
      ],
    },
  });
  // 23:30 UTC on 23 Dec = 08:30 on Christmas Eve in Tokyo.
  const p = await loginPage(browser, { at: new Date('2026-12-23T23:30:00Z') });
  await expect(p.locator('.greeting-text')).toContainText('Frohe Weihnachten');
  await expect(p.locator('.widget-rotating .widget-time')).toHaveText('08:30');
  const cell = p.locator('.widget-rotating');
  await expect(cell).toHaveAttribute('data-active', 'clock');
  await p.mouse.move(5, 890);
  await p.clock.fastForward(5_500);
  await expect(cell).toHaveAttribute('data-active', 'text');
  await cell.getByRole('tab', { name: 'Uhrzeit & Datum' }).click();
  await expect(cell).toHaveAttribute('data-active', 'clock');

  // The birthday wins over Christmas.
  await patchSettings({ home: { widgets: [{ id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: { birthday: '12-24' } }] } });
  await p.reload();
  await expect(p.locator('.greeting-text')).toContainText('Alles Gute');

  // English interface.
  await patchSettings({ locale: { language: 'en' } });
  await p.reload();
  await expect(p.getByRole('heading', { name: 'My vaults' })).toBeVisible();
  await expect(p.getByRole('button', { name: 'New vault' })).toBeVisible();
  await expect(p.locator('.greeting-text')).toContainText('Happy birthday');
  await p.close();
  await patchSettings(RESET);
});
