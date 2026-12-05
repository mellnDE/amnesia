import { expect, test, type Browser, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.10.3: the space key holds the vault graph's rotation; clicking back into a [[ link brings the suggestions back;
 * links into other vaults read as the note's (or vault's) name.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, content: string) => page.request.put(`/api/v1${url}`, { headers: CSRF, data: { content } }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const positions = (canvas: Locator) => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => { x: number; y: number }[] }).galaxyNodes().map((n) => `${Math.round(n.x)},${Math.round(n.y)}`).join(' '));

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
  for (const id of created) await api.del(`/vaults/${id}`);
});

test('the space key holds and resumes the rotation of the vault graph', async () => {
  const v = (await api.post('/vaults', { name: 'Dreh 2103' })).vault;
  created.push(v.id);
  await api.put(`/vaults/${v.id}/content?path=Eins.md`, 'a\n');
  await page.goto('/#/');
  await page.keyboard.press(`${mod}+Shift+G`);
  const dialog = page.getByRole('dialog', { name: 'Vault-Graph' });
  const canvas = dialog.locator('canvas.galaxy-canvas');
  await expect.poll(() => canvas.evaluate((c) => (c as unknown as { galaxyNodes: () => unknown[] }).galaxyNodes().length)).toBeGreaterThan(1);

  await page.keyboard.press('Space');
  await expect(dialog.getByRole('button', { name: 'Rotation fortsetzen' })).toBeVisible();
  await page.waitForTimeout(300);
  const held = await positions(canvas);
  await page.waitForTimeout(700);
  expect(await positions(canvas)).toBe(held);

  await page.keyboard.press('Space');
  await expect(dialog.getByRole('button', { name: 'Rotation anhalten' })).toBeVisible();
  await expect.poll(() => positions(canvas), { timeout: 5000 }).not.toBe(held);
  await page.keyboard.press('Escape');
});

test('clicking back into a [[ link brings the suggestions back', async () => {
  const v = (await api.post('/vaults', { name: 'Klick 2103' })).vault;
  created.push(v.id);
  await api.put(`/vaults/${v.id}/content?path=Start.md`, 'Hallo\n\nZweite Zeile\n');
  await api.put(`/vaults/${v.id}/content?path=Andere.md`, 'x\n');
  await page.goto(`/#/vault/${v.id}/Start.md`);
  const line = page.locator('.cm-line', { hasText: 'Hallo' });
  await expect(line).toBeVisible();
  await line.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' [[');
  const list = page.locator('.cm-tooltip-autocomplete');
  await expect(list).toBeVisible();

  // Elsewhere, then back between [[ and ]].
  await page.locator('.cm-line', { hasText: 'Zweite Zeile' }).click();
  await expect(list).toBeHidden();
  // The empty link stays visible; click between its brackets.
  const hallo = page.locator('.cm-line', { hasText: 'Hallo' });
  await expect(hallo).toHaveText('Hallo [[]]');
  const at = await hallo.evaluate((el) => {
    // The second "[" may sit in its own syntax span: walk the text nodes by offset.
    const want = el.textContent!.indexOf('[[]]') + 1;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let seen = 0;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const len = n.textContent!.length;
      if (want < seen + len) {
        const r = document.createRange();
        r.setStart(n, want - seen);
        r.setEnd(n, want - seen + 1);
        const b = r.getBoundingClientRect();
        return { x: b.right - 1, y: b.top + b.height / 2 };
      }
      seen += len;
    }
    return null;
  });
  await page.mouse.click(at!.x, at!.y);
  await expect(list).toBeVisible();
  await expect(list.locator('li', { hasText: 'Andere' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('links into other vaults read as the note or vault name', async () => {
  const target = (await api.post('/vaults', { name: 'Spiele 2103' })).vault;
  created.push(target.id);
  await api.put(`/vaults/${target.id}/content?path=Listen/Meine Spiele.md`, 'x\n');
  const v = (await api.post('/vaults', { name: 'Leser 2103' })).vault;
  created.push(v.id);
  await api.put(`/vaults/${v.id}/content?path=Start.md`, 'Siehe [[Spiele 2103:]] und [[Spiele 2103:Listen/Meine Spiele]].\n');
  await page.goto(`/#/vault/${v.id}/Start.md`);
  // Live preview: the cursor is elsewhere, so the links show their names.
  const lp = page.locator('.cm-line', { hasText: 'Siehe' });
  await expect(lp).toBeVisible();
  await expect(lp).toHaveText('Siehe Spiele 2103 und Meine Spiele.');

  await page.getByRole('button', { name: 'Leseansicht' }).click();
  const links = page.locator('.reading-view a.vault-link');
  await expect(links).toHaveText(['Spiele 2103', 'Meine Spiele']);
});
