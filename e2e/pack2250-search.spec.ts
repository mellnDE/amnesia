import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25 (E5, Q1-08): the vault search knows `tag:` next to words, `-tag:`, `OR` and groups – in the vault's search
 * dialog, on the start page and in Spotlight (the same server search).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
let page: Page;
let vault = '';
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

test.beforeAll(async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'de-DE' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  vault = (await api.post('/vaults', { name: 'Suchsyntax 2250' })).vault.id;
  const notes: Record<string, string> = {
    'Start.md': 'Start',
    'P1.md': '#projekt\n\nZeile eins\n\nDer Gartenzaun steht schief.',
    'P2.md': '#projekt #dringend über den Apfel',
    'G1.md': 'Gartenzaun ohne Tag',
    'B1.md': 'Birnbaum #obst',
  };
  for (const [path, content] of Object.entries(notes)) await api.post(`/vaults/${vault}/files`, { path, type: 'file', content });
  await expect.poll(async () => (await api.get(`/vaults/${vault}/search?q=birnbaum`)).hits?.length ?? 0, { timeout: 15_000 }).toBe(1);
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

test('Q1-08: tag: with words, -tag:, OR and groups in the vault search; a hit jumps to its place', async () => {
  await page.goto(`/#/vault/${vault}/Start.md`);
  await expect(page.locator('.cm-content')).toBeVisible();
  const items = page.locator('.palette-item');
  const paths = async () => (await items.locator('span.faint').allInnerTexts()).map((t) => t.split(' · ')[0]).filter((t) => t.endsWith('.md')).sort();
  const open = async () => {
    await page.getByRole('button', { name: 'Suche', exact: true }).click();
    await expect(page.getByLabel('Suchbegriff')).toBeVisible();
  };
  const search = (q: string) => page.getByLabel('Suchbegriff').fill(q);
  await open();
  await expect(page.locator('.palette-hint')).toContainText('-tag:projekt');
  await expect(page.locator('.palette-hint')).toContainText('wort OR wort');
  await search('tag:projekt');
  await expect.poll(paths).toEqual(['P1.md', 'P2.md']);
  await search('tag:#projekt garten');
  await expect.poll(paths).toEqual(['P1.md']);
  await expect(items.first().locator('.snippet mark')).toHaveText('Gartenzaun');
  await search('garten -tag:projekt');
  await expect.poll(paths).toEqual(['G1.md']);
  await search('apfel OR birnbaum');
  await expect.poll(paths).toEqual(['B1.md', 'P2.md']);
  await search('tag:projekt (apfel OR garten)');
  await expect.poll(paths).toEqual(['P1.md', 'P2.md']);
  // A tag with a word: the hit opens the note at the word.
  await search('tag:projekt gartenzaun');
  await expect.poll(paths).toEqual(['P1.md']);
  await items.first().click();
  await expect.poll(() => decodeURIComponent(new URL(page.url()).hash)).toBe(`#/vault/${vault}/P1.md`);
  await expect(page.locator('.cm-activeLine')).toContainText('Gartenzaun');
});

test('Q1-08: the start page search and Spotlight know the same syntax', async () => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+K`);
  const spotlight = page.locator('.spotlight');
  const field = spotlight.getByRole('combobox', { name: 'Vaults durchsuchen' });
  await expect(field).toBeFocused();
  await field.fill('tag:projekt garten');
  const list = spotlight.getByRole('listbox', { name: 'Suchergebnisse' });
  await expect(list).toContainText('P1');
  await expect(list).not.toContainText('G1');
  await field.fill('apfel OR birnbaum');
  await expect(list).toContainText('P2');
  await expect(list).toContainText('B1');
  await page.keyboard.press('Escape');
});
