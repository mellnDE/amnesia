import path from 'node:path';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { apiOf, setup, type Ctx } from './chat-2220';

/**
 * 2.25, E7 – Administration › Protokoll (preview 2.25 section 8, variant A): sub tabs "Ereignisse" (filters, search,
 * details to unfold, empty state with "Filter zurücksetzen", CSV) and "Geplante Aufgaben" (every user's tasks, pause by
 * the admin – the owner sees "vom Admin pausiert" and cannot switch it on –, resume, history, stop with the dialog).
 * `SHOTS=1` writes the screenshots of the visual check (light, dark, 375 px) to docs/plans/2026-11-07-pruefung/screens/e7-*.png.
 */

test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = !!process.env.SHOTS;
const SHOT_DIR = path.join(process.cwd(), 'docs/plans/2026-11-07-pruefung/screens');
/** A test user of this spec only (test values for the local E2E server). */
const owner = { username: 'e7-lena', password: 'e7-lena-test-pass', displayName: 'Lena Berg' };

let ctx: Ctx;
let ownerPage: Page;
let ownerTask = '';
let adminTask = '';
let ownerId = '';

async function signIn(browser: Browser, user: { username: string; password: string }, o: { width?: number; dark?: boolean } = {}) {
  const c = await browser.newContext({ viewport: { width: o.width ?? 1280, height: 860 }, locale: 'de-DE', colorScheme: o.dark ? 'dark' : 'light' });
  const p = await c.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(user.username);
  await p.getByLabel('Passwort').fill(user.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const trigger = { kind: 'time', repeat: 'interval', everyMinutes: 60 };

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'E7 Mock');
  const api = apiOf(ctx.page);
  await api.put('/admin/ai/settings', { enabled: true, automation: { schedules: true } });
  // The owner: a user with AI rights and a task of her own.
  const existing = ((await api.get('/admin/users')).users as { id: string; username: string }[]).find((u) => u.username === owner.username);
  if (existing) await api.del(`/admin/users/${existing.id}`);
  ownerId = (await api.post('/admin/users', { ...owner, capabilities: ['ai.use', 'vault.create'] })).user.id;
  ownerPage = await signIn(browser, owner);
  const own = await ownerPage.request.post('/api/v1/ai/schedules', { headers: CSRF, data: { name: 'Inbox sortieren', prompt: 'Sortiere die Inbox', trigger } });
  const ownBody = await own.json();
  if (!ownBody.schedule) throw new Error(`owner task: ${own.status()} ${JSON.stringify(ownBody)}`);
  ownerTask = ownBody.schedule.id;
  adminTask = (await api.post('/ai/schedules', { name: 'Wochenrückblick E7', prompt: 'langsam: fasse die Woche zusammen', trigger })).schedule.id;
  // A failed sign-in (wrong password of the test user) for the area "Anmeldung & Sitzungen".
  await request.post('/api/v1/auth/login', { headers: CSRF, data: { username: owner.username, password: 'falsch-falsch' } });
});

test.afterAll(async () => {
  const api = apiOf(ctx.page);
  for (const id of [ownerTask, adminTask]) if (id) await api.del(`/ai/schedules/${id}`);
  if (ownerId) await api.del(`/admin/users/${ownerId}`);
  await api.del(`/admin/ai/connections/${ctx.connection}`);
  await ownerPage?.context().close();
});

