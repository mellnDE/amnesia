import { expect, test, type APIRequestContext, type Browser, type Page } from './pw';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * Feature pack 4: vault import from archives, invitation opt-out in the member picker,
 * renaming in tabs and the right panel, single right-panel toggle.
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
  const page = await (await browser.newContext({ viewport: { width: 1300, height: 800 } })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(u.username);
  await page.getByLabel('Passwort').fill(u.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return page;
}

let adminH: Record<string, string>;
let page: Page;
let importedId: string;

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password } });
  adminH = { Authorization: `Bearer ${await apiLogin(request, admin)}` };
  for (const u of [lena, tom]) await request.post('/api/v1/admin/users', { headers: adminH, data: { username: u.username, password: u.password, displayName: u.displayName } });
  page = await loginPage(browser, admin);
});

test('imports a zipped Obsidian vault through the "Neuer Vault" dialog', async () => {
  const file = path.join(os.tmpdir(), `Gartenprojekt-${process.pid}.zip`);
  fs.writeFileSync(
    file,
    zipSync({
      'Gartenprojekt/Übersicht.md': strToU8('# Übersicht\nSiehe [[Beete/Tomaten]]'),
      'Gartenprojekt/Beete/Tomaten.md': strToU8('Tomaten im Mai pflanzen'),
      'Gartenprojekt/.obsidian/app.json': strToU8('{}'),
    }),
  );
  await page.getByRole('button', { name: 'Neuer Vault' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: 'Importieren' }).click();
  await dialog.getByLabel('Archivdatei').setInputFiles(file);
  await expect(dialog.getByText(path.basename(file))).toBeVisible();
  await dialog.locator('.modal-footer').getByRole('button', { name: 'Importieren' }).click();
  await expect(page.locator('.toast', { hasText: '2 Notizen' })).toBeVisible();
  // The vault opens and the root folder of the archive was unwrapped.
  await expect(page.locator('.sidebar.left .vault-name')).toHaveText('Gartenprojekt');
  await expect(page.getByRole('treeitem', { name: /Übersicht/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /Beete/ })).toBeVisible();
  importedId = page.url().match(/vault\/([^/]+)/)![1];
});

test('users who opted out of invitations are not offered as members', async ({ request }) => {
  const lenaH = { Authorization: `Bearer ${await apiLogin(request, lena)}`, 'Content-Type': 'application/json' };
  await request.patch('/api/v1/auth/me', { headers: lenaH, data: { allowInvites: false } });
  try {
    await page.goto(`/#/vault/${importedId}`);
    await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
    await page.getByRole('button', { name: 'Mitglieder' }).click();
    const picker = page.getByLabel('Benutzer', { exact: true });
    await expect(picker.locator('option', { hasText: tom.displayName })).toHaveCount(1);
    await expect(picker.locator('option', { hasText: lena.displayName })).toHaveCount(0);
    await page.keyboard.press('Escape');
  } finally {
    await request.patch('/api/v1/auth/me', { headers: lenaH, data: { allowInvites: true } });
  }
});

test('rename a note by double-clicking its tab', async () => {
  await page.getByRole('treeitem', { name: /Übersicht/ }).click();
  const tab = page.locator('.tabbar').getByRole('tab', { selected: true });
  await expect(tab).toContainText('Übersicht');
  await tab.locator('.tab-title').dblclick();
  const input = tab.locator('input.inline-rename-input');
  await expect(input).toBeFocused();
  await input.fill('Start');
  await input.press('Enter');
  await expect(page.locator('.tabbar').getByRole('tab', { selected: true })).toContainText('Start');
  await expect(page.getByRole('treeitem', { name: /^Start/ })).toBeVisible();
  await expect(page.locator('.cm-line', { hasText: 'Übersicht' })).toBeVisible();
});

test('one right-panel toggle (highlighted when open); the whole title row renames', async () => {
  const toggle = page.getByRole('button', { name: 'Seitenleiste rechts' });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(toggle).toHaveClass(/active/);
  const color = await toggle.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(color).not.toBe('rgba(0, 0, 0, 0)');
  // No second close button inside the panel on desktop.
  await expect(page.locator('.sidebar.right').getByRole('button', { name: 'Seitenleiste schließen' })).toBeHidden();

  // Click into the empty space right of the title.
  const title = page.locator('.sidebar.right .file-title');
  const box = (await title.boundingBox())!;
  await page.mouse.click(box.x + box.width - 10, box.y + box.height / 2);
  const input = page.locator('.sidebar.right input.inline-rename-input');
  await expect(input).toBeFocused();
  await input.press('Escape');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.sidebar.right')).toBeHidden();
});
