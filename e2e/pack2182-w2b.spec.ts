import zlib from 'node:zlib';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch } from './web-search';

/**
 * 2.18.2 (bugfixes), wave 2 – workspace (package W), AI client (K) and AI server (X):
 * Q-18 files dropped beside the tree/editor, Q-20 browser-safe shortcuts, Q-21 palettes scroll, Q-22/Q-28 the
 * switcher creates in the folder for new notes and checks names, Q-23 recent files first, Q-26/Q-27 back/forward and
 * reopening closed tabs, Q-30 "1 Wort" and the sidebars, Q-16 the panel after its chat was deleted, Q-41 a model
 * chosen right before sending, Q-42 drafts per chat, Q-45/Q-46 drops on the chat and pictures for blind models,
 * Q-44 export/note/edit without the text folded into the steps, Q-47 the chat search, Q-50…Q-52 error, cut-off
 * and tokens/s, Q-54 renaming or archiving keeps a chat's place.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mac = process.platform === 'darwin';
const mod = mac ? 'Meta' : 'Control';
/** The browser defaults of Q-20 (platformHotkeys in apps/web/src/lib/hotkeys.ts). */
const keys = {
  back: mac ? 'Meta+Control+ArrowLeft' : 'Alt+ArrowLeft',
  forward: mac ? 'Meta+Control+ArrowRight' : 'Alt+ArrowRight',
  closeTab: mac ? 'Meta+Control+KeyW' : 'Control+Alt+KeyW',
  restoreTab: mac ? 'Meta+Alt+Shift+KeyT' : 'Control+Alt+Shift+KeyT',
};
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'de-DE' });
  const p = await ctx.newPage();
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

let vault = '';
let conn = '';
let before = new Set<string>();
let defaultModelBefore: string | null = null;
const models: Record<string, string> = {};

const tree = async () => ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path);
const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
const row = (p: Page, path: string) => p.locator(`.tree-item[data-path="${path}"]`);
const tabs = (p: Page) => p.locator('.tabbar [role="tab"]');
const hashPath = (p: Page) => decodeURIComponent(new URL(p.url()).hash);

async function openNote(p: Page, path: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(p.locator('.cm-content')).toBeVisible();
}

/** Drag events with files from the desktop (DataTransfer with File objects) on the first element matching `selector`. */
const dropFiles = (p: Page, selector: string, names: string[], only?: 'enter') =>
  p.evaluate(
    ({ selector, names, only }) => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`missing ${selector}`);
      const dt = new DataTransfer();
      // A 1×1 PNG for pictures, text otherwise.
      const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'), (c) => c.charCodeAt(0));
      for (const n of names) dt.items.add(n.endsWith('.png') ? new File([png], n, { type: 'image/png' }) : new File([`# ${n}\n`], n, { type: n.endsWith('.md') ? 'text/markdown' : 'text/plain' }));
      const fire = (type: string) => {
        const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt });
        el.dispatchEvent(ev);
        return ev.defaultPrevented;
      };
      const enter = fire('dragenter');
      const over = fire('dragover');
      if (only === 'enter') return { enter, over, drop: false };
      return { enter, over, drop: fire('drop') };
    },
    { selector, names, only },
  );

/** Asks in the AI view (or the panel) and waits for the new answer to finish. */
async function askDone(p: Page, text: string, scope = '.ai-main') {
  const answers = p.locator(`${scope} .ai-msg-assistant`);
  const n = await answers.count();
  const input = p.locator(scope).getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill(text);
  await input.press('Enter');
  await expect(answers).toHaveCount(n + 1);
  await expect(answers.last()).toHaveAttribute('data-status', /done|error/);
  return answers.last();
}
const chatIdOf = (p: Page) => new URL(p.url()).hash.split('/').pop()!;

/** A chat with one question, made through the API (the stream ends with the answer). */
async function chatWith(question: string, title?: string) {
  const chat = (await api.post('/ai/chats', title ? { title } : {})).chat as { id: string };
  const res = await page.request.post(`/api/v1/ai/chats/${chat.id}/messages`, { headers: CSRF, data: { parentId: null, content: question } });
  expect(res.ok()).toBe(true);
  await res.body();
  return chat.id;
}