test('Ereignisse: filter, details, search with empty state, CSV', async () => {
  const p = ctx.page;
  await p.goto('/#/admin/protokoll');
  await expect(p.getByRole('tab', { name: 'Ereignisse' })).toHaveAttribute('aria-selected', 'true');
  await expect(p.locator('.pl-row').first()).toBeVisible();
  await p.getByLabel('Bereich').selectOption({ label: 'Anmeldung & Sitzungen' });
  const failed = p.locator('.pl-row', { hasText: 'Anmeldung fehlgeschlagen' }).first();
  await expect(failed).toBeVisible();
  await expect(failed.locator('.pl-area')).toHaveText('Anmeldung');
  await expect(failed).toContainText(`@${owner.username}`);
  await failed.getByRole('button', { name: 'Details aufklappen' }).click();
  await expect(p.locator('.pl-det').first()).toContainText('login.failed');
  // Search on the server; nothing found → empty state, "Filter zurücksetzen" brings the list back.
  await p.getByLabel('Protokoll durchsuchen').fill('gibt-es-nicht-e7');
  await expect(p.getByText('Keine Einträge für diese Filter.')).toBeVisible();
  await expect(p.locator('.empty-state-hint')).toContainText('Anmeldung & Sitzungen');
  await p.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(p.locator('.pl-row').first()).toBeVisible();
  await expect(p.getByLabel('Bereich')).toHaveValue('');
  // CSV of the filters.
  const [download] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Als CSV exportieren' }).click()]);
  expect(download.suggestedFilename()).toMatch(/^protokoll-\d{4}-\d{2}-\d{2}\.csv$/);
  // R3-U08: nested values (the scope of a task) as an indented key/value list, no JSON text.
  const created = p.locator('.pl-row', { hasText: 'Geplante Aufgabe angelegt' }).first();
  await created.getByRole('button', { name: 'Details aufklappen' }).click();
  const det = p.locator('.pl-det', { hasText: 'ai.schedule.create' }).first();
  await expect(det.locator('.pl-det-sub').first()).toContainText('kind');
  await expect(det).not.toContainText('{"');
  await created.getByRole('button', { name: 'Details zuklappen' }).click();
});

test('Geplante Aufgaben: overview, pause (owner cannot switch it on), history, resume', async () => {
  const p = ctx.page;
  await p.goto('/#/admin/protokoll/aufgaben');
  await expect(p.getByRole('tab', { name: /Geplante Aufgaben/ })).toHaveAttribute('aria-selected', 'true');
  const row = p.locator(`tr[data-task="${ownerTask}"]`);
  await expect(row).toContainText('Inbox sortieren');
  await expect(row).toContainText(owner.displayName);
  await expect(row.locator('.at-st')).toHaveText('Aktiv');
  await expect(p.locator('.at-table')).not.toContainText('Sortiere die Inbox');
  await row.getByRole('button', { name: '„Inbox sortieren“ pausieren' }).click();
  await expect(row.locator('.at-st')).toContainText('vom Admin pausiert');
  // The owner sees it and cannot switch it on.
  await ownerPage.goto('/#/ai/aufgaben');
  const task = ownerPage.locator(`[data-task="${ownerTask}"]`);
  await expect(task).toContainText('vom Admin pausiert');
  await expect(task.getByRole('switch')).toBeDisabled();
  const patch = await ownerPage.request.patch(`/api/v1/ai/schedules/${ownerTask}`, { headers: CSRF, data: { enabled: true } });
  expect(patch.status()).toBe(403);
  // History: no chat of the owner for the admin.
  await row.getByRole('button', { name: 'Verlauf von „Inbox sortieren“' }).click();
  await expect(p.locator('.pl-runs')).toContainText('Ergebnisse und Chat sieht nur Lena Berg.');
  // Filter "Pausiert" and search.
  await p.getByRole('radio', { name: /Pausiert/ }).click();
  await expect(p.locator(`tr[data-task="${adminTask}"]`)).toHaveCount(0);
  await expect(row).toBeVisible();
  await p.getByRole('radio', { name: /Alle/ }).click();
  await p.getByLabel('Aufgaben durchsuchen').fill('Wochenrückblick');
  await expect(row).toHaveCount(0);
  await p.getByLabel('Aufgaben durchsuchen').fill('');
  await row.getByRole('button', { name: '„Inbox sortieren“ fortsetzen' }).click();
  await expect(row.locator('.at-st')).toHaveText('Aktiv');
  // The events list has both steps.
  await p.getByRole('tab', { name: 'Ereignisse' }).click();
  await expect(p.locator('.pl-row', { hasText: 'Aufgabe vom Admin pausiert' }).first()).toBeVisible();
  await expect(p.locator('.pl-row', { hasText: 'Aufgabe vom Admin fortgesetzt' }).first()).toBeVisible();
});

