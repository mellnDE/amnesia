import { expect, test, type Page } from './pw';
import { apiOf, cleanup, setup, type Ctx } from './chat-2220';

/**
 * 2.24: scheduled tasks with a scope and their own tools – the tab "Zugriff" (scope with the note picker, switches,
 * MCP servers, "Werkzeuge vorab erlauben …"), the scope in the list, the suggestion for a new note task, a run that
 * cannot see outside its folder and the scope on the AI's card. Cleans up tasks,
 * chats and vaults.
 */

test.describe.configure({ mode: 'serial' });

let ctx: Ctx;
let page: Page;
let vaultId: string;
const VAULT = 'Bereich 2240';
const api = () => apiOf(page);

type Run = { id: string; status: string; chatId: string | null };
async function lastRun(id: string): Promise<Run> {
  let run: Run | undefined;
  await expect
    .poll(async () => {
      run = ((await api().get(`/ai/schedules/${id}/runs`)).runs as Run[])[0];
      return run && run.status !== 'running';
    }, { timeout: 20_000 })
    .toBe(true);
  return run!;
}

test.beforeAll(async ({ browser, request }) => {
  ctx = await setup(browser, request, 'Mock Bereich 2240', { width: 1280, height: 860 });
  page = ctx.page;
  await api().patch(`/admin/ai/models/${ctx.modelId}`, { isDefault: true });
  await api().put('/admin/ai/settings', { automation: { schedules: true, maxSchedulesPerUser: 25, maxRunsPerHour: 100 } });
  await api().patch('/auth/me/settings', { ai: { toolsVault: true } });
  vaultId = (await api().post('/vaults', { name: VAULT })).vault.id;
  await api().post(`/vaults/${vaultId}/files`, { path: 'Aquaristik/Werte.md', type: 'file', content: 'pH 7,2 INNEN-2240' });
  await api().post(`/vaults/${vaultId}/files`, { path: 'Aquaristik2/Nachbar.md', type: 'file', content: 'NACHBAR-GEHEIM-2240' });
  await api().post(`/vaults/${vaultId}/files`, { path: 'Draussen.md', type: 'file', content: 'DRAUSSEN-GEHEIM-2240' });
});

test.afterAll(async () => {
  if (!page) return;
  for (const s of ((await api().get('/ai/schedules')).schedules ?? []) as { id: string }[]) await api().del(`/ai/schedules/${s.id}`);
  for (const c of ((await api().get('/ai/chats')).chats ?? []) as { id: string; title: string }[]) if (/2240/.test(c.title)) ctx.chats.push(c.id);
  await api().put('/admin/ai/settings', { automation: { schedules: true, maxRunsPerHour: 20 } });
  if (vaultId) await api().del(`/vaults/${vaultId}`);
  await cleanup(ctx);
});

