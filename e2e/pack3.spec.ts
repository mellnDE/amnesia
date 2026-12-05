import { expect, test, type APIRequestContext, type Browser, type Page } from './pw';
import sharp from 'sharp';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * Feature pack 3: server icon + name toggles, user popup with group permission, rename by clicking
 * the title, quick actions on online users, themed search panel.
 * Runs after collab/features (alphabetical), which set up the server and the seed users.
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
  const page = await (await browser.newContext()).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(u.username);
  await page.getByLabel('Passwort').fill(u.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return page;
}

let adminH: Record<string, string>;
let ids: Record<string, string>;
let vaultId: string;
let adminPage: Page;

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password } });
  adminH = { Authorization: `Bearer ${await apiLogin(request, admin)}` };
  for (const u of [lena, tom]) await request.post('/api/v1/admin/users', { headers: adminH, data: { username: u.username, password: u.password, displayName: u.displayName } });
  const users = (await (await request.get('/api/v1/admin/users', { headers: adminH })).json()).users;
  ids = Object.fromEntries(users.map((u: any) => [u.username, u.id]));
  vaultId = (await (await request.post('/api/v1/vaults', { headers: adminH, data: { name: 'Paket 3' } })).json()).vault.id;
  await request.post(`/api/v1/vaults/${vaultId}/files`, { headers: adminH, data: { path: 'Entwurf.md', type: 'file', content: 'Erste Zeile\n\nZweite Zeile mit Suchwort\n' } });
  await request.put(`/api/v1/vaults/${vaultId}/members/${ids[lena.username]}`, { headers: adminH, data: { role: 'editor' } });
  adminPage = await loginPage(browser, admin);
});

