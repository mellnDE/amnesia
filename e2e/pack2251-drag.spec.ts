import { expect, test, type Browser, type BrowserContextOptions, type Locator, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.25.1, Paket A „Verschieben überall wie bei den Vaults“: the groups of the start page, the groups in Administration
 * (now with a stored order) and the AI folders move with `lib/reorder.ts` (ghost with shadow, gap with accent border,
 * the others slide aside); notes and folders of the file tree keep native drag and drop (editor links, AI panel,
 * desktop files) but show a lifted copy instead of the browser's picture, the target folder lights up.
 * SHOTS_DIR=<folder> saves screenshots of the states (light, dark, 375 px).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const SHOTS = process.env.SHOTS_DIR;
let page: Page;
let vault = '';
const vaultGroups: string[] = [];
const adminGroups: string[] = [];

const api = {
  get: async (p: Page, url: string) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (p: Page, url: string, data: unknown = {}) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: async (p: Page, url: string, data: unknown) => (await p.request.put(`/api/v1${url}`, { headers: CSRF, data })).json(),
  del: (p: Page, url: string) => p.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, extra: BrowserContextOptions = {}) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE', ...extra })).newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

/** Presses `from` at its middle (or `grab`), moves in steps to the point `at` gives and – after `during` – lets go. */
async function drag(p: Page, from: Locator, to: Locator, at: (b: { x: number; y: number; width: number; height: number }) => [number, number], during?: () => Promise<void>, grab?: (b: { x: number; y: number; width: number; height: number }) => [number, number]) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  const [x0, y0] = grab ? grab(a) : [a.x + a.width / 2, a.y + a.height / 2];
  const [x1, y1] = at(b);
  await p.mouse.move(x0, y0);
  await p.mouse.down();
  for (let i = 1; i <= 14; i++) await p.mouse.move(x0 + ((x1 - x0) * i) / 14, y0 + ((y1 - y0) * i) / 14);
  if (during) await during();
  await p.mouse.up();
}

/** A native (HTML5) drag like `dragTo` (Playwright notices such a drag reliably only this way), with a look in between. */
async function nativeDrag(p: Page, from: Locator, to: Locator, during?: () => Promise<void>) {
  await from.hover();
  await p.mouse.down();
  await to.hover();
  // A little further: `dragover` on the target, as a hand would.
  const b = (await to.boundingBox())!;
  for (let i = 1; i <= 2; i++) await p.mouse.move(b.x + b.width / 2 + i * 2, b.y + b.height / 2);
  if (during) await during();
  await p.mouse.up();
}

