import path from 'node:path';
import { openAppSettings } from './open-settings';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.1 (Überarbeitung): one save model (text fields on blur with "Gespeichert", switches at once, "Fertig"),
 * "Änderungen verwerfen?" for forms with "Speichern", Ask AI's sub-pages in the settings, the segmented colour
 * scheme, temporary chats leaving the sidebar (B-10) and the sheets of the live mode as dialogs with "Stoppen".
 * The live test uses Chrome's fake microphone and the fake speech server of AI_MOCK like pack2180-live.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve('e2e/fixtures/live-frage.wav')}`, '--autoplay-policy=no-user-gesture-required'],
  },
});

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE', permissions: ['microphone', 'camera'] });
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

let vault = '';
let conn = '';
let before = new Set<string>();
let defaultModelBefore: string | null = null;
let showNameBefore = false;

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const base = new URL('/api/v1/_test', page.url()).href;
  // Same live setup as pack2180-live (which runs right before this spec in the full suite).
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, voice: { enabled: true, sttEngine: 'server', ttsEngine: 'server', tone: 'neutral', url: `${base}/voice/v1`, sttModel: 'mock-stt', ttsModel: 'mock-tts', voices: '', fillers: true, backchannels: true, prosody: true } });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock 2181', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  const me = await api.get('/auth/me/settings');
  defaultModelBefore = me.settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models.find((m) => m.modelId === 'mock-model')!.id, liveCaptions: true } });
  showNameBefore = !!(await api.get('/admin/settings')).settings.showNameOnLogin;
  vault = (await api.post('/vaults', { name: 'Paket 2181' })).vault.id;
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  for (const c of (await api.get('/ai/chats')).chats as { id: string }[]) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore }, appearance: { theme: 'system' } });
  await api.del(`/admin/ai/connections/${conn}`);
  await api.put('/admin/settings', { showNameOnLogin: showNameBefore });
  for (const i of ((await api.get('/admin/invites')).invites ?? []) as { id: string; label: string }[]) if (i.label === 'E2E 2181') await api.del(`/admin/invites/${i.id}`);
  await api.post('/_test/voice/next', { texts: [], reset: true });
});

