import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.37 E2E: signed trusted module with containerized backend, write confirmation, Start-Widget, and commands.
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
const ID = 'note-helper';
const RUN = Date.now().toString(36);

test.describe.configure({ mode: 'serial' });

let tmpDir = '';
let zipFile = '';
let pubPem = '';
let keyId = '';
let vaultId = '';
let originalHomeSettings: unknown = null;

async function signIn(p: Page) {
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByTestId('app-topbar')).toBeVisible();
}

async function adminToken(request: import('@playwright/test').APIRequestContext): Promise<string> {
  const login = await request.post('/api/v1/auth/login', {
    headers: CSRF,
    data: { username: admin.username, password: admin.password },
  });
  return (await login.json()).token as string;
}

test.beforeAll(async ({ request }) => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-e2e-2370-'));
  const tsxBin = path.resolve('node_modules/.bin/tsx');

  // Generate ed25519 keypair
  const keyPrefix = path.join(tmpDir, 'e2e-key');
  const keyOut = execFileSync(tsxBin, ['scripts/module-keygen.ts', '--out', keyPrefix], { encoding: 'utf8' });
  const idMatch = /Key-ID:\s+([0-9a-f]+)/i.exec(keyOut);
  expect(idMatch).not.toBeNull();
  keyId = idMatch![1];
  pubPem = fs.readFileSync(`${keyPrefix}.pub.pem`, 'utf8');

  // Copy example module and mark trusted: true so both signing & trust confirmation are exercised end-to-end
  const modDir = path.join(tmpDir, 'note-helper');
  fs.cpSync(path.resolve('modules/examples/note-helper'), modDir, { recursive: true });
  const manifestPath = path.join(modDir, 'module.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  manifest.trusted = true;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  // Pack & sign
  zipFile = path.join(tmpDir, 'note-helper-1.0.0.zip');
  const packOut = execFileSync(
    tsxBin,
    ['scripts/module-pack.ts', modDir, '--out', zipFile, '--sign', `${keyPrefix}.priv.pem`],
    { encoding: 'utf8' },
  );
  expect(packOut).toContain('Notiz-Helfer 1.0.0 (note-helper)');

  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) {
    await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  }
  const token = await adminToken(request);
  const authHeaders = { ...CSRF, Authorization: `Bearer ${token}` };
  await request.delete(`/api/v1/admin/modules/${ID}`, { headers: authHeaders });
  await request.delete(`/api/v1/admin/modules/keys/${keyId}`, { headers: authHeaders });

  const settingsRes = await request.get('/api/v1/auth/me/settings', { headers: authHeaders });
  originalHomeSettings = (await settingsRes.json()).settings.home;
});

