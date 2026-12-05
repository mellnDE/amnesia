import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25.1 (D1): hints in the chat list. A chat whose answer waits for the user's OK shows a hand, one whose last answer
 * failed a warning triangle with the reason – also when the answer ran somewhere else (live channel), in a collapsed
 * folder at the folder, muted once the failed chat was opened, gone after the decision or the next good answer.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = 'docs/plans/2026-11-07-bugfix/screens';
let ctx: BrowserContext;
let page: Page;
let before = new Set<string>();
let failed = '';
let waiting = '';
let folderId = '';
let pending: Promise<unknown> | null = null;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

/** A question sent past the UI (another device, a run of the server): the stream is read to its end. */
const sendElsewhere = (chatId: string, content: string) => page.request.post(`/api/v1/ai/chats/${chatId}/messages`, { headers: CSRF, data: { parentId: null, content }, timeout: 60_000 }).then((r) => r.text());

const item = (title: string) => page.locator('.ai-chat-item', { has: page.locator('.ai-chat-title', { hasText: title }) });

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  ctx = await browser.newContext({ viewport: { width: 1300, height: 860 }, locale: 'de-DE' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2251 Hinweise', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  await api.post('/admin/ai/mcp', { name: 'Hinweis-Werkzeuge 2251', transport: 'http', url: `${base}/mcp`, defaultOn: true });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  failed = (await api.post('/ai/chats', { title: 'Kontingent 2251' })).chat.id;
  waiting = (await api.post('/ai/chats', { title: 'Freigabe 2251' })).chat.id;
  await api.post('/ai/chats', { title: 'Ruhig 2251' });
});

test.afterAll(async () => {
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  if (folderId) await api.del(`/ai/folders/${folderId}`);
  for (const s of (await api.get('/admin/ai/mcp')).servers ?? []) if (s.name === 'Hinweis-Werkzeuge 2251') await api.del(`/admin/ai/mcp/${s.id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2251 Hinweise')) await api.del(`/admin/ai/connections/${c.id}`);
  await ctx.close();
});

test('an answer that failed elsewhere shows a warning with its reason, live', async () => {
  const live = page.waitForResponse((r) => r.url().includes('/api/v1/ai/events') && r.status() === 200);
  await page.goto('/#/ai');
  await live;
  await expect(item('Kontingent 2251')).toBeVisible();
  await expect(item('Kontingent 2251').locator('.ai-chat-attn')).toHaveCount(0);
  await sendElsewhere(failed, 'mock-fehler-kontingent bitte');
  const mark = item('Kontingent 2251').locator('.ai-chat-attn');
  await expect(mark).toHaveAttribute('data-attention', 'error');
  await expect(mark).toHaveAttribute('aria-label', 'Fehler: Kontingent aufgebraucht');
  await expect(mark).toHaveAttribute('title', 'Fehler: Kontingent aufgebraucht');
  await expect(mark).not.toHaveClass(/is-seen/);
  await expect(item('Ruhig 2251').locator('.ai-chat-attn')).toHaveCount(0);
});

test('a tool call waiting for the OK shows a hand next to the running dot; the decision clears it', async () => {
  pending = sendElsewhere(waiting, 'ruf notiz_schreiben {"titel":"Hinweis"}');
  const mark = item('Freigabe 2251').locator('.ai-chat-attn');
  await expect(mark).toHaveAttribute('data-attention', 'approval');
  await expect(mark).toHaveAttribute('aria-label', /^Wartet auf deine Zustimmung: .*notiz_schreiben/);
  await page.screenshot({ path: `${SHOTS}/D1-liste-hell.png`, clip: { x: 0, y: 0, width: 340, height: 520 } });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${SHOTS}/D1-liste-dunkel.png`, clip: { x: 0, y: 0, width: 340, height: 520 } });
  await page.emulateMedia({ colorScheme: 'light' });
  // Opened, the card is there; allowing it ends the wait and the hint.
  await item('Freigabe 2251').click();
  await page.getByRole('button', { name: 'Erlauben', exact: true }).click();
  await pending;
  await expect(mark).toHaveCount(0);
});

test('opening the failed chat mutes its hint; a good answer removes it', async () => {
  await item('Kontingent 2251').click();
  const mark = item('Kontingent 2251').locator('.ai-chat-attn');
  await expect(mark).toHaveClass(/is-seen/);
  // Still there after a reload (seen per device).
  await page.reload();
  await expect(item('Kontingent 2251').locator('.ai-chat-attn')).toHaveClass(/is-seen/);
});

test('a collapsed folder shows that a chat in it needs attention', async () => {
  folderId = (await api.post('/ai/folders', { name: 'Ordner 2251' })).folder.id;
  const other = (await api.post('/ai/chats', { title: 'Abbruch 2251', folderId })).chat.id;
  await api.patch(`/ai/chats/${waiting}`, { folderId });
  await page.goto('/#/ai');
  await sendElsewhere(other, 'mock-fehler-rate');
  const folder = page.locator('.ai-folder[data-folder="Ordner 2251"]');
  await expect(folder.locator('.ai-chat-item', { hasText: 'Abbruch 2251' }).locator('.ai-chat-attn')).toHaveAttribute('aria-label', 'Fehler: zu viele Anfragen (Rate-Limit)');
  await folder.locator('.ai-folder-chevron').click();
  await expect(folder.locator('.ai-folder-chevron')).toHaveAttribute('aria-expanded', 'false');
  const mark = page.locator('.ai-folder-attn');
  await expect(mark).toHaveAttribute('aria-label', '1 Chat mit Fehler');
  await page.screenshot({ path: `${SHOTS}/D1-ordner-hell.png`, clip: { x: 0, y: 0, width: 340, height: 520 } });
  await folder.locator('.ai-folder-chevron').click();
  // The next good answer: gone.
  const chat = (await api.get(`/ai/chats/${other}`)).chat;
  await page.request.post(`/api/v1/ai/chats/${other}/messages`, { headers: CSRF, data: { parentId: chat.currentLeafId, content: 'jetzt normal' } }).then((r) => r.text());
  await expect(folder.locator('.ai-chat-item', { hasText: 'Abbruch 2251' }).locator('.ai-chat-attn')).toHaveCount(0);
});

test('375 px: the hint fits next to the title', async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 375, height: 760 }, locale: 'de-DE', storageState: await ctx.storageState(), isMobile: true, hasTouch: true });
  const p = await phone.newPage();
  await p.goto('/#/ai');
  // On the phone the column is a drawer: opened by its button.
  await p.getByRole('button', { name: 'Seitenleiste umschalten' }).first().click();
  const mark = p.locator('.ai-chat-item', { has: p.locator('.ai-chat-title', { hasText: 'Kontingent 2251' }) }).locator('.ai-chat-attn');
  await expect(mark).toBeVisible();
  // The drawer slides in: measured once it stands still.
  await expect.poll(async () => (await p.locator('.ai-sidebar').boundingBox())?.x).toBe(0);
  await p.waitForTimeout(300);
  const box = (await mark.boundingBox())!;
  expect(box.x).toBeGreaterThan(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await p.screenshot({ path: `${SHOTS}/D1-liste-375.png` });
  await phone.close();
});
