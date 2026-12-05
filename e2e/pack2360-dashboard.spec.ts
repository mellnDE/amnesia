import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.36 E: the example module "Dashboard", packed with `npm run module:pack` and installed in the interface like an admin
 * would – then used: vaults, recently opened notes, learning state, the "compact" choice in its own store, and its own
 * sub-address with the back button. Screens in Space dark, Aero light and on a phone.
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
const ID = 'dashboard';
const SHOTS = 'docs/plans/2026-11-30-2.36/screens';
test.describe.configure({ mode: 'serial' });

let zipFile = '';
// Unique names: a repeated run on the same server (red specs run again) never sees two of a kind (Sonnet E-08).
const RUN = Date.now().toString(36);
const WORK = `Dash Arbeit ${RUN}`;
const HOME = `Dash Privat ${RUN}`;
const created: string[] = [];

async function signIn(p: Page) {
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByTestId('app-topbar')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  // The packer as a module author runs it.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-e2e-pack-'));
  const log = execFileSync(path.resolve('node_modules/.bin/tsx'), ['scripts/module-pack.ts', 'modules/examples/dashboard', '--out', `${out}/`], { encoding: 'utf8' });
  expect(log).toContain('Dashboard 1.0.0 (dashboard)');
  zipFile = path.join(out, 'dashboard-1.0.0.zip');
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const token = (await (await request.post('/api/v1/auth/login', { headers: CSRF, data: { username: admin.username, password: admin.password } })).json()).token;
  await request.delete(`/api/v1/admin/modules/${ID}`, { headers: { ...CSRF, Authorization: `Bearer ${token}` } });
});

test.afterAll(async ({ request }) => {
  const token = (await (await request.post('/api/v1/auth/login', { headers: CSRF, data: { username: admin.username, password: admin.password } })).json()).token;
  await request.delete(`/api/v1/admin/modules/${ID}`, { headers: { ...CSRF, Authorization: `Bearer ${token}` } });
  for (const id of created) await request.delete(`/api/v1/vaults/${id}`, { headers: { ...CSRF, Authorization: `Bearer ${token}` } });
  if (zipFile) fs.rmSync(path.dirname(zipFile), { recursive: true, force: true });
});