const shot = async (p: Page, name: string) => {
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/A-${name}.png` });
};

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post(page, '/vaults', { name: 'Ziehen 2251' })).vault.id;
  await api.post(page, `/vaults/${vault}/files`, { path: 'Ablage', type: 'folder' });
  for (const n of ['Erste', 'Zweite']) await api.post(page, `/vaults/${vault}/files`, { path: `${n}.md`, type: 'file', content: `Notiz ${n}\n` });
});

test.afterAll(async () => {
  for (const id of vaultGroups) await api.del(page, `/vault-groups/${id}`);
  for (const id of adminGroups) await api.del(page, `/admin/groups/${id}`);
  if (vault) await api.del(page, `/vaults/${vault}`);
});

test('start page: a group moves by its header like a vault card (ghost, gap, the others slide), Escape cancels', async () => {
  for (const name of ['Kat Eins', 'Kat Zwei', 'Kat Drei']) vaultGroups.push((await api.post(page, '/vault-groups', { name })).group.id);
  // Ours first, in this order.
  const others = ((await api.get(page, '/overview')).overview.groups as { id: string }[]).map((g) => g.id).filter((id) => !vaultGroups.includes(id));
  await api.put(page, '/overview', { groupOrder: [...vaultGroups, ...others] });
  await page.goto('/');
  const order = async () => (await page.locator('section[data-section] h2').allTextContents()).filter((n) => n.startsWith('Kat '));
  await expect.poll(order).toEqual(['Kat Eins', 'Kat Zwei', 'Kat Drei']);
  const head = (name: string) => page.locator('section[data-section]', { has: page.getByRole('heading', { name, exact: true }) }).locator('.vault-section-head');

  // „Kat Drei“ by its title onto the upper part of „Kat Eins“; during the drag: ghost in the list, gap, no native drag.
  await drag(
    page,
    head('Kat Drei').locator('h2'),
    head('Kat Eins'),
    (b) => [b.x + 60, b.y + 2],
    async () => {
      await expect(page.locator('.vault-sections > .reorder-ghost')).toHaveCount(1);
      await expect(page.locator('.vault-sections > section[data-reorder="placeholder"]')).toHaveCount(1);
      await expect(page.locator('.vault-sections[data-reordering]')).toHaveCount(1);
      await shot(page, 'kategorien-ziehen');
    },
  );
  await expect.poll(order).toEqual(['Kat Drei', 'Kat Eins', 'Kat Zwei']);
  await expect(page.locator('.reorder-ghost')).toHaveCount(0);
  await page.reload();
  await expect.poll(order).toEqual(['Kat Drei', 'Kat Eins', 'Kat Zwei']);

  // Escape: everything back, nothing saved; the title's click (fold) is not triggered by the drag.
  await drag(page, head('Kat Zwei').locator('h2'), head('Kat Drei'), (b) => [b.x + 60, b.y + 2], async () => {
    await page.keyboard.press('Escape');
  });
  await expect.poll(order).toEqual(['Kat Drei', 'Kat Eins', 'Kat Zwei']);
  await expect(head('Kat Zwei').locator('.vault-section-toggle')).toHaveAttribute('aria-expanded', 'true');
  // A plain click still folds.
  await head('Kat Zwei').locator('h2').click();
  await expect(head('Kat Zwei').locator('.vault-section-toggle')).toHaveAttribute('aria-expanded', 'false');
  await head('Kat Zwei').locator('h2').click();
});

test('file tree: a note dragged into a folder shows a lifted copy, the folder lights up; the note moves', async () => {
  await page.goto(`/#/vault/${vault}`);
  const ti = (name: string) => page.getByRole('treeitem', { name, exact: true });
  await expect(ti('Erste')).toBeVisible();
  await nativeDrag(
    page,
    ti('Erste'),
    ti('Ablage'),
    async () => {
      // The browser's picture is replaced by the copy; the row is the gap, the folder the target.
      await expect(page.locator('body > .drag-ghost')).toHaveCount(1);
      await expect(page.locator('body > .drag-ghost')).toContainText('Erste');
      // (Its text is hidden in the gap, so not found by its name.)
      await expect(page.locator('.tree-item[data-path="Erste.md"]')).toHaveAttribute('data-reorder', 'placeholder');
      await expect(ti('Ablage')).toHaveClass(/drop-target/);
      await shot(page, 'dateibaum-in-ordner');
    },
  );
  await expect(ti('Erste')).toHaveAttribute('aria-level', '2');
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  await expect(page.locator('[data-reorder="placeholder"]')).toHaveCount(0);

  // Still a native drag: the tree's data reach other targets (the AI panel takes them as chips, see pack219-b K1).
  // (Into the editor Playwright's synthetic drag sends no `drop` – with and without the copy, so not checked here.)
});

/**
 * The tree's own `dragstart` (with the copy) fills a DataTransfer that is then dropped on `target` – the way A-1 in
 * pack2182 drops on the editor, but with the data the tree really sends. `at` picks the point (default: the middle).
 */
const treeDrag = (p: Page, path: string, target: string | null, opts: { end?: boolean; at?: 'editor-end' } = {}) =>
  p.evaluate(
    async ({ path, target, opts }) => {
      const w = window as unknown as { __dt?: DataTransfer };
      const row = path ? document.querySelector(`.tree-item[data-path="${CSS.escape(path)}"]`) : null;
      if (row) {
        const r = row.getBoundingClientRect();
        w.__dt = new DataTransfer();
        row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: w.__dt, clientX: r.left + 10, clientY: r.top + 5 }));
        await new Promise((ok) => setTimeout(ok, 30));
      }
      const dt = w.__dt!;
      // Only taken (null): the drag ends here, its data stay for a later drop.
      if (!target) {
        row?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
        return [...dt.types];
      }
      const el = document.querySelector(target) as HTMLElement & { cmView?: { view: any }; cmTile?: { view: any } };
      let [x, y] = [0, 0];
      if (opts.at === 'editor-end') {
        const v = (el.cmTile ?? el.cmView)!.view;
        const c = v.coordsAtPos(v.state.doc.length);
        [x, y] = [c.left + 1, (c.top + c.bottom) / 2];
      } else {
        const b = el.getBoundingClientRect();
        [x, y] = [b.left + b.width / 2, b.top + Math.min(b.height / 2, 40)];
      }
      for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
      if (row && opts.end !== false) row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
      return [...dt.types];
    },
    { path, target, opts },
  );

