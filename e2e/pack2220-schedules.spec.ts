import { expect, test, type Page } from './pw';
import { apiOf, cleanup, setup, type Ctx } from './chat-2220';

/**
 * 2.22: scheduled tasks in the AI mode – the row in the sidebar with its yellow count, the page, the editor (create,
 * "Jetzt ausführen", history with "Chat öffnen"), a run that needs the user ("Für diese Aufgabe erlauben"), the card when
 * the AI wants to set up a task, and the admin page (switched off: the row is gone). Cleans up tasks, chats, vault.
 */

test.describe.configure({ mode: 'serial' });

let ctx: Ctx;
let page: Page;
let vaultId: string;
const VAULT = 'Aufgaben 2220';
const api = () => apiOf(page);

type Run = { id: string; status: string; chatId: string | null; needsAttention: boolean };
/** Waits until the last run of a task is no longer running. */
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
  ctx = await setup(browser, request, 'Mock Aufgaben 2220', { width: 1280, height: 860 });
  page = ctx.page;
  await api().patch(`/admin/ai/models/${ctx.modelId}`, { isDefault: true });
  await api().put('/admin/ai/settings', { automation: { schedules: true, maxSchedulesPerUser: 25, maxRunsPerHour: 100 } });
  await api().patch('/auth/me/settings', { ai: { toolsVault: true } });
  vaultId = (await api().post('/vaults', { name: VAULT })).vault.id;
});

test.afterAll(async () => {
  if (!page) return;
  for (const s of ((await api().get('/ai/schedules')).schedules ?? []) as { id: string }[]) await api().del(`/ai/schedules/${s.id}`);
  for (const c of ((await api().get('/ai/chats')).chats ?? []) as { id: string; title: string }[]) if (/2220|KI-Briefing|Schreiber/.test(c.title)) ctx.chats.push(c.id);
  await api().put('/admin/ai/settings', { automation: { schedules: true, maxRunsPerHour: 20 } });
  if (vaultId) await api().del(`/vaults/${vaultId}`);
  await cleanup(ctx);
});

const row = () => page.locator('.ai-sidebar-nav').getByRole('button', { name: /^Geplante Aufgaben/ });

