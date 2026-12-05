import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.11.0: bases behave like Obsidian 1.14 – property ids are written without "note.", sorting from
 * the column header puts the property first, summaries by type, search, result limit, manual group
 * order, map markers with colour/icon and hover popup, cards with a colour cover, new notes from the
 * filters, parse errors, embeds with a named view.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vault: { id: string };

const put = (path: string, content: string) => page.request.put(`/api/v1/vaults/${vault.id}/content?path=${encodeURIComponent(path)}`, { headers: CSRF, data: { content } });
const read = async (path: string) => (await (await page.request.get(`/api/v1/vaults/${vault.id}/content?path=${encodeURIComponent(path)}`, { headers: CSRF })).json()).content as string;

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const BASE = `filters:
  and:
    - file.inFolder("Orte")
formulas:
  gross: if(einwohner > 1000000, "groß", "klein")
views:
  - type: table
    name: Tabelle
    order:
      - file.name
      - land
      - einwohner
      - formula.gross
  - type: map
    name: Karte
    order:
      - file.name
      - land
    coordinates: note.ort
    markerColor: note.farbe
    markerIcon: note.symbol
  - type: cards
    name: Galerie
    order:
      - file.name
      - land
    image: note.farbe
`;

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Bases 2110' } })).json()).vault;
  await put('Orte/Berlin.md', '---\nland: Deutschland\neinwohner: 3700000\nort: 52.52, 13.40\nfarbe: "#e11d48"\nsymbol: star\n---\n');
  await put('Orte/Paris.md', '---\nland: Frankreich\neinwohner: 2100000\nort: [48.85, 2.35]\nfarbe: "#2563eb"\n---\n');
  await put('Orte/Bonn.md', '---\nland: Deutschland\neinwohner: 330000\nort: 50.73, 7.10\n---\n');
  await put('Orte.base', BASE);
});

test.afterAll(async () => {
  await page.request.delete(`/api/v1/vaults/${vault.id}`, { headers: CSRF });
});

test('table: header sort, summaries, search and result limit like Obsidian', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  const rows = base.locator('tbody tr[data-path]');
  // Without a sort: by file name.
  await expect(rows.first()).toContainText('Berlin');
  await expect(rows.nth(1)).toContainText('Bonn');
  await expect(rows.first()).toContainText('groß');

  // Like Obsidian: clicking the header toggles the sort (A→Z, Z→A); written without "note.", the property first.
  const header = base.locator('th[data-property="note.einwohner"] .base-th');
  await header.click();
  await expect.poll(() => read('Orte.base')).toMatch(/sort:\n\s+- property: einwohner\n\s+direction: ASC/);
  await header.click();
  await expect.poll(() => read('Orte.base')).toMatch(/sort:\n\s+- property: einwohner\n\s+direction: DESC/);
  // The column menu (right click) in Obsidian's order.
  await header.click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText([/Spalte ausblenden/, /Zusammenfassen …/, /Nach dieser Eigenschaft gruppieren/, /Sortieren A → Z/, /Sortieren Z → A/, /Sortierung zurücksetzen/, /Eigenschaft bearbeiten …/, /Eigenschaftentyp/]);
  await page.keyboard.press('Escape');
  await expect(rows.first()).toContainText('Berlin');
  await expect(rows.last()).toContainText('Bonn');

  // Summary by type (numbers: Summe …).
  await base.locator('tfoot td').nth(2).click();
  await page.getByRole('menuitem', { name: /^Summe/ }).click();
  await expect.poll(() => read('Orte.base')).toMatch(/summaries:\n\s+einwohner: Sum/);
  await expect(base.locator('tfoot td').nth(2)).toContainText('6130000');

  // Search filters by the shown properties.
  await base.getByRole('button', { name: 'Suche', exact: true }).click();
  await base.getByLabel('In der Base suchen').fill('frank');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Paris');
  await base.getByLabel('Suche schließen').click();
  await expect(rows).toHaveCount(3);

  // Result limit.
  await base.locator('.base-count').click();
  await base.getByLabel('Anzahl der Ergebnisse eingrenzen').fill('2');
  await base.getByLabel('Anzahl der Ergebnisse eingrenzen').press('Enter');
  await expect.poll(() => read('Orte.base')).toContain('limit: 2');
  await expect(rows).toHaveCount(2);
  await expect(base.locator('.base-count')).toContainText('2 Ergebnisse');
  await base.getByRole('button', { name: /Alle anzeigen/ }).click();
  await expect(rows).toHaveCount(3);
});

