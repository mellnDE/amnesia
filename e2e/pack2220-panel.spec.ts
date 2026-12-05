import { expect, test, type Page } from './pw';
import { apiOf, cleanup, mod, setup, type Ctx } from './chat-2220';

/**
 * 2.22 in the AI panel of a vault: /goal, the goal bar and the queue rows at the panel's width, the note chip below the
 * goal (it belongs to the input), and a correction to a turn the server ran (that answer stops showing as running).
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;
let page: Page;
let vaultId: string;
const VAULT = 'Panel 2220';

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2220 Panel', { width: 1280, height: 860 });
  page = ctx.page;
  await apiOf(page).patch(`/admin/ai/models/${ctx.modelId}`, { isDefault: true });
  vaultId = (await apiOf(page).post('/vaults', { name: VAULT })).vault.id;
  await apiOf(page).post(`/vaults/${vaultId}/files`, { path: 'Projekt.md', type: 'file', content: '# Projekt\nEine Notiz für das KI-Panel.\n' });
});

test.afterAll(async () => {
  if (!page) return;
  for (const c of ((await apiOf(page).get('/ai/chats')).chats ?? []) as { id: string; title: string }[]) if (/Panel|Mock Titel/.test(c.title)) ctx.chats.push(c.id);
  if (vaultId) await apiOf(page).del(`/vaults/${vaultId}`);
  await cleanup(ctx);
});

test('goal, queue and correction in the AI panel', async () => {
  test.setTimeout(90_000);
  await page.goto(`/#/vault/${vaultId}/Projekt.md`);
  // The vault list was read at sign-in (without the new vault).
  await page.reload();
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  await expect(panel).toBeVisible();
  const input = panel.getByLabel('Nachricht an die KI');
  // A goal whose first turn is slow ("langsam": about 20 s); the server runs it.
  await input.fill('/goal! langsam Fasse die Notiz zusammen');
  await input.press('Enter');
  const bar = panel.locator('.ai-goal');
  await expect(bar).toHaveClass(/is-running/);
  await expect(panel.locator('.ai-msg-assistant.is-streaming .ai-markdown')).toContainText('weiter', { timeout: 15_000 });
  // The note's chip stands between the goal and the input.
  const order = await panel.evaluate((el) => [...el.querySelectorAll('.ai-goal, .ai-vault-panel-chips, .ai-composer')].map((x) => x.className.split(' ')[0]));
  expect(order).toEqual(['ai-goal', 'ai-vault-panel-chips', 'ai-composer']);

  await input.fill('Danach bitte kurz');
  await input.press('Enter');
  const rows = panel.locator('.ai-queue-item');
  await expect(rows).toHaveCount(1);
  // Narrow: the buttons are icons with names, nothing leaves the panel.
  await expect(panel.getByRole('button', { name: '„Danach bitte kurz“ jetzt senden und die Antwort unterbrechen' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Ziel pausieren' })).toBeVisible();
  const right = await panel.evaluate((el) => el.getBoundingClientRect().right);
  for (const b of await panel.locator('.ai-goal button, .ai-queue button').all()) expect((await b.boundingBox())!.x + (await b.boundingBox())!.width).toBeLessThanOrEqual(right);
  // Escape in the edit of a row neither closes the panel nor stops the answer.
  await panel.getByRole('button', { name: '„Danach bitte kurz“ bearbeiten' }).click();
  await panel.getByLabel('Eingereihte Nachricht bearbeiten').press('Escape');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.ai-msg-assistant[data-status="streaming"]')).toHaveCount(1);

  // A correction to the turn the server runs (slow, too): that answer shows as stopped at once, only the new one runs.
  await input.fill('langsam Korrektur im Panel');
  await input.press(`${mod}+Enter`);
  await expect(panel.locator('.ai-msg-user', { has: page.locator('.ai-bubble', { hasText: 'Korrektur im Panel' }) }).locator('.ai-msg-correction')).toHaveText('Korrektur');
  await expect(panel.locator('.ai-interrupted')).toHaveText('Unterbrochen – deine Korrektur folgt');
  await page.waitForTimeout(1000);
  await expect(panel.locator('.ai-msg-assistant[data-status="streaming"]')).toHaveCount(1);
  await expect(panel.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'streaming');
  // The goal goes on (the interrupt is no stop); end it.
  await panel.getByRole('button', { name: 'Ziel beenden' }).click();
  await expect(bar).toHaveCount(0);
  const stop = panel.getByRole('button', { name: 'Antwort stoppen' });
  if (await stop.isVisible()) await stop.click();
});