/* ---------------- setup ---------------- */

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post('/vaults', { name: 'Paket 2182 W2B' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: 'Neu', type: 'folder' });
  const notes: Record<string, string> = { 'Start.md': '# Start\n', 'Ziel.md': '# Ziel\n', 'Dritte.md': '# Dritte\n', 'Wort.md': 'Hallo', 'Geheim.md': '# Geheim\n' };
  for (const [path, content] of Object.entries(notes)) await api.post(`/vaults/${vault}/files`, { path, type: 'file', content });
  const s = (await api.get(`/vaults/${vault}/settings`)).settings;
  expect((await api.put(`/vaults/${vault}/settings`, { ...s, files: { ...s.files, newNoteLocation: 'folder', newNoteFolder: 'Neu' } })).status()).toBe(200);
  // The AI mock: three models (mock-vision sees pictures), the web search for Q-44.
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, mode: 'tool' } });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock W2B', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  for (const m of (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[]) {
    await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    models[m.modelId] = m.id;
  }
  const me = await api.get('/auth/me/settings');
  defaultModelBefore = me.settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models['mock-model'], webSearch: false, think: false }, locale: { language: 'auto', timeZone: 'auto' } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  for (const c of ((await api.get('/ai/chats?archived=1')).chats ?? []) as { id: string }[]) before.add(c.id);
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  const all = [...((await api.get('/ai/chats')).chats as { id: string }[]), ...(((await api.get('/ai/chats?archived=1')).chats ?? []) as { id: string }[])];
  for (const c of all) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const f of ((await api.get('/ai/chats')).folders ?? []) as { id: string; name: string }[]) if (f.name === 'Ordner 54') await api.del(`/ai/folders/${f.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore }, locale: { language: 'auto', timeZone: 'auto' } });
  await api.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
  await api.del(`/admin/ai/connections/${conn}`);
});

/* ---------------- package W: workspace ---------------- */

test('Q-18: files dropped on the tab bar, ribbon, status bar or a sidebar header are refused; "Keine Datei geöffnet" uploads, the lock view does not', async () => {
  await page.goto(`/#/vault/${vault}`);
  await expect(page.locator('.welcome[data-drop-upload]')).toBeVisible();
  for (const sel of ['.tabbar', '.ribbon', '.statusbar', '.sidebar-header']) {
    // dragover refused (dropEffect none) and the drop prevented: the browser does not open the file.
    expect(await dropFiles(page, sel, ['daneben.png']), sel).toMatchObject({ over: true, drop: true });
  }
  // Notes go to the folder for new notes, everything else where attachments go (here: the vault root).
  expect((await dropFiles(page, '.welcome[data-drop-upload]', ['abgelegt.png', 'Abgelegt.md'])).drop).toBe(true);
  await expect(page.locator('.toast', { hasText: '2 Dateien hochgeladen' })).toBeVisible();
  await expect.poll(tree).toEqual(expect.arrayContaining(['abgelegt.png', 'Neu/Abgelegt.md']));
  expect((await tree()).filter((p) => p.includes('daneben'))).toEqual([]);
  // The lock view of a protected note looks alike but takes nothing.
  await api.post(`/vaults/${vault}/protections`, { path: 'Geheim.md', password: 'w2b-2182', lockRead: true });
  await page.goto(`/#/vault/${vault}/Geheim.md`);
  await page.reload();
  await expect(page.locator('.locked-view')).toBeVisible();
  expect((await dropFiles(page, '.locked-view', ['gesperrt.png'])).drop).toBe(true);
  await page.waitForTimeout(500);
  expect((await tree()).filter((p) => p.includes('gesperrt'))).toEqual([]);
});

