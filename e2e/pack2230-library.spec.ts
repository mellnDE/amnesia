import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.23, Paket D: the page "Dateien" (library) – the old address leads there, type chips with counts, source, preview,
 * grid and list (remembered), deleting from every chat ("Datei gelöscht"), and "Aus Dateien …" in the chat input.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
let before = new Set<string>();
const ids: string[] = [];

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, data?: unknown) => page.request.delete(`/api/v1${url}`, { headers: CSRF, ...(data ? { data } : {}) }),
};

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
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

const upload = async (name: string, text: string) => {
  const r = await page.request.post(`/api/v1/ai/library/files?name=${encodeURIComponent(name)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(text) });
  const file = (await r.json()).file as { id: string };
  ids.push(file.id);
  return file;
};

let chatId = '';

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, libraryView: 'grid' } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Dateien', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  // Files from earlier specs would change the counts: they stay, only ours are counted by name.
  await upload('Umsatz-Bibliothek.csv', 'monat;summe\nJanuar;10\nFebruar;20\n');
  const note = await upload('notiz-bibliothek.md', '# Notiz\nText');
  await upload('skript-bibliothek.py', 'print("hallo")\n');
  // The note goes into a chat: deleting it later must reach that chat.
  chatId = (await api.post('/ai/chats', { title: 'Bibliothek-Chat' })).chat.id;
  await page.request.post(`/api/v1/ai/chats/${chatId}/messages`, { headers: CSRF, data: { parentId: null, content: 'Lies die Notiz', attachments: [note.id] } });
});

test.afterAll(async () => {
  await api.del('/ai/library', { ids });
  await api.patch('/auth/me/settings', { ai: { libraryView: 'grid' } });
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock Dateien')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
});

const card = (name: string) => page.locator('.ai-lib-card', { hasText: name });

test('the old address leads to "Dateien"; chips filter, the source narrows, a tile opens the preview', async () => {
  await page.goto('/#/ai/bilder');
  await page.reload();
  await expect(page).toHaveURL(/#\/ai\/dateien$/);
  await expect(page.getByRole('heading', { name: /Dateien/ })).toBeVisible();
  await expect(page.locator('.ai-sidebar').getByRole('button', { name: 'Dateien' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.ai-lib-usage')).toContainText('belegt');
  for (const n of ['Umsatz-Bibliothek.csv', 'notiz-bibliothek.md', 'skript-bibliothek.py']) await expect(card(n)).toBeVisible();
  await expect(card('notiz-bibliothek.md').locator('.ai-lib-chat')).toContainText('Bibliothek-Chat');

  // Type chip with its count.
  const tables = page.getByRole('tab', { name: /Tabellen/ });
  await expect(tables.locator('.ai-lib-count')).not.toHaveText('0');
  await tables.click();
  await expect(card('Umsatz-Bibliothek.csv')).toBeVisible();
  await expect(card('skript-bibliothek.py')).toHaveCount(0);
  // Search for something that is not there: "Nichts gefunden" with a reset.
  await page.getByRole('searchbox', { name: 'Dateien durchsuchen' }).fill('gibt-es-nicht-xyz');
  await expect(page.getByText('Keine Dateien gefunden.')).toBeVisible();
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(card('skript-bibliothek.py')).toBeVisible();
  await page.getByRole('radio', { name: 'Hochgeladen' }).click();
  await expect(card('Umsatz-Bibliothek.csv')).toBeVisible();
  await page.getByRole('radio', { name: 'Alle' }).click();

  // A tile opens the preview beside the page.
  await card('Umsatz-Bibliothek.csv').locator('.ai-lib-open').click();
  const panel = page.getByRole('complementary', { name: 'Vorschau: Umsatz-Bibliothek.csv' });
  await expect(panel).toBeVisible();
  await expect(panel.locator('tbody')).toContainText('Februar');
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('grid or list is remembered; sorting by name', async () => {
  // Saved with the user's settings (debounced): wait for it before reloading.
  const saved = page.waitForResponse((r) => r.url().includes('/auth/me/settings') && r.request().method() === 'PATCH');
  await page.getByRole('radio', { name: 'Liste' }).click();
  await expect(page.locator('.ai-lib-table')).toBeVisible();
  await saved;
  await page.reload();
  await expect(page.locator('.ai-lib-table')).toBeVisible();
  await page.locator('.ai-lib-sort').click();
  await page.getByRole('menuitemradio', { name: 'Name' }).or(page.getByRole('menuitem', { name: 'Name' })).first().click();
  await expect(page.locator('.ai-lib-sort')).toContainText('Name');
  const names = await page.locator('.ai-lib-table .ai-lib-rowtitle').allTextContents();
  const ours = names.filter((n) => n.includes('-bibliothek') || n.includes('-Bibliothek'));
  expect(ours).toEqual(['notiz-bibliothek.md', 'skript-bibliothek.py', 'Umsatz-Bibliothek.csv']);
  await page.getByRole('radio', { name: 'Raster' }).click();
  await expect(page.locator('.ai-lib-grid')).toBeVisible();
});

test('deleting names the chats and removes the file there ("Datei gelöscht")', async () => {
  await card('notiz-bibliothek.md').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Löschen' }).click();
  const dialog = page.getByRole('dialog', { name: /Datei löschen\? Sie wird auch aus 1 Chat entfernt\./ });
  await expect(dialog).toContainText('Bibliothek-Chat');
  await dialog.getByRole('button', { name: 'Löschen' }).click();
  await expect(card('notiz-bibliothek.md')).toHaveCount(0);
  await page.goto(`/#/ai/${chatId}`);
  await expect(page.locator('.ai-msg-user .ai-files-gone')).toContainText('Datei gelöscht: notiz-bibliothek.md');
  await expect(page.locator('.ai-msg-user .ai-attachment')).toHaveCount(0);
});

