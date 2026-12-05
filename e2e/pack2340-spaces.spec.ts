import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.34 (Runde 4): spaces in the top bar – create with the dialog, change and delete from their menu, drag them, show
 * them as name/symbol/both; the account menu opens below the name; no gear in the bar.
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
const spaces = async () => (await (await page.request.get('/api/v1/auth/me/settings')).json()).settings.home.spaces as { id: string; name: string; icon: string; searchScope: string; widgets: { type: string; config: { title: string } }[] }[];
/** Records, per right click, whether the browser's own menu was suppressed (after React handled it). */
const watchContextMenu = () =>
  page.evaluate(() => {
    // Captured first (the menu stops propagation), read after React's handler ran.
    const w = window as unknown as { __ev: Event[] };
    w.__ev = [];
    window.addEventListener('contextmenu', (e) => w.__ev.push(e), true);
  });
const contextMenuPrevented = () => page.evaluate(() => (window as unknown as { __ev: Event[] }).__ev.map((e) => e.defaultPrevented));
const tabs = () => page.getByRole('navigation', { name: 'Spaces' }).locator('.shell-space-tab');

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByTestId('app-topbar')).toBeVisible();
});

test.afterAll(async () => {
  const keep = (await spaces()).filter((s) => !s.id.startsWith('projekt-2340') && !s.id.startsWith('lesen-2340'));
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { home: { spaces: keep, activeSpaceId: 'default' }, appearance: { spaceTabs: 'name' } } });
  await page.context().close();
});

test('no gear in the bar; the account menu opens below the name', async () => {
  await expect(page.getByTestId('util-settings')).toHaveCount(0);
  const btn = page.getByTestId('util-account');
  const b = (await btn.boundingBox())!;
  // Click at the far left of the button: the menu still hangs below it, aligned to its right edge.
  await btn.click({ position: { x: 4, y: b.height / 2 } });
  const menu = page.locator('.context-menu');
  await expect(menu.getByRole('menuitem', { name: /^Einstellungen/ })).toBeVisible();
  const m = (await menu.boundingBox())!;
  expect(m.y).toBeGreaterThanOrEqual(b.y + b.height - 1);
  expect(Math.abs(m.x + m.width - (b.x + b.width))).toBeLessThan(3);
  await page.keyboard.press('Escape');
});

test('create a space with the dialog: its vault group says "Vaults", "+" keeps no focus ring', async () => {
  await page.getByRole('button', { name: 'Neuer Space' }).click();
  const dialog = page.getByRole('dialog', { name: 'Neuer Space' });
  await dialog.getByLabel('Name').fill('Projekt 2340');
  await dialog.getByRole('button', { name: 'Notizbuch' }).click().catch(() => undefined);
  await dialog.getByLabel('Name').press('Enter');
  await expect(dialog).toBeHidden();
  await expect(tabs().filter({ hasText: 'Projekt 2340' })).toHaveAttribute('aria-current', 'page');
  // Saved after a short pause (the settings are flushed in one go).
  await expect.poll(async () => (await spaces()).find((s) => s.name === 'Projekt 2340')?.searchScope).toBe('space');
  expect((await spaces()).find((s) => s.name === 'Projekt 2340')!.widgets[0].config.title).toBe('');
  await expect(page.locator('.space-widget-head strong').first()).toHaveText('Vaults');
  expect(await page.evaluate(() => !!document.activeElement?.closest('.shell-space-add'))).toBe(false);
});