test('manual group order shows only chosen groups', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Gruppieren' }).click();
  await base.getByLabel('Gruppieren nach').selectOption('note.land');
  await expect.poll(() => read('Orte.base')).toMatch(/groupBy:\n\s+property: land\n\s+direction: ASC/);
  await base.getByLabel('Reihenfolge der Gruppen').selectOption('MANUAL');
  await expect(base.locator('tbody tr[data-path]')).toHaveCount(0);
  await base.getByRole('button', { name: 'Frankreich anzeigen' }).click();
  await expect.poll(() => read('Orte.base')).toMatch(/groupOrder:\n\s+- Frankreich/);
  await expect(base.locator('tbody tr[data-path]')).toHaveCount(1);
  await base.getByLabel('Reihenfolge der Gruppen').selectOption('ASC');
  await expect(base.locator('tbody tr[data-path]')).toHaveCount(3);
  await base.getByLabel('Gruppieren nach').selectOption('');
  await expect.poll(() => read('Orte.base')).not.toContain('groupBy');
});

test('map: markers with colour and icon, popup on hover, click opens the note', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Karte/ }).click();
  await expect(base.locator('.base-map-marker')).toHaveCount(3);
  // Default background like the Maps plugin: OpenFreeMap vector style (MapLibre layer).
  await expect(base.locator('.leaflet-gl-layer')).toHaveCount(1, { timeout: 15000 });
  const colours = await base.locator('.base-map-pin').evaluateAll((els) => els.map((e) => getComputedStyle(e).backgroundColor));
  expect(colours).toContain('rgb(225, 29, 72)');
  expect(colours).toContain('rgb(37, 99, 235)');
  await expect(base.locator('.base-map-pin svg')).toHaveCount(1);
  await base.locator('.base-map-marker').first().hover();
  await expect(page.locator('.bases-map-popup')).toBeVisible();
  await expect(page.locator('.bases-map-popup')).toContainText('land');
});

test('cards: first property is the title, hex colour as cover', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Galerie/ }).click();
  const berlin = base.locator('.base-card', { hasText: 'Berlin' });
  await expect(berlin.locator('.mod-title')).toHaveText('Berlin');
  expect(await berlin.locator('.bases-cards-cover').evaluate((e) => getComputedStyle(e).backgroundColor)).toBe('rgb(225, 29, 72)');
});

test('new note from the filters, parse errors, embed with a named view', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Tabelle/ }).click();
  await base.locator('.base-toolbar').getByRole('button', { name: 'Neu', exact: true }).click();
  // Like Obsidian: "Unbenannt" opens with the title ready for renaming.
  const title = page.locator('input.inline-title:focus');
  await expect(title).toHaveValue('Unbenannt');
  await title.fill('Köln');
  await title.press('Enter');
  await expect.poll(() => read('Orte/Köln.md')).toBe('---\nland:\neinwohner:\n---\n');
  // Edited in a popover at the base like in Obsidian; the note shows up in the table.
  const popover = page.locator('.bases-new-item-popover');
  await expect(popover).toContainText('Orte/Köln.md');
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);
  await expect(base.locator('tbody tr[data-path="Orte/Köln.md"]')).toBeVisible();

  // A note that cannot match the filters gets Obsidian's warning in the popover.
  await put('Streng.base', 'filters: einwohner > 5\nviews:\n  - type: table\n    name: T\n');
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Streng.base')}`);
  await page.locator('.base-file-view .base-toolbar').getByRole('button', { name: 'Neu', exact: true }).click();
  await expect(page.locator('.bases-new-item-popover .bases-filter-query-message')).toContainText('herausgefiltert');
  await page.keyboard.press('Escape');

  await put('Kaputt.base', 'views:\n  - type: table\n');
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Kaputt.base')}`);
  await expect(page.locator('.base-parse-error')).toContainText('„Name“ in Sicht 1 fehlt oder ist ungültig');

  await put('Übersicht.md', '# Übersicht\n\n![[Orte.base#Galerie]]\n');
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Übersicht.md')}`);
  await expect(page.locator('.base-view.embedded .base-view-switch').first()).toContainText('Galerie');
  await expect(page.locator('.base-view.embedded .base-card').first()).toBeVisible();
});

