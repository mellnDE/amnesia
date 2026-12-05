import { expect, test, type APIRequestContext, type Browser, type Page } from './pw';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * Feature pack 2: context menus, password protection, profiles, groups + share codes, ownership transfer.
 * Self-contained: sets up the server/users through the API when needed.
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

async function ensureSetup(request: APIRequestContext) {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password, displayName: admin.displayName } });
  const token = await apiLogin(request, admin);
  const h = { Authorization: `Bearer ${token}` };
  for (const u of [lena, tom]) {
    await request.post('/api/v1/admin/users', { headers: h, data: { username: u.username, password: u.password, displayName: u.displayName } });
  }
  return h;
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

async function openVault(page: Page, name: string) {
  await page.goto('/#/');
  await page.locator('.vault-card', { hasText: name }).click();
  await expect(page.locator('.sidebar.left .vault-name')).toHaveText(name);
}

let adminH: Record<string, string>;
let adminPage: Page;
let lenaPage: Page;
let vaultId: string;

test.beforeAll(async ({ request, browser }) => {
  adminH = await ensureSetup(request);
  const v = await (await request.post('/api/v1/vaults', { headers: adminH, data: { name: 'Feature Vault' } })).json();
  vaultId = v.vault.id;
  await request.post(`/api/v1/vaults/${vaultId}/files`, { headers: adminH, data: { path: 'Notiz.md', type: 'file', content: 'Hallo Welt\n\nSiehe [[Ziel]]\n' } });
  const users = (await (await request.get('/api/v1/admin/users', { headers: adminH })).json()).users;
  const lenaId = users.find((u: any) => u.username === lena.username).id;
  await request.put(`/api/v1/vaults/${vaultId}/members/${lenaId}`, { headers: adminH, data: { role: 'editor' } });
  adminPage = await loginPage(browser, admin);
  lenaPage = await loginPage(browser, lena);
});

test('editor context menu formats text and opens links in a new tab', async () => {
  const page = adminPage;
  await openVault(page, 'Feature Vault');
  await page.getByRole('treeitem', { name: /Notiz/ }).click();
  const word = page.locator('.cm-line', { hasText: 'Hallo Welt' });
  await word.dblclick({ position: { x: 60, y: 8 } }); // select "Welt"
  await word.click({ button: 'right', position: { x: 60, y: 8 } });
  await page.getByRole('menuitem', { name: 'Formatieren' }).hover();
  await page.getByRole('menuitem', { name: /^Fett/ }).click();
  await expect(page.locator('.cm-strong', { hasText: 'Welt' })).toBeVisible();
  // Right-click a wikilink → open in new tab (creates the note like Obsidian)
  await page.locator('.cm-wikilink', { hasText: 'Ziel' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'In neuem Tab öffnen' }).click();
  await expect(page.locator('.tab')).toHaveCount(2);
  await expect(page.locator('.tab.active')).toContainText('Ziel');
  // Tab menu → close others
  await page.locator('.tab.active').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Andere Tabs schließen' }).click();
  await expect(page.locator('.tab')).toHaveCount(1);
});

