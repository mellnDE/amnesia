import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.1: editing invites, logo in the accent colour, settings icons in the vault, start page widgets,
 * cursor in new notes, account dialog without "Darstellung".
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

async function loginPage(browser: Browser, viewport = { width: 1400, height: 900 }) {
  const p = await (await browser.newContext({ viewport })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const settings = async () => (await (await page.request.get('/api/v1/auth/me/settings')).json()).settings;
const patchSettings = (data: unknown) => page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data });
const widgetIds = async () => (await settings()).home.widgets.map((w: any) => w.id);
const DEFAULT_WIDGETS = [
  { id: 'greeting', type: 'greeting', enabled: true, size: 'medium', config: {} },
  { id: 'clock', type: 'clock', enabled: true, size: 'medium', config: {} },
  { id: 'weather', type: 'weather', enabled: false, size: 'medium', config: {} },
];

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 210' } })).json()).vault.id;
  await page.request.put(`/api/v1/vaults/${vaultId}/content?path=Start.md`, { headers: CSRF, data: { content: '# Start\n\nInhalt für das **Notiz-Widget**.\n' } });
});

test.afterAll(async () => {
  await patchSettings({ appearance: { accent: '' }, home: { enabled: true, hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: false, widgets: DEFAULT_WIDGETS } });
});

test('clicking an invite opens a popup to change limit, validity and status', async ({ browser }) => {
  await page.request.put('/api/v1/admin/settings', { headers: CSRF, data: { invitesEnabled: true } });
  const invite = (await (await page.request.post('/api/v1/admin/invites', { headers: CSRF, data: { label: 'Popup 210', maxUses: 2 } })).json()).invite;
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Einladungen' }).click();
  const row = page.locator('tr', { hasText: 'Popup 210' });
  await expect(row).toContainText('0 / 2');
  // The copy button does not open the popup.
  await row.getByRole('button', { name: 'Link kopieren' }).click();
  await expect(page.locator('.modal')).toHaveCount(0);

  await row.click();
  const modal = page.locator('.modal', { hasText: 'Einladung bearbeiten' });
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel('Maximale Nutzungen')).toHaveValue('2');
  await modal.getByRole('button', { name: 'Limit erhöhen' }).click();
  await modal.getByRole('button', { name: 'Limit erhöhen' }).click();
  await modal.getByLabel('Gültigkeit').selectOption('30');
  await modal.getByRole('switch', { name: 'Einladung aktiv' }).uncheck();
  await modal.getByRole('button', { name: 'Speichern' }).click();
  await expect(modal).toHaveCount(0);
  await expect(row).toContainText('0 / 4');
  await expect(row).toContainText('Deaktiviert');

  // A deactivated link is invalid for guests.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`/#/invite/${invite.token}`);
  await expect(guest.getByRole('heading', { name: 'Einladung ungültig' })).toBeVisible();

  // Enter opens the popup too; reactivate and lower the limit.
  await row.focus();
  await page.keyboard.press('Enter');
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel('Gültigkeit')).toHaveValue('keep');
  await modal.getByRole('switch', { name: 'Einladung aktiv' }).check();
  await modal.getByRole('button', { name: 'Limit verringern' }).click();
  await modal.getByRole('button', { name: 'Speichern' }).click();
  await expect(row).toContainText('0 / 3');
  await expect(row).toContainText('Aktiv');
  const saved = (await (await page.request.get('/api/v1/admin/invites')).json()).invites.find((i: any) => i.id === invite.id);
  expect(new Date(saved.expiresAt).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);
  await guest.reload();
  await expect(guest.getByRole('heading', { name: 'Konto erstellen' })).toBeVisible();
  await guest.context().close();

  // Delete from the popup.
  await row.click();
  await modal.getByRole('button', { name: 'Löschen' }).click();
  await page.locator('.modal', { hasText: 'Einladung löschen?' }).getByRole('button', { name: 'Löschen' }).click();
  await expect(row).toHaveCount(0);
});

