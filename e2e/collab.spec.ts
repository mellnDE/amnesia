import { expect, test, type Page } from './pw';
import fs from 'node:fs';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * End-to-end scenario from the plan:
 * setup wizard → login → create vault → write note → invite second user → live collaboration
 * → read-only role → revoke access → export → table of contents.
 */

const admin = seed.admin;
const lena = seed.users[0];
const VAULT = 'Team Notizen';

async function editor(page: Page) {
  const content = page.locator('.cm-content');
  await expect(content).toBeVisible();
  return content;
}

async function typeAtEnd(page: Page, text: string) {
  const content = await editor(page);
  await content.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text);
}

test.describe.configure({ mode: 'serial' });

let adminPage: Page;
let lenaPage: Page;

test.beforeAll(async ({ browser }) => {
  // Two independent browser contexts = two users with separate cookies.
  adminPage = await (await browser.newContext()).newPage();
  lenaPage = await (await browser.newContext()).newPage();
});

test('setup wizard creates the admin account', async () => {
  const page = adminPage;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Willkommen/ })).toBeVisible();
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Anzeigename (optional)').fill(admin.displayName);
  await page.getByLabel('Passwort', { exact: true }).fill(admin.password);
  await page.getByLabel('Passwort wiederholen').fill(admin.password);
  await page.getByRole('button', { name: 'Server einrichten' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
});

test('admin creates a user in the administration', async () => {
  const page = adminPage;
  // 2.33: the administration sits in the account menu of the app bar.
  await page.getByRole('button', { name: 'Konto' }).first().click();
  await page.getByRole('menuitem', { name: /Administration/ }).click();
  await page.getByRole('button', { name: 'Benutzer anlegen' }).click();
  await page.getByLabel('Benutzername').fill(lena.username);
  await page.getByLabel('Anzeigename').fill(lena.displayName);
  await page.getByLabel('Startpasswort').fill(lena.password);
  await page.getByRole('button', { name: 'Anlegen', exact: true }).click();
  await expect(page.getByText(`@${lena.username}`)).toBeVisible();
  // 2.33: back to the start page through the logo of the app bar.
  await page.getByRole('button', { name: 'Zur Startseite' }).first().click();
});

test('admin creates a vault and writes a note', async () => {
  const page = adminPage;
  await page.getByRole('button', { name: 'Neuer Vault' }).click();
  await page.getByLabel('Name').fill(VAULT);
  await page.getByRole('button', { name: 'Erstellen' }).click();
  await expect(page.locator('.sidebar.left .vault-name')).toHaveText(VAULT);
  await page.getByRole('treeitem', { name: /Willkommen/ }).click();
  await typeAtEnd(page, '\nAdmin war hier. Siehe [[Plan]]');
  await expect(page.locator('.cm-wikilink', { hasText: 'Plan' })).toBeVisible();
});

test('admin shares the vault with Lena as editor', async () => {
  const page = adminPage;
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await page.getByRole('button', { name: 'Mitglieder' }).click();
  await page.getByLabel('Benutzer', { exact: true }).selectOption({ label: `${lena.displayName} (@${lena.username})` });
  await page.getByLabel('Rolle', { exact: true }).selectOption('editor');
  await page.getByRole('button', { name: 'Einladen' }).click();
  await expect(page.getByLabel(`Rolle von ${lena.displayName}`)).toHaveValue('editor');
  await page.keyboard.press('Escape');
});

