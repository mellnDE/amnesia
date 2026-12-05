import { expect, test } from './pw';
import { apiOf, cleanup, openNewChat, setup, type Ctx } from './chat-2220';

/**
 * 2.25.1 (D2): /goal like Claude Code – the model plans its rounds (`goal_plan`), a separate check after every round
 * decides whether the goal is reached, else the next round goes on with the next round of the plan (the checker's focus
 * once the plan is used up, D2V-04). The mock: "ziel-plan"
 * plans three rounds in round 1; the check answers "nicht erreicht" with the focus "Mock-Fokus <n+1>" before round N for
 * "pruef-ab-runde-N", reached from then on.
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2251 Ziele');
});
test.afterAll(async () => {
  await cleanup(ctx);
});

const bar = () => ctx.page.locator('.ai-goal');
const SHOTS = 'docs/plans/2026-11-07-bugfix/screens';

test('rounds with a plan and a check after each: the bar shows the plan, the checks and their reasons', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Ziel Plan 2251');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal! ziel-plan pruef-ab-runde-3 Bericht erstellen');
  await input.press('Enter');
  await expect(bar()).toHaveClass(/is-done/, { timeout: 25_000 });
  await expect(bar().locator('.ai-goal-meta')).toContainText('nach 3 Runden');
  // 2.28 (B3): the plan as a timeline – all three steps done; a reached goal shows no "Jetzt" card any more.
  const plan = bar();
  await expect(plan.locator('.ai-goal-timeline li.is-done')).toHaveCount(3);
  await expect(plan.locator('.ai-goal-now')).toHaveCount(0);
  const toggle = plan.getByRole('button', { name: 'Alle Schritte' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const rows = plan.locator('.ai-goal-round');
  await expect(rows.locator('.ai-goal-round-focus')).toHaveText(['erledigt: Bestand aufnehmen', 'erledigt: Notiz schreiben', 'erledigt: Ergebnis prüfen']);
  await expect(rows.locator('.ai-goal-round-meta')).toContainText(['Runde 1 · noch nicht erreicht', 'Runde 2 · noch nicht erreicht', 'Runde 3 · erreicht']);
  // The reason of a check opens on its own.
  await rows.first().getByRole('button', { name: 'Begründung' }).click();
  await expect(rows.first().locator('.ai-goal-round-why')).toContainText('Runde 1 reicht noch nicht (Mock-Prüfung)');
  await expect(rows.first().locator('.ai-goal-round-why')).toContainText('Hinweis des Prüfers: Mock-Fokus 2');
  // The later rounds name their focus (from the model's plan) in the chat.
  await expect(page.locator('.ai-auto-turn')).toHaveCount(2);
  await expect(page.locator('.ai-auto-turn').first()).toContainText('Fokus: Notiz schreiben');
  // The summary box under the last answer: reached by the checker.
  await expect(page.locator('.ai-goal-done')).toContainText('vom Prüfer erkannt');
});

test('the budget ends a goal the checker never confirms; focus and plan stay (light, dark, 375)', async () => {
  const { page } = ctx;
  const id = await openNewChat(ctx, 'Ziel Budget 2251');
  const api = apiOf(page);
  expect((await api.put(`/ai/chats/${id}/goal`, { goal: 'ziel-plan pruef-ab-runde-9 Inbox ordnen', maxTurns: 3, options: { modelId: ctx.modelId } })).status()).toBe(200);
  await expect(bar()).toHaveClass(/is-budget/, { timeout: 25_000 });
  const plan = bar();
  await expect(plan.locator('.ai-goal-now-focus')).toHaveText('Jetzt: Mock-Fokus 4');
  await expect(plan.locator('.ai-goal-now')).toContainText('Prüfung nach Runde 3: noch nicht erreicht');
  await expect(plan.locator('.ai-goal-stepcount')).toHaveText(/Schritt 4 von \d+/);
  await plan.getByRole('button', { name: 'Alle Schritte' }).click();
  await expect(plan.locator('.ai-goal-round.is-current, .ai-goal-round.is-open').first()).toContainText('Mock-Fokus 4');
  await plan.locator('.ai-goal-round').nth(2).getByRole('button', { name: 'Begründung' }).click();
  await expect(plan.locator('.ai-goal-round-why')).toContainText('Runde 3 reicht noch nicht');
  const goal = (await api.get(`/ai/chats/${id}`)).chat.goal;
  expect(goal.checks.map((c: { reached: boolean }) => c.reached)).toEqual([false, false, false]);
  await bar().screenshot({ path: `${SHOTS}/D2-ziel-hell.png` });
  await page.emulateMedia({ colorScheme: 'dark' });
  await bar().screenshot({ path: `${SHOTS}/D2-ziel-dunkel.png` });
  await page.emulateMedia({ colorScheme: 'light' });
  // 375 px (phone): the bar fits, nothing sticks out.
  const phone = await page.context().browser()!.newContext({ viewport: { width: 375, height: 812 }, locale: 'de-DE', storageState: await page.context().storageState(), isMobile: true, hasTouch: true });
  const p = await phone.newPage();
  await p.goto(`/#/ai/${id}`);
  const small = p.locator('.ai-goal');
  await expect(small).toBeVisible();
  await small.getByRole('button', { name: 'Alle Schritte' }).click();
  await small.scrollIntoViewIfNeeded();
  const box = await small.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await p.screenshot({ path: `${SHOTS}/D2-ziel-375.png` });
  await phone.close();
  // "+5 Runden" goes on with the open focus.
  await bar().getByRole('button', { name: '5 Runden mehr' }).click();
  await expect(bar()).toHaveClass(/is-done|is-budget|is-running/);
  await api.del(`/ai/chats/${id}/goal`);
});

test('D2V-09: two failed checks in a row pause the goal and mark the chat in the list, live; resuming clears it', async () => {
  const { page } = ctx;
  const id = await openNewChat(ctx, 'Ziel Prüfung kaputt 2251');
  const api = apiOf(page);
  const item = page.locator('.ai-chat-item', { has: page.locator('.ai-chat-title', { hasText: 'Ziel Prüfung kaputt 2251' }) });
  await expect(item).toBeVisible();
  await expect(item.locator('.ai-chat-attn')).toHaveCount(0);
  // The mock's checker answers 503 for every check ("pruef-fehler"): after round 1 the goal goes on, after round 2 it pauses.
  expect((await api.put(`/ai/chats/${id}/goal`, { goal: 'pruef-fehler Bericht', maxTurns: 3, options: { modelId: ctx.modelId } })).status()).toBe(200);
  await expect(bar()).toHaveClass(/is-paused/, { timeout: 25_000 });
  await expect(bar().locator('.ai-goal-reason')).toHaveText('Die Prüfung ist zweimal in Folge fehlgeschlagen: Das Prüfmodell ist nicht erreichbar. Das Ziel ist pausiert – setze es fort, wenn das behoben ist.');
  await expect(bar().locator('.ai-goal-now')).toContainText('Prüfung nach Runde 2');
  // The list shows the error without reloading (live event of the alert).
  const mark = item.locator('.ai-chat-attn');
  await expect(mark).toHaveAttribute('data-attention', 'error');
  await expect(mark).toHaveAttribute('aria-label', 'Fehler: Modell nicht erreichbar\nEin automatischer Lauf ist fehlgeschlagen.');
  // Resuming: the hint goes; one more failed check (round 3) goes on as before, then the budget ends the goal.
  await bar().getByRole('button', { name: 'Ziel fortsetzen' }).click();
  await expect(mark).toHaveCount(0);
  await expect(bar()).toHaveClass(/is-budget/, { timeout: 25_000 });
  await expect(mark).toHaveCount(0);
  const goal = (await api.get(`/ai/chats/${id}`)).chat.goal;
  expect(goal.checks.map((c: { source: string }) => c.source)).toEqual(['fallback', 'fallback', 'fallback']);
  await api.del(`/ai/chats/${id}/goal`);
});
