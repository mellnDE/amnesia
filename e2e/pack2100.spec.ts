import { expect, test, type Browser, type Locator, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.10: form and low performance mode of the galaxies (server default, the user's own choice in the tab
 * "Graph-Ansicht", until 2.33 "Galaxie"), the vault graph (server name as core, vaults with folders and notes, click opens) and the input of
 * Ask AI that no longer jumps up when the AI page opens for the first time in a session.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
type GalaxyPoint = { label: string; x: number; y: number };
const nodesOf = (canvas: Locator) => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => GalaxyPoint[] }).galaxyNodes());

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const created: string[] = [];

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
});

test.afterAll(async () => {
  await api.put('/admin/settings', { galaxyShape: 'spiral', galaxyLowPerf: false });
  await api.patch('/auth/me/settings', { galaxy: { shape: 'server', lowPerf: 'server' } });
  for (const id of created) await api.del(`/vaults/${id}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2100')) await api.del(`/admin/ai/connections/${c.id}`);
});

test('the admin sets form and low performance mode of the login galaxy, users choose their own in the tab "Graph-Ansicht"', async ({ browser }) => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Server', exact: true }).click();
  // 2.18.1: every change saves at once.
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/admin/settings') && r.ok()), page.getByLabel('Form der Galaxie').selectOption('ring')]);
  await Promise.all([page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().includes('/admin/settings') && r.ok()), page.getByLabel('Leistungsmodus (weniger Effekte)').check()]);
  await expect.poll(async () => (await api.get('/info')).galaxyShape).toBe('ring');

  const visitor = await (await browser.newContext({ viewport: { width: 1300, height: 820 }, locale: 'de-DE' })).newPage();
  await visitor.goto('/');
  const canvas = visitor.locator('canvas.galaxy-canvas');
  await expect(canvas).toHaveAttribute('data-shape', 'ring');
  await expect(canvas).toHaveAttribute('data-low-perf', '');
  // Low performance mode: no WebGL dust layer.
  await expect(visitor.locator('canvas.galaxy-layer').nth(1)).toBeHidden();
  await visitor.context().close();

  // The user's own choice wins (and holds on the login page of this device).
  await page.goto('/');
  await openAppSettings(page);
  await page.locator('.settings-nav').getByRole('button', { name: 'Graph-Ansicht', exact: true }).click();
  await page.getByLabel('Graphenanordnung').selectOption('barred');
  await page.getByRole('radiogroup', { name: 'Leistungsmodus' }).getByRole('radio', { name: 'Aus', exact: true }).click();
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.galaxy).toEqual({ shape: 'barred', lowPerf: 'off', showCourses: false });
  await page.keyboard.press('Escape');
});

test('the vault graph shows the vaults round the server name, opens notes and folders, leaves out archived vaults', async () => {
  await api.patch('/auth/me/settings', { galaxy: { shape: 'barred', lowPerf: 'off' } });
  const graph = (await api.post('/vaults', { name: 'Graph Arbeit' })).vault;
  const other = (await api.post('/vaults', { name: 'Graph Privat' })).vault;
  const old = (await api.post('/vaults', { name: 'Graph Alt' })).vault;
  created.push(graph.id, other.id, old.id);
  await api.put(`/vaults/${graph.id}/content?path=${encodeURIComponent('Projekte2100/Plan2100.md')}`, { content: 'Siehe [[Graph Privat:Kuchen]]\n' });
  await api.put(`/vaults/${other.id}/content?path=Kuchen.md`, { content: '# Kuchen\n' });
  await api.put(`/vaults/${old.id}/content?path=Archiviert2100.md`, { content: 'x\n' });
  await api.put(`/vaults/${old.id}/state`, { archived: true });

  await page.goto('/');
  await page.getByRole('button', { name: 'Vault-Graph' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vault-Graph' });
  const canvas = dialog.locator('canvas.galaxy-canvas');
  await expect(canvas).toHaveAttribute('data-shape', 'barred');
  await expect.poll(async () => (await nodesOf(canvas)).map((n) => n.label)).toEqual(expect.arrayContaining(['Graph Arbeit', 'Graph Privat', 'Projekte2100', 'Plan2100', 'Kuchen']));
  const labels = (await nodesOf(canvas)).map((n) => n.label);
  expect(labels).not.toContain('Graph Alt');
  expect(labels).not.toContain('Archiviert2100');
  const info = await api.get('/info');
  expect(labels[0]).toBe(info.serverName);

  /** Zooms in on a node until it is the one under the mouse, then clicks it. */
  const clickNode = async (label: string) => {
    const at = async () => (await nodesOf(canvas)).find((n) => n.label === label)!;
    for (let i = 0; i < 6; i++) {
      const n = await at();
      await page.mouse.move(n.x, n.y);
      if ((await canvas.getAttribute('data-hover')) === label) break;
      await page.mouse.wheel(0, -300);
    }
    const n = await at();
    await page.mouse.move(n.x, n.y);
    await expect(canvas).toHaveAttribute('data-hover', label);
    await page.mouse.down();
    await page.mouse.up();
  };

  await clickNode('Plan2100');
  await expect(page).toHaveURL(new RegExp(`#/vault/${graph.id}/${encodeURIComponent('Projekte2100/Plan2100.md')}`));
  await expect(dialog).toBeHidden();

  // A folder: the vault opens with it unfolded in the file tree.
  await page.goto('/');
  await page.getByRole('button', { name: 'Vault-Graph' }).click();
  await expect.poll(async () => (await nodesOf(canvas)).length).toBeGreaterThan(4);
  await clickNode('Projekte2100');
  // The vault opens (it may bring back its last open note).
  await expect(page).toHaveURL(new RegExp(`#/vault/${graph.id}`));
  await expect(page.locator('.tree-item[data-path="Projekte2100"]')).toHaveAttribute('aria-expanded', 'true');
});

test('Ask AI: the input stays where it is when the page opens for the first time in a session', async ({ browser }) => {
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2100', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${models.find((m) => m.modelId === 'mock-model')!.id}`, { enabled: true });

  // A fresh session: nothing of Ask AI is loaded yet, and the config comes late (a slow server).
  const p = await login(browser);
  await p.route('**/api/v1/ai/config', async (route) => {
    await new Promise((r) => setTimeout(r, 900));
    await route.continue();
  });
  // A full reload straight into Ask AI (the overview would fetch the config ahead).
  await p.goto('/?fresh=1#/ai');
  const composer = p.locator('.ai-composer');
  await expect(composer).toBeVisible();
  // After the page's fade-in.
  await p.waitForTimeout(400);
  const first = (await composer.boundingBox())!.y;
  await expect(p.locator('.ai-suggestion').first()).toBeVisible();
  await p.waitForTimeout(400);
  expect(Math.abs((await composer.boundingBox())!.y - first)).toBeLessThan(2);
  await p.context().close();
});
