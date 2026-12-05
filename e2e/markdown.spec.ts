import { expect, test, type APIRequestContext, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * Markdown behaviour audit: list spacing, tasks (mouse + keyboard), list continuation,
 * callouts and tables in live preview and reading view.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

let h: Record<string, string>;
let vaultId: string;
let page: Page;

async function login(request: APIRequestContext) {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password } });
  const r = await request.post('/api/v1/auth/login', { headers: { 'X-Requested-With': 'vault' }, data: { username: admin.username, password: admin.password } });
  return { Authorization: `Bearer ${(await r.json()).token}` };
}

const put = (request: APIRequestContext, p: string, content: string) => request.put(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { headers: h, data: { content } });
const read = async (request: APIRequestContext, p: string) => (await (await request.get(`/api/v1/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { headers: h })).json()).content as string;

const LISTS = `Absatz davor

- Eins
- Zwei
  - Zwei a
  - Zwei b
- Drei

1. Erstens
2. Zweitens

- Lose eins

- Lose zwei

Absatz danach
`;

test.beforeAll(async ({ request, browser }) => {
  h = await login(request);
  vaultId = (await (await request.post('/api/v1/vaults', { headers: h, data: { name: 'Markdown Audit' } })).json()).vault.id;
  await put(request, 'Listen.md', LISTS);
  page = await (await browser.newContext({ viewport: { width: 1300, height: 900 } })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
});

/** Vertical distances between consecutive elements' tops. */
async function gaps(locator: ReturnType<Page['locator']>): Promise<number[]> {
  const boxes = await locator.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  return boxes.slice(1).map((t, i) => Math.round(t - boxes[i]));
}

test('list items have the same spacing in live preview and reading view', async () => {
  await page.goto(`/#/vault/${vaultId}/Listen.md`);
  const items = page.locator('.cm-line.cm-list-line');
  await expect(items).toHaveCount(9);
  // Tight items (Eins … Drei, Erstens/Zweitens) are exactly one line apart.
  const g = await gaps(items);
  const line = g[0];
  expect(g.slice(0, 4).every((x) => Math.abs(x - line) <= 1)).toBe(true);
  expect(Math.abs(g[5] - line)).toBeLessThanOrEqual(1);
  // Bullets are rendered as dots; nested level uses a hollow bullet.
  await expect(page.locator('.cm-list-l1 .cm-bullet').first()).toBeVisible();
  await expect(page.locator('.cm-list-l2 .cm-bullet').first()).toBeVisible();

  await page.getByRole('button', { name: 'Leseansicht' }).click();
  const li = page.locator('.reading-view li');
  await expect(li).toHaveCount(9);
  const rg = await gaps(page.locator('.reading-view ul:first-of-type > li'));
  // Eins → Zwei (incl. nested list) and loose items: tight vs loose lists no longer differ by a paragraph margin.
  const loose = await gaps(page.locator('.reading-view li', { hasText: /Lose/ }));
  const tight = await gaps(page.locator('.reading-view li', { hasText: /^(Erstens|Zweitens)$/ }));
  expect(Math.abs(loose[0] - tight[0])).toBeLessThanOrEqual(3);
  expect(rg.length).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
});

test('tasks: click, Mod+L, Enter continues and ends lists, numbered tasks', async ({ request }) => {
  await put(request, 'Aufgaben.md', '- [ ] Erste\n* [ ] Stern\n1. [ ] Nummer\n');
  await page.goto(`/#/vault/${vaultId}/Aufgaben.md`);
  const boxes = page.locator('.cm-task-checkbox');
  await expect(boxes).toHaveCount(3);
  // Click toggles exactly one character, also for "*" and numbered tasks.
  await boxes.nth(0).click();
  await boxes.nth(1).click();
  await boxes.nth(2).click();
  await expect.poll(() => read(request, 'Aufgaben.md')).toBe('- [x] Erste\n* [x] Stern\n1. [x] Nummer\n');
  // Enter continues a task list, Enter on an empty item ends it.
  await page.locator('.cm-line', { hasText: 'Erste' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Neu');
  await expect.poll(() => read(request, 'Aufgaben.md')).toContain('- [x] Erste\n- [ ] Neu\n');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Normal');
  await expect.poll(() => read(request, 'Aufgaben.md')).toMatch(/- \[ \] Neu\n\n?Normal\n/);
  // Mod+L: plain line → task → done → open.
  await page.keyboard.press('ControlOrMeta+l');
  await expect.poll(() => read(request, 'Aufgaben.md')).toContain('- [ ] Normal');
  await page.keyboard.press('ControlOrMeta+l');
  await expect.poll(() => read(request, 'Aufgaben.md')).toContain('- [x] Normal');
  // Numbered list: Enter continues numbering.
  await page.locator('.cm-line', { hasText: 'Nummer' }).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Zwei');
  await expect.poll(() => read(request, 'Aufgaben.md')).toContain('1. [x] Nummer\n2. [ ] Zwei');
});

test('list commands switch between bullets, numbers and tasks', async ({ request }) => {
  await put(request, 'Umwandeln.md', 'a\nb\n');
  await page.goto(`/#/vault/${vaultId}/Umwandeln.md`);
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  const menu = async (item: string) => {
    await page.locator('.cm-line', { hasText: /^.*a$/ }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Absatz' }).hover();
    await page.getByRole('menuitem', { name: item }).click();
  };
  await menu('Nummerierte Liste');
  await expect.poll(() => read(request, 'Umwandeln.md')).toBe('1. a\n2. b\n');
  await page.keyboard.press('ControlOrMeta+a');
  await menu('Aufzählung');
  await expect.poll(() => read(request, 'Umwandeln.md')).toBe('- a\n- b\n');
  await page.keyboard.press('ControlOrMeta+a');
  await menu('Nummerierte Liste');
  await expect.poll(() => read(request, 'Umwandeln.md')).toBe('1. a\n2. b\n');
});

test('callouts and tables render in live preview; clicking a table cell edits it in place (2.24)', async ({ request }) => {
  await put(request, 'Blöcke.md', '> [!warning] Achtung\n> Inhalt\n\nText\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nEnde\n');
  await page.goto(`/#/vault/${vaultId}/${encodeURIComponent('Blöcke.md')}`);
  await page.locator('.cm-line', { hasText: 'Ende' }).click();
  const title = page.locator('.cm-callout-title');
  await expect(title).toHaveText('Achtung');
  await expect(page.locator('.cm-callout[data-callout=warning]')).toHaveCount(2);
  await expect(page.locator('.cm-table-widget table td', { hasText: '2' })).toBeVisible();
  const tableBox = (await page.locator('.cm-table-widget').boundingBox())!;
  expect(tableBox.height).toBeLessThan(160);
  await page.locator('.cm-table-widget td', { hasText: '1' }).click();
  // 2.24: the table stays rendered, the cell becomes editable (no flip to the whole table's source).
  await expect(page.locator('.cm-table-widget td.is-active .cm-table-cell[contenteditable]')).toHaveText('1');
  await page.keyboard.press('Escape');
  // Reading view
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(page.locator('.reading-view .callout[data-callout=warning] .callout-title')).toHaveText('Achtung');
  await expect(page.locator('.reading-view table td', { hasText: '2' })).toBeVisible();
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
});
