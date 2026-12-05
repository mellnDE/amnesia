import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 1.3.0: hide a vault from the overview search, invite links, coloured highlights (Obsidian 1.14),
 * kanban and collapsible groups in bases, overview header while searching, mobile buttons, Cmd/Ctrl+F in a vault.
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

const put = (p: string, content: string) => page.request.put(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { headers: CSRF, data: { content } });
const read = async (p: string) => (await (await page.request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`)).json()).content as string;

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 130' } })).json()).vault.id;
  await put('Notiz.md', 'Ein Wort mit Zauberkraut\n');
  await page.reload();
});

test('overview header disappears while searching (overview and archive)', async () => {
  await page.goto('/#/');
  await page.keyboard.press('ControlOrMeta+f');
  const search = page.getByLabel('Vaults durchsuchen');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await search.type('P');
  for (const name of ['Vaults neu laden', 'Neue Gruppe', 'Neuer Vault']) await expect(page.getByRole('button', { name })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Neuer Vault' })).toBeVisible();

  // Archive (without a lock): heading, reload and "Archiv sperren" hide while searching.
  await page.goto('/#/archive');
  await expect(page.getByRole('heading', { name: 'Archiv', exact: true })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByLabel('Archiv durchsuchen').type('x');
  await expect(page.getByRole('heading', { name: 'Archiv', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Vaults neu laden' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Zurück zur Startseite' })).toBeVisible();
  await page.getByLabel('Archiv durchsuchen').fill('');
  await expect(page.getByRole('heading', { name: 'Archiv', exact: true })).toBeVisible();
  await page.goto('/#/');
});

test('mobile: "Neuer Vault" is an icon button next to "Neue Gruppe"', async ({ browser }) => {
  const p = await loginPage(browser, { width: 375, height: 812 });
  const group = p.getByRole('button', { name: 'Neue Gruppe' });
  const vault = p.getByRole('button', { name: 'Neuer Vault' });
  await expect(vault).toBeVisible();
  await expect(vault.locator('.hide-mobile')).toBeHidden();
  const a = (await group.boundingBox())!;
  const b = (await vault.boundingBox())!;
  expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1);
  expect(Math.abs(a.height - b.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(b.width - b.height)).toBeLessThanOrEqual(2);
  await p.context().close();
});

test('vault can be hidden from the overview search', async () => {
  await page.goto('/#/');
  const searchFor = async (q: string) => {
    await expect(page.locator('[data-vault]').first()).toBeVisible();
    await page.keyboard.press('ControlOrMeta+f');
    await page.getByLabel('Vaults durchsuchen').fill(q);
  };
  await searchFor('Zauberkraut');
  await expect(page.locator('.search-vault', { hasText: 'Paket 130' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto(`/#/vault/${vaultId}`);
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  // 2.18.1: switches save at once.
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/vaults\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok()), page.getByLabel('In der Suche der Startseite ausblenden').check()]);
  await page.keyboard.press('Escape');

  await page.goto('/#/');
  await page.reload();
  await searchFor('Zauberkraut');
  await expect(page.locator('.overview-search-results')).toContainText('Keine Textstellen gefunden');
  await page.getByLabel('Vaults durchsuchen').fill('Paket 130');
  await expect(page.locator('.overview-search-results .vault-row', { hasText: 'Paket 130' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-vault]', { hasText: 'Paket 130' })).toBeVisible();
  await page.request.patch(`/api/v1/vaults/${vaultId}`, { headers: CSRF, data: { hideFromSearch: false } });
});

