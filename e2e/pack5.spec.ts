import { expect, test, type APIRequestContext, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * Feature pack 5: properties & tags GUI, bases (table/cards/list/map, embeds), vault overview with
 * groups/search/archive, reading mode default, custom file order (Struktur), highlights.
 */

const admin = seed.admin;
const lena = seed.users[0];
const tom = seed.users[1];

test.describe.configure({ mode: 'serial' });

async function apiLogin(request: APIRequestContext, u: { username: string; password: string }) {
  const r = await request.post('/api/v1/auth/login', { headers: { 'X-Requested-With': 'vault' }, data: { username: u.username, password: u.password } });
  expect(r.ok(), `login ${u.username}: ${r.status()} ${await r.text()}`).toBeTruthy();
  return (await r.json()).token as string;
}

async function loginPage(browser: Browser, u: { username: string; password: string }): Promise<Page> {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(u.username);
  await page.getByLabel('Passwort').fill(u.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return page;
}

let adminH: Record<string, string>;
let page: Page;
let vaultId: string;
let ids: Record<string, string>;

const put = (request: APIRequestContext, path: string, content: string, v = vaultId) =>
  request.put(`/api/v1/vaults/${v}/content?path=${encodeURIComponent(path)}`, { headers: adminH, data: { content } });
const content = async (request: APIRequestContext, path: string, v = vaultId) =>
  (await (await request.get(`/api/v1/vaults/${v}/content?path=${encodeURIComponent(path)}`, { headers: adminH })).json()).content as string;

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password } });
  adminH = { Authorization: `Bearer ${await apiLogin(request, admin)}` };
  for (const u of [lena, tom]) await request.post('/api/v1/admin/users', { headers: adminH, data: { username: u.username, password: u.password, displayName: u.displayName } });
  ids = Object.fromEntries((await (await request.get('/api/v1/admin/users', { headers: adminH })).json()).users.map((u: any) => [u.username, u.id]));
  vaultId = (await (await request.post('/api/v1/vaults', { headers: adminH, data: { name: 'Paket 5' } })).json()).vault.id;
  await put(request, 'Bücher/Dune.md', '---\nautor: Frank Herbert\nseiten: 600\ngelesen: true\nort: 52.52, 13.40\ntags:\n  - buch\n---\nWüstenplanet\n');
  await put(request, 'Bücher/Faust.md', '---\nautor: Goethe\nseiten: 200\ngelesen: false\nort: 50.11, 8.68\ntags: [buch]\n---\nFaust\n');
  await put(request, 'Bücher/Momo.md', '---\nautor: Michael Ende\nseiten: 300\ntags: [buch]\n---\nMomo\n');
  await put(request, 'Bücher.base', 'filters:\n  and:\n    - file.inFolder("Bücher")\nformulas:\n  dick: "if(seiten > 250, \\"dick\\", \\"dünn\\")"\nviews:\n  - type: table\n    name: Alle\n    order:\n      - file.name\n      - autor\n      - seiten\n      - formula.dick\n    sort:\n      - property: seiten\n        direction: DESC\n  - type: map\n    name: Orte\n    coordinates: note.ort\n');
  await request.put(`/api/v1/vaults/${vaultId}/members/${ids[lena.username]}`, { headers: adminH, data: { role: 'editor' } });
  page = await loginPage(browser, admin);
});

test('tags and properties can be edited in the GUI', async ({ request }) => {
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Bücher/Momo.md')}`);
  const props = page.locator('.cm-content .properties');
  await expect(props.getByLabel('autor')).toHaveValue('Michael Ende');
  // Tag via the properties panel.
  await props.getByLabel('Tag zu tags hinzufügen').fill('kinderbuch');
  await props.getByLabel('Tag zu tags hinzufügen').press('Enter');
  await expect(props.locator('.chip', { hasText: 'kinderbuch' })).toBeVisible();
  // Tag via the right panel, removal via ✕.
  await page.getByLabel('Tag zu Notiz hinzufügen').fill('#fantasy');
  await page.getByLabel('Tag zu Notiz hinzufügen').press('Enter');
  await expect(page.locator('.right-tags .chip', { hasText: 'fantasy' })).toBeVisible();
  await props.getByRole('button', { name: 'buch entfernen', exact: true }).click();
  // Scalar property.
  await props.getByLabel('seiten').fill('320');
  await props.getByLabel('seiten').press('Enter');
  await expect.poll(() => content(request, 'Bücher/Momo.md')).toContain('seiten: 320');
  const text = await content(request, 'Bücher/Momo.md');
  expect(text).toContain('tags:\n  - kinderbuch\n  - fantasy');
  expect(text).not.toMatch(/- buch\n/);
  expect(text.endsWith('---\nMomo\n')).toBe(true);
  // Header button.
  await page.getByRole('button', { name: 'Tag hinzufügen' }).click();
  await page.getByLabel('Tag', { exact: true }).fill('lesen');
  await page.locator('.modal').getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect.poll(() => content(request, 'Bücher/Momo.md')).toContain('  - lesen');
});

