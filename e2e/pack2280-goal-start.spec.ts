import { expect, test } from './pw';
import { apiOf, cleanup, openNewChat, setup, type Ctx } from './chat-2220';

/**
 * 2.28 (B2, B3): "/goal …" opens the start dialog first (goal, rounds, tools allowed beforehand with quick choices); the
 * choice is offered again next time, "/goal! …" starts at once with it. The bar shows the plan as a timeline with one
 * card for the step now (variant B).
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2280 Ziel-Start');
});
test.afterAll(async () => {
  await cleanup(ctx);
});

const bar = () => ctx.page.locator('.ai-goal');
const SHOTS = process.env.SHOTS;

test('/goal opens the start dialog; the tools chosen there run without asking; /goal! starts with them at once', async () => {
  const { page } = ctx;
  const id = await openNewChat(ctx, 'Ziel Start 2280');
  const api = apiOf(page);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal ziel-plan pruef-ab-runde-2 Bericht erstellen');
  await input.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Ziel starten' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Ziel')).toHaveValue('ziel-plan pruef-ab-runde-2 Bericht erstellen');
  // Nothing started yet; the text stays in the input until "Starten".
  expect((await api.get(`/ai/chats/${id}`)).chat.goal).toBeNull();
  await dialog.getByLabel('Höchstens Runden').fill('4');
  await dialog.getByRole('button', { name: 'Lesen und Schreiben' }).click();
  await expect(dialog.getByRole('button', { name: 'Lesen und Schreiben' })).toHaveAttribute('aria-pressed', 'true');
  const ticked = await dialog.locator('.ai-task-tool input:checked').count();
  expect(ticked).toBeGreaterThan(0);
  if (SHOTS) await dialog.screenshot({ path: `${SHOTS}/goal-dialog.png` });
  await dialog.getByRole('button', { name: 'Starten' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(input).toHaveValue('');
  const goal = (await api.get(`/ai/chats/${id}`)).chat.goal;
  expect(goal).toMatchObject({ maxTurns: 4 });
  expect(goal.allowedTools.length).toBe(ticked);
  // Variant B: timeline of the plan, "Schritt n von m", one card for the step now.
  await expect(bar()).toHaveClass(/is-done/, { timeout: 60_000 }); // several mock rounds: slow under load
  await expect(bar().locator('.ai-goal-timeline li.is-done')).toHaveCount(2);
  if (SHOTS) await bar().screenshot({ path: `${SHOTS}/goal-leiste-fertig.png` });

  // The next goal: the dialog offers the same tools again; "Abbrechen" starts nothing and keeps the text.
  const id2 = await openNewChat(ctx, 'Ziel Start 2280 b');
  await input.fill('/goal stumm bleiben');
  await input.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Lesen und Schreiben' })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(input).toHaveValue('/goal stumm bleiben');
  expect((await api.get(`/ai/chats/${id2}`)).chat.goal).toBeNull();
  // "/goal!" starts at once with the last choice.
  await input.fill('/goal! langsam aufräumen');
  await input.press('Enter');
  await expect(bar()).toBeVisible();
  await expect(dialog).toHaveCount(0);
  const g2 = (await api.get(`/ai/chats/${id2}`)).chat.goal;
  expect(g2.allowedTools.length).toBe(ticked);
  if (SHOTS) await bar().screenshot({ path: `${SHOTS}/goal-leiste-laeuft.png` });
  await api.del(`/ai/chats/${id2}/goal`);
});