test('"Aus Dateien …" attaches library files to a question; "Alle Dateien" leads to the page', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Anhängen' }).click();
  await page.getByRole('menuitem', { name: 'Aus Dateien …' }).click();
  const dialog = page.getByRole('dialog', { name: 'Dateien auswählen' });
  await dialog.getByRole('textbox', { name: 'Dateien durchsuchen' }).fill('skript-bibliothek');
  await dialog.getByRole('checkbox', { name: 'skript-bibliothek.py' }).check();
  await expect(dialog.locator('.ai-lib-pickcount')).toContainText('1 ausgewählt');
  await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.ai-composer .ai-attachment', { hasText: 'skript-bibliothek.py' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).fill('Was macht das Skript?');
  await page.getByRole('textbox', { name: 'Nachricht an die KI' }).press('Enter');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await expect(page.locator('.ai-msg-user .ai-attachment', { hasText: 'skript-bibliothek.py' })).toBeVisible();
  // The chat's files dialog ("…" → "Dateien …") lists it and leads to all files.
  await page.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'Dateien …' }).click();
  const files = page.getByRole('dialog', { name: 'Dateien in diesem Chat' });
  await expect(files).toContainText('skript-bibliothek.py');
  await files.getByRole('button', { name: 'Alle Dateien' }).click();
  await expect(page).toHaveURL(/#\/ai\/dateien$/);
  await expect(card('skript-bibliothek.py').locator('.ai-lib-more-chats, .ai-lib-chat')).not.toHaveCount(0);
});

test('"In neuem Chat verwenden" opens a new chat with the file attached', async () => {
  await page.goto('/#/ai/dateien');
  await card('Umsatz-Bibliothek.csv').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByRole('menuitem', { name: 'In neuem Chat verwenden' }).click();
  await expect(page).toHaveURL(/#\/ai$/);
  await expect(page.locator('.ai-composer .ai-attachment', { hasText: 'Umsatz-Bibliothek.csv' })).toBeVisible();
  // Gone again before the next spec (the draft keeps attachments).
  await page.locator('.ai-composer .ai-attachment', { hasText: 'Umsatz-Bibliothek.csv' }).getByRole('button').first().click();
});

test('tiles show a page in miniature; with a space limit the usage shows a bar and a full library refuses uploads', async () => {
  await api.patch('/auth/me/settings', { ai: { libraryView: 'grid' } });
  await page.goto('/#/ai/dateien');
  await page.reload();
  // csv and code get a server thumbnail (WebP) instead of the type icon (the note was deleted above).
  for (const n of ['Umsatz-Bibliothek.csv', 'skript-bibliothek.py']) {
    const img = card(n).locator('.ai-lib-pic.is-mini img');
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(320);
  }
  try {
    expect((await api.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } })).ok()).toBe(true);
    await page.reload();
    await expect(page.locator('.ai-lib-usage.has-limit')).toContainText(/von 1 MB/);
    await expect(page.getByRole('meter', { name: 'Speicherplatz für Dateien' })).toBeVisible();
    // Too large for the space left: refused with a message (the page shows it as a toast).
    const r = await page.request.post('/api/v1/ai/library/files?name=gross.txt', { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.alloc(1100 * 1024, 'a') });
    expect(r.status()).toBe(400);
    expect((await r.json()).message).toContain('Speicherplatz');
    await page.locator('.ai-gallery-tools input[type=file]').setInputFiles({ name: 'gross.txt', mimeType: 'text/plain', buffer: Buffer.alloc(1100 * 1024, 'a') });
    // With attachments of other specs not sent yet the message says "reicht nicht" and names them (R3-F04).
    await expect(page.getByText(/Speicherplatz für deine Dateien (ist voll|reicht nicht)/)).toBeVisible();
  } finally {
    await api.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
  }
});
