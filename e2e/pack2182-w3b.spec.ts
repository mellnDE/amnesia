import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.2 (bugfixes), wave 3 – tester B (quality of life and the additions): Q-72 pictures in a large view and their
 * menu, Q-73 backlinks with their places, Q-74 the vault search remembers and knows operators, Q-75 changes in the
 * version history, Q-76 an answer into the note, Q-77 tab titles, Q-78 words of the selection, Q-79 editor commands,
 * Q-80 previous/next daily note, Q-81 "Link kopieren", Q-82 the context window hint, Q-96 back after renaming a note
 * opened by its address, Q-97 earlier panel chats, Q-101/Q-102 the link scanner (brackets in targets, a picture in a link).
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mac = process.platform === 'darwin';
const mod = mac ? 'Meta' : 'Control';
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 }, locale: 'de-DE' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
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

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const upload = (path: string) =>
  page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(path)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(PNG_B64, 'base64') });
const note = (path: string, content: string) => api.post(`/vaults/${vault}/files`, { path, type: 'file', content });
const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
const tree = async () => ((await api.get(`/vaults/${vault}/tree`)).entries as { path: string }[]).map((e) => e.path);
const row = (p: Page, path: string) => p.locator(`.tree-item[data-path="${path}"]`);
const tabs = (p: Page) => p.locator('.tabbar [role="tab"]');
const hashPath = (p: Page) => decodeURIComponent(new URL(p.url()).hash);
const menu = (p: Page) => p.locator('.context-menu');
/** A menu entry by its label (a submenu entry ends with "›"). */
const menuItem = (p: Page, name: string) => menu(p).getByRole('menuitem', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*›?$`) });
const clipboard = (p: Page) => p.evaluate(() => navigator.clipboard.readText());
/** The text of the open editor (the CodeMirror document). */
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    return (el.cmTile ?? el.cmView).view.state.doc.toString() as string;
  });

async function openNote(p: Page, path: string) {
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(p.locator('.cm-content')).toBeVisible();
}
async function expand(p: Page, folder: string) {
  await expect(row(p, folder)).toBeVisible();
  if ((await row(p, folder).getAttribute('aria-expanded')) !== 'true') await row(p, folder).click();
  await expect(row(p, folder)).toHaveAttribute('aria-expanded', 'true');
}
async function rightPanel(p: Page) {
  const toggle = p.locator('.tabbar').getByRole('button', { name: 'Seitenleiste rechts' });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
  await expect(p.locator('aside.sidebar.right')).toBeVisible();
}
async function palette(p: Page, command: string) {
  // Focus without moving the cursor.
  await p.locator('.cm-content').focus();
  await p.keyboard.press(`${mod}+p`);
  await p.locator('.palette input').fill(command);
  await expect(p.locator('.palette-item').first()).toContainText(command);
  await p.keyboard.press('Enter');
}
/** Asks in the AI view (or the panel) and waits for the new answer to finish. */
async function askDone(p: Page, text: string, scope = '.ai-main') {
  const answers = p.locator(`${scope} .ai-msg-assistant`);
  const n = await answers.count();
  const input = p.locator(scope).getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill(text);
  await input.press('Enter');
  await expect(answers).toHaveCount(n + 1);
  // Q-82 echoes 500 words (a 32 KB stream): under the load of the parallel run it took 10.5 s on the server (2.25.1).
  await expect(answers.last()).toHaveAttribute('data-status', /done|error/, { timeout: 30_000 });
  return answers.last();
}

/* ---------------- setup ---------------- */

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  vault = (await api.post('/vaults', { name: 'Paket 2182 W3B' })).vault.id;
  for (const f of ['Anhänge', 'Ordner', 'archiv', 'Journal', 'L', 'L/Unter', 'N']) await api.post(`/vaults/${vault}/files`, { path: f, type: 'folder' });
  for (const pic of ['Anhänge/rot.png', 'Anhänge/gruen.png', 'Anhänge/blau.png', 'L/bild.png', 'L/Bild (1).png']) expect((await upload(pic)).status()).toBe(200);
  const notes: Record<string, string> = {
    'Bilder.md': '# Bilder\n\nErstes:\n\n![[rot.png]]\n\nZweites:\n\n![[gruen.png]]\n\nDrittes:\n\n![[blau.png]]\n',
    'Ziel.md': '# Ziel\n\n## Abschnitt Eins\n\nText.\n\n```\n# kein Titel\n```\n',
    'Quelle1.md': '# Quelle1\n\nHier steht ein Verweis auf [[Ziel]] mitten im Satz.\n\nUnd noch einmal [[Ziel|das Ziel]] weiter unten.\n',
    'Quelle2.md': '# Quelle2\n\nNur ein Link: [[Ziel]]\n',
    'Ordner/Apfel.md': '# Apfel\n\napfel und birne\n',
    'archiv/Apfel alt.md': '# Apfel alt\n\nnur apfel\n',
    'Viele.md': '# Viele\n\n' + Array.from({ length: 8 }, (_, i) => `Zeile ${i + 1} mit apfel drin.\n`).join('\n'),
    'Woerter.md': 'eins zwei drei vier fünf sechs sieben acht neun zehn\n',
    'Versionen.md': '# Versionen\n\nErste Fassung.\nZeile B bleibt.\n',
    'Panel.md': 'Erste Zeile\nZweite Zeile\n',
  };
  for (const [path, content] of Object.entries(notes)) await note(path, content);
  // The AI mock (as in pack2182-w2b): one model is enough.
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock W3B', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  for (const m of (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[]) {
    await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    models[m.modelId] = m.id;
  }
  const me = await api.get('/auth/me/settings');
  defaultModelBefore = me.settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models['mock-model'], webSearch: false, think: false } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  for (const c of ((await api.get('/ai/chats?archived=1')).chats ?? []) as { id: string }[]) before.add(c.id);
  // The app read the AI settings when it started: once more with the AI on.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  const all = [...((await api.get('/ai/chats')).chats as { id: string }[]), ...(((await api.get('/ai/chats?archived=1')).chats ?? []) as { id: string }[])];
  for (const c of all) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore } });
  await api.del(`/admin/ai/connections/${conn}`);
});

