import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.13.1: the reasoning gradient without a jump, the AI page fading in once, the folder page's input where a new chat
 * has it, the account at the bottom left of Ask AI with the rail matching the column, the header buttons in fixed
 * places, the status galaxy, the greeting's icon on its line, a memory that keeps only what the user says about
 * themselves, overview ↔ archive without a zoom, reading view and editor at the same place, side columns that can be
 * dragged wider.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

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

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2131', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true });
  // A vault with folders and notes for the columns and the reading view.
  const vault = (await api.post('/vaults', { name: 'Garten 2131' })).vault;
  createdVaults.push(vault.id);
  for (const path of ['Beete/Tomaten.md', 'Beete/Bohnen.md', 'Beete/Kräuter/Basilikum.md', 'Obst/Kirschen.md', 'Plan.md']) await api.put(`/vaults/${vault.id}/content?path=${encodeURIComponent(path)}`, { content: `# ${path}` });
  await page.reload();
});

test.afterAll(async () => {
  for (const id of createdVaults) await api.del(`/vaults/${id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2131')) await api.del(`/admin/ai/connections/${c.id}`);
  const list = await api.get('/ai/chats');
  const folders = list.folders.filter((f: { name: string }) => f.name.startsWith('Projekt 2131')).map((f: { id: string }) => f.id);
  for (const c of list.chats.filter((c: { folderId: string | null; title: string | null }) => (c.folderId && folders.includes(c.folderId)) || c.title === 'Mock Titel')) await api.del(`/ai/chats/${c.id}`);
  for (const f of folders) await api.del(`/ai/folders/${f}`);
  await api.del('/ai/memories');
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false, memoryAuto: false } });
  await page.evaluate(() => ['vault.width.left', 'vault.width.right', 'ai.sidebar.width'].forEach((k) => localStorage.removeItem(k)));
});

test('the gradient of the highest reasoning level runs on without a jump', async () => {
  await page.goto('/#/ai');
  await page.locator('.ai-model-picker').click();
  await page.locator('.context-menu').getByText('mock-reasoner').click();
  if (!(await page.locator('.ai-think').evaluate((e) => e.classList.contains('is-on')))) await page.locator('.ai-think-main').click();
  await page.locator('.ai-think-more').click();
  await page.locator('.ai-think-names button').last().click();
  await expect(page.locator('.ai-think')).toHaveClass(/is-max/);
  // One loop moves the image by exactly one tile (twice as wide as the element): the end looks like the start.
  const at = (ms: number) =>
    page.evaluate((ms) => {
      for (const a of document.getAnimations()) if ((a as CSSAnimation).animationName === 'ai-effort-flow') (a.pause(), (a.currentTime = ms));
      const s = getComputedStyle(document.querySelector('.ai-think')!, '::before');
      return { size: s.backgroundSize, pos: parseFloat(s.backgroundPosition) };
    }, ms);
  const start = await at(0);
  const end = await at(7000 - 0.01);
  expect(start.size.startsWith('200%')).toBe(true);
  expect(start.pos).toBe(0);
  expect(end.pos).toBeCloseTo(-200, 0);
  await page.keyboard.press('Escape');
  await api.patch('/auth/me/settings', { ai: { think: false } });
});

test('the AI page fades in once when it opens', async () => {
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  const lowest = await page.evaluate(
    () =>
      new Promise<number>((done) => {
        // Once fully in, the page must not fade in a second time (it did when the screen transition ended).
        let min = 1;
        let shown = false;
        const t0 = performance.now();
        const tick = () => {
          const el = document.querySelector('.ai-page');
          const o = el ? Number(getComputedStyle(el).opacity) : 0;
          if (shown) min = Math.min(min, o);
          else if (o > 0.99) shown = true;
          if (performance.now() - t0 < 1400) requestAnimationFrame(tick);
          else done(shown ? min : -1);
        };
        requestAnimationFrame(tick);
        location.hash = '#/ai';
      }),
  );
  expect(lowest).toBeGreaterThan(0.95);
});

test('a folder page puts the input where a new chat has it, and finds a folder made elsewhere', async () => {
  await page.goto('/#/ai');
  const top = () => page.locator('.ai-composer').evaluate((e) => Math.round(e.getBoundingClientRect().top));
  // 2.19 (K3, as in the preview): the cards "Wissen" and "Anweisungen" stand between the title and the input and push
  // it down by design. Without them the input sits where a new chat has it (the title takes the greeting's place).
  const topWithoutProject = () =>
    page.locator('.ai-folder-page').evaluate((p) => {
      const project = p.querySelector<HTMLElement>('.ai-project')!;
      project.style.display = 'none';
      const t = Math.round(p.querySelector('.ai-composer')!.getBoundingClientRect().top);
      project.style.display = '';
      return t;
    });
  await expect(page.locator('.ai-empty .ai-composer')).toBeVisible();
  await page.waitForTimeout(400);
  const fresh = await top();
  // Made after the page loaded its list (another tab): the folder page still finds it.
  const folder = (await api.post('/ai/folders', { name: 'Projekt 2131' })).folder;
  await page.goto(`/#/ai/folder/${folder.id}`);
  await expect(page.locator('.ai-folder-page h1')).toHaveText('Projekt 2131');
  await page.waitForTimeout(400);
  const project = await page.locator('.ai-project').boundingBox();
  expect(project!.y).toBeGreaterThan((await page.locator('.ai-folder-page h1').boundingBox())!.y);
  expect(project!.y + project!.height).toBeLessThanOrEqual(await top());
  expect(Math.abs((await topWithoutProject()) - fresh)).toBeLessThanOrEqual(4);
  for (let i = 0; i < 3; i++) await api.post('/ai/chats', { title: `Chat ${i}`, folderId: folder.id });
  await page.reload();
  await expect(page.locator('.ai-folder-chat')).toHaveCount(3);
  await page.waitForTimeout(400);
  // 2.23: with chats the head sits at the top (no centring, no invisible placeholders) and the list follows right
  // below the input (28 px), in the visible area (e2e/pack2230-folder.spec.ts checks it in detail).
  const head = await page.locator('.ai-folder-chats h2').evaluate((e) => e.getBoundingClientRect().top);
  const composerBottom = await page.locator('.ai-folder-hero .ai-composer').evaluate((e) => e.getBoundingClientRect().bottom);
  expect(head).toBeLessThan(860);
  expect(head - composerBottom).toBeLessThan(80);
  for (const el of await page.locator('.ai-folder-hero .is-placeholder').all()) await expect(el).toBeHidden();
});

test('the Ask AI column is laid out like the Claude app: folded, every icon stays where it was', async () => {
  await page.goto('/#/ai');
  const profile = page.locator('.ai-sidebar-foot .ai-profile');
  const gear = page.locator('.ai-sidebar-foot [aria-label="Einstellungen"]');
  const me = (await api.get('/auth/me')).user;
  await expect(profile).toContainText(me.displayName);
  // Settings as a row right above the account.
  const [g, p] = [await gear.boundingBox(), await profile.boundingBox()];
  expect(Math.round(g!.x)).toBe(Math.round(p!.x));
  expect(p!.y).toBeGreaterThan(g!.y + g!.height - 1);
  // The icons of the column (collapse, start page, new chat, search, archive, my apps (2.20), settings, picture) …
  const icons = async (root: string) =>
    page.evaluate(
      (root) =>
        [...document.querySelectorAll(`${root} .ai-sidebar-top button, ${root} .ai-sidebar-nav > *, ${root} .ai-sidebar-foot > *`)].map((el) => {
          const r = (el.querySelector('svg, .avatar') ?? el).getBoundingClientRect();
          return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)];
        }),
      root,
    );
  const column = await icons('.ai-sidebar');
  // 2.22: "Geplante Aufgaben" right below "Meine Apps" (9 instead of 8); 2.23: "Dateien" (was "Bilder", only with the
  // image generation) shows with uploads too (10).
  expect(column).toHaveLength(10);
  const order = (root: string) => page.locator(`${root} .ai-sidebar-nav > button`).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  const after = (names: string[]) => names[names.indexOf('Meine Apps') + 1];
  expect(after(await order('.ai-sidebar'))).toMatch(/^Geplante Aufgaben/);
  // … stay exactly where they are in the rail: folding and unfolding is the same button in the same place.
  await page.locator('.ai-sidebar-toggle').click();
  await expect(page.locator('.ai-sidebar.is-rail .ai-profile')).toBeVisible();
  expect(await icons('.ai-sidebar.is-rail')).toEqual(column);
  expect(after(await order('.ai-sidebar.is-rail'))).toMatch(/^Geplante Aufgaben/);
  // The rail's archive opens the column with the archive.
  await page.locator('.ai-sidebar.is-rail').getByRole('button', { name: 'Archiv' }).click();
  await expect(page.locator('.ai-sidebar:not(.is-rail) .ai-group-label', { hasText: 'Archiv' })).toBeVisible();
  await page.locator('.ai-sidebar-nav').getByRole('button', { name: 'Archiv' }).click();
  // The account dialog lies above the chat (the greeting's icon was painted over it).
  const icon = await page.locator('.ai-greeting .greeting-icon-wrap').boundingBox();
  await profile.click();
  await expect(page.locator('.modal').getByText('Passwort')).toBeVisible();
  const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.modal-backdrop'), [icon!.x + icon!.width / 2, icon!.y + icon!.height / 2]);
  expect(hit).toBe(true);
  await page.keyboard.press('Escape');
});

