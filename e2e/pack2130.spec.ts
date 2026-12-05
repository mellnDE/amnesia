import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch, webSearchIcon } from './web-search';

/**
 * 2.13: folders of Ask AI with presets and their own page (like ChatGPT projects), plus the fixes: shortcuts on
 * QWERTZ, no flash of the server colour, right-click on a group, Spotlight above the vault graph, the graph back on
 * the GPU after the low performance mode, chats and every place of a note in the start page search, typing opens it,
 * the last spot of a note on reopening, the start page without shifting, hover of the input's switches, the
 * sparkle of the highest reasoning level and uninstalling Claude Code.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, opts: { width?: number; height?: number } = {}) {
  const p = await (await browser.newContext({ viewport: { width: opts.width ?? 1400, height: opts.height ?? 900 }, locale: 'de-DE' })).newPage();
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

const createdVaults: string[] = [];
let vaultId = '';

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false }, overview: { typeToSearch: true }, galaxy: { shape: 'spiral', lowPerf: 'off' } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2130', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, queryGeneration: true, mode: 'tool' } });
  const vault = (await api.post('/vaults', { name: 'Obstgarten 2130' })).vault;
  vaultId = vault.id;
  createdVaults.push(vault.id);
  const filler = Array.from({ length: 60 }, (_, i) => `Zeile ${i} mit etwas Text, damit die Notiz lang wird.`).join('\n\n');
  await api.put(`/vaults/${vault.id}/content?path=${encodeURIComponent('Kirschen2130.md')}`, { content: `# Notiz\n\nDie erste Kirschblüte2130 im Garten.\n\n${filler}\n\nIn der Mitte wieder eine Kirschblüte2130.\n\n${filler}\n\nZum Schluss die letzte Kirschblüte2130.` });
});

test.afterAll(async () => {
  for (const id of createdVaults) await api.del(`/vaults/${id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2130')) await api.del(`/admin/ai/connections/${c.id}`);
  // Chats started here and the folders go again (other specs look for "Mock Titel"); the personal AI defaults back.
  const list = await api.get('/ai/chats');
  const folders = list.folders.filter((f: { name: string }) => f.name.startsWith('Projekt 2130')).map((f: { id: string }) => f.id);
  for (const c of list.chats.filter((c: { folderId: string | null }) => c.folderId && folders.includes(c.folderId))) await api.del(`/ai/chats/${c.id}`);
  for (const f of folders) await api.del(`/ai/folders/${f}`);
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false } });
  await api.put('/admin/settings', { defaultAccent: '' });
  await api.patch('/auth/me/settings', { galaxy: { shape: 'server', lowPerf: 'server' }, hotkeys: {} });
});

test('a folder page starts chats right in the folder, with the folder presets as template', async () => {
  const config = await api.get('/ai/config');
  const reasoner = config.models.find((m: { name: string }) => m.name === 'mock-reasoner');
  const folder = (await api.post('/ai/folders', { name: 'Projekt 2130', settings: { modelId: reasoner.id, think: true, effort: 'high', webSearch: true, systemPrompt: 'Antworte knapp.', params: { contextLength: 4096 } } })).folder;
  await page.goto('/#/ai');
  // The name opens the folder page, the arrow only folds.
  const head = page.locator('.ai-folder-head', { hasText: 'Projekt 2130' });
  await head.locator('.ai-folder-chevron').click();
  await expect(page).toHaveURL(/#\/ai$/);
  await head.click();
  await expect(page).toHaveURL(new RegExp(`#/ai/folder/${folder.id}$`));
  await expect(page.locator('.ai-folder-page h1')).toHaveText('Projekt 2130');
  await expect(page.locator('.ai-folder-presets')).toContainText('mock-reasoner · Nachdenken: Hoch · Websuche');
  // The input takes the folder's presets.
  await expect(page.locator('.ai-think')).toHaveClass(/is-on/);
  await expect(page.locator('.ai-think-level')).toHaveText('Hoch');
  await expect(webSearchIcon(page)).toHaveCount(1);
  await expect(page.locator('.ai-model-picker')).toContainText('mock-reasoner');

  await page.locator('.ai-composer textarea').fill('Erste Frage im Ordner');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/ai\/(?!folder)[\w-]+$/);
  const chatId = page.url().split('/').pop()!;
  await expect(page.locator('.ai-msg').last()).toBeVisible();
  const chat = (await api.get(`/ai/chats/${chatId}`)).chat;
  // 2.19 (K3): the folder's instructions apply live from the folder, they are no longer copied into the chat.
  expect(chat).toMatchObject({ folderId: folder.id, modelId: reasoner.id, systemPrompt: '', params: { contextLength: 4096 } });
  await expect(page.locator(`.ai-folder[data-folder="Projekt 2130"] .ai-chat-item[data-chat="${chatId}"]`)).toBeVisible();

  // A chat outside the folder: the input gets its own choices back.
  // (the default model does not think: no thinking switch at all).
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).first().click();
  await expect(page.locator('.ai-model-picker')).toContainText('mock-model');
  await expect(page.locator('.ai-think')).toHaveCount(0);
  await expect(webSearchIcon(page)).toHaveCount(0);

  // Changing the presets in the dialog leaves the existing chat alone.
  await page.goto(`/#/ai/folder/${folder.id}`);
  await expect(page.locator('.ai-folder-chat', { hasText: /./ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Ordner-Einstellungen' }).first().click();
  const dialog = page.locator('.modal');
  await dialog.getByRole('radiogroup', { name: 'Websuche' }).getByRole('radio', { name: 'Aus' }).click();
  await expect.poll(async () => (await api.get('/ai/chats')).folders.find((f: { id: string }) => f.id === folder.id).settings.webSearch).toBe(false);
  await dialog.getByRole('button', { name: 'Fertig' }).click();
  await expect(webSearchIcon(page)).toHaveCount(0);
  expect((await api.get(`/ai/chats/${chatId}`)).chat.systemPrompt).toBe('');
  // Right-click on the folder: new chat and settings.
  await head.click({ button: 'right' });
  await expect(page.locator('.context-menu')).toContainText('Neuer Chat im Ordner');
  await expect(page.locator('.context-menu')).toContainText('Ordner-Einstellungen …');
  await page.keyboard.press('Escape');
});

test('text typed while a chat still loads is not lost when the input is swapped', async () => {
  const chat = (await api.post('/ai/chats', { title: 'Langsam 2130' })).chat;
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(`**/api/v1/ai/chats/${chat.id}`, async (route) => {
    if (route.request().method() === 'GET') await held;
    await route.continue();
  });
  await page.goto('/#/');
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Schon getippt');
  release();
  // The empty chat shows its centred input instead of the loading one: the text moved along.
  await expect(page.locator('.ai-empty .ai-composer textarea')).toHaveValue('Schon getippt');
  await page.unroute(`**/api/v1/ai/chats/${chat.id}`);
  await api.del(`/ai/chats/${chat.id}`);
});

test('the highest reasoning level sparkles, the switches hover alike inside their outline', async () => {
  await page.goto('/#/ai');
  await page.locator('.ai-model-picker').click();
  await page.locator('.context-menu').getByText('mock-reasoner').click();
  if (!(await page.locator('.ai-think').evaluate((e) => e.classList.contains('is-on')))) await page.locator('.ai-think-main').click();
  await setWebSearch(page, true);
  const chip = page.locator('.ai-tools-chip');
  // The thinking button's hover stays inside the pill (no leaking margin) and tints like the tools chip.
  await page.locator('.ai-think-main').hover();
  const main = await page.locator('.ai-think-main').evaluate((e) => ({ ml: getComputedStyle(e).marginLeft, bg: getComputedStyle(e).backgroundColor }));
  expect(main.ml).toBe('0px');
  expect(main.bg).not.toBe('rgba(0, 0, 0, 0)');
  const rest = await chip.evaluate((e) => getComputedStyle(e).backgroundColor);
  await chip.hover();
  await expect.poll(() => chip.evaluate((e) => getComputedStyle(e).backgroundColor)).not.toBe(rest);

  await page.locator('.ai-think-more').click();
  await page.locator('.ai-think-names button').last().click();
  await page.locator('.ai-think-more').click();
  await expect(page.locator('.ai-effort-track')).toHaveClass(/is-max/);
  await expect(page.locator('.ai-effort-track .ai-effort-sparkles')).toBeVisible();
  // The button shows it too: gradient ring, tint and stars.
  await expect(page.locator('.ai-think')).toHaveClass(/is-max/);
  await expect.poll(() => page.locator('.ai-think').evaluate((e) => Number(getComputedStyle(e, '::before').opacity))).toBeGreaterThan(0.9);
  // The animated gradient fades in over the fill.
  await expect.poll(() => page.locator('.ai-effort-track').evaluate((e) => Number(getComputedStyle(e, '::before').opacity))).toBeGreaterThan(0.9);
  // Another level: the thumb glides there instead of jumping.
  const thumbX = () => page.locator('.ai-effort-thumb').evaluate((e) => e.getBoundingClientRect().x);
  const from = await thumbX();
  await page.locator('.ai-think-names button').first().click({ noWaitAfter: true });
  await page.locator('.ai-think-more').click();
  await expect(page.locator('.ai-effort-track')).not.toHaveClass(/is-max/);
  await expect(page.locator('.ai-think')).not.toHaveClass(/is-max/);
  await expect.poll(thumbX).toBeLessThan(from - 100);
  await page.keyboard.press('Escape');
});

test('a shortcut recorded on QWERTZ keeps the letter that is printed on the key', async () => {
  await page.goto('/');
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Tastenkürzel', exact: true }).click();
  await page.locator('.hotkey-row[data-command="group.new"] .hotkey-chip').click();
  await expect(page.locator('.hotkey-row[data-command="group.new"] .hotkey-chip')).toHaveText('Taste drücken …');
  // German keyboard: the key labelled Z sends code KeyY.
  await page.evaluate((meta) => {
    const ev = new KeyboardEvent('keydown', { key: 'z', code: 'KeyY', metaKey: meta, ctrlKey: !meta, altKey: true, shiftKey: false, bubbles: true, cancelable: true });
    window.dispatchEvent(ev);
  }, mod === 'Meta');
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.hotkeys['group.new']).toBe('Mod+Alt+Z');
  await page.keyboard.press('Escape');
  await api.patch('/auth/me/settings', { hotkeys: {} });
});

test('the start page: typing opens the search with chats and every place of a note; right-click on a group', async () => {
  await page.goto('/');
  await expect(page.locator('[data-vault]').first()).toBeVisible();
  await page.mouse.click(5, 400);
  await page.keyboard.type('kirschblüte2130', { delay: 20 });
  await expect(page.locator('.overview-search input')).toHaveValue('kirschblüte2130');
  const group = page.locator('.search-hit-group[data-path="Kirschen2130.md"]');
  await expect(group.locator('.search-hit')).toHaveCount(3);
  await expect(group.locator('.search-hit-count')).toHaveText('3');
  await expect(page.locator('.overview-search-results h3', { hasText: 'KI-Chats' })).toBeVisible();
  // The second place opens the note right there.
  await group.locator('.search-hit-place').first().click();
  await expect(page).toHaveURL(/Kirschen2130\.md$/);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe('Kirschblüte2130');
  await expect(page.locator('.cm-activeLine')).toContainText('In der Mitte wieder');

  await page.goto('/');
  const head = page.locator('.vault-section-head').first();
  await head.locator('h2').click({ button: 'right' });
  await expect(page.locator('.context-menu')).toContainText('Darstellung');
  await expect(page.locator('.context-menu')).toContainText('Sortierung');
  await page.keyboard.press('Escape');
});

test('reopening a vault continues at the same spot of the last note', async () => {
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Kirschen2130.md')}`);
  await expect(page.locator('.cm-content')).toContainText('Notiz');
  await page.waitForTimeout(500);
  await page.locator('.cm-scroller').evaluate((s) => (s.scrollTop = 1600));
  await page.waitForTimeout(600);
  const before = await page.locator('.cm-scroller').evaluate((s) => s.scrollTop);
  expect(before).toBeGreaterThan(1000);
  await page.goto('/');
  await page.locator(`[data-vault="${vaultId}"]`).first().click();
  await expect(page).toHaveURL(/Kirschen2130\.md$/);
  await expect.poll(() => page.locator('.cm-scroller').evaluate((s) => s.scrollTop)).toBeGreaterThan(before - 60);
  await page.reload();
  await expect.poll(() => page.locator('.cm-scroller').evaluate((s) => s.scrollTop)).toBeGreaterThan(before - 60);
});