test('the packed dashboard installs in the interface and shows vaults, recent notes and the learning state', async ({ page: p }) => {
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await signIn(p);
  // Something to show: two vaults, a note opened in each.
  const mk = async (name: string, note: string) => {
    const id = (await (await p.request.post('/api/v1/vaults', { headers: CSRF, data: { name } })).json()).vault.id as string;
    await p.request.post(`/api/v1/vaults/${id}/files`, { headers: CSRF, data: { path: note, type: 'file', content: '# x' } });
    await p.request.post(`/api/v1/vaults/${id}/recent`, { headers: CSRF, data: { path: note } });
    created.push(id);
    return id;
  };
  const work = await mk(WORK, `Projekt/Plan ${RUN}.md`);
  await mk(HOME, `Rezepte ${RUN}.md`);

  await p.goto('/#/admin/module');
  await p.getByTestId('module-upload').setInputFiles(zipFile);
  const dlg = p.getByRole('dialog');
  await expect(dlg.getByText('„Dashboard“ installieren?')).toBeVisible();
  for (const right of ['Vaults auflisten', 'Zuletzt geöffnete Notizen', 'Lernstand lesen']) await expect(dlg.getByText(right, { exact: true })).toBeVisible();
  await expect(dlg.getByText('Notizen lesen', { exact: true })).toHaveCount(0);
  await dlg.getByRole('radio', { name: 'Alle' }).click();
  await dlg.getByRole('button', { name: 'Installieren' }).click();
  await expect(dlg).toHaveCount(0);

  await p.locator(`[data-module="${ID}"]`).click();
  await expect(p).toHaveURL(/#\/m\/dashboard$/);
  const f = p.frameLocator('iframe.module-frame');
  await expect(f.locator('body')).toHaveAttribute('data-ready', '1');
  await expect(f.locator('#vault-list .chip', { hasText: WORK })).toBeVisible();
  await expect(f.locator('#recent-list li', { hasText: `Plan ${RUN}` })).toBeVisible();
  await expect(f.locator('#recent-list li', { hasText: `Rezepte ${RUN}` })).toBeVisible();
  // The learning card answered (cards or "none yet", depending on what other specs left the admin).
  await expect(f.locator('#learn-stats .stat, #learn-stats .empty').first()).toBeVisible();
  await expect(f.locator('.error')).toHaveCount(0);

  // Its own sub-address: one vault only; the back button goes back to all.
  await f.locator('#vault-list .chip', { hasText: WORK }).click();
  await expect(p).toHaveURL(new RegExp(`#/m/dashboard/vault/${work}$`));
  await expect(f.locator('#recent-title')).toHaveText(`Zuletzt geöffnet in ${WORK}`);
  await expect(f.locator('#recent-list li', { hasText: `Rezepte ${RUN}` })).toHaveCount(0);
  await p.goBack();
  await expect(p).toHaveURL(/#\/m\/dashboard$/);
  await expect(f.locator('#recent-list li', { hasText: `Rezepte ${RUN}` })).toBeVisible();
  // With the keyboard: the chip keeps the focus although the list is built anew (Sonnet E-06).
  const chip = f.locator('#vault-list .chip', { hasText: WORK });
  await chip.press('Enter');
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(chip).toBeFocused();
  await chip.press('Enter');
  await expect(p).toHaveURL(/#\/m\/dashboard$/);
  await expect(chip).toBeFocused();

  // "Kompakt" lives in the module's store at the server: it survives a reload.
  await f.locator('#compact').click();
  await expect(f.locator('body')).toHaveClass(/compact/);
  await expect.poll(async () => (await (await p.request.post(`/api/v1/modules/${ID}/host/storage.get`, { headers: CSRF, data: { key: 'compact' } })).json()).result.value).toBe(true);
  await p.reload();
  await expect(f.locator('body')).toHaveAttribute('data-ready', '1');
  await expect(f.locator('#compact')).toHaveAttribute('aria-pressed', 'true');
  await f.locator('#compact').click();
  await expect(f.locator('#compact')).toHaveAttribute('aria-pressed', 'false');
  expect(errors).toEqual([]);
});

const LOOKS: [string, 'light' | 'dark', number, number][] = [
  ['space', 'dark', 1360, 900],
  ['aero', 'light', 1360, 900],
  ['leaf', 'dark', 375, 812],
];

for (const [theme, scheme, width, height] of LOOKS) {
  test(`looks: the dashboard in ${theme} ${scheme} at ${width} px follows the theme`, async ({ browser }) => {
    const p = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signIn(p);
    const before = (await (await p.request.get('/api/v1/auth/me/settings')).json()).settings.appearance;
    try {
      await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: theme, theme: scheme } } });
      await p.goto(`/#/m/${ID}`);
      await p.reload();
      await expect(p.locator('html')).toHaveAttribute('data-app-theme', theme);
      const f = p.frameLocator('iframe.module-frame');
      await expect(f.locator('body')).toHaveAttribute('data-ready', '1');
      // The app's accent reaches the page as a CSS variable.
      const accent = await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
      await expect.poll(() => f.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--accent').trim())).toBe(accent);
      await expect(f.locator('html')).toHaveAttribute('data-color-scheme', scheme);
      expect(await f.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await p.waitForTimeout(300);
      fs.mkdirSync(SHOTS, { recursive: true });
      await p.screenshot({ path: `${SHOTS}/module-dashboard-${theme}-${scheme}-${width}.png` });
    } finally {
      await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: before } });
      await p.context().close();
    }
  });
}
