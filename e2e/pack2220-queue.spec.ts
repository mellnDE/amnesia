import { expect, test } from './pw';
import { cleanup, openNewChat, setup, startSlow, type Ctx } from './chat-2220';

/**
 * 2.22: messages written while an answer runs are queued (rows in the input), edited, reordered, removed, sent when
 * the answer ends; after a stop the queue is held until "Fortsetzen".
 */

test.describe.configure({ mode: 'serial' });
let ctx: Ctx;

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock 2220 Warteschlange');
});
test.afterAll(async () => cleanup(ctx));

test('Enter during an answer queues; rows can be edited, reordered, removed; sent once the answer ends', async () => {
  test.setTimeout(90_000);
  const { page } = ctx;
  await openNewChat(ctx, 'Warteschlange 2220');
  await startSlow(page);
  const input = page.getByLabel('Nachricht an die KI');
  await expect(input).toHaveAttribute('placeholder', 'Nachricht einreihen …');
  await input.fill('Danach kurz');
  // Next to the stop button: "Einreihen" once something is typed.
  await expect(page.getByRole('button', { name: 'Antwort stoppen' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Einreihen', exact: true })).toBeVisible();
  await input.press('Enter');
  const rows = page.locator('.ai-queue-item');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Danach kurz');
  await expect(page.locator('.ai-queue-title')).toHaveText('1 eingereiht · geht nach dieser Antwort raus');
  await expect(input).toHaveValue('');
  // The answer is still the only one: nothing was sent beside it.
  await expect(page.locator('.ai-msg-assistant')).toHaveCount(1);

  await input.fill('Zweite Frage');
  await page.getByRole('button', { name: 'Einreihen', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.locator('.ai-queue-title')).toHaveText('2 eingereiht · gehen nach dieser Antwort raus');

  // Alt+↑ on the grip moves the second one up.
  await page.getByRole('button', { name: '„Zweite Frage“ verschieben (Alt+↑/↓)' }).press('Alt+ArrowUp');
  await expect(rows.first()).toContainText('Zweite Frage');
  await expect(rows.locator('.ai-queue-n').first()).toHaveText('1');
  await expect.poll(async () => (await (await page.request.get(page.url().replace(/.*#\/ai\//, '/api/v1/ai/chats/'))).json()).chat.queue.items.map((q: { content: string }) => q.content)).toEqual(['Zweite Frage', 'Danach kurz']);

  // Edit: Enter saves.
  await page.getByRole('button', { name: '„Danach kurz“ bearbeiten' }).click();
  const edit = page.getByLabel('Eingereihte Nachricht bearbeiten');
  await edit.fill('Danach ganz kurz');
  await edit.press('Enter');
  await expect(rows.nth(1)).toContainText('Danach ganz kurz');
  // Escape in the edit does not stop the answer.
  await page.getByRole('button', { name: '„Danach ganz kurz“ bearbeiten' }).click();
  await page.getByLabel('Eingereihte Nachricht bearbeiten').press('Escape');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'streaming');

  // Remove.
  await page.getByRole('button', { name: '„Zweite Frage“ entfernen' }).click();
  await expect(rows).toHaveCount(1);

  // The slow answer ends: the queued question goes out by itself and is answered.
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Danach ganz kurz', { timeout: 40_000 });
  await expect(rows).toHaveCount(0);
  const queued = page.locator('.ai-msg-user').last();
  await expect(queued.locator('.ai-bubble')).toHaveText('Danach ganz kurz');
  await expect(queued.locator('.ai-msg-correction')).toHaveText('Eingereiht');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
});

test('after a stop the queue is held until "Fortsetzen"', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Gehalten 2220');
  await startSlow(page);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Nach dem Stopp');
  await input.press('Enter');
  await expect(page.locator('.ai-queue-item')).toHaveCount(1);
  await page.getByRole('button', { name: 'Antwort stoppen' }).click();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'stopped');
  await expect(page.locator('.ai-stopped')).toHaveText('Gestoppt');
  const queue = page.locator('.ai-queue');
  await expect(queue).toHaveClass(/is-held/);
  await expect(page.locator('.ai-queue-title')).toHaveText('Angehalten · 1 eingereiht');
  // Held: nothing goes out by itself.
  await page.waitForTimeout(1500);
  await expect(page.locator('.ai-msg-assistant')).toHaveCount(1);
  await queue.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Nach dem Stopp');
  await expect(page.locator('.ai-queue')).toHaveCount(0);
});

test('nothing runs: Enter sends normally (no queue)', async () => {
  const { page } = ctx;
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Ganz normal');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant .ai-markdown').last()).toHaveText('Antwort auf: Ganz normal');
  await expect(page.locator('.ai-msg-user').last().locator('.ai-msg-correction')).toHaveCount(0);
});

test('an edit whose question went out meanwhile is not lost: it lands in the input', async () => {
  test.setTimeout(90_000);
  const { page } = ctx;
  await openNewChat(ctx, 'Zu spät bearbeitet 2220');
  await startSlow(page);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Wie geschrieben');
  await input.press('Enter');
  await page.getByRole('button', { name: '„Wie geschrieben“ bearbeiten' }).click();
  await page.getByLabel('Eingereihte Nachricht bearbeiten').fill('Wie geändert');
  // The slow answer ends while the edit is open: the question goes out as it was, the row goes away.
  await expect(page.locator('.ai-queue-item')).toHaveCount(0, { timeout: 40_000 });
  await expect(input).toHaveValue('Wie geändert');
  await expect(page.getByText('Die Nachricht war schon unterwegs und ging unverändert raus. Deine Änderung steht im Eingabefeld.')).toBeVisible();
  await expect(page.locator('.ai-msg-user').last().locator('.ai-bubble')).toHaveText('Wie geschrieben');
  await input.fill('');
});

test('many queued questions scroll inside the box; the heading and the answer stay in view', async () => {
  const { page } = ctx;
  await openNewChat(ctx, 'Viele eingereiht 2220');
  await startSlow(page);
  const input = page.getByLabel('Nachricht an die KI');
  for (let i = 1; i <= 12; i++) {
    await input.fill(`Frage ${i}`);
    await input.press('Enter');
    await expect(page.locator('.ai-queue-item')).toHaveCount(i);
  }
  const box = await page.locator('.ai-queue').evaluate((el) => ({ h: el.clientHeight, sh: el.scrollHeight }));
  expect(box.h).toBeLessThanOrEqual(300);
  expect(box.sh).toBeGreaterThan(box.h);
  await page.locator('.ai-queue').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(page.locator('.ai-queue-head')).toBeInViewport();
  await expect(page.locator('.ai-msg-assistant.is-streaming')).toBeInViewport();
  await page.getByRole('button', { name: 'Antwort stoppen' }).click();
});