test('the tab "Zugriff": a folder as scope with the picker, switches saved at once, the scope in the list', async () => {
  const s = (await api().post('/ai/schedules', { name: 'Werte 2240', prompt: 'Lies die Werte', trigger: { kind: 'time', repeat: 'daily', time: '08:00' } })).schedule;
  await page.goto(`/#/ai/aufgaben/${s.id}`);
  const editor = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
  await expect(editor).toBeVisible();
  await editor.getByRole('tab', { name: 'Zugriff' }).click();
  await expect(editor.getByRole('radio', { name: 'Alle meine Vaults' })).toHaveAttribute('aria-checked', 'true');
  await expect(editor.locator('.ai-access-note')).toContainText('Die Aufgabe sieht alle Vaults');

  await editor.getByRole('radio', { name: 'Ein Ordner' }).click();
  const picker = page.getByRole('dialog', { name: 'Ordner wählen' });
  await expect(picker).toBeVisible();
  await picker.getByRole('textbox', { name: 'Suchen' }).fill('Aquaristik');
  // Only folders are offered.
  await expect(picker.getByRole('option', { name: /Werte/ })).toHaveCount(0);
  const saved = page.waitForResponse((r) => r.url().includes(`/ai/schedules/${s.id}`) && r.request().method() === 'PATCH');
  await picker.getByRole('option', { name: /^Aquaristik\b(?!2)/ }).first().click();
  expect((await saved).status()).toBe(200);
  await expect(editor.getByRole('radio', { name: 'Ein Ordner' })).toHaveAttribute('aria-checked', 'true');
  await expect(editor.locator('.ai-access-pick')).toHaveText(`${VAULT} / Aquaristik`);
  await expect(editor.locator('.ai-access-note')).toContainText('Alles außerhalb des Bereichs ist für die Aufgabe unsichtbar');
  expect((await api().get(`/ai/schedules/${s.id}`)).schedule.scope).toEqual({ kind: 'folder', vaultId, path: 'Aquaristik' });

  // A switch: off for this task only.
  const code = page.waitForResponse((r) => r.url().includes(`/ai/schedules/${s.id}`) && r.request().method() === 'PATCH');
  const sw = editor.getByRole('switch', { name: 'Vault schreiben' });
  await expect(sw).toBeChecked();
  await sw.click();
  await code;
  await expect(sw).not.toBeChecked();
  expect((await api().get(`/ai/schedules/${s.id}`)).schedule.tools).toMatchObject({ vaultWrite: false });
  await sw.click();
  await expect(sw).toBeChecked();

  // "Werkzeuge vorab erlauben …": the list of the switch, with "n von m".
  const pre = editor.locator('.ai-access-mcp', { hasText: 'Vault schreiben' }).locator('.ai-access-pre');
  await expect(pre).toContainText(/Vorab erlaubt: 0 von \d+/);
  await editor.getByRole('button', { name: 'Werkzeuge von „Vault schreiben“ vorab erlauben' }).click();
  const allowed = page.waitForResponse((r) => r.url().includes(`/ai/schedules/${s.id}`) && r.request().method() === 'PATCH');
  // Follows the server's answer (controlled): click, not check().
  await editor.locator('.ai-task-tool', { hasText: 'Notiz schreiben' }).getByRole('checkbox').click();
  await allowed;
  await expect(pre).toContainText(/Vorab erlaubt: 1 von \d+/);

  await editor.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.locator('.ai-task', { hasText: 'Werte 2240' }).locator('.ai-task-scope')).toHaveText(`Bereich: ${VAULT} / Aquaristik`);
});

test('a run sees only its folder; outside it nothing is found', async () => {
  const s = ((await api().get('/ai/schedules')).schedules as { id: string; name: string }[]).find((x) => x.name === 'Werte 2240')!;
  await api().patch(`/ai/schedules/${s.id}`, {
    prompt: `ruf vault_read {"vault":"${VAULT}","path":"Draussen.md"}; ruf vault_read {"vault":"${VAULT}","path":"Aquaristik2/Nachbar.md"}; ruf vault_read {"vault":"${VAULT}","path":"Aquaristik/Werte.md"}`,
  });
  await api().post(`/ai/schedules/${s.id}/run`);
  const run = await lastRun(s.id);
  expect(run.status).toBe('done');
  await page.goto(`/#/ai/${run.chatId}`);
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toContainText('INNEN-2240');
  await expect(answer).not.toContainText('DRAUSSEN-GEHEIM');
  await expect(answer).not.toContainText('NACHBAR-GEHEIM');
  // The question names the scope.
  await expect(page.locator('.ai-msg-user').first()).toContainText('Bereich: Ordner „Aquaristik“');
});

test('a new task with a note trigger suggests the vault of its trigger as scope', async () => {
  await page.goto('/#/ai/aufgaben');
  await page.getByRole('button', { name: 'Neue Aufgabe' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Neue Aufgabe' });
  await dialog.getByRole('radio', { name: 'Notiz-Ereignis' }).click();
  await dialog.getByLabel('Vault', { exact: true }).selectOption({ label: VAULT });
  await dialog.getByRole('tab', { name: 'Zugriff' }).click();
  await expect(dialog.getByRole('radio', { name: 'Ein Vault' })).toHaveAttribute('aria-checked', 'true');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
});

test('the AI sets up a task with a scope: the card shows it', async () => {
  const chat = (await api().post('/ai/chats', { title: 'Bereich-Karte 2240', modelId: ctx.modelId })).chat;
  ctx.chats.push(chat.id);
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill(`ruf schedule_task json<<<{"name":"Karte 2240","prompt":"Fasse zusammen","trigger":{"kind":"time","repeat":"daily","time":"09:00"},"scope":{"kind":"folder","vault":"${VAULT}","path":"Aquaristik"}}>>>`);
  await input.press('Enter');
  const card = page.locator('.ai-task-approval');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.ai-task-facts')).toContainText(`Bereich${VAULT} / Aquaristik`);
  await card.getByRole('button', { name: 'Anlegen' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 15_000 });
  const made = ((await api().get('/ai/schedules')).schedules as { name: string; scope: unknown }[]).find((x) => x.name === 'Karte 2240');
  expect(made?.scope).toEqual({ kind: 'folder', vaultId, path: 'Aquaristik' });
});
