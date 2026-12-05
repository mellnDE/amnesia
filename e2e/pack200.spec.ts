import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.0: personal settings (appearance, CSS skins, editor, shortcuts), vault configuration in .vault/
 * (structure, files & links, templates, daily notes, CSS snippets), native TOC / word stats.
 */

const admin = seed.admin;
const lena = seed.users[0];
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

async function loginPage(browser: Browser, u: { username: string; password: string } = admin) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(u.username);
  await p.getByLabel('Passwort').fill(u.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const put = (p: string, content: string) => page.request.put(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { headers: CSRF, data: { content } });
const read = async (p: string) => (await (await page.request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`)).json()).content as string;
const openSettings = async (p: Page, section: string) => {
  await openAppSettings(p);
  await p.locator('.settings-nav').getByRole('button', { name: section }).click();
};
const openVaultSettings = async (p: Page, section: string) => {
  await p.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await p.locator('.settings-nav').getByRole('button', { name: section }).click();
};

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.request.post('/api/v1/admin/users', { headers: CSRF, data: { username: lena.username, password: lena.password, displayName: lena.displayName } });
  const users = (await (await page.request.get('/api/v1/admin/users')).json()).users;
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 200' } })).json()).vault.id;
  await page.request.put(`/api/v1/vaults/${vaultId}/members/${users.find((u: any) => u.username === lena.username).id}`, { headers: CSRF, data: { role: 'editor' } });
});

test.afterAll(async () => {
  // Leave the shared admin account with default settings for the other specs.
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { accent: '', theme: 'system', textSize: 16 }, css: { skins: [], vaultSnippets: true }, editor: { mode: 'live', lineNumbers: false }, hotkeys: {} } });
});

test('settings button next to the archive; appearance follows the account to other devices', async ({ browser }) => {
  await page.goto('/#/');
  await openSettings(page, 'Darstellung');
  await page.getByRole('radiogroup', { name: 'Farbschema' }).getByRole('radio', { name: 'Dunkel' }).click();
  await page.getByRole('button', { name: 'Akzentfarbe Grün' }).click();
  await page.getByLabel('Schriftgröße für Text').fill('19');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())).toBe('#16A34A');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await (await page.request.get('/api/v1/auth/me/settings')).json()).settings.appearance).toMatchObject({ theme: 'dark', accent: '#16A34A', textSize: 19 });
  // Second device (fresh browser context): same settings after login.
  const other = await loginPage(browser);
  await expect(other.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await other.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--editor-font-size').trim())).toBe('19px');
  await other.context().close();
  // Keyboard shortcut opens the settings everywhere.
  await page.keyboard.press('ControlOrMeta+,');
  await expect(page.locator('.settings-modal')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('own CSS skin and vault CSS snippet (which each member can turn off)', async ({ browser }) => {
  await openSettings(page, 'CSS-Skins');
  page.once('dialog', () => {});
  await page.getByRole('button', { name: 'Skin anlegen' }).click();
  await page.locator('.modal input').last().fill('Rahmen');
  await page.getByRole('button', { name: 'Anlegen', exact: true }).click();
  await page.getByLabel('CSS von Rahmen').fill('body { outline: 3px solid rgb(1, 2, 3); }');
  await page.locator('.modal').getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).outlineColor)).toBe('rgb(1, 2, 3)');
  await page.getByRole('switch', { name: 'Skin Rahmen aktiv' }).uncheck();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).outlineStyle)).toBe('none');
  await page.keyboard.press('Escape');

  // Vault snippet by the owner, applied for Lena inside the vault.
  await page.goto(`/#/vault/${vaultId}`);
  await openVaultSettings(page, 'CSS-Snippets');
  await page.getByRole('button', { name: 'Snippet anlegen' }).click();
  await page.locator('.modal input').last().fill('Tracking');
  await page.getByRole('button', { name: 'Anlegen', exact: true }).click();
  // Since 2.34 (S-231) a snippet only reaches the note: the note's text, not the ribbon around it.
  await page.getByLabel('CSS von Tracking').fill('.cm-line { color: rgb(9, 8, 7); background: url(https://tracker.example/x.png); }');
  await page.locator('.modal').getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Snippet gespeichert' })).toBeVisible();
  await page.keyboard.press('Escape');
  const lenaPage = await loginPage(browser, lena);
  try {
    await put('Snippet.md', '# Snippet\n\nZeile\n');
    await lenaPage.goto(`/#/vault/${vaultId}/Snippet.md`);
    // The workspace comes in with the screen transition (a frame later).
    await expect(lenaPage.locator('.cm-line').first()).toBeVisible();
    const ribbonBg = () => lenaPage.evaluate(() => getComputedStyle(document.querySelector('.cm-line')!).color);
    await expect.poll(ribbonBg).toBe('rgb(9, 8, 7)');
    expect(await lenaPage.evaluate(() => document.getElementById('vault-snippets')!.textContent)).not.toContain('tracker.example');
    await openSettings(lenaPage, 'CSS-Skins');
    await lenaPage.getByRole('switch', { name: 'CSS-Snippets der Vaults verwenden' }).uncheck();
    await lenaPage.keyboard.press('Escape');
    await expect.poll(ribbonBg).not.toBe('rgb(9, 8, 7)');
  } finally {
    await lenaPage.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { css: { vaultSnippets: true } } });
    await lenaPage.context().close();
  }
  await page.request.delete(`/api/v1/vaults/${vaultId}/snippets/Tracking`, { headers: CSRF });
});

