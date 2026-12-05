import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 1.2.0: extension settings (TOC format + auto update, selection toolbar), word stats with
 * password protected notes, partial/multi-line colouring, search position, icon picker.
 */

const admin = seed.admin;
const lena = seed.users[0];
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

async function loginPage(browser: Browser, u: { username: string; password: string }) {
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

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser, admin);
  // Lena may already exist from other specs.
  await page.request.post('/api/v1/admin/users', { headers: CSRF, data: { username: lena.username, password: lena.password, displayName: lena.displayName } });
  const users = (await (await page.request.get('/api/v1/admin/users')).json()).users;
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 120' } })).json()).vault.id;
  await page.request.put(`/api/v1/vaults/${vaultId}/members/${users.find((u: any) => u.username === lena.username).id}`, { headers: CSRF, data: { role: 'editor' } });
});

test('search sits above "Meine Vaults"', async () => {
  await page.goto('/#/');
  await page.keyboard.press('ControlOrMeta+f');
  const search = (await page.getByLabel('Vaults durchsuchen').boundingBox())!;
  const heading = (await page.getByRole('heading', { name: 'Meine Vaults' }).boundingBox())!;
  expect(search.y).toBeLessThan(heading.y);
});

test('word stats skip locked notes and recount after unlocking and locking', async () => {
  await put('Offen.md', 'eins zwei drei\n');
  await put('Tresor.md', 'vier fünf\n');
  await page.request.post(`/api/v1/vaults/${vaultId}/protections`, { headers: CSRF, data: { path: 'Tresor.md', password: 'tresor-1', lockRead: true } });
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { wordStats: { statusBar: 'time' } } });
  // Set back also when the test fails (2.25.1: left on "time", a later spec counted "≈ 1 min Lesezeit · 6 Wörter").
  try {
  await page.goto(`/#/vault/${vaultId}/Offen.md`);
  await page.reload();
  const panel = page.locator('.panel-section.vault-stats');
  await expect(panel.locator('[data-stat=notes]')).toHaveText('1');
  await expect(panel.locator('[data-stat=words]')).toHaveText('3');
  await expect(panel).toContainText('1 kennwortgeschützte Notiz');
  await expect(page.locator('.statusbar')).toContainText('Lesezeit');
  // Unlock → counted automatically.
  await page.getByRole('treeitem', { name: /Tresor/ }).click();
  await page.locator('.locked-view').getByRole('button', { name: 'Entsperren' }).click();
  await page.getByLabel(/Kennwort für/).fill('tresor-1');
  await page.locator('.modal').getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(panel.locator('[data-stat=notes]')).toHaveText('2', { timeout: 15_000 });
  await expect(panel.locator('[data-stat=words]')).toHaveText('5');
  await expect(panel).not.toContainText('kennwortgeschützt');
  // Lock again → excluded again.
  await page.locator('.lock-btn.unlocked').first().click();
  await expect(panel.locator('[data-stat=notes]')).toHaveText('1', { timeout: 15_000 });
  } finally {
    await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { wordStats: { statusBar: 'words' } } });
  }
});

test('TOC settings in the vault settings: markdown links, numbered list, automatic update', async () => {
  await put('Plan.md', '# Plan\n\n## Ziele\n\n## Weg\n');
  await page.goto(`/#/vault/${vaultId}/Plan.md`);
  await page.reload();
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await page.locator('.settings-nav').getByRole('button', { name: 'Inhaltsverzeichnis' }).click();
  await page.getByRole('radiogroup', { name: 'Einträge als' }).getByRole('radio', { name: 'Markdown-Links' }).click();
  await page.getByRole('radiogroup', { name: 'Listenart' }).getByRole('radio', { name: 'Nummeriert (1.)' }).click();
  await page.getByRole('switch', { name: 'Automatisch aktualisieren' }).check();
  await expect.poll(async () => (await (await page.request.get(`/api/v1/vaults/${vaultId}/settings`)).json()).settings.toc).toMatchObject({ linkStyle: 'markdown', listStyle: 'numbered', autoUpdate: true });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Befehlspalette' }).click();
  await page.getByLabel('Befehl suchen').fill('Inhaltsverzeichnis');
  await page.getByRole('option', { name: /Inhaltsverzeichnis einfügen/ }).click();
  await expect.poll(() => read('Plan.md')).toContain('<!-- toc -->\n1. [Ziele](#Ziele)\n2. [Weg](#Weg)\n<!-- /toc -->');
  // A new heading updates the block without running the command.
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Neu');
  await expect.poll(() => read('Plan.md'), { timeout: 15_000 }).toContain('3. [Neu](#Neu)\n<!-- /toc -->');
});

