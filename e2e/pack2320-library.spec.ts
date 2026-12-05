import { expect, test, type BrowserContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.32 Paket D: folders in "Dateien" – new folder, drag a file onto it, open it by its tile, crumbs back, "Verschieben
 * nach …", the tree view (chosen in the bar, kept in the settings), deleting a folder keeps its files, and the AI
 * folder's setting "Dateien ablegen".
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
let ctx: BrowserContext;
let a: Page;
let made: string[] = [];
let savedAi: Record<string, unknown> = {};

const api = {
  get: async (url: string) => (await a.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await a.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await a.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => a.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, data?: unknown) => a.request.delete(`/api/v1${url}`, { headers: CSRF, ...(data ? { data } : {}) }),
};
const upload = async (name: string, text: string) =>
  (await (await a.request.post(`/api/v1/ai/library/files?name=${encodeURIComponent(name)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(text) })).json()).file.id as string;
const folderOf = async (id: string) => ((await api.get('/ai/library?q=2320')).files as { id: string; folderId: string | null }[]).find((f) => f.id === id)?.folderId;

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  a = await ctx.newPage();
  a.on('pageerror', (e) => {
    throw e;
  });
  await a.goto('/');
  await a.getByLabel('Benutzername').fill(admin.username);
  await a.getByLabel('Passwort').fill(admin.password);
  await a.getByRole('button', { name: 'Anmelden' }).click();
  await expect(a.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  savedAi = (await api.get('/auth/me/settings')).settings.ai;
  await api.patch('/auth/me/settings', { ai: { libraryView: 'grid', libraryFolders: 'tiles' } });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  const base = new URL('/api/v1/_test', a.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2320 library', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  made = [await upload('plan-2320.txt', 'Netzplan'), await upload('notiz-2320.txt', 'Notiz')];
});

test.afterAll(async () => {
  for (const f of (await api.get('/ai/library/folders')).folders as { id: string; name: string }[]) if (/2320/.test(f.name)) await api.del(`/ai/library/folders/${f.id}`);
  await api.del('/ai/library', { ids: made });
  await api.patch('/auth/me/settings', { ai: savedAi });
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2320 library')) await api.del(`/admin/ai/connections/${c.id}`);
  await ctx.close();
});

test('new folder, drag a file onto it, open it, crumbs back; delete keeps the file', async () => {
  await a.goto('/#/ai/dateien');
  await expect(a.locator('.ai-lib-crumbs')).toContainText('Alle Dateien');
  // New folder from the dashed tile.
  await a.locator('.ai-lib-folder.is-new').click();
  await a.locator('.modal input').fill('Homelab 2320');
  await a.locator('.modal').getByRole('button', { name: 'Anlegen' }).click();
  const tile = a.locator('.ai-lib-folder', { hasText: 'Homelab 2320' });
  await expect(tile).toBeVisible();
  // Drag the plan onto it.
  const card = a.locator('.ai-lib-card', { hasText: 'plan-2320.txt' });
  await card.dragTo(tile);
  await expect.poll(() => folderOf(made[0])).not.toBeNull();
  await expect(card).toHaveCount(0);
  await expect(tile.locator('.ai-lib-folder-count')).toHaveText('1');
  // Open it: the crumbs show the way, the file is there.
  await tile.locator('.ai-lib-folder-open').click();
  await expect(a.locator('.ai-lib-crumb.is-current')).toHaveText('Homelab 2320');
  await expect(a.locator('.ai-lib-card', { hasText: 'plan-2320.txt' })).toBeVisible();
  await a.locator('.ai-lib-crumb', { hasText: 'Alle Dateien' }).click();
  await expect(a.locator('.ai-lib-card', { hasText: 'notiz-2320.txt' })).toBeVisible();
  // A search finds files in every folder and names their place.
  await a.getByLabel('Dateien durchsuchen').fill('plan-2320');
  await expect(a.locator('.ai-lib-card', { hasText: 'plan-2320.txt' }).locator('.ai-lib-where')).toContainText('Homelab 2320');
  await a.getByLabel('Dateien durchsuchen').fill('');
});

test('"Verschieben nach …" from the file menu; the tree view lists the folders and opens them', async () => {
  await a.goto('/#/ai/dateien');
  const card = a.locator('.ai-lib-card', { hasText: 'notiz-2320.txt' });
  await card.hover();
  await card.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await a.getByRole('menuitem', { name: /Verschieben nach/ }).click();
  await a.locator('.context-menu button', { hasText: 'Homelab 2320' }).click();
  await expect.poll(() => folderOf(made[1])).not.toBeNull();
  // Tree view: chosen in the bar, kept in the settings.
  await a.getByRole('radio', { name: 'Ordner als Baum' }).click();
  await expect.poll(async () => (await api.get('/auth/me/settings')).settings.ai.libraryFolders).toBe('tree');
  const row = a.locator('.ai-lib-tree-item', { hasText: 'Homelab 2320' });
  await expect(row).toBeVisible();
  await expect(row.locator('.ai-lib-tree-count')).toHaveText('2');
  await row.locator('.ai-lib-tree-row').click();
  await expect(a.locator('.ai-lib-card')).toHaveCount(2);
  // Delete the folder: both files go back to the root.
  await row.hover();
  await row.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await a.getByRole('menuitem', { name: 'Löschen' }).click();
  await a.locator('.modal').getByRole('button', { name: 'Löschen' }).click();
  await expect.poll(() => folderOf(made[0])).toBeNull();
  await expect.poll(() => folderOf(made[1])).toBeNull();
  await expect(a.locator('.ai-lib-crumb.is-current')).toHaveText('Alle Dateien');
  await a.getByRole('radio', { name: 'Ordner als Kacheln' }).click();
});

test('the AI folder setting "Dateien ablegen: im eigenen Ordner"', async () => {
  const folder = (await api.post('/ai/folders', { name: 'Projekt 2320' })).folder.id;
  try {
    await a.goto(`/#/ai/folder/${folder}`);
    await a.getByRole('button', { name: 'Ordner-Einstellungen' }).first().click();
    const dialog = a.locator('.modal', { hasText: 'Ordner-Einstellungen' });
    await dialog.getByRole('radiogroup', { name: 'Dateien ablegen' }).getByRole('radio', { name: 'Im eigenen Ordner' }).click();
    await expect.poll(async () => ((await api.get('/ai/folders')).folders.find((f: { id: string }) => f.id === folder) as { settings: { files?: string } }).settings.files).toBe('folder');
    await expect(dialog.getByText('im Ordner „Projekt 2320“')).toBeVisible();
  } finally {
    await api.del(`/ai/folders/${folder}`);
  }
});
