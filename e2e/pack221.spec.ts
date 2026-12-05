import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.2.1: search settings (standard search / Spotlight tab), rotation size with a greeting, arrow keys,
 * rotation kept across the search, Spotlight entry animation, icon picker for custom days.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

async function loginPage(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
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
  hotkeys: {},
  home: { enabled: true, hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: false, rotation: { all: false, interval: 12 }, presets: [], widgets: DEFAULT_WIDGETS },
};
/** Greeting first, then a 4px spacer in the same rotating cell (the reported case). */
const GREETING_ROTATION = [
  { id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: { showTime: false } },
  { id: 'gap', type: 'spacer', enabled: true, size: 'large', stackWithPrev: true, config: { height: 4 } },
  { id: 'clock', type: 'clock', enabled: true, size: 'large', stackWithPrev: true, config: {} },
];

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  await patchSettings(RESET);
});

test.afterAll(async () => {
  await patchSettings(RESET);
});

test('start page has its own search settings, Spotlight has its own tab', async () => {
  await page.reload();
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Startseite' }).click();
  const modal = page.locator('.settings-modal');
  await expect(modal.getByText('Widgets durch Suche ersetzen')).toBeVisible();
  await expect(modal.getByText('Suche immer anzeigen')).toBeVisible();
  await expect(modal.getByText('Position der Suche')).toHaveCount(0);
  // 2.5: no choice between standard search and Spotlight any more.
  await expect(modal.getByRole('combobox', { name: 'Suche auf der Startseite' })).toHaveCount(0);
  await modal.getByRole('button', { name: 'Einstellungen → Suche' }).click();
  await expect(modal.getByRole('heading', { name: 'Spotlight' })).toBeVisible();
  await expect(modal.getByText('Spotlight als Suche der Startseite')).toHaveCount(0);
  await expect(modal.getByText('Auf der Startseite dauerhaft anzeigen')).toHaveCount(0);
  await modal.getByRole('radiogroup', { name: 'Position' }).getByRole('radio', { name: 'Unten' }).click();
  await expect.poll(async () => (await settings()).spotlight.position).toBe('bottom');
  // The duplicate switch in "Dateien & Übersicht" is gone; 2.18.1: the section itself too (its settings moved).
  await expect(page.locator('.settings-nav').getByRole('button', { name: 'Dateien & Übersicht' })).toHaveCount(0);
  await expect(modal.getByText('Suche in der Vault-Übersicht immer anzeigen')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await patchSettings(RESET);
});

test('Spotlight animates in from the first frame', async () => {
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  // Record the first class the panel is rendered with.
  await page.evaluate(() => {
    const w = window as unknown as { firstSpotlight?: string };
    new MutationObserver(() => {
      const el = document.querySelector('.spotlight');
      if (el && !w.firstSpotlight) w.firstSpotlight = `${el.className}|${!!document.querySelector('.spotlight-backdrop')}`;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.keyboard.press('ControlOrMeta+Shift+k');
  await expect(page.locator('.spotlight')).toHaveClass(/is-open/);
  const first = await page.evaluate(() => (window as unknown as { firstSpotlight?: string }).firstSpotlight);
  expect(first).toMatch(/is-entering/);
  expect(first).toMatch(/\|true$/);
  await page.keyboard.press('Escape');
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await patchSettings(RESET);
});

test('a rotating cell is as tall as its tallest widget, also after editing', async () => {
  await patchSettings({ home: { widgets: GREETING_ROTATION } });
  await page.reload();
  const cell = page.locator('.widget-rotating');
  await expect(cell).toHaveAttribute('data-active', 'greeting');
  const fits = async () => {
    const stage = (await cell.locator('.rotation-stage').boundingBox())!;
    const text = (await cell.locator('.greeting-body').boundingBox())!;
    return stage.height >= text.height - 1 && text.height > 40;
  };
  await expect.poll(fits).toBe(true);
  // Edit mode and Esc (nothing changed → no question) remounts the cell.
  await page.getByRole('button', { name: 'Widgets anpassen' }).click();
  await expect(page.locator('.home-widgets.customizing')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.home-widgets.customizing')).toHaveCount(0);
  await expect.poll(fits).toBe(true);
});

test('arrow keys switch a rotating cell', async () => {
  const cell = page.locator('.widget-rotating');
  await cell.focus();
  await page.keyboard.press('ArrowRight');
  await expect(cell).toHaveAttribute('data-active', 'gap');
  await page.keyboard.press('ArrowRight');
  await expect(cell).toHaveAttribute('data-active', 'clock');
  await page.keyboard.press('ArrowLeft');
  await expect(cell).toHaveAttribute('data-active', 'gap');
  // Hovered (not focused) works as well.
  await page.locator('body').click({ position: { x: 3, y: 3 } });
  await cell.hover();
  await page.keyboard.press('ArrowRight');
  await expect(cell).toHaveAttribute('data-active', 'clock');
});

test('opening the search keeps the rotation position', async () => {
  await patchSettings({ home: { replaceWidgetsWithSearch: true } });
  await page.reload();
  const cell = page.locator('.widget-rotating');
  await cell.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(cell).toHaveAttribute('data-active', 'clock');
  // Standard search in place of the widgets: the cell is unmounted and comes back at the same widget.
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await expect(page.locator('.widget-rotating')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(cell).toHaveAttribute('data-active', 'clock');
  // Spotlight above the page does not reset it either.
  await page.reload();
  await cell.focus();
  await page.keyboard.press('ArrowRight');
  await expect(cell).toHaveAttribute('data-active', 'gap');
  await page.keyboard.press('ControlOrMeta+Shift+k');
  await expect(page.locator('.spotlight')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await expect(cell).toHaveAttribute('data-active', 'gap');
  await patchSettings(RESET);
});

test('custom days pick any icon like vaults do', async () => {
  await patchSettings({ home: { widgets: [{ id: 'greeting', type: 'greeting', enabled: true, size: 'large', config: { customDays: [{ id: 'd1', date: '01-01', text: 'Eigener Tag', icon: 'star' }] } }] } });
  await page.reload();
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Startseite' }).click();
  await page.locator('[data-widget-settings="greeting"] .widget-settings-name').click();
  const day = page.locator('[data-custom-day="d1"]');
  await day.getByRole('button', { name: 'Torte' }).click();
  await expect.poll(async () => (await settings()).home.widgets[0].config.customDays[0].icon).toBe('cake');
  await day.getByRole('button', { name: 'Weitere Symbole' }).click();
  await page.getByLabel('Symbole suchen').fill('rocket');
  await page.getByRole('option', { name: 'rocket', exact: true }).click();
  await expect.poll(async () => (await settings()).home.widgets[0].config.customDays[0].icon).toBe('rocket');
  // The picked icon joins the quick choice.
  await expect(day.getByRole('button', { name: 'rocket' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await patchSettings(RESET);
});