test('invite popup: accounts registered through the link open the user administration', async ({ playwright }) => {
  await page.request.put('/api/v1/admin/settings', { headers: CSRF, data: { invitesEnabled: true } });
  const invite = (await (await page.request.post('/api/v1/admin/invites', { headers: CSRF, data: { label: 'Nutzer 211' } })).json()).invite;
  const guest = await playwright.request.newContext({ baseURL: new URL(page.url()).origin });
  const r = await guest.post(`/api/v1/invites/${invite.token}/accept`, { headers: CSRF, data: { username: 'gast211', displayName: 'Gast Elf', password: 'gast211-passwort' } });
  expect(r.status()).toBe(200);
  await guest.dispose();
  await page.goto('/#/admin');
  await page.reload();
  await page.getByRole('tab', { name: 'Einladungen' }).click();
  await page.locator('tr', { hasText: 'Nutzer 211' }).click();
  const user = page.locator('.invite-user', { hasText: 'Gast Elf' });
  await expect(user).toContainText('@gast211');
  await user.click();
  // The user popup opens on top of the invite popup.
  const modals = page.locator('.modal');
  await expect(modals).toHaveCount(2);
  await expect(modals.last()).toContainText('gast211');
  await expect(modals.last().getByLabel('Anzeigename')).toHaveValue('Gast Elf');
  await page.keyboard.press('Escape');
  await expect(modals).toHaveCount(1);
  await page.keyboard.press('Escape');
});

test('default logo and favicon take the accent colour', async () => {
  await page.goto('/#/');
  const stop = page.locator('.topbar .logo-default stop').last();
  await expect(stop).toHaveAttribute('stop-color', '#6d28d9');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /favicon\.svg$/);
  await patchSettings({ appearance: { accent: '#16A34A' } });
  await page.reload();
  await expect(stop).not.toHaveAttribute('stop-color', '#6d28d9');
  const color = await stop.getAttribute('stop-color');
  expect(color).toMatch(/^#[0-9a-f]{6}$/);
  // Darker shade of the green.
  expect(parseInt(color!.slice(3, 5), 16)).toBeGreaterThan(parseInt(color!.slice(1, 3), 16));
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml,/);
  await patchSettings({ appearance: { accent: '' } });
});

test('favicon follows the theme family without accent (2.35 P1a)', async () => {
  await patchSettings({ appearance: { accent: '', appTheme: 'leaf' } });
  await page.goto('/#/');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-app-theme', 'leaf');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^data:image\/svg\+xml,/);
  // Green, not the violet of Space.
  const href = decodeURIComponent((await page.locator('link[rel="icon"]').getAttribute('href'))!);
  expect(href).not.toContain('#6d28d9');
  await patchSettings({ appearance: { appTheme: 'space' } });
  await page.reload();
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /favicon\.svg$/);
});

test('vault: vault settings above, personal settings (gear) at the bottom', async () => {
  await page.goto(`/#/vault/${vaultId}`);
  const buttons = page.locator('.ribbon > button');
  await expect(buttons.last()).toHaveAttribute('aria-label', 'Einstellungen');
  await expect(buttons.nth(-2)).toHaveAttribute('aria-label', 'Vault-Einstellungen');
  await buttons.last().click();
  await expect(page.locator('.settings-modal')).toContainText('Darstellung');
  await page.keyboard.press('Escape');
  await buttons.nth(-2).click();
  await expect(page.locator('.modal')).toContainText('Mitglieder');
  await page.keyboard.press('Escape');
});

// Since 2.15.0 a new note starts in its title (wish of the user); typing never lands in the title by accident.
test('new note: typing goes into the title first, Tab on into the text', async () => {
  await page.goto(`/#/vault/${vaultId}`);
  await page.getByRole('button', { name: 'Neue Notiz', exact: true }).click();
  const title = page.locator('input.inline-title');
  await expect(title).toBeFocused();
  await page.keyboard.type('Erste Notiz');
  await page.keyboard.press('Tab');
  await expect(page.locator('.cm-content')).toBeFocused();
  const cursor = page.locator('.cm-cursor-primary');
  await expect(cursor).toBeVisible();
  const t = (await page.locator('.inline-title').boundingBox())!;
  const c = (await cursor.boundingBox())!;
  expect(c.y).toBeGreaterThanOrEqual(t.y + t.height - 1);
  await page.keyboard.type('Erste Zeile');
  await expect(page.locator('.cm-line').first()).toHaveText('Erste Zeile');
  await expect(page.locator('.inline-title')).toHaveText('Erste Notiz');
});