test('right click on a space: edit (name, symbol) and delete', async () => {
  // R5-W03: our menu opens and the browser's own menu does not (the event's default is prevented).
  await watchContextMenu();
  await tabs().filter({ hasText: 'Projekt 2340' }).click({ button: 'right' });
  await expect.poll(() => contextMenuPrevented()).toEqual([true]);
  await page.locator('.context-menu').getByRole('menuitem', { name: 'Bearbeiten …' }).click();
  const dialog = page.getByRole('dialog', { name: 'Space bearbeiten' });
  await dialog.getByLabel('Name').fill('Lesen 2340');
  await dialog.getByRole('radio', { name: 'Alles' }).click();
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect(tabs().filter({ hasText: 'Lesen 2340' })).toBeVisible();
  await expect.poll(async () => (await spaces()).find((s) => s.name === 'Lesen 2340')?.searchScope).toBe('all');

  // Symbol only: the tab keeps its name for screen readers and as tooltip.
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { spaceTabs: 'icon' } } });
  await page.reload();
  const tab = page.getByRole('navigation', { name: 'Spaces' }).getByRole('button', { name: 'Lesen 2340' });
  await expect(tab).toHaveAttribute('title', 'Lesen 2340');
  await expect(tab.locator('svg')).toBeVisible();
  await expect(tab).not.toContainText('Lesen 2340');

  // The start page has no "Löschen"; the own space does.
  await watchContextMenu();
  await page.getByRole('navigation', { name: 'Spaces' }).getByRole('button', { name: 'Startseite' }).click({ button: 'right' });
  await expect(page.locator('.context-menu').getByRole('menuitem', { name: 'Löschen …' })).toHaveCount(0);
  await expect.poll(() => contextMenuPrevented()).toEqual([true]);
  await page.keyboard.press('Escape');
  await tab.click({ button: 'right' });
  await page.locator('.context-menu').getByRole('menuitem', { name: 'Löschen …' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Löschen' }).click();
  await expect(tab).toHaveCount(0);
  await expect.poll(async () => (await spaces()).some((s) => s.name === 'Lesen 2340')).toBe(false);
  await expect(page).toHaveURL(/#\/$/);
});

test('logo menu says "Neuer Space"; spaces can be dragged', async () => {
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { spaceTabs: 'name' } } });
  const now = await spaces();
  const extra = ['A', 'B'].map((n) => ({ ...now[0], id: `projekt-2340-${n.toLowerCase()}`, name: `Projekt 2340 ${n}`, widgets: [] }));
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { home: { spaces: [...now, ...extra] } } });
  await page.reload();
  await page.getByTestId('shell-home-anchor').click({ button: 'right' });
  await expect(page.locator('.context-menu').getByRole('menuitem', { name: 'Neuer Space …' })).toBeVisible();
  await page.keyboard.press('Escape');

  const a = (await tabs().filter({ hasText: 'Projekt 2340 A' }).boundingBox())!;
  const b = (await tabs().filter({ hasText: 'Projekt 2340 B' }).boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 - 10, b.y + b.height / 2, { steps: 3 });
  await page.mouse.move(a.x + 4, a.y + a.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await spaces()).map((s) => s.name).filter((n) => n.startsWith('Projekt 2340'))).toEqual(['Projekt 2340 B', 'Projekt 2340 A']);
});

test('vault groups: pick, order, move; the space search only looks in its vaults', async () => {
  const mk = async (name: string, text: string) => {
    const id = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name } })).json()).vault.id as string;
    await page.request.put(`/api/v1/vaults/${id}/content?path=Notiz.md`, { headers: CSRF, data: { content: text } });
    return id;
  };
  const garten = await mk('Garten 2340', 'Tomate2340 im Beet');
  const arbeit = await mk('Arbeit 2340', 'Tomate2340 im Büro');
  try {
    const now = await spaces();
    const group = { id: 'g2340', type: 'vaults', enabled: true, size: 'large', stackWithPrev: false, groupWithPrev: false, config: { title: 'Projekte', scope: 'pinned', groupIds: [], vaultIds: [garten], layout: 'grid', sort: 'manual', showHeader: true, excludeCourses: true, collapsed: false } };
    await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { home: { spaces: [...now, { ...now[0], id: 'projekt-2340-g', name: 'Projekt 2340 G', searchScope: 'space', aiFolderId: '', widgets: [group] }] } } });
    await page.goto('/#/space/projekt-2340-g');
    await page.reload();
    await expect(page.locator('.space-vaults-widget')).toContainText('Garten 2340');
    await expect(page.locator('.space-vaults-widget')).not.toContainText('Arbeit 2340');

    // Search of the space: only Garten has the hit.
    const search = page.getByRole('searchbox', { name: 'Vaults durchsuchen' }).or(page.getByLabel('Vaults durchsuchen'));
    await search.first().fill('Tomate2340');
    const results = page.locator('.overview-search-results');
    await expect(results).toContainText('Garten 2340');
    await expect(results).not.toContainText('Arbeit 2340');
    await search.first().fill('');

    // Edit mode: add Arbeit in the group's dialog, then move Garten into a new group.
    await page.getByRole('button', { name: 'Widgets anpassen' }).click();
    await page.getByRole('button', { name: 'Gruppe einstellen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Gruppe „Projekte“' });
    await dialog.getByRole('checkbox', { name: 'Arbeit 2340' }).check();
    await dialog.getByRole('button', { name: 'Speichern' }).click();
    await expect(page.locator('.space-vaults-widget .space-vault-name')).toHaveText(['Garten 2340', 'Arbeit 2340']);
    await page.getByRole('button', { name: 'Garten 2340: verschieben oder entfernen' }).click();
    await page.locator('.context-menu').getByRole('menuitem', { name: 'In neue Gruppe verschieben' }).click();
    await expect(page.locator('.space-vaults-widget')).toHaveCount(2);
    await expect.poll(async () => {
      const sp = (await spaces()).find((s) => s.id === 'projekt-2340-g')!;
      return sp.widgets.map((w: any) => [w.config.title, w.config.vaultIds]);
    }).toEqual([['Projekte', [arbeit]], ['Neue Gruppe', [garten]]]);
  } finally {
    for (const id of [garten, arbeit]) await page.request.delete(`/api/v1/vaults/${id}`, { headers: CSRF });
  }
});
