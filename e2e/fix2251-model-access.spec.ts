import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25.1, Paket C – models and connections ("Endpunkte") restricted to groups and users. The admin restricts a
 * connection in its dialog and a model from the group's tab "KI"; a non-member neither sees them in the model picker
 * nor can use them through the API (403 "model_unavailable"); the user dialog lists each model with its origin; a chat
 * whose model is withdrawn says so and switches to another model.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
/** Test users of this spec only (test values for the local E2E server). */
const member = { username: 'c2251-mitglied', password: 'c2251-mitglied-test-pass' };
const guest = { username: 'c2251-gast', password: 'c2251-gast-test-pass' };
const GROUP = 'Team 2251';
const CLOUD = 'Cloud 2251';
const LOKAL = 'Lokal 2251';
const CLOUD_MODEL = 'Cloud-Modell 2251';
const LOKAL_MODEL = 'Lokal-Modell 2251';
const LOKAL_EXTRA = 'Lokal-Extra 2251';

let page: Page;
const ids: Record<string, string> = {};

const apiOf = (p: Page) => ({
  get: async (url: string) => (await p.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => p.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown = {}) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
});

async function login(browser: Browser, who: { username: string; password: string }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(who.username);
  await p.getByLabel('Passwort').fill(who.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

/** Names in the chat's model picker. */
async function pickerNames(p: Page): Promise<string[]> {
  await p.goto('/#/ai');
  await p.locator('.ai-model-picker').click();
  const names = await p.locator('.context-menu [role="menuitem"]').allInnerTexts();
  await p.keyboard.press('Escape');
  return names.map((n) => n.split('\n')[0].trim());
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser, admin);
  const api = apiOf(page);
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  const base = new URL('/api/v1/_test', page.url()).href;
  for (const [name, model, extra] of [
    [LOKAL, LOKAL_MODEL, LOKAL_EXTRA],
    [CLOUD, CLOUD_MODEL, null],
  ] as const) {
    const conn = (await (await api.post('/admin/ai/connections', { name, type: 'openai', baseUrl: `${base}/llm` })).json()).connection;
    ids[name] = conn.id;
    const models = (await (await api.post(`/admin/ai/connections/${conn.id}/sync`)).json()).models as { id: string; modelId: string }[];
    const m = models.find((x) => x.modelId === 'mock-model')!;
    ids[model] = m.id;
    await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, displayName: model });
    if (extra) {
      const v = models.find((x) => x.modelId === 'mock-vision')!;
      ids[extra] = v.id;
      await api.patch(`/admin/ai/models/${v.id}`, { enabled: true, displayName: extra });
    }
  }
  ids.group = (await (await api.post('/admin/groups', { name: GROUP })).json()).group.id;
  for (const u of [member, guest]) {
    const r = await (await api.post('/admin/users', { ...u, capabilities: ['ai.use'] })).json();
    ids[u.username] = r.user.id;
  }
  await api.put(`/admin/groups/${ids.group}/members/${ids[member.username]}`);
});

test.afterAll(async () => {
  const api = apiOf(page);
  for (const name of [LOKAL, CLOUD]) if (ids[name]) await api.del(`/admin/ai/connections/${ids[name]}`);
  for (const u of [member, guest]) if (ids[u.username]) await api.del(`/admin/users/${ids[u.username]}`);
  if (ids.group) await api.del(`/admin/groups/${ids.group}`);
});

test('Admin › KI: a connection restricted to a group in its dialog', async () => {
  await page.goto('/#/admin/ki');
  await page.getByRole('button', { name: 'Verbindungen & Modelle' }).click();
  await page.getByRole('button', { name: `${CLOUD} bearbeiten` }).click();
  const dlg = page.getByRole('dialog', { name: 'Verbindung bearbeiten' });
  await expect(dlg.getByText('Gilt zusätzlich zum Zugriff jedes Modells', { exact: false })).toBeVisible();
  await dlg.getByRole('radio', { name: 'Nur ausgewählte' }).click();
  await dlg.locator('label.checkbox', { hasText: GROUP }).getByRole('checkbox').check();
  await dlg.getByRole('button', { name: 'Speichern' }).click();
  await expect(dlg).toHaveCount(0);
  const conn = ((await apiOf(page).get('/admin/ai')).connections as { id: string; access: string; groups: string[] }[]).find((c) => c.id === ids[CLOUD])!;
  expect(conn).toMatchObject({ access: 'restricted', groups: [ids.group] });
  await expect(page.locator(`[data-connection="${CLOUD}"] .badge`, { hasText: 'eingeschränkt' })).toBeVisible();
});

