import { expect, test, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.30 (B, C): the area "Lernen" and the fixed track. Courses are off the start page and – by default – the vault
 * graph; "Lernen" shows them as tiles by area with the tabs Karte and Üben. A course set as target gives one numbered
 * line (the band above the tabs, the track page, the map's row); a missing topic can be made with the AI (the chat
 * opens with "/kurs …") or skipped; the end of a course offers the next step.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let notes = '';
let linux = '';
let docker = '';
let k8s = '';
let conn = '';
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
type GalaxyPoint = { label: string };
const nodesOf = (canvas: Locator) => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => GalaxyPoint[] }).galaxyNodes());

async function course(name: string, path?: unknown) {
  const id = (await api.post('/vaults', { name, description: `Beschreibung ${name}` })).vault.id as string;
  await api.post(`/vaults/${id}/files`, { path: '01 Start.md', type: 'file', content: '# Start\n\nText.\n' });
  expect((await api.put(`/vaults/${id}/settings`, { course: { enabled: true, ...(path ? { path } : {}) } })).status()).toBe(200);
  return id;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'de-DE' })).newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  // A model, so the chat has its input ("Mit KI erstellen").
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock 2300 Lernen', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  notes = (await api.post('/vaults', { name: 'Notizen 2300' })).vault.id;
  await api.post(`/vaults/${notes}/files`, { path: 'Idee.md', type: 'file', content: '# Idee\n' });
  linux = await course('Linux 2300', { topic: 'Linux 2300' });
  docker = await course('Docker 2300', { topic: 'Docker 2300', prerequisites: [{ title: 'Linux 2300' }, { title: 'Netzwerk 2300' }] });
  k8s = await course('Kubernetes 2300', { topic: 'Kubernetes 2300', prerequisites: [{ title: 'Docker 2300' }] });
  await api.put(`/vaults/${linux}/course/progress`, { path: '01 Start.md', done: true });
  await api.del('/courses/target');
});

test.afterAll(async () => {
  await api.del('/courses/target');
  await api.patch('/auth/me/settings', { galaxy: { showCourses: false } });
  for (const id of [notes, linux, docker, k8s]) await api.del(`/vaults/${id}`);
  await api.del(`/admin/ai/connections/${conn}`);
});

