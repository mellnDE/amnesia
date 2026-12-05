import fs from 'node:fs';
import { strToU8, zipSync } from 'fflate';
import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.36 D: Administration › Module (variant A) – install a ZIP in the interface, confirm its rights and who sees it, an
 * update with more rights waits for the admin, uninstall. Screens in Space, Laub and Aero, light and dark.
 */
const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
/** The current upload of the module (a confirmation is bound to it, S-237). */
const revisionOf = async (r: import('@playwright/test').APIRequestContext) => ((await (await r.get('/api/v1/admin/modules')).json()).modules.find((m: { id: string }) => m.id === ID)?.revision as string);
const ID = 'e2e-timer';
const SHOTS = 'docs/plans/2026-11-30-2.36/screens';
test.describe.configure({ mode: 'serial' });

function zip(version: string, permissions: string[]): Buffer {
  const manifest = { id: ID, version, apiVersion: 1, name: 'Fokus-Timer', icon: 'timer', nav: { order: 40 }, permissions, frontend: 'index.html' };
  return Buffer.from(zipSync({ 'module.json': strToU8(JSON.stringify(manifest)), 'index.html': strToU8('<!doctype html><p>Timer</p>') }));
}

async function signIn(p: Page) {
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByTestId('app-topbar')).toBeVisible();
}

