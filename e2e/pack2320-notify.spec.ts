import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.32 Paket E: notifications – the bell with its count and list, popups at the top right (live over /events), a
 * click leads to the target, "Alle gelesen", deleting, the settings page (popups off: the bell still counts).
 * Trigger: an admin adds the user to a vault ("vault.member", no AI needed).
 */

const admin = seed.admin;
const user = { username: 'notify2320', password: 'notify2320-passwort', displayName: 'Nora 2320' };
test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
let actx: BrowserContext;
let uctx: BrowserContext;
let a: Page;
let u: Page;
let userId = '';
const vaults: string[] = [];

async function login(p: Page, name: string, password: string) {
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(name);
  await p.getByLabel('Passwort').fill(password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
}

/** The admin makes a vault and adds the user (the notice goes out). */
async function addToNewVault(name: string): Promise<string> {
  const id = (await (await a.request.post('/api/v1/vaults', { headers: CSRF, data: { name } })).json()).vault.id;
  vaults.push(id);
  expect((await a.request.put(`/api/v1/vaults/${id}/members/${userId}`, { headers: CSRF, data: { role: 'editor' } })).ok()).toBe(true);
  return id;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  actx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  a = await actx.newPage();
  await login(a, admin.username, admin.password);
  await a.request.post('/api/v1/admin/users', { headers: CSRF, data: user });
  userId = ((await (await a.request.get('/api/v1/admin/users')).json()).users as { id: string; username: string }[]).find((x) => x.username === user.username)!.id;
  uctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  u = await uctx.newPage();
  u.on('pageerror', (e) => {
    throw e;
  });
  await login(u, user.username, user.password);
});

test.afterAll(async () => {
  for (const id of vaults) await a.request.delete(`/api/v1/vaults/${id}`, { headers: CSRF });
  if (userId) await a.request.delete(`/api/v1/admin/users/${userId}`, { headers: CSRF });
  await uctx?.close();
  await actx?.close();
});

const bell = () => u.locator('.topbar .notify-bell > button');

test('a new notice counts at the bell (its popup is off by default), the list leads to its target', async () => {
  await expect(bell()).toBeVisible();
  await expect(bell().locator('.tb-count')).toHaveCount(0);
  const id = await addToNewVault('Glocke 2320');
  const pop = u.locator('.notify-popup', { hasText: 'zum Vault „Glocke 2320“ hinzugefügt' });
  // "Zu einem Vault hinzugefügt" has no popup by default – the bell counts all the same.
  await expect(bell().locator('.tb-count')).toHaveText('1');
  await expect(pop).toHaveCount(0);
  // The list: the entry, unread (bold), with its body.
  await bell().click();
  const panel = u.locator('.notify-panel');
  const row = panel.locator('.notify-row', { hasText: 'Glocke 2320' });
  await expect(row).toHaveClass(/unread/);
  await expect(row.locator('.notify-body')).toHaveText('Rolle: Bearbeiten');
  await expect(row.locator('.notify-title')).toContainText(admin.username);
  // A click leads to the vault and marks it read.
  await row.locator('.notify-row-main').click();
  await expect(u).toHaveURL(new RegExp(`#/vault/${id}`));
  await expect.poll(async () => (await (await u.request.get('/api/v1/notifications')).json()).unread).toBe(0);
  // The bell sits in the vault's tab bar too, without a count now.
  await expect(u.locator('.tabbar-bell > button')).toBeVisible();
  await expect(u.locator('.tabbar-bell .tb-count')).toHaveCount(0);
});

test('with the popup of the kind on: it pops up, hovering holds the bar, the close button closes it', async () => {
  await u.goto('/#/');
  await expect(u.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await u.request.patch('/api/v1/auth/me/settings', { headers: CSRF, data: { notifications: { duration: 15, kinds: { 'vault.member': { list: true, popup: true } } } } });
  await u.reload();
  await expect(u.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await addToNewVault('Popup 2320');
  const pop = u.locator('.notify-popup', { hasText: 'Popup 2320' });
  await expect(pop).toBeVisible();
  // Top right: its right edge near the window's.
  const box = (await pop.boundingBox())!;
  expect(1300 - (box.x + box.width)).toBeLessThan(24);
  expect(box.y).toBeLessThan(120);
  await pop.hover();
  if (process.env.SCREENS) {
    await u.locator('.notify-popups').screenshot({ path: 'docs/plans/2026-11-26-2.32/screens/notify-popup.png' });
  }
  expect(await pop.locator('.notify-popup-bar').evaluate((el) => getComputedStyle(el).animationPlayState)).toBe('paused');
  await pop.getByRole('button', { name: 'Meldung schließen' }).click();
  await expect(pop).toHaveCount(0);
  await expect(bell().locator('.tb-count')).toHaveText('1');
});

test('"Alle gelesen" and deleting in the list; popups off in the settings: none, the bell still counts', async () => {
  await bell().click();
  const panel = u.locator('.notify-panel');
  await panel.getByRole('button', { name: 'Alle gelesen' }).click();
  await expect(bell().locator('.tb-count')).toHaveCount(0);
  await expect(panel.locator('.notify-row.unread')).toHaveCount(0);
  if (process.env.SCREENS) await u.screenshot({ path: 'docs/plans/2026-11-26-2.32/screens/notify-list.png', clip: { x: 700, y: 0, width: 600, height: 420 } });
  const row = panel.locator('.notify-row', { hasText: 'Popup 2320' });
  await row.hover();
  await row.getByRole('button', { name: 'Entfernen' }).click();
  await expect(row).toHaveCount(0);
  // The gear in the list opens the settings page.
  await panel.getByRole('button', { name: 'Einstellungen für Benachrichtigungen' }).click();
  const dialog = u.locator('.modal', { hasText: 'Arten' });
  await expect(dialog.getByRole('heading', { name: 'Benachrichtigungen' })).toBeVisible();
  if (process.env.SCREENS) await dialog.screenshot({ path: 'docs/plans/2026-11-26-2.32/screens/notify-settings.png' });
  await dialog.getByRole('radiogroup', { name: 'Popups' }).getByRole('radio', { name: 'Aus' }).click();
  await expect.poll(async () => (await (await u.request.get('/api/v1/auth/me/settings')).json()).settings.notifications.popups).toBe('off');
  // The "Probe" button still shows one (it is the preview of the look).
  await u.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await addToNewVault('Leise 2320');
  await expect(bell().locator('.tb-count')).toHaveText('1');
  await u.waitForTimeout(500);
  await expect(u.locator('.notify-popup')).toHaveCount(0);
});

test('another user does not see these notices', async () => {
  await a.goto('/#/');
  await expect(a.locator('.topbar .notify-bell > button')).toBeVisible();
  await a.locator('.topbar .notify-bell > button').click();
  await expect(a.locator('.notify-panel .notify-row', { hasText: '2320' })).toHaveCount(0);
});
