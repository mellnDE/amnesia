import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.28 (C): the central course map – the button "Kurse" on the start page (only with courses), areas as fields, a new
 * area and a course moved into it, a link made and removed in the panel, zoom and pan; the phone sheet.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
const ids: Record<string, string> = {};
const api = async (method: string, url: string, data: unknown = {}) => (await page.request.fetch(`/api/v1${url}`, { method, headers: CSRF, data })).json();
const SHOTS = process.env.SHOTS;

async function course(name: string, path?: unknown) {
  const id = (await api('POST', '/vaults', { name })).vault.id as string;
  await api('POST', `/vaults/${id}/files`, { path: 'Lektion.md', type: 'file', content: '# L' });
  await api('PUT', `/vaults/${id}/settings`, { course: { enabled: true, ...(path ? { path } : {}) } });
  ids[name] = id;
  return id;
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
  await course('Karte Algebra 2280', { topic: 'Karte Algebra 2280', next: [{ title: 'Karte Statistik 2280', why: 'Rechnen mit Matrizen' }] });
  await course('Karte Statistik 2280');
  await course('Karte Laufen 2280');
});

test('the button opens the map; areas are fields; a course moves into a new area; a link is made and removed', async () => {
  await page.goto('/');
  // 2.30 (B): "Lernen" in the top bar, the map is its tab "Karte".
  await page.getByRole('button', { name: /^Lernen( – |$)/ }).click();
  await expect(page).toHaveURL(/#\/learn$/);
  await page.getByRole('tab', { name: 'Karte' }).click();
  await expect(page).toHaveURL(/#\/learn\/map$/);
  const card = (name: string) => page.locator('.cm-card', { hasText: name });
  await expect(card('Karte Algebra 2280')).toBeVisible();
  // The path's link to an existing course is drawn.
  await expect(page.locator('.cm-edge')).not.toHaveCount(0);

  // A new area through the bar of "Lernen" (2.31: "Neuer Bereich" on the right), then the course moved into it from its panel.
  await page.getByRole('button', { name: 'Neuer Bereich', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Mathe 2280');
  await page.getByRole('dialog').getByRole('button', { name: 'Anlegen' }).click();
  await expect(page.locator('.cm-area-head', { hasText: 'Mathe 2280' })).toBeVisible();
  await card('Karte Algebra 2280').click();
  const panel = page.locator('.cm-panel');
  await expect(panel.getByRole('heading', { name: 'Karte Algebra 2280' })).toBeVisible();
  await expect(panel.locator('.cm-links li', { hasText: 'Karte Statistik 2280' })).toContainText('Rechnen mit Matrizen');
  const area = (await api('GET', '/courses/map')).areas.find((a: { name: string }) => a.name === 'Mathe 2280').id;
  await panel.getByRole('combobox').selectOption(area);
  await expect.poll(async () => (await api('GET', '/courses/map')).courses.find((c: { vaultId: string }) => c.vaultId === ids['Karte Algebra 2280']).areaId).toBe(area);

  // A planned topic as a follow-up, then removed again.
  await panel.getByRole('button', { name: 'Weiterführendes Thema hinzufügen' }).click();
  await page.getByRole('dialog').getByLabel('Kurs oder Thema').fill('Karte Optimierung 2280');
  await page.getByRole('dialog').getByRole('button', { name: 'Hinzufügen' }).click();
  await expect(card('Karte Optimierung 2280')).toContainText('geplant');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/kurskarte-e2e.png` });
  await panel.getByRole('button', { name: 'Verknüpfung entfernen: Karte Optimierung 2280' }).click();
  await expect(card('Karte Optimierung 2280')).toHaveCount(0);
});

test('C-12: overview as a path; a click into an area opens it; a course in focus with the rest faded; Esc one step back; C-5', async () => {
  await page.goto('/#/learn/map');
  // The page stays from the test before (same address): a fresh map starts with the overview.
  await page.reload();
  // Algebra (Mathe) → Statistik (no area): one arrow from area to area, with its number.
  await expect(page.locator('.cm-area-edge')).toHaveCount(1);
  await expect(page.locator('.cm-area-badge')).toHaveText('1');
  // C-13: curved arrows; since 2.31 the only style ("Eckig" and its switch are gone).
  // 2.30 (C-20): inside an area a tree (square runs); the arrows between areas and across columns are curves.
  const paths = () => page.locator('.cm-edge:not(.is-main):not(.is-branch), .cm-area-edge').evaluateAll((es) => es.map((e) => e.getAttribute('d') ?? ''));
  for (const d of await paths()) expect(d).toMatch(/^M[\d.,-]+ C/);
  await expect(page.getByRole('button', { name: 'Eckig' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Übersicht' })).toHaveCount(0);
  // Statistik in focus: its area (with Laufen, faded), Algebra on the left, the learning path, the panel.
  await page.locator('.cm-card', { hasText: 'Karte Statistik 2280' }).click();
  await expect(page.locator('.cm-card', { hasText: 'Karte Statistik 2280' })).toHaveClass(/is-self/);
  await expect(page.locator('.cm-card', { hasText: 'Karte Laufen 2280' })).toHaveClass(/fade-x/);
  const [algebra, statistik] = await Promise.all([page.locator('.cm-card', { hasText: 'Karte Algebra 2280' }).boundingBox(), page.locator('.cm-card', { hasText: 'Karte Statistik 2280' }).boundingBox()]);
  expect(algebra!.x + algebra!.width).toBeLessThan(statistik!.x);
  await expect(page.locator('.cm-chain')).toContainText('Karte Algebra 2280');
  await expect(page.locator('.cm-panel .cm-prereq-sum')).toHaveText('Grundlagen: 0 von 1 erfüllt');
  await expect(page.locator('.cm-card', { hasText: 'Karte Statistik 2280' }).locator('.cm-prereq')).toHaveText('0/1');
  if (SHOTS) {
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/kurskarte-fokus-e2e.png` });
  }
  // Esc: back to the overview it came from.
  await page.locator('.cm-viewport').press('Escape');
  await expect(page.getByRole('button', { name: 'Übersicht' })).toHaveCount(0);
  // A click into the area (not on its name) opens it; a course from there; Esc back to the area, Esc to the overview.
  // 2.29 (C-15): areas glide to their place – measured once they stand.
  await expect(page.locator('.cm-world.is-moving')).toHaveCount(0);
  await page.waitForTimeout(450);
  const mathe = page.locator('.cm-area-hit').first();
  const hit = (await mathe.boundingBox())!;
  await mathe.click({ position: { x: hit.width - 10, y: hit.height - 10 } });
  await expect(page.locator('.cm-crumb')).toHaveText('Mathe 2280');
  await page.locator('.cm-card', { hasText: 'Karte Algebra 2280' }).click();
  await expect(page.locator('.cm-crumb')).toContainText('Karte Algebra 2280');
  await page.locator('.cm-viewport').press('Escape');
  await expect(page.locator('.cm-crumb')).toHaveText('Mathe 2280');
  await page.locator('.cm-viewport').press('Escape');
  await expect(page.getByRole('button', { name: 'Übersicht' })).toHaveCount(0);
  // C-13: the area's name opens it – the button goes away, Esc still works (it listens on the page).
  await page.locator('.cm-area-name', { hasText: 'Mathe 2280' }).click();
  await expect(page.locator('.cm-crumb')).toHaveText('Mathe 2280');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Übersicht' })).toHaveCount(0);
  // C-13: after dragging the map, the next click on a card still opens it.
  // 2.29 (C-15): areas glide to their place – measured once they stand.
  await expect(page.locator('.cm-world.is-moving')).toHaveCount(0);
  await page.waitForTimeout(450);
  const field = page.locator('.cm-area-hit').first();
  const fb = (await field.boundingBox())!;
  await field.click({ position: { x: fb.width - 10, y: fb.height - 10 } });
  await expect(page.locator('.cm-crumb')).toHaveText('Mathe 2280');
  const vp = (await page.locator('.cm-viewport').boundingBox())!;
  await page.mouse.move(vp.x + vp.width - 40, vp.y + vp.height - 40);
  await page.mouse.down();
  await page.mouse.move(vp.x + vp.width - 90, vp.y + vp.height - 70, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(450);
  await page.locator('.cm-card', { hasText: 'Karte Algebra 2280' }).click();
  await expect(page.locator('.cm-crumb')).toContainText('Karte Algebra 2280');
});

test('zoom with the buttons and keys, pan with the wheel; Escape closes the panel', async () => {
  await page.goto('/#/learn/map');
  // The test before ends on a course: a fresh map starts with the overview.
  await page.reload();
  const level = page.locator('.cm-zoom-level');
  await expect(level).toBeVisible();
  const before = await level.textContent();
  await page.getByRole('button', { name: 'Vergrößern' }).click();
  await expect(level).not.toHaveText(before!);
  const world = page.locator('.cm-world');
  const t0 = await world.getAttribute('style');
  await page.locator('.cm-viewport').hover({ position: { x: 20, y: 20 } });
  await page.mouse.wheel(0, 120);
  await expect.poll(() => world.getAttribute('style')).not.toBe(t0);
  await page.locator('.cm-card').first().click();
  await expect(page.locator('.cm-panel')).toBeVisible();
  await page.locator('.cm-viewport').press('Escape');
  await expect(page.locator('.cm-panel')).toHaveCount(0);
});

test('2.29 (C-15, C-16): the pointer on a course keeps its area lit; a course in another area glides into view', async () => {
  // Laufen into an area of its own (no link to Mathe): over its course, Mathe goes dim and stays so.
  const sport = (await api('POST', '/courses/areas', { name: 'Sport 2280', color: 'green' })).area.id as string;
  await api('PUT', `/courses/${ids['Karte Laufen 2280']}/area`, { areaId: sport });
  await page.goto('/#/learn/map');
  await page.reload();
  await expect(page.locator('.cm-area')).not.toHaveCount(0);
  await page.locator('.cm-card', { hasText: 'Karte Laufen 2280' }).hover();
  await expect(page.locator('.cm-area.is-dim')).not.toHaveCount(0);
  await expect(page.locator('.cm-card', { hasText: 'Karte Laufen 2280' })).not.toHaveClass(/is-dim/);
  await page.mouse.move(2, 2);
  await expect(page.locator('.cm-area.is-dim')).toHaveCount(0);
  // Algebra (Mathe), then its follow-up Statistik in another area: no error, the course ends up in view.
  await page.locator('.cm-card', { hasText: 'Karte Algebra 2280' }).click();
  await expect(page.locator('.cm-crumb')).toContainText('Karte Algebra 2280');
  await page.locator('.cm-card', { hasText: 'Karte Statistik 2280' }).click();
  await expect(page.locator('.cm-card.is-self', { hasText: 'Karte Statistik 2280' })).toBeVisible();
  await page.waitForTimeout(600);
  const [card, vp] = await Promise.all([page.locator('.cm-card.is-self').boundingBox(), page.locator('.cm-viewport').boundingBox()]);
  expect(card!.x).toBeGreaterThanOrEqual(vp!.x);
  expect(card!.y).toBeGreaterThanOrEqual(vp!.y);
  expect(card!.x + card!.width).toBeLessThanOrEqual(vp!.x + vp!.width);
  expect(card!.y + card!.height).toBeLessThanOrEqual(vp!.y + vp!.height);
  // The cards gone with the step are faded out and removed.
  await expect(page.locator('.cm-card.is-leaving')).toHaveCount(0);
});

test('phone: no panel until a card is tapped, then a sheet; nothing sticks out', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 760 }, locale: 'de-DE', storageState: await page.context().storageState(), isMobile: true, hasTouch: true });
  const p = await ctx.newPage();
  await p.goto(`/#/lernpfad/${ids['Karte Algebra 2280']}`);
  await expect(p.locator('.cm-card', { hasText: 'Karte Algebra 2280' })).toBeVisible();
  await expect(p.locator('.cm-panel')).toHaveCount(0);
  await p.locator('.cm-card', { hasText: 'Karte Algebra 2280' }).tap();
  await expect(p.locator('.cm-panel')).toBeVisible();
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  if (SHOTS) {
    await p.waitForTimeout(300);
    await p.screenshot({ path: `${SHOTS}/kurskarte-handy.png` });
  }
  await ctx.close();
});

test('C-20: an area in focus – links from other areas latent, one arrow at the edge; a card under the pointer shows its links', async () => {
  await page.goto('/#/learn/map');
  await page.reload();
  await page.locator('.cm-area-name', { hasText: 'Ohne Bereich' }).dispatchEvent('click');
  const algebra = page.locator('.cm-card', { hasText: 'Karte Algebra 2280' });
  await expect(algebra).toBeVisible();
  // Algebra (Mathe) → Statistik: latent, one arrow into the area with its number instead.
  await expect(page.locator('.cm-edge.is-latent')).not.toHaveCount(0);
  await expect(page.locator('.cm-area-edge')).not.toHaveCount(0);
  await expect(page.locator('.cm-edge.is-latent').first()).toHaveCSS('opacity', '0');
  await algebra.hover();
  await expect(page.locator('.cm-edge.is-latent.is-hot')).toHaveCount(1);
  await expect(page.locator('.cm-edge.is-latent.is-hot')).not.toHaveCSS('opacity', '0');
});
