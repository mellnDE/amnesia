import { expect, test, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.28: the order question of a quiz is sorted by dragging, like the other sortable lists (lib/reorder.ts); the arrows
 * and Alt+↑/↓ still move it, the order is kept, and once checked nothing moves any more.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let vault = '';
const post = async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json();
const block = (spec: unknown) => '```vault-ui\n' + JSON.stringify(spec) + '\n```';
const ITEMS = ['Planen', 'Bauen', 'Testen', 'Ausliefern'];

const texts = (list: Locator) => list.locator('.iu-quiz-order-text').allTextContents();

const SHOTS = process.env.SHOTS;

async function drag(p: Page, from: Locator, to: Locator, below: boolean, during?: () => Promise<void>) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const [x0, y0] = [a.x + 40, a.y + a.height / 2];
  const [x1, y1] = [b.x + 40, below ? b.y + b.height - 3 : b.y + 3];
  await p.mouse.move(x0, y0);
  await p.mouse.down();
  for (let i = 1; i <= 14; i++) await p.mouse.move(x0 + ((x1 - x0) * i) / 14, y0 + ((y1 - y0) * i) / 14);
  if (during) await during();
  await p.mouse.up();
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE' });
  page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  vault = (await post('/vaults', { name: 'Quiz ziehen 2280' })).vault.id;
  await post(`/vaults/${vault}/files`, {
    path: 'Quiz.md',
    type: 'file',
    content: '# Quiz\n\n' + block({ title: 'Ablauf', body: [{ type: 'quiz', var: 'q', questions: [{ question: 'Bring die Schritte in die richtige Reihenfolge', items: ITEMS }] }] }),
  });
  await page.request.put(`/api/v1/vaults/${vault}/settings`, { headers: CSRF, data: { course: { enabled: true } } });
});

test('dragging sorts the order question like the other lists; arrows and Alt+arrow slide too; kept; locked once checked', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('Quiz.md')}`);
  const list = page.locator('.course-page .iu-quiz-order');
  await expect(list).toHaveClass(/is-sortable/);
  const start = await texts(list);
  expect(start.slice().sort()).toEqual(ITEMS.slice().sort());

  // Drag the first one below the last: the same ghost and gap as elsewhere while it moves.
  const rows = list.locator('> li');
  await drag(page, rows.nth(0), rows.nth(3), true, async () => {
    await expect(page.locator('.reorder-ghost')).toHaveCount(1);
    if (SHOTS) await page.locator('.course-page .iu-quiz').screenshot({ path: `${SHOTS}/quiz-ziehen.png` });
  });
  const afterDrag = [...start.slice(1), start[0]];
  await expect.poll(() => texts(list)).toEqual(afterDrag);
  await expect(page.locator('.reorder-ghost')).toHaveCount(0);

  // Alt+↑ on the focused row and the arrow button move with the same slide.
  await rows.nth(3).focus();
  await page.keyboard.press('Alt+ArrowUp');
  const afterKey = [afterDrag[0], afterDrag[1], afterDrag[3], afterDrag[2]];
  await expect.poll(() => texts(list)).toEqual(afterKey);
  const saved = page.waitForResponse((r) => r.url().includes('/course/progress') && r.request().method() === 'PUT');
  await rows.nth(0).getByRole('button', { name: /^Nach unten/ }).click();
  await saved;
  const afterBtn = [afterKey[1], afterKey[0], afterKey[2], afterKey[3]];
  await expect.poll(() => texts(list)).toEqual(afterBtn);

  // Kept for the reader.
  await page.reload();
  await expect.poll(() => texts(page.locator('.course-page .iu-quiz-order'))).toEqual(afterBtn);

  // Into the right order by dragging only, then checked: nothing moves any more.
  for (let target = 0; target < ITEMS.length; target++) {
    const now = await texts(list);
    const from = now.indexOf(ITEMS[target]);
    if (from === target) continue;
    await drag(page, rows.nth(from), rows.nth(target), false);
    await expect.poll(async () => (await texts(list))[target]).toBe(ITEMS[target]);
  }
  await page.locator('.course-page .iu-quiz').getByRole('button', { name: 'Auswerten' }).click();
  await expect(list).not.toHaveClass(/is-sortable/);
  await expect(list.locator('> li.is-correct')).toHaveCount(4);
  if (SHOTS) await page.locator('.course-page .iu-quiz').screenshot({ path: `${SHOTS}/quiz-geprueft.png` });
  await drag(page, rows.nth(0), rows.nth(3), true);
  expect(await texts(list)).toEqual(ITEMS);
});
