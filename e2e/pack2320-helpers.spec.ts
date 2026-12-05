import { expect, test, type BrowserContext, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.32 Paket F: helpers (subagents) – Einstellungen › Ask AI › Helfer (create, list), "@" in the input offers the helper
 * above the notes, a helper's call with its card naming it, the helper step (task, own steps, answer) and the line
 * "mit Ergebnis von Helfer …" over the answer; the folder settings choose the helpers offered.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
const CSRF = { 'X-Requested-With': 'vault' };
let ctx: BrowserContext;
let a: Page;
let before = new Set<string>();
let vault = '';
let folder = '';
let savedAi: Record<string, unknown> = {};
const SHOTS = 'docs/plans/2026-11-26-2.32/screens';

const api = {
  get: async (url: string) => (await a.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await a.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await a.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => a.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => a.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  ctx = await browser.newContext({ viewport: { width: 1300, height: 900 }, locale: 'de-DE' });
  a = await ctx.newPage();
  a.on('pageerror', (e) => {
    throw e;
  });
  await a.goto('/');
  await a.getByLabel('Benutzername').fill(admin.username);
  await a.getByLabel('Passwort').fill(admin.password);
  await a.getByRole('button', { name: 'Anmelden' }).click();
  await expect(a.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  savedAi = (await api.get('/auth/me/settings')).settings.ai;
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, toolsVault: true } });
  const base = new URL('/api/v1/_test', a.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2320 helpers', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, tools: { vaultEnabled: true } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  for (const h of (await api.get('/ai/helpers')).helpers as { id: string }[]) await api.del(`/ai/helpers/${h.id}`);
  vault = (await api.post('/vaults', { name: 'Helfer 2320' })).vault.id;
});