test('start page without courses; "Lernen" shows them as tiles by area, with the tabs Karte and Üben', async () => {
  await page.goto('/#/');
  await page.reload();
  await expect(page.locator('.vault-card', { hasText: 'Notizen 2300' })).toBeVisible();
  await expect(page.locator('.vault-card', { hasText: '2300' })).toHaveCount(1);
  // Search still finds a course, marked and opened as a course.
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+f');
  await page.getByRole('combobox', { name: 'Vaults durchsuchen' }).fill('Docker 2300');
  const row = page.locator('.vault-row', { hasText: 'Docker 2300' });
  await expect(row.locator('.course-badge')).toHaveText('Kurs');
  await page.keyboard.press('Escape');

  await page.goto('/#/');
  await page.getByRole('button', { name: /^Lernen/ }).click();
  await expect(page).toHaveURL(/#\/learn$/);
  await expect(page.getByRole('tab', { name: 'Kurse' })).toHaveAttribute('aria-selected', 'true');
  for (const name of ['Linux 2300', 'Docker 2300', 'Kubernetes 2300']) await expect(page.locator('.learn-tile', { hasText: name }).first()).toBeVisible();
  await expect(page.locator('.learn-tile', { hasText: 'Linux 2300' }).first()).toContainText('1 / 1 · fertig');
  await expect(page.locator('.learn-tile', { hasText: 'Docker 2300' }).first()).toContainText('Beschreibung Docker 2300');
  // No target yet: the band "Heute" offers to set one (2.31).
  await expect(page.getByTestId('learn-today')).toContainText('Noch kein Ziel');

  await page.getByRole('tab', { name: 'Karte' }).click();
  await expect(page).toHaveURL(/#\/learn\/map$/);
  await expect(page.locator('.cm-card', { hasText: 'Docker 2300' })).toBeVisible();
  await page.getByRole('tab', { name: /Üben/ }).click();
  await expect(page).toHaveURL(/#\/learn\/practice$/);
  await expect(page.locator('.learn-card')).toBeVisible();
});

test('a tile sets the target: band "Schritt n von m", the track page with a missing step, skip and take back', async () => {
  await page.goto('/#/learn');
  await page.locator('.learn-tile', { hasText: 'Kubernetes 2300' }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Als Ziel festlegen' }).click();
  const band = page.getByTestId('learn-today');
  await expect(band).toContainText('Dein Pfad zu Kubernetes 2300 · Schritt 2 von 4');
  await expect(band).toContainText('Als Nächstes fehlt noch: Netzwerk 2300');
  await expect(page.locator('.learn-tile', { hasText: 'Kubernetes 2300' }).first().locator('.learn-tag.is-target')).toHaveText('Ziel');

  await band.getByRole('button', { name: 'Pfad ansehen' }).click();
  await expect(page).toHaveURL(/#\/learn\/track$/);
  const steps = page.locator('.learn-step');
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(0)).toHaveClass(/is-done/);
  await expect(steps.nth(1)).toHaveClass(/is-missing/);
  await expect(steps.nth(1)).toHaveClass(/is-current/);
  await expect(steps.nth(3)).toHaveClass(/is-target/);
  await steps.nth(1).getByRole('button', { name: 'Überspringen' }).click();
  await expect(steps.nth(1)).toHaveClass(/is-skipped/);
  await expect(steps.nth(2)).toHaveClass(/is-current/);
  await steps.nth(2).getByRole('button', { name: 'Weiter' }).waitFor();
  await steps.nth(1).getByRole('button', { name: 'Doch nicht überspringen' }).click();
  await expect(steps.nth(1)).toHaveClass(/is-current/);

  // "Mit KI erstellen": Ask AI with /kurs ready, nothing sent.
  await steps.nth(1).getByRole('button', { name: 'Mit KI erstellen' }).click();
  await expect(page).toHaveURL(/#\/ai/);
  await expect(page.locator('textarea.ai-input').first()).toHaveValue(/^\/kurs Netzwerk 2300 \(als Vorkenntnis für den Kurs „Docker 2300“\)/);
});

test('the map shows the track: its row, numbered cards, the rest dimmed; the panel removes and sets the target', async () => {
  await page.goto('/#/learn/map');
  const row = page.locator('.cm-chain.is-track');
  await expect(row).toContainText('Dein Pfad');
  await expect(row.locator('.cm-track-chip.is-target')).toContainText('Kubernetes 2300');
  await expect(page.locator('.cm-card', { hasText: 'Docker 2300' }).locator('.cm-track-no')).toHaveText('3');
  await page.locator('.cm-card', { hasText: 'Kubernetes 2300' }).click();
  const panel = page.locator('.cm-panel');
  await panel.getByRole('button', { name: 'Ziel entfernen' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator('.cm-track-no')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Als Ziel festlegen' }).click();
  await expect(page.locator('.cm-chain.is-track')).toBeVisible();
});

test('the end of a course offers the next step of the track', async () => {
  await api.post('/courses/target/skip', { key: 't:netzwerk 2300' });
  await api.put(`/vaults/${docker}/course/progress`, { path: '01 Start.md', done: true });
  await page.goto(`/#/kurs/${docker}/${encodeURIComponent('01 Start.md')}`);
  const next = page.locator('.learn-track-next');
  await expect(next).toContainText('Weiter im Pfad');
  await expect(next).toContainText('Kubernetes 2300');
  await next.getByRole('button', { name: 'Weiter' }).click();
  await expect(page).toHaveURL(new RegExp(`#/kurs/${k8s}`));
});

test('vault graph: courses hidden by default, the switch brings them in and is kept', async () => {
  await page.goto('/#/');
  await page.getByRole('button', { name: 'Vault-Graph' }).click();
  const dialog = page.getByRole('dialog', { name: 'Vault-Graph' });
  const canvas = dialog.locator('canvas.galaxy-canvas');
  await expect.poll(async () => (await nodesOf(canvas)).map((n) => n.label)).toContain('Notizen 2300');
  expect((await nodesOf(canvas)).map((n) => n.label)).not.toContain('Docker 2300');
  await dialog.getByRole('switch', { name: 'Kurse zeigen' }).check();
  await expect.poll(async () => (await nodesOf(canvas)).map((n) => n.label)).toContain('Docker 2300');
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.galaxy.showCourses).toBe(true);
});