test('owner protects a note; everybody (owner included) must unlock to edit', async () => {
  const page = adminPage;
  await page.getByRole('treeitem', { name: /Notiz/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Kennwortschutz …' }).click();
  await page.getByLabel('Kennwort', { exact: true }).fill('geheim-42');
  await page.getByLabel('Kennwort wiederholen').fill('geheim-42');
  await page.getByRole('button', { name: 'Schützen' }).click();
  await page.getByRole('treeitem', { name: /Notiz/ }).click();
  await expect(page.locator('.tree-lock').first()).toBeVisible();
  await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
  await page.getByRole('button', { name: /Geschützt – entsperren/ }).click();
  await page.getByLabel(/Kennwort für/).fill('geheim-42');
  await page.locator('.modal').getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
  await expect(page.getByRole('button', { name: 'Entsperrt' })).toBeVisible();

  // Lena sees the lock and needs the password too (unlock is per session).
  await openVault(lenaPage, 'Feature Vault');
  await lenaPage.getByRole('treeitem', { name: /Notiz/ }).click();
  await expect(lenaPage.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
  await lenaPage.getByRole('button', { name: /Geschützt – entsperren/ }).click();
  await lenaPage.getByLabel(/Kennwort für/).fill('falsch');
  await lenaPage.locator('.modal').getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(lenaPage.locator('.toast', { hasText: 'Kennwort ist falsch' })).toBeVisible();
  await lenaPage.getByLabel(/Kennwort für/).fill('geheim-42');
  await lenaPage.locator('.modal').getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(lenaPage.locator('.cm-content')).toHaveAttribute('contenteditable', 'true');
});

test('read lock hides the content until unlocked', async ({ request }) => {
  await request.post(`/api/v1/vaults/${vaultId}/files`, { headers: adminH, data: { path: 'Tresor/Geheim.md', type: 'file', content: 'Streng vertraulich' } });
  await request.post(`/api/v1/vaults/${vaultId}/protections`, { headers: adminH, data: { path: 'Tresor', password: 'tresor-1', lockRead: true } });
  await lenaPage.getByRole('treeitem', { name: /Tresor/ }).click();
  await lenaPage.getByRole('treeitem', { name: /Geheim/ }).click();
  await expect(lenaPage.locator('.locked-view')).toBeVisible();
  await expect(lenaPage.getByText('Streng vertraulich')).toHaveCount(0);
  await lenaPage.locator('.locked-view').getByRole('button', { name: 'Entsperren' }).click();
  await lenaPage.getByLabel(/Kennwort für/).fill('tresor-1');
  await lenaPage.locator('.modal').getByRole('button', { name: 'Entsperren', exact: true }).click();
  await expect(lenaPage.locator('.cm-content')).toContainText('Streng vertraulich');
});

test('profile picture upload is shown to other users', async () => {
  const file = path.join(os.tmpdir(), `avatar-${process.pid}.png`);
  fs.writeFileSync(file, await sharp({ create: { width: 300, height: 200, channels: 3, background: '#22c55e' } }).png().toBuffer());
  await lenaPage.goto('/#/');
  await lenaPage.getByRole('button', { name: 'Konto' }).click();
  await lenaPage.getByRole('menuitem', { name: 'Konto & Profil' }).click();
  await lenaPage.locator('input[type=file][accept^="image"]').setInputFiles(file);
  await expect(lenaPage.locator('.toast', { hasText: 'Profilbild aktualisiert' })).toBeVisible();
  await expect(lenaPage.locator('.profile-head img.avatar-img')).toBeVisible();
  // Invisible status + invitation opt-out are saved.
  // 2.18.1: the status is a segmented control (radio buttons).
  await lenaPage.getByRole('radio', { name: 'Unsichtbar' }).click();
  await expect(lenaPage.getByRole('radio', { name: 'Unsichtbar' })).toHaveAttribute('aria-checked', 'true');
  await lenaPage.getByRole('radio', { name: 'Online' }).click();
  await expect(lenaPage.getByRole('radio', { name: 'Online' })).toHaveAttribute('aria-checked', 'true');
  await lenaPage.keyboard.press('Escape');

  await openVault(adminPage, 'Feature Vault');
  await adminPage.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await adminPage.getByRole('button', { name: 'Mitglieder' }).click();
  const img = adminPage.locator('.list-item', { hasText: lena.displayName }).locator('img.avatar-img');
  await expect(img).toBeVisible();
  expect(await img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(256);
  await adminPage.keyboard.press('Escape');
});

test('groups: owner issues a share code, admin redeems it, group member gets access', async ({ browser, request }) => {
  // Lena owns a vault and creates a share code.
  await lenaPage.goto('/#/');
  await lenaPage.getByRole('button', { name: 'Neuer Vault' }).click();
  await lenaPage.getByLabel('Name').fill('Lenas Projekte');
  await lenaPage.getByRole('button', { name: 'Erstellen', exact: true }).click();
  await lenaPage.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await lenaPage.getByRole('button', { name: 'Gruppen' }).click();
  await lenaPage.getByLabel('Zugriffsrecht').selectOption('viewer');
  await lenaPage.getByRole('button', { name: 'Code erstellen' }).click();
  const code = (await lenaPage.getByTestId('share-code').textContent())!.trim();
  expect(code).toMatch(/^VSC(-[0-9A-Z]{4}){4}$/);

  // Admin creates a group, adds Tom and redeems the code.
  await adminPage.goto('/#/admin');
  await adminPage.getByRole('tab', { name: 'Gruppen' }).click();
  adminPage.once('dialog', () => {});
  await adminPage.getByRole('button', { name: 'Gruppe erstellen' }).click();
  await adminPage.getByLabel('Name').fill('Team');
  await adminPage.getByRole('button', { name: 'Erstellen', exact: true }).click();
  await adminPage.getByLabel('Benutzer zur Gruppe hinzufügen').selectOption({ label: `${tom.displayName} (@${tom.username})` });
  await adminPage.getByRole('button', { name: 'Hinzufügen', exact: true }).first().click();
  await expect(adminPage.locator('.groups-detail .list-item', { hasText: tom.displayName })).toBeVisible();
  // 2.25: vaults of a group have their own tab.
  await adminPage.getByRole('tab', { name: /^Vaults/ }).click();
  await adminPage.getByLabel('Freigabecode').fill(code);
  await adminPage.getByRole('button', { name: 'Einlösen' }).click();
  await expect(adminPage.locator('.groups-detail .list-item', { hasText: 'Lenas Projekte' })).toBeVisible();

  // Tom sees the vault (read only).
  const tomPage = await loginPage(browser, tom);
  await expect(tomPage.locator('.vault-card', { hasText: 'Lenas Projekte' })).toBeVisible();
  await expect(tomPage.locator('.vault-card', { hasText: 'Lenas Projekte' })).toContainText('Nur lesen');

  // Lena sees the linked group and removes it → Tom loses access.
  await lenaPage.getByRole('button', { name: 'Mitglieder' }).click();
  await lenaPage.getByRole('button', { name: 'Gruppen' }).click();
  await expect(lenaPage.locator('.list-item', { hasText: 'Team' })).toBeVisible();
  await lenaPage.locator('.list-item', { hasText: 'Team' }).getByRole('button', { name: 'Aufheben' }).click();
  await lenaPage.getByRole('button', { name: 'Aufheben', exact: true }).last().click();
  await expect(lenaPage.locator('.list-item', { hasText: 'Team' })).toHaveCount(0);
  await tomPage.reload();
  await expect(tomPage.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(tomPage.locator('.vault-card', { hasText: 'Lenas Projekte' })).toHaveCount(0);
  void request;
});

test('ownership is transferred by choosing "Besitzer" as role', async () => {
  await openVault(adminPage, 'Feature Vault');
  await adminPage.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await adminPage.getByRole('button', { name: 'Mitglieder' }).click();
  await adminPage.getByLabel(`Rolle von ${lena.displayName}`).selectOption('owner');
  await adminPage.getByRole('button', { name: 'Besitz übertragen' }).click();
  await expect(adminPage.locator('.list-item', { hasText: lena.displayName }).getByText('Besitzer')).toBeVisible();
  await adminPage.keyboard.press('Escape');
  await lenaPage.goto('/#/');
  // Own vaults carry no badge and no "von …" line any more.
  const card = lenaPage.locator('.vault-card', { hasText: 'Feature Vault' });
  await expect(card).toBeVisible();
  await expect(card).not.toContainText('von Admin');
  await expect(card.locator('.badge')).toHaveCount(0);
});
