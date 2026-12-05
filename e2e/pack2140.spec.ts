import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import { strToU8, zipSync } from 'fflate';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.14: skills (import, /-menu, chip, the model loading one itself, timeline of tool calls), the approval card of
 * tool calls and MCP servers.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;

const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const p = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-DE' })).newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(admin.username);
  await p.getByLabel('Passwort').fill(admin.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

/** Chats that exist before this spec stay; the ones it starts are removed afterwards. */
let startedHere: string[] = [];
let before = new Set<string>();
const skillMd = (name: string, description: string, body: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const zip = (files: Record<string, string>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, skillsAuto: true, skillsOff: [] } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2140', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, skills: { enabled: true, userSkills: true } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  startedHere = ((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id).filter((id) => !before.has(id));
  // Skills offer tools and a prompt paragraph to every answer: the other specs run without them.
  for (const s of await api.get('/ai/skills').then((r) => r.skills ?? [])) await api.del(s.scope === 'global' ? `/admin/ai/skills/${s.id}` : `/ai/skills/${s.id}`);
  for (const s of await api.get('/admin/ai/skills').then((r) => r.skills ?? [])) await api.del(`/admin/ai/skills/${s.id}`);
  for (const s of await api.get('/admin/ai/mcp').then((r) => r.servers ?? [])) await api.del(`/admin/ai/mcp/${s.id}`);
  await api.del('/ai/tool-grants');
  // The connection and the chats started here go again (other specs count models and look for "Mock Titel").
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2140')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (startedHere.includes(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false, skillsAuto: true, skillsOff: [] } });
});

