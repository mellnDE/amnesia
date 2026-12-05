import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.8: view of the login galaxy (full or zoomed, set by the admin, switchable by visitors) and the reasoning
 * control in the input of Ask AI: a button for on/off, the arrow opens the level slider (fake LLM of the test server, AI_MOCK=1).
 * 2.8.1: hovering the vault (the hub of the core) lights up every link.
 * 2.8.2: Cmd/Ctrl+F on the start page, the hover follows the turning galaxy, English names, Home and
 * "Temporär" in the AI header, the status line stays while the model thinks.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: (url: string, data: unknown = {}) => page.request.post(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const viewOf = (p: Page) => p.locator('canvas.galaxy-canvas').evaluate((c) => (c as unknown as { galaxyView: () => { x: number; y: number; k: number } }).galaxyView());

async function visitor(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1300, height: 820 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await expect(p.getByLabel('Benutzername')).toBeVisible();
  return p;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
});

test.afterAll(async () => {
  await api.put('/admin/settings', { galaxyView: 'full' });
  await api.patch('/auth/me/settings', { ai: { effort: 'medium', think: true } });
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 280')) await api.del(`/admin/ai/connections/${c.id}`);
});

test('the admin sets the galaxy view, visitors can switch it top left', async ({ browser }) => {
  // Default: the whole galaxy, the switch offers the zoomed view.
  const before = await visitor(browser);
  await expect(before.getByRole('button', { name: 'Zoom-Ansicht' })).toBeVisible();
  expect((await viewOf(before)).k).toBe(1);
  await before.context().close();

  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Server', exact: true }).click();
  // 2.18.1: a segmented control that saves at once.
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/admin/settings') && r.ok()), page.getByRole('radiogroup', { name: 'Galaxie der Anmeldeseite' }).getByRole('radio', { name: 'Zoom' }).click()]);

  const v = await visitor(browser);
  await expect.poll(async () => (await viewOf(v)).k).toBeCloseTo(1.6, 2);
  const toggle = v.getByRole('button', { name: 'Vollansicht' });
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect.poll(async () => (await viewOf(v)).k).toBeCloseTo(1, 2);
  await expect(v.getByRole('button', { name: 'Zoom-Ansicht' })).toBeVisible();
  // The visitor's choice holds for the tab.
  await v.reload();
  await expect(v.getByRole('button', { name: 'Zoom-Ansicht' })).toBeVisible();
  expect((await viewOf(v)).k).toBe(1);
  // Explore: zoom with the wheel, a double click goes back to the start of the view.
  await v.getByRole('button', { name: 'Zoom-Ansicht' }).click();
  await expect.poll(async () => (await viewOf(v)).k).toBeCloseTo(1.6, 2);
  await v.mouse.move(120, 700);
  await v.mouse.wheel(0, -400);
  await expect.poll(async () => (await viewOf(v)).k).toBeGreaterThan(2);
  await v.mouse.dblclick(120, 700);
  await expect.poll(async () => (await viewOf(v)).k).toBeCloseTo(1.6, 2);

  // The vault holds everything together: hovering it lights up every link, leaving it fades them out.
  const canvas = v.locator('canvas.galaxy-canvas');
  const glow = () => canvas.evaluate((c) => (c as unknown as { galaxyVaultGlow: () => number }).galaxyVaultGlow());
  const vault = async () => (await canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => { label: string; x: number; y: number }[] }).galaxyNodes())).find((n) => n.label === 'Vault')!;
  await expect
    .poll(async () => {
      const at = await vault();
      await v.mouse.move(at.x, at.y);
      return glow();
    })
    .toBe(1);
  await v.mouse.move(120, 840);
  await expect.poll(glow).toBe(0);
  await v.context().close();
});

test('thinking: a button switches it, the arrow opens the level slider (per question)', async () => {
  await api.patch('/auth/me/settings', { ai: { think: true, effort: 'medium', followUps: false } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await (await api.post('/admin/ai/connections', { name: 'Mock 280', type: 'openai', baseUrl: `${base}/llm` })).json()).connection;
  const models = (await (await api.post(`/admin/ai/connections/${conn.id}/sync`)).json()).models as { id: string; modelId: string }[];
  const reasoner = models.find((m) => m.modelId === 'mock-reasoner')!;
  await api.patch(`/admin/ai/models/${reasoner.id}`, { enabled: true, displayName: 'Denker 280' });

  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await page.getByRole('button', { name: /Modell wählen/ }).click();
  await page.locator('.context-menu').getByText('Denker 280').click();
  const think = page.getByRole('button', { name: /^Nachdenken/ });
  await expect(think).toHaveAttribute('aria-pressed', 'true');
  await expect(think).toContainText('Mittel');
  await page.getByRole('button', { name: 'Stufe wählen' }).click();
  const slider = page.getByRole('slider', { name: 'Nachdenken' });
  await expect(slider).toBeFocused();
  await expect(slider).toHaveAttribute('aria-valuetext', 'Mittel');
  await slider.fill('2');
  await expect(slider).toHaveAttribute('aria-valuetext', 'Hoch');
  await page.keyboard.press('Escape');
  await expect(slider).toHaveCount(0);
  await expect(think).toContainText('Hoch');

  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Bitte denk nach');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Bitte denk nach');
  expect((await api.get('/_test/llm/last')).last.reasoning_effort).toBe('high');
  await expect(page.locator('.ai-msg-flags').last()).toContainText('Nachdenken: Hoch');

  // A level picked by its name closes the window.
  await page.getByRole('button', { name: 'Stufe wählen' }).click();
  await page.locator('.ai-think-names').getByRole('button', { name: 'Niedrig' }).click();
  await expect(slider).toHaveCount(0);
  await expect(think).toContainText('Niedrig');

  // Off: the model answers without thinking.
  await think.click();
  await expect(think).toHaveAttribute('aria-pressed', 'false');
  await input.fill('Und jetzt schnell');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Und jetzt schnell');
  expect((await api.get('/_test/llm/last')).last.reasoning_effort).toBeUndefined();
});