test('base: table with formula, sort, inline editing, map, filter GUI', async ({ request }) => {
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Bücher.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await expect(base.locator('.base-count')).toHaveText('3 Ergebnisse');
  const rows = base.locator('tbody tr');
  await expect(rows.first()).toContainText('Dune');
  await expect(rows.first()).toContainText('dick');
  await expect(rows.nth(1)).toContainText('Momo');
  await expect(rows.last()).toContainText('dünn');
  // Edit a cell → the note's frontmatter changes.
  await rows.filter({ hasText: 'Faust' }).locator('td').nth(1).dblclick();
  await base.getByLabel('Wert bearbeiten').fill('J. W. Goethe');
  await base.getByLabel('Wert bearbeiten').press('Enter');
  await expect(rows.filter({ hasText: 'Faust' })).toContainText('J. W. Goethe');
  await expect.poll(() => content(request, 'Bücher/Faust.md')).toContain('autor: J. W. Goethe');
  // Filter via GUI: only books with more than 250 pages.
  await base.getByRole('button', { name: 'Filter' }).click();
  const viewFilter = base.locator('.filter-editor').first();
  await viewFilter.getByRole('button', { name: 'Filter hinzufügen' }).click();
  await viewFilter.getByLabel('Eigenschaft').selectOption('note.seiten');
  await viewFilter.getByLabel('Operator').selectOption('gt');
  await viewFilter.getByLabel('Wert').fill('250');
  await viewFilter.getByLabel('Wert').press('Enter');
  await expect(base.locator('.base-count')).toHaveText('2 Ergebnisse');
  await expect.poll(() => content(request, 'Bücher.base')).toContain('seiten > 250');
  // Map view with markers.
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Orte/ }).click();
  await expect(base.locator('.base-map-marker')).toHaveCount(2);
  await expect(base.locator('.base-map-hint')).toContainText('1 von 3');
});

test('embedded base in a note and reading mode default with clickable tasks', async ({ request }) => {
  await put(request, 'Übersicht.md', '# Übersicht\n\n- [ ] Aufgabe eins\n- [ ] Aufgabe zwei\n\n```base\nfilters: \'file.hasTag("buch")\'\nviews:\n  - type: list\n    name: Liste\n```\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Übersicht.md')}`);
  await expect(page.locator('.cm-base-widget .bases-list-item')).toHaveCount(2); // Dune, Faust (Momo lost the tag)
  // Reader-mode vault: notes open for reading.
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  // 2.18.1: switches save at once.
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/vaults\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok()), page.getByLabel('Notizen standardmäßig im Lesemodus öffnen').check()]);
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(page.locator('.reading-view')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bearbeiten' })).toBeVisible();
  await expect(page.locator('.reading-view .base-embed .bases-list-item')).toHaveCount(2);
  await page.locator('.reading-view li.task-list-item', { hasText: 'Aufgabe zwei' }).locator('input').click();
  await expect.poll(() => content(request, 'Übersicht.md')).toContain('- [x] Aufgabe zwei');
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
  await request.patch(`/api/v1/vaults/${vaultId}`, { headers: adminH, data: { readModeDefault: false } });
});

test('highlights: selection toolbar and context menu write Obsidian-compatible markup, old colour markup still renders', async ({ request }) => {
  await put(request, 'Farben.md', '<span style="color: #E5484D;">Rot</span> und Gelb\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Farben.md')}`);
  await page.reload();
  const line = page.locator('.cm-line', { hasText: 'Rot und Gelb' });
  await line.dblclick({ position: { x: 8, y: 8 } }); // "Rot"
  const toolbar = page.locator('.sel-toolbar');
  await expect(toolbar).toBeVisible();
  // Colorful (text colours) is gone; highlights stay.
  await expect(toolbar.getByRole('button', { name: 'Textfarbe: Rot' })).toHaveCount(0);
  await expect(toolbar.getByRole('button', { name: 'Hervorheben: Gelb' })).toBeVisible();
  // Highlight "Gelb" in yellow via the context menu (Obsidian 1.14 syntax).
  await page.locator('.cm-content').click();
  const line2 = page.locator('.cm-line', { hasText: 'Gelb' });
  const box = (await line2.boundingBox())!;
  await page.mouse.dblclick(box.x + box.width - 20, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width - 20, box.y + box.height / 2, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Formatieren' }).hover();
  await page.getByRole('menuitem', { name: 'Hervorheben' }).hover();
  await page.getByRole('menuitem', { name: 'Gelb' }).click();
  await expect.poll(() => content(request, 'Farben.md')).toContain('==🟡Gelb==');
  // Rendered in the editor without the tags and in reading view with the color.
  await page.locator('.cm-content').press('ControlOrMeta+End');
  await expect(page.locator('.cm-text-colored', { hasText: 'Rot' })).toHaveCSS('color', 'rgb(229, 72, 77)');
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(page.locator('.reading-view mark.hl-yellow', { hasText: 'Gelb' })).toBeVisible();
});