test('a skill is imported in the settings, called with / and shown with the question', async () => {
  await page.goto('/#/ai');
  await openAppSettings(page);
  // 2.18.1: skills and MCP servers are on the sub-page "Werkzeuge & Skills" of Ask AI.
  await page.locator('.settings-nav').getByRole('button', { name: 'Werkzeuge & Skills' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Importieren …', exact: true }).click();
  await (await chooser).setFiles({
    name: 'uebersetzer.zip',
    mimeType: 'application/zip',
    buffer: zip({ 'uebersetzer/SKILL.md': skillMd('uebersetzer', 'Übersetzt Texte ins Englische.', 'Übersetze ins Englische: $ARGUMENTS'), 'uebersetzer/references/glossar.md': 'Notiz = note' }),
  });
  await expect(page.getByText('Skill „uebersetzer“ importiert')).toBeVisible();
  const row = page.locator('.ai-skill-list li', { hasText: 'uebersetzer' });
  await expect(row).toContainText('Übersetzt Texte ins Englische.');
  await page.keyboard.press('Escape');

  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/');
  const menu = page.locator('.ai-slash');
  await expect(menu).toBeVisible();
  // 2.22: the built-in commands (/goal) come first.
  await expect(menu.locator('.ai-slash-group')).toHaveText(['Befehle', 'Skills']);
  // The marked entry shows its description (grouped variant); /goal is marked first, then /kurs (2.26), ↓↓ moves to the skill.
  await expect(menu.locator('.ai-slash-item.is-selected')).toContainText('goal');
  await input.press('ArrowDown');
  await expect(menu.locator('.ai-slash-item.is-selected')).toContainText('kurs');
  await input.press('ArrowDown');
  await expect(menu.locator('.ai-slash-item.is-selected')).toContainText('Übersetzt Texte ins Englische.');
  await input.pressSequentially('ueb');
  await expect(menu.locator('.ai-slash-name b')).toHaveText('ueb');
  await input.press('Enter');
  await expect(menu).toBeHidden();
  await expect(page.locator('.ai-command .ai-skill-chip')).toHaveText('uebersetzer');
  await expect(input).toHaveValue('');
  await input.fill('Guten Morgen');
  await input.press('Enter');
  const question = page.locator('.ai-msg-user').last();
  await expect(question.locator('.ai-skill-chip')).toHaveText('uebersetzer');
  await expect(question).toContainText('Guten Morgen');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('Antwort auf: Guten Morgen');
  const last = (await api.get('/_test/llm/last')).last;
  expect(last.messages.find((m: any) => m.role === 'system').content).toContain('Übersetze ins Englische: Guten Morgen');
});

test('Esc closes the /-menu, Backspace takes the chip away', async () => {
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/ue');
  await expect(page.locator('.ai-slash')).toBeVisible();
  await input.press('Escape');
  await expect(page.locator('.ai-slash')).toBeHidden();
  // 2.22: "/" alone marks /goal first; the skill is picked by its name.
  await input.fill('/ueb');
  await input.press('Tab');
  await expect(page.locator('.ai-command .ai-skill-chip')).toBeVisible();
  await input.press('Backspace');
  await expect(page.locator('.ai-command')).toHaveCount(0);
  await input.fill('/gibtsnicht');
  await expect(page.locator('.ai-slash-empty')).toHaveText('Nichts passt zu „/gibtsnicht“');
  await input.fill('');
});

test('the model loads a skill itself: the calls show as a timeline in the folded block', async () => {
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('ruf load_skill {"name":"uebersetzer"} ruf read_skill_file {"skill":"uebersetzer","path":"references/glossar.md"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer.locator('.ai-markdown').last()).toContainText('Notiz = note');
  const toggle = answer.locator('.ai-reasoning-toggle');
  await expect(toggle).toContainText('2 Werkzeuge');
  await toggle.click();
  const steps = answer.locator('.ai-tl-step.is-tool');
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(0)).toHaveClass(/is-done/);
  await expect(steps.nth(0)).toContainText('load_skill');
  await expect(steps.nth(0)).toContainText('Skill „uebersetzer“ geladen');
  // A dot on the line per step.
  const dot = await steps.nth(0).evaluate((el) => getComputedStyle(el, '::before').borderTopColor);
  expect(dot).not.toBe('rgba(0, 0, 0, 0)');
  await steps.nth(1).locator('.ai-tl-tool').click();
  await expect(steps.nth(1).locator('.ai-tl-detail')).toContainText('references/glossar.md');
});

test('the admin adds a global skill for everyone; users switch skills off for themselves', async () => {
  await page.goto('/#/admin/ki/werkzeuge');
  await expect(page.getByRole('heading', { name: 'Skills für alle' })).toBeVisible();
  const chooser = page.waitForEvent('filechooser');
  await page.locator('.admin-ai').getByRole('button', { name: 'Importieren …' }).click();
  await (await chooser).setFiles({ name: 'SKILL.md', mimeType: 'text/markdown', buffer: Buffer.from(skillMd('hausstil', 'Schreibt im Hausstil.', 'Siezen, kurze Sätze.')) });
  await expect(page.locator('.admin-ai .ai-skill-list li', { hasText: 'hausstil' })).toBeVisible();
  const list = (await api.get('/ai/skills')).skills as { name: string; scope: string; id: string }[];
  expect(list.map((s) => [s.name, s.scope])).toEqual([
    ['hausstil', 'global'],
    ['uebersetzer', 'own'],
  ]);
  // Switched off by the user: not in the /-menu any more.
  await api.patch('/auth/me/settings', { ai: { skillsOff: [list[0].id] } });
  await page.goto('/#/ai');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/');
  await expect(page.locator('.ai-slash-name')).toHaveText(['/goal', '/kurs', '/uebersetzer']);
  await input.fill('');
  await api.patch('/auth/me/settings', { ai: { skillsOff: [] } });
});

test('a script asks first: the card in the answer, then the file under it', async () => {
  const res = await page.request.post('/api/v1/ai/skills/import?name=s.zip', {
    headers: { ...CSRF, 'Content-Type': 'application/octet-stream' },
    data: zip({
      'bericht/SKILL.md': skillMd('bericht', 'Erzeugt einen Bericht als Datei.', 'Führe scripts/bericht.py aus.'),
      'bericht/scripts/bericht.py': 'import sys\nopen("bericht.txt", "w").write("Bericht: " + " ".join(sys.argv[1:]))\nprint("ok")',
    }),
  });
  expect(res.ok()).toBe(true);
  expect((await api.get('/admin/ai/sandbox')).sandbox.ok).toBe(true);
  await page.goto('/#/ai');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('ruf run_skill_script {"skill":"bericht","script":"scripts/bericht.py","args":["Mai"]}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  const card = answer.locator('.ai-approval');
  await expect(card).toBeVisible();
  await expect(card.locator('.ai-approval-tool')).toHaveText('run_skill_script');
  await expect(card).toContainText('Möchte ein Skript ausführen.');
  await expect(card.locator('.ai-approval-args')).toContainText('scripts/bericht.py');
  // While it waits: the status line says so, the step is not there yet.
  await expect(answer.locator('.ai-status')).toContainText('Wartet auf deine Freigabe');
  // A reload keeps the card (stored with the answer).
  await page.reload();
  await expect(page.locator('.ai-msg-assistant').last().locator('.ai-approval')).toBeVisible();
  await page.locator('.ai-msg-assistant').last().getByRole('button', { name: 'Erlauben', exact: true }).click();
  const done = page.locator('.ai-msg-assistant').last();
  await expect(done.locator('.ai-approval')).toHaveCount(0);
  await expect(done.locator('.ai-answer-file')).toContainText('bericht.txt', { timeout: 15_000 });
  await expect(done.locator('.ai-markdown').last()).toContainText('Exit-Code 0');
  await done.locator('.ai-reasoning-toggle').click();
  await expect(done.locator('.ai-tl-step.is-tool.is-done')).toContainText('run_skill_script');
  const download = page.waitForEvent('download');
  // 2.23: a click on the chip opens the preview, its arrow downloads.
  await done.locator('.ai-answer-file-dl').click();
  expect((await download).suggestedFilename()).toBe('bericht.txt');
});

test('turned down: the script does not run', async () => {
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('ruf run_skill_script {"skill":"bericht","script":"scripts/bericht.py"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await answer.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(answer.locator('.ai-markdown').last()).toContainText('abgelehnt');
  await expect(answer.locator('.ai-answer-file')).toHaveCount(0);
  await answer.locator('.ai-reasoning-toggle').click();
  await expect(answer.locator('.ai-tl-step.is-tool.is-denied')).toContainText('Abgelehnt');
});

test('the admin adds an MCP server, tests it and sets a rule per tool', async () => {
  await page.goto('/#/admin/ki/werkzeuge');
  await page.locator('.admin-ai').getByRole('button', { name: 'Server hinzufügen' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name', { exact: true }).fill('Notizen');
  await dialog.getByLabel('Adresse').fill(new URL('/api/v1/_test/mcp', page.url()).href);
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  const card = page.locator('[data-mcp="Notizen"]');
  // Saving tests right away: connected, with the tools and their rules.
  await expect(card.locator('.ai-mcp-test-head')).toContainText('Verbunden · vault-test-mcp 1.0.0 · 5 Werkzeuge · 1 Prompts · 1 Ressourcen');
  // 2.18.1 W-14: the result sums up the rules; they are edited in the tools dialog only.
  await expect(card.locator('.ai-mcp-test-rules')).toContainText('Fragen:');
  await card.locator('.ai-mcp-test-head').getByRole('button', { name: '5 Werkzeuge' }).click();
  const tools = page.getByRole('dialog', { name: 'Werkzeuge von „Notizen“' });
  await expect(tools.locator('[data-tool="notiz_schreiben"]').getByRole('radio', { name: 'Fragen' })).toHaveAttribute('aria-checked', 'true');
  await expect(tools.locator('[data-tool="echo"]').getByRole('radio', { name: 'Ohne Rückfrage' })).toHaveAttribute('aria-checked', 'true');
  // "fehler" switched off: the model does not get it.
  await tools.getByRole('switch', { name: 'fehler verwenden' }).uncheck();
  await expect.poll(async () => (await api.get('/admin/ai/mcp')).servers[0].policy.fehler?.off).toBe(true);
  await tools.getByRole('button', { name: 'Fertig' }).click();
});

test('MCP in the chat: the chip, a tool that asks first, prompts and resources', async () => {
  await page.goto('/#/ai');
  await page.reload();
  const chip = page.locator('.ai-mcp > .ai-chip');
  // The chip shows what is on as icons, named in its label (2.15.0: MCP servers as one plug).
  await expect(chip).toHaveAttribute('aria-label', /^Werkzeuge: .*MCP-Server/);
  await chip.click();
  await expect(page.locator('.ai-mcp-row:not(.is-builtin)')).toContainText('Notizen');
  await page.keyboard.press('Escape');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('ruf mcp_notizen_notiz_schreiben {"pfad":"Inbox/Test.md"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer.locator('.ai-approval-tool')).toHaveText('notiz_schreiben');
  await expect(answer.locator('.ai-approval-source')).toHaveText('Notizen');
  await expect(answer.locator('.ai-approval-what')).toHaveText('Legt eine Notiz an.');
  // "Erlauben" with a choice (2.14.0, variant 1B): in all chats.
  await answer.getByRole('button', { name: 'Erlauben für …' }).click();
  await page.locator('.context-menu').getByText('In allen Chats immer').click();
  await expect(answer.locator('.ai-markdown').last()).toContainText('Angelegt: Inbox/Test.md');
  expect((await api.get('/ai/tool-grants')).grants.map((g: { tool: string; sourceName: string }) => [g.tool, g.sourceName])).toContainEqual(['notiz_schreiben', 'Notizen']);
  expect(((await api.get('/_test/llm/last')).last.tools as { function: { name: string } }[]).map((t) => t.function.name)).not.toContain('mcp_notizen_fehler');
  // Switched off for the next question: the model gets no MCP tools.
  const label = await chip.getAttribute('aria-label');
  await chip.click();
  await page.getByRole('switch', { name: '„Notizen“ verwenden' }).click();
  await page.keyboard.press('Escape');
  await expect(chip).not.toHaveAttribute('aria-label', label!);
  await input.fill('Ohne Werkzeuge bitte');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant').last().locator('.ai-markdown')).toContainText('Antwort auf: Ohne Werkzeuge bitte');
  expect(((await api.get('/_test/llm/last')).last.tools ?? []).some((t: { function: { name: string } }) => t.function.name.startsWith('mcp_'))).toBe(false);
  await chip.click();
  await page.getByRole('switch', { name: '„Notizen“ verwenden' }).click();
  await page.keyboard.press('Escape');

  // A prompt from the /-menu: its arguments in a dialog, then the text in the input.
  await input.fill('/zus');
  const menu = page.locator('.ai-slash');
  await expect(menu.locator('.ai-slash-group')).toContainText(['MCP · Notizen']);
  await input.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('thema *').fill('Wale');
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(input).toHaveValue('Fasse das Thema „Wale“ in drei Sätzen zusammen.');
  await input.fill('');

  // A resource as an attachment.
  await page.getByRole('button', { name: 'Anhängen' }).click();
  await page.locator('.context-menu').getByText('Aus MCP anhängen …').click();
  await page.getByRole('dialog').getByRole('button', { name: /Notiz eins/ }).click();
  await expect(page.locator('.ai-composer .ai-attachment')).toContainText('eins.md');
});

test('OAuth: a user signs in through the popup, the chip then offers the server', async () => {
  const s = (await api.post('/admin/ai/mcp', { name: 'Kalender', transport: 'http', url: new URL('/api/v1/_test/mcp-oauth', page.url()).href, auth: 'oauth_user' })).server;
  await page.goto('/#/ai');
  await page.reload();
  const chip = page.locator('.ai-mcp > .ai-chip');
  await chip.click();
  const row = page.locator('.ai-mcp-row', { hasText: 'Kalender' });
  const popup = page.waitForEvent('popup');
  await row.getByRole('button', { name: 'Anmelden' }).click();
  const win = await popup;
  await win.waitForEvent('close');
  await expect(row.getByRole('switch')).toBeVisible();
  expect((await api.get('/ai/config')).mcp.servers.find((x: { id: string }) => x.id === s.id)).toMatchObject({ needsSignIn: true, signedIn: true });
  await page.keyboard.press('Escape');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('ruf mcp_kalender_echo {"text":"Termin"}');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant').last().locator('.ai-markdown').last()).toContainText('Echo: Termin');
});
