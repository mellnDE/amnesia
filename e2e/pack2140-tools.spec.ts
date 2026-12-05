import { expect, test, type Browser, type Page } from './pw';
import { openAppSettings } from './open-settings';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.14.0 follow-up: the status figure of tool calls (it was never seen), running code in the sandbox, the vault tools
 * and the tool switches in the chat.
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

let before = new Set<string>();

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  await api.patch('/auth/me/settings', { ai: { think: false, webSearch: false, statusMessages: true } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Werkzeuge', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  await api.post('/admin/ai/mcp', { name: 'Werkzeuge', transport: 'http', url: `${base}/mcp`, defaultOn: true });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  for (const s of await api.get('/admin/ai/mcp').then((r) => r.servers ?? [])) await api.del(`/admin/ai/mcp/${s.id}`);
  await api.del('/ai/tool-grants');
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock Werkzeuge')) await api.del(`/admin/ai/connections/${c.id}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { think: true, webSearch: false, statusMessages: true } });
});

/** Writes down every state of the status line (figure of the galaxy or icon of the plain style, and the word). */
async function record() {
  await page.evaluate(() => {
    const w = window as unknown as { __rec: string[]; __recI?: number };
    w.__rec = [];
    clearInterval(w.__recI);
    w.__recI = window.setInterval(() => {
      const g = document.querySelector<HTMLElement>('.ai-status-galaxy')?.dataset.mode;
      const icon = document.querySelector<HTMLElement>('.ai-status-icon');
      const word = document.querySelector('.ai-status-word')?.textContent ?? '';
      const s = `${g ?? (icon ? `icon:${icon.className.replace('ai-status-icon', '').trim()}` : '-')}|${word}`;
      if (w.__rec.at(-1) !== s) w.__rec.push(s);
    }, 15);
  });
}
const recorded = () => page.evaluate(() => (window as unknown as { __rec: string[] }).__rec);

async function ask(text: string) {
  const input = page.getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill(text);
  await input.press('Enter');
}

/** Asks and waits for the new answer to finish (not the one before it, which is done already). */
async function askDone(text: string) {
  const answers = page.locator('.ai-msg-assistant');
  const before = await answers.count();
  await ask(text);
  await expect(answers).toHaveCount(before + 1);
  await expect(answers.last()).toHaveAttribute('data-status', 'done');
}

test('a tool call shows its figure in the status line, even when the tool answers at once', async () => {
  await page.goto('/#/ai');
  await record();
  await ask('ruf mcp_werkzeuge_echo {"text":"hallo"}');
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('Echo: hallo');
  const states = await recorded();
  expect(states.some((s) => s.startsWith('tool|') && s.includes('Nutzt echo')), states.join(' / ')).toBe(true);
});

test('waiting for approval shows the waiting figure, then the tool', async () => {
  await page.goto('/#/ai');
  await expect(page.locator('.ai-msg')).toHaveCount(0);
  await record();
  await ask('ruf mcp_werkzeuge_notiz_schreiben {"pfad":"Inbox/A.md"}');
  const card = page.getByRole('group', { name: /Freigabe für/ });
  await expect(card).toBeVisible();
  await expect(page.locator('.ai-status-galaxy')).toHaveAttribute('data-mode', 'wait');
  await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  const states = await recorded();
  const wait = states.findIndex((s) => s.startsWith('wait|') && s.includes('Wartet auf deine Freigabe'));
  expect(wait).toBeGreaterThanOrEqual(0);
  expect(states.slice(wait).some((s) => s.startsWith('tool|'))).toBe(true);
});

/**
 * 2.25.1 (full run under load): a reload of the chat that started between creating a new chat and the first event of its
 * answer (the window coming back, or a live event of the chat left a moment ago) came back after the approval card and
 * replaced the chat with the copy from before the question – the card was gone for good, "Erlauben" could not be clicked
 * and the answer waited forever. Reproduced with a slow machine (CPU 4×) and slow answers of the server.
 */