/* ---------------- Q-72 pictures ---------------- */

test('Q-72: pictures open in a large view (reading view click/Enter, Mod+click and double click in the editor) with ←/→, Escape and their own menu', async () => {
  await openNote(page, 'Bilder.md');
  const view = page.getByRole('dialog', { name: 'Großansicht' });
  const shown = () => view.locator('img').getAttribute('alt');
  // Live Preview: a plain click places the cursor, Mod+click and a double click open the large view.
  const lp = page.locator('img.cm-embed-image');
  await expect(lp).toHaveCount(3);
  await lp.nth(0).click();
  await expect(view).toHaveCount(0);
  await lp.nth(1).click({ modifiers: [mac ? 'Meta' : 'Control'] });
  await expect(view).toBeVisible();
  expect(await shown()).toBe('gruen.png');
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await lp.nth(2).dblclick();
  expect(await shown()).toBe('blau.png');
  await page.keyboard.press('Escape');
  // The picture's menu in the editor.
  await lp.nth(0).click({ button: 'right' });
  for (const name of ['Großansicht', 'In neuem Tab öffnen', 'Im Dateibaum zeigen', 'Bild kopieren', 'Link kopieren', 'Herunterladen']) await expect(menuItem(page, name)).toBeVisible();
  await page.keyboard.press('Escape');
  // Reading view: click, the note's other pictures behind ←/→ (round), Escape gives the focus back.
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  const pics = page.locator('.reading-view img.embed-image');
  await expect(pics).toHaveCount(3);
  await expect(pics.first()).toHaveAttribute('tabindex', '0');
  await pics.nth(0).click();
  expect(await shown()).toBe('rot.png');
  await page.keyboard.press('ArrowRight');
  expect(await shown()).toBe('gruen.png');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  expect(await shown()).toBe('blau.png');
  // Tab stays in the large view.
  for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('.image-view'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  expect(await pics.nth(0).evaluate((el) => el === document.activeElement)).toBe(true);
  // Keyboard: Enter on a focused picture.
  await pics.nth(1).focus();
  await page.keyboard.press('Enter');
  expect(await shown()).toBe('gruen.png');
  await page.keyboard.press('Escape');
  // The menu: reveal in the tree, the internal link, open in a new tab.
  await pics.nth(2).click({ button: 'right' });
  await menuItem(page, 'Im Dateibaum zeigen').click();
  await expect(row(page, 'Anhänge/blau.png')).toBeVisible();
  await pics.nth(2).click({ button: 'right' });
  await menuItem(page, 'Link kopieren').hover();
  await menuItem(page, 'Interner Link').click();
  await expect.poll(() => clipboard(page)).toBe('![[blau.png]]');
  await pics.nth(2).click({ button: 'right' });
  await menuItem(page, 'In neuem Tab öffnen').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Anhänge/blau.png`);
  await expect(tabs(page).filter({ hasText: 'blau.png' })).toHaveAttribute('aria-selected', 'true');
});

/* ---------------- Q-73 backlinks ---------------- */

test('Q-73: backlinks list the lines with the link marked; a click jumps to the place in the editor', async () => {
  await openNote(page, 'Ziel.md');
  await rightPanel(page);
  const places = page.locator('.backlink-place');
  await expect(places).toHaveCount(3);
  await expect(page.locator('.backlink', { hasText: 'Quelle1' }).locator('.backlink-place mark')).toHaveText(['[[Ziel]]', '[[Ziel|das Ziel]]']);
  await places.filter({ hasText: 'weiter unten' }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Quelle1.md`);
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect(page.locator('.cm-activeLine')).toContainText('weiter unten');
});