test.beforeAll(async ({ request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  // A run that stopped half way leaves nothing behind for the next one.
  const token = (await (await request.post('/api/v1/auth/login', { headers: CSRF, data: { username: admin.username, password: admin.password } })).json()).token;
  await request.delete(`/api/v1/admin/modules/${ID}`, { headers: { ...CSRF, Authorization: `Bearer ${token}` } });
});

test('install in the interface: rights with the warning, then shared with all – the pill shows it', async ({ page: p }) => {
  const errors: string[] = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await signIn(p);
  await p.goto('/#/admin/module');
  await expect(p.getByRole('tab', { name: 'Module', selected: true })).toBeVisible();
  await expect(p.getByText('Noch keine Module installiert.')).toBeVisible();
  await p.getByTestId('module-upload').setInputFiles({ name: 'timer.zip', mimeType: 'application/zip', buffer: zip('0.3.0', ['notify', 'notes:read']) });
  const dlg = p.getByRole('dialog');
  await expect(dlg.getByText('„Fokus-Timer“ installieren?')).toBeVisible();
  await expect(dlg.getByText('Benachrichtigungen senden')).toBeVisible();
  await expect(dlg.getByText(/Kann gelesene Inhalte trotz Abschottung/)).toBeVisible();
  await expect(dlg.getByRole('radio', { name: 'Niemand (später freigeben)' })).toHaveAttribute('aria-checked', 'true');
  await dlg.getByRole('radio', { name: 'Alle' }).click();
  await dlg.getByRole('button', { name: 'Installieren' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(p).toHaveURL(new RegExp(`#/admin/module/${ID}$`));
  const item = p.locator(`.am-li[data-module-id="${ID}"]`);
  await expect(item.locator('.am-tag')).toHaveText('an');
  await expect(p.locator(`[data-module="${ID}"]`)).toBeVisible();
  const detail = p.getByTestId('module-detail');
  await expect(detail.getByRole('switch', { name: 'Eingeschaltet' })).toBeChecked();
  expect(errors).toEqual([]);
});

test('an update with more rights stays off until confirmed; access by group; uninstall', async ({ page: p }) => {
  await signIn(p);
  const group = (await (await p.request.post('/api/v1/admin/groups', { headers: CSRF, data: { name: 'Modul-Familie' } })).json()).group;
  await p.goto(`/#/admin/module/${ID}`);
  const detail = p.getByTestId('module-detail');
  await expect(detail).toBeVisible();
  await p.getByTestId('module-upload').setInputFiles({ name: 'timer.zip', mimeType: 'application/zip', buffer: zip('0.3.1', ['notify', 'notes:read', 'vaults:read']) });
  const dlg = p.getByRole('dialog');
  await expect(dlg.getByText('Fokus-Timer 0.3.0 → 0.3.1')).toBeVisible();
  await expect(dlg.locator('.am-perm.is-add')).toHaveText(/Vaults auflisten/);
  await dlg.getByRole('button', { name: 'Später' }).click();
  await expect(p.locator(`.am-li[data-module-id="${ID}"] .am-tag`)).toHaveText('Rechte');
  await expect(detail.getByRole('switch', { name: 'Eingeschaltet' })).toBeDisabled();
  await expect(p.locator(`[data-module="${ID}"]`)).toHaveCount(0);
  await detail.getByRole('button', { name: 'Rechte prüfen' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Bestätigen und einschalten' }).click();
  await expect(p.locator(`.am-li[data-module-id="${ID}"] .am-tag`)).toHaveText('an');
  // By group: the chips; the admin is no member – the pill entry goes.
  await detail.getByRole('radio', { name: 'Gruppen' }).click();
  await detail.getByRole('button', { name: 'Modul-Familie' }).click();
  await expect(detail.getByRole('button', { name: 'Modul-Familie' })).toHaveAttribute('aria-pressed', 'true');
  const mod = (await (await p.request.get('/api/v1/admin/modules')).json()).modules.find((m: { id: string }) => m.id === ID);
  expect(mod).toMatchObject({ access: 'groups', groupIds: [group.id], granted: ['notes:read', 'notify', 'vaults:read'] });
  await expect(p.locator(`[data-module="${ID}"]`)).toHaveCount(0);
  // Uninstall asks first.
  await detail.getByRole('button', { name: 'Deinstallieren' }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Deinstallieren' }).click();
  await expect(p.locator(`.am-li[data-module-id="${ID}"]`)).toHaveCount(0);
  expect((await (await p.request.get('/api/v1/admin/modules')).json()).modules.some((m: { id: string }) => m.id === ID)).toBe(false);
  await p.request.delete(`/api/v1/admin/groups/${group.id}`, { headers: CSRF });
});

test('a new module closed with Esc stays off; "Rechte prüfen" asks who sees it; "Abbrechen" removes it; an unknown address is put right', async ({ page: p }) => {
  await signIn(p);
  await p.goto('/#/admin/module/gibt-es-nicht');
  await expect(p).toHaveURL(/#\/admin\/module$/);
  await p.getByTestId('module-upload').setInputFiles({ name: 'timer.zip', mimeType: 'application/zip', buffer: zip('0.1.0', ['notify']) });
  await expect(p.getByRole('dialog')).toBeVisible();
  await p.keyboard.press('Escape');
  await expect(p.getByRole('dialog')).toHaveCount(0);
  await expect(p.locator(`.am-li[data-module-id="${ID}"] .am-tag`)).toHaveText('Rechte');
  await p.getByTestId('module-detail').getByRole('button', { name: 'Rechte prüfen' }).click();
  const dlg = p.getByRole('dialog');
  await expect(dlg.getByText('Wer sieht es danach')).toBeVisible();
  await expect(dlg.getByRole('button', { name: 'Nur bestätigen' })).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Später' }).click();
  // A fresh upload of a new module: "Abbrechen" takes it away again.
  await p.request.delete(`/api/v1/admin/modules/${ID}`, { headers: CSRF });
  await p.reload();
  await p.getByTestId('module-upload').setInputFiles({ name: 'timer.zip', mimeType: 'application/zip', buffer: zip('0.1.0', ['notify']) });
  await p.getByRole('dialog').getByRole('button', { name: 'Abbrechen' }).click();
  await expect(p.getByRole('dialog')).toHaveCount(0);
  await expect(p.locator(`.am-li[data-module-id="${ID}"]`)).toHaveCount(0);
  expect((await (await p.request.get('/api/v1/admin/modules')).json()).modules.some((m: { id: string }) => m.id === ID)).toBe(false);
});

const LOOKS: [string, 'light' | 'dark', number, number][] = [
  ['space', 'dark', 1360, 900],
  ['leaf', 'light', 1360, 900],
  ['aero', 'light', 1360, 900],
  ['aero', 'dark', 1360, 900],
  ['space', 'light', 375, 812],
];

for (const [theme, scheme, width, height] of LOOKS) {
  test(`looks: ${theme} ${scheme} at ${width} px – no sideways scrolling`, async ({ browser }) => {
    const p = await (await browser.newContext({ viewport: { width, height } })).newPage();
    await signIn(p);
    const before = (await (await p.request.get('/api/v1/auth/me/settings')).json()).settings.appearance;
    try {
      await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: { appTheme: theme, theme: scheme } } });
      await p.request.post('/api/v1/admin/modules', { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: zip('1.0.0', ['vaults:read', 'notes:recent', 'notes:read']) });
      await p.request.patch(`/api/v1/admin/modules/${ID}`, { headers: CSRF, data: { confirm: true, revision: await revisionOf(p.request), enabled: true, access: 'all' } });
      await p.goto(`/#/admin/module/${ID}`);
      // A full load: the new theme and the module list (with the new module in the pill) come with it.
      await p.reload();
      await expect(p.getByTestId('module-detail')).toBeVisible();
      await expect(p.locator('html')).toHaveAttribute('data-app-theme', theme);
      if (width > 700) await expect(p.locator(`[data-module="${ID}"]`)).toBeVisible();
      await p.waitForTimeout(400);
      expect(await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      fs.mkdirSync(SHOTS, { recursive: true });
      await p.screenshot({ path: `${SHOTS}/module-admin-${theme}-${scheme}-${width}.png` });
    } finally {
      await p.request.delete(`/api/v1/admin/modules/${ID}`, { headers: CSRF });
      await p.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { appearance: before } });
      await p.context().close();
    }
  });
}