test('editor: source mode and line numbers switch live', async () => {
  await put('Editor.md', '# Titel\n\n**fett** und [[Link]]\n');
  await page.goto(`/#/vault/${vaultId}/Editor.md`);
  await page.reload();
  await expect(page.locator('.cm-content')).not.toContainText('**fett**');
  await openSettings(page, 'Editor');
  await page.getByRole('radiogroup', { name: 'Bearbeitungsmodus' }).getByRole('radio', { name: 'Quelltext' }).click();
  await page.getByRole('switch', { name: 'Zeilennummern' }).check();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).toContainText('**fett** und [[Link]]');
  await expect(page.locator('.cm-lineNumbers')).toBeVisible();
  // The inline title above the text renames the note.
  await expect(page.locator('.cm-top-widget .inline-title')).toHaveText('Editor');
  await openSettings(page, 'Editor');
  await page.getByRole('radiogroup', { name: 'Bearbeitungsmodus' }).getByRole('radio', { name: 'Live-Vorschau' }).click();
  await page.getByRole('switch', { name: 'Zeilennummern' }).uncheck();
  await page.keyboard.press('Escape');
  await expect(page.locator('.cm-content')).not.toContainText('**fett**');
  await expect(page.locator('.cm-lineNumbers')).toHaveCount(0);
});

test('custom keyboard shortcuts for app and editor commands', async () => {
  await page.goto(`/#/vault/${vaultId}/Editor.md`);
  await openSettings(page, 'Tastenkürzel');
  await page.getByLabel('Befehl suchen').fill('Graph');
  await page.getByRole('button', { name: 'Kürzel für Graph-Ansicht öffnen ändern' }).click();
  await page.keyboard.press('ControlOrMeta+Shift+G');
  await expect(page.getByRole('button', { name: 'Kürzel für Graph-Ansicht öffnen ändern' })).not.toHaveText('Ohne');
  await page.getByLabel('Befehl suchen').fill('Fett');
  await page.getByRole('button', { name: 'Kürzel für Editor: Fett ändern' }).click();
  await page.keyboard.press('ControlOrMeta+Shift+J');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await (await page.request.get('/api/v1/auth/me/settings')).json()).settings.hotkeys).toMatchObject({ graph: 'Mod+Shift+G', 'format.bold': 'Mod+Shift+J' });
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+Shift+G');
  // 2.20: the graph view opens as a tab.
  await expect(page.locator('.gv-stage canvas')).toBeVisible();
  await expect.poll(() => page.evaluate(() => decodeURIComponent(location.hash))).toContain('/:graph');
  // New editor shortcut makes the selection bold.
  await put('Kurz.md', 'Wort\n');
  await page.goto(`/#/vault/${vaultId}/Kurz.md`);
  await page.reload();
  await page.locator('.cm-line', { hasText: 'Wort' }).dblclick();
  await page.keyboard.press('ControlOrMeta+Shift+J');
  await expect.poll(() => read('Kurz.md')).toBe('**Wort**\n');
});