test('Q-23/Q-28/Q-22/Q-21: the switcher lists recent files first (the open one last), refuses bad names in place, creates in the folder for new notes; palettes scroll with ↓', async () => {
  for (const p of ['Dritte.md', 'Start.md', 'Ziel.md', 'Dritte.md']) await openNote(page, p);
  await page.keyboard.press(`${mod}+o`);
  const dialog = page.getByRole('dialog');
  const input = dialog.getByRole('combobox', { name: 'Datei suchen' });
  await expect(input).toBeFocused();
  const options = dialog.getByRole('option');
  await expect(options.first()).toBeVisible();
  const names = await options.allInnerTexts();
  expect(names[0]).toMatch(/^Ziel/);
  expect(names[1]).toMatch(/^Start/);
  expect(names.at(-1)).toMatch(/^Dritte/);
  // Q-28: a name the file system cannot take: a red hint, Enter keeps the switcher open.
  await input.fill('a?b');
  // The hint in the row (a live region repeats it for screen readers).
  await expect(dialog.locator('.palette-problem')).toContainText('Der Name darf keines dieser Zeichen enthalten');
  await input.press('Enter');
  await expect(dialog).toBeVisible();
  // Q-22: "Plan.MD" is a note in the folder for new notes (the extension in any case).
  await input.fill('Plan.MD');
  await input.press('Enter');
  await expect(dialog).toBeHidden();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Neu/Plan.md`);
  expect(await tree()).toContain('Neu/Plan.md');
  expect((await tree()).filter((p) => p.includes('?'))).toEqual([]);
  // Q-21: the palette follows the selection with ↓ (aria-activedescendant names it).
  await page.getByRole('button', { name: 'Befehlspalette' }).first().click();
  const palette = page.getByRole('dialog');
  const box = palette.getByRole('combobox');
  await expect(box).toBeFocused();
  for (let i = 0; i < 25; i++) await box.press('ArrowDown');
  const state = await palette.evaluate((d) => {
    const list = d.querySelector('[role="listbox"]')!.getBoundingClientRect();
    const sel = d.querySelector('[role="option"][aria-selected="true"]')!;
    const r = sel.getBoundingClientRect();
    return { index: [...d.querySelectorAll('[role="option"]')].indexOf(sel), inside: r.top >= list.top - 1 && r.bottom <= list.bottom + 1, active: d.querySelector('[role="combobox"]')!.getAttribute('aria-activedescendant') === sel.id };
  });
  expect(state).toEqual({ index: 25, inside: true, active: true });
  await box.press('Escape');
});

test('Q-26/Q-27/Q-20: back/forward by chevrons, keys and the browser stay in the vault; a closed tab comes back (browser back, shortcut); renamed files are followed', async () => {
  await openNote(page, 'Start.md');
  if (mac) {
    // Q-20: the hints name the browser-safe shortcuts.
    await expect(page.locator('.view-nav').getByRole('button', { name: 'Zurück' })).toHaveAttribute('title', /⌃⌘←/);
  }
  await row(page, 'Ziel.md').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Ziel.md`);
  await row(page, 'Dritte.md').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Dritte.md`);
  const length = await page.evaluate(() => history.length);
  const back = page.locator('.view-nav').getByRole('button', { name: 'Zurück' });
  const forward = page.locator('.view-nav').getByRole('button', { name: 'Vor' });
  await back.click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Ziel.md`);
  await page.keyboard.press(keys.back);
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
  // The browser's own buttons walk the same steps.
  await page.goForward();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Ziel.md`);
  await expect(page.locator('.cm-content')).toContainText('Ziel');
  await page.goBack();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
  await page.keyboard.press(keys.forward);
  await forward.click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Dritte.md`);
  // Walking does not grow the browser history.
  expect(await page.evaluate(() => history.length)).toBe(length);
  await expect(tabs(page)).toHaveCount(1);
  // A renamed file in the history is found under its new name.
  await api.patch(`/vaults/${vault}/files`, { from: 'Ziel.md', to: 'Ziel neu.md' });
  await expect(row(page, 'Ziel neu.md')).toBeVisible();
  await back.click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Ziel neu.md`);
  await forward.click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Dritte.md`);
  // Q-27: a new tab, the old one closed – browser back brings it back.
  await row(page, 'Start.md').click({ modifiers: [mod] });
  await expect(tabs(page)).toHaveCount(2);
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
  await tabs(page).filter({ hasText: 'Dritte' }).getByRole('button', { name: 'Tab schließen' }).click();
  await expect(tabs(page)).toHaveCount(1);
  await page.goBack();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Dritte.md`);
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).filter({ hasText: 'Dritte' })).toHaveAttribute('aria-selected', 'true');
  // The shortcuts close the tab and open it again.
  await page.locator('.cm-content').click();
  await page.keyboard.press(keys.closeTab);
  await expect(tabs(page)).toHaveCount(1);
  await page.keyboard.press(keys.restoreTab);
  await expect(tabs(page)).toHaveCount(2);
  await expect(tabs(page).filter({ hasText: 'Dritte' })).toHaveAttribute('aria-selected', 'true');
});

test('Q-30: "1 Wort", and the sidebars are remembered after reloading', async () => {
  await openNote(page, 'Wort.md');
  await expect(page.locator('.statusbar')).toContainText('1 Wort');
  const toggle = page.locator('.tabbar').getByRole('button', { name: 'Seitenleiste rechts' });
  const panel = page.locator('aside.sidebar.right');
  const was = (await toggle.getAttribute('aria-pressed')) === 'true';
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(!was));
  await page.reload();
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', String(!was));
  if (was) await expect(panel).toBeHidden();
  else await expect(panel).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(was));
});

/* ---------------- package K: AI client ---------------- */

test('Q-16/Q-45: after its chat was deleted in the AI mode the panel opens empty (no jump, no toast); files dropped on the panel are attached', async () => {
  await openNote(page, 'Start.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+j`);
  const panel = page.locator('.ai-vault-panel');
  await expect(panel.getByRole('textbox', { name: 'Nachricht an die KI' })).toBeVisible();
  await askDone(page, 'Panel 2182', '.ai-vault-panel');
  await panel.getByRole('button', { name: 'Im KI-Modus öffnen' }).click();
  await expect.poll(() => page.url()).toMatch(/#\/ai\/[\w-]+$/);
  const id = chatIdOf(page);
  await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
  await page.locator('.context-menu button', { hasText: /^Löschen$/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Löschen', exact: true }).click();
  await expect.poll(async () => (await page.request.get(`/api/v1/ai/chats/${id}`)).status()).toBe(404);
  await expect.poll(() => new URL(page.url()).hash).toBe('#/ai');
  // Back into the vault without reloading (the panel remembers its chat in memory).
  await page.evaluate((h) => (location.hash = h), `#/vault/${vault}/Start.md`);
  await expect(page.locator('.cm-content')).toBeVisible();
  if (!(await panel.isVisible())) {
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+j`);
  }
  await expect(panel.locator('.ai-vault-panel-empty')).toBeVisible();
  await expect(panel.locator('.ai-msg')).toHaveCount(0);
  expect(hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
  await expect(page.locator('.toast', { hasText: 'Chat nicht gefunden' })).toHaveCount(0);
  // Q-45: a file dropped on the panel shows the hint while dragging and lands in its input.
  await dropFiles(page, '.ai-vault-panel', ['panel.txt'], 'enter');
  await expect(panel.locator('.ai-drop-hint')).toBeVisible();
  expect((await dropFiles(page, '.ai-vault-panel', ['panel.txt'])).drop).toBe(true);
  await expect(panel.locator('.ai-attachments')).toContainText('panel.txt');
  await expect(panel.locator('.ai-drop-hint')).toHaveCount(0);
});

test('Q-41/Q-46/Q-42: a model chosen right before sending answers; a picture for a blind model warns; text and attachments stay with their chat', async () => {
  const other = await chatWith('Anderer Chat 42');
  await page.goto('/#/ai');
  const first = await askDone(page, 'Erste Frage 41');
  await expect(first.locator('span[aria-label^="mock-model"]')).toHaveCount(1);
  const id = chatIdOf(page);
  // The PATCH of the model answers late: the question sent at once still goes to the new model (Q-41).
  await page.route('**/api/v1/ai/chats/*', async (r) => {
    if (r.request().method() === 'PATCH') await new Promise((res) => setTimeout(res, 1500));
    await r.continue().catch(() => undefined);
  });
  await page.getByRole('button', { name: /^Modell wählen/ }).click();
  await page.locator('.context-menu button', { hasText: 'mock-reasoner' }).first().click();
  const answer = await askDone(page, 'Zweite Frage 41');
  await expect(answer.locator('span[aria-label^="mock-reasoner"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Modell wählen/ })).toHaveAttribute('aria-label', /^Modell wählen: mock-reasoner( · |$)/);
  // By name: in a shard another spec's mock connection may offer a model of the same name (the menu then lists both).
  await expect
    .poll(async () => {
      const modelId = (await api.get(`/ai/chats/${id}`)).chat.modelId;
      return ((await api.get('/ai/config')).models as { id: string; modelId: string }[]).find((m) => m.id === modelId)?.modelId;
    })
    .toBe('mock-reasoner');
  await page.unroute('**/api/v1/ai/chats/*');
  // Q-45/Q-46: a picture dropped anywhere on the chat lands in the input; mock-reasoner sees no pictures.
  await dropFiles(page, '.ai-thread', ['bild.png'], 'enter');
  await expect(page.locator('.ai-main > .ai-drop-hint')).toBeVisible();
  await dropFiles(page, '.ai-thread', ['bild.png']);
  await expect(page.locator('.ai-main .ai-attachments .ai-attachment[title^="bild.png"]')).toHaveCount(1);
  await expect(page.getByText('mock-reasoner sieht keine Bilder – das Bild wird nicht beachtet.')).toBeVisible();
  // Q-42: the draft (text and attachment) waits while another chat is open.
  const input = page.locator('.ai-main').getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill('Entwurf 42');
  await page.evaluate((h) => (location.hash = h), `#/ai/${other}`);
  await expect(page.locator('.ai-msg-user')).toContainText('Anderer Chat 42');
  await expect(input).toHaveValue('');
  await expect(page.locator('.ai-main .ai-attachments')).toHaveCount(0);
  await page.evaluate((h) => (location.hash = h), `#/ai/${id}`);
  await expect(page.locator('.ai-msg-user').last()).toContainText('Zweite Frage 41');
  await expect(input).toHaveValue('Entwurf 42');
  await expect(page.locator('.ai-main .ai-attachments .ai-attachment[title^="bild.png"]')).toHaveCount(1);
  // "Zu mock-vision wechseln" takes the model that sees it.
  await page.getByRole('button', { name: 'Zu mock-vision wechseln' }).click();
  await expect(page.getByRole('button', { name: /^Modell wählen/ })).toHaveAttribute('aria-label', /^Modell wählen: mock-vision( · |$)/);
  await expect(page.getByText('sieht keine Bilder')).toHaveCount(0);
  // Leave the input empty for the next tests.
  await input.fill('');
  await page.locator('.ai-main .ai-attachments button').first().click();
  await expect(page.locator('.ai-main .ai-attachments')).toHaveCount(0);
});

test('Q-50/Q-51/Q-52: an empty answer only offers "Erneut versuchen"; a cut-off answer goes on ("Continue" in English); tokens/s with a decimal comma', async () => {
  await page.goto('/#/ai');
  const mute = await askDone(page, 'Bitte stumm');
  await expect(mute.getByRole('button', { name: 'Erneut versuchen' })).toBeVisible();
  for (const name of ['Nachricht kopieren', 'Vorlesen', 'Antwort bearbeiten', 'Antwort neu erzeugen']) await expect(mute.getByRole('button', { name })).toHaveCount(0);
  await expect(mute.locator('time.ai-msg-time')).toHaveCount(1);
  await expect(mute.locator('span[aria-label^="mock-model"]')).toHaveCount(1);
  const cut = await askDone(page, 'Lange Antwort abgeschnitten');
  await expect(cut.locator('.ai-truncated')).toContainText('Token-Grenze');
  await expect(cut.locator('.ai-truncated').getByRole('button', { name: 'Weitermachen' })).toBeVisible();
  // A decimal comma, never a point (a whole number when the timing gives exactly 10 tokens/s).
  await expect(cut.locator('span[aria-label^="mock-model"]')).toHaveAttribute('aria-label', /\d+(,\d)? Tokens\/s/);
  await expect(cut.locator('span[aria-label^="mock-model"]')).not.toHaveAttribute('aria-label', /\d\.\d+ Tokens\/s/);
  await api.patch('/auth/me/settings', { locale: { language: 'en', timeZone: 'auto' } });
  await page.reload();
  await expect(page.locator('.ai-msg-assistant').last().locator('.ai-truncated').getByRole('button', { name: 'Continue' })).toBeVisible();
  await expect(page.locator('.ai-msg-assistant').last().locator('span[aria-label^="mock-model"]')).toHaveAttribute('aria-label', /\d+(\.\d)? tokens\/s/);
  // A point, never a comma (a whole number when the timing gives exactly 10 tokens/s, see above).
  await expect(page.locator('.ai-msg-assistant').last().locator('span[aria-label^="mock-model"]')).not.toHaveAttribute('aria-label', /\d,\d+ tokens\/s/);
  await api.patch('/auth/me/settings', { locale: { language: 'auto', timeZone: 'auto' } });
  await page.reload();
  // Counted once the chat is shown again (right after reloading the list is still empty).
  await expect(page.locator('.ai-msg-assistant').last().locator('.ai-truncated').getByRole('button', { name: 'Weitermachen' })).toBeVisible();
  const users = page.locator('.ai-msg-user');
  const n = await users.count();
  await page.locator('.ai-msg-assistant').last().locator('.ai-truncated').getByRole('button', { name: 'Weitermachen' }).click();
  await expect(users).toHaveCount(n + 1);
  await expect(users.last()).toContainText('Mach weiter');
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
});

/* ---------------- package X: AI server ---------------- */

let toolChat = '';

test('Q-44: export and "Als Notiz speichern" leave out the text folded into the steps and list the sources; editing starts from the shown text, the steps stay', async () => {
  await page.goto('/#/ai');
  await setWebSearch(page, true);
  const answer = await askDone(page, 'Bitte mit werkzeug zwischentext');
  await expect(answer.locator(':scope > .ai-markdown')).toContainText('Antwort mit Werkzeug');
  toolChat = chatIdOf(page);
  await setWebSearch(page, false);
  const md = await (await page.request.get(`/api/v1/ai/chats/${toolChat}/export?you=Du&assistant=Assistent&locale=de-DE&tz=UTC`)).text();
  expect(md).not.toContain('Ich schaue kurz nach');
  expect(md).toContain('Antwort mit Werkzeug: Bitte mit werkzeug zwischentext [1][2]');
  expect(md).toContain('- \\[1\\] Erste Quelle – https://example.com/eins');
  expect(md).toContain('- \\[2\\] Zweite Quelle – https://example.org/zwei');
  // "Als Notiz speichern" writes the same Markdown into a vault.
  await page.getByRole('button', { name: 'Weitere Aktionen', exact: true }).click();
  await page.locator('.context-menu button', { hasText: 'Als Notiz speichern' }).click();
  const dialog = page.getByRole('dialog', { name: 'Als Notiz speichern' });
  await dialog.locator('#ai-note-vault').selectOption(vault);
  await dialog.locator('#ai-note-path').fill('KI/Werkzeug 44');
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/KI/Werkzeug 44.md`);
  const note = await read('KI/Werkzeug 44.md');
  expect(note).not.toContain('Ich schaue kurz nach');
  expect(note).toContain('\\[1\\] Erste Quelle – https://example.com/eins');
  // Editing the answer starts from what it shows; the search and the thoughts stay.
  await page.goto(`/#/ai/${toolChat}`);
  const shown = page.locator('.ai-msg-assistant').last();
  await expect(shown).toHaveAttribute('data-status', 'done');
  await shown.getByRole('button', { name: 'Antwort bearbeiten' }).click();
  const box = shown.locator('textarea');
  await expect(box).toHaveValue('Antwort mit Werkzeug: Bitte mit werkzeug zwischentext [1][2]');
  await box.fill('Antwort mit Werkzeug: Bitte mit werkzeug zwischentext [1][2] (bearbeitet)');
  await shown.getByRole('button', { name: 'Speichern' }).click();
  await expect(shown.locator(':scope > .ai-markdown')).toContainText('(bearbeitet)');
  await expect(shown.locator('.ai-reasoning')).toBeVisible();
  await page.reload();
  await shown.locator('.ai-reasoning-toggle').click();
  await expect(shown.locator('.ai-tl-step.is-search')).toContainText('Gesucht nach „mock suche“');
  await expect(shown.locator(':scope > .ai-markdown')).toContainText('(bearbeitet)');
});

test('Q-47: the sidebar search shows the passage marked, "Suche …" while searching, jumps to the message; the archive and Spotlight find chats too', async () => {
  await page.goto('/#/ai');
  await page.route('**/api/v1/ai/search*', async (r) => {
    await new Promise((res) => setTimeout(res, 700));
    await r.continue();
  });
  const search = page.getByRole('searchbox', { name: 'Chats durchsuchen' });
  await search.fill('zwischentext');
  await expect(page.locator('.ai-search-status')).toHaveText('Suche …');
  const hit = page.locator(`.ai-search-hit[data-chat="${toolChat}"]`);
  await expect(hit.locator('mark').first()).toHaveText('zwischentext');
  await page.unroute('**/api/v1/ai/search*');
  // The "…" menu of a hit is the chat's menu.
  await hit.getByRole('button', { name: /^Aktionen für/ }).click();
  await expect(page.locator('.context-menu button', { hasText: 'Umbenennen' })).toBeVisible();
  await page.keyboard.press('Escape');
  await hit.click();
  await expect.poll(() => chatIdOf(page)).toBe(toolChat);
  await expect(page.locator('[data-message][data-jump]')).toHaveCount(1);
  // The archive: hits of archived chats only there.
  const archivedChat = await chatWith('Archivierte Frage 47', 'Archiv 47');
  await api.patch(`/ai/chats/${archivedChat}`, { archived: true });
  await search.fill('Archivierte Frage 47');
  await expect(page.locator('.ai-search-results')).toContainText('Keine Treffer');
  await page.locator('.ai-sidebar-nav').getByText('Archiv', { exact: true }).click();
  await expect(page.locator('.ai-search-results .ai-group-label')).toHaveText('Treffer im Archiv');
  await page.locator(`.ai-search-hit[data-chat="${archivedChat}"]`).click();
  await expect.poll(() => chatIdOf(page)).toBe(archivedChat);
  await expect(page.locator('[data-message][data-jump]')).toHaveCount(1);
  await api.patch(`/ai/chats/${archivedChat}`, { archived: false });
  // Spotlight on the start page: a chat hit opens the chat at its message.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.keyboard.press(`${mod}+Shift+K`);
  await page.locator('.spotlight input').fill('Archivierte Frage 47');
  await page.locator('.spotlight .search-hit', { hasText: 'Archivierte Frage 47' }).first().click();
  await expect.poll(() => page.url()).toContain(`#/ai/${archivedChat}`);
  await expect(page.locator('[data-message][data-jump]')).toHaveCount(1);
});

test('Q-54: renaming, moving, archiving or another model keep a chat in its place and its "Letzte Nachricht"', async () => {
  const old = await chatWith('Ältere Frage 54', 'Älter 54');
  await page.waitForTimeout(1100);
  const newer = await chatWith('Neuere Frage 54', 'Neuer 54');
  const stamp = async () => ((await api.get('/ai/chats')).chats as { id: string; updatedAt: string }[]).find((c) => c.id === old)!.updatedAt;
  const at = await stamp();
  const folder = (await api.post('/ai/folders', { name: 'Ordner 54' })).folder.id;
  await api.patch(`/ai/chats/${old}`, { title: 'Älter 54 umbenannt' });
  await api.patch(`/ai/chats/${old}`, { folderId: folder });
  await api.patch(`/ai/chats/${old}`, { folderId: null });
  await api.patch(`/ai/chats/${old}`, { archived: true });
  await api.patch(`/ai/chats/${old}`, { archived: false });
  await api.patch(`/ai/chats/${old}`, { modelId: models['mock-vision'] });
  expect(await stamp()).toBe(at);
  await page.goto('/#/ai');
  await page.reload();
  const titles = page.locator('.ai-chat-list .ai-chat-title');
  await expect(titles.filter({ hasText: 'Älter 54 umbenannt' })).toBeVisible();
  const order = await titles.allInnerTexts();
  expect(order.indexOf('Neuer 54')).toBeLessThan(order.indexOf('Älter 54 umbenannt'));
  await expect(titles.filter({ hasText: 'Älter 54 umbenannt' })).toHaveAttribute('title', /Letzte Nachricht: /);
  // Renaming in the sidebar keeps it as well.
  await page.locator('.ai-chat-item', { hasText: 'Älter 54 umbenannt' }).getByRole('button', { name: /^Aktionen für/ }).click();
  await page.locator('.context-menu button', { hasText: 'Umbenennen' }).click();
  const name = page.getByRole('dialog').getByRole('textbox');
  await name.fill('Älter 54 zweimal');
  await name.press('Enter');
  await expect(titles.filter({ hasText: 'Älter 54 zweimal' })).toBeVisible();
  const after = await titles.allInnerTexts();
  expect(after.indexOf('Neuer 54')).toBeLessThan(after.indexOf('Älter 54 zweimal'));
  expect(await stamp()).toBe(at);
  expect(newer).toBeTruthy();
});

/* ---------------- wave 2, round 2: Q-58…Q-62 ---------------- */

/** Opens the vault's AI panel (Mod+J) unless it is open already. */
async function openPanel(p: Page) {
  const panel = p.locator('.ai-vault-panel');
  if (!(await panel.isVisible())) {
    await p.locator('.cm-content').click();
    await p.keyboard.press(`${mod}+j`);
  }
  await expect(panel.getByRole('textbox', { name: 'Nachricht an die KI' })).toBeVisible();
  return panel;
}
/** The newest chat of the user (the one just asked in). */
const newestChat = async () => ((await api.get('/ai/chats')).chats as { id: string }[])[0].id;

test('Q-59: a file renamed while in the history: the chevron goes back to its new name without a new browser entry; browser back/forward match the view', async () => {
  for (const path of ['Alpha 59.md', 'Beta 59.md']) await api.post(`/vaults/${vault}/files`, { path, type: 'file', content: `# ${path.slice(0, -3)}\n` });
  await openNote(page, 'Start.md');
  await expect(row(page, 'Alpha 59.md')).toBeVisible();
  await row(page, 'Alpha 59.md').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Alpha 59.md`);
  await row(page, 'Beta 59.md').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Beta 59.md`);
  const length = await page.evaluate(() => history.length);
  await api.patch(`/vaults/${vault}/files`, { from: 'Alpha 59.md', to: 'Alpha 59 neu.md' });
  await expect(row(page, 'Alpha 59 neu.md')).toBeVisible();
  await page.locator('.view-nav').getByRole('button', { name: 'Zurück' }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Alpha 59 neu.md`);
  await expect(page.locator('.cm-content')).toContainText('Alpha 59');
  await expect(tabs(page).filter({ hasText: 'Alpha 59 neu' })).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => history.length)).toBe(length);
  // The browser's buttons: no dead address, the view follows.
  await page.goBack();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
  await expect(page.locator('.cm-content')).toContainText('Start');
  await page.goForward();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Alpha 59 neu.md`);
  await expect(tabs(page).filter({ hasText: 'Alpha 59 neu' })).toHaveAttribute('aria-selected', 'true');
  await page.goForward();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Beta 59.md`);
  await expect(page.locator('.cm-content')).toContainText('Beta 59');
  expect(await page.evaluate(() => history.length)).toBe(length);
});

test('Q-60: the switcher names the reason under the new name and points the field at it (also at 375 px); the vision warning keeps ⚠ beside its text', async () => {
  await openNote(page, 'Start.md');
  const check = async () => {
    await page.locator('.cm-content').click();
    await page.keyboard.press(`${mod}+o`);
    const dialog = page.getByRole('dialog');
    const input = dialog.getByRole('combobox', { name: 'Datei suchen' });
    await input.fill('a?b');
    const hint = dialog.locator('.palette-problem');
    await expect(hint).toContainText('Der Name darf keines dieser Zeichen enthalten');
    await expect(input).toHaveAttribute('aria-describedby', (await hint.getAttribute('id'))!);
    await expect(input).not.toHaveAttribute('aria-invalid', /.*/);
    // Under the name, in line with it (measured again until the dialog has settled: it was off by 2.04 px in about one of three runs).
    await expect(async () => {
      const name = (await dialog.locator('.palette-create-name').boundingBox())!;
      const box = (await hint.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(name.y + name.height - 1);
      expect(Math.abs(box.x - name.x)).toBeLessThan(2);
    }).toPass({ timeout: 3000 });
    // A valid name: no hint, the field describes nothing.
    await input.fill('Gut 60');
    await expect(hint).toHaveCount(0);
    await expect(input).not.toHaveAttribute('aria-describedby', /.*/);
    await input.press('Escape');
    await expect(dialog).toBeHidden();
  };
  await check();
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await page.reload();
    await expect(page.locator('.cm-content')).toBeVisible();
    await check();
    // The vision warning at 375 px: the sign stays beside the first line of its text.
    await page.goto('/#/ai');
    const input = page.locator('.ai-main').getByRole('textbox', { name: 'Nachricht an die KI' });
    await expect(input).toBeVisible();
    await page.getByRole('button', { name: /^Modell wählen/ }).first().click();
    await page.locator('.context-menu button', { hasText: 'mock-reasoner' }).first().click();
    await dropFiles(page, '.ai-main textarea', ['bild60.png']);
    const text = page.locator('.ai-vision-text');
    await expect(text).toContainText('mock-reasoner sieht keine Bilder');
    const sign = (await text.locator('svg').boundingBox())!;
    const words = (await text.locator('span').boundingBox())!;
    expect(sign.x + sign.width).toBeLessThanOrEqual(words.x);
    expect(Math.abs(sign.y - words.y)).toBeLessThan(6);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.locator('.ai-main .ai-attachments button').first().click();
    await expect(page.locator('.ai-main .ai-attachments')).toHaveCount(0);
  } finally {
    await page.setViewportSize({ width: 1400, height: 1000 });
  }
});

test('Q-60: after reloading while a tool waits for approval, the sidebar shows the title made afterwards', async () => {
  const base = new URL('/api/v1/_test', page.url()).href;
  const mcp = (await api.post('/admin/ai/mcp', { name: 'Werkzeuge', transport: 'http', url: `${base}/mcp`, defaultOn: true })).server.id as string;
  try {
    await page.goto('/#/ai');
    await page.reload();
    const input = page.locator('.ai-main').getByRole('textbox', { name: 'Nachricht an die KI' });
    await input.fill('ruf mcp_werkzeuge_notiz_schreiben {"pfad":"Inbox/Q60.md"}');
    await input.press('Enter');
    const card = page.getByRole('group', { name: /Freigabe für/ });
    await expect(card).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/#\/ai\/[\w-]+$/);
    const id = chatIdOf(page);
    await page.reload();
    await expect(card).toBeVisible();
    const title = page.locator(`.ai-chat-item[data-chat="${id}"] .ai-chat-title`);
    await expect(title).toHaveText('Neuer Chat');
    await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
    await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done');
    await expect.poll(async () => (await api.get(`/ai/chats/${id}`)).chat.title).toBe('Mock Titel');
    await expect(title).toHaveText('Mock Titel');
  } finally {
    await api.del(`/admin/ai/mcp/${mcp}`);
  }
});

test('Q-62: one note, one attachment: singular in the vault statistics (German and English), the graph and the import toast', async () => {
  const one = (await api.post('/vaults', { name: 'Paket 2182 W2B Eins' })).vault.id as string;
  const imported: string[] = [];
  try {
    for (const e of (await api.get(`/vaults/${one}/tree`)).entries as { path: string; type: string }[]) if (e.type !== 'folder') await api.del(`/vaults/${one}/files?path=${encodeURIComponent(e.path)}`);
    await api.post(`/vaults/${one}/files`, { path: 'Eins.md', type: 'file', content: 'a' });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
    await page.request.put(`/api/v1/vaults/${one}/raw?path=bild.png`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: png });
    expect((await api.get(`/vaults/${one}/stats`)).stats).toMatchObject({ notes: 1, words: 1, chars: 1, attachments: 1 });
    // One note, nothing else: "1 Notiz" after importing it (Q-99: the note is no "other file").
    const zip = storedZip({ 'Einzeln/Notiz.md': '# Notiz\n' });
    for (const [lang, stats, graph, toastText, newVault, importLabel] of [
      ['de', '1 Notiz 1 Wort 1 Zeichen ≈ 1 Minute Lesezeit 1 Anhang', /^1 Notiz · 0 Verbindungen$/, '„Einzeln“ importiert: 1 Notiz', 'Neuer Vault', 'Importieren'],
      ['en', '1 Note 1 Word 1 Character ≈ 1 Minute reading time 1 Attachment', /^1 note · 0 links$/, '“Einzeln” imported: 1 note', 'New vault', 'Import'],
    ] as const) {
      await api.patch('/auth/me/settings', { locale: { language: lang === 'de' ? 'auto' : 'en', timeZone: 'auto' } });
      await page.goto(`/#/vault/${one}/Eins.md`);
      await page.reload();
      await expect(page.locator('.cm-content')).toBeVisible();
      if (!(await page.locator('aside.sidebar.right').isVisible())) await page.locator('.tabbar').getByRole('button', { name: lang === 'de' ? 'Seitenleiste rechts' : 'Right sidebar' }).click();
      const grid = page.locator('.vault-stats-grid');
      await expect(grid.locator('[data-stat="attachments"]')).toHaveText('1');
      await expect.poll(async () => (await grid.innerText()).replace(/\s+/g, ' ').trim()).toBe(stats);
      await page.locator('.ribbon').getByRole('button', { name: lang === 'de' ? 'Graph-Ansicht' : 'Graph view' }).first().click();
      // 2.20: the graph view is a tab; its counts bottom right.
      await expect(page.locator('.gv-count')).toHaveText(graph);
      await page.goto('/');
      await page.getByRole('button', { name: newVault }).first().click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('radio', { name: importLabel }).or(dialog.getByRole('button', { name: importLabel, exact: true })).first().click();
      await dialog.locator('input[type="file"]').setInputFiles({ name: 'einzeln.zip', mimeType: 'application/zip', buffer: zip });
      await dialog.locator('.modal-footer .btn.primary').click();
      await expect(page.locator('.toast', { hasText: toastText })).toBeVisible();
      for (const v of (await api.get('/vaults')).vaults as { id: string; name: string }[]) if (v.name === 'Einzeln' && !imported.includes(v.id)) imported.push(v.id);
    }
  } finally {
    await api.patch('/auth/me/settings', { locale: { language: 'auto', timeZone: 'auto' } });
    for (const v of [one, ...imported]) await api.del(`/vaults/${v}`);
    // The English interface stays in memory until the page loads again.
    await page.goto('/');
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  }
});