test('a slow reload of a new chat does not take its approval card away (slow machine and network)', async () => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  try {
    await page.goto('/#/ai');
    await expect(page.locator('.ai-msg')).toHaveCount(0);
    // The question goes out late (a wide window before its first event); a copy of the chat answers late.
    await page.route('**/api/v1/ai/chats/*/messages', async (r) => {
      if (r.request().method() === 'POST') await new Promise((ok) => setTimeout(ok, 800));
      await r.fallback();
    });
    await page.route(/\/api\/v1\/ai\/chats\/[^/?]+(\?.*)?$/, async (r) => {
      if (r.request().method() !== 'GET') return r.fallback();
      const res = await r.fetch();
      await new Promise((ok) => setTimeout(ok, 2500));
      await r.fulfill({ response: res });
    });
    const created = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/v1\/ai\/chats$/.test(r.url()));
    await ask('ruf mcp_werkzeuge_notiz_schreiben {"pfad":"Inbox/B.md"}');
    await created;
    // The window comes back before the answer's first event: the open chat is loaded again.
    const reload = page.waitForRequest((r) => r.method() === 'GET' && /\/api\/v1\/ai\/chats\/[^/?]+(\?.*)?$/.test(r.url()));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await reload;
    const card = page.getByRole('group', { name: /Freigabe für/ });
    await expect(card).toBeVisible();
    // The old copy has come (it would have emptied the chat): the card is still there and takes the click.
    await page.waitForTimeout(3000);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
    await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  }
});

test('the plain style moves its tool icon, and a long call counts the seconds', async () => {
  await api.patch('/auth/me/settings', { ai: { statusMessages: false } });
  await page.goto('/#/ai');
  await page.reload();
  await expect(page.locator('.ai-msg')).toHaveCount(0);
  await record();
  await ask('ruf mcp_werkzeuge_fortschritt {"schritte":15}');
  await expect(page.locator('.ai-status-icon.is-tool')).toBeVisible();
  await expect(page.locator('.ai-status-icon.is-tool')).toHaveCSS('animation-name', 'ai-tool-turn');
  await expect(page.locator('.ai-tl-step.is-running .ai-tl-ms')).toHaveText(/\d+ s/);
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  expect((await recorded()).some((s) => s.startsWith('icon:is-tool|'))).toBe(true);
  await api.patch('/auth/me/settings', { ai: { statusMessages: true } });
  // The page keeps the settings it loaded.
  await page.reload();
});

/** A tiny PNG (2×2, green) for code that "draws" a chart without matplotlib (the local runner has none). */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWNgWMUAQhAKABKmAqlqVEvNAAAAAElFTkSuQmCC';

test('code runs after the OK: the card shows the code, the chart and the files come with the answer', async () => {
  await page.goto('/#/ai');
  await expect(page.locator('.ai-msg')).toHaveCount(0);
  await page.locator('.ai-composer input[type=file]').setInputFiles([{ name: 'umsatz.csv', mimeType: 'text/csv', buffer: Buffer.from('monat,summe\nJan,10\nFeb,32\n') }]);
  await expect(page.locator('.ai-composer .ai-attachment')).toContainText('umsatz.csv');
  await record();
  const code = `import csv, base64\nrows = list(csv.DictReader(open("dateien/umsatz.csv")))\nprint("Summe:", sum(int(r["summe"]) for r in rows))\nopen("diagramm.png", "wb").write(base64.b64decode("${PNG}"))`;
  await ask(`ruf run_code <<<${code}>>>`);
  const card = page.getByRole('group', { name: /Freigabe für/ });
  await expect(card).toContainText('Python ausführen');
  await expect(card).toContainText('Möchte Python-Code in der Sandbox ausführen (ohne Netz).');
  await expect(card.locator('.ai-approval-code pre')).toContainText('csv.DictReader(open("dateien/umsatz.csv"))');
  await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer).toContainText('Summe: 42');
  // 2.17.0: pictures of an answer stand in the picture grid.
  await expect(answer.locator('.ai-gen-image img').first()).toBeVisible();
  const states = await recorded();
  expect(states.some((s) => s.startsWith('run|') && s.includes('Führt Code aus')), states.join(' / ')).toBe(true);
  // The step unfolds code and output.
  await answer.locator('.ai-reasoning-toggle').click();
  await answer.locator('.ai-tl-tool', { hasText: 'Python ausführen' }).click();
  await expect(answer.locator('.ai-tl-detail')).toContainText('Ausgabe');
  await expect(answer.locator('.ai-tl-detail > pre')).toHaveText('Summe: 42');
  await expect(answer.locator('.ai-tl-detail .ai-markdown pre')).toContainText('base64.b64decode');
});