/* ---------------- Q-74 search ---------------- */

test('Q-74: the vault search keeps its query, unfolds more places and knows path:, file:, -word and -path:', async () => {
  await openNote(page, 'Ziel.md');
  const open = async () => {
    await page.getByRole('button', { name: 'Suche', exact: true }).click();
    await expect(page.getByLabel('Suchbegriff')).toBeVisible();
  };
  const items = page.locator('.palette-item');
  const search = async (q: string) => {
    await page.getByLabel('Suchbegriff').fill(q);
    await expect(items.first()).toBeVisible();
  };
  await open();
  await expect(page.locator('.palette-hint')).toContainText('path:ordner');
  await search('apfel');
  await expect(items.filter({ hasText: 'Viele.md' })).toContainText('8 Fundstellen');
  // Five places per note, then "3 weitere Fundstellen" unfolds the rest.
  const more = page.locator('.palette-more');
  await expect(more).toHaveText(/3 weitere Fundstellen/);
  const count = await items.count();
  await more.click();
  await expect(items).toHaveCount(count + 2);
  await expect(page.locator('.palette-more')).toHaveCount(0);
  // Operators.
  const paths = async () => (await items.locator('span.faint').allInnerTexts()).map((t) => t.split(' · ')[0]).filter((t) => t.endsWith('.md'));
  await search('apfel path:ordner');
  await expect.poll(paths).toEqual(['Ordner/Apfel.md']);
  await search('apfel file:viele');
  await expect.poll(paths).toEqual(['Viele.md']);
  await search('apfel -birne');
  await expect.poll(async () => (await paths()).sort()).toEqual(['Viele.md', 'archiv/Apfel alt.md']);
  await search('apfel -path:archiv');
  await expect.poll(async () => (await paths()).sort()).toEqual(['Ordner/Apfel.md', 'Viele.md']);
  await search('path:archiv');
  await expect.poll(paths).toEqual(['archiv/Apfel alt.md']);
  // Opening a hit and the search again: the same query with its hits.
  await search('apfel path:ordner');
  await expect.poll(paths).toEqual(['Ordner/Apfel.md']);
  await items.first().click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Ordner/Apfel.md`);
  await open();
  await expect(page.getByLabel('Suchbegriff')).toHaveValue('apfel path:ordner');
  await expect.poll(paths).toEqual(['Ordner/Apfel.md']);
  await page.keyboard.press('Escape');
});

/* ---------------- Q-75 versions ---------------- */

test('Q-75: the version history shows the changes against the current text and against the previous version', async () => {
  // Two versions: stores of the text, then a restore (keeps the text before it as a version).
  const put = (text: string) => api.put(`/vaults/${vault}/content?path=Versionen.md`, { content: `# Versionen\n\n${text}` });
  const versions = async () => ((await api.get(`/vaults/${vault}/history?path=Versionen.md`)).versions ?? []) as { id: number }[];
  expect((await put('Zweite Fassung.\nZeile B bleibt.\nNeu C.\n')).status()).toBe(200);
  await page.waitForTimeout(1500);
  expect((await put('Dritte Fassung.\nZeile B bleibt.\nNeu C.\n')).status()).toBe(200);
  await expect.poll(async () => (await versions()).length).toBeGreaterThan(0);
  const n = (await versions()).length;
  await api.post(`/vaults/${vault}/history/${(await versions())[0].id}/restore`);
  await expect.poll(async () => (await versions()).length).toBe(n + 1);
  await page.waitForTimeout(500);
  expect((await put('Vierte Fassung.\nZeile B bleibt.\n')).status()).toBe(200);
  await openNote(page, 'Versionen.md');
  await expect.poll(() => doc(page)).toContain('Vierte Fassung');
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await menuItem(page, 'Versionsverlauf').click();
  const dlg = page.getByRole('dialog', { name: /Versionsverlauf/ });
  await expect.poll(() => dlg.locator('.version-item').count()).toBeGreaterThanOrEqual(2);
  await dlg.getByRole('radio', { name: 'Änderungen' }).click();
  await expect(dlg.locator('.history-diff-caption')).toContainText('Diese Version → aktuelle Fassung');
  await expect(dlg.locator('.history-diff-del').first()).toBeVisible();
  await expect(dlg.locator('.history-diff-ins')).toContainText(['Vierte']);
  await expect(dlg.locator('.history-diff-del').first()).toContainText('Dritte');
  await dlg.getByRole('radio', { name: 'Vorversion' }).click();
  await expect(dlg.locator('.history-diff-caption')).toContainText('Vorversion → diese Version');
  // The oldest version has no previous one.
  await dlg.locator('.version-item').last().click();
  await expect(dlg.locator('.history-diff-caption')).toContainText('Älteste Version');
  // Removed text is struck through.
  await dlg.getByRole('radio', { name: 'Aktuelle Fassung' }).click();
  await expect(dlg.locator('.history-diff-del').first()).toHaveCSS('text-decoration-line', 'line-through');
  await dlg.getByRole('button', { name: 'Fertig' }).click();
});