test('vault settings: the name saves on leaving the field, "Gespeichert", kept after reloading; "Fertig" closes', async () => {
  await page.goto(`/#/vault/${vault}`);
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vault-Einstellungen – Paket 2181' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.settings-nav').getByRole('button', { name: 'Allgemein' })).toHaveAttribute('aria-current', 'page');
  const name = dialog.getByLabel('Name', { exact: true });
  await expect(name).toHaveValue('Paket 2181');
  await name.fill('Paket 2181 neu');
  // Nothing is saved while typing; leaving the field saves once.
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/v1/vaults/${vault}`) && r.request().method() === 'PATCH');
  await name.press('Tab');
  expect((await saved).status()).toBe(200);
  await expect(dialog.getByRole('status').filter({ hasText: 'Gespeichert' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Vault-Einstellungen – Paket 2181 neu' })).toBeVisible();
  expect(((await api.get('/vaults')).vaults as { id: string; name: string }[]).find((v) => v.id === vault)?.name).toBe('Paket 2181 neu');
  // The footer: "Fertig" closes without asking (nothing unsaved).
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /Vault-Einstellungen/ })).toHaveCount(0);
  await page.reload();
  await page.getByRole('button', { name: 'Vault-Einstellungen' }).click();
  const again = page.getByRole('dialog', { name: 'Vault-Einstellungen – Paket 2181 neu' });
  await expect(again.getByLabel('Name', { exact: true })).toHaveValue('Paket 2181 neu');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(again).toHaveCount(0);
});

test('administration → Server: a switch saves at once and is kept after reloading', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Server', exact: true }).click();
  const toggle = page.getByRole('switch', { name: 'Auf der Anmeldeseite anzeigen' });
  await expect(toggle).toBeVisible();
  const wanted = !(await toggle.isChecked());
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/admin/settings') && r.request().method() === 'PUT');
  await toggle.setChecked(wanted);
  const res = await saved;
  expect(res.status()).toBe(200);
  expect((await res.json()).settings.showNameOnLogin).toBe(wanted);
  await page.reload();
  await page.getByRole('tab', { name: 'Server', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Auf der Anmeldeseite anzeigen' })).toBeChecked({ checked: wanted });
  // Back as it was (also for the specs after this one).
  const back = page.waitForResponse((r) => r.url().endsWith('/api/v1/admin/settings') && r.request().method() === 'PUT');
  await page.getByRole('switch', { name: 'Auf der Anmeldeseite anzeigen' }).setChecked(!wanted);
  expect((await back).status()).toBe(200);
});

test('a form with typed input asks "Änderungen verwerfen?" on Escape: "Abbrechen" keeps it, "Verwerfen" closes', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Einladungen', exact: true }).click();
  await page.getByRole('button', { name: 'Einladung erstellen' }).click();
  const dialog = page.getByRole('dialog', { name: 'Einladung erstellen' });
  await expect(dialog).toBeVisible();
  // Untouched: Escape closes at once.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: 'Einladung erstellen' }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Bezeichnung').fill('E2E 2181');
  await page.keyboard.press('Escape');
  const ask = page.getByRole('dialog', { name: 'Änderungen verwerfen?' });
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('Deine Eingaben in diesem Dialog sind noch nicht gespeichert.');
  await ask.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(ask).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Bezeichnung')).toHaveValue('E2E 2181');
  // Again, now discarded: the dialog closes and nothing was created.
  await page.keyboard.press('Escape');
  await expect(ask).toBeVisible();
  await ask.getByRole('button', { name: 'Verwerfen' }).click();
  await expect(ask).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(((await api.get('/admin/invites')).invites as { label: string }[]).some((i) => i.label === 'E2E 2181')).toBe(false);
});

test('settings: Ask AI has sub-pages, "Ask AI in der Suche" lives only under "Suche"', async () => {
  await page.goto('/#/ai');
  await openAppSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Einstellungen' });
  await expect(dialog).toBeVisible();
  const nav = dialog.getByRole('navigation', { name: 'Bereiche' });
  for (const sub of ['Ask AI', 'Antworten', 'Werkzeuge & Skills', 'Live-Modus']) await expect(nav.getByRole('button', { name: sub, exact: true })).toBeVisible();
  // "Ask AI" opens its first sub-page.
  await nav.getByRole('button', { name: 'Ask AI', exact: true }).click();
  await expect(nav.getByRole('button', { name: 'Antworten', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(dialog.getByText('„Ask AI in der Suche“ stellst du unter „Suche“ ein.')).toBeVisible();
  await nav.getByRole('button', { name: 'Werkzeuge & Skills', exact: true }).click();
  await expect(nav.getByRole('button', { name: 'Werkzeuge & Skills', exact: true })).toHaveAttribute('aria-current', 'page');
  // Every section once: the switch is found exactly one time, on "Suche".
  const items = nav.getByRole('button');
  const n = await items.count();
  const found: string[] = [];
  for (let i = 0; i < n; i++) {
    const item = items.nth(i);
    const label = (await item.innerText()).trim();
    await item.click();
    // "Ask AI" itself shows its first sub-page.
    await expect(label === 'Ask AI' ? nav.getByRole('button', { name: 'Antworten', exact: true }) : item).toHaveAttribute('aria-current', 'page');
    if (await dialog.getByRole('switch', { name: 'Ask AI in der Suche' }).count()) found.push(label);
  }
  expect(found).toEqual(['Suche']);
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test('the colour scheme is a segmented control: Dunkel sets the dark theme', async () => {
  await page.goto('/#/');
  await openAppSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Einstellungen' });
  await dialog.getByRole('navigation', { name: 'Bereiche' }).getByRole('button', { name: 'Darstellung', exact: true }).click();
  const scheme = dialog.getByRole('radiogroup', { name: 'Farbschema' });
  await expect(scheme.getByRole('radio')).toHaveText(['System', 'Hell', 'Dunkel']);
  await expect(scheme.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'true');
  await scheme.getByRole('radio', { name: 'Dunkel' }).click();
  await expect(scheme.getByRole('radio', { name: 'Dunkel' })).toHaveAttribute('aria-checked', 'true');
  await expect(scheme.getByRole('radio', { name: 'System' })).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  // Stored for the user (sent shortly after the click).
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.appearance.theme).toBe('dark');
  // Back to "System": the attribute goes away.
  await scheme.getByRole('radio', { name: 'System' }).click();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.appearance.theme).toBe('system');
  await page.getByRole('button', { name: 'Fertig', exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test('a temporary chat leaves the sidebar once it is left (B-10)', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await page.getByRole('button', { name: 'Temporärer Chat' }).click();
  await expect(page.getByRole('button', { name: 'Temporärer Chat' })).toHaveAttribute('aria-pressed', 'true');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Nur kurz temporär');
  await input.press('Enter');
  await expect(page).toHaveURL(/#\/ai\/[^/]+$/);
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  const id = page.url().split('/').pop()!;
  await expect(page.locator('.ai-header .ai-temp-toggle.is-static')).toHaveText('Temporär');
  // While open it sits in the sidebar (as the active chat).
  await expect(page.locator(`.ai-chat-item[data-chat="${id}"]`)).toHaveCount(1);
  // Leaving it: gone from the sidebar at once (not only after reloading) and deleted on the server.
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await expect(page.locator(`.ai-chat-item[data-chat="${id}"]`)).toHaveCount(0);
  await expect.poll(async () => (await page.request.get(`/api/v1/ai/chats/${id}`)).status()).toBe(404);
  await expect(page.locator(`.ai-chat-item[data-chat="${id}"]`)).toHaveCount(0);
});

test('live mode: the sheet is a dialog, Escape closes only the sheet, "Stoppen" while the AI speaks', async () => {
  await api.post('/_test/voice/next', { texts: ['Hallo, kannst du mir bitte erklären, wie lange Koffein im Körper wirkt?', 'Und warum ist das so?', 'Und danach?', 'Noch etwas?'], reset: true });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  await expect(overlay).toBeVisible();
  await expect(overlay.locator('.ai-status-word')).toHaveText('Hört zu …', { timeout: 20_000 });
  // The sheet "Einstellungen des Gesprächs" is a dialog of its own.
  const open = overlay.getByRole('button', { name: 'Einstellungen des Gesprächs' });
  await open.click();
  const sheet = overlay.getByRole('dialog', { name: 'Einstellungen des Gesprächs' });
  await expect(sheet).toBeVisible();
  await expect(open).toHaveAttribute('aria-pressed', 'true');
  // Escape closes the sheet only: the conversation goes on.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(overlay).toBeVisible();
  await expect(open).toBeFocused();
  await expect(overlay.locator('.live-transcript')).toContainText('wie lange Koffein', { timeout: 25_000 });
  // While the AI speaks, the pill stops the voice.
  const stop = overlay.getByRole('button', { name: 'Sprechen stoppen' });
  await expect(stop).toBeVisible({ timeout: 20_000 });
  await expect(stop).toHaveText('Stoppen');
  await stop.click();
  await expect(stop).toBeHidden({ timeout: 10_000 });
  await expect(overlay).toBeVisible();
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
});