test('thinking: one status line (Claude Code style or "Denke nach …"), the arrow unfolds the thoughts', async () => {
  await api.patch('/auth/me/settings', { ai: { think: true, statusMessages: true, showReasoning: false, followUps: false } });
  await page.goto('/#/');
  await page.goto('/#/ai');
  await page.reload();
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  await page.getByRole('button', { name: /Modell wählen/ }).click();
  await page.locator('.context-menu').getByText('Denker 280').click();
  const think = page.getByRole('button', { name: /^Nachdenken/ });
  if ((await think.getAttribute('aria-pressed')) !== 'true') await think.click();
  const input = page.getByLabel('Nachricht an die KI');
  const answer = page.locator('.ai-msg-assistant').last();

  // Claude Code style: one shimmering status line, no "Denke nach …"; the thoughts stay folded until the arrow.
  await input.fill('Bitte langsam denk nach');
  await input.press('Enter');
  const status = answer.locator('.ai-thinking.is-claude .ai-think-toggle');
  await expect(status).toHaveAttribute('aria-expanded', 'false');
  await expect(status.locator('.ai-shimmer-text')).toBeVisible();
  await expect(answer.getByText('Denke nach …')).toHaveCount(0);
  await expect(answer.locator('.ai-thinking-live')).toHaveCount(0);
  await status.click();
  await expect(answer.locator('.ai-thinking-live')).toContainText('Zuerst prüfe ich die Frage');
  await expect(answer.locator(':scope > .ai-markdown')).toHaveText('Antwort auf: Bitte langsam denk nach', { timeout: 15_000 });
  await expect(answer.locator('.ai-thinking')).toHaveCount(0);
  await expect(answer.locator('.ai-reasoning-toggle')).toContainText(/Hat \d+ s nachgedacht/);
  // Unfolded while thinking: stays unfolded afterwards.
  await expect(answer.locator('.ai-reasoning')).toHaveClass(/is-open/);

  // Plain style: only a shimmering "Denke nach …", with the same arrow.
  await api.patch('/auth/me/settings', { ai: { statusMessages: false } });
  await page.reload();
  await input.fill('Nochmal langsam denk nach');
  await input.press('Enter');
  const next = page.locator('.ai-msg-assistant').last();
  const plain = next.locator('.ai-thinking.is-plain .ai-think-toggle');
  await expect(plain).toContainText('Denke nach …');
  await expect(next.locator('.ai-status-meta')).toHaveCount(0);
  await expect(next.locator('.ai-thinking-live')).toHaveCount(0);
  await plain.click();
  await expect(next.locator('.ai-thinking-live')).toContainText('Zuerst prüfe ich die Frage');
  await expect(next.locator(':scope > .ai-markdown')).toHaveText('Antwort auf: Nochmal langsam denk nach', { timeout: 15_000 });
  await expect(next.locator('.ai-thinking')).toHaveCount(0);
  await api.patch('/auth/me/settings', { ai: { statusMessages: true } });
});