test('invite links: create, register with vault access, used up, delete', async ({ browser }) => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Einladungen' }).click();
  await page.getByLabel('Einladungen aktivieren').check();
  await expect(page.locator('.toast', { hasText: 'Einladungen aktiviert' })).toBeVisible();
  await page.getByRole('button', { name: 'Einladung erstellen' }).click();
  await page.getByLabel('Bezeichnung').fill('Team 130');
  await page.getByLabel('Gültigkeit').selectOption('7');
  await page.getByLabel('Maximale Nutzungen').fill('1');
  const value = await page.getByLabel('Vault hinzufügen').locator('option', { hasText: 'Paket 130' }).getAttribute('value');
  await page.getByLabel('Vault hinzufügen').selectOption(value!);
  await page.getByLabel('Rolle').selectOption('viewer');
  await page.getByRole('button', { name: 'Erstellen und Link kopieren' }).click();
  const row = page.locator('tr', { hasText: 'Team 130' });
  await expect(row).toContainText('0 / 1');
  await expect(row).toContainText('Paket 130');
  await expect(row).toContainText('Aktiv');
  const invite = (await (await page.request.get('/api/v1/admin/invites')).json()).invites.find((i: any) => i.label === 'Team 130');

  // Register in a fresh browser.
  const guest = await (await browser.newContext({ viewport: { width: 1200, height: 900 } })).newPage();
  await guest.goto(`/#/invite/${invite.token}`);
  await expect(guest.getByRole('heading', { name: 'Konto erstellen' })).toBeVisible();
  await expect(guest.locator('.card')).toContainText('Paket 130');
  await guest.getByLabel('Benutzername').fill('gast130');
  await guest.getByLabel('Anzeigename (optional)').fill('Gast');
  await guest.getByLabel('Passwort', { exact: true }).fill('gast-passwort');
  await guest.getByLabel('Passwort wiederholen').fill('gast-passwort');
  await guest.getByRole('button', { name: 'Konto erstellen' }).click();
  await expect(guest.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(guest.locator('[data-vault]', { hasText: 'Paket 130' })).toBeVisible();
  await guest.context().close();

  // Used up: the link shows an error page.
  const other = await (await browser.newContext()).newPage();
  await other.goto(`/#/invite/${invite.token}`);
  await expect(other.getByRole('heading', { name: 'Einladung ungültig' })).toBeVisible();
  await other.context().close();

  await page.reload();
  await page.getByRole('tab', { name: 'Einladungen' }).click();
  await expect(row).toContainText('1 / 1');
  await expect(row).toContainText('Aufgebraucht');
  await expect(row).toContainText('gast130');
  await row.getByRole('button', { name: 'Einladung löschen' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Löschen' }).click();
  await expect(row).toHaveCount(0);
});

test('coloured highlights: suggestions after ==, reading view, swatch, context menu', async () => {
  await put('Farben.md', 'Start\n');
  await page.goto(`/#/vault/${vaultId}/Farben.md`);
  await page.reload();
  await page.locator('.cm-line', { hasText: 'Start' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' ==');
  const option = page.locator('.cm-tooltip-autocomplete li', { hasText: 'Blau' });
  await expect(option).toBeVisible();
  await option.click();
  await page.keyboard.type('wichtig==');
  await expect.poll(() => read('Farben.md')).toContain('Start ==🔵wichtig==');
  // Cursor outside: markup and emoji hidden, colour applied.
  await page.keyboard.press('Enter');
  await page.keyboard.type('Weiter');
  await expect(page.locator('.cm-highlight.hl-blue', { hasText: 'wichtig' })).toBeVisible();
  await expect(page.locator('.cm-line', { hasText: 'wichtig' })).not.toContainText('🔵');
  // Cursor inside: a swatch replaces the emoji and changes the colour.
  await page.locator('.cm-highlight', { hasText: 'wichtig' }).click();
  await page.locator('.cm-hl-swatch').click();
  await page.getByRole('menuitem', { name: 'Lila' }).click();
  await expect.poll(() => read('Farben.md')).toContain('==🟣wichtig==');
  // Context menu on a word.
  const line = page.locator('.cm-line', { hasText: 'Weiter' });
  await line.dblclick({ position: { x: 8, y: 8 } });
  await line.click({ button: 'right', position: { x: 8, y: 8 } });
  await page.getByRole('menuitem', { name: 'Formatieren' }).hover();
  await page.getByRole('menuitem', { name: 'Hervorheben' }).hover();
  await page.getByRole('menuitem', { name: 'Grün' }).click();
  await expect.poll(() => read('Farben.md')).toContain('==🟢Weiter==');
  // Reading view: coloured <mark> without emoji.
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(page.locator('.reading-view mark.hl-purple', { hasText: 'wichtig' })).toBeVisible();
  await expect(page.locator('.reading-view mark.hl-green', { hasText: 'Weiter' })).toBeVisible();
  await expect(page.locator('.reading-view')).not.toContainText('🟣');
  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
});

test('Cmd/Ctrl+F in a vault never opens the browser search', async () => {
  await page.goto(`/#/vault/${vaultId}/Notiz.md`);
  await page.reload();
  await expect(page.locator('.cm-content')).toBeVisible();
  // Focus outside the editor (file tree) → search panel of the note.
  await page.getByRole('treeitem', { name: /Notiz/ }).focus();
  const prevented = await page.evaluate(() => {
    const e = new KeyboardEvent('keydown', { key: 'f', metaKey: navigator.platform.startsWith('Mac'), ctrlKey: !navigator.platform.startsWith('Mac'), bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(prevented).toBe(true);
  await expect(page.locator('.cm-search')).toBeVisible();
  await page.keyboard.press('Escape');
  // Reading view → the find bar of the note (2.18.2, Q-40: like Obsidian, no longer the vault search).
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await page.locator('.reading-view').click();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.getByLabel('In Notiz suchen')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
});

test('kanban: columns by property, move cards, reorder columns, new card, hide column', async () => {
  await put('Aufgaben/Planen.md', '---\nstatus: Offen\n---\n');
  await put('Aufgaben/Bauen.md', '---\nstatus: In Arbeit\n---\n');
  await put('Aufgaben/Testen.md', '---\nstatus: Erledigt\n---\n');
  await put('Board.base', 'filters: file.inFolder("Aufgaben")\nviews:\n  - type: kanban\n    name: Board\n    order:\n      - file.name\n      - status\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Board.base')}`);
  await page.reload();
  const base = page.locator('.base-file-view .base-view');
  // Without a grouping: pick the column property.
  await base.getByLabel('Spalten nach Eigenschaft').selectOption('note.status');
  await expect.poll(() => read('Board.base')).toContain('property: status');
  const col = (name: string) => base.locator('.kanban-column', { has: page.locator('.kanban-column-title', { hasText: new RegExp(`^${name}$`) }) });
  await expect(col('Offen').locator('.kanban-card')).toHaveCount(1);

  // Drag "Planen" from "Offen" to "Erledigt" → frontmatter changes.
  const card = col('Offen').locator('.kanban-card', { hasText: 'Planen' });
  const from = (await card.boundingBox())!;
  const to = (await col('Erledigt').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + 20, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => read('Aufgaben/Planen.md')).toContain('status: Erledigt');
  await expect(col('Erledigt').locator('.kanban-card')).toHaveCount(2);

  // Drag the "Offen" column (now empty → gone) – drag "Erledigt" in front of "In Arbeit".
  const titles = () => base.locator('.kanban-column-title').allTextContents();
  await expect.poll(titles).toEqual(['Erledigt', 'In Arbeit']);
  const head = (await col('In Arbeit').locator('.kanban-column-head').boundingBox())!;
  const target = (await col('Erledigt').boundingBox())!;
  await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + head.width / 2 - 20, head.y + 10, { steps: 3 });
  await page.mouse.move(target.x + 10, target.y + 40, { steps: 8 });
  await page.mouse.up();
  await expect.poll(titles).toEqual(['In Arbeit', 'Erledigt']);
  await expect.poll(() => read('Board.base')).toMatch(/groupOrder:\n\s+- In Arbeit\n\s+- Erledigt/);

  // New card in a column gets the column's value.
  await col('In Arbeit').getByRole('button', { name: 'Neue Notiz in In Arbeit' }).click();
  // Like Obsidian: "Unbenannt" opens with the title ready for renaming.
  const title = page.locator('input.inline-title:focus');
  await expect(title).toHaveValue('Unbenannt');
  await title.fill('Dokumentieren');
  await title.press('Enter');
  await expect.poll(() => read('Aufgaben/Dokumentieren.md')).toMatch(/status: "?In Arbeit"?/);

  // The new note is edited in a popover at the base (like Obsidian); the card shows up in its column.
  const popover = page.locator('.bases-new-item-popover');
  await expect(popover).toContainText('Aufgaben/Dokumentieren.md');
  await expect(popover.locator('.bases-filter-query-message')).toHaveCount(0);
  await popover.getByRole('button', { name: 'Schließen' }).click();
  await expect(popover).toHaveCount(0);
  await expect(col('In Arbeit').locator('.kanban-card', { hasText: 'Dokumentieren' })).toBeVisible();

  // Hide a column through its context menu (like Obsidian): it leaves the manual order.
  await col('Erledigt').locator('.kanban-cards').click({ button: 'right', position: { x: 5, y: 5 } });
  await page.getByRole('menuitem', { name: 'Spalte ausblenden' }).click();
  await expect.poll(titles).toEqual(['In Arbeit']);
  await expect.poll(() => read('Board.base')).not.toMatch(/groupOrder:[\s\S]*Erledigt/);
});

test('collapsible groups in the table layout', async () => {
  await put('Tabelle.base', 'filters: file.inFolder("Aufgaben")\nviews:\n  - type: table\n    name: Tabelle\n    groupBy:\n      property: status\n      direction: ASC\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Tabelle.base')}`);
  const base = page.locator('.base-file-view .base-view');
  const toggle = base.getByRole('button', { name: /Erledigt/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(base.locator('tbody tr', { hasText: 'Testen' })).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(base.locator('tbody tr', { hasText: 'Testen' })).toHaveCount(0);
  await page.reload();
  await expect(base.getByRole('button', { name: /Erledigt/ })).toHaveAttribute('aria-expanded', 'false');
});

test('a kanban column held while another member edits a card is still moved (2.25.1, full run)', async () => {
  await put('Aufgaben/Planen.md', '---\nstatus: Offen\n---\n');
  await put('Aufgaben/Bauen.md', '---\nstatus: In Arbeit\n---\n');
  await put('Aufgaben/Testen.md', '---\nstatus: Erledigt\n---\n');
  await put('Board.base', 'filters: file.inFolder("Aufgaben")\nviews:\n  - type: kanban\n    name: Board\n    order:\n      - file.name\n      - status\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Board.base')}`);
  await page.reload();
  const base = page.locator('.base-file-view .base-view');
  // Without a grouping: pick the column property.
  await base.getByLabel('Spalten nach Eigenschaft').selectOption('note.status');
  await expect.poll(() => read('Board.base')).toContain('property: status');
  const col = (name: string) => base.locator('.kanban-column', { has: page.locator('.kanban-column-title', { hasText: new RegExp(`^${name}$`) }) });
  await expect(col('Offen').locator('.kanban-card')).toHaveCount(1);

  // Drag "Planen" from "Offen" to "Erledigt" → frontmatter changes.
  const card = col('Offen').locator('.kanban-card', { hasText: 'Planen' });
  const from = (await card.boundingBox())!;
  const to = (await col('Erledigt').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 20, from.y + 20, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => read('Aufgaben/Planen.md')).toContain('status: Erledigt');
  await expect(col('Erledigt').locator('.kanban-card')).toHaveCount(2);

  // Drag the "Offen" column (now empty → gone) – drag "Erledigt" in front of "In Arbeit".
  const titles = () => base.locator('.kanban-column-title').allTextContents();
  await expect.poll(titles).toEqual(['Erledigt', 'In Arbeit']);
  const head = (await col('In Arbeit').locator('.kanban-column-head').boundingBox())!;
  const target = (await col('Erledigt').boundingBox())!;
  await page.mouse.move(head.x + head.width / 2, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + head.width / 2 - 20, head.y + 10, { steps: 3 });
  await page.mouse.move(target.x + 10, target.y + 40, { steps: 8 });
  // Another member edits a card while the column is held: the board renders again.
  await put('Aufgaben/Bauen.md', '---\nstatus: In Arbeit\nprio: 1\n---\n');
  await expect(base.locator('.reorder-ghost')).toHaveCount(1);
  // The update renders the board again (a new ref callback): the drag must go on, not end silently.
  await page.waitForTimeout(1500);
  await expect(base.locator('.reorder-ghost')).toHaveCount(1);
  await page.mouse.move(target.x + 12, target.y + 42);
  await page.mouse.up();
  await expect.poll(titles).toEqual(['In Arbeit', 'Erledigt']);
});