test.afterAll(async ({ request }) => {
  try {
    const token = await adminToken(request);
    const authHeaders = { ...CSRF, Authorization: `Bearer ${token}` };
    if (originalHomeSettings) {
      await request.patch('/api/v1/auth/me/settings', { headers: authHeaders, data: { home: originalHomeSettings } });
    }
    await request.delete(`/api/v1/admin/modules/${ID}`, { headers: authHeaders });
    if (keyId) await request.delete(`/api/v1/admin/modules/keys/${keyId}`, { headers: authHeaders });
    if (vaultId) await request.delete(`/api/v1/vaults/${vaultId}`, { headers: authHeaders });
  } finally {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('registers ed25519 key, installs signed note-helper with write & trust confirmations, and runs containerized backend to create a note', async ({
  page: p,
}) => {
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(String(e)));

  await signIn(p);

  // Create vault for backend-generated note
  const vaultRes = await p.request.post('/api/v1/vaults', {
    headers: CSRF,
    data: { name: `Helfer Vault ${RUN}` },
  });
  expect(vaultRes.status()).toBe(200);
  vaultId = (await vaultRes.json()).vault.id as string;

  await p.goto('/#/admin/module');
  await expect(p.getByRole('tab', { name: 'Module', selected: true })).toBeVisible();

  // Register trusted public key in Admin UI
  await p.getByRole('button', { name: 'Schlüssel verwalten' }).click();
  const keyDlg = p.getByRole('dialog');
  await expect(keyDlg.getByText('Vertrauenswürdige Signaturschlüssel')).toBeVisible();
  await keyDlg.getByLabel('Name').fill(`E2E Key ${RUN}`);
  await keyDlg.getByLabel('Öffentlicher Schlüssel (PEM)').fill(pubPem);
  await keyDlg.getByRole('button', { name: 'Schlüssel hinzufügen' }).click();
  await expect(keyDlg.locator('.am-key-row', { hasText: `E2E Key ${RUN}` })).toBeVisible();
  await keyDlg.getByRole('button', { name: 'Schließen' }).last().click();
  await expect(keyDlg).toHaveCount(0);

  // Install signed ZIP
  await p.getByTestId('module-upload').setInputFiles(zipFile);
  const dlg = p.getByRole('dialog');
  await expect(dlg.getByText('„Notiz-Helfer“ installieren?')).toBeVisible();
  await expect(dlg.getByText('Schreib- oder Löschzugriff auf Notizen')).toBeVisible();
  await expect(dlg.getByText(new RegExp(`Signatur gültig \\(ed25519\\): E2E Key ${RUN}`))).toBeVisible();

  // Write confirmation required before Installieren is enabled
  const installBtn = dlg.getByRole('button', { name: 'Installieren' });
  await expect(installBtn).toBeDisabled();
  await dlg.getByLabel('Ich bin mir bewusst, dass dieses Modul Notizen verändern oder löschen darf').check();
  await dlg.getByLabel('Als ‚vertraut‘ freigeben').check();
  await dlg.getByRole('radio', { name: 'Alle' }).click();
  await expect(installBtn).toBeEnabled();
  await installBtn.click();
  await expect(dlg).toHaveCount(0);

  // Verify trusted, backend, and active runner status in Admin UI
  const detail = p.getByTestId('module-detail');
  await expect(detail.getByText('Vertraut', { exact: true })).toBeVisible();
  await expect(detail.getByText('Backend', { exact: true })).toBeVisible();
  await expect(p.getByText('Modul-Runner aktiv')).toBeVisible();

  // Open module page and invoke containerized backend
  await p.locator(`[data-module="${ID}"]`).click();
  await expect(p).toHaveURL(new RegExp(`#/m/${ID}$`));
  const frame = p.frameLocator('iframe.module-frame');
  await expect(frame.locator('#vault-select option', { hasText: `Helfer Vault ${RUN}` })).toHaveCount(1);
  await frame.locator('#vault-select').selectOption(vaultId);

  const notePath = `E2E/Impuls-${RUN}.md`;
  await frame.locator('#note-path').fill(notePath);
  await frame.locator('#gen-btn').click();
  await expect(frame.locator('#note-body')).toHaveValue(/# Tagesimpuls \(/);
  await frame.locator('#save-btn').click();
  await expect(frame.locator('#status')).toHaveText('Notiz gespeichert.');

  // Verify the note exists in the vault
  const contentRes = await p.request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(notePath)}`);
  expect(contentRes.status()).toBe(200);
  expect((await contentRes.json()).content).toContain('# Tagesimpuls (');

  expect(errors).toEqual([]);
});

test('renders module Start-Widget on Home and runs module commands via Spotlight and Command Palette', async ({
  page: p,
}) => {
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(String(e)));

  await signIn(p);
  await p.goto('/#/');

  // Add module Start-Widget on Home
  await p.getByRole('button', { name: 'Widgets anpassen' }).click();
  await p.locator('.home-widgets-bar').getByRole('button', { name: 'Widget' }).click();
  await p.getByRole('menuitem', { name: 'Notiz-Helfer: Schnellnotiz' }).click();
  await p.getByRole('button', { name: 'Fertig' }).click();

  // Verify sandboxed widget iframe renders and creates a formatted note via backend.call + notes.create
  const widgetIframeEl = p.locator('.module-widget iframe.module-widget-frame');
  await expect(widgetIframeEl).toBeVisible();
  await expect(widgetIframeEl).toHaveAttribute('sandbox', 'allow-scripts');
  const wFrame = p.frameLocator('.module-widget iframe.module-widget-frame');
  await expect(wFrame.locator('#w-vault option', { hasText: `Helfer Vault ${RUN}` })).toHaveCount(1);
  await wFrame.locator('#w-vault').selectOption(vaultId);

  const widgetTitle = `Widget-Notiz-${RUN}`;
  await wFrame.locator('#w-title').fill(widgetTitle);
  await wFrame.locator('#w-save').click();
  await expect(wFrame.locator('#w-status')).toHaveText('Angelegt.');

  const widgetNoteRes = await p.request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(`${widgetTitle}.md`)}`);
  expect(widgetNoteRes.status()).toBe(200);
  expect((await widgetNoteRes.json()).content).toContain(`# ${widgetTitle}`);

  // Run global module command from Spotlight (<Module>: <Command>)
  await p.getByTestId('util-spotlight').click();
  await p.getByLabel('Vaults durchsuchen').fill('Notiz-Helfer');
  const spotCmd = p.locator('.spotlight-module-cmd', { hasText: 'Notiz-Helfer: Notiz-Helfer öffnen' });
  await expect(spotCmd).toBeVisible();
  await spotCmd.click();
  await expect(p).toHaveURL(new RegExp(`#/m/${ID}$`));

  // Run vault-scoped backend module command from Command Palette
  await p.goto(`/#/vault/${vaultId}/E2E/Impuls-${RUN}.md`);
  await p.locator('.ribbon').getByRole('button', { name: 'Befehlspalette' }).click();
  await p.locator('.palette input').fill('Notiz-Helfer: Tagesimpuls');
  const palItem = p.locator('.palette-item', { hasText: 'Notiz-Helfer: Tagesimpuls erzeugen' });
  await expect(palItem).toBeVisible();
  await palItem.click();
  await expect(p.locator('.toast', { hasText: /Tagesimpuls bereit/ })).toBeVisible();

  expect(errors).toEqual([]);
});