test('structure: custom order from the vault settings, stored in .vault/order.json', async () => {
  for (const n of ['A.md', 'B.md', 'C.md']) await put(`Ordnung/${n}`, n);
  await page.goto(`/#/vault/${vaultId}`);
  await page.reload();
  await openVaultSettings(page, 'Struktur');
  await page.getByRole('radiogroup', { name: 'Sortierung im Dateibaum' }).getByRole('radio', { name: 'Eigene Reihenfolge' }).click();
  await page.keyboard.press('Escape');
  const folder = page.getByRole('treeitem', { name: /^Ordnung$/ });
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  await page.getByRole('treeitem', { name: /^C/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Nach oben' }).click();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/vaults/${vaultId}/order`)).json()).order.Ordnung).toEqual(['A.md', 'C.md', 'B.md']);
});

test('renaming a note updates links in other notes', async () => {
  await put('Ziel.md', '# Ziel\n');
  await put('Quelle.md', 'Siehe [[Ziel]] und ![[Ziel#Ziel]].\n');
  await page.goto(`/#/vault/${vaultId}/Ziel.md`);
  await page.reload();
  await page.locator('.breadcrumbs .inline-rename').click();
  await page.locator('.breadcrumbs input').fill('Neues Ziel');
  await page.keyboard.press('Enter');
  await expect.poll(() => read('Quelle.md')).toBe('Siehe [[Neues Ziel]] und ![[Neues Ziel#Ziel]].\n');
});

test('daily notes and templates follow the vault settings', async () => {
  await put('Vorlagen/Tag.md', '# {{title}}\n\nErstellt um {{time:HH}} Uhr\n');
  await page.request.put(`/api/v1/vaults/${vaultId}/settings`, { headers: CSRF, data: { dailyNotes: { folder: 'Journal', format: 'YYYY-MM-DD', template: 'Vorlagen/Tag' } } });
  await page.goto(`/#/vault/${vaultId}`);
  await page.reload();
  await page.getByRole('button', { name: 'Heutige Notiz' }).click();
  const d = new Date();
  const name = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await expect.poll(() => read(`Journal/${name}.md`)).toMatch(new RegExp(`^# ${name}\\n\\nErstellt um \\d\\d Uhr\\n$`));
  // "Vorlage einfügen" in another note.
  await put('Mit Vorlage.md', '');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Mit Vorlage.md')}`);
  await page.reload();
  await page.locator('.cm-content').click();
  await page.getByRole('button', { name: 'Befehlspalette' }).click();
  await page.getByLabel('Befehl suchen').fill('Vorlage einfügen');
  await page.getByRole('option', { name: /Vorlage einfügen/ }).click();
  await page.getByRole('option', { name: /Tag/ }).click();
  await expect.poll(() => read('Mit Vorlage.md')).toContain('# Mit Vorlage');
});

test('deleted notes are restored from the history', async () => {
  await put('Weg.md', 'erste Fassung\n');
  await put('Weg.md', 'zweite Fassung\n');
  await page.goto(`/#/vault/${vaultId}/Weg.md`);
  await page.reload();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/vaults/${vaultId}/history?path=Weg.md`)).json()).versions.length).toBeGreaterThan(0);
  await page.request.delete(`/api/v1/vaults/${vaultId}/files?path=Weg.md`, { headers: CSRF });
  await page.locator('.ribbon').getByRole('button', { name: 'Befehlspalette' }).click();
  await page.getByLabel('Befehl suchen').fill('Gelöschte');
  await page.getByRole('option', { name: /Gelöschte Dateien/ }).click();
  await page.locator('.version-item', { hasText: 'Weg' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Wiederherstellen' }).click();
  // Since 2.18.2 (Q-24) the entry comes back from the trash, with its name in the hint.
  await expect(page.locator('.toast', { hasText: /wiederhergestellt/ })).toBeVisible();
  await expect.poll(() => read('Weg.md')).toBe('zweite Fassung\n');
});
