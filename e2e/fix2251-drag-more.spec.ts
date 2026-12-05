import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25.1, Nutzerpunkt 1 „Verschieben überall wie bei den Vault-Karten“ – the places that had no E2E test with a look at
 * the drag itself: AI folders in the AI sidebar, the presets manager (KI › Chat-Einstellungen › Presets …) and the
 * widgets of the start page (edit mode). Each one: a lifted ghost with a shadow (scale 1.04), the item as the gap with
 * the accent border, the others slide (inline translate, 0.2 s), the dropped item lights up, Escape cancels, the order
 * is stored (API / after a reload).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const CONNECTION = 'Mock Ziehen 2251 mehr';
let page: Page;
let aiBefore: { enabled: boolean } | null = null;
let homeBefore: unknown = null;
const foldersMade: string[] = [];
const presetsMade: string[] = [];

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

/**
 * Notes what happens to the items during a drag: which ones got an inline translate (also a FLIP that is set and
 * cleared in one go – the old value of the style counts) and which ones lit up after the drop.
 */
const record = (p: Page) =>
  p.evaluate(() => {
    const w = window as unknown as { __mo?: MutationObserver; __rec: { slid: string[]; dropped: string[] } };
    w.__mo?.disconnect();
    const rec = { slid: [] as string[], dropped: [] as string[] };
    w.__rec = rec;
    const key = (el: Element) => el.getAttribute('data-reorder-key') ?? el.getAttribute('data-reorder-id') ?? '';
    const moved = (v: string) => /translate\(/.test(v) && !/translate\(0px(, 0px)?\)/.test(v);
    w.__mo = new MutationObserver((ms) => {
      for (const m of ms) {
        const el = m.target as HTMLElement;
        if (!key(el) || el.classList.contains('reorder-ghost')) continue;
        if (m.attributeName === 'style' && (moved(el.style.transform) || moved(/transform:\s*([^;]+)/.exec(m.oldValue ?? '')?.[1] ?? '')) && !rec.slid.includes(key(el))) rec.slid.push(key(el));
        if (m.attributeName === 'data-reorder' && el.getAttribute('data-reorder') === 'dropped' && !rec.dropped.includes(key(el))) rec.dropped.push(key(el));
      }
    });
    w.__mo.observe(document.body, { attributes: true, attributeFilter: ['style', 'data-reorder'], attributeOldValue: true, subtree: true });
  });
const recorded = (p: Page) => p.evaluate(() => (window as unknown as { __rec: { slid: string[]; dropped: string[] } }).__rec);

/** Presses `from` at its middle, moves in steps to the point `at` gives and – after `during` – lets go. */
async function drag(p: Page, from: Locator, to: Locator, at: (b: { x: number; y: number; width: number; height: number }) => [number, number], during?: () => Promise<void>) {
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

/** The ghost looks like the one of a vault card: lifted (shadow), slightly larger. */
async function expectLifted(ghost: Locator) {
  await expect(ghost).toHaveCount(1);
  await expect(ghost).toHaveAttribute('aria-hidden', 'true');
  await expect(ghost).toHaveCSS('scale', '1.04');
  expect(await ghost.evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe('none');
}

/** The gap: accent frame (inset shadow), its content hidden. */
async function expectGap(item: Locator) {
  await expect(item).toHaveAttribute('data-reorder', 'placeholder');
  expect(await item.evaluate((el) => getComputedStyle(el).boxShadow)).toContain('inset');
  expect(await item.evaluate((el) => (el.firstElementChild ? getComputedStyle(el.firstElementChild).visibility : 'hidden'))).toBe('hidden');
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  homeBefore = (await api.get(page, '/auth/me/settings')).settings.home;
  aiBefore = (await api.get(page, '/admin/ai')).settings;
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post(page, '/admin/ai/connections', { name: CONNECTION, type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(page, `/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(page, `/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put(page, '/admin/ai/settings', { enabled: true });
});

test.afterAll(async () => {
  if (!page) return;
  for (const id of foldersMade) await api.del(page, `/ai/folders/${id}`);
  for (const id of presetsMade) await api.del(page, `/ai/presets/${id}`);
  if (homeBefore) await api.patch(page, '/auth/me/settings', { home: homeBefore });
  for (const c of ((await api.get(page, '/admin/ai')).connections ?? []).filter((c: { name: string }) => c.name === CONNECTION)) await api.del(page, `/admin/ai/connections/${c.id}`);
  if (aiBefore) await api.put(page, '/admin/ai/settings', { enabled: aiBefore.enabled });
  await page.context().close();
});

test('AI sidebar: a folder moves by its head like a vault card (ghost, gap, the others slide, it lights up); Escape cancels; kept after a reload', async () => {
  for (const name of ['Zieh Eins 2251', 'Zieh Zwei 2251', 'Zieh Drei 2251']) foldersMade.push((await api.post(page, '/ai/folders', { name })).folder.id);
  const others = ((await api.get(page, '/ai/folders')).folders as { id: string }[]).map((f) => f.id).filter((id) => !foldersMade.includes(id));
  await api.put(page, '/ai/folders/order', { ids: [...foldersMade, ...others] });
  await page.goto('/#/ai');
  await page.reload();
  const names = async () => (await page.locator('.ai-folders > .ai-folder .ai-folder-name').allTextContents()).filter((n) => n.startsWith('Zieh ') && n.endsWith(' 2251'));
  await expect.poll(names).toEqual(['Zieh Eins 2251', 'Zieh Zwei 2251', 'Zieh Drei 2251']);
  const folder = (n: string) => page.locator('.ai-folders > .ai-folder[data-reorder-key]', { hasText: n });
  const head = (n: string) => folder(n).locator('.ai-folder-head');
  const [eins, zwei] = foldersMade;

  await record(page);
  await drag(
    page,
    head('Zieh Drei 2251'),
    head('Zieh Eins 2251'),
    (b) => [b.x + 40, b.y + 2],
    async () => {
      await expectLifted(page.locator('.ai-folders > .reorder-ghost'));
      // The ghost is no second folder for tests and screen readers.
      await expect(page.locator('.ai-folders > .ai-folder[data-reorder-key]', { hasText: 'Zieh Drei 2251' })).toHaveCount(1);
      await expectGap(folder('Zieh Drei 2251'));
      await expect(page.locator('.ai-folders')).toHaveAttribute('data-reordering', '');
      await expect.poll(() => folder('Zieh Eins 2251').evaluate((el) => el.style.transform)).toMatch(/translate\(0px, \d/);
      await expect(folder('Zieh Eins 2251')).toHaveCSS('transition-duration', '0.2s');
    },
  );
  await expect.poll(names).toEqual(['Zieh Drei 2251', 'Zieh Eins 2251', 'Zieh Zwei 2251']);
  await expect(folder('Zieh Drei 2251')).toHaveAttribute('data-reorder', 'dropped');
  await expect(page.locator('.reorder-ghost')).toHaveCount(0);
  expect((await recorded(page)).slid).toEqual(expect.arrayContaining([eins, zwei]));
  // The drop did not open the folder page.
  expect(page.url()).toMatch(/#\/ai$/);
  await expect.poll(async () => ((await api.get(page, '/ai/folders')).folders as { name: string }[]).map((f) => f.name).filter((n) => n.endsWith(' 2251'))).toEqual(['Zieh Drei 2251', 'Zieh Eins 2251', 'Zieh Zwei 2251']);

  // Escape: the ghost goes, the others slide back, nothing is saved.
  await drag(page, head('Zieh Zwei 2251'), head('Zieh Drei 2251'), (b) => [b.x + 40, b.y + 2], async () => {
    await expect(page.locator('.ai-folders > .reorder-ghost')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.ai-folders > .reorder-ghost')).toHaveCount(0);
  });
  await expect(page.locator('[data-reorder="placeholder"]')).toHaveCount(0);
  await expect.poll(names).toEqual(['Zieh Drei 2251', 'Zieh Eins 2251', 'Zieh Zwei 2251']);
  await page.reload();
  await expect.poll(names).toEqual(['Zieh Drei 2251', 'Zieh Eins 2251', 'Zieh Zwei 2251']);
});

/** KI › Chat-Einstellungen › „Presets …“ (or „Bearbeiten …“ while a preset is chosen) opens the manager. */
async function openPresets(p: Page) {
  await p.goto('/#/ai');
  await p.reload();
  await p.getByRole('button', { name: 'Chat-Einstellungen' }).click();
  await p.getByRole('dialog').getByRole('button', { name: /^(Presets|Bearbeiten) …$/ }).click();
  const manager = p.getByRole('dialog', { name: 'Presets' });
  await expect(manager.locator('.ai-presets-list')).toBeVisible();
  // (The dialog's opening animation: measured once it stands still.)
  await expect.poll(() => manager.evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length)).toBe(0);
  return manager;
}

test('presets manager: a preset moves like a vault card (ghost, gap, the others slide, it lights up); the order is stored; Escape cancels the drag', async () => {
  for (const name of ['Preset Eins 2251', 'Preset Zwei 2251', 'Preset Drei 2251']) presetsMade.push((await api.post(page, '/ai/presets', { name, systemPrompt: name })).preset.id);
  const others = ((await api.get(page, '/ai/presets')).presets as { id: string }[]).map((p) => p.id).filter((id) => !presetsMade.includes(id));
  await api.put(page, '/ai/presets/order', { ids: [...presetsMade, ...others] });
  const manager = await openPresets(page);
  const names = async () => (await manager.locator('.ai-presets-list > .ai-presets-item b').allTextContents()).filter((n) => n.endsWith(' 2251'));
  const stored = async () => ((await api.get(page, '/ai/presets')).presets as { name: string }[]).map((p) => p.name).filter((n) => n.endsWith(' 2251'));
  await expect.poll(names).toEqual(['Preset Eins 2251', 'Preset Zwei 2251', 'Preset Drei 2251']);
  const item = (n: string) => manager.locator('.ai-presets-list > .ai-presets-item[data-reorder-key]', { hasText: n });
  const [eins, zwei] = presetsMade;

  await record(page);
  await drag(
    page,
    item('Preset Drei 2251'),
    item('Preset Eins 2251'),
    (b) => [b.x + 40, b.y + 2],
    async () => {
      await expectLifted(manager.locator('.ai-presets-list > .reorder-ghost'));
      // No second option for screen readers (the copy has no role).
      expect(await manager.locator('.ai-presets-list > .reorder-ghost').getAttribute('role')).toBeNull();
      await expect(manager.locator('.ai-presets-list > [role="option"]')).toHaveCount(await manager.locator('.ai-presets-list > .ai-presets-item[data-reorder-key]').count());
      await expectGap(item('Preset Drei 2251'));
      await expect.poll(() => item('Preset Eins 2251').evaluate((el) => el.style.transform)).toMatch(/translate\(0px, \d/);
      await expect(item('Preset Eins 2251')).toHaveCSS('transition-duration', '0.2s');
    },
  );
  await expect.poll(names).toEqual(['Preset Drei 2251', 'Preset Eins 2251', 'Preset Zwei 2251']);
  await expect(item('Preset Drei 2251')).toHaveAttribute('data-reorder', 'dropped');
  await expect(manager.locator('.reorder-ghost')).toHaveCount(0);
  expect((await recorded(page)).slid).toEqual(expect.arrayContaining([eins, zwei]));
  await expect.poll(stored).toEqual(['Preset Drei 2251', 'Preset Eins 2251', 'Preset Zwei 2251']);

  // Escape during the drag: nothing moves, nothing is saved.
  await drag(page, item('Preset Zwei 2251'), item('Preset Drei 2251'), (b) => [b.x + 40, b.y + 2], async () => {
    await expect(manager.locator('.ai-presets-list > .reorder-ghost')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('.ai-presets-list > .reorder-ghost')).toHaveCount(0);
  });
  await expect(page.locator('[data-reorder="placeholder"]')).toHaveCount(0);
  await expect.poll(stored).toEqual(['Preset Drei 2251', 'Preset Eins 2251', 'Preset Zwei 2251']);
  await page.keyboard.press('Escape').catch(() => {});
});

test('presets manager: Escape during a drag cancels only the drag, the dialog stays open (like the views menu)', async () => {
  // Found in the check of Nutzerpunkt 1 (2.25.1): the Modal's Escape closed the whole dialog too – now it leaves Escape
  // to the drag while `html[data-reorder-active]` is set (as ContextMenu does).
  const manager = await openPresets(page);
  const item = (n: string) => manager.locator('.ai-presets-list > .ai-presets-item[data-reorder-key]', { hasText: n });
  await expect(item('Preset Zwei 2251')).toBeVisible();
  await drag(page, item('Preset Zwei 2251'), item('Preset Drei 2251'), (b) => [b.x + 40, b.y + 2], async () => {
    await expect(manager.locator('.ai-presets-list > .reorder-ghost')).toHaveCount(1);
    await page.keyboard.press('Escape');
  });
  await expect(manager).toBeVisible({ timeout: 1500 });
  await page.keyboard.press('Escape');
});

test('start page widgets: a widget moves like a vault card (ghost, gap, the others slide, it lights up); Escape cancels; kept after a reload', async () => {
  const W = [
    { id: 'greeting', type: 'greeting', enabled: true, size: 'medium', config: {} },
    { id: 'clock', type: 'clock', enabled: true, size: 'medium', config: {} },
    { id: 'weather', type: 'weather', enabled: false, size: 'medium', config: {} },
  ];
  await api.patch(page, '/auth/me/settings', { home: { enabled: true, hideWidgetsOnSearch: true, replaceWidgetsWithSearch: false, widgets: W } });
  await page.goto('/');
  await page.reload();
  const widgets = page.locator('.home-widgets');
  await widgets.hover();
  await page.getByRole('button', { name: 'Widgets anpassen' }).click();
  const order = () => widgets.locator('.widget-grid > [data-reorder-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-reorder-id')));
  const stored = async () => ((await api.get(page, '/auth/me/settings')).settings.home.widgets as { id: string }[]).map((w) => w.id);
  await expect.poll(order).toEqual(['greeting', 'clock', 'weather']);
  const widget = (id: string) => widgets.locator(`.widget-grid > [data-reorder-id="${id}"]`);
  const handle = (id: string) => widget(id).getByRole('button', { name: /verschieben$/ });

  await record(page);
  await drag(
    page,
    handle('clock'),
    widget('greeting'),
    (b) => [b.x + 30, b.y + b.height / 2],
    async () => {
      await expectLifted(widgets.locator('.widget-grid > .reorder-ghost'));
      await expectGap(widget('clock'));
      // The live order already shows the gap in front.
      await expect.poll(order).toEqual(['clock', 'greeting', 'weather']);
      await expect(page.locator('html')).toHaveAttribute('data-reorder-active', '');
    },
  );
  await expect(widget('clock')).toHaveAttribute('data-reorder', 'dropped');
  await expect(widgets.locator('.reorder-ghost')).toHaveCount(0);
  // The others slid to their new places (FLIP: an inline translate, cleared again).
  expect((await recorded(page)).slid).toContain('greeting');
  await expect.poll(stored).toEqual(['clock', 'greeting', 'weather']);

  // Escape: everything back, nothing saved, the edit mode stays.
  await drag(page, handle('weather'), widget('clock'), (b) => [b.x + 30, b.y + b.height / 2], async () => {
    await expect(widgets.locator('.widget-grid > .reorder-ghost')).toHaveCount(1);
    await page.keyboard.press('Escape');
  });
  await expect(widgets.locator('.reorder-ghost')).toHaveCount(0);
  await expect(page.locator('[data-reorder="placeholder"]')).toHaveCount(0);
  await expect.poll(order).toEqual(['clock', 'greeting', 'weather']);
  await expect(page.getByRole('button', { name: 'Fertig' })).toBeVisible();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await page.reload();
  await expect.poll(stored).toEqual(['clock', 'greeting', 'weather']);
  await expect(widgets.locator('[data-reorder-id]').first()).toHaveAttribute('data-reorder-id', 'clock');
});
