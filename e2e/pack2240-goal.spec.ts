import { expect, test } from './pw';
import { apiOf, cleanup, openNewChat, setup, type Ctx } from './chat-2220';

/**
 * 2.24: /goal like an agent harness – the goal bar shows the model's progress note (opens to its lists), a round that
 * waits for an approval, the tools allowed beforehand for the goal, and why a goal paused (no progress, failed retries).
 * The mock: every goal round notes "Schritt n erledigt" (`goal_progress`) unless "ziel-leer"; "ruf …" in the goal calls
 * that tool first; "stumm" answers empty (retried, then paused).
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;
let vaultId = '';

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2240 Ziele');
  vaultId = (await apiOf(ctx.page).post('/vaults', { name: 'Ziel 2240' })).vault.id;
});
test.afterAll(async () => {
  if (vaultId) await apiOf(ctx.page).del(`/vaults/${vaultId}`);
  await cleanup(ctx);
});

const bar = () => ctx.page.locator('.ai-goal');

test('the goal bar shows the rounds and the progress note with its lists', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Ziel Fortschritt 2240');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal! ziel-runde Inbox aufräumen');
  await input.press('Enter');
  await expect(bar()).toHaveClass(/is-done/, { timeout: 20_000 });
  await expect(bar().locator('.ai-goal-meta')).toContainText('nach 3 Runden');
  const progress = bar();
  // A reached goal shows only what was done (R2-04: no "Als Nächstes" from the last note).
  await expect(progress).not.toContainText('Als Nächstes');
  // The tools button is gone once the goal is reached.
  await expect(bar().getByRole('button', { name: /Werkzeug/ })).toHaveCount(0);
  const toggle = progress.getByRole('button', { name: 'Alle Schritte' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(progress.locator('.ai-goal-list li')).toHaveText(['erledigt: Schritt 3 erledigt']);
  // The rounds after the first are thin lines (their long continuation text is not shown).
  await expect(page.locator('.ai-auto-turn')).toHaveCount(2);
  await expect(page.getByText('[Automatische Fortsetzung', { exact: false })).toHaveCount(0);
});

test('a round waiting for an approval shows it in the bar; tools can be allowed beforehand for the goal', async () => {
  const { page } = ctx;
  const id = await openNewChat(ctx, 'Ziel Freigabe 2240');
  const api = apiOf(page);
  const goal = 'ruf note_write {"vault":"Ziel 2240","path":"ziel.md","content":"Ziel"} ziel-erreicht';
  expect((await api.put(`/ai/chats/${id}/goal`, { goal, options: { modelId: ctx.modelId, tools: { vault: true, vaultWrite: true } } })).status()).toBe(200);
  await page.reload();
  await expect(bar().locator('.badge')).toHaveText('wartet auf Freigabe', { timeout: 15_000 });
  await expect(bar()).toHaveClass(/is-waiting/);
  await expect(bar().locator('.ai-goal-wait')).toContainText('Die Runde wartet auf deine Freigabe');
  // Allow note_write for this goal.
  const tools = bar().getByRole('button', { name: 'Werkzeuge vorab erlauben …' });
  await tools.click();
  const row = bar().locator('.ai-goal-tools .ai-task-tool').filter({ hasText: 'note_write' }).first();
  await expect(row).toBeVisible();
  const saved = page.waitForResponse((r) => r.url().endsWith(`/ai/chats/${id}/goal`) && r.request().method() === 'PATCH');
  await row.locator('input[type=checkbox]').click();
  await saved;
  await expect(bar().getByRole('button', { name: '1 Werkzeug vorab erlaubt' })).toBeVisible();
  expect((await api.get(`/ai/chats/${id}`)).chat.goal.allowedTools).toHaveLength(1);
  // The waiting call is still the user's: answered on its card (here by the API).
  const answer = (await api.get(`/ai/chats/${id}`)).chat.messages.find((m: { status: string }) => m.status === 'streaming');
  await api.post(`/ai/messages/${answer.id}/tool-approval`, { callId: answer.extra.pendingApproval.id, decision: 'allow' });
  await expect(bar()).toHaveClass(/is-done/, { timeout: 15_000 });
  await expect(bar().locator('.badge')).toHaveText('erreicht');
});

test('two rounds without progress pause the goal with the reason', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Ziel leer 2240');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal! ziel-leer Notizen sortieren');
  await input.press('Enter');
  await expect(bar()).toHaveClass(/is-paused/, { timeout: 20_000 });
  await expect(bar().locator('.ai-goal-reason')).toContainText('Kein Fortschritt: 2 Runden in Folge');
  await expect(bar()).toContainText('Runde 2 von 10');
  await expect(bar().getByRole('button', { name: 'Ziel fortsetzen' })).toBeVisible();
});

test('an empty answer is tried again, then the goal pauses with the reason', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Ziel stumm 2240');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/goal! stumm bleiben');
  await input.press('Enter');
  await expect(bar()).toHaveClass(/is-paused/, { timeout: 20_000 });
  await expect(bar().locator('.ai-goal-reason')).toContainText('Runde 1 ist nach 3 neuen Versuchen weiter fehlgeschlagen');
  await expect(bar()).toContainText('Runde 1 von 10');
});