test('formula editor suggests functions, file fields and properties', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Eigenschaften', exact: true }).click();
  // Like Obsidian: "Formel hinzufügen" adds an empty formula "Unbenannt", shows it and opens its editor.
  await base.getByRole('button', { name: 'Formel hinzufügen' }).click();
  await expect.poll(() => read('Orte.base')).toMatch(/formulas:[\s\S]*Unbenannt: ""/);
  await expect.poll(() => read('Orte.base')).toContain('- formula.Unbenannt');
  const input = base.getByLabel('Formel Unbenannt', { exact: true });
  await expect(input).toBeFocused();
  await input.pressSequentially('file.na');
  await expect(base.locator('.formula-suggest li').first()).toContainText('name');
  await input.press('Enter');
  await expect(input).toHaveValue('file.name');
  await input.pressSequentially('.upp');
  await expect(base.locator('.formula-suggest')).toHaveCount(0); // Obsidian has no upper()
  await input.fill('');
  await input.pressSequentially('einw');
  await input.press('Enter');
  await expect(input).toHaveValue('einwohner');
  await input.pressSequentially(' > 1 ?');
  await expect(base.locator('.formula-error')).toBeVisible();
  await input.fill('lan');
  await input.press('Tab');
  await input.pressSequentially('.lo');
  await input.press('Enter');
  await expect(input).toHaveValue('land.lower()');
  await input.press('Enter');
  await expect.poll(() => read('Orte.base')).toContain('Unbenannt: land.lower()');
  await expect(base.locator('th[data-property="formula.Unbenannt"]')).toBeVisible();
});

test('renaming a view updates embeds, clearing a cell keeps the key, filters save once complete', async () => {
  await put('Verweis.md', 'Siehe ![[Orte.base#Galerie]] und [[Orte.base#Galerie|hier]].\n');
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Galerie/ }).click();
  await base.getByRole('button', { name: 'Sicht konfigurieren' }).click();
  await base.getByLabel('Name anzeigen').fill('Bilder');
  await base.getByLabel('Name anzeigen').press('Enter');
  await expect.poll(() => read('Orte.base')).toContain('name: Bilder');
  await expect.poll(() => read('Verweis.md')).toBe('Siehe ![[Orte.base#Bilder]] und [[Orte.base#Bilder|hier]].\n');

  // Clearing a cell keeps the property empty ("land:"), like Obsidian.
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Tabelle/ }).click();
  const cellOf = base.locator('tbody tr[data-path="Orte/Bonn.md"] td[data-property="note.land"]');
  await cellOf.click();
  await cellOf.press('Delete');
  await expect.poll(() => read('Orte/Bonn.md')).toMatch(/^---\nland:\neinwohner: 330000/);

  // A new filter is only written once it has a value.
  await base.getByRole('button', { name: 'Filter' }).click();
  const viewFilter = base.locator('.filter-editor').first();
  const before = await read('Orte.base');
  await viewFilter.getByRole('button', { name: 'Filter hinzufügen' }).click();
  await viewFilter.getByLabel('Eigenschaft').last().selectOption('note.einwohner');
  await expect(viewFilter.getByLabel('Operator').last().locator('option', { hasText: '>' })).toHaveCount(1);
  expect(await read('Orte.base')).toBe(before);
  await viewFilter.getByLabel('Operator').last().selectOption('gt');
  await viewFilter.getByLabel('Wert').last().fill('1000000');
  await viewFilter.getByLabel('Wert').last().press('Enter');
  await expect.poll(() => read('Orte.base')).toContain('einwohner > 1000000');
});

test('table cells like Obsidian: click edits, arrows move, file menu on links and cards', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Tabelle/ }).click();
  const row = base.locator('tbody tr[data-path="Orte/Berlin.md"]');
  // One click into a cell edits it.
  await row.locator('td[data-property="note.land"]').click();
  await expect(row.locator('.base-cell-input')).toBeFocused();
  // Escape cancels and leaves the focus on the cell; arrows move between cells.
  await page.keyboard.type('X');
  await page.keyboard.press('Escape');
  await expect(row.locator('td[data-property="note.land"]')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(row.locator('td[data-property="note.einwohner"]')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(row.locator('td[data-property="file.name"]')).toBeFocused();
  await expect.poll(() => read('Orte/Berlin.md')).not.toContain('X');
  // Right click on a file link: Obsidian's file menu.
  await row.locator('.base-file-link').click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['In neuem Tab öffnen', 'Umbenennen', 'Verschieben nach …', /^Link kopieren\s*›$/, 'Datei löschen']);
  await page.keyboard.press('Escape');
});

test('map marker right click: file menu, "Copy coordinates", "Delete file" (like the maps plugin)', async () => {
  await page.goto(`/#/vault/${vault.id}/${encodeURIComponent('Orte.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await page.getByRole('menuitem', { name: /Karte/ }).click();
  await expect(base.locator('.base-map-marker').first()).toBeVisible();
  await base.locator('.base-map-marker').first().click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['In neuem Tab öffnen', 'Umbenennen', 'Verschieben nach …', /^Link kopieren\s*›$/, 'Copy coordinates', 'Delete file']);
  await page.keyboard.press('Escape');
});
