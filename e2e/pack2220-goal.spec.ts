import { expect, test } from './pw';
import { apiOf, cleanup, openNewChat, setup, type Ctx } from './chat-2220';

/**
 * 2.22: goals with /goal – the /-menu's group "Befehle", the goal bar over the input (states, rounds, buttons), the
 * rounds as thin lines in the history, the reached goal with its summary, pause, the budget and "+5 Runden".
 * The mock: "ziel-runde" reports the goal reached in round 3, "ziel-blockiert" blocked, "langsam" a slow first round.
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2220 Ziele');
});
test.afterAll(async () => cleanup(ctx));

const bar = () => ctx.page.locator('.ai-goal');

test('/goal from the menu in a new chat: three rounds, then reached with a summary', async () => {
  const { page } = ctx;
  await page.goto('/#/ai');
  await page.getByRole('button', { name: /Modell wählen/ }).click();
  await page.locator('.context-menu').getByText('mock-model', { exact: true }).first().click();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/');
  const menu = page.locator('#ai-slash-menu');
  await expect(menu.locator('.ai-slash-group').first()).toHaveText('Befehle');
  await expect(menu.locator('.ai-slash-item').first()).toContainText('/goal');
  // Without a goal: only /goal (no pause or clear).
  await expect(menu.getByText('/goal pause')).toHaveCount(0);
  await input.press('Enter');
  await expect(input).toHaveValue('/goal ');
  await input.pressSequentially('ziel-runde Inbox aufräumen');
  await input.press('Enter');
  // 2.28 (B2): the start dialog first (also in a new chat), then the goal starts.
  await page.getByRole('dialog', { name: 'Ziel starten' }).getByRole('button', { name: 'Starten' }).click();
  await expect(page).toHaveURL(/#\/ai\/[\w-]+$/);
  ctx.chats.push(page.url().replace(/.*#\/ai\//, ''));

  await expect(bar()).toBeVisible();
  await expect(bar().locator('.ai-goal-text')).toHaveText('Ziel: ziel-runde Inbox aufräumen');
  // The first round is the user's goal with the chip, the next ones are thin lines.
  await expect(page.locator('.ai-msg-user .ai-bubble').first()).toContainText('Ziel');
  await expect(page.locator('.ai-auto-turn')).toHaveCount(2, { timeout: 20_000 });
  // 2.25.1 (D2): with the focus the check after the round set (the mock: "Mock-Fokus <n>").
  await expect(page.locator('.ai-auto-turn').first()).toHaveText('Weiter am Ziel (Runde 2 von 10) · Fokus: Mock-Fokus 2');
  await expect(page.locator('.ai-auto-turn').nth(1)).toHaveText('Weiter am Ziel (Runde 3 von 10) · Fokus: Mock-Fokus 3');
  await expect(bar()).toHaveClass(/is-done/, { timeout: 15_000 });
  await expect(bar().locator('.badge')).toHaveText('erreicht');
  await expect(bar().locator('.ai-goal-meta')).toContainText('nach 3 Runden');
  const done = page.locator('.ai-goal-done');
  await expect(done).toContainText('Ziel erreicht');
  await expect(done.locator('p')).toHaveText('Ziel erreicht (Mock)');
  // No further round after "reached".
  await page.waitForTimeout(1200);
  await expect(page.locator('.ai-auto-turn')).toHaveCount(2);
  // Hidden: the bar goes, the goal is gone on the server.
  await bar().getByRole('button', { name: 'Ziel ausblenden' }).click();
  await expect(bar()).toHaveCount(0);
  await expect(page.locator('.ai-goal-done')).toHaveCount(0);
});

test('/goal pause, stop, resume; the budget ends it and "+5 Runden" goes on', async () => {
  const { page } = ctx;
  await apiOf(page).patch('/auth/me/settings', { ai: { goalTurns: 3 } });
  await page.reload();
  const id = await openNewChat(ctx, 'Ziel pausieren 2220');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal! langsam aufräumen');
  await input.press('Enter');
  await expect(bar().locator('.badge')).toHaveText('läuft');
  await expect(bar()).toContainText('Runde 1 von 3');
  await expect(page.locator('.ai-msg-assistant.is-streaming .ai-markdown')).toContainText('weiter');
  // While the round runs the menu offers pause and clear.
  await input.fill('/');
  await expect(page.locator('#ai-slash-menu').getByText('/goal pause')).toBeVisible();
  await input.fill('/goal pause');
  await input.press('Enter');
  await expect(bar().locator('.badge')).toHaveText('pausiert');
  await expect(bar()).toHaveClass(/is-paused/);
  await expect(page.getByRole('button', { name: 'Antwort stoppen' })).toHaveAttribute('title', 'Stoppen');
  await page.getByRole('button', { name: 'Antwort stoppen' }).click();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'stopped');
  // Paused: no next round by itself.
  await page.waitForTimeout(1500);
  await expect(page.locator('.ai-auto-turn')).toHaveCount(0);

  await bar().getByRole('button', { name: 'Ziel fortsetzen' }).click();
  await expect(page.locator('.ai-auto-turn')).toHaveCount(2, { timeout: 20_000 });
  await expect(bar()).toHaveClass(/is-budget/, { timeout: 15_000 });
  await expect(bar().locator('.badge')).toHaveText('Budget erschöpft');
  await expect(bar()).toContainText('3 von 3 Runden');
  await bar().getByRole('button', { name: '5 Runden mehr' }).click();
  await expect(bar()).toHaveClass(/is-budget/, { timeout: 30_000 });
  await expect(bar()).toContainText('8 von 8 Runden');
  await expect(page.locator('.ai-auto-turn')).toHaveCount(7);
  const goal = (await apiOf(page).get(`/ai/chats/${id}`)).chat.goal;
  expect(goal.status).toBe('budget');

  // /goal clear ends it.
  await input.fill('/goal clear');
  await input.press('Enter');
  await expect(bar()).toHaveCount(0);
  await apiOf(page).patch('/auth/me/settings', { ai: { goalTurns: 10 } });
});

test('a blocked goal shows the reason and can be ended', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Ziel blockiert 2220');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal! ziel-blockiert Steuern sortieren');
  await input.press('Enter');
  await expect(bar()).toHaveClass(/is-blocked/, { timeout: 15_000 });
  await expect(bar().locator('.badge')).toHaveText('blockiert');
  await expect(bar().locator('.ai-goal-reason')).toHaveText('Brauche Zugang (Mock)');
  await expect(bar().getByRole('button', { name: 'Ziel fortsetzen' })).toBeVisible();
  await bar().getByRole('button', { name: 'Ziel beenden' }).click();
  await expect(bar()).toHaveCount(0);
});
