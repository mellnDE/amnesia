import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25, Paket A – groups with rights (preview variant A): Admin › Gruppen with the tabs Mitglieder / Rechte / KI /
 * Vaults and the star of the default group, Admin › Server with the default group instead of "Standardrechte", an
 * invited user lands in the default group, a group takes a tool family away (also on the server), and the user dialog
 * shows the groups as chips and where each right comes from. `SHOTS=1` also writes the screenshots of the visual check
 * (light, dark, 375 px) to docs/plans/2026-11-07-pruefung/screens/a-*.png.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = !!process.env.SHOTS;
const SHOT_DIR = path.join(process.cwd(), 'docs/plans/2026-11-07-pruefung/screens');
/** A test user of this spec only (test values for the local E2E server). */
const guest = { username: 'a2250-gast', password: 'a2250-gast-test-pass' };
const GROUP = 'Familie 2250';

let page: Page;
let groupId = '';
let guestId = '';
let invitesBefore = false;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown = {}) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

type Opts = { width?: number; height?: number; dark?: boolean };
async function login(browser: Browser, o: Opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: o.width ?? 1280, height: o.height ?? 860 }, locale: 'de-DE', colorScheme: o.dark ? 'dark' : 'light' });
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

async function openGroups(p: Page, name: string) {
  await p.goto('/#/admin');
  await p.getByRole('tab', { name: 'Gruppen' }).click();
  await p.locator('.group-item', { hasText: name }).click();
  await expect(p.locator('.groups-detail h3', { hasText: name })).toBeVisible();
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  invitesBefore = (await api.get('/admin/settings')).settings.invitesEnabled;
});

test.afterAll(async () => {
  if (groupId) await api.del(`/admin/groups/${groupId}`);
  if (guestId) await api.del(`/admin/users/${guestId}`);
  await api.put('/admin/settings', { invitesEnabled: invitesBefore });
});

