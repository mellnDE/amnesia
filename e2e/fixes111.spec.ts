import { expect, test, type APIRequestContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 1.1.1 fixes: overview drag & drop (markers, groups), layouts, search shortcut, vault icon,
 * "Neue Base" button, map tiles, clicks into coloured text, word stats and TOC.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

let h: Record<string, string>;
let page: Page;
let vaultId: string;

const put = (request: APIRequestContext, p: string, content: string) => request.put(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { headers: h, data: { content } });
const read = async (request: APIRequestContext, p: string) => (await (await request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { headers: h })).json()).content as string;

// API calls reuse the browser session (cookie + CSRF header): logins are rate limited per user.
test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  h = { 'X-Requested-With': 'vault' };
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: h, data: { name: 'Fixes 111' } })).json()).vault.id;
  await page.reload();
});

test('overview: drop markers are cleared, groups can be dragged, no folder layout, no owner badge, Ctrl/Cmd+F', async () => {
  for (const name of ['Gruppe A', 'Gruppe B']) {
    await page.getByRole('button', { name: 'Neue Gruppe' }).click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await page.getByRole('button', { name: 'Erstellen' }).click();
  }
  const section = (name: string) => page.locator('section[data-section]', { has: page.getByRole('heading', { name, exact: true }) });
  await expect(section('Gruppe B')).toBeVisible();

  // Drag a vault into a group (onto the empty area) and then onto another tile of that group.
  const tile = page.locator('[data-vault]', { hasText: 'Fixes 111' });
  await tile.dragTo(section('Gruppe A'));
  await expect(section('Gruppe A').locator('[data-vault]', { hasText: 'Fixes 111' })).toBeVisible();
  await expect(page.locator('.drop-over, .drop-before')).toHaveCount(0);

  // Group B before group A via its header.
  const order = () => page.locator('section[data-section] h2').allTextContents();
  expect((await order()).indexOf('Gruppe A')).toBeLessThan((await order()).indexOf('Gruppe B'));
  await section('Gruppe B').locator('.vault-section-head').dragTo(section('Gruppe A'), { targetPosition: { x: 40, y: 4 } });
  await expect.poll(async () => (await order()).indexOf('Gruppe B') < (await order()).indexOf('Gruppe A')).toBe(true);
  await expect(page.locator('.drop-group-before, .drop-group-after')).toHaveCount(0);
  await page.reload();
  await expect.poll(async () => (await order()).indexOf('Gruppe B') < (await order()).indexOf('Gruppe A')).toBe(true);

  // Layout menu without "Ordner"; own tiles without "Besitzer".
  await section('Gruppe A').getByRole('button', { name: 'Optionen für Gruppe A' }).click();
  await page.getByRole('menuitem', { name: 'Darstellung' }).hover();
  await expect(page.getByRole('menuitem', { name: 'Kacheln' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Ordner/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.vault-card', { hasText: 'Fixes 111' })).not.toContainText('Besitzer');

  // Ctrl/Cmd+F focuses the search, Escape clears it.
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByLabel('Vaults durchsuchen')).toBeFocused();
  await page.keyboard.type('Fix');
  await expect(page.locator('.overview-search-results')).toBeVisible();
  await page.keyboard.press('Escape');
  // Escape clears and closes the (collapsible) search.
  await expect(page.getByLabel('Vaults durchsuchen')).toHaveCount(0);
});

test('vault icon is chosen in the settings and shown in sidebar and overview', async () => {
  await page.goto(`/#/vault/${vaultId}`);
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  // 2.18.1: the icon saves at once (no "Speichern" any more).
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/vaults\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok()), page.getByRole('button', { name: 'Reisen' }).click()]);
  await expect(page.getByRole('button', { name: 'Reisen' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.sidebar.left .vault-name svg.lucide-plane')).toBeVisible();
  await page.goto('/#/');
  await expect(page.locator('.vault-card', { hasText: 'Fixes 111' }).locator('svg.lucide-plane')).toBeVisible();
});

test('"Neue Base" in the sidebar creates a base', async () => {
  await page.goto(`/#/vault/${vaultId}`);
  // Like Obsidian: an empty "Unbenannt.base" opens with its title ready for renaming.
  // 2.24: "Neue Base" sits in the "+" menu ("Neu …") of the tree header.
  await page.locator('.sidebar-header').first().getByRole('button', { name: 'Neu …' }).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Neue Base', exact: true }).click();
  const title = page.locator('.view-header input.current');
  await expect(title).toBeFocused();
  // Only the name is edited, the extension stays (2.18.2, A-3).
  await expect(title).toHaveValue('Unbenannt');
  await title.pressSequentially('Orte'); // the name is selected, the extension stays
  await title.press('Enter');
  await expect(page.getByRole('treeitem', { name: /^Orte/ })).toBeVisible();
  await expect.poll(async () => (await page.request.get(`/api/v1/vaults/${vaultId}/content?path=Orte.base`, { headers: h })).status()).toBe(200);
  // The empty base shows one table "Sicht" with the file name.
  const base = page.locator('.base-file-view .base-view');
  await expect(base.getByRole('button', { name: 'Sicht ändern' })).toContainText('Sicht');
  await expect(base.locator('thead th')).toHaveCount(1);
});

test('map: tiles are requested with a referrer, the map stays below menus', async () => {
  await put(page.request, 'Berlin.md', '---\nort: 52.52, 13.40\n---\nBerlin\n');
  await put(page.request, 'Karte.base', 'views:\n  - type: map\n    name: Karte\n    coordinates: note.ort\n    mapTiles: https://tile.openstreetmap.org/{z}/{x}/{y}.png\n  - type: table\n    name: Tabelle\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Karte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await expect(base.locator('.base-map-marker')).toHaveCount(1);
  await expect(base.locator('.leaflet-tile').first()).toHaveAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  // The view menu opens above the map and switching works.
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Tabelle/ }).click();
  await expect(base.locator('table')).toBeVisible();
});

test('clicking into coloured text places the cursor in the text, not in the style attribute', async () => {
  await put(page.request, 'Farbe.md', 'Ein <mark style="background: #FFB8EBA6;">markiertes</mark> und <span style="color: #E5484D;">rotes</span> Wort\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Farbe.md')}`);
  const marked = page.locator('.cm-mark-colored', { hasText: 'markiertes' });
  await expect(marked).toBeVisible();
  await expect(page.locator('.cm-line').first()).not.toContainText('style=');
  await marked.click();
  // The tags stay hidden while the cursor is inside.
  await expect(page.locator('.cm-line').first()).not.toContainText('style=');
  await page.keyboard.type('X');
  await expect.poll(() => read(page.request, 'Farbe.md')).toMatch(/<mark style="background: #FFB8EBA6;">[a-z]*X[a-z]*<\/mark>/);
  await page.locator('.cm-text-colored', { hasText: 'rotes' }).click();
  await page.keyboard.type('Y');
  await expect.poll(() => read(page.request, 'Farbe.md')).toMatch(/<span style="color: #E5484D;">[a-z]*Y[a-z]*<\/span>/);
});

test('word stats and TOC are native: status bar, statistics panel, TOC keeps the frontmatter', async () => {
  await put(page.request, 'Plan.md', '---\ntags: [projekt]\n---\n# Plan\n\n## Ziele\n\nText\n\n## Schritte\n');
  await page.goto(`/#/vault/${vaultId}/Plan.md`);
  await page.reload();
  await expect(page.locator('.statusbar')).toContainText('Wörter');
  await expect(page.locator('.panel-section h4', { hasText: 'Statistik' })).toBeVisible();
  await page.getByRole('button', { name: 'Befehlspalette' }).click();
  await page.getByLabel('Befehl suchen').fill('Inhaltsverzeichnis');
  await page.getByRole('option', { name: /Inhaltsverzeichnis einfügen/ }).click();
  await expect.poll(() => read(page.request, 'Plan.md')).toContain('<!-- toc -->');
  const text = await read(page.request, 'Plan.md');
  expect(text.startsWith('---\ntags: [projekt]\n---\n# Plan\n<!-- toc -->\n- [[#Ziele]]\n- [[#Schritte]]\n<!-- /toc -->\n\n## Ziele')).toBe(true);
  // No extension tab any more.
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await expect(page.locator('.modal').getByRole('button', { name: 'Extensions' })).toHaveCount(0);
  await page.keyboard.press('Escape');
});