/* ---------------- Q-77 … Q-80 ---------------- */

test('Q-77/Q-78/Q-79/Q-80: tab titles, words of the selection, editor commands in the palette, previous/next daily note', async () => {
  await openNote(page, 'Woerter.md');
  await expect(page).toHaveTitle('Woerter – Paket 2182 W3B – Vault');
  await expect(page.locator('.statusbar')).toContainText('10 Wörter');
  await page.locator('.cm-line').first().dblclick();
  await expect(page.locator('.statusbar')).toContainText('1 von 10 Wörtern');
  // Editor commands: heading, duplicate line, undo.
  await page.locator('.cm-line').first().click();
  await palette(page, 'Editor: Überschrift 2 setzen/entfernen');
  await expect.poll(() => doc(page)).toBe('## eins zwei drei vier fünf sechs sieben acht neun zehn\n');
  await palette(page, 'Editor: Zeile duplizieren');
  await expect.poll(() => doc(page)).toMatch(/^(## eins.*\n){2}/);
  await page.keyboard.press(`${mod}+z`);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => doc(page)).toBe('eins zwei drei vier fünf sechs sieben acht neun zehn\n');
  // Daily notes in folders by month (format YYYY/MM/YYYY-MM-DD).
  const s = (await api.get(`/vaults/${vault}/settings`)).settings;
  expect((await api.put(`/vaults/${vault}/settings`, { ...s, dailyNotes: { ...s.dailyNotes, folder: 'Journal', format: 'YYYY/MM/YYYY-MM-DD' } })).status()).toBe(200);
  for (const d of ['2026/09/2026-09-30', '2026/10/2026-10-19', '2026/10/2026-10-21']) await note(`Journal/${d}.md`, `# ${d}\n`);
  await openNote(page, 'Journal/2026/10/2026-10-19.md');
  await palette(page, 'Vorherige Tagesnotiz öffnen');
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Journal/2026/09/2026-09-30.md`);
  await palette(page, 'Vorherige Tagesnotiz öffnen');
  await expect(page.locator('.toast', { hasText: 'Keine frühere Tagesnotiz' })).toBeVisible();
  await palette(page, 'Nächste Tagesnotiz öffnen');
  await palette(page, 'Nächste Tagesnotiz öffnen');
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Journal/2026/10/2026-10-21.md`);
  await expect(page).toHaveTitle('2026-10-21 – Paket 2182 W3B – Vault');
  await api.put(`/vaults/${vault}/settings`, s);
  // A protected note names only the vault.
  await note('Geheim.md', '# Geheim\n');
  await api.post(`/vaults/${vault}/protections`, { path: 'Geheim.md', password: 'geheim123', lockRead: false });
  await page.goto(`/#/vault/${vault}/Geheim.md`);
  await expect(page).toHaveTitle('Paket 2182 W3B – Vault');
});