test('Admin › Gruppen: create a group, give it a right and take a tool away (tabs Rechte and KI)', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Gruppen' }).click();
  // The default group carries the star, the list the member counts.
  await expect(page.locator('.group-item', { hasText: 'Standard' }).locator('.grp-default')).toBeVisible();
  await expect(page.getByText('Neue Benutzer kommen in die Standardgruppe.')).toBeVisible();
  await page.getByRole('button', { name: 'Gruppe erstellen' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill(GROUP);
  await page.getByRole('dialog').getByRole('button', { name: 'Erstellen' }).click();
  await expect(page.locator('.groups-detail h3', { hasText: GROUP })).toBeVisible();
  groupId = ((await api.get('/admin/groups')).groups as { id: string; name: string }[]).find((g) => g.name === GROUP)!.id;

  await page.getByRole('tab', { name: 'Rechte' }).click();
  await expect(page.getByText('Mehrere Gruppen:')).toBeVisible();
  // Admin-only rights are not offered for groups.
  await expect(page.getByRole('switch', { name: 'Benutzer verwalten' })).toHaveCount(0);
  await page.getByRole('switch', { name: 'Ask AI verwenden' }).click({ force: true });
  await expect.poll(async () => (await api.get(`/admin/groups/${groupId}/policy`)).policy.capabilities).toContain('ai.use');

  await page.getByRole('tab', { name: 'KI' }).click();
  await page.getByRole('radio', { name: 'Nur ausgewählte' }).click();
  await expect.poll(async () => (await api.get(`/admin/groups/${groupId}/policy`)).policy.aiTools?.length).toBe(11);
  await page.locator('[data-family="code"]').getByRole('switch').click({ force: true });
  await expect.poll(async () => (await api.get(`/admin/groups/${groupId}/policy`)).policy.aiTools).not.toContain('code');
  await page.getByLabel('Datei-Kontingent in MB').fill('2048');
  await page.getByLabel('Datei-Kontingent in MB').press('Enter');
  await expect.poll(async () => (await api.get(`/admin/groups/${groupId}/policy`)).policy.aiQuotaMb).toBe(2048);
});

test('an invited user lands in the default group; a group takes "Code" away on the server too', async ({ browser }) => {
  await api.put('/admin/settings', { invitesEnabled: true });
  const invite = (await api.post('/admin/invites', { label: 'A 2250' })).invite;
  const ctx = await browser.newContext();
  const r = await ctx.request.post(`/api/v1/invites/${invite.token}/accept`, { headers: CSRF, data: guest });
  expect(r.status()).toBe(200);
  guestId = (await r.json()).user.id;
  const settings = (await api.get('/admin/settings')).settings;
  const std = ((await api.get('/admin/groups')).groups as { id: string; members: { id: string }[] }[]).find((g) => g.id === settings.defaultGroupId)!;
  expect(std.members.map((m) => m.id)).toContain(guestId);
  // Into the new group: Ask AI through it, without "Code". „Standard“ allows all tools ("Alle erlaubten": the most
  // generous counts), so the guest leaves it first.
  expect((await api.put(`/admin/groups/${groupId}/members/${guestId}`)).status()).toBe(200);
  expect((await api.del(`/admin/groups/${settings.defaultGroupId}/members/${guestId}`)).status()).toBe(200);
  const cfg = await (await ctx.request.get('/api/v1/ai/config')).json();
  expect(cfg.blockedTools).toEqual(['code']);
  expect(cfg.tools.code).toBe(false);
  await ctx.close();
});

test('the user dialog shows the groups as chips and where each right comes from', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Benutzer' }).click();
  await page.locator('tr.clickable-row', { hasText: guest.username }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.ud-chip', { hasText: GROUP })).toBeVisible();
  await expect(dialog.locator('.ud-chip')).toHaveCount(1);
  const ai = dialog.locator('.setting-item', { hasText: 'Ask AI verwenden' });
  await expect(ai.locator('.eff-src.is-on')).toContainText(`wirksam über „${GROUP}“`);
  await expect(ai.getByRole('switch')).not.toBeChecked();
  await expect(dialog.locator('.setting-item', { hasText: 'Benutzer verwalten' }).locator('.eff-src').first()).toHaveText('nicht vergeben');
  await expect(dialog.getByText('2.048 MB über „Familie 2250“', { exact: false })).toBeVisible();
  await expect(dialog.locator('.eff-ai-row', { hasText: 'Werkzeuge' })).toContainText('alle außer Code');
  // Back into „Standard“ with "+ Gruppe …": its "Alle erlaubten" gives every tool again.
  await dialog.getByLabel('Zu Gruppe hinzufügen').selectOption({ label: 'Standard' });
  await expect(dialog.locator('.ud-chip', { hasText: 'Standard' })).toBeVisible();
  await expect(dialog.locator('.eff-ai-row', { hasText: 'Werkzeuge' })).toContainText('alle, die der Admin erlaubt');
  // Out of the group from the chip: the right goes at once – Ask AI now comes from „Standard“ (fresh server, 2.25).
  await dialog.getByRole('button', { name: `Aus „${GROUP}“ entfernen` }).click();
  await expect(ai.locator('.eff-src.is-on')).toContainText('wirksam über „Standard“');
  await expect(ai.locator('.eff-src')).not.toContainText(GROUP);
  await api.put(`/admin/groups/${groupId}/members/${guestId}`);
  await page.keyboard.press('Escape');
});

test('Admin › Server: the default group instead of "Standardrechte", with a link to the group', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Server' }).click();
  await expect(page.getByText('Standardrechte für neue Benutzer')).toHaveCount(0);
  const select = page.getByLabel('Standardgruppe für neue Benutzer');
  await expect(select).toBeVisible();
  await page.getByRole('button', { name: 'Gruppen › Standard' }).click();
  await expect(page.getByRole('tab', { name: 'Gruppen' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.groups-detail h3', { hasText: 'Standard' })).toBeVisible();
  await expect(page.locator('.groups-detail .badge', { hasText: 'Standardgruppe' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Löschen' })).toBeDisabled();
});

test('screenshots light, dark, 375 px (SHOTS=1)', async ({ browser }) => {
  test.skip(!SHOTS, 'only for the visual check');
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const [suffix, o] of [
    ['hell', {}],
    ['dunkel', { dark: true }],
    ['375', { width: 375, height: 812 }],
  ] as [string, Opts][]) {
    const p = await login(browser, o);
    const shot = (name: string) => p.screenshot({ path: path.join(SHOT_DIR, `a-${name}-${suffix}.png`), fullPage: true });
    await openGroups(p, GROUP);
    await expect(p.locator('.groups-detail .list-item').first()).toBeVisible();
    await shot('gruppen-mitglieder');
    await p.getByRole('tab', { name: 'Rechte' }).click();
    await expect(p.getByRole('switch', { name: 'Ask AI verwenden' })).toBeVisible();
    await shot('gruppen-rechte');
    await p.getByRole('tab', { name: 'KI' }).click();
    await expect(p.locator('[data-family="code"]')).toBeVisible();
    await shot('gruppen-ki');
    await p.locator('.group-item', { hasText: 'Standard' }).first().click();
    await p.getByRole('tab', { name: 'Rechte' }).click();
    await expect(p.getByRole('switch', { name: 'Vaults erstellen' })).toBeChecked();
    await shot('gruppen-standard');
    await p.getByRole('tab', { name: 'Server' }).click();
    await p.getByLabel('Standardgruppe für neue Benutzer').scrollIntoViewIfNeeded();
    await shot('server');
    await p.getByRole('tab', { name: 'Benutzer' }).click();
    await p.locator('tr.clickable-row', { hasText: guest.username }).click();
    await expect(p.getByRole('dialog').locator('.ud-chip').first()).toBeVisible();
    await p.getByRole('dialog').locator('.eff-ai').scrollIntoViewIfNeeded();
    await shot('nutzer-dialog');
    await p.keyboard.press('Escape');
    await p.context().close();
  }
});
