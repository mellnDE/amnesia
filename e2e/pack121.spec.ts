import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 1.2.1: reload button, collapsible overview search (+ account setting), platform shortcuts,
 * edit button like the reading view button, icon search without crashes.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let vaultId: string;

/** Pretends to run on the given platform (navigator.platform / userAgentData). */
async function loginPage(browser: Browser, platform?: 'mac' | 'windows') {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  if (platform)
    await ctx.addInitScript((pf) => {
      const name = pf === 'mac' ? 'MacIntel' : 'Win32';
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => name });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: pf === 'mac' ? 'macOS' : 'Windows' }) });
    }, platform);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

test.beforeAll(async ({ request, browser }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await loginPage(browser);
  vaultId = (await (await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Paket 121' } })).json()).vault.id;
  await page.request.put(`/api/v1/vaults/${vaultId}/content?path=Notiz.md`, { headers: CSRF, data: { content: 'Ein **Wort**\n' } });
  await page.reload();
});

test('reload button fetches the vaults again', async () => {
  await expect(page.locator('[data-vault]', { hasText: 'Paket 121' })).toBeVisible();
  await page.request.post('/api/v1/vaults', { headers: CSRF, data: { name: 'Später angelegt' } });
  await expect(page.locator('[data-vault]', { hasText: 'Später angelegt' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Vaults neu laden' }).click();
  await expect(page.locator('[data-vault]', { hasText: 'Später angelegt' })).toBeVisible();
});

test('search is collapsed until Cmd/Ctrl+F and closes again when left empty', async () => {
  const search = page.getByLabel('Vaults durchsuchen');
  await expect(search).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+f');
  await expect(search).toBeFocused();
  // Click outside while empty → collapses.
  await page.getByRole('heading', { name: 'Meine Vaults' }).click();
  await expect(search).toHaveCount(0);
  // Magnifier button (touch devices) opens it as well; with a term it stays open.
  await page.getByRole('button', { name: 'Suche öffnen' }).click();
  await expect(search).toBeFocused();
  await page.keyboard.type('Paket');
  await page.locator('.overview-search-results h3').first().click();
  await expect(search).toHaveValue('Paket');
  await expect(page.locator('.overview-search-results')).toBeVisible();
  // Escape clears and closes.
  await search.focus();
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(page.locator('[data-vault]', { hasText: 'Paket 121' })).toBeVisible();
});

test('setting keeps the search always visible', async () => {
  await openAppSettings(page);
  // Since 2.2.1 under "Startseite" (standard search).
  await page.locator('.settings-nav').getByRole('button', { name: 'Startseite' }).click();
  const box = page.getByRole('switch', { name: 'Suche immer anzeigen' });
  await box.check();
  await page.keyboard.press('Escape');
  await expect(page.getByLabel('Vaults durchsuchen')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Vaults durchsuchen')).toBeVisible();
  // Clicking elsewhere does not hide it.
  await page.getByRole('heading', { name: 'Meine Vaults' }).click();
  await expect(page.getByLabel('Vaults durchsuchen')).toBeVisible();
  await page.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { overview: { alwaysShowSearch: false } } });
});

test('shortcuts follow the platform (macOS symbols, Strg on Windows)', async ({ browser }) => {
  for (const [platform, search, bold] of [
    ['mac', '⌘F', '⌘B'],
    ['windows', 'Strg+F', 'Strg+B'],
  ] as const) {
    const p = await loginPage(browser, platform);
    // The hint is shown while the opened field is empty.
    await p.getByRole('button', { name: 'Suche öffnen' }).click();
    await expect(p.locator('.overview-search-kbd')).toHaveText(search);
    await p.goto(`/#/vault/${vaultId}/Notiz.md`);
    await p.locator('.cm-line', { hasText: 'Ein' }).click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Formatieren' }).hover();
    await expect(p.getByRole('menuitem', { name: /Fett/ })).toContainText(bold);
    await p.keyboard.press('Escape');
    await expect(p.getByRole('button', { name: 'Leseansicht' })).toHaveAttribute('title', `Leseansicht (${platform === 'mac' ? '⌘E' : 'Strg+E'})`);
    await p.context().close();
  }
});

test('edit button looks like the reading view button (icon only)', async () => {
  await page.goto(`/#/vault/${vaultId}/Notiz.md`);
  const read = page.getByRole('button', { name: 'Leseansicht' });
  await expect(read).toHaveClass(/icon-btn/);
  const a = (await read.boundingBox())!;
  await read.click();
  const edit = page.getByRole('button', { name: 'Bearbeiten', exact: true });
  await expect(edit).toHaveClass(/icon-btn/);
  await expect(edit).not.toHaveClass(/primary/);
  await expect(edit.locator('svg.lucide-pencil')).toBeVisible();
  await expect(edit).toHaveText('');
  const b = (await edit.boundingBox())!;
  expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1);
  await edit.click();
  await expect(page.getByRole('button', { name: 'Leseansicht' })).toBeVisible();
});

test('icon search does not crash for any input', async () => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`/#/vault/${vaultId}`);
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  await page.getByRole('button', { name: 'Weitere Symbole' }).click();
  const input = page.getByLabel('Symbole suchen');
  for (const q of ['d', 'x', 'co', 'download', 'circle x', 'a']) {
    await input.fill(q);
    await expect(page.locator('.icon-picker-all .icon-picker-item').first()).toBeVisible();
  }
  await input.fill('download');
  await page.getByRole('option', { name: 'download', exact: true }).click();
  await expect(input).toHaveCount(0);
  expect(errors).toEqual([]);
  await page.keyboard.press('Escape');
});
