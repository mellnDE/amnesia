import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25 (C2): forks in the web UI. "Forken" in the chat's menu copies the whole chat, "Ab hier forken" in the "…" of a
 * message up to there; the fork opens with a toast, carries the fork symbol in the column, the bar under the header
 * jumps between original and forks, a line marks where the copy ends. A second tab sees a new fork in its bar live;
 * the original deleted turns into "Original gelöscht". `SHOTS=1` also writes the screenshots of the visual check
 * (light, dark, 375 px) to docs/plans/2026-11-07-pruefung/screens/c2-*.png.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
const SHOTS = !!process.env.SHOTS;
const SHOT_DIR = path.join(process.cwd(), 'docs/plans/2026-11-07-pruefung/screens');

const CSRF = { 'X-Requested-With': 'vault' };
let ctx: BrowserContext;
let a: Page;
let b: Page;
let before = new Set<string>();
let original = '';
let whole = '';
let partial = '';

const api = {
  get: async (url: string) => (await a.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await a.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await a.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => a.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => a.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(p: Page) {
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
}

const chatIdOf = (p: Page) => /#\/ai\/([^/?]+)/.exec(p.url())?.[1] ?? '';

async function askHere(p: Page, text: string) {
  const input = p.getByLabel('Nachricht an die KI');
  await input.fill(text);
  await input.press('Enter');
  await expect(p.locator('.ai-msg-user', { hasText: text })).toBeVisible();
  await expect(p.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  a = await ctx.newPage();
  await login(a);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', a.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2250 forks', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  original = (await api.post('/ai/chats', { title: 'Heizung entlüften' })).chat.id;
  await a.goto(`/#/ai/${original}`);
  await askHere(a, 'Wie entlüfte ich die Heizkörper im Altbau?');
  await askHere(a, 'Und wenn ein Heizkörper oben kalt bleibt?');
  // The title the mock gives after the first answer: set it back for the checks below.
  await api.patch(`/ai/chats/${original}`, { title: 'Heizung entlüften' });
});

test.afterAll(async () => {
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2250 forks')) await api.del(`/admin/ai/connections/${c.id}`);
  await ctx.close();
});

test('"Forken" in the chat menu: the whole chat, opened with a toast, bar, line and fork symbol', async () => {
  await a.goto(`/#/ai/${original}`);
  await expect(a.locator('.ai-header-title')).toHaveText('Heizung entlüften');
  // A chat without forks has no bar.
  await expect(a.locator('.ai-fork-bar')).toHaveCount(0);
  await a.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await a.getByRole('menuitem', { name: 'Forken' }).click();
  await expect(a.getByText('Fork erstellt')).toBeVisible();
  await expect.poll(() => chatIdOf(a)).not.toBe(original);
  whole = chatIdOf(a);
  await expect(a.locator('.ai-header-title')).toHaveText('Heizung entlüften · Fork 1');
  await expect(a.locator('.ai-msg-user')).toHaveCount(2);
  const bar = a.getByRole('navigation', { name: 'Original und Forks' });
  await expect(bar.locator('[data-chip="original"]')).toContainText('Heizung entlüften');
  await expect(bar.locator('[aria-current="page"]')).toContainText('Dieser Fork');
  await expect(bar.locator('[aria-current="page"]')).toContainText('ganz');
  // The whole chat: the line sits under the last copied answer.
  const mark = a.locator('.ai-fork-mark');
  await expect(mark).toContainText('Fork ab hier · darüber kopiert aus');
  await expect(mark.getByRole('button', { name: '„Heizung entlüften“' })).toBeVisible();
  // The fork symbol in the column, before the fork's title.
  await expect(a.locator(`.ai-chat-item[data-chat="${whole}"] .ai-fork-badge`)).toHaveAttribute('title', 'Fork von „Heizung entlüften“');
  await expect(a.locator(`.ai-chat-item[data-chat="${original}"] .ai-fork-badge`)).toHaveCount(0);
});

test('the bar jumps original ↔ fork, also with the keyboard', async () => {
  const bar = a.getByRole('navigation', { name: 'Original und Forks' });
  await bar.locator('[data-chip="original"]').click();
  await expect.poll(() => chatIdOf(a)).toBe(original);
  await expect(a.locator('.ai-header-title')).toHaveText('Heizung entlüften');
  // The original now has a bar too: itself current, the own fork with its title.
  await expect(bar.locator('[aria-current="page"]')).toContainText('Original');
  const mine = bar.locator('[data-chip="mine"]');
  await expect(mine).toContainText('Heizung entlüften · Fork 1 · ganz');
  // Arrow right from the current chip to the fork, Enter opens it.
  await bar.locator('[aria-current="page"]').focus();
  await a.keyboard.press('ArrowRight');
  await expect(mine).toBeFocused();
  await a.keyboard.press('Enter');
  await expect.poll(() => chatIdOf(a)).toBe(whole);
  // The line's link goes back to the original as well.
  await a.locator('.ai-fork-mark').getByRole('button').click();
  await expect.poll(() => chatIdOf(a)).toBe(original);
});

test('"Ab hier forken" at the first answer: only up to there, line under it', async () => {
  await a.goto(`/#/ai/${original}`);
  const first = a.locator('.ai-msg-assistant').first();
  await first.hover();
  await first.getByRole('button', { name: 'Weitere Aktionen zur Antwort' }).click();
  await a.getByRole('menuitem', { name: /Ab hier forken/ }).click();
  await expect(a.getByText('Fork erstellt')).toBeVisible();
  await expect.poll(() => chatIdOf(a)).not.toBe(original);
  partial = chatIdOf(a);
  expect(partial).not.toBe(whole);
  await expect(a.locator('.ai-msg-user')).toHaveCount(1);
  await expect(a.locator('.ai-msg-assistant')).toHaveCount(1);
  const bar = a.getByRole('navigation', { name: 'Original und Forks' });
  await expect(bar.locator('[aria-current="page"]')).toContainText('ab Nachricht 2');
  // 2.35 (P1b): a fork shows its line; the other own fork is in the tree behind "Alle Forks".
  await bar.getByRole('button', { name: 'Alle Forks (2)' }).click();
  await expect(a.getByRole('menu')).toContainText('Heizung entlüften · Fork 1');
  await a.keyboard.press('Escape');
  // The line follows the copied answer.
  await expect(a.locator('.ai-msg-assistant + .ai-fork-mark')).toBeVisible();
  // A question too has "Ab hier forken".
  const q = a.locator('.ai-msg-user').first();
  await q.hover();
  await q.getByRole('button', { name: 'Weitere Aktionen zur Nachricht' }).click();
  await expect(a.getByRole('menuitem', { name: /Ab hier forken/ })).toBeVisible();
  await a.keyboard.press('Escape');
});

test('a second tab sees a new fork in its bar live', async () => {
  b = await ctx.newPage();
  b.on('pageerror', (e) => {
    throw e;
  });
  const live = b.waitForResponse((r) => r.url().includes('/api/v1/ai/events') && r.status() === 200);
  await b.goto(`/#/ai/${original}`);
  await live;
  const bar = b.getByRole('navigation', { name: 'Original und Forks' });
  await expect(bar.locator('[data-chip="mine"]')).toHaveCount(2);
  const made = (await api.post(`/ai/chats/${original}/fork`, {})).chat;
  await expect(bar.locator('[data-chip="mine"]')).toHaveCount(3);
  await expect(b.locator(`.ai-chat-item[data-chat="${made.id}"] .ai-fork-badge`)).toBeVisible();
  await b.close();
});

test('someone else\'s fork (2.25, package B): first name and day in the bar, nothing to open', async ({ browser }) => {
  // A second user (test values of this spec only) who may read the original and forks it.
  const guest = { username: 'c2-gast', password: 'c2-gast-test-pass', displayName: 'Tom Weber' };
  const old = ((await api.get('/admin/users')).users as { id: string; username: string }[]).find((u) => u.username === guest.username);
  if (old) await api.del(`/admin/users/${old.id}`);
  const guestId = (await api.post('/admin/users', { ...guest, capabilities: ['ai.use'] })).user.id as string;
  const gctx = await browser.newContext({ locale: 'de-DE' });
  try {
    expect((await api.put(`/ai/chats/${original}/shares`, { shares: [{ userId: guestId }] })).status()).toBe(200);
    const g = await gctx.newPage();
    await g.goto('/');
    await g.getByLabel('Benutzername').fill(guest.username);
    await g.getByLabel('Passwort').fill(guest.password);
    await g.getByRole('button', { name: 'Anmelden' }).click();
    await expect(g.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
    const fork = await g.request.post(`/api/v1/ai/chats/${original}/fork`, { headers: CSRF, data: {} });
    expect(fork.status()).toBe(200);
    await a.goto(`/#/ai/${original}`);
    const bar = a.getByRole('navigation', { name: 'Original und Forks' });
    const other = bar.locator('[data-chip="other"]');
    await expect(other).toHaveCount(1);
    await expect(other).toContainText('Tom · ganz · Heute');
    await expect(other).not.toContainText('Heizung');
    await expect(other).toHaveAttribute('aria-disabled', 'true');
    await other.click({ force: true });
    await a.waitForTimeout(300);
    expect(chatIdOf(a)).toBe(original);
  } finally {
    await api.put(`/ai/chats/${original}/shares`, { shares: [] });
    await gctx.close();
    await api.del(`/admin/users/${guestId}`);
  }
});

test('screenshots light, dark, 375 px (SHOTS=1)', async ({ browser }) => {
  test.skip(!SHOTS, 'only for the visual check');
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const [suffix, o] of [
    ['hell', { width: 1280, height: 820, dark: false }],
    ['dunkel', { width: 1280, height: 820, dark: true }],
    ['375', { width: 375, height: 812, dark: false }],
  ] as [string, { width: number; height: number; dark: boolean }][]) {
    const c = await (browser as Browser).newContext({ viewport: { width: o.width, height: o.height }, locale: 'de-DE', colorScheme: o.dark ? 'dark' : 'light', storageState: await ctx.storageState() });
    const p = await c.newPage();
    const shot = (name: string) => p.screenshot({ path: path.join(SHOT_DIR, `c2-${name}-${suffix}.png`) });
    await p.goto(`/#/ai/${partial}`);
    await expect(p.locator('.ai-fork-mark')).toBeVisible();
    await expect(p.getByRole('navigation', { name: 'Original und Forks' }).locator('[data-chip="mine"]').first()).toBeVisible();
    await shot('fork');
    await p.goto(`/#/ai/${original}`);
    const first = p.locator('.ai-msg-assistant').first();
    await first.hover();
    await first.getByRole('button', { name: 'Weitere Aktionen zur Antwort' }).click();
    await expect(p.getByRole('menuitem', { name: /Ab hier forken/ })).toBeVisible();
    await shot('menue');
    await c.close();
  }
});

test('the original deleted: "Original gelöscht" in the bar and the line, nothing to open', async () => {
  await a.goto(`/#/ai/${partial}`);
  const bar = a.getByRole('navigation', { name: 'Original und Forks' });
  await expect(bar.locator('[data-chip="original"]')).toContainText('Heizung entlüften');
  await api.del(`/ai/chats/${original}`);
  // Live: the bar and the line say so without a reload.
  await expect(bar.locator('[data-chip="original"]')).toContainText('Original gelöscht');
  await expect(bar.locator('[data-chip="original"]')).toHaveAttribute('aria-disabled', 'true');
  await expect(a.locator('.ai-fork-mark')).toContainText('dem gelöschten Original');
  await expect(a.locator('.ai-fork-mark').getByRole('button')).toHaveCount(0);
  // Also after a reload; a click on the chip goes nowhere.
  await a.reload();
  await expect(bar.locator('[data-chip="original"]')).toContainText('Original gelöscht');
  await bar.locator('[data-chip="original"]').click({ force: true });
  await a.waitForTimeout(300);
  expect(chatIdOf(a)).toBe(partial);
  await expect(a.locator(`.ai-chat-item[data-chat="${partial}"] .ai-fork-badge`)).toHaveAttribute('title', 'Fork, Original gelöscht');
});