/* ---------------- Q-81 copy link ---------------- */

test('Q-81: "Link kopieren" with path, internal link and app link in the tree, tab and header; folders copy the path; a heading link only on a real heading', async () => {
  await openNote(page, 'Ziel.md');
  await row(page, 'Ziel.md').click({ button: 'right' });
  await menuItem(page, 'Link kopieren').hover();
  await menuItem(page, 'Interner Link').click();
  await expect.poll(() => clipboard(page)).toBe('[[Ziel]]');
  await row(page, 'Ziel.md').click({ button: 'right' });
  await menuItem(page, 'Link kopieren').hover();
  await menuItem(page, 'App-Link').click();
  await expect.poll(() => clipboard(page)).toBe(new URL(`/#/vault/${vault}/Ziel.md`, page.url()).href);
  await row(page, 'Ziel.md').click({ button: 'right' });
  await menuItem(page, 'Link kopieren').hover();
  await menuItem(page, 'Pfad').click();
  await expect.poll(() => clipboard(page)).toBe('Ziel.md');
  // A folder has only its path.
  await row(page, 'Ordner').click({ button: 'right' });
  await expect(menuItem(page, 'Link kopieren')).toHaveCount(0);
  await menuItem(page, 'Pfad kopieren').click();
  await expect.poll(() => clipboard(page)).toBe('Ordner');
  // Tab and note header have the same submenu.
  await tabs(page).filter({ hasText: 'Ziel' }).click({ button: 'right' });
  await expect(menuItem(page, 'Link kopieren')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await expect(menuItem(page, 'Link kopieren')).toBeVisible();
  await page.keyboard.press('Escape');
  // "Link zur Überschrift kopieren": on the heading, not on a "#" line in code, not on text.
  await page.locator('.cm-line', { hasText: 'Abschnitt Eins' }).click({ button: 'right' });
  await menuItem(page, 'Link zur Überschrift kopieren').click();
  await expect.poll(() => clipboard(page)).toBe('[[Ziel#Abschnitt Eins]]');
  for (const text of ['kein Titel', 'Text.']) {
    await page.locator('.cm-line', { hasText: text }).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await expect(menuItem(page, 'Link zur Überschrift kopieren')).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
});

/* ---------------- Q-76 / Q-97 AI panel ---------------- */

test('Q-76/Q-97: an answer goes into the note (cursor, end, selection) as its own undo step; the reading view says why not; the AI mode saves one answer as a note; a deleted panel chat leaves "Frühere Chats"', async () => {
  await openNote(page, 'Panel.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+j`);
  const panel = page.locator('.ai-vault-panel');
  await expect(panel.getByRole('textbox', { name: 'Nachricht an die KI' })).toBeVisible();
  const fresh = panel.getByRole('button', { name: 'Neuer Chat' });
  if (await fresh.isEnabled()) await fresh.click();
  const answer = await askDone(page, 'Sag etwas Kurzes', '.ai-vault-panel');
  const insert = answer.getByRole('button', { name: 'Antwort in die Notiz einfügen' });
  // At the cursor (end of the first line): its own paragraph.
  await page.locator('.cm-line').first().click();
  await page.keyboard.press('End');
  await answer.hover();
  await insert.click();
  await expect(menuItem(page, 'Auswahl ersetzen')).toHaveCount(0);
  await menuItem(page, 'Am Cursor einfügen').click();
  await expect.poll(() => doc(page)).toMatch(/^Erste Zeile\n\nAntwort auf: [\s\S]*Sag etwas Kurzes\n\nZweite Zeile\n$/);
  // Typing right after it is a separate undo step.
  await page.keyboard.type('WEITER');
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => doc(page)).not.toContain('WEITER');
  expect(await doc(page)).toContain('Sag etwas Kurzes');
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => doc(page)).toBe('Erste Zeile\nZweite Zeile\n');
  // Appended at the end.
  await answer.hover();
  await insert.click();
  await menuItem(page, 'Am Ende anhängen').click();
  await expect.poll(() => doc(page)).toMatch(/^Erste Zeile\nZweite Zeile\n\nAntwort auf: [\s\S]*Sag etwas Kurzes\n$/);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => doc(page)).toBe('Erste Zeile\nZweite Zeile\n');
  // In place of the selection.
  await page.locator('.cm-line').nth(1).click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await answer.hover();
  await insert.click();
  await menuItem(page, 'Auswahl ersetzen').click();
  await expect.poll(() => doc(page)).toMatch(/^Erste Zeile\nAntwort auf: [\s\S]*Sag etwas Kurzes\n$/);
  await page.keyboard.press(`${mod}+z`);
  await expect.poll(() => doc(page)).toBe('Erste Zeile\nZweite Zeile\n');
  // Reading view: a hint instead of a menu.
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await answer.hover();
  await insert.click();
  await expect(page.locator('.toast', { hasText: 'Wechsle in den Bearbeiten-Modus, um die Antwort einzufügen.' })).toBeVisible();
  await expect(menu(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  // Q-97: a second chat about the note, the first deleted elsewhere: "Frühere Chats" lists only the second.
  const firstChat = ((await api.get(`/ai/vault-chats?vaultId=${vault}`)).chats as { id: string }[])[0].id;
  await fresh.click();
  await askDone(page, 'Zweiter Chat 97', '.ai-vault-panel');
  expect((await api.del(`/ai/chats/${firstChat}`)).ok()).toBe(true);
  const current = ((await api.get(`/ai/vault-chats?vaultId=${vault}`)).chats as { id: string }[])[0].id;
  // A question typed into the shown chat, then it is deleted elsewhere: the live channel (2.25, D1) empties the panel
  // at once, without "Chat nicht gefunden"; the typed question stays in the input (R3-T02); the list has neither chat.
  // (Sending into a deleted chat without the live channel: Q-58 in pack2182-w2b.)
  const input = panel.getByRole('textbox', { name: 'Nachricht an die KI' });
  await input.fill('Nach dem Löschen 97');
  expect((await api.del(`/ai/chats/${current}`)).ok()).toBe(true);
  await expect(panel.locator('.ai-vault-panel-empty')).toBeVisible();
  await expect(page.locator('.toast', { hasText: 'Chat nicht gefunden' })).toHaveCount(0);
  await expect(panel.locator('.ai-vault-panel-history-item')).toHaveCount(0);
  await expect(input).toHaveValue('Nach dem Löschen 97');
  await input.press('Enter');
  await expect(panel.locator('.ai-msg-assistant')).toHaveAttribute('data-status', 'done');
  const kept = ((await api.get(`/ai/vault-chats?vaultId=${vault}`)).chats as { id: string }[]).map((c) => c.id);
  expect(kept).toHaveLength(1);
  // The AI mode: "Antwort als Notiz speichern" for one answer.
  await page.goto(`/#/ai/${kept[0]}`);
  const last = page.locator('.ai-main .ai-msg-assistant').last();
  await expect(last).toHaveAttribute('data-status', 'done');
  await last.hover();
  await last.getByRole('button', { name: 'Antwort als Notiz speichern' }).click();
  const dlg = page.getByRole('dialog', { name: 'Antwort als Notiz speichern' });
  await dlg.getByLabel('Vault').selectOption({ label: 'Paket 2182 W3B' });
  await dlg.getByLabel('Pfad').fill('Antwort 76.md');
  await dlg.getByRole('button', { name: 'Speichern' }).click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/Antwort 76.md`);
  expect(await read('Antwort 76.md')).toContain('Nach dem Löschen 97');
});

/* ---------------- Q-82 context window ---------------- */

test('Q-82: when older messages no longer fit the context window, the newest answer says so and offers a new chat', async () => {
  const chat = (await api.post('/ai/chats', { title: 'Kontext 82' })).chat as { id: string };
  expect((await api.patch(`/ai/chats/${chat.id}`, { params: { contextLength: 800, maxTokens: 100 } })).status()).toBe(200);
  await page.goto(`/#/ai/${chat.id}`);
  const hint = page.locator('.ai-context-trimmed');
  await askDone(page, 'Lange Frage eins: ' + 'Wort '.repeat(500));
  await expect(hint).toHaveCount(0);
  await askDone(page, 'Lange Frage zwei: ' + 'Wort '.repeat(500));
  const last = await askDone(page, 'Kurz?');
  // Only under the newest answer.
  await expect(hint).toHaveCount(1);
  await expect(last.locator('.ai-context-trimmed')).toContainText('Ältere Nachrichten passen nicht mehr in den Kontext.');
  await expect(last.locator('[aria-label*="ältere Nachrichten nicht mitgeschickt"]')).toHaveCount(1);
  await hint.getByRole('button', { name: 'Neuen Chat beginnen' }).click();
  await expect.poll(() => new URL(page.url()).hash).toBe('#/ai');
  await expect(page.locator('.ai-main .ai-msg')).toHaveCount(0);
  await expect(page).toHaveTitle('Ask AI – Vault');
  await page.goto(`/#/ai/${chat.id}`);
  await expect(page).toHaveTitle('Kontext 82 – Ask AI – Vault');
});

/* ---------------- Q-96 navigation ---------------- */

test('Q-96: a note opened by its address (location.hash), then another, then renamed: back shows it under its new name', async () => {
  await note('N/Eins.md', '# Eins\n');
  await note('N/Zwei.md', '# Zwei\n');
  await page.goto('/#/');
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  await page.evaluate((h) => (location.hash = h), `#/vault/${vault}/${encodeURIComponent('N/Eins.md')}`);
  await expect(page.locator('.cm-content')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (history.state as { vaultNav?: { id?: string } } | null)?.vaultNav?.id ?? null)).not.toBeNull();
  await expand(page, 'N');
  await row(page, 'N/Zwei.md').click();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/N/Zwei.md`);
  expect((await api.patch(`/vaults/${vault}/files`, { from: 'N/Eins.md', to: 'N/Eins neu.md' })).status()).toBe(200);
  await expect(row(page, 'N/Eins neu.md')).toBeVisible();
  await page.goBack();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/N/Eins neu.md`);
  await expect(tabs(page).filter({ hasText: 'Eins neu' })).toHaveAttribute('aria-selected', 'true');
  await page.goForward();
  await expect.poll(() => hashPath(page)).toBe(`#/vault/${vault}/N/Zwei.md`);
});