test('the start page stands still when coming back from a vault', async () => {
  await page.goto('/');
  await expect(page.locator('[data-vault]').first()).toBeVisible();
  await page.locator(`[data-vault="${vaultId}"]`).first().click();
  await expect(page.locator('.workspace')).toBeVisible();
  // The pointer away from the card (its hover lifts it by a pixel).
  await page.mouse.move(5, 880);
  await page.waitForTimeout(800);
  const samples = await page.evaluate(async () => {
    const out: string[] = [];
    location.hash = '#/';
    const t0 = performance.now();
    await new Promise<void>((res) => {
      const tick = () => {
        const el = document.querySelector('[data-vault]');
        if (el) {
          const r = el.getBoundingClientRect();
          out.push(`${Math.round(r.x)},${Math.round(r.y)}`);
        }
        if (performance.now() - t0 < 1500) requestAnimationFrame(tick);
        else res();
      };
      requestAnimationFrame(tick);
    });
    return out;
  });
  expect(samples.length).toBeGreaterThan(10);
  expect([...new Set(samples)]).toEqual([samples[0]]);
});

test('Spotlight lies above the vault graph; the graph stays on the GPU after the low performance mode', async () => {
  await page.goto('/');
  await expect(page.locator('[data-vault]').first()).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+G`);
  const canvas = page.locator('.vault-galaxy canvas.galaxy-canvas');
  await expect(canvas).toHaveAttribute('data-gpu', '1');
  await page.keyboard.press(`${mod}+Shift+K`);
  await expect(page.locator('.spotlight input')).toBeFocused();
  const onTop = await page.evaluate(() => {
    const r = document.querySelector('.spotlight')!.getBoundingClientRect();
    return !!document.elementFromPoint(r.left + r.width / 2, r.top + 20)?.closest('.spotlight');
  });
  expect(onTop).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.spotlight')).toHaveCount(0);
  await page.keyboard.press(`${mod}+,`);
  await page.locator('.settings-nav').getByRole('button', { name: 'Graph-Ansicht', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Leistungsmodus' }).getByRole('radio', { name: 'An', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-gpu', '0');
  await page.getByRole('radiogroup', { name: 'Leistungsmodus' }).getByRole('radio', { name: 'Aus', exact: true }).click();
  await expect(canvas).toHaveAttribute('data-gpu', '1');
  await page.keyboard.press('Escape');
  await expect(page.locator('.vault-galaxy canvas.galaxy-layer').nth(1)).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a reload keeps the own accent while the settings load (no flash of the server colour)', async ({ browser }) => {
  await api.put('/admin/settings', { defaultAccent: '#e11d48' });
  await api.patch('/auth/me/settings', { appearance: { accent: '' } });
  const p = await login(browser);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await p.route('**/api/v1/auth/me/settings', async (route) => {
    await held;
    await route.continue();
  });
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(800);
  expect(await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim())).not.toBe('#e11d48');
  release();
  await p.context().close();
  await api.put('/admin/settings', { defaultAccent: '' });
});

test('Claude Code can be uninstalled in the administration', async () => {
  const conn = (await api.post('/admin/ai/connections', { name: 'Claude 2130', type: 'claude-code', baseUrl: 'https://claude.ai' })).connection;
  await api.post('/admin/ai/claude-code/install');
  await expect.poll(async () => (await api.get('/admin/ai/claude-code')).installed, { timeout: 30_000 }).toBeTruthy();
  await page.goto('/#/admin/ki/verbindungen');
  const panel = page.getByTestId('claude-code').first();
  await panel.getByRole('button', { name: 'Claude Code deinstallieren' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Deinstallieren' }).click();
  await expect(panel).toContainText('nicht installiert');
  expect((await api.get('/admin/ai/claude-code')).installed).toBeNull();
  await api.del(`/admin/ai/connections/${conn.id}`);
});
