import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.24 "Tabs verschieben", variant A, as one shared building block (lib/reorder.ts): a tab, a vault card on the start
 * page and an app in "Meine Apps" are dragged by pointer – the item lifts as a ghost and follows, its slot stays as a
 * gap, the others slide aside; on drop the order is saved (still there after a reload) and the item lights up. Pinned
 * tabs stay in front. With reduced motion nothing slides (no transition, no highlight), the order still changes.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let page: Page;
let vault = '';
const vaultsMade: string[] = [];
let overviewBefore: { own: { sort: string; layout: string } } | null = null;
let appsBefore = new Set<string>();
let aiBefore: { enabled: boolean } | null = null;
const CONNECTION = 'Mock Ziehen 2240';

const api = {
  get: async (p: Page, url: string) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (p: Page, url: string, data: unknown = {}) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (p: Page, url: string, data: unknown) => (await p.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (p: Page, url: string, data: unknown) => (await p.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (p: Page, url: string) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, extra: BrowserContextOptions = {}) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE', ...extra })).newPage();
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

/** Drags `from` by its middle with real pointer steps to the point `at` gives (from the target's box). */
async function drag(p: Page, from: Locator, to: Locator, at: (b: { x: number; y: number; width: number; height: number }) => [number, number], during?: () => Promise<void>) {
  // In the full run earlier specs leave many vaults: the cards can lie below the window (y 1624 at 900 px), where the
  // mouse presses nothing (2.25.1). Scrolled into view first, like a person would.
  await to.scrollIntoViewIfNeeded();
  await from.scrollIntoViewIfNeeded();
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const [x0, y0] = [a.x + a.width / 2, a.y + a.height / 2];
  const [x1, y1] = at(b);
  await p.mouse.move(x0, y0);
  await p.mouse.down();
  for (let i = 1; i <= 14; i++) await p.mouse.move(x0 + ((x1 - x0) * i) / 14, y0 + ((y1 - y0) * i) / 14);
  if (during) await during();
  await p.mouse.up();
}

const tabs = (p: Page) => p.locator('.tabbar').getByRole('tab');
const ti = (p: Page, name: string) => p.getByRole('treeitem', { name, exact: true });

/** Opens A in the editor, then B, C, D each in a new tab. */
async function openFour(p: Page) {
  await p.goto(`/#/vault/${vault}/A.md`);
  await expect(p.locator('.cm-content').or(p.locator('.reading-view'))).toBeVisible();
  if ((await tabs(p).count()) > 1) {
    await p.locator('.tabbar').getByRole('tab', { selected: true }).click({ button: 'right' });
    await p.getByRole('menuitem', { name: 'Andere Tabs schließen' }).click();
  }
  for (const n of ['B', 'C', 'D']) await ti(p, n).click({ modifiers: [mod] });
  await expect(tabs(p)).toHaveText([/^A/, /^B/, /^C/, /^D/]);
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post(page, '/vaults', { name: 'Ziehen 2240' })).vault.id;
  vaultsMade.push(vault);
  for (const n of ['A', 'B', 'C', 'D']) await api.post(page, `/vaults/${vault}/files`, { path: `${n}.md`, type: 'file', content: `Notiz ${n}\n` });
  overviewBefore = (await api.get(page, '/overview')).overview;
  appsBefore = new Set(((await api.get(page, '/ai/apps')).apps ?? []).map((a: { id: string }) => a.id));
  // "Meine Apps" lives in the AI mode: a mock connection and the AI switched on (set back at the end).
  aiBefore = (await api.get(page, '/admin/ai')).settings;
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post(page, '/admin/ai/connections', { name: CONNECTION, type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(page, `/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(page, `/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put(page, '/admin/ai/settings', { enabled: true });
});

test.afterAll(async () => {
  if (!page) return;
  for (const id of vaultsMade) await api.del(page, `/vaults/${id}`);
  for (const a of (await api.get(page, '/ai/apps')).apps ?? []) if (!appsBefore.has(a.id)) await api.del(page, `/ai/apps/${a.id}`);
  if (overviewBefore) await api.put(page, '/overview', { own: { sort: overviewBefore.own.sort, layout: overviewBefore.own.layout } });
  for (const c of ((await api.get(page, '/admin/ai')).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(page, `/admin/ai/connections/${c.id}`);
  if (aiBefore) await api.put(page, '/admin/ai/settings', { enabled: aiBefore.enabled });
});

test('a tab lifts, the others slide aside, it lands in the gap; pinned tabs stay in front; kept after a reload', async () => {
  await openFour(page);
  // A pinned: D can only move among B, C, D.
  await tabs(page).filter({ hasText: /^A/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Anheften' }).click();
  await expect(tabs(page).first()).toHaveClass(/pinned/);

  const d = tabs(page).filter({ hasText: /^D/ });
  // To the far left (over the pinned tab): it stops at the first place behind it.
  await drag(page, d, tabs(page).first(), (b) => [b.x + 2, b.y + b.height / 2], async () => {
    const ghost = page.locator('.tabbar-scroll > .reorder-ghost');
    await expect(ghost).toBeVisible();
    await expect(ghost).toHaveAttribute('aria-hidden', 'true');
    // The slot stays as a gap (accent frame, content hidden) and has moved; B and C slid to the right.
    await expect(page.locator('.tab[data-reorder="placeholder"]')).toHaveCount(1);
    await expect(page.locator('.tabbar-scroll')).toHaveAttribute('data-reordering', '');
    await expect.poll(() => tabs(page).filter({ hasText: /^B/ }).evaluate((el) => el.style.transform)).toMatch(/translate\(\d/);
    await expect(tabs(page).filter({ hasText: /^B/ })).toHaveCSS('transition-duration', '0.2s');
    // The pinned tab does not move.
    expect(await tabs(page).first().evaluate((el) => el.style.transform)).toBe('');
  });
  await expect(tabs(page)).toHaveText([/^A/, /^D/, /^B/, /^C/]);
  await expect(page.locator('.reorder-ghost')).toHaveCount(0);
  await expect(page.locator('.tab[data-reorder="placeholder"]')).toHaveCount(0);
  await expect(page.locator('.tabbar-scroll')).not.toHaveAttribute('data-reordering', '');
  // The drop did not also open the tab below the pointer.
  await expect(page.locator('.tabbar').getByRole('tab', { selected: true })).toHaveText(/^D/);

  // Back to the right end, past C.
  await drag(page, tabs(page).filter({ hasText: /^D/ }), tabs(page).last(), (b) => [b.x + b.width - 4, b.y + b.height / 2]);
  await expect(tabs(page)).toHaveText([/^A/, /^B/, /^C/, /^D/]);
  // Dragging down out of the bar does nothing but sort: C over B, then far below the bar.
  await drag(page, tabs(page).filter({ hasText: /^C/ }), tabs(page).filter({ hasText: /^B/ }), (b) => [b.x + 6, b.y + 300]);
  await expect(tabs(page)).toHaveText([/^A/, /^C/, /^B/, /^D/]);
  await expect(page.locator('.tab[data-reorder="dropped"]')).toHaveCount(1);

  await page.reload();
  await expect(tabs(page)).toHaveText([/^A/, /^C/, /^B/, /^D/]);
  await expect(tabs(page).first()).toHaveClass(/pinned/);
  // The menu moves slide the same way.
  await tabs(page).filter({ hasText: /^D/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Tab nach links verschieben' }).click();
  await expect(tabs(page)).toHaveText([/^A/, /^C/, /^D/, /^B/]);
  // Unpin again for the next tests.
  await tabs(page).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Lösen' }).click();
});

test('a vault card slides in the grid of the own order; the order is kept after a reload', async () => {
  for (const n of ['Ziehkarte A', 'Ziehkarte B', 'Ziehkarte C']) vaultsMade.push((await api.post(page, '/vaults', { name: n })).vault.id);
  await api.put(page, '/overview', { own: { sort: 'manual', layout: 'grid' } });
  await page.goto('/');
  await page.reload();
  const own = page.getByRole('region', { name: 'Eigene Vaults' });
  const card = (n: string) => own.locator('.vault-card[data-vault]', { hasText: n });
  const mine = async () => (await own.locator('.vault-card[data-vault] h3').allTextContents()).map((s) => s.trim()).filter((s) => s.startsWith('Ziehkarte'));
  await expect.poll(mine).toEqual(['Ziehkarte A', 'Ziehkarte B', 'Ziehkarte C']);

  await drag(page, card('Ziehkarte C'), card('Ziehkarte A'), (b) => [b.x + b.width / 2, b.y + b.height / 2], async () => {
    await expect(own.locator('.vault-grid > .reorder-ghost')).toBeVisible();
    // The ghost is no second card for tests and screen readers.
    await expect(own.locator('[data-vault]', { hasText: 'Ziehkarte C' })).toHaveCount(1);
    await expect(card('Ziehkarte C')).toHaveAttribute('data-reorder', 'placeholder');
    await expect.poll(() => card('Ziehkarte A').evaluate((el) => el.style.transform)).toMatch(/translate/);
  });
  await expect.poll(mine).toEqual(['Ziehkarte C', 'Ziehkarte A', 'Ziehkarte B']);
  // The drop did not open the vault.
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await expect(card('Ziehkarte C')).toHaveAttribute('data-reorder', 'dropped');
  await page.waitForTimeout(400);
  await page.reload();
  await expect.poll(mine).toEqual(['Ziehkarte C', 'Ziehkarte A', 'Ziehkarte B']);
});

test('an app slides in its section of "Meine Apps"; the order is kept after a reload', async () => {
  const view = (title: string) => JSON.stringify({ title, state: { a: 1 }, body: [{ type: 'metric', label: 'Wert', value: '=a', format: 'integer' }] });
  const made: string[] = [];
  for (const title of ['Zieh Eins', 'Zieh Zwei', 'Zieh Drei']) made.push((await api.post(page, '/ai/apps', { title, kind: 'ui', source: view(title) })).app.id);
  const others = ((await api.get(page, '/ai/apps')).apps as { id: string }[]).map((a) => a.id).filter((id) => !made.includes(id));
  await api.put(page, '/ai/apps/order', { ids: [...made, ...others] });
  await page.goto('/');
  await page.evaluate(() => localStorage.removeItem('vault.ai.apps.sort'));
  await page.goto('/#/ai/apps');
  await page.reload();
  await expect(page.getByRole('heading', { name: /Meine Apps/ })).toBeVisible();
  const tile = (n: string) => page.locator('.ai-app-tile[data-app]', { has: page.locator('.ai-app-name', { hasText: new RegExp(`^${n}$`) }) });
  const mine = async () => (await page.locator('.ai-app-tile[data-app] .ai-app-name').allTextContents()).filter((s) => s.startsWith('Zieh '));
  await expect.poll(mine).toEqual(['Zieh Eins', 'Zieh Zwei', 'Zieh Drei']);

  await drag(page, tile('Zieh Drei'), tile('Zieh Eins'), (b) => [b.x + b.width / 2, b.y + b.height / 2], async () => {
    await expect(page.locator('.ai-apps-grid > .reorder-ghost')).toBeVisible();
    await expect(tile('Zieh Drei')).toHaveAttribute('data-reorder', 'placeholder');
  });
  await expect.poll(mine).toEqual(['Zieh Drei', 'Zieh Eins', 'Zieh Zwei']);
  // The drop did not open the app.
  await expect(page.getByRole('heading', { name: /Meine Apps/ })).toBeVisible();
  await expect(tile('Zieh Drei')).toHaveCount(1);
  await page.reload();
  await expect.poll(mine).toEqual(['Zieh Drei', 'Zieh Eins', 'Zieh Zwei']);
});

test('with reduced motion nothing slides or lights up, the order still changes', async ({ browser }) => {
  const p = await login(browser, { reducedMotion: 'reduce' });
  await openFour(p);
  await drag(p, tabs(p).filter({ hasText: /^D/ }), tabs(p).first(), (b) => [b.x + 2, b.y + b.height / 2], async () => {
    // The gap is there at once, the others moved without a transition.
    await expect(p.locator('.tab[data-reorder="placeholder"]')).toHaveCount(1);
    await expect(tabs(p).filter({ hasText: /^A/ })).toHaveCSS('transition-duration', '0s');
    expect(await tabs(p).filter({ hasText: /^A/ }).evaluate((el) => el.style.transform)).toMatch(/translate/);
  });
  // No glide: the order is there right away, without the highlight.
  await expect(tabs(p)).toHaveText([/^D/, /^A/, /^B/, /^C/], { timeout: 150 });
  await expect(p.locator('[data-reorder="dropped"]')).toHaveCount(0);
  await p.context().close();
});