test('the buttons at the top right stay in place between a new chat and a chat', async () => {
  await page.goto('/#/ai');
  await page.locator('.ai-composer textarea').waitFor();
  const places = async () => Promise.all(['Presets', 'Chat-Einstellungen'].map(async (name) => Math.round((await page.locator('.ai-header').getByRole('button', { name, exact: true }).boundingBox())!.x)));
  const before = await places();
  await page.locator('.ai-composer textarea').fill('Wo stehen die Knöpfe?');
  await page.keyboard.press('Enter');
  await expect(page.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' })).toBeVisible();
  expect(await places()).toEqual(before);
  await expect(page.locator('.ai-send.is-stop')).toHaveCount(0, { timeout: 20_000 });
});

test('the status line shows a small galaxy whose figure follows the phase', async () => {
  await page.goto('/#/ai');
  await page.locator('.ai-composer textarea').fill('langsam denk über Sterne');
  await page.keyboard.press('Enter');
  const galaxy = page.locator('.ai-status .ai-status-galaxy');
  await expect(galaxy.first()).toBeVisible();
  expect(Math.round((await galaxy.first().boundingBox())!.width)).toBe(26);
  await expect.poll(() => galaxy.first().getAttribute('data-mode')).toBe('think');
  // No more glyphs in front of the word.
  await expect(page.locator('.ai-status-spinner').first()).toHaveText('');
  await expect(page.locator('.ai-send.is-stop')).toHaveCount(0, { timeout: 30_000 });
});

test('the greeting stands on one line with its icon, smaller where the room is short', async () => {
  const narrow = await login(page.context().browser()!, { width: 560, height: 800 });
  await narrow.goto('/#/ai');
  const h = narrow.locator('.ai-greeting .greeting-text');
  await expect(h).toBeVisible();
  // The longest greeting of the day: put in, then let the room change once (the heading fits itself on resizing).
  await h.evaluate((el) => (el.querySelector('.greeting-line')!.textContent = 'Noch ein paar Gedanken festhalten, Administratorin?'));
  await narrow.setViewportSize({ width: 561, height: 800 });
  await expect
    .poll(() => h.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) * 1.1))
    .toBe(true);
  const { top, icon, size } = await h.evaluate((el) => ({ top: el.getBoundingClientRect().top, icon: el.querySelector('.greeting-icon-wrap')!.getBoundingClientRect().top, size: parseFloat(getComputedStyle(el).fontSize) }));
  expect(icon - top).toBeLessThan(size);
  expect(size).toBeLessThan(38);
  await narrow.context().close();
});