test('the sidebar row opens the page; a new task is a draft until "Anlegen"', async () => {
  await page.goto('/#/ai');
  await expect(row()).toBeVisible();
  await row().click();
  await expect(page).toHaveURL(/#\/ai\/aufgaben$/);
  await expect(page.getByRole('heading', { name: 'Geplante Aufgaben' })).toBeVisible();
  await expect(page.getByText('Noch keine geplanten Aufgaben.')).toBeVisible();
  // Chat-only parts of the header stay away.
  await expect(page.getByRole('button', { name: 'Chat-Einstellungen' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Neue Aufgabe' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Neue Aufgabe' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Anlegen' })).toBeDisabled();
  await expect(dialog.locator('.ai-task-summary')).toContainText('werktags 8:00');
  // The weekdays as switches: Saturday on.
  await dialog.getByRole('group', { name: 'Wochentage' }).getByRole('button', { name: 'Sa' }).click();
  await expect(dialog.getByRole('group', { name: 'Wochentage' }).getByRole('button', { name: 'Sa' })).toHaveAttribute('aria-pressed', 'true');
  await expect(dialog.locator('.ai-task-summary')).toContainText('Mo, Di, Mi, Do, Fr, Sa 8:00');
  await dialog.getByLabel('Wiederholung').selectOption('daily');
  await dialog.getByLabel('Uhrzeit').fill('07:30');
  await expect(dialog.locator('.ai-task-summary')).toContainText('täglich 7:30');
  await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Morgen 2220');
  await dialog.getByLabel('Auftrag an die KI').fill('Sag kurz hallo');
  // The tools that ask first are listed with their risk; writing ones are not picked for a new task.
  // Since 2.24 in the tab "Zugriff", folded per switch ("Werkzeuge vorab erlauben …").
  await dialog.getByRole('tab', { name: 'Zugriff' }).click();
  await dialog.getByRole('button', { name: 'Werkzeuge von „Vault schreiben“ vorab erlauben' }).click();
  const write = dialog.locator('.ai-task-tool', { hasText: 'Notiz schreiben' });
  await expect(write.locator('.iu-badge')).toHaveText('schreibt');
  await expect(write.getByRole('checkbox')).not.toBeChecked();
  await dialog.getByRole('tab', { name: 'Aufgabe' }).click();
  await dialog.getByRole('button', { name: 'Anlegen' }).click();

  const editor = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/#\/ai\/aufgaben\/[\w-]+$/);
  const task = ((await api().get('/ai/schedules')).schedules as { name: string; trigger: { repeat: string; time: string; tz: string } }[])[0];
  expect(task).toMatchObject({ name: 'Morgen 2220', trigger: { repeat: 'daily', time: '07:30' } });
  // The zone goes along (the user's is "auto").
  expect(task.trigger.tz).not.toBe('');
  await editor.getByRole('button', { name: 'Fertig' }).click();
  const item = page.locator('.ai-task', { hasText: 'Morgen 2220' });
  await expect(item.locator('.ai-task-when')).toHaveText('täglich 7:30');
  await expect(item.locator('.ai-task-meta')).toContainText('Nächster Lauf:');
  await expect(item.locator('.ai-task-meta')).toContainText('Noch nicht gelaufen');
});

test('a stored task saves at once; "Jetzt ausführen" shows the run with its chat', async () => {
  await page.locator('.ai-task', { hasText: 'Morgen 2220' }).getByRole('button', { name: '„Morgen 2220“ bearbeiten' }).click();
  const editor = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
  const saved = page.waitForResponse((r) => r.url().includes('/ai/schedules/') && r.request().method() === 'PATCH');
  await editor.getByLabel('Auftrag an die KI').fill('Sag kurz hallo 2220');
  await editor.getByLabel('Auftrag an die KI').press('Tab');
  await saved;
  await expect(editor.getByText('Gespeichert')).toBeVisible();

  await editor.getByRole('button', { name: 'Jetzt ausführen' }).click();
  await expect(editor.getByRole('tab', { name: /Verlauf/ })).toHaveAttribute('aria-selected', 'true');
  const run = editor.locator('.ai-run').first();
  await expect(run).toContainText('Von Hand');
  await expect(run.locator('.badge')).toHaveText('erfolgreich', { timeout: 20_000 });
  await run.getByRole('button', { name: 'Chat öffnen' }).click();
  await expect(page).toHaveURL(/#\/ai\/(?!aufgaben)[\w-]+$/);
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('Sag kurz hallo 2220');
});

test('a run with a tool not allowed needs the user: yellow count, "Für diese Aufgabe erlauben"', async () => {
  const s = (await api().post('/ai/schedules', { name: 'Schreiber 2220', prompt: `ruf note_write json<<<{"vault":"${VAULT}","path":"Bericht.md","content":"x"}>>>`, trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 } })).schedule;
  await api().post(`/ai/schedules/${s.id}/run`);
  expect((await lastRun(s.id)).status).toBe('attention');

  // The count is read when the app loads (then every minute, on focus and on moving around).
  await page.goto('/#/ai');
  await page.reload();
  const count = row().locator('.ai-nav-count');
  await expect(count).toHaveText('1');
  await expect(row()).toHaveAccessibleName('Geplante Aufgaben, 1 Aufgabe braucht dich');
  // Yellow like the badge "braucht dich", not the accent colour.
  const [bg, warning] = await count.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(document.documentElement).getPropertyValue('--warning').trim()]);
  const probe = await page.evaluate((c) => {
    const d = document.createElement('div');
    d.style.color = c;
    document.body.appendChild(d);
    const v = getComputedStyle(d).color;
    d.remove();
    return v;
  }, warning);
  expect(bg).toBe(probe);

  await row().click();
  const item = page.locator('.ai-task', { hasText: 'Schreiber 2220' });
  await expect(item).toHaveClass(/needs-you/);
  await expect(item.locator('.iu-badge', { hasText: 'braucht dich' })).toBeVisible();
  await page.getByRole('radio', { name: 'Braucht dich · 1' }).click();
  await expect(page.locator('.ai-task')).toHaveCount(1);

  await item.getByRole('button', { name: '„Schreiber 2220“ bearbeiten' }).click();
  const editor = page.getByRole('dialog', { name: 'Aufgabe bearbeiten' });
  await editor.getByRole('tab', { name: /Verlauf/ }).click();
  const run = editor.locator('.ai-run').first();
  await expect(run.locator('.badge')).toHaveText('braucht dich');
  await expect(run.locator('.ai-run-detail')).toContainText(`Nicht vorab erlaubt: Notizen schreiben in „${VAULT}“.`);
  await run.getByRole('button', { name: 'Für diese Aufgabe erlauben' }).click();
  await expect(run.getByText('Inzwischen erlaubt')).toBeVisible();
  await expect(row().locator('.ai-nav-count')).toHaveCount(0);
  const after = (await api().get(`/ai/schedules/${s.id}`)).schedule;
  expect(after.allowedTools).toEqual([`vault:note_write:${vaultId}`]);
  // The allowed key shows in the tools list of the task, ticked.
  await editor.getByRole('tab', { name: 'Zugriff' }).click();
  await editor.getByRole('button', { name: 'Werkzeuge von „Vault schreiben“ vorab erlauben' }).click();
  await expect(editor.locator('.ai-task-tool', { hasText: `Notizen schreiben in „${VAULT}“` }).getByRole('checkbox')).toBeChecked();
  await editor.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.locator('.ai-task', { hasText: 'Schreiber 2220' })).not.toHaveClass(/needs-you/);
});

test('the AI asks to set up a task: the card shows name, trigger and wanted tools; the task has none allowed', async () => {
  const chat = (await api().post('/ai/chats', { title: 'KI-Briefing 2220', modelId: ctx.modelId })).chat;
  ctx.chats.push(chat.id);
  await page.goto(`/#/ai/${chat.id}`);
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill(`ruf schedule_task json<<<{"name":"KI-Briefing","prompt":"Fasse den Tag zusammen","trigger":{"kind":"time","repeat":"daily","time":"09:00"},"tools":["vault:note_write:${vaultId}"]}>>>`);
  await input.press('Enter');
  const card = page.locator('.ai-task-approval');
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card.locator('.ai-approval-tool')).toHaveText('Aufgabe anlegen');
  await expect(card.locator('.ai-task-facts')).toContainText('KI-Briefing');
  await expect(card.locator('.ai-task-facts')).toContainText('täglich 9:00');
  await expect(card.locator('.ai-task-prompt')).toHaveText('Fasse den Tag zusammen');
  await expect(card.locator('.ai-task-tool')).toContainText(`Notizen schreiben in „${VAULT}“`);
  await card.getByRole('button', { name: 'Anlegen' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 15_000 });

  await page.goto('/#/ai/aufgaben');
  const item = page.locator('.ai-task', { hasText: 'KI-Briefing' });
  await expect(item.locator('.iu-badge', { hasText: 'von der KI angelegt' })).toBeVisible();
  await expect(item.locator('.ai-task-meta')).toContainText('Noch keine Werkzeuge erlaubt');
});