test('custom server icon and server name toggles', async ({ browser, request }) => {
  const icon = await sharp({ create: { width: 1200, height: 300, channels: 3, background: '#0ea5e9' } }).png().toBuffer();
  const up = await request.put('/api/v1/admin/settings/icon', { headers: { ...adminH, 'Content-Type': 'application/octet-stream' }, data: icon });
  expect(up.ok()).toBeTruthy();
  await request.put('/api/v1/admin/settings', { headers: adminH, data: { showNameOnLogin: false } });
  try {
    const page = await (await browser.newContext()).newPage();
    await page.goto('/');
    const logo = page.locator('.card img.logo-custom');
    await expect(logo).toBeVisible();
    // Wide logos are bounded by height and never overflow the card.
    const box = (await logo.boundingBox())!;
    const card = (await page.locator('.card').boundingBox())!;
    expect(box.height).toBeLessThanOrEqual(72.5);
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
    await expect(page.getByText(/^bei /)).toHaveCount(0);
    await page.close();

    // Main page header: icon shown, name can be hidden in the settings.
    await adminPage.goto('/#/admin');
    await adminPage.reload();
    await adminPage.getByRole('tab', { name: 'Server', exact: true }).click();
    await expect(adminPage.locator('.icon-preview img.logo-custom')).toBeVisible();
    // 2.18.1: switches save at once.
    await Promise.all([adminPage.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/admin/settings') && r.ok()), adminPage.getByLabel('In der Kopfzeile der Startseite anzeigen').uncheck()]);
    await adminPage.goto('/#/');
    await expect(adminPage.locator('.app-shell-topbar img.logo-custom')).toBeVisible();
    await expect(adminPage.locator('.app-shell-topbar .title-name')).toHaveCount(0);
  } finally {
    await request.delete('/api/v1/admin/settings/icon', { headers: adminH });
    await request.put('/api/v1/admin/settings', { headers: adminH, data: { showNameOnLogin: true, showNameInHeader: true } });
  }
});

test('administration: vault IDs, user popup grants the group permission', async ({ browser }) => {
  await adminPage.goto('/#/admin');
  await adminPage.reload();
  await adminPage.getByRole('tab', { name: 'Alle Vaults' }).click();
  await expect(adminPage.locator('code.vault-id', { hasText: vaultId })).toBeVisible();

  await adminPage.getByRole('tab', { name: 'Benutzer', exact: true }).click();
  await adminPage.getByRole('row', { name: `${tom.displayName} bearbeiten` }).click();
  const dialog = adminPage.getByRole('dialog');
  await expect(dialog.getByText('Benutzer bearbeiten')).toBeVisible();
  await dialog.getByLabel('Gruppen erstellen / verwalten / löschen').check();
  await expect(dialog.getByLabel('Gruppen erstellen / verwalten / löschen')).toBeChecked();
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await expect(adminPage.getByRole('row', { name: `${tom.displayName} bearbeiten` }).locator('.badge', { hasText: /\+\d|Gruppen/ })).toBeVisible();

  const tomPage = await loginPage(browser, tom);
  await tomPage.getByRole('button', { name: 'Konto' }).first().click();
  await tomPage.getByRole('menuitem', { name: /Administration/ }).click();
  await expect(tomPage.getByRole('tab', { name: 'Gruppen', exact: true })).toBeVisible();
  await expect(tomPage.getByRole('button', { name: 'Gruppe erstellen' })).toBeVisible();
  await tomPage.close();
});

test('rename a note by clicking its title; the tab stays open', async () => {
  await adminPage.goto(`/#/vault/${vaultId}/Entwurf.md`);
  await expect(adminPage.locator('.cm-line', { hasText: 'Erste Zeile' })).toBeVisible();
  await adminPage.locator('.view-header .inline-rename').click();
  const input = adminPage.locator('.view-header input.inline-rename-input');
  await expect(input).toBeFocused();
  await input.fill('Konzept');
  await input.press('Enter');
  await expect(adminPage.getByRole('treeitem', { name: /Konzept/ })).toBeVisible();
  await expect(adminPage.locator('.tabbar').getByRole('tab', { selected: true })).toContainText('Konzept');
  await expect(adminPage.locator('.cm-line', { hasText: 'Erste Zeile' })).toBeVisible();
});

test('search panel (Ctrl/Cmd+F) uses German labels and app styling', async () => {
  await adminPage.locator('.cm-line', { hasText: 'Erste Zeile' }).click();
  await adminPage.keyboard.press('ControlOrMeta+f');
  const panel = adminPage.locator('.cm-search');
  await expect(panel).toBeVisible();
  await expect(panel.getByPlaceholder('Suchen')).toBeFocused();
  await expect(panel.getByRole('button', { name: 'Alle ersetzen' })).toBeVisible();
  // The CodeMirror default is a white field – it must follow the app theme instead.
  const bg = await panel.getByPlaceholder('Suchen').evaluate((el) => getComputedStyle(el).backgroundColor);
  const appBg = await adminPage.evaluate(() => getComputedStyle(document.body).getPropertyValue('--bg-secondary').trim());
  expect(bg).not.toBe('rgb(255, 255, 255)');
  expect(appBg).not.toBe('');
  await adminPage.keyboard.press('Escape');
});

test('quick actions on an online user change their role live', async ({ browser }) => {
  const lenaPage = await loginPage(browser, lena);
  await lenaPage.goto(`/#/vault/${vaultId}/Konzept.md`);
  await expect(lenaPage.locator('.cm-line', { hasText: 'Erste Zeile' })).toBeVisible();

  const online = adminPage.locator('.panel-link', { hasText: lena.displayName });
  await expect(online).toBeVisible();
  await online.click();
  await adminPage.getByRole('menuitem', { name: /Rolle/ }).hover();
  await adminPage.getByRole('menuitem', { name: 'Nur lesen' }).click();
  await expect(adminPage.locator('.toast', { hasText: 'Nur lesen' })).toBeVisible();
  await expect(lenaPage.locator('.readonly-banner')).toBeVisible();

  await online.click({ button: 'right' });
  await expect(adminPage.getByRole('menuitem', { name: /Konzept/ })).toBeVisible();
  await adminPage.getByRole('menuitem', { name: 'Aus Vault entfernen' }).click();
  await adminPage.getByRole('button', { name: 'Entfernen' }).click();
  await expect(adminPage.locator('.toast', { hasText: 'entfernt' })).toBeVisible();
  await lenaPage.close();
});
