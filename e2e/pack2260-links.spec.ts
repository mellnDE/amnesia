import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.26 (T4): link cards by site – Reddit (subreddit, OP, age, votes, comments, picture left), X (author, handle,
 * numbers), YouTube (length, views), articles and forums (author, date, reading time, comments) – and editing a link
 * that is shown as a card: a click on the card or beside it edits the line, arrow keys stop in it, only the title,
 * ↗ or Ctrl/⌘+click open it. AI_MOCK: the sites are the fake ones of ai-mock-links.ts.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });
let page: Page;
let vault = '';
const api = {
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};
const put = (path: string, content: string) => api.put(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { content });
const view = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    const v = (el.cmTile ?? el.cmView).view;
    return { line: v.state.doc.lineAt(v.state.selection.main.head).text as string, doc: v.state.doc.toString() as string };
  });

const REDDIT = 'https://www.reddit.com/r/selfhosted/comments/abc123/mein_setup/';
const X = 'https://x.com/janedev/status/1111111111';
const NOTE = ['# Links 2260', 'Oben:', REDDIT, 'Text direkt unter der Karte', X, 'https://blog.linkmock.test/ki', 'https://forum.linkmock.test/t/1', 'https://www.youtube.com/watch?v=Jf4rN7aQx2E', 'Ende', ''].join('\n');
const card = (text: string) => page.locator('.cm-link-widget .link-card:not(.is-loading)', { hasText: text });

async function openNote(path: string) {
  await page.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(async () => {
    if (await page.locator('.reading-view').isVisible()) await page.getByRole('button', { name: 'Bearbeiten' }).click({ timeout: 1000 });
    await expect(page.locator('.cm-content')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect.poll(async () => (await view(page)).doc).toContain('Links 2260');
  // The cursor at the top (no line with a card in it).
  await page.locator('.cm-content').evaluate((el: any) => (el.cmTile ?? el.cmView).view.dispatch({ selection: { anchor: 0 } }));
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await api.put('/admin/settings', { linkPreviews: true, linkPreviewsX: true });
  await api.patch('/auth/me/settings', { editor: { linkPreviews: true, playVideos: false, mode: 'live' } });
  vault = (await api.post('/vaults', { name: 'Paket 2260 Links' })).vault.id;
  await put('Links.md', NOTE);
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  await api.put('/admin/settings', { linkPreviews: true, linkPreviewsX: true });
});

test('cards by site: Reddit, X, article, forum, YouTube', async () => {
  await openNote('Links.md');
  const reddit = card('Mein Unraid-Setup');
  await expect(reddit.locator('.link-card-site')).toContainText('r/selfhosted');
  await expect(reddit.locator('.link-card-site')).toContainText('u/homelab_hero');
  await expect(reddit.locator('.link-card-site')).toContainText(/vor \d+ Monaten/);
  await expect(reddit.locator('.link-card-desc')).toContainText('Backups zuerst');
  await expect(reddit.locator('.link-card-stat.is-score')).toHaveText('2412');
  await expect(reddit.locator('.link-card-stat.is-comments')).toHaveAttribute('aria-label', '318 Kommentare');
  await expect(reddit.locator('.link-card-stat.is-ratio')).toHaveText('96 %');
  // The picture on the left.
  await expect(reddit).toHaveAttribute('data-media', 'left');
  const [img, body] = await Promise.all([reddit.locator('.link-card-media').boundingBox(), reddit.locator('.link-card-body').boundingBox()]);
  expect(img!.x).toBeLessThan(body!.x);

  const x = card('SQLite');
  await expect(x.locator('.link-card-author')).toHaveText('Jane Dev');
  await expect(x.locator('.link-card-site')).toContainText('@janedev');
  await expect(x.locator('.link-card-stat.is-likes')).toHaveAttribute('aria-label', '5100 Likes');
  await expect(x.locator('.link-card-stat.is-reposts')).toHaveText('890');

  const blog = card('lokale KI-Modelle');
  await expect(blog.locator('.link-card-site')).toContainText('von Max Muster');
  await expect(blog.locator('.link-card-site')).toContainText('6 min Lesezeit');
  const forum = card('Docker-Container startet');
  await expect(forum.locator('.link-card-site')).toContainText('von tux42');
  await expect(forum.locator('.link-card-stat.is-comments')).toHaveText('27');

  const yt = card('Javafarn');
  await expect(yt.locator('.link-card-duration')).toHaveText('12:04');
  await expect(yt.locator('.link-card-stat.is-views')).toHaveText(/1,8\s?Mio\./);
});

test('editing: a click on the card or beside it shows the address; nothing opens', async () => {
  await page.evaluate(() => {
    (window as any).__opened = [];
    window.open = ((u: string) => void (window as any).__opened.push(u)) as any;
  });
  const reddit = card('Mein Unraid-Setup');
  await reddit.locator('.link-card-desc').click();
  await expect.poll(async () => (await view(page)).line).toBe(REDDIT);
  await expect(page.locator('.cm-line', { hasText: REDDIT })).toBeVisible();
  // Out of the line again (the card comes back), then the free space right of the card.
  await page.locator('.cm-line', { hasText: 'Ende' }).click();
  await expect(page.locator('.cm-line', { hasText: REDDIT })).toHaveCount(0);
  await expect(card('Mein Unraid-Setup')).toBeVisible();
  const widget = page.locator('.cm-link-widget').filter({ has: page.locator('.link-card', { hasText: 'Mein Unraid-Setup' }) });
  const box = (await widget.boundingBox())!;
  const cardBox = (await card('Mein Unraid-Setup').boundingBox())!;
  expect(box.width).toBeGreaterThan(cardBox.width + 40);
  // Relative to the widget at the moment of the click (the card's height settles the scroll position a moment later).
  await widget.click({ position: { x: box.width - 10, y: box.height / 2 } });
  await expect.poll(async () => (await view(page)).line).toBe(REDDIT);
  expect(await page.evaluate(() => (window as any).__opened)).toEqual([]);
});

test('arrow keys stop in a line shown as a card, up and down', async () => {
  await page.locator('.cm-line', { hasText: 'Oben:' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await view(page)).line).toBe(REDDIT);
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await view(page)).line).toBe('Text direkt unter der Karte');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await view(page)).line).toBe(X);
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await view(page)).line).toBe('Text direkt unter der Karte');
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await view(page)).line).toBe(REDDIT);
});

test('opening on purpose: the title, ↗ and Ctrl/⌘+click', async () => {
  await page.locator('.cm-line', { hasText: 'Ende' }).click();
  await page.evaluate(() => ((window as any).__opened = []));
  await card('Mein Unraid-Setup').locator('a.link-card-title').click();
  await card('SQLite').getByRole('button', { name: 'Link öffnen' }).click();
  await card('lokale KI-Modelle').locator('.link-card-desc').click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] });
  expect(await page.evaluate(() => (window as any).__opened)).toEqual([REDDIT, X, 'https://blog.linkmock.test/ki']);
  expect((await view(page)).line).toBe('Ende');
});

test('reading view: the whole card opens the link', async () => {
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  const reading = page.locator('.reading-view .markdown-body .link-preview a.link-card', { hasText: 'Mein Unraid-Setup' });
  await expect(reading).toBeVisible();
  await page.evaluate(() => ((window as any).__opened = []));
  await reading.locator('.link-card-desc').click();
  expect(await page.evaluate(() => (window as any).__opened)).toEqual([REDDIT]);
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
});