test('a task in another time zone says so in the list (its time is not the local one)', async () => {
  const s = (await api().post('/ai/schedules', { name: 'Tokio 2220', prompt: 'Hallo', trigger: { kind: 'time', repeat: 'once', at: '2099-01-15T09:00', tz: 'Asia/Tokyo' } })).schedule;
  await page.reload();
  const item = page.locator('.ai-task', { hasText: 'Tokio 2220' });
  await expect(item.locator('.ai-task-when')).toHaveText('einmalig am 15.1.2099, 9:00 (Asia/Tokyo)');
  // The same zone as the interface: no note.
  await expect(page.locator('.ai-task', { hasText: 'Morgen 2220' }).locator('.ai-task-when')).toHaveText('täglich 7:30');
  await api().del(`/ai/schedules/${s.id}`);
});

test('the switch on the page turns a task off; delete asks first', async () => {
  const item = page.locator('.ai-task', { hasText: 'Morgen 2220' });
  await item.getByRole('switch', { name: '„Morgen 2220“ aktiv' }).uncheck();
  await expect(item).toHaveClass(/is-off/);
  await expect(item.locator('.ai-task-meta')).toContainText('Pausiert');
  await item.getByRole('button', { name: 'Weitere Aktionen für „Morgen 2220“' }).click();
  await page.getByRole('menuitem', { name: 'Löschen' }).click();
  await page.getByRole('dialog', { name: 'Aufgabe löschen?' }).getByRole('button', { name: 'Löschen' }).click();
  await expect(item).toHaveCount(0);
});

test('admin: its own page; switched off, the row and the page are gone for users', async () => {
  await page.goto('/#/admin/ki/aufgaben');
  // Coming from the AI mode the screens cross-fade: wait until the administration stands.
  await expect(page.locator('html')).not.toHaveClass(/screen-transition/);
  const sw = page.getByRole('switch', { name: 'Geplante Aufgaben' });
  await expect(sw).toBeChecked();
  await expect(page.getByLabel('Höchstens Läufe je Stunde')).toHaveValue('100');
  const off = page.waitForResponse((r) => r.url().endsWith('/admin/ai/settings') && r.request().method() === 'PUT');
  // Saved first, then shown (the switch follows the server's answer).
  await sw.click();
  await off;
  await expect(sw).not.toBeChecked();
  await page.goto('/#/ai');
  await expect(page.locator('.ai-sidebar-nav').getByRole('button', { name: 'Meine Apps' })).toBeVisible();
  await expect(row()).toHaveCount(0);
  expect((await page.request.get('/api/v1/ai/schedules')).status()).toBe(403);
  await page.goto('/#/admin/ki/aufgaben');
  await expect(page.locator('html')).not.toHaveClass(/screen-transition/);
  const on = page.waitForResponse((r) => r.url().endsWith('/admin/ai/settings') && r.request().method() === 'PUT');
  await page.getByRole('switch', { name: 'Geplante Aufgaben' }).click();
  await on;
  await page.goto('/#/ai');
  await expect(row()).toBeVisible();
});