test('the tools popover switches code, notes and skills per question', async () => {
  await page.goto('/#/ai');
  await page.reload();
  const chip = page.locator('.ai-mcp > .ai-chip');
  await chip.click();
  const pop = page.getByRole('dialog', { name: 'Werkzeuge für deine Fragen' });
  await expect(pop.locator('[data-tool="code"]')).toContainText('Code ausführen');
  await expect(pop.locator('[data-tool="code"]')).toContainText('Python in der Sandbox, mit Freigabe');
  await expect(pop.getByText('MCP-Server', { exact: true })).toBeVisible();
  await expect(pop.locator('.ai-mcp-row:not(.is-builtin)')).toContainText('Werkzeuge');
  await pop.getByRole('switch', { name: 'Code ausführen' }).uncheck();
  await page.keyboard.press('Escape');
  await askDone('hallo ohne code');
  const names = async () => ((await api.get('/_test/llm/last')).last.tools ?? []).map((t: { function: { name: string } }) => t.function.name);
  expect(await names()).not.toContain('run_code');
  expect(await names()).toContain('mcp_werkzeuge_echo');
  // On again: offered again.
  await chip.click();
  await pop.getByRole('switch', { name: 'Code ausführen' }).check();
  await expect(pop.getByRole('switch', { name: 'Code ausführen' })).toBeChecked();
  await page.keyboard.press('Escape');
  await askDone('hallo mit code');
  expect(await names()).toContain('run_code');
});

test('the notes the model found open from the step', async () => {
  const v = (await api.post('/vaults', { name: 'Werkzeug-Wissen' })).vault.id as string;
  try {
    await api.post(`/vaults/${v}/files`, { path: 'Garten/Tomaten.md', type: 'file', content: '# Tomaten\nIm Mai pflanzen.' });
    await page.goto('/#/ai');
    await page.reload();
    await record();
    await ask('ruf vault_search {"query":"Tomaten"}');
    const answer = page.locator('.ai-msg-assistant').last();
    await expect(answer).toHaveAttribute('data-status', 'done');
    await expect(answer).toContainText('[Werkzeug-Wissen] Garten/Tomaten.md');
    expect(await recorded()).toContainEqual('tool|Durchsucht deine Notizen …');
    await answer.locator('.ai-reasoning-toggle').click();
    const note = answer.locator('.ai-tl-note', { hasText: 'Tomaten' });
    await expect(note).toContainText('Werkzeug-Wissen');
    await note.click();
    await expect(page).toHaveURL(new RegExp(`#/vault/${v}/`));
    await expect(page.locator('.cm-content')).toContainText('Im Mai pflanzen.');
  } finally {
    await api.del(`/vaults/${v}`);
  }
});