test('AI header: Home at the top left like in the vaults, "Temporär" at the right', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  const toggle = page.getByRole('button', { name: 'Seitenleiste umschalten' });
  const sideBox = async (name: string) => (await page.locator('.ai-sidebar').getByRole('button', { name, exact: true }).boundingBox())!;
  // Sidebar open: collapse leads its top row (2.13.1, like the Claude app), Home is the first row, the gear sits at the
  // bottom left; the header has neither.
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  await expect(page.locator('.ai-sidebar-top button:visible').first()).toHaveAttribute('aria-label', 'Seitenleiste umschalten');
  await expect(page.locator('.ai-sidebar-nav > :first-child')).toHaveAttribute('aria-label', 'Zur Startseite');
  await expect(page.locator('.ai-header').getByRole('button', { name: 'Zur Startseite' })).toBeHidden();
  await expect(page.locator('.ai-header').getByRole('button', { name: 'Einstellungen', exact: true })).toBeHidden();
  // 2.13.1: the picture at the bottom left (the gear moved to its right), see pack2131.
  const picture = async () => (await page.locator('.ai-sidebar .ai-profile .avatar').boundingBox())!;
  const [home, gear] = [await sideBox('Zur Startseite'), await picture()];
  // Collapsed into the rail: both stay exactly where they were.
  await toggle.click();
  await expect(page.locator('.ai-sidebar.is-rail')).toBeVisible();
  const [home2, gear2] = [await sideBox('Zur Startseite'), await picture()];
  expect([home2.x, home2.y, gear2.x, gear2.y]).toEqual([home.x, home.y, gear.x, gear.y]);
  await expect(page.locator('.ai-header').getByRole('button', { name: 'Zur Startseite' })).toBeHidden();
  // The rail's search opens the column with the cursor in the search field.
  await page.locator('.ai-sidebar.is-rail').getByRole('button', { name: 'Chats durchsuchen' }).click();
  await expect(page.getByLabel('Chats durchsuchen')).toBeFocused();

  const temp = page.getByRole('button', { name: 'Temporärer Chat' });
  await temp.click();
  await expect(page.locator('.ai-header .ai-temp-toggle.is-on')).toHaveText('Temporär');
  await expect(page.locator('.ai-temp-badge')).toHaveCount(0);
  // It sits at the right, next to the presets, not in the middle of the header.
  const box = (await page.locator('.ai-temp-toggle').boundingBox())!;
  const presets = (await page.getByRole('button', { name: 'Presets' }).boundingBox())!;
  expect(presets.x - (box.x + box.width)).toBeLessThan(16);
  await temp.click();
  await expect(page.locator('.ai-temp-toggle')).toHaveCount(0);
});

test('Cmd/Ctrl+F opens the start page search (and the browser find bar stays closed)', async () => {
  await page.goto('/#/');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  const field = page.getByLabel('Vaults durchsuchen');
  await page.evaluate(() => {
    (window as unknown as { __find: boolean[] }).__find = [];
    // Same target and phase as the app's listener (which stops the propagation), read once handled.
    window.addEventListener('keydown', (e) => e.code === 'KeyF' && setTimeout(() => (window as unknown as { __find: boolean[] }).__find.push(e.defaultPrevented)), true);
  });
  // Focus on the page itself (a click could open a vault card).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('ControlOrMeta+f');
  await expect(field).toBeFocused();
  // Recorded in a timeout after the event: poll for it.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __find: boolean[] }).__find)).toEqual([true]);
  // Pressed again while open (focus elsewhere): back into the field.
  await field.fill('abc');
  await field.evaluate((el) => (el as HTMLInputElement).blur());
  await page.keyboard.press('ControlOrMeta+f');
  await expect(field).toBeFocused();
  await field.fill('');
  await page.keyboard.press('Escape');
});

test('the galaxy: the hover follows the turning galaxy, names in the system language', async ({ browser }) => {
  const v = await visitor(browser);
  const canvas = v.locator('canvas.galaxy-canvas');
  type N = { label: string; x: number; y: number };
  const nodes = () => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => { label: string; x: number; y: number }[] }).galaxyNodes());
  expect((await nodes()).map((n) => n.label)).toContain('Zweites Frühstück');
  // A node far out (it moves fastest) with no neighbour close by.
  const all = await nodes();
  const cx = 650;
  const cy = 410;
  const free = (n: N) => all.every((m) => m === n || Math.hypot(m.x - n.x, m.y - n.y) > 40);
  const node = all
    .filter((n) => n.x > 60 && n.x < 1240 && n.y > 60 && n.y < 760 && free(n))
    .sort((a, b) => Math.hypot(b.x - cx, b.y - cy) - Math.hypot(a.x - cx, a.y - cy))[0];
  await v.mouse.move(node.x, node.y);
  await expect.poll(() => canvas.getAttribute('data-hover')).toBe(node.label);
  // The mouse stands still; once the node has turned away, it is no longer marked.
  await expect
    .poll(async () => {
      const now = (await nodes()).find((n) => n.label === node.label)!;
      return Math.hypot(now.x - node.x, now.y - node.y);
    }, { timeout: 20_000 })
    .toBeGreaterThan(22);
  await expect.poll(() => canvas.getAttribute('data-hover')).not.toBe(node.label);
  await v.context().close();

  const en = await (await browser.newContext({ viewport: { width: 1300, height: 820 }, locale: 'en-US' })).newPage();
  await en.goto('/');
  await expect(en.getByLabel('Username')).toBeVisible();
  const names = (await en.locator('canvas.galaxy-canvas').evaluate((c) => (c as unknown as { galaxyNodes: () => { label: string }[] }).galaxyNodes())).map((n) => n.label);
  expect(names).toContain('Second Breakfast');
  expect(names).not.toContain('Zweites Frühstück');
  await en.context().close();
});
