import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.30 (A): SVG and GIF in notes. Every way of embedding an SVG shows the drawing (wikilink, Markdown image, raw
 * <img>, inline <svg>, image block with a data: SVG); an inline drawing runs nothing. A GIF picked from the [[
 * suggestions is embedded (user's choice) and the cursor ends after the link.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let vault = '';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" fill="#3b82f6"/><text x="10" y="35" fill="#fff">SVG ok</text></svg>';
// 2x1 animated GIF (two frames).
const GIF = Buffer.from('R0lGODlhAgABAPAAAP8AAAAA/yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgABAAACAkQBACH5BAAKAAAALAAAAAACAAEAAAICDAoAOw==', 'base64');
const api = {
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  raw: (path: string, body: string | Buffer) => page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(path)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(body) }),
  text: async (path: string) => (await (await page.request.get(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).json()).content as string,
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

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
  vault = (await api.post('/vaults', { name: 'Bilder 2300' })).vault.id;
  expect((await api.raw('x.svg', SVG)).status()).toBe(200);
  expect((await api.raw('Bilder/y.svg', SVG)).status()).toBe(200);
  expect((await api.raw('Anhänge/Tanz.gif', GIF)).status()).toBe(200);
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
});

test('SVG: every way of embedding shows the drawing in the reading view; nothing active runs', async () => {
  const data = 'data:image/svg+xml;base64,' + Buffer.from(SVG).toString('base64');
  const note = [
    '![[x.svg]]',
    '',
    '![md](Bilder/y.svg)',
    '',
    '<img src="x.svg" alt="html">',
    '',
    SVG.replace('<svg ', '<svg onload="window.__svgXss=1" '),
    '',
    '```vault-ui',
    JSON.stringify({ body: [{ type: 'image', src: data, alt: 'baustein' }] }),
    '```',
    '',
  ].join('\n');
  await api.post(`/vaults/${vault}/files`, { path: 'SVG.md', type: 'file', content: note });
  await page.goto(`/#/vault/${vault}/SVG.md`);
  await expect(page.locator('.cm-content')).toBeVisible();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+e' : 'Control+e');
  const body = page.locator('.reading-view .markdown-body');
  await expect(body).toBeVisible();
  // Four pictures (wikilink, Markdown, raw <img>, the block) – all loaded.
  await expect
    .poll(() => body.evaluate((b) => [...b.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 120).length), { timeout: 10_000 })
    .toBe(4);
  await expect(body.locator('svg.inline-svg rect')).toHaveCount(1);
  await expect(body.locator('svg.inline-svg')).toHaveAttribute('viewBox', '0 0 120 60');
  expect(await page.evaluate(() => (window as unknown as { __svgXss?: number }).__svgXss)).toBeUndefined();
  await expect(body.locator('.iu-image-ph.is-error')).toHaveCount(0);
});

test('GIF: picked from the [[ suggestions it is embedded and shown; the cursor ends after the link', async () => {
  await api.post(`/vaults/${vault}/files`, { path: 'GIF.md', type: 'file', content: 'Start\n' });
  await page.goto(`/#/vault/${vault}/GIF.md`);
  const content = page.locator('.cm-content');
  await expect(content).toContainText('Start');
  await content.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('[[Tan');
  await expect(page.locator('.cm-tooltip-autocomplete li', { hasText: 'Tanz.gif' })).toBeVisible();
  await page.keyboard.press('Enter');
  // Typing on lands after the link, not inside it.
  await page.keyboard.type(' danach');
  await expect.poll(() => api.text('GIF.md')).toBe('Start\n![[Tanz.gif]] danach');
  // Off the line, the live preview shows the picture.
  await page.keyboard.press('ControlOrMeta+Home');
  await expect.poll(() => content.evaluate((c) => [...c.querySelectorAll('img')].some((i) => decodeURIComponent(i.src).includes('Tanz.gif') && i.complete && i.naturalWidth > 0))).toBe(true);
});