test('Admin › Gruppen › KI: connections and models of the group; "Einschränken" a model open to all', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Gruppen' }).click();
  await page.locator('.group-item', { hasText: GROUP }).click();
  await page.getByRole('tab', { name: 'KI' }).click();
  const cloud = page.locator(`.grp-connections [data-connection="${CLOUD}"]`);
  await expect(cloud).toContainText('eingeschränkt');
  await expect(cloud.getByRole('switch', { name: CLOUD })).toBeChecked();
  const extra = page.locator(`.grp-models [data-model="${LOKAL_EXTRA}"]`);
  await expect(extra).toContainText('für alle freigegeben');
  await extra.getByRole('button', { name: 'Einschränken' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Einschränken' }).click();
  await expect(extra.getByRole('switch', { name: LOKAL_EXTRA })).toBeChecked();
  const model = ((await apiOf(page).get('/admin/ai')).models as { id: string; access: string; groups: string[] }[]).find((m) => m.id === ids[LOKAL_EXTRA])!;
  expect(model).toMatchObject({ access: 'restricted', groups: [ids.group] });
});

test('a non-member neither sees the models nor can use them through the API; the member can', async ({ browser }) => {
  const g = await login(browser, guest);
  const names = await pickerNames(g);
  expect(names).toContain(LOKAL_MODEL);
  expect(names).not.toContain(CLOUD_MODEL);
  expect(names).not.toContain(LOKAL_EXTRA);
  const api = apiOf(g);
  const created = await api.post('/ai/chats', { modelId: ids[CLOUD_MODEL] });
  expect(created.status()).toBe(403);
  expect((await created.json()).error).toBe('model_unavailable');
  const chat = (await (await api.post('/ai/chats', {})).json()).chat.id;
  const sent = await api.post(`/ai/chats/${chat}/messages`, { parentId: null, content: 'Hallo', attachments: [], modelId: ids[LOKAL_EXTRA] });
  expect(sent.status()).toBe(403);
  expect((await api.patch(`/ai/chats/${chat}`, { modelId: ids[CLOUD_MODEL] })).status()).toBe(403);
  await api.del(`/ai/chats/${chat}`);
  await g.context().close();

  const m = await login(browser, member);
  const mine = await pickerNames(m);
  expect(mine).toContain(CLOUD_MODEL);
  expect(mine).toContain(LOKAL_EXTRA);
  await m.context().close();
});

test('the user dialog lists each model with its origin', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Benutzer' }).click();
  await page.locator('tr.clickable-row', { hasText: member.username }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Modelle im Einzelnen').click();
  await expect(dialog.locator(`.eff-models li[data-model="${CLOUD_MODEL}"]`)).toContainText(`über „${GROUP}“`);
  await expect(dialog.locator(`.eff-models li[data-model="${LOKAL_MODEL}"]`)).toContainText('für alle');
  await page.keyboard.press('Escape');
  await page.locator('tr.clickable-row', { hasText: guest.username }).click();
  await dialog.getByText('Modelle im Einzelnen').click();
  await expect(dialog.locator(`.eff-models li[data-model="${CLOUD_MODEL}"]`)).toContainText('nicht freigegeben (Verbindung)');
  await page.keyboard.press('Escape');
});

test('a chat whose model is withdrawn says so; another model can be chosen', async ({ browser }) => {
  const m = await login(browser, member);
  const api = apiOf(m);
  const chat = (await (await api.post('/ai/chats', { modelId: ids[CLOUD_MODEL], title: 'Modell weg 2251' })).json()).chat.id;
  await apiOf(page).del(`/admin/groups/${ids.group}/members/${ids[member.username]}`);
  await m.goto(`/#/ai/${chat}`);
  const notice = m.locator('.ai-model-lost');
  await expect(notice).toContainText('Das Modell dieses Chats steht dir nicht mehr zur Verfügung');
  await notice.getByRole('button', { name: 'Anderes Modell wählen' }).click();
  await m.locator('.context-menu').getByText(LOKAL_MODEL, { exact: true }).click();
  await expect(notice).toHaveCount(0);
  await expect.poll(async () => (await api.get(`/ai/chats/${chat}`)).chat.modelId).toBe(ids[LOKAL_MODEL]);
  await api.del(`/ai/chats/${chat}`);
  await apiOf(page).put(`/admin/groups/${ids.group}/members/${ids[member.username]}`);
  await m.context().close();
});

test('Gegenprüfung C (CV-01/CV-02): the vault AI panel says so too, also when the list in the page is stale', async ({ browser }) => {
  test.setTimeout(90_000);
  const writer = { username: 'c2251-panel', password: 'c2251-panel-test-pass' };
  const adminApi = apiOf(page);
  const uid = (await (await adminApi.post('/admin/users', { ...writer, capabilities: ['ai.use', 'vault.create'] })).json()).user.id as string;
  await adminApi.put(`/admin/groups/${ids.group}/members/${uid}`);
  const w = await login(browser, writer);
  const api = apiOf(w);
  // Its own default: the group's cloud model – the panel's first question starts a chat with it.
  expect((await api.patch('/auth/me/settings', { ai: { defaultModel: ids[CLOUD_MODEL] } })).status()).toBe(200);
  const vaultId = (await (await api.post('/vaults', { name: 'Panel 2251' })).json()).vault.id as string;
  await api.post(`/vaults/${vaultId}/files`, { path: 'Notiz.md', type: 'file', content: '# Notiz\nText.\n' });
  try {
    await w.goto(`/#/vault/${vaultId}/Notiz.md`);
    await w.reload();
    await w.getByRole('button', { name: 'Ask AI', exact: true }).click();
    const panel = w.getByRole('complementary', { name: 'Ask AI' });
    const input = panel.getByLabel('Nachricht an die KI');
    await input.fill('Erste Frage');
    await input.press('Enter');
    await expect(panel.locator('.ai-msg-assistant').first()).toBeVisible();
    await expect(panel.locator('.ai-msg-assistant.is-streaming')).toHaveCount(0, { timeout: 20_000 });
    const chats = (await api.get('/ai/chats')).chats as { id: string; modelId: string }[];
    expect(chats[0].modelId).toBe(ids[CLOUD_MODEL]);
    const notice = panel.locator('.ai-model-lost');
    await expect(notice).toHaveCount(0);
    // Withdrawn while the page is open: the model list in the page still has it. The next question is refused once
    // (403), the list is loaded again and the panel shows the hint (CV-02) – no silent switch, no endless 403.
    await adminApi.del(`/admin/groups/${ids.group}/members/${uid}`);
    await input.fill('Zweite Frage');
    await input.press('Enter');
    await expect(notice).toContainText('Das Modell dieses Chats steht dir nicht mehr zur Verfügung');
    await expect(notice).toContainText(LOKAL_MODEL);
    await notice.getByRole('button', { name: 'Anderes Modell wählen' }).click();
    const menu = w.locator('.context-menu');
    await expect(menu.getByText(CLOUD_MODEL, { exact: true })).toHaveCount(0);
    await menu.getByText(LOKAL_MODEL, { exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect.poll(async () => (await api.get(`/ai/chats/${chats[0].id}`)).chat.modelId).toBe(ids[LOKAL_MODEL]);
    // The question still waits in the input (or is typed again) and now goes to the allowed model.
    await input.fill('Zweite Frage');
    await input.press('Enter');
    await expect.poll(async () => ((await api.get(`/ai/chats/${chats[0].id}`)).chat.messages as { role: string; modelId: string | null; status: string }[]).filter((x) => x.role === 'assistant' && x.status === 'done').map((x) => x.modelId)).toEqual([ids[CLOUD_MODEL], ids[LOKAL_MODEL]]);
  } finally {
    await api.del(`/vaults/${vaultId}`);
    await w.context().close();
    await adminApi.del(`/admin/users/${uid}`);
  }
});