test('start page widgets: greeting, hidden while searching, settings tab, arranging', async () => {
  await patchSettings({ home: { enabled: true, widgets: DEFAULT_WIDGETS } });
  await page.goto('/#/');
  await page.reload();
  const widgets = page.locator('.home-widgets');
  // Other specs may rename the admin: use the current display name.
  const name: string = (await (await page.request.get('/api/v1/auth/me')).json()).user.displayName;
  // Since 2.2 greetings rotate (built-in variants included), so only the name is certain.
  await expect(widgets.locator('.greeting-text')).toContainText(name);
  await expect(widgets.locator('.widget-time')).toHaveText(/^\d\d:\d\d$/);
  await expect(widgets.locator('[data-widget="weather"]')).toHaveCount(0);
  // Between the search and "Meine Vaults".
  const wBox = (await widgets.boundingBox())!;
  const hBox = (await page.getByRole('heading', { name: 'Meine Vaults' }).boundingBox())!;
  expect(wBox.y + wBox.height).toBeLessThanOrEqual(hBox.y);

  // Hidden while searching, back when the search is empty.
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await page.getByLabel('Vaults durchsuchen').fill('Paket');
  await expect(widgets).toHaveCount(0);
  await page.getByLabel('Vaults durchsuchen').fill('');
  await expect(widgets).toBeVisible();

  // Settings tab: switch the clock off, change the greeting text.
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Startseite' }).click();
  await page.getByRole('switch', { name: 'Uhrzeit & Datum anzeigen' }).uncheck();
  await page.locator('[data-widget-settings="greeting"] .widget-settings-name').click();
  for (const label of ['Morgen', 'Tag', 'Abend', 'Nacht']) await page.getByLabel(label, { exact: true }).fill('Hallo {vorname} ({username})');
  await page.getByLabel('Nacht', { exact: true }).press('Enter');
  await page.keyboard.press('Escape');
  await expect(widgets.locator('.widget-time')).toHaveCount(0);
  await expect(widgets.locator('.greeting-text')).toHaveText(`Hallo ${name.split(' ')[0]} (admin)`);

  // Arrange on the start page: show the clock again and drag it in front of the greeting.
  await widgets.hover();
  await page.getByRole('button', { name: 'Widgets anpassen' }).click();
  const clock = widgets.locator('[data-reorder-id="clock"]');
  await clock.getByRole('button', { name: 'Einblenden' }).click();
  const handle = clock.getByRole('button', { name: 'Uhrzeit & Datum verschieben' });
  const from = (await handle.boundingBox())!;
  const to = (await widgets.locator('[data-reorder-id="greeting"]').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(widgetIds).toEqual(['clock', 'greeting', 'weather']);
  await clock.getByLabel('Breite').selectOption('large');
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(widgets.locator('[data-reorder-id]').first()).toHaveAttribute('data-reorder-id', 'clock');
  await expect(clock).toHaveClass(/size-large/);
  await expect(widgets.locator('[data-reorder-id="weather"]')).toHaveCount(0);

  // All widgets off in the settings: nothing on the start page.
  await patchSettings({ home: { enabled: false } });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(widgets).toHaveCount(0);
});

test('weather, recently opened, own text and note widgets', async () => {
  await page.route('**/api/v1/widgets/geocode**', (r) =>
    r.fulfill({ json: { places: [{ name: 'Hamburg', region: 'Hamburg', country: 'Deutschland', lat: 53.55, lon: 9.99 }] } }),
  );
  await page.route('**/api/v1/widgets/weather**', (r) =>
    r.fulfill({
      json: {
        weather: {
          unit: 'c',
          timezone: 'Europe/Berlin',
          current: { temperature: 16.4, code: 61, isDay: true, time: '2026-10-06T12:00' },
          daily: [
            { date: '2026-10-06', code: 61, max: 19, min: 13 },
            { date: '2026-10-07', code: 0, max: 21, min: 12 },
            { date: '2026-10-08', code: 3, max: 15, min: 9 },
          ],
        },
      },
    }),
  );
  await patchSettings({
    home: {
      enabled: true,
      widgets: [
        { id: 'weather', type: 'weather', enabled: true, size: 'medium', config: {} },
        { id: 'recent', type: 'recent', enabled: true, size: 'medium', config: { count: 5 } },
        { id: 'text', type: 'text', enabled: true, size: 'large', config: { title: 'Notiz an mich', text: 'Heute ist **{wochentag}**.' } },
        { id: 'note', type: 'note', enabled: true, size: 'large', config: { vaultId, path: 'Start.md', maxHeight: 300 } },
      ],
    },
  });
  // Open a note so it shows up under "Zuletzt geöffnet".
  await page.goto(`/#/vault/${vaultId}/Start.md`);
  await expect(page.locator('.cm-content')).toContainText('Notiz-Widget');
  await page.goto('/#/');
  await page.reload();
  const widgets = page.locator('.home-widgets');

  // Weather: pick a place in the settings.
  await widgets.locator('[data-widget="weather"]').getByRole('button', { name: 'Ort für das Wetter auswählen' }).click();
  await expect(page.locator('[data-widget-settings="weather"] .widget-settings-config')).toBeVisible();
  await page.getByPlaceholder('Ort suchen …').fill('Hamb');
  await page.getByRole('option', { name: /Hamburg/ }).click();
  await expect(page.locator('[data-widget-settings="weather"]')).toContainText('Hamburg');
  await page.keyboard.press('Escape');
  const weather = widgets.locator('[data-widget="weather"]');
  await expect(weather.locator('.weather-temp')).toHaveText('16°C');
  await expect(weather).toContainText('Regen · Hamburg');
  await expect(weather.locator('.weather-day')).toHaveCount(3);

  await expect(widgets.locator('[data-widget="recent"]')).toContainText('Start');
  await expect(widgets.locator('[data-widget="recent"]')).toContainText('Paket 210');
  await expect(widgets.locator('[data-widget="text"] strong')).toHaveText(/^(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag)$/);
  await expect(widgets.locator('[data-widget="note"] .widget-note-body strong')).toHaveText('Notiz-Widget');

  // Clicking an entry opens the note in its vault.
  await widgets.locator('.recent-item', { hasText: 'Start' }).click();
  await expect(page).toHaveURL(new RegExp(`#/vault/${vaultId}/Start\\.md`));
  await page.unrouteAll();
});

test('greeting like a new Claude chat, widgets above the search, spacer', async () => {
  await page.route('**/api/v1/widgets/geocode**', (r) => r.fulfill({ json: { places: [{ name: 'Kiel', region: 'Schleswig-Holstein', country: 'Deutschland', lat: 54.32, lon: 10.12 }] } }));
  await page.route('**/api/v1/widgets/weather**', (r) =>
    r.fulfill({ json: { weather: { unit: 'c', timezone: 'Europe/Berlin', current: { temperature: 12.6, code: 0, isDay: true, time: '2026-10-06T12:00' }, daily: [] } } }),
  );
  await patchSettings({
    overview: { alwaysShowSearch: true },
    home: {
      enabled: true,
      widgets: [
        { id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: {} },
        { id: 'abstand', type: 'spacer', enabled: true, size: 'large', config: { height: 32 } },
      ],
    },
  });
  await page.goto('/#/');
  await page.reload();
  const widgets = page.locator('.home-widgets');
  const greeting = widgets.locator('.greeting-body');
  await expect(greeting).toBeVisible();

  // Order: widgets → search → "Meine Vaults".
  const w = (await widgets.boundingBox())!;
  const search = (await page.locator('.overview-search').boundingBox())!;
  const heading = (await page.getByRole('heading', { name: 'Meine Vaults' }).boundingBox())!;
  expect(w.y + w.height).toBeLessThanOrEqual(search.y);
  expect(search.y + search.height).toBeLessThanOrEqual(heading.y);

  // Centred, icon in the accent colour, info line with time and date.
  const text = (await greeting.locator('.greeting-text').boundingBox())!;
  expect(Math.abs(text.x + text.width / 2 - (w.x + w.width / 2))).toBeLessThan(3);
  expect(parseFloat(await greeting.locator('.greeting-text').evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(28);
  const icon = greeting.locator('.greeting-icon');
  await expect(icon).toBeVisible();
  const [iconColor, accent] = await icon.evaluate((el) => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--accent)';
    document.body.appendChild(probe);
    const a = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(el).color, a];
  });
  expect(iconColor).toBe(accent);
  await expect(greeting.locator('.greeting-time')).toHaveText(/^\d\d:\d\d$/);
  await expect(greeting.locator('.greeting-info')).toContainText(/(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag), \d+\./);

  // Settings: hide the time, show the weather for a place.
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Startseite' }).click();
  await page.locator('[data-widget-settings="greeting"] .widget-settings-name').click();
  await page.getByRole('switch', { name: 'Uhrzeit anzeigen', exact: true }).uncheck();
  await page.getByRole('switch', { name: 'Wetter anzeigen', exact: true }).check();
  await page.getByPlaceholder('Ort suchen …').fill('Kiel');
  await page.getByRole('option', { name: /Kiel/ }).click();
  await page.keyboard.press('Escape');
  await expect(greeting.locator('.greeting-time')).toHaveCount(0);
  await expect(greeting.locator('.greeting-weather')).toHaveText('13° Klar');

  // Spacer: no card outside the customize mode, height adjustable in it.
  const spacer = widgets.locator('[data-reorder-id="abstand"]');
  expect(await spacer.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px');
  await widgets.hover();
  await page.getByRole('button', { name: 'Widgets anpassen' }).click();
  await spacer.getByLabel('Höhe des Abstands').fill('80');
  await spacer.getByLabel('Höhe des Abstands').press('Enter');
  await expect.poll(async () => (await settings()).home.widgets.find((x: any) => x.id === 'abstand').config.height).toBe(80);
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect.poll(async () => Math.round((await spacer.boundingBox())!.height)).toBe(80);

  // A spacer can be added from the menu.
  await widgets.hover();
  await page.getByRole('button', { name: 'Widgets anpassen' }).click();
  await page.getByRole('button', { name: 'Widget', exact: true }).click();
  await page.locator('.context-menu').getByText('Abstand', { exact: true }).click();
  await expect.poll(async () => (await settings()).home.widgets.filter((x: any) => x.type === 'spacer').length).toBe(2);
  await page.getByRole('button', { name: 'Fertig' }).click();
  await patchSettings({ overview: { alwaysShowSearch: false } });
  await page.unrouteAll();
});

test('start page switches: keep widgets while searching, hide the vault header, search replaces the widgets', async () => {
  await patchSettings({ overview: { alwaysShowSearch: false }, home: { enabled: true, hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: false, widgets: DEFAULT_WIDGETS } });
  await page.goto('/#/');
  await page.reload();
  const widgets = page.locator('.home-widgets');
  const field = page.getByLabel('Vaults durchsuchen');

  // Switches in the settings.
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Startseite' }).click();
  await page.getByRole('switch', { name: 'Widgets bei Suche ausblenden' }).uncheck();
  await page.getByRole('switch', { name: 'Kopfzeile „Meine Vaults“ anzeigen' }).uncheck();
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await settings()).home).toMatchObject({ hideWidgetsOnSearch: false, showVaultsHeader: false });

  // Header row gone; Cmd/Ctrl+F still opens the search, widgets stay above the results.
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toHaveCount(0);
  for (const name of ['Neue Gruppe', 'Neuer Vault', 'Vaults neu laden', 'Suche öffnen']) await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
  await page.locator('body').click({ position: { x: 5, y: 300 } });
  await page.keyboard.press('ControlOrMeta+f');
  await field.fill('Paket');
  await expect(page.locator('.overview-search-results')).toBeVisible();
  await expect(widgets).toBeVisible();
  const wBox = (await widgets.boundingBox())!;
  const sBox = (await field.boundingBox())!;
  expect(wBox.y + wBox.height).toBeLessThanOrEqual(sBox.y);
  await field.fill('');
  await field.press('Escape');

  // Replace mode: the opened search takes the place of the widgets, the vaults do not move.
  await patchSettings({ home: { hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: true } });
  await page.reload();
  await expect(widgets).toBeVisible();
  const card = page.locator('.vault-section').first();
  const before = (await card.boundingBox())!.y;
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await expect(field).toBeFocused();
  await expect(widgets).toHaveCount(0);
  expect(Math.abs((await card.boundingBox())!.y - before)).toBeLessThanOrEqual(1);
  await field.press('Escape');
  await expect(widgets).toBeVisible();

  // Off again: the search opens below the widgets.
  await patchSettings({ home: { replaceWidgetsWithSearch: false } });
  await page.reload();
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await expect(widgets).toBeVisible();
  expect((await widgets.boundingBox())!.y).toBeLessThan((await field.boundingBox())!.y);
  await field.press('Escape');
  await patchSettings({ home: { hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: false } });
});

test('account dialog has no "Darstellung" section any more', async () => {
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Konto' }).click();
  await page.getByRole('menuitem', { name: 'Konto & Profil' }).click();
  const modal = page.locator('.modal', { hasText: 'Abmelden' });
  await expect(modal).toBeVisible();
  await expect(modal).not.toContainText('Darstellung');
  await page.keyboard.press('Escape');
});

test('phone: widgets take the full width', async ({ browser }) => {
  await patchSettings({ home: { enabled: true, widgets: DEFAULT_WIDGETS } });
  const phone = await loginPage(browser, { width: 390, height: 844 });
  const greeting = phone.locator('[data-reorder-id="greeting"]');
  await expect(greeting).toBeVisible();
  const g = (await greeting.boundingBox())!;
  const c = (await phone.locator('[data-reorder-id="clock"]').boundingBox())!;
  expect(c.y).toBeGreaterThan(g.y + g.height - 1);
  expect(c.width).toBeGreaterThan(300);
  await phone.context().close();
});
