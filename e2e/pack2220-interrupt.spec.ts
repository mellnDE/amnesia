import { expect, test } from './pw';
import { openAppSettings } from './open-settings';
import { apiOf, cleanup, mod, openNewChat, setup, startSlow, type Ctx } from './chat-2220';

/**
 * 2.22: interrupting a running answer with a correction – Ctrl/⌘+Enter, "Jetzt senden" in the queue, and the setting
 * "Enter während einer Antwort: Sofort unterbrechen" (Enter interrupts, Ctrl/⌘+Enter queues).
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2220 Unterbrechen');
});
test.afterAll(async () => cleanup(ctx));

/** The stopped answer keeps its text with "Unterbrochen", the correction is marked, its answer follows. */
async function expectCorrection(text: string) {
  const { page } = ctx;
  const stopped = page.locator('.ai-msg-assistant[data-status="stopped"]').last();
  await expect(stopped).toBeVisible();
  await expect(stopped.locator('.ai-markdown')).toContainText('weiter');
  await expect(stopped.locator('.ai-interrupted')).toHaveText('Unterbrochen – deine Korrektur folgt');
  const correction = page.locator('.ai-msg-user', { has: page.locator('.ai-bubble', { hasText: text }) });
  await expect(correction.locator('.ai-msg-correction')).toHaveText('Korrektur');
  const answer = page.locator('.ai-msg-assistant', { has: page.getByText(`Antwort auf: ${text}`, { exact: true }) });
  await expect(answer).toHaveAttribute('data-status', 'done');
}

test('Ctrl/⌘+Enter interrupts the answer with a correction', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Unterbrechen 2220');
  await startSlow(page);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Halt, anders bitte');
  await input.press(`${mod}+Enter`);
  await expectCorrection('Halt, anders bitte');
  await expect(page.locator('.ai-queue')).toHaveCount(0);
});

test('"Jetzt senden" of a queued message interrupts', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Jetzt senden 2220');
  await startSlow(page);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Sofort bitte');
  await input.press('Enter');
  await expect(page.locator('.ai-queue-item')).toHaveCount(1);
  await page.getByRole('button', { name: '„Sofort bitte“ jetzt senden und die Antwort unterbrechen' }).click();
  await expectCorrection('Sofort bitte');
  await expect(page.locator('.ai-queue')).toHaveCount(0);
});

test('setting "Sofort unterbrechen": Enter interrupts, Ctrl/⌘+Enter queues', async () => {
  const { page } = ctx;
  // The setting in the settings dialog (Ask AI → Antworten → Chat).
  await page.goto('/#/ai');
  await openAppSettings(page);
  const dialog = page.getByRole('dialog', { name: 'Einstellungen' });
  await dialog.getByRole('navigation', { name: 'Bereiche' }).getByRole('button', { name: 'Antworten', exact: true }).click();
  const group = dialog.getByRole('radiogroup', { name: 'Enter während einer Antwort' });
  await expect(group.getByRole('radio', { name: 'Einreihen' })).toHaveAttribute('aria-checked', 'true');
  const saved = page.waitForResponse((r) => r.url().includes('/auth/me/settings') && r.request().method() === 'PATCH');
  await group.getByRole('radio', { name: 'Sofort unterbrechen' }).click();
  await saved;
  await expect(group.getByRole('radio', { name: 'Sofort unterbrechen' })).toHaveAttribute('aria-checked', 'true');
  await expect(dialog.getByText('Sofort unterbrechen: Die Antwort stoppt, deine Nachricht geht als Korrektur raus. Mit Strg/⌘+Enter reihst du ein.')).toBeVisible();
  await expect(dialog.getByRole('spinbutton', { name: 'Ziele: höchstens Runden' })).toHaveValue('10');
  await dialog.getByRole('button', { name: 'Fertig' }).click();

  try {
    await openNewChat(ctx, 'Enter unterbricht 2220');
    await startSlow(page);
    const input = page.getByLabel('Nachricht an die KI');
    await expect(page.getByRole('button', { name: 'Jetzt senden', exact: true })).toHaveCount(0);
    await input.fill('Erst einreihen');
    await expect(page.getByRole('button', { name: 'Jetzt senden', exact: true })).toBeVisible();
    await input.press(`${mod}+Enter`);
    await expect(page.locator('.ai-queue-item')).toHaveCount(1);
    await input.fill('Jetzt korrigieren');
    await input.press('Enter');
    // The correction goes first; the queued one follows once its answer is done.
    await expectCorrection('Jetzt korrigieren');
    await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Erst einreihen');
  } finally {
    await apiOf(page).patch('/auth/me/settings', { ai: { enterWhileBusy: 'queue' } });
  }
});