test('Lena logs in, sees the shared vault and the note content', async () => {
  const page = lenaPage;
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(lena.username);
  await page.getByLabel('Passwort').fill(lena.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Mit mir geteilt' })).toBeVisible();
  await page.getByText(VAULT).click();
  await page.getByRole('treeitem', { name: /Willkommen/ }).click();
  await expect(await editor(page)).toContainText('Admin war hier.');
});

test('edits sync live in both directions', async () => {
  await typeAtEnd(lenaPage, '\nLena ergänzt etwas.');
  await expect(adminPage.locator('.cm-content')).toContainText('Lena ergänzt etwas.');
  await typeAtEnd(adminPage, '\nAntwort vom Admin.');
  await expect(lenaPage.locator('.cm-content')).toContainText('Antwort vom Admin.');
  // Remote cursor of the other user is visible.
  await expect(adminPage.locator('.cm-ySelectionInfo', { hasText: lena.displayName })).toBeAttached();
});

test('following a dangling link creates the note for both users', async () => {
  await adminPage.locator('.cm-content').click({ position: { x: 5, y: 5 } });
  await adminPage.locator('.cm-wikilink-rendered', { hasText: 'Plan' }).click();
  await expect(adminPage.locator('.tab.active')).toContainText('Plan');
  await expect(lenaPage.getByRole('treeitem', { name: /Plan/ })).toBeVisible();
});

test('changing Lena to read-only makes her editor read-only immediately', async () => {
  await adminPage.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await adminPage.getByRole('button', { name: 'Mitglieder' }).click();
  await adminPage.getByLabel(`Rolle von ${lena.displayName}`).selectOption('viewer');
  await adminPage.keyboard.press('Escape');
  // Viewers are switched to the reading view; there is no way back into the editor.
  await expect(lenaPage.locator('.reading-view')).toBeVisible();
  await expect(lenaPage.locator('.cm-content')).toHaveCount(0);
  await expect(lenaPage.locator('.view-header').getByText('Nur lesen')).toBeVisible();
  await expect(lenaPage.getByRole('button', { name: 'Bearbeiten' })).toHaveCount(0);
  await expect(lenaPage.locator('.toast', { hasText: 'Lesezugriff' })).toHaveCount(1);
  // Live updates still arrive for viewers.
  await adminPage.getByRole('treeitem', { name: /Willkommen/ }).click();
  await typeAtEnd(adminPage, '\nNachtrag für Leser.');
  await expect(lenaPage.locator('.reading-view')).toContainText('Nachtrag für Leser.');
});

test('removing Lena revokes access and sends her back to the overview', async () => {
  await adminPage.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await adminPage.getByRole('button', { name: 'Mitglieder' }).click();
  adminPage.once('dialog', (d) => d.accept());
  await adminPage.getByRole('button', { name: `${lena.displayName} entfernen` }).click();
  await adminPage.getByRole('button', { name: 'Entfernen', exact: true }).click();
  await adminPage.keyboard.press('Escape');
  await expect(lenaPage.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(lenaPage.getByText(VAULT)).toHaveCount(0);
});

test('exports the note as PDF and the vault as ZIP', async () => {
  const page = adminPage;
  await page.getByRole('treeitem', { name: /Willkommen/ }).click();
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Exportieren …' }).click();
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Herunterladen' }).first().click()]);
  expect(pdf.suggestedFilename()).toBe('Willkommen.pdf');
  const pdfPath = await pdf.path();
  expect(fs.readFileSync(pdfPath).subarray(0, 5).toString()).toBe('%PDF-');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await page.getByRole('button', { name: 'Export' }).click();
  const [zip] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Herunterladen' }).last().click()]);
  expect(zip.suggestedFilename()).toBe(`${VAULT}.zip`);
  await page.keyboard.press('Escape');
});

test('table of contents is built in (command from the palette)', async () => {
  const page = adminPage;
  // Give the note some headings, then run the command from the palette.
  await page.getByRole('treeitem', { name: /Plan/ }).click();
  await typeAtEnd(page, '# Plan\n## Ziele\n## Schritte\n');
  await page.waitForTimeout(700);
  await page.getByRole('button', { name: 'Befehlspalette' }).click();
  await page.getByLabel('Befehl suchen').fill('Inhaltsverzeichnis');
  await page.getByRole('option', { name: /Inhaltsverzeichnis einfügen/ }).click();
  await expect(page.locator('.toast', { hasText: '2 Einträgen' })).toBeVisible();
  await expect(page.locator('.cm-content')).toContainText('<!-- toc -->');
  // No extension sandbox any more.
  await expect(page.locator('iframe[sandbox="allow-scripts"]')).toHaveCount(0);
});
