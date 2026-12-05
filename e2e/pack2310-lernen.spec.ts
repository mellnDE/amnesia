import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.31 „Lernen“ vereinheitlicht: one fixed bar for Kurse | Karte | Üben (measured: it stands in the same place in every
 * tab, at 1440 and 375 px, also while the data is slow), the map builds areas → cards → arrows and comes back without
 * loading anew, "Eckig" is gone; the tab "Kurse" with the band "Heute", search and filters, an empty area and a planned
 * topic; progress per course on "Üben".
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
const made: string[] = [];
let areaEmpty = '';
let areaNet = '';
let areaBox = '';
let quizCourse = '';
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

const QUIZ = JSON.stringify({ title: 'Quiz', body: [{ type: 'quiz', var: 'q', questions: [{ question: 'Hauptstadt von Frankreich?', options: ['Paris', 'Rom'], answer: 'Paris' }, { question: '2 + 2?', type: 'input', answer: '4' }] }] });

async function course(name: string, areaId: string | null, path: Record<string, unknown>, lessons = 1) {
  const id = (await api.post('/vaults', { name, description: `Beschreibung ${name}` })).vault.id as string;
  made.push(id);
  for (let i = 1; i <= lessons; i++) await api.post(`/vaults/${id}/files`, { path: `0${i} Teil.md`, type: 'file', content: `# Teil ${i}\n\nText.\n` });
  expect((await api.put(`/vaults/${id}/settings`, { course: { enabled: true, path: { topic: name, ...path } } })).status()).toBe(200);
  if (areaId) expect((await api.put(`/courses/${id}/area`, { areaId })).status()).toBe(200);
  return id;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE' })).newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  areaNet = (await api.post('/courses/areas', { name: 'Netz 2310', color: 'blue' })).area.id;
  areaBox = (await api.post('/courses/areas', { name: 'Kisten 2310', color: 'teal' })).area.id;
  areaEmpty = (await api.post('/courses/areas', { name: 'Leer 2310', color: 'red' })).area.id;
  const net = await course('Netzwerk 2310', areaNet, { level: 'einsteiger' });
  await course('Docker 2310', areaBox, { level: 'einsteiger', prerequisites: [{ title: 'Netzwerk 2310' }, { title: 'Container-Netze 2310' }] }, 3);
  await course('Kubernetes 2310', areaBox, { level: 'fortgeschritten', prerequisites: [{ title: 'Docker 2310' }] });
  await api.put('/courses/topics/area', { title: 'Container-Netze 2310', areaId: areaBox });
  await api.put(`/vaults/${net}/course/progress`, { path: '01 Teil.md', done: true });
  const docker = made[1];
  await api.put(`/vaults/${docker}/course/progress`, { path: '01 Teil.md', done: true });
  // A course with a quiz lesson (level "Experte").
  quizCourse = await course('Quiz 2310', areaNet, { level: 'experte' });
  await api.post(`/vaults/${quizCourse}/files`, { path: '02 Fragen/Quiz.md', type: 'file', content: `# Quiz\n\n\`\`\`vault-ui\n${QUIZ}\n\`\`\`\n` });
  await api.del('/courses/target');
});

test.afterAll(async () => {
  await api.del('/courses/target');
  for (const id of made) await api.del(`/vaults/${id}`);
  for (const id of [areaNet, areaBox, areaEmpty]) if (id) await api.del(`/courses/areas/${id}`);
});

/** Where the bar and its tabs stand (rounded px). */
const barBox = () =>
  page.evaluate(() => {
    const r = (sel: string) => {
      const b = document.querySelector(sel)?.getBoundingClientRect();
      return b ? [Math.round(b.left), Math.round(b.top), Math.round(b.width), Math.round(b.height)] : null;
    };
    // The tabs themselves (also measurable on 2.30, for the counter-check) and the bar around them.
    return { tabs: r('.learn-tabs'), head: r('.learn-head') };
  });

for (const vp of [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
])
  test(`the bar stands still in all three tabs at ${vp.width} px, also while the data is slow`, async () => {
    await page.setViewportSize(vp);
    // Every answer of the API 600 ms late: the bar must not wait for anything.
    await page.route('**/api/v1/{courses,vaults}**', async (route) => {
      await new Promise((r) => setTimeout(r, 600));
      await route.continue().catch(() => undefined);
    });
    await page.goto('/#/learn');
    await page.reload();
    await page.locator('.learn-tabs').waitFor();
    const first = await barBox();
    const seen = [first];
    for (const tab of ['Karte', 'Üben', 'Kurse', 'Üben', 'Karte']) {
      await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
      // At once after the click (data still on its way) and once it is there.
      seen.push(await barBox());
      await page.waitForTimeout(800);
      seen.push(await barBox());
    }
    for (const b of seen) expect(b).toEqual(first);
    // Phone: the tabs are the bar's second row over the full width.
    if (vp.width < 640) expect(first.tabs![2]).toBeGreaterThan(vp.width - 40);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.setViewportSize({ width: 1440, height: 900 });
  });