test('stop a run going on with the dialog', async () => {
  const p = ctx.page;
  const api = apiOf(p);
  await p.goto('/#/admin/protokoll/aufgaben');
  void api.post(`/ai/schedules/${adminTask}/run`);
  const row = p.locator(`tr[data-task="${adminTask}"]`);
  await expect(async () => {
    await p.getByRole('tab', { name: 'Ereignisse' }).click();
    await p.getByRole('tab', { name: /Geplante Aufgaben/ }).click();
    await expect(row.locator('.at-st')).toContainText('läuft', { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await row.getByRole('button', { name: 'Lauf von „Wochenrückblick E7“ stoppen' }).click();
  const dialog = p.getByRole('dialog', { name: 'Lauf stoppen?' });
  await expect(dialog.getByRole('checkbox', { name: 'Aufgabe danach pausieren' })).toBeChecked();
  if (SHOTS) await p.screenshot({ path: path.join(SHOT_DIR, 'e7-stoppen-hell.png') });
  await dialog.getByRole('button', { name: 'Stoppen' }).click();
  await expect(row.locator('.at-st')).toContainText('vom Admin pausiert');
  await row.getByRole('button', { name: 'Verlauf von „Wochenrückblick E7“' }).click();
  await expect(p.locator('.pl-runs').first()).toContainText('vom Admin gestoppt');
  await expect(p.locator('.pl-runs').first()).toContainText('Chat öffnen');
});

test('Ask AI › Geplante Aufgaben: box "Übersicht im Protokoll" leads there', async () => {
  const p = ctx.page;
  await p.goto('/#/admin/ki/aufgaben');
  const box = p.locator('.pl-moved');
  await expect(box).toContainText('Alle Aufgaben aller Benutzer');
  await box.getByRole('button', { name: 'Übersicht im Protokoll' }).click();
  await expect(p).toHaveURL(/#\/admin\/protokoll\/aufgaben$/);
  await expect(p.getByRole('tab', { name: /Geplante Aufgaben/ })).toHaveAttribute('aria-selected', 'true');
});

test('375 px: rows become cards', async ({ browser }) => {
  const p = await signIn(browser, seed.admin, { width: 375 });
  await p.goto('/#/admin/protokoll');
  const row = p.locator('.pl-row').first();
  await expect(row).toBeVisible();
  expect(await row.evaluate((el) => getComputedStyle(el).display)).toBe('grid');
  expect(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await p.context().close();
});

test('screenshots (SHOTS=1)', async ({ browser }) => {
  test.skip(!SHOTS, 'only with SHOTS=1');
  for (const [suffix, o] of [
    ['hell', {}],
    ['dunkel', { dark: true }],
    ['375', { width: 375 }],
  ] as const) {
    const p = await signIn(browser, seed.admin, o);
    await p.goto('/#/admin/protokoll');
    await expect(p.locator('.pl-row').first()).toBeVisible();
    await p.locator('.pl-row', { hasText: 'Aufgabe vom Admin pausiert' }).first().click();
    await p.screenshot({ path: path.join(SHOT_DIR, `e7-ereignisse-${suffix}.png`), fullPage: true });
    await p.getByLabel('Protokoll durchsuchen').fill('gibt-es-nicht-e7');
    await expect(p.getByText('Keine Einträge für diese Filter.')).toBeVisible();
    await p.screenshot({ path: path.join(SHOT_DIR, `e7-leer-${suffix}.png`) });
    await p.goto('/#/admin/protokoll/aufgaben');
    await expect(p.locator(`tr[data-task="${ownerTask}"]`)).toBeVisible();
    await p.getByRole('button', { name: 'Verlauf von „Wochenrückblick E7“' }).click();
    await expect(p.locator('.pl-run').first()).toBeVisible();
    await p.screenshot({ path: path.join(SHOT_DIR, `e7-aufgaben-${suffix}.png`), fullPage: true });
    await p.goto('/#/admin/ki/aufgaben');
    await expect(p.locator('.pl-moved .hint')).toBeVisible();
    await p.screenshot({ path: path.join(SHOT_DIR, `e7-ki-aufgaben-${suffix}.png`) });
    await p.context().close();
  }
});