test('on a phone: the greeting and the tools popover stay inside the window', async () => {
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await page.goto('/#/ai');
    await page.reload();
    await expect(page.locator('.ai-greeting .greeting-text')).toBeVisible();
    const widths = () => page.evaluate(() => ({ client: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth }));
    // The one-line greeting widened the page (2.13.1): it shrinks its font instead.
    expect((await widths()).scroll).toBeLessThanOrEqual((await widths()).client);
    await page.locator('.ai-mcp > .ai-chip').click();
    const box = (await page.locator('.ai-mcp-pop').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
    await page.keyboard.press('Escape');
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test('"Erlauben" with a choice: in this chat it runs without asking afterwards, the chat settings show it', async () => {
  await page.goto('/#/ai');
  await page.reload();
  await askDone('hallo');
  await ask('ruf mcp_werkzeuge_notiz_schreiben {"pfad":"A.md"}');
  const card = page.getByRole('group', { name: /Freigabe für/ });
  await card.getByRole('button', { name: 'Erlauben für …' }).click();
  await page.locator('.context-menu').getByText('In diesem Chat immer').click();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await askDone('ruf mcp_werkzeuge_notiz_schreiben {"pfad":"B.md"}');
  await expect(page.getByRole('group', { name: /Freigabe für/ })).toHaveCount(0);
  await expect(page.locator('.ai-msg-assistant').last()).toContainText('B.md');
  await page.getByRole('button', { name: 'Chat-Einstellungen' }).click();
  const dialog = page.getByRole('dialog');
  // 2.21: the permissions have their own tab.
  await dialog.getByRole('tab', { name: 'Werkzeuge & Freigaben' }).click();
  await expect(dialog.getByText('In diesem Chat erlaubt')).toBeVisible();
  await expect(dialog).toContainText('notiz_schreiben');
  await page.keyboard.press('Escape');
  expect((await api.get('/ai/tool-grants')).grants).toEqual([]);
});

test('the input of a chat comes back after a reload (thinking off, tools switched)', async () => {
  await page.goto('/#/ai');
  await page.reload();
  await page.locator('.ai-mcp > .ai-chip').click();
  await page.getByRole('dialog', { name: 'Werkzeuge für deine Fragen' }).getByRole('switch', { name: 'Code ausführen' }).uncheck();
  await page.keyboard.press('Escape');
  await askDone('merk dir die schalter');
  const url = page.url();
  // Elsewhere the switch is back to the default …
  await page.goto('/#/ai');
  await page.reload();
  await page.locator('.ai-mcp > .ai-chip').click();
  await expect(page.getByRole('dialog', { name: 'Werkzeuge für deine Fragen' }).getByRole('switch', { name: 'Code ausführen' })).toBeChecked();
  await page.keyboard.press('Escape');
  // … and in the chat as it was sent.
  await page.goto(url);
  await page.reload();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
  await page.locator('.ai-mcp > .ai-chip').click();
  await expect(page.getByRole('dialog', { name: 'Werkzeuge für deine Fragen' }).getByRole('switch', { name: 'Code ausführen' })).not.toBeChecked();
  await page.keyboard.press('Escape');
});

test('files of a chat: named in the answer they open the preview, the dialog lists and deletes them', async () => {
  await page.goto('/#/ai');
  await page.reload();
  // The upload must be done before Enter: while it runs, the input does not send (a race on a busy machine, 2.32).
  const uploaded = page.waitForResponse((r) => r.url().includes('/api/v1/ai/files?name=eingabe.csv'));
  await page.locator('.ai-composer input[type=file]').setInputFiles([{ name: 'eingabe.csv', mimeType: 'text/csv', buffer: Buffer.from('x\n1\n') }]);
  await expect(page.locator('.ai-composer .ai-attachment')).toContainText('eingabe.csv');
  await uploaded;
  await ask('ruf run_code <<<open("bericht.txt","w").write("fertig"); print("bericht.txt geschrieben")>>>');
  await page.getByRole('group', { name: /Freigabe für/ }).getByRole('button', { name: 'Erlauben', exact: true }).click();
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  // The mock answers with the tool's output, which names the file: a link that opens its preview (2.23).
  const link = answer.locator('.ai-markdown a.ai-file-link', { hasText: 'bericht.txt' }).first();
  await expect(link).toBeVisible();
  await link.click();
  const preview = page.getByRole('complementary', { name: 'Vorschau: bericht.txt' });
  await expect(preview.locator('.ai-fp-code')).toContainText('fertig');
  const dl = page.waitForEvent('download');
  await preview.getByRole('button', { name: 'Herunterladen' }).click();
  expect((await dl).suggestedFilename()).toBe('bericht.txt');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await page.locator('.ai-header').getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.locator('.context-menu').getByText('Dateien …').click();
  const dialog = page.getByRole('dialog', { name: 'Dateien in diesem Chat' });
  await expect(dialog.locator('.ai-files-head')).toHaveText(['Hochgeladen', 'Von der KI erstellt', 'Arbeitsordner (für Code)Leeren']);
  await expect(dialog.locator('section').nth(0)).toContainText('eingabe.csv');
  await expect(dialog.locator('section').nth(1)).toContainText('bericht.txt');
  await dialog.getByRole('button', { name: 'bericht.txt aus dem Chat entfernen' }).first().click();
  await page.getByRole('dialog', { name: 'Aus dem Chat entfernen?' }).getByRole('button', { name: 'Entfernen' }).click();
  // The made file left the chat (its section with it; 2.23: it stays under "Dateien"); the working folder keeps its copy.
  await expect(dialog.locator('.ai-files-head')).toHaveText(['Hochgeladen', 'Arbeitsordner (für Code)Leeren']);
  await page.keyboard.press('Escape');
  await expect(answer.locator('.ai-answer-files')).toHaveCount(0);
});

test('the tools of an MCP server in their own dialog (admin)', async () => {
  await page.goto('/#/admin/ki/werkzeuge');
  const card = page.locator('[data-mcp="Werkzeuge"]');
  await card.getByRole('button', { name: 'Werkzeuge', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Werkzeuge von „Werkzeuge“' });
  const row = dialog.locator('[data-tool="fehler"]');
  await expect(row).toBeVisible();
  await row.getByRole('switch').uncheck();
  await expect.poll(async () => (await api.get('/admin/ai/mcp')).servers[0].policy.fehler?.off).toBe(true);
  await dialog.locator('[data-tool="echo"]').getByRole('radio', { name: 'Fragen' }).click();
  await expect.poll(async () => (await api.get('/admin/ai/mcp')).servers[0].policy.echo?.approval).toBe('ask');
  await page.keyboard.press('Escape');
});

test('own rules for a shared MCP server in the settings (user view)', async () => {
  await page.goto('/#/ai');
  await openAppSettings(page);
  // 2.18.1: skills and MCP servers are on the sub-page "Werkzeuge & Skills" of Ask AI.
  await page.locator('.settings-nav').getByRole('button', { name: 'Werkzeuge & Skills' }).click();
  const card = page.locator('.ai-mcp-card', { hasText: 'Werkzeuge' }).first();
  await card.getByRole('button', { name: 'Werkzeuge', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Werkzeuge von „Werkzeuge“' });
  const echo = dialog.locator('[data-tool="echo"]');
  await expect(echo.getByRole('radio', { name: /^Standard \(/ })).toHaveAttribute('aria-checked', 'true');
  await echo.getByRole('radio', { name: 'Fragen', exact: true }).click();
  const server = (await api.get('/admin/ai/mcp')).servers[0];
  await expect.poll(async () => (await api.get(`/ai/mcp/${server.id}/tools`)).tools.find((x: { name: string }) => x.name === 'echo').pref).toEqual({ approval: 'ask' });
  await echo.getByRole('radio', { name: /^Standard \(/ }).click();
  await expect.poll(async () => (await api.get(`/ai/mcp/${server.id}/tools`)).tools.find((x: { name: string }) => x.name === 'echo').pref).toBeUndefined();
  await page.keyboard.press('Escape');
});