test('structure: custom order by drag & drop, shared with other members', async ({ browser, request }) => {
  await request.put(`/api/v1/vaults/${vaultId}/settings`, { headers: adminH, data: { structure: { sort: 'custom' } } });
  await page.goto(`/#/vault/${vaultId}`);
  await page.reload();
  const folder = page.getByRole('treeitem', { name: /^Bücher$/ });
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  const names = () => page.locator('.tree-item .name').allTextContents();
  await expect.poll(names).toEqual(expect.arrayContaining(['Dune', 'Faust', 'Momo']));
  // Drag "Momo" onto the upper part of "Dune".
  const momo = page.getByRole('treeitem', { name: /^Momo/ });
  const dune = page.getByRole('treeitem', { name: /^Dune/ });
  await momo.dragTo(dune, { targetPosition: { x: 30, y: 2 } });
  await expect.poll(async () => (await names()).filter((n) => ['Dune', 'Faust', 'Momo'].includes(n))).toEqual(['Momo', 'Dune', 'Faust']);
  // Context menu "Nach unten".
  await page.getByRole('treeitem', { name: /^Momo/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Nach unten' }).click();
  await expect.poll(async () => (await names()).filter((n) => ['Dune', 'Faust', 'Momo'].includes(n))).toEqual(['Dune', 'Momo', 'Faust']);
  // Lena sees the same order.
  const lenaPage = await loginPage(browser, lena);
  await lenaPage.goto(`/#/vault/${vaultId}`);
  await lenaPage.getByRole('treeitem', { name: /^Bücher$/ }).click();
  await expect.poll(async () => (await lenaPage.locator('.tree-item .name').allTextContents()).filter((n) => ['Dune', 'Faust', 'Momo'].includes(n))).toEqual(['Dune', 'Momo', 'Faust']);
  await lenaPage.close();
});

test('overview: groups with own layout and sort, move via menu, cross-vault search', async ({ request }) => {
  await request.post('/api/v1/vaults', { headers: adminH, data: { name: 'Analysis' } });
  await request.post('/api/v1/vaults', { headers: adminH, data: { name: 'Zoologie' } });
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Neue Gruppe' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Uni');
  await page.getByRole('button', { name: 'Erstellen' }).click();
  const uni = page.locator('section[data-section]', { has: page.getByRole('heading', { name: 'Uni' }) });
  await expect(uni).toBeVisible();
  for (const name of ['Analysis', 'Zoologie']) {
    await page.locator('[data-vault]', { hasText: name }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Verschieben nach …' }).hover();
    await page.getByRole('menuitem', { name: 'Uni' }).click();
    await expect(uni.locator('[data-vault]', { hasText: name })).toBeVisible();
  }
  // Layout "Liste" and sort Z–A for this group only.
  await uni.getByRole('button', { name: 'Optionen für Uni' }).click();
  await page.getByRole('menuitem', { name: 'Darstellung' }).hover();
  await page.getByRole('menuitem', { name: 'Liste' }).click();
  await expect(uni.locator('.vault-row')).toHaveCount(2);
  await uni.getByRole('button', { name: 'Optionen für Uni' }).click();
  await page.getByRole('menuitem', { name: 'Sortierung' }).hover();
  await page.getByRole('menuitem', { name: 'Name (Z–A)' }).click();
  await expect(uni.locator('.vault-row-name')).toHaveText(['Zoologie', 'Analysis']);
  // Persisted on the server.
  await page.reload();
  await expect(uni.locator('.vault-row-name')).toHaveText(['Zoologie', 'Analysis']);
  // Search finds text inside vaults.
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByLabel('Vaults durchsuchen').fill('Wüstenplanet');
  await expect(page.locator('.search-vault', { hasText: 'Paket 5' }).locator('.search-hit', { hasText: 'Dune' })).toBeVisible();
  await page.locator('.search-hit', { hasText: 'Dune' }).click();
  await expect(page.locator('.sidebar.left .vault-name')).toHaveText('Paket 5');
});

test('archive: hidden vault, PIN protection, direct link locked until unlocked', async ({ browser, request }) => {
  const tomH = { Authorization: `Bearer ${await apiLogin(request, tom)}` };
  const v = (await (await request.post('/api/v1/vaults', { headers: tomH, data: { name: 'Tagebuch' } })).json()).vault.id;
  const tomPage = await loginPage(browser, tom);
  try {
    // Archive via context menu.
    await tomPage.locator('[data-vault]', { hasText: 'Tagebuch' }).click({ button: 'right' });
    await tomPage.getByRole('menuitem', { name: 'Archivieren' }).click();
    await expect(tomPage.locator('[data-vault]', { hasText: 'Tagebuch' })).toHaveCount(0);
    // Account → Archiv → PIN.
    await tomPage.getByRole('button', { name: 'Konto' }).click();
    await tomPage.getByRole('menuitem', { name: 'Konto & Profil' }).click();
    await tomPage.locator('.modal').getByRole('tab', { name: 'Archiv' }).click();
    await tomPage.getByRole('radio', { name: /PIN/ }).check();
    await tomPage.getByLabel('PIN', { exact: true }).fill('246810');
    await tomPage.getByLabel('PIN wiederholen').fill('246810');
    await tomPage.getByLabel('Aktuelles Passwort (zur Bestätigung)').fill(tom.password);
    await tomPage.locator('.modal').getByRole('button', { name: 'Speichern' }).click();
    await expect(tomPage.locator('.toast', { hasText: 'Archivschutz gespeichert' })).toBeVisible();
    await tomPage.keyboard.press('Escape');
    // Direct link is locked.
    await tomPage.goto(`/#/vault/${v}`);
    await expect(tomPage.getByRole('heading', { name: 'Vault liegt im gesperrten Archiv' })).toBeVisible();
    // Archive page: unlock with PIN, open the vault.
    await tomPage.goto('/#/');
    await tomPage.getByRole('button', { name: 'Konto' }).first().click();
    await tomPage.getByRole('menuitem', { name: 'Archiv', exact: true }).click();
    await tomPage.getByLabel('PIN').fill('111111');
    await tomPage.getByRole('button', { name: 'Entsperren' }).click();
    await expect(tomPage.locator('.toast', { hasText: 'PIN ist falsch' })).toBeVisible();
    await tomPage.getByLabel('PIN').fill('246810');
    await tomPage.getByRole('button', { name: 'Entsperren' }).click();
    await tomPage.locator('[data-vault]', { hasText: 'Tagebuch' }).click();
    await expect(tomPage.locator('.sidebar.left .vault-name')).toHaveText('Tagebuch');
    // Restore from the archive.
    await tomPage.goto('/#/archive');
    await tomPage.locator('[data-vault]', { hasText: 'Tagebuch' }).click({ button: 'right' });
    await tomPage.getByRole('menuitem', { name: 'Aus dem Archiv holen' }).click();
    await tomPage.goto('/#/');
    await expect(tomPage.locator('[data-vault]', { hasText: 'Tagebuch' })).toBeVisible();
  } finally {
    await request.put('/api/v1/auth/me/archive-lock', { headers: tomH, data: { mode: 'none', currentPassword: tom.password } });
    await tomPage.close();
  }
});