test('highlights: part of a word, change and remove, multi-line inside old colour markup', async () => {
  await put('Farbe.md', 'Hallo Welt\n\n- <span style="color: #E5484D;">eins</span>\n- <span style="color: #E5484D;">zwei</span>\n');
  await page.goto(`/#/vault/${vaultId}/Farbe.md`);
  await page.reload();
  const toolbar = page.locator('.sel-toolbar');
  const word = async (text: string) => {
    const box = (await page.locator('.cm-line', { hasText: text }).first().boundingBox())!;
    // Double click on the last word of the line.
    await page.mouse.dblclick(box.x + (await page.locator('.cm-line', { hasText: text }).first().evaluate((el) => el.textContent!.length)) * 7.5 - 12, box.y + box.height / 2);
  };
  await word('Hallo Welt');
  await expect(toolbar).toBeVisible();
  await toolbar.getByRole('button', { name: 'Hervorheben: Blau' }).click();
  await expect.poll(() => read('Farbe.md')).toContain('Hallo ==🔵Welt==\n');
  await expect(page.locator('.cm-highlight.hl-blue', { hasText: 'Welt' })).toBeVisible();
  await toolbar.getByRole('button', { name: 'Hervorheben: Grün' }).click();
  await expect.poll(() => read('Farbe.md')).toContain('Hallo ==🟢Welt==\n');
  await toolbar.getByRole('button', { name: 'Hervorhebung entfernen' }).click();
  await expect.poll(() => read('Farbe.md')).toContain('Hallo Welt\n');
  // Multi-line: list items get their own markup, inside the colour tags; list markers stay outside.
  await page.locator('.cm-line', { hasText: 'eins' }).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Shift+End');
  await toolbar.getByRole('button', { name: 'Hervorheben: Rot' }).click();
  await expect.poll(() => read('Farbe.md')).toContain('- <span style="color: #E5484D;">==🔴eins==</span>\n- <span style="color: #E5484D;">==🔴zwei==</span>\n');
});

test('selection toolbar can be turned off in the personal settings', async ({ browser }) => {
  await put('Leer.md', 'Ein Wort\n');
  const lenaPage = await loginPage(browser, lena);
  try {
    await lenaPage.goto(`/#/vault/${vaultId}/Leer.md`);
    const line = lenaPage.locator('.cm-line', { hasText: 'Ein Wort' });
    await line.dblclick({ position: { x: 8, y: 8 } });
    const toolbar = lenaPage.locator('.sel-toolbar');
    await expect(toolbar.getByRole('button', { name: 'Hervorheben: Gelb' })).toBeVisible();
    await lenaPage.keyboard.press('ArrowRight');
    await openAppSettings(lenaPage);
    await lenaPage.locator('.settings-nav').getByRole('button', { name: 'Editor' }).click();
    await lenaPage.getByRole('switch', { name: 'Auswahl-Leiste' }).uncheck();
    await lenaPage.keyboard.press('Escape');
    await line.dblclick({ position: { x: 8, y: 8 } });
    await expect(toolbar).toHaveCount(0);
    // Still available in the context menu.
    await line.click({ button: 'right', position: { x: 8, y: 8 } });
    await lenaPage.getByRole('menuitem', { name: 'Formatieren' }).hover();
    await expect(lenaPage.getByRole('menuitem', { name: 'Hervorheben' })).toBeVisible();
    await lenaPage.keyboard.press('Escape');
  } finally {
    await lenaPage.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { editor: { selectionToolbar: true } } });
    await lenaPage.close();
  }
});

test('icon picker: search the full icon set', async () => {
  await page.goto(`/#/vault/${vaultId}`);
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await page.getByRole('button', { name: 'Weitere Symbole' }).click();
  await page.getByLabel('Symbole suchen').fill('Rakete');
  // 2.18.1: the icon saves at once (no "Speichern" any more).
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PATCH' && /\/vaults\/[^/]+$/.test(new URL(r.url()).pathname) && r.ok()), page.getByRole('option', { name: 'rocket', exact: true }).click()]);
  await expect(page.getByLabel('Symbole suchen')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.sidebar.left .vault-name svg.lucide-rocket')).toBeVisible();
  await page.goto('/#/');
  await expect(page.locator('.vault-card', { hasText: 'Paket 120' }).locator('svg.lucide-rocket')).toBeVisible();
});