test('the memory keeps what the user says about themselves, not their questions', async () => {
  await api.patch('/auth/me/settings', { ai: { memory: true, memoryAuto: true } });
  await page.goto('/#/ai');
  const ask = async (text: string) => {
    const before = await page.locator('.ai-msg').count();
    await page.locator('.ai-composer textarea').fill(text);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('.ai-msg').count()).toBeGreaterThanOrEqual(before + 2);
    await expect(page.locator('.ai-send.is-stop')).toHaveCount(0, { timeout: 20_000 });
  };
  await ask('Was ist ein Quasar?');
  await ask('Ich frage mich: was ist ein Pulsar?');
  await page.waitForTimeout(800);
  expect((await api.get('/ai/memories')).memories).toEqual([]);
  await ask('Übrigens, ich heiße Quasimodo');
  await expect.poll(async () => (await api.get('/ai/memories')).memories.map((m: { content: string }) => m.content)).toEqual(['Der Nutzer heißt Quasimodo.']);
  await expect(page.getByText('Der Nutzer heißt Quasimodo.')).toBeVisible();
  await api.patch('/auth/me/settings', { ai: { memoryAuto: false } });
});

test('overview, archive and administration cross-fade without a zoom, the top bar stands still', async () => {
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { seen: string[]; watch: MutationObserver };
    w.seen = [];
    w.watch = new MutationObserver(() => {
      const bar = document.querySelector('.app-shell-topbar');
      if (bar && document.documentElement.classList.contains('screen-transition'))
        w.seen.push(`${document.documentElement.classList.contains('screen-sibling')} ${getComputedStyle(document.documentElement, '::view-transition-old(root)').animationName} ${getComputedStyle(bar).viewTransitionName}`);
    });
    w.watch.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    location.hash = '#/archive';
  });
  await expect(page.getByRole('heading', { name: 'Archiv', exact: true })).toBeVisible();
  // The administration belongs to the family too.
  await page.waitForTimeout(500);
  await page.evaluate(() => (location.hash = '#/admin'));
  await expect(page.locator('.app-shell-topbar .title-name', { hasText: 'Administration' })).toBeVisible();
  await page.waitForTimeout(500);
  await page.evaluate(() => (location.hash = '#/'));
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.waitForTimeout(500);
  const seen = await page.evaluate(() => {
    const w = window as unknown as { seen: string[]; watch: MutationObserver };
    w.watch.disconnect();
    return w.seen;
  });
  expect(seen.length).toBeGreaterThan(0);
  for (const s of seen) expect(s).toBe('true screen-fade-out overview-top');
});