test('nothing moves while the tab "Kurse" loads: the band and the filter row keep their place', async () => {
  await page.route('**/api/v1/{courses,vaults}**', async (route) => {
    await new Promise((r) => setTimeout(r, 700));
    await route.continue().catch(() => undefined);
  });
  await page.goto('/#/learn');
  await page.reload();
  await page.locator('.learn-filters').waitFor();
  const before = await page.locator('.learn-filters').boundingBox();
  await expect(page.locator('.learn-tile', { hasText: 'Docker 2310' }).first()).toBeVisible();
  const after = await page.locator('.learn-filters').boundingBox();
  expect(Math.round(after!.y)).toBe(Math.round(before!.y));
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('the map builds areas first, then cards, the arrows last; back on "Karte" it is there at once', async () => {
  // Each frame: how visible the first area and the arrows are (from the first paint on).
  await page.addInitScript(() => {
    const w = window as unknown as { __cm: { t: number; area: number; svg: number }[] };
    w.__cm = [];
    const t0 = performance.now();
    const tick = () => {
      const area = document.querySelector('.cm-area');
      const svg = document.querySelector('.cm-svg');
      if (area && svg) w.__cm.push({ t: performance.now() - t0, area: Number(getComputedStyle(area).opacity), svg: Number(getComputedStyle(svg).opacity) });
      if (w.__cm.length < 400) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.goto('/#/learn/map');
  await page.reload();
  await expect(page.locator('.cm-card', { hasText: 'Docker 2310' })).toBeVisible();
  await page.waitForTimeout(1200);
  const frames = await page.evaluate(() => (window as unknown as { __cm: { t: number; area: number; svg: number }[] }).__cm);
  expect(frames.length).toBeGreaterThan(5);
  // The arrows are never seen before the area is fully there.
  for (const f of frames) if (f.svg > 0.02) expect(f.area, `frame at ${Math.round(f.t)} ms`).toBeGreaterThan(0.97);
  // … and they do come (not hidden for good).
  expect(frames.at(-1)!.svg).toBe(1);
  await expect(page.getByRole('button', { name: 'Eckig' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Bögen' })).toHaveCount(0);

  // Move the camera, leave, come back: the same place, no loading state, no entry fade.
  await page.getByRole('button', { name: 'Verkleinern' }).click();
  await page.waitForTimeout(800);
  const camera = await page.locator('.cm-world').getAttribute('style');
  await page.getByRole('tab', { name: 'Kurse' }).click();
  await expect(page.locator('.learn-tile', { hasText: 'Docker 2310' }).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Karte' }).click();
  // In the first frame the map is there (the tab changes on the address' hashchange): cards, fully visible, no loading
  // state, the world where it was.
  await page.waitForSelector('.cm');
  const now = await page.evaluate(() => {
    const area = document.querySelector('.cm-area');
    return { warm: !!document.querySelector('.cm.is-warm'), loading: !!document.querySelector('.cm-empty'), area: area ? Number(getComputedStyle(area).opacity) : -1, cards: document.querySelectorAll('.cm-card').length };
  });
  expect(now).toMatchObject({ warm: true, loading: false, area: 1 });
  expect(now.cards).toBeGreaterThan(0);
  expect(await page.locator('.cm-world').getAttribute('style')).toBe(camera);
});

test('old addresses lead to the new ones', async () => {
  await page.goto('/#/lernen');
  await expect(page).toHaveURL(/#\/learn$/);
  await page.goto('/#/lernen/karte');
  await expect(page).toHaveURL(/#\/learn\/map$/);
  await page.goto('/#/lernen/ueben');
  await expect(page).toHaveURL(/#\/learn\/practice$/);
  await page.goto('/#/lernen/pfad');
  await expect(page).toHaveURL(/#\/learn\/track$/);
  await page.goto('/#/kurse');
  await expect(page).toHaveURL(/#\/learn\/map$/);
  await page.goto('/#/ueben');
  await expect(page).toHaveURL(/#\/learn\/practice$/);
  await page.getByRole('tab', { name: 'Kurse' }).click();
  await expect(page).toHaveURL(/#\/learn$/);
});

test('"Kurse": the band "Heute", every area (an empty one too), a planned topic, search and filters', async () => {
  await page.goto('/#/learn');
  const band = page.getByTestId('learn-today');
  await expect(band).toContainText('Noch kein Ziel');
  await band.getByRole('button', { name: 'Ziel festlegen' }).click();
  await expect(page).toHaveURL(/#\/learn\/map$/);
  await api.put('/courses/target', { vaultId: made[2] });
  await page.goto('/#/learn');
  await page.reload();
  await expect(band).toContainText('Dein Pfad zu Kubernetes 2310');
  await expect(band.getByRole('button', { name: 'Weiter' })).toBeVisible();
  // Band and tiles have their final size at once: a fixed height.
  expect(Math.round((await band.boundingBox())!.height)).toBe(68);

  const empty = page.locator('.learn-section', { hasText: 'Leer 2310' });
  await expect(empty.locator('.learn-tile.is-empty-area')).toContainText('Noch kein Kurs in diesem Bereich');
  const box = page.locator('.learn-section', { hasText: 'Kisten 2310' });
  await expect(box.locator('.vault-section-head')).toContainText('+ 1 geplant');
  const planned = box.locator('.learn-tile.is-planned', { hasText: 'Container-Netze 2310' });
  await expect(planned).toContainText('geplant');
  await expect(planned.getByRole('button', { name: 'Mit KI erstellen' })).toBeVisible();
  const docker = box.locator('.learn-tile', { hasText: 'Docker 2310' }).first();
  await expect(docker).toContainText('1 / 3 Lektionen');
  await expect(docker).toContainText('Grundlagen 1 von 2');
  await expect(docker.locator('.learn-tag.is-level')).toHaveText('Einsteiger');
  await expect(box.locator('.learn-tile', { hasText: 'Kubernetes 2310' }).locator('.learn-tag.is-target')).toHaveText('Ziel');

  // Fold an area; it stays folded after a reload.
  await box.getByRole('button', { name: /Kisten 2310/ }).click();
  await expect(box.locator('.learn-tile')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.learn-section', { hasText: 'Kisten 2310' }).locator('.learn-tile')).toHaveCount(0);
  await page.locator('.learn-section', { hasText: 'Kisten 2310' }).getByRole('button', { name: /Kisten 2310/ }).click();

  // Filters: finished, a level, the search; empty areas and planned topics go while filtering.
  // Other specs share the admin (shards): count only this spec's tiles.
  const mine = page.locator('.learn-tile:not(.is-continue)', { hasText: '2310' });
  const count = page.locator('.learn-filter-count');
  await page.getByRole('radio', { name: 'Fertig' }).click();
  await expect(mine).toHaveCount(1);
  await expect(page.locator('.learn-tile', { hasText: 'Netzwerk 2310' })).toHaveCount(1);
  await expect(page.locator('.learn-section', { hasText: 'Leer 2310' })).toHaveCount(0);
  await page.getByRole('radio', { name: 'Alle', exact: true }).click();
  await page.getByRole('radio', { name: 'Fortgeschritten' }).click();
  await expect(mine).toHaveCount(1);
  await expect(count).toContainText(/\d+ von \d+/);
  await page.getByRole('radio', { name: 'Alle Stufen' }).click();
  await page.getByRole('searchbox', { name: 'Kurse durchsuchen' }).fill('beschreibung docker');
  await expect(mine).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Kurse durchsuchen' }).fill('gibt es nicht 2310');
  await expect(page.getByText('Keine Kurse zu diesem Filter')).toBeVisible();
  // The filter is remembered.
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Kurse durchsuchen' })).toHaveValue('gibt es nicht 2310');
  await page.getByRole('button', { name: 'Filter zurücksetzen' }).click();
  await expect(page.locator('.learn-section', { hasText: 'Leer 2310' })).toBeVisible();
});

test('"Üben": the round, then progress per course, then the badges; the switch hides XP', async () => {
  await page.goto('/#/learn/practice');
  const sections = page.locator('.learn-content > .learn-section h2');
  await expect(sections.first()).toHaveText('Runde');
  await expect(sections).toHaveText(['Runde', 'Fortschritt', 'Abzeichen']);
  // The round keeps its size, also with nothing due.
  expect(Math.round((await page.locator('.learn-round').boundingBox())!.height)).toBeGreaterThanOrEqual(284);
  const table = page.getByRole('table', { name: 'Fortschritt je Kurs' });
  await expect(table.getByRole('row', { name: /Netzwerk 2310/ })).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'XP' })).toBeVisible();
  await page.getByRole('switch', { name: 'XP und Serie zeigen' }).click();
  await expect(table.getByRole('columnheader', { name: 'XP' })).toHaveCount(0);
  await expect(sections).toHaveText(['Runde', 'Fortschritt']);
  await page.getByRole('switch', { name: 'XP und Serie zeigen' }).click();
  await expect(sections).toHaveText(['Runde', 'Fortschritt', 'Abzeichen']);
});