/* ---------------- Q-101 / Q-102 links ---------------- */

test('Q-101/Q-102: brackets in a link target resolve and follow a rename; a picture in a link moves with both targets; [[x]](y) is a wikilink; tags after links count', async () => {
  await note('L/ZielL.md', '# ZielL\n');
  await note('L/Logo.md', 'Vorher [![Logo](bild.png)](ZielL.md) nachher #tagA\n');
  await note('L/Klammer.md', '![](Bild%20(1).png)\n\nText [L](Bild%20(1).png) #tagnach und ![](<Bild (1).png>)\n');
  await note('L/Wiki.md', 'Siehe [[ZielL]](x.md) hier\n');
  await note('L/Titel.md', 'A [a](ZielL.md "Titel\nzweite Zeile") B [`code`](ZielL.md) C %% [[ZielL]] %% D\n');
  // Backlinks of the target: the picture-in-a-link, the wikilink and the links over a line break / with code.
  const backlinks = async () => ((await api.get(`/vaults/${vault}/links?path=L%2FZielL.md`)).backlinks as { path: string }[]).map((b) => b.path).sort();
  await expect.poll(backlinks).toEqual(['L/Logo.md', 'L/Titel.md', 'L/Wiki.md']);
  const tags = JSON.stringify(await api.get(`/vaults/${vault}/tags`));
  expect(tags).toContain('tagnach');
  expect(tags).toContain('tagA');
  // The picture with brackets shows (Live Preview and reading view).
  await openNote(page, 'L/Klammer.md');
  const loaded = (sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth > 0));
  await expect.poll(() => loaded('img.cm-embed-image')).toEqual([true, true]);
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await expect.poll(() => loaded('.reading-view img.embed-image')).toEqual([true, true]);
  await page.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  // Renaming the picture follows into every form of the link.
  expect((await api.patch(`/vaults/${vault}/files`, { from: 'L/Bild (1).png', to: 'L/Bild (2).png' })).status()).toBe(200);
  await expect.poll(() => read('L/Klammer.md')).toMatch(/^!\[\]\(Bild%20(\(|%28)2(\)|%29)\.png\)\n\nText \[L\]\(Bild%20(\(|%28)2(\)|%29)\.png\) #tagnach und !\[\]\(<Bild \(2\)\.png>\)\n$/);
  // A picture in a link: moved into a subfolder, both targets get "../", the text around stays.
  expect((await api.patch(`/vaults/${vault}/files`, { from: 'L/Logo.md', to: 'L/Unter/Logo.md' })).status()).toBe(200);
  await expect.poll(() => read('L/Unter/Logo.md')).toBe('Vorher [![Logo](../bild.png)](../ZielL.md) nachher #tagA\n');
  // Renaming the target: the Markdown links (also over a line break and with code), the wikilink; not in a comment.
  expect((await api.patch(`/vaults/${vault}/files`, { from: 'L/ZielL.md', to: 'L/ZielL neu.md' })).status()).toBe(200);
  await expect.poll(() => read('L/Unter/Logo.md')).toBe('Vorher [![Logo](../bild.png)](../ZielL%20neu.md) nachher #tagA\n');
  await expect.poll(() => read('L/Wiki.md')).toBe('Siehe [[ZielL neu]](x.md) hier\n');
  // 2.18.3 Q-175: links in %%comments%% follow a rename too (like Obsidian)
  await expect.poll(() => read('L/Titel.md')).toBe('A [a](ZielL%20neu.md "Titel\nzweite Zeile") B [`code`](ZielL%20neu.md) C %% [[ZielL neu]] %% D\n');
});