/** A zip archive with stored (uncompressed) entries. */
function storedZip(files: Record<string, string>): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const fname = Buffer.from(name);
    const crc = zlib.crc32(data) >>> 0;
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt32LE(crc, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(fname.length, 26);
    local.push(head, fname, data);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0);
    dir.writeUInt16LE(20, 4);
    dir.writeUInt16LE(20, 6);
    dir.writeUInt16LE(0x0800, 8);
    dir.writeUInt32LE(crc, 16);
    dir.writeUInt32LE(data.length, 20);
    dir.writeUInt32LE(data.length, 24);
    dir.writeUInt16LE(fname.length, 28);
    dir.writeUInt32LE(offset, 42);
    central.push(dir, fname);
    offset += 30 + fname.length + data.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, ...central, end]);
}

test('Q-58: a panel chat deleted elsewhere: Mod+J opens empty; sending there says so once and keeps the question; the AI mode starts anew; a missing skill keeps the chat', async () => {
  // Q-58 is about a delete the live channel (2.25, D1) did not bring (stream down, a buffering proxy): blocked here,
  // else the view would empty itself before sending (that case: Q-97 in pack2182-w3b, Q-124 in pack2182-w4b).
  const liveUrl = /\/api\/v1\/ai\/events/;
  await page.route(liveUrl, (r) => r.abort());
  try {
    await openNote(page, 'Start.md');
    await page.reload();
    await expect(page.locator('.cm-content')).toBeVisible();
    let panel = await openPanel(page);
    // No leftovers in the input (the attachment of Q-45).
    while (await panel.locator('.ai-attachments button').count()) await panel.locator('.ai-attachments button').first().click();
    // (1) Closed, deleted, opened again: empty, no message.
    await askDone(page, 'Panel 58 eins', '.ai-vault-panel');
    const first = await newestChat();
    await panel.getByRole('button', { name: 'KI-Panel schließen' }).click();
    await expect(panel).toBeHidden();
    expect((await api.del(`/ai/chats/${first}`)).ok()).toBe(true);
    panel = await openPanel(page);
    await expect(panel.locator('.ai-vault-panel-empty')).toBeVisible();
    await expect(panel.locator('.ai-msg')).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'Chat nicht gefunden' })).toHaveCount(0);
    // (2) Deleted while open: sending says so once, the panel starts empty with the question in its input.
    await askDone(page, 'Panel 58 zwei', '.ai-vault-panel');
    const second = await newestChat();
    expect((await api.del(`/ai/chats/${second}`)).ok()).toBe(true);
    const input = panel.getByRole('textbox', { name: 'Nachricht an die KI' });
    await input.fill('Folgefrage 58');
    await input.press('Enter');
    const gone = page.locator('.toast', { hasText: 'Chat nicht gefunden' });
    await expect(gone).toHaveCount(1);
    await expect(panel.locator('.ai-vault-panel-empty')).toBeVisible();
    await expect(input).toHaveValue('Folgefrage 58');
    await gone.click();
    await expect(gone).toHaveCount(0);
    // Sending again starts a new chat.
    await input.press('Enter');
    await expect(panel.locator('.ai-msg-assistant')).toHaveCount(1);
    await expect(panel.locator('.ai-msg-assistant')).toHaveAttribute('data-status', 'done');
    await expect(panel.locator('.ai-msg-user')).toContainText('Folgefrage 58');
    expect(await newestChat()).not.toBe(second);
    expect(hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
    // (3) The AI mode: the chat leaves the list, a new chat with the question in its input.
    await page.goto('/#/ai');
    await askDone(page, 'KI-Modus 58');
    const third = chatIdOf(page);
    expect((await api.del(`/ai/chats/${third}`)).ok()).toBe(true);
    const main = page.locator('.ai-main').getByRole('textbox', { name: 'Nachricht an die KI' });
    await main.fill('Nach dem Löschen 58');
    await main.press('Enter');
    await expect(gone).toHaveCount(1);
    await expect.poll(() => new URL(page.url()).hash).toBe('#/ai');
    await expect(page.locator(`.ai-chat-item[data-chat="${third}"]`)).toHaveCount(0);
    await expect(page.locator('.ai-main .ai-msg')).toHaveCount(0);
    await expect(main).toHaveValue('Nach dem Löschen 58');
    await gone.click();
    await main.fill('');
    // (4) A 404 of something else (a skill deleted meanwhile): the chat stays, the question and the skill too.
    const skill = (await api.post('/ai/skills', { name: 'w2b-58', description: 'Q-58', body: 'Antworte kurz.' })).skill.id as string;
    const kept = await chatWith('Mit Skill 58');
    await page.goto(`/#/ai/${kept}`);
    await page.reload();
    await expect(page.locator('.ai-msg-user')).toContainText('Mit Skill 58');
    await main.fill('/w2b-58');
    await expect(page.locator('.ai-slash')).toBeVisible();
    await main.press('Enter');
    await expect(page.locator('.ai-command .ai-skill-chip')).toHaveText('w2b-58');
    await main.fill('Skill weg 58');
    expect((await api.del(`/ai/skills/${skill}`)).ok()).toBe(true);
    await main.press('Enter');
    await expect(page.locator('.toast', { hasText: 'Skill nicht gefunden' })).toBeVisible();
    await expect(gone).toHaveCount(0);
    expect(chatIdOf(page)).toBe(kept);
    await expect(page.locator(`.ai-chat-item[data-chat="${kept}"]`)).toHaveCount(1);
    await expect(main).toHaveValue('Skill weg 58');
    await expect(page.locator('.ai-command .ai-skill-chip')).toHaveText('w2b-58');
    expect((await page.request.get(`/api/v1/ai/chats/${kept}`)).status()).toBe(200);
    await main.fill('');
    await main.press('Backspace');
    await expect(page.locator('.ai-command')).toHaveCount(0);
  } finally {
    await page.unroute(liveUrl);
  }
});

test('Q-59 b: a note opened by its address and renamed afterwards: the chevron back shows it under its new name', async () => {
  // The entry of a note opened by address (link, bookmark, another view) has no file id: found by the tab's history.
  for (const path of ['Gamma 59.md', 'Delta 59.md']) await api.post(`/vaults/${vault}/files`, { path, type: 'file', content: `# ${path.slice(0, -3)}\n` });
  await openNote(page, 'Start.md');
  await openNote(page, 'Gamma 59.md');
  await row(page, 'Delta 59.md').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Delta 59.md`);
  await api.patch(`/vaults/${vault}/files`, { from: 'Gamma 59.md', to: 'Gamma 59 neu.md' });
  await expect(row(page, 'Gamma 59 neu.md')).toBeVisible();
  await page.locator('.view-nav').getByRole('button', { name: 'Zurück' }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Gamma 59 neu.md`);
  await expect(tabs(page).filter({ hasText: 'Gamma 59 neu' })).toHaveAttribute('aria-selected', 'true');
  await page.goBack();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Start.md`);
  await page.goForward();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Gamma 59 neu.md`);
});