test('file tree: its drags still reach the editor (link), the bookmarks and the AI panel; desktop files still upload', async () => {
  await page.goto(`/#/vault/${vault}/Zweite.md`);
  const editor = page.locator('.cm-content');
  await expect(editor).toContainText('Notiz Zweite');
  // Editor: a link where it is dropped (the copy is shown and gone again).
  const types = await treeDrag(page, 'Ablage/Erste.md', '.cm-content', { at: 'editor-end' });
  expect(types).toEqual(expect.arrayContaining(['application/x-vault-path', 'application/x-vault-type', 'application/x-vault-id']));
  // (Live Preview shows the link as „Erste“: the source is checked.)
  const source = () => page.evaluate(() => {
    const el = document.querySelector('.cm-content') as unknown as { cmView?: { view: any }; cmTile?: { view: any } };
    return (el.cmTile ?? el.cmView)!.view.state.doc.toString() as string;
  });
  await expect.poll(source).toContain('[[Erste]]');
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  await expect(page.locator('[data-reorder="placeholder"]')).toHaveCount(0);

  // Bookmarks: the same data dropped on the panel make a bookmark.
  // (The tab row shows once there is a bookmark.)
  await page.getByRole('treeitem', { name: 'Zweite', exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Lesezeichen setzen' }).click();
  await treeDrag(page, 'Ablage/Erste.md', null);
  await page.getByRole('tab', { name: 'Lesezeichen' }).click();
  await expect(page.locator('.bookmarks-panel')).toBeVisible();
  await treeDrag(page, '', '.bookmarks-panel');
  await expect.poll(async () => ((await api.get(page, `/vaults/${vault}/bookmarks`)).items as { path?: string }[]).map((b) => b.path)).toContain('Ablage/Erste.md');
  await page.getByRole('tab', { name: 'Dateien' }).click();
  await expect(page.locator('.tree-item[data-path="Ablage"]')).toBeVisible();

  // Desktop files dropped on the tree are uploaded (into the folder under the pointer).
  await page.evaluate(() => {
    const el = document.querySelector('.tree-item[data-path="Ablage"]')!;
    const r = el.getBoundingClientRect();
    const dt = new DataTransfer();
    dt.items.add(new File(['Vom Desktop'], 'Desktop 2251.md', { type: 'text/markdown' }));
    for (const type of ['dragenter', 'dragover', 'drop']) el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  });
  await expect(page.locator('.tree-item[data-path="Ablage/Desktop 2251.md"]')).toBeVisible();
  // (AI panel: a real drag of a tree row onto the question box – pack219-b K1.)
});

test('Administration › Gruppen: groups can be dragged; the order is stored on the server; Alt+↑/↓', async () => {
  for (const name of ['Reihe A 2251', 'Reihe B 2251', 'Reihe C 2251']) adminGroups.push((await api.post(page, '/admin/groups', { name })).group.id);
  const all = ((await api.get(page, '/admin/groups')).groups as { id: string }[]).map((g) => g.id);
  await api.put(page, '/admin/groups/order', { ids: [...adminGroups, ...all.filter((id) => !adminGroups.includes(id))] });
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Gruppen' }).click();
  const names = async () => (await page.locator('.group-item .group-item-name').allTextContents()).filter((n) => n.startsWith('Reihe '));
  await expect.poll(names).toEqual(['Reihe A 2251', 'Reihe B 2251', 'Reihe C 2251']);
  const item = (name: string) => page.locator('.group-item', { hasText: name });

  await drag(
    page,
    item('Reihe C 2251'),
    item('Reihe A 2251'),
    (b) => [b.x + 40, b.y + 2],
    async () => {
      await expect(page.locator('.groups-list > .reorder-ghost')).toHaveCount(1);
      await expect(page.locator('.groups-list > .group-item[data-reorder="placeholder"]')).toHaveCount(1);
      await shot(page, 'gruppen-ziehen');
    },
  );
  await expect.poll(names).toEqual(['Reihe C 2251', 'Reihe A 2251', 'Reihe B 2251']);
  const stored = async () => ((await api.get(page, '/admin/groups')).groups as { name: string }[]).map((g) => g.name).filter((n) => n.startsWith('Reihe '));
  await expect.poll(stored).toEqual(['Reihe C 2251', 'Reihe A 2251', 'Reihe B 2251']);

  // Alt+↓ on the focused group.
  await item('Reihe C 2251').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(stored).toEqual(['Reihe A 2251', 'Reihe C 2251', 'Reihe B 2251']);
  await page.reload();
  await page.getByRole('tab', { name: 'Gruppen' }).click();
  await expect.poll(names).toEqual(['Reihe A 2251', 'Reihe C 2251', 'Reihe B 2251']);
});

/* ---------- Gegenprüfung A, Nachtrag (AV-05, AV-06): table columns, views menu, kanban cards by touch ---------- */

const putFile = (p: Page, path: string, content: string) => p.request.put(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent(path)}`, { headers: CSRF, data: { content } });
const readFile = async (p: Page, path: string) => (await (await p.request.get(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).json()).content as string;
const shot2 = async (p: Page, name: string) => {
  if (SHOTS) await p.screenshot({ path: `${SHOTS}/AV2-${name}.png` });
};

test('base table: a column moves by its head like a vault card (cells follow, the order is saved); resize and sort still work', async () => {
  for (const [n, s, prio] of [['Alpha', 'Offen', 1], ['Beta', 'Erledigt', 2]] as const) await putFile(page, `Spalten/${n}.md`, `---\nstatus: ${s}\nprio: ${prio}\n---\n`);
  await putFile(page, 'Spalten.base', 'filters: file.inFolder("Spalten")\nviews:\n  - type: table\n    name: Tabelle\n    order:\n      - file.name\n      - status\n      - prio\n');
  await page.goto(`/#/vault/${vault}/${encodeURIComponent('Spalten.base')}`);
  const base = page.locator('.base-file-view .base-view');
  const heads = () => base.locator('thead th[data-property]').evaluateAll((els) => els.map((e) => e.getAttribute('data-property')));
  await expect.poll(heads).toEqual(['file.name', 'note.status', 'note.prio']);
  // (During the change of screens the page takes no pointer events.)
  await expect(page.locator('html')).not.toHaveClass(/screen-transition/);
  const th = (id: string) => base.locator(`thead th[data-property="${id}"]`);
  const cell = (id: string) => base.locator(`tbody tr[data-path="Spalten/Alpha.md"] td[data-property="${id}"]`);

  // „prio“ by its head onto the left part of „status“: ghost in the head row, the column is a gap, its cells too; the
  // cells of „status“ move aside with their head.
  await drag(
    page,
    th('note.prio').locator('.base-th'),
    th('note.status'),
    (b) => [b.x + 8, b.y + b.height / 2],
    async () => {
      await expect(base.locator('thead tr > th.reorder-ghost')).toHaveCount(1);
      await expect(th('note.prio')).toHaveAttribute('data-reorder', 'placeholder');
      await expect.poll(() => cell('note.status').evaluate((el) => getComputedStyle(el).transform)).not.toBe('none');
      await expect.poll(() => cell('note.prio').evaluate((el) => getComputedStyle(el).visibility === 'visible' && getComputedStyle(el.firstElementChild ?? el).visibility)).toBe('hidden');
      await shot2(page, 'tabelle-spalte-ziehen');
    },
  );
  await expect.poll(heads).toEqual(['file.name', 'note.prio', 'note.status']);
  await expect.poll(() => readFile(page, 'Spalten.base')).toMatch(/order:\n\s+- file\.name\n\s+- prio\n\s+- status/);
  // The cells end where their heads are, nothing stays shifted, no copy left; the click after the drag did not sort.
  await expect(base.locator('.reorder-ghost')).toHaveCount(0);
  await expect.poll(() => cell('note.status').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await expect.poll(() => base.locator('tbody tr[data-path="Spalten/Alpha.md"] td').evaluateAll((els) => els.map((e) => e.getAttribute('data-property')))).toEqual(['file.name', 'note.prio', 'note.status']);
  expect(await readFile(page, 'Spalten.base')).not.toContain('sort:');

  // Escape: everything back, nothing saved.
  await drag(page, th('note.status').locator('.base-th'), th('file.name'), (b) => [b.x + 8, b.y + b.height / 2], async () => {
    await page.keyboard.press('Escape');
  });
  await expect.poll(heads).toEqual(['file.name', 'note.prio', 'note.status']);
  await expect(base.locator('.reorder-ghost')).toHaveCount(0);
  // (The heads slide back for 0.2 s; the grip is measured once they stand still.)
  await expect(base.locator('thead tr[data-reordering]')).toHaveCount(0);

  // The resize grip still sets the width (no drag of the column).
  const before = (await th('note.prio').boundingBox())!;
  const grip = (await th('note.prio').locator('.base-col-resizer').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(grip.x + grip.width / 2 + i * 10, grip.y + grip.height / 2);
  await expect(base.locator('.reorder-ghost')).toHaveCount(0);
  await page.mouse.up();
  await expect.poll(() => readFile(page, 'Spalten.base')).toMatch(/columnSize:\n\s+note\.prio: \d+/);
  expect((await th('note.prio').boundingBox())!.width).toBeGreaterThan(before.width + 40);
  await expect.poll(heads).toEqual(['file.name', 'note.prio', 'note.status']);

  // A plain click on the head still sorts.
  await th('note.status').locator('.base-th').click();
  await expect.poll(() => readFile(page, 'Spalten.base')).toMatch(/sort:\n\s+- property: status\n\s+direction: ASC/);
});

test('base views menu: views can be dragged in the menu; „Sicht nach oben“ keeps it open and the entries slide', async () => {
  await putFile(page, 'Sichten.base', 'views:\n  - type: table\n    name: Eins\n  - type: table\n    name: Zwei\n  - type: cards\n    name: Drei\n');
  await page.goto(`/#/vault/${vault}/${encodeURIComponent('Sichten.base')}`);
  const base = page.locator('.base-file-view .base-view');
  await expect(page.locator('html')).not.toHaveClass(/screen-transition/);
  const names = async () => (await readFile(page, 'Sichten.base')).match(/name: \S+/g)?.map((n) => n.slice(6));
  const menu = page.locator('.context-menu');
  const entries = () => menu.locator('.menu-row[data-reorder-key]').evaluateAll((els) => els.map((e) => e.getAttribute('data-reorder-key')));
  await base.getByRole('button', { name: 'Sicht ändern' }).click();
  await expect.poll(entries).toEqual(['Eins', 'Zwei', 'Drei']);
  const row = (n: string) => menu.locator(`.menu-row[data-reorder-key="${n}"]`);

  // „Drei“ onto the upper part of „Eins“: ghost, gap, the others slide; the menu stays open, the order is saved.
  await drag(
    page,
    row('Drei'),
    row('Eins'),
    (b) => [b.x + 30, b.y + 2],
    async () => {
      await expect(menu.locator(':scope > .reorder-ghost')).toHaveCount(1);
      await expect(row('Drei')).toHaveAttribute('data-reorder', 'placeholder');
      await shot2(page, 'sichten-ziehen');
    },
  );
  await expect.poll(entries).toEqual(['Drei', 'Eins', 'Zwei']);
  await expect.poll(names).toEqual(['Drei', 'Eins', 'Zwei']);
  await expect(menu).toBeVisible();
  // The current view („Eins“) stays chosen.
  await expect(row('Eins')).toContainText('✓');

  // „Sicht nach oben“: the menu stays open, „Eins“ slides up and lights up.
  await menu.getByRole('menuitem', { name: 'Sicht nach oben' }).click();
  await expect.poll(entries).toEqual(['Eins', 'Drei', 'Zwei']);
  await expect(menu).toBeVisible();
  await expect(row('Eins')).toHaveAttribute('data-reorder', 'dropped');
  await expect.poll(names).toEqual(['Eins', 'Drei', 'Zwei']);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});

test('kanban: a card moves by touch after holding it (a quick swipe scrolls, holding still opens the menu)', async ({ browser }) => {
  await putFile(page, 'Brett/Karte.md', '---\nstatus: Offen\n---\n');
  await putFile(page, 'Brett/Andere.md', '---\nstatus: Erledigt\n---\n');
  await putFile(page, 'Brett.base', 'filters: file.inFolder("Brett")\nviews:\n  - type: kanban\n    name: Board\n    groupBy:\n      property: status\n      direction: ASC\n');
  const p = await login(browser, { viewport: { width: 1600, height: 900 }, hasTouch: true });
  await p.goto(`/#/vault/${vault}/${encodeURIComponent('Brett.base')}`);
  const base = p.locator('.base-file-view .base-view');
  const col = (name: string) => base.locator('.kanban-column', { has: p.locator('.kanban-column-title', { hasText: new RegExp(`^${name}$`) }) });
  const card = col('Offen').locator('.kanban-card-wrap', { hasText: 'Karte' });
  await expect(card).toBeVisible();
  await expect(p.locator('html')).not.toHaveClass(/screen-transition/);
  const cdp = await p.context().newCDPSession(p);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const a = (await card.boundingBox())!;
  const b = (await col('Erledigt').boundingBox())!;
  const [x0, y0] = [a.x + a.width / 2, a.y + a.height / 2];
  const [x1, y1] = [b.x + 40, b.y + 80];

  // A quick swipe: no drag.
  await touch('touchStart', x0, y0);
  for (let i = 1; i <= 6; i++) await touch('touchMove', x0 + i * 20, y0);
  await expect(p.locator('body > .kanban-ghost')).toHaveCount(0);
  await touch('touchEnd');
  expect(await readFile(p, 'Brett/Karte.md')).toContain('status: Offen');

  // Held still: the long-press menu, no drag.
  await touch('touchStart', x0, y0);
  await p.waitForTimeout(700);
  await expect(p.locator('.context-menu')).toBeVisible();
  await touch('touchEnd');
  await expect(card).not.toHaveAttribute('data-reorder', 'placeholder');
  await p.keyboard.press('Escape');
  await expect(p.locator('.context-menu')).toHaveCount(0);

  // Held 250 ms, then moved: the copy follows the finger, the card is the gap, the target column lights up.
  await touch('touchStart', x0, y0);
  await p.waitForTimeout(350);
  for (let i = 1; i <= 12; i++) await touch('touchMove', x0 + ((x1 - x0) * i) / 12, y0 + ((y1 - y0) * i) / 12);
  await expect(p.locator('body > .kanban-ghost')).toHaveCount(1);
  await expect(card).toHaveAttribute('data-reorder', 'placeholder');
  await expect(col('Erledigt')).toHaveClass(/drop-target/);
  // (The long-press menu does not open during the drag.)
  await p.waitForTimeout(400);
  await expect(p.locator('.context-menu')).toHaveCount(0);
  await shot2(p, 'kanban-touch');
  await touch('touchEnd');
  await expect.poll(() => readFile(p, 'Brett/Karte.md')).toContain('status: Erledigt');
  await expect(col('Erledigt').locator('.kanban-card', { hasText: 'Karte' })).toBeVisible();
  await expect(p.locator('.kanban-ghost')).toHaveCount(0);
  await expect(p.locator('.context-menu')).toHaveCount(0);
  await cdp.detach();
  await p.context().close();
});

/**
 * ABN-W1 (Abnahme 2.25.1): in WebKit the first press after a native drag and drop came as `mousedown` only, without
 * `pointerdown` – the pointer moves (Kanban cards, `useReorder`) did not start and text was selected instead. Runs in
 * Chromium too (no double start); the WebKit run needs a project with `browserName: 'webkit'`.
 */
test('after a native drag in the file tree the next pointer drag starts at once (kanban card and column; ABN-W1)', async ({ browser }) => {
  for (const n of ['W1 Eins', 'W1 Zwei']) await putFile(page, `${n}.md`, `Notiz ${n}\n`);
  await putFile(page, 'W1/Karte.md', '---\nstatus: Offen\n---\n');
  await putFile(page, 'W1/Andere.md', '---\nstatus: Erledigt\n---\n');
  // (A column without cards disappears: a third one stays when "Offen" is empty.)
  await putFile(page, 'W1/Neu.md', '---\nstatus: Neu\n---\n');
  await putFile(page, 'W1.base', 'filters: file.inFolder("W1")\nviews:\n  - type: kanban\n    name: Board\n    groupBy:\n      property: status\n      direction: ASC\n');
  const p = await login(browser, { viewport: { width: 1800, height: 900 } });
  await p.goto(`/#/vault/${vault}/${encodeURIComponent('W1.base')}`);
  await expect(p.locator('html')).not.toHaveClass(/screen-transition/);
  const ti = (name: string) => p.getByRole('treeitem', { name, exact: true });
  const base = p.locator('.base-file-view .base-view');
  const col = (name: string) => base.locator('.kanban-column', { has: p.locator('.kanban-column-title', { hasText: new RegExp(`^${name}$`) }) });
  const titles = async () => (await base.locator('.kanban-column[data-kanban-col] .kanban-column-title').allTextContents()).map((x) => x.trim());
  const card = col('Offen').locator('.kanban-card-wrap', { hasText: 'Karte' });
  await expect(card).toBeVisible();
  const selection = () => p.evaluate(() => String(window.getSelection() ?? ''));
  // Exactly one `pointerdown` per press – the real one (Chromium) or the fallback's (WebKit), never both.
  await p.evaluate(() => {
    const w = window as unknown as { __downs: number };
    w.__downs = 0;
    window.addEventListener('pointerdown', () => w.__downs++, true);
  });
  const downs = () =>
    p.evaluate(() => {
      const w = window as unknown as { __downs: number };
      const n = w.__downs;
      w.__downs = 0;
      return n;
    });

  // 1. A native drag (note into a folder), right after it a Kanban card – without a click in between.
  await nativeDrag(p, ti('W1 Eins'), ti('Ablage'));
  await expect(p.locator('.tree-item[data-path="Ablage/W1 Eins.md"]')).toHaveCount(1);
  await downs();
  await drag(p, card, col('Erledigt'), (b) => [b.x + 40, b.y + 80], async () => {
    await expect(p.locator('body > .kanban-ghost')).toHaveCount(1);
    await expect(card).toHaveAttribute('data-reorder', 'placeholder');
  });
  await expect.poll(() => readFile(p, 'W1/Karte.md')).toContain('status: Erledigt');
  await expect(p.locator('.kanban-ghost')).toHaveCount(0);
  expect(await selection()).toBe('');
  expect(await downs()).toBe(1);

  // 2. Again, then a column by its head (useReorder).
  await nativeDrag(p, ti('W1 Zwei'), ti('Ablage'));
  await expect(p.locator('.tree-item[data-path="Ablage/W1 Zwei.md"]')).toHaveCount(1);
  await downs();
  const before = await titles();
  expect(before.length).toBeGreaterThanOrEqual(2);
  const head = (name: string) => col(name).locator('.kanban-column-head');
  await drag(p, head(before[1]), head(before[0]), (b) => [b.x + 10, b.y + b.height / 2], async () => {
    await expect(base.locator('.kanban-board > .reorder-ghost')).toHaveCount(1);
  });
  await expect.poll(async () => (await titles()).slice(0, 2)).toEqual([before[1], before[0]]);
  expect(await selection()).toBe('');
  expect(await downs()).toBe(1);
  await p.context().close();
});

test('screenshots in dark mode and at 375 px (only with SHOTS_DIR)', async ({ browser }) => {
  test.skip(!SHOTS, 'SHOTS_DIR not set');
  for (const [name, extra] of [
    ['dunkel', { colorScheme: 'dark' }],
    ['375', { viewport: { width: 375, height: 812 }, hasTouch: true, isMobile: true }],
  ] as const) {
    const p = await login(browser, extra as BrowserContextOptions);
    await p.goto('/');
    const head = (n: string) => p.locator('section[data-section]', { has: p.getByRole('heading', { name: n, exact: true }) }).locator('.vault-section-head');
    await expect(head('Kat Eins')).toBeVisible();
    if (name === 'dunkel') {
      await drag(p, head('Kat Eins').locator('h2'), head('Kat Drei'), (b) => [b.x + 60, b.y + 4], () => shot(p, `kategorien-ziehen-${name}`));
      await p.keyboard.press('Escape');
      await p.goto(`/#/vault/${vault}`);
      const ti = (n: string) => p.getByRole('treeitem', { name: n, exact: true });
      await expect(ti('Zweite')).toBeVisible();
      // (Moves „Zweite“ into „Ablage“ too; the vault is deleted afterwards.)
      await nativeDrag(p, ti('Zweite'), ti('Ablage'), () => shot(p, `dateibaum-in-ordner-${name}`));
    } else {
      await shot(p, `startseite-${name}`);
    }
    await p.context().close();
  }
});