test.afterAll(async () => {
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  if (folder) await api.del(`/ai/folders/${folder}`);
  for (const h of (await api.get('/ai/helpers')).helpers as { id: string }[]) await api.del(`/ai/helpers/${h.id}`);
  if (vault) await api.del(`/vaults/${vault}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2320 helpers')) await api.del(`/admin/ai/connections/${c.id}`);
  await api.patch('/auth/me/settings', { ai: savedAi });
  await ctx.close();
});

test('Einstellungen › Ask AI › Helfer: a new helper with name, model and strengths shows in the list', async () => {
  await a.goto('/#/ai');
  await openAppSettings(a);
  const dialog = a.getByRole('dialog', { name: 'Einstellungen' });
  const nav = dialog.getByRole('navigation', { name: 'Bereiche' });
  await nav.getByRole('button', { name: 'Helfer', exact: true }).click();
  await expect(dialog.getByText('Noch keine Helfer')).toBeVisible();
  await dialog.getByRole('button', { name: 'Neuer Helfer' }).click();
  const editor = a.locator('.modal', { has: a.locator('#ai-helper-form') });
  // A name with a space is refused right there.
  await editor.getByLabel('Name').fill('Zwei Worte');
  await expect(editor.getByText('Ein Wort ohne Leerzeichen')).toBeVisible();
  await expect(editor.getByRole('button', { name: 'Anlegen' })).toBeDisabled();
  await editor.getByLabel('Name').fill('Coder');
  await editor.getByLabel('Modell').selectOption({ label: 'mock-reasoner' });
  await editor.getByLabel('Stärken').fill('Schreibt und prüft Code, legt Notizen an.');
  await editor.getByLabel('Eigene Anweisungen').fill('Antworte knapp.');
  // Own icon and tone (F-17): the robot in teal is the default; the preview follows.
  await expect(editor.getByRole('button', { name: 'Roboter (Standard)' })).toHaveAttribute('aria-pressed', 'true');
  await editor.getByRole('group', { name: 'Symbol' }).getByRole('button', { name: 'code', exact: true }).click();
  await editor.getByRole('group', { name: 'Farbe' }).getByRole('button', { name: 'Blau', exact: true }).click();
  await expect(editor.locator('.ai-helper-look .ai-mention')).toHaveClass(/tone-blue/);
  await expect(editor.locator('.ai-helper-look .ai-mention')).toHaveText('Coder');
  if (process.env.SCREENS) await a.getByRole('dialog', { name: 'Neuer Helfer' }).screenshot({ path: `${SHOTS}/helpers-editor-look.png` });
  await editor.getByRole('button', { name: 'Anlegen' }).click();
  await expect(editor).toHaveCount(0);
  const row = dialog.locator('.ai-helper', { hasText: 'Coder' });
  await expect(row).toBeVisible();
  await expect(row.locator('.ai-helper-model')).toHaveText('mock-reasoner');
  await expect(row.locator('.ai-helper-desc')).toHaveText('Schreibt und prüft Code, legt Notizen an.');
  await expect(row).toHaveClass(/tone-blue/);
  await expect(row.locator('.ai-helper-icon svg')).toHaveClass(/lucide-code/);
  expect((await api.get('/ai/helpers')).helpers).toEqual([expect.objectContaining({ name: 'Coder', instructions: 'Antworte knapp.', usable: true, icon: 'code', color: 'blue' })]);
  if (process.env.SCREENS) await dialog.screenshot({ path: `${SHOTS}/helpers-settings.png` });
  await dialog.getByRole('button', { name: 'Fertig' }).click();
});

test('"@" offers the helper above the notes; its call asks with a card naming it; the step shows task, steps and answer', async () => {
  await a.goto('/#/ai');
  const input = a.getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill('');
  await input.pressSequentially('Bitte @Co');
  const menu = a.locator('#ai-note-menu');
  await expect(menu.locator('.ai-slash-group').first()).toHaveText('Helfer');
  await expect(menu.locator('.ai-helper-item')).toContainText('@Coder');
  await expect(menu.locator('.ai-helper-item')).toHaveClass(/tone-blue/);
  // F-18: the selected helper's card next to the menu.
  const side = a.locator('.ai-hc-side .ai-helper-card');
  await expect(side).toBeVisible();
  await expect(side.locator('.ai-hc-name')).toHaveText('Coder');
  await expect(side).toHaveClass(/tone-blue/);
  await input.press('Enter');
  await expect(side).toHaveCount(0);
  await expect(input).toHaveValue('Bitte @Coder ');
  // F-16: the menu is closed, the name highlighted in its tone; what follows is no part of the name.
  await expect(menu).toHaveCount(0);
  const mark = a.locator('.ai-input-mirror .ai-input-mention');
  await expect(mark).toHaveText('@Coder');
  await expect(mark).toHaveClass(/tone-blue/);
  await input.pressSequentially('mach was');
  await expect(menu).toHaveCount(0);
  await expect(input).toHaveValue('Bitte @Coder mach was');
  if (process.env.SCREENS) await a.locator('.ai-composer').last().screenshot({ path: `${SHOTS}/helpers-mention-input.png` });
  // Backspace right after the name (and its blank) takes the whole name.
  await input.fill('Bitte @Coder ');
  await input.press('End');
  await input.press('Backspace');
  await expect(input).toHaveValue('Bitte ');
  await expect(mark).toHaveCount(0);
  // The mock's chat model hands the task to the helper (ruf ask_helper …), the helper writes a note (card).
  const task = 'ruf note_write {"vault":"Helfer 2320","path":"Vom Helfer.md","content":"Hallo vom Coder"}';
  await input.fill(`ruf ask_helper json<<<${JSON.stringify({ helper: 'Coder', task })}>>>`);
  await input.press('Enter');
  const card = a.getByRole('group', { name: /Freigabe für/ });
  await expect(card).toBeVisible();
  await expect(card.locator('.ai-approval-helper')).toHaveText('Helfer Coder');
  await expect(card.locator('.ai-approval-helper')).toHaveClass(/tone-blue/);
  // While it runs, the helper step is open (preview choice B) and shows its task.
  const step = a.locator('.ai-tl-step.is-helper').last();
  await expect(step.locator('.ai-helper-task')).toContainText('Vom Helfer.md');
  if (process.env.SCREENS) await a.locator('.ai-msg-assistant').last().screenshot({ path: `${SHOTS}/helpers-card.png` });
  // A reload while the helper works: its step stays and shows it working (fix 2.32), with its card.
  await a.reload();
  await expect(a.locator('.ai-tl-step.is-helper').last().locator('.ai-helper-task')).toContainText('Vom Helfer.md');
  await expect(a.locator('.ai-tl-step.is-helper').last()).not.toHaveClass(/is-done/);
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
  const answer = a.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator('.ai-from-helper')).toHaveText('mit Ergebnis von Helfer Coder');
  // Afterwards folded: the round opens, the helper step shows its own step and answer on a click.
  await answer.locator('.ai-reasoning-toggle').first().click();
  const done = answer.locator('.ai-tl-step.is-helper');
  await expect(done).toHaveClass(/is-done/);
  await expect(done).toHaveClass(/tone-blue/);
  await expect(done.locator('> .ai-tl-tool svg').first()).toHaveClass(/lucide-code/);
  await expect(done.locator('.ai-tl-name')).toHaveText('Helfer Coder');
  await expect(done.locator('.ai-helper-body')).toHaveCount(0);
  await done.locator('> .ai-tl-tool').click();
  await expect(done.locator('.ai-helper-steps .ai-tl-step')).toContainText('Notiz schreiben');
  await expect(done.locator('.ai-helper-answer')).toContainText('Werkzeug-Antwort');
  if (process.env.SCREENS) await answer.screenshot({ path: `${SHOTS}/helpers-step.png` });
  expect(JSON.stringify((await (await a.request.get(`/api/v1/vaults/${vault}/tree`)).json()).entries)).toContain('Vom Helfer.md');
  // The sent question shows "@Coder" as a chip in its icon and tone (F-16).
  await input.fill('@Coder sag hallo');
  await input.press('Enter');
  const chip = a.locator('.ai-msg-user .ai-mention').last();
  await expect(chip).toHaveText('@Coder');
  await expect(chip).toHaveClass(/tone-blue/);
  await expect(a.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  if (process.env.SCREENS) await a.locator('.ai-msg-user').last().screenshot({ path: `${SHOTS}/helpers-mention-sent.png` });
  // F-18: hovering the chip shows the helper's card (model, strengths, "Bearbeiten"); Escape closes it.
  await chip.hover();
  const hc = a.getByRole('dialog', { name: 'Helfer Coder' });
  await expect(hc).toBeVisible();
  await expect(hc.locator('.ai-hc-model')).toContainText('mock-reasoner');
  await expect(hc).toContainText('Stärken');
  await expect(hc.getByRole('button', { name: 'Bearbeiten' })).toBeVisible();
  if (process.env.SCREENS) await hc.screenshot({ path: `${SHOTS}/helpers-hovercard.png` });
  await a.keyboard.press('Escape');
  await expect(hc).toHaveCount(0);
  // N-14: the answers ended while this chat was open in front – no "Antwort fertig" for it.
  const chatId = /#\/ai\/([\w-]+)/.exec(a.url())![1];
  const notes = (await (await a.request.get('/api/v1/notifications')).json()).notifications as { kind: string; link: string }[];
  expect(notes.filter((n) => n.kind === 'chat.done' && n.link === `#/ai/${chatId}`)).toEqual([]);
});

test('folder settings: "Helfer in diesem Ordner" – all or a choice, stored at once', async () => {
  folder = (await api.post('/ai/folders', { name: 'Helfer-Ordner 2320' })).folder.id;
  await a.goto(`/#/ai/folder/${folder}`);
  await a.getByRole('button', { name: 'Ordner-Einstellungen' }).first().click();
  const dialog = a.locator('.modal', { hasText: 'Ordner-Einstellungen' });
  const group = dialog.getByRole('radiogroup', { name: 'Helfer in diesem Ordner' });
  await expect(group.getByRole('radio', { name: 'Alle' })).toBeChecked();
  await group.getByRole('radio', { name: 'Auswahl' }).click();
  await expect(dialog.getByRole('switch', { name: 'Coder' })).toBeChecked();
  const id = ((await api.get('/ai/helpers')).helpers as { id: string }[])[0].id;
  await expect.poll(async () => ((await api.get('/ai/folders')).folders.find((f: { id: string }) => f.id === folder) as { settings: { helpers?: string[] } }).settings.helpers).toEqual([id]);
  await group.getByRole('radio', { name: 'Alle' }).click();
  await expect.poll(async () => ((await api.get('/ai/folders')).folders.find((f: { id: string }) => f.id === folder) as { settings: { helpers?: string[] } }).settings.helpers).toBeUndefined();
});