test('reading view and editor keep the place when switching', async () => {
  const id = createdVaults[0];
  let text = '';
  for (let i = 1; i <= 40; i++) text += `## Abschnitt ${i}\n\nEin Absatz für Abschnitt ${i}, damit die Notiz lang wird und man scrollen muss.\n\n- Punkt a\n- Punkt b\n\n`;
  await api.put(`/vaults/${id}/content?path=Lang.md`, { content: text });
  await page.goto(`/#/vault/${id}/Lang.md`);
  await page.locator('.cm-content, .reading-view').first().waitFor();
  const edit = page.getByRole('button', { name: 'Bearbeiten', exact: true });
  if (await edit.isVisible()) await edit.click();
  await page.locator('.cm-content').waitFor();
  const topIn = (scroller: string, items: string) =>
    page.evaluate(
      ([scroller, items]) => {
        const top = document.querySelector(scroller)!.getBoundingClientRect().top;
        // The first visible line that names its section (list lines in between have none).
        return [...document.querySelectorAll(items)].find((l) => l.getBoundingClientRect().bottom > top + 2 && /Abschnitt \d+/.test(l.textContent ?? ''))?.textContent?.match(/Abschnitt \d+/)?.[0];
      },
      [scroller, items],
    );
  await page.mouse.move(700, 500);
  const number = (s?: string) => Number(s?.split(' ')[1] ?? 0);
  for (let k = 0; k < 120 && number(await topIn('.cm-scroller', '.cm-line')) < 20; k++) {
    await page.mouse.wheel(0, 80);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(400);
  const editing = await topIn('.cm-scroller', '.cm-line');
  expect(number(editing)).toBeGreaterThanOrEqual(20);
  await page.getByRole('button', { name: 'Leseansicht', exact: true }).click();
  await page.locator('.reading-view [data-line]').first().waitFor();
  await expect.poll(() => topIn('.reading-view', '.reading-view [data-line]')).toBe(editing);
  // Under load the first wheel events right after the switch may get lost: keep scrolling until it moves.
  await page.locator('.reading-view').hover();
  await expect
    .poll(async () => {
      await page.mouse.wheel(0, 150);
      await page.waitForTimeout(100);
      return topIn('.reading-view', '.reading-view [data-line]');
    })
    .not.toBe(editing);
  await page.waitForTimeout(500);
  const reading = await topIn('.reading-view', '.reading-view [data-line]');
  expect(reading).not.toBe(editing);
  await edit.click();
  await page.locator('.cm-content').waitFor();
  await expect.poll(() => topIn('.cm-scroller', '.cm-line')).toBe(reading);
});

test('side columns can be dragged wider, keep their width and fold away when dragged very narrow', async () => {
  const drag = async (selector: string, dx: number) => {
    // Not while a screen transition still lies above the page.
    await expect(page.locator('html')).not.toHaveClass(/screen-transition/);
    const b = (await page.locator(selector).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + 300);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + dx, b.y + 300, { steps: 6 });
    await page.mouse.up();
  };
  const width = (selector: string) => page.locator(selector).evaluate((e) => Math.round(e.getBoundingClientRect().width));
  // Ask AI's column.
  await page.goto('/#/ai');
  await expect(page.locator('.ai-sidebar:not(.is-rail)')).toBeVisible();
  const aiBefore = await width('.ai-sidebar');
  await drag('.ai-sidebar .resize-handle', 80);
  await expect.poll(() => width('.ai-sidebar')).toBe(aiBefore + 80);
  await page.reload();
  await expect.poll(() => width('.ai-sidebar')).toBe(aiBefore + 80);
  await page.locator('.ai-sidebar .resize-handle').dblclick();
  await expect.poll(() => width('.ai-sidebar')).toBe(aiBefore);
  await drag('.ai-sidebar .resize-handle', -aiBefore + 60);
  await expect(page.locator('.ai-sidebar.is-rail')).toBeVisible();
  await page.locator('.ai-sidebar-toggle').click();
  await expect.poll(() => width('.ai-sidebar')).toBe(aiBefore);
  // A vault: the file tree on the left, the panel on the right.
  await page.goto(`/#/vault/${createdVaults[0]}`);
  await expect(page.locator('.sidebar.left .tree-item').first()).toBeVisible();
  const left = await width('.sidebar.left');
  await drag('.sidebar.left .resize-handle', 100);
  await expect.poll(() => width('.sidebar.left')).toBe(left + 100);
  await page.reload();
  await expect.poll(() => width('.sidebar.left')).toBe(left + 100);
  if (await page.locator('.sidebar.right').isVisible()) {
    const right = await width('.sidebar.right');
    await drag('.sidebar.right .resize-handle', -60);
    await expect.poll(() => width('.sidebar.right')).toBe(right + 60);
    await page.locator('.sidebar.right .resize-handle').dblclick();
    await expect.poll(() => width('.sidebar.right')).toBe(right);
  }
  await page.locator('.sidebar.left .resize-handle').dblclick();
  await expect.poll(() => width('.sidebar.left')).toBe(left);
});
