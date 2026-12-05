import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.2 (bugfixes), wave 4 – tester B (AI and editor): Q-122/Q-123 (S-67) a read-protected note never goes to a
 * model, also unlocked (text actions, selection toolbar, menus, reading view over an embed, "Bild erzeugen", the panel);
 * Q-124 a chat deleted elsewhere leaves the list on any action; Q-125 the chat search folds umlauts and ß; Q-129 the
 * English AI view; Q-131 undo/redo in a write-protected editor; Q-136 Tab in a list with code; Q-137 resizing pictures
 * with a title or brackets in the alt text; Q-144/Q-145 daily-note formats; Q-107 the command palette from the ribbon.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });

const CSRF = { 'X-Requested-With': 'vault' };
const mac = process.platform === 'darwin';
const mod = mac ? 'Meta' : 'Control';
const PROT_PW = 'w4b-2182-schutz';
let page: Page;
const api = {
  get: async (url: string, p = page) => (await p.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}, p = page) => (await p.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown, p = page) => p.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown, p = page) => p.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string, p = page, data?: unknown) => p.request.delete(`/api/v1${url}`, { headers: CSRF, ...(data ? { data } : {}) }),
};

async function newPage(browser: Browser, opts: { locale?: string; width?: number; clock?: Date } = {}) {
  const ctx = await browser.newContext({ viewport: { width: opts.width ?? 1400, height: 1000 }, locale: opts.locale ?? 'de-DE', timezoneId: 'Europe/Berlin' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  const p = await ctx.newPage();
  if (opts.clock) await p.clock.install({ time: opts.clock });
  p.on('pageerror', (e) => {
    throw e;
  });
  const en = opts.locale?.startsWith('en');
  await p.goto('/');
  await p.getByLabel(en ? 'Username' : 'Benutzername').fill(admin.username);
  await p.getByLabel(en ? 'Password' : 'Passwort').fill(admin.password);
  await p.getByRole('button', { name: en ? 'Sign in' : 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: en ? 'My vaults' : 'Meine Vaults' })).toBeVisible();
  return p;
}

let vault = '';
const conns: string[] = [];
const models: Record<string, string> = {};
let before = new Set<string>();
let defaultModelBefore: string | null = null;
let imageGenBefore: unknown = null;
let protGeheim = '';

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGNk+M+AFTBhFx4EAP0CAg+1Gk8QAAAAAElFTkSuQmCC';
const upload = (path: string) =>
  page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent(path)}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: Buffer.from(PNG_B64, 'base64') });
const note = (path: string, content: string) => api.post(`/vaults/${vault}/files`, { path, type: 'file', content });
const read = async (path: string) => (await api.get(`/vaults/${vault}/content?path=${encodeURIComponent(path)}`)).content as string;
const toast = (p: Page, text: string | RegExp) => p.locator('.toast', { hasText: text });
const menu = (p: Page) => p.locator('.context-menu');
const hashPath = (p: Page) => decodeURIComponent(new URL(p.url()).hash);
/** The text of the open editor (the CodeMirror document). */
const doc = (p: Page) =>
  p.evaluate(() => {
    const el = document.querySelector('.cm-content') as any;
    return ((el?.cmTile ?? el?.cmView)?.view?.state.doc.toString() ?? '') as string;
  });

async function openNote(p: Page, path: string) {
  const title = path.split('/').pop()!.replace(/\.md$/, '');
  // A note made through the API a moment ago: the app ignores an address it does not know yet (and the same address
  // again is no change) – then it loads anew with it.
  const active = p.locator('.tabbar [role="tab"][aria-selected="true"]');
  await p.goto(`/#/vault/${vault}/${encodeURIComponent(path)}`);
  await expect(async () => {
    if (!((await active.textContent().catch(() => '')) ?? '').includes(title)) await p.reload();
    await expect(active).toContainText(title, { timeout: 2000 });
  }).toPass();
  // Not the answers of the AI panel (they are Markdown too), nor embedded notes in the live preview (2.19, U-E).
  const reading = p.locator('.markdown-body:not(.ai-markdown):not(.cm-note-embed)');
  await expect(p.locator('.cm-content').or(reading)).toBeVisible();
  // goto to another address of the same page returns at once: the reading view seen may still be the note before,
  // whose "Bearbeiten" goes away with it (2.25.1, serial full run). Tried again until the editor shows.
  await expect(async () => {
    if (await reading.isVisible()) await p.getByRole('button', { name: 'Bearbeiten' }).click({ timeout: 1000 });
    await expect(p.locator('.cm-content')).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await expect(p.locator('.cm-content')).toBeVisible();
  await expect.poll(() => doc(p)).not.toBe('');
}
/** Runs a command of the palette (opened by its key). */
async function palette(p: Page, command: string, run = true) {
  await p.locator('body').press(`${mod}+p`);
  await p.locator('.palette input').fill(command);
  if (!run) return;
  await expect(p.locator('.palette-item').first()).toContainText(command);
  await p.keyboard.press('Enter');
}
/** Asks in the AI view (or the panel) and waits for the new answer to finish. */
async function askDone(p: Page, text: string, scope = '.ai-main') {
  const answers = p.locator(`${scope} .ai-msg-assistant`);
  const n = await answers.count();
  const input = p.locator(scope).getByRole('textbox').first();
  await input.fill(text);
  await input.press('Enter');
  await expect(answers).toHaveCount(n + 1);
  await expect(answers.last()).toHaveAttribute('data-status', /done|error/);
  return answers.last();
}
/** A chat with one question and its answer, made through the API. */
async function chatWith(title: string, question: string) {
  const chat = (await api.post('/ai/chats', { title })).chat as { id: string };
  const r = await page.request.post(`/api/v1/ai/chats/${chat.id}/messages`, { headers: CSRF, data: { parentId: null, content: question } });
  expect(r.status()).toBe(200);
  await r.text();
  return chat.id;
}

/* ---------------- setup ---------------- */

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await newPage(browser);
  vault = (await api.post('/vaults', { name: 'Paket 2182 W4B' })).vault.id;
  const notes: Record<string, string> = {
    'Start.md': '# Start\n\nErster Absatz mit Text.\n',
    'Geheim.md': '# Geheim\n\nGeheimer Inhalt 4711 steht hier.\n',
    'Frei.md': '# Frei\n\nOffener Text davor.\n\n![[Geheim]]\n\nOffener Text danach.\n',
  };
  for (const [path, content] of Object.entries(notes)) await note(path, content);
  protGeheim = (await api.post(`/vaults/${vault}/protections`, { path: 'Geheim.md', password: PROT_PW, lockRead: true })).protection.id;
  // The AI mock with a chat model and an image model (as in pack2170).
  const base = new URL('/api/v1/_test', page.url()).href;
  imageGenBefore = (await api.get('/admin/ai')).settings.imageGen;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, imageGen: { enabled: true } });
  const chat = (await api.post('/admin/ai/connections', { name: 'Mock W4B', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  conns.push(chat);
  for (const m of (await api.post(`/admin/ai/connections/${chat}/sync`)).models as { id: string; modelId: string }[]) {
    await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    models[m.modelId] = m.id;
  }
  const img = (await api.post('/admin/ai/connections', { name: 'Bilder W4B', type: 'openai', baseUrl: `${base}/img/openai/v1`, apiKey: 'e2e' })).connection.id;
  conns.push(img);
  for (const m of (await api.post(`/admin/ai/connections/${img}/sync`)).models as { id: string; modelId: string }[])
    if (m.modelId === 'gpt-image-1') await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  const me = await api.get('/auth/me/settings');
  defaultModelBefore = me.settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models['mock-model'], webSearch: false, think: false } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  for (const c of ((await api.get('/ai/chats?archived=1')).chats ?? []) as { id: string }[]) before.add(c.id);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}/protections/${protGeheim}`, page, { password: PROT_PW }).catch(() => undefined);
  await api.del(`/vaults/${vault}`);
  const all = [...((await api.get('/ai/chats')).chats as { id: string }[]), ...(((await api.get('/ai/chats?archived=1')).chats ?? []) as { id: string }[])];
  for (const c of all) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const f of ((await api.get('/ai/folders')).folders ?? []) as { id: string; name: string }[]) if (f.name.startsWith('W4B')) await api.del(`/ai/folders/${f.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore } });
  await api.put('/admin/ai/settings', { imageGen: imageGenBefore });
  for (const c of conns) await api.del(`/admin/ai/connections/${c}`);
});

/* ---------------- Q-122 / Q-123 (S-67) ---------------- */

test('Q-122: an unlocked read-protected note offers no AI on its text – server refuses its path, no toolbar/menu entry, no "Bild erzeugen", no Ask AI over an embedded protected note', async () => {
  expect((await page.request.post(`/api/v1/vaults/${vault}/protections/${protGeheim}/unlock`, { headers: CSRF, data: { password: PROT_PW } })).status()).toBe(200);
  // The server: the path of a read-protected note is refused (any spelling), a free note goes.
  const transform = (path: string) => page.request.post('/api/v1/ai/transform', { headers: CSRF, data: { action: 'fix', text: 'Geheimer Inhalt 4711', vaultId: vault, path } });
  for (const p of ['Geheim.md', 'geheim.md', './Geheim.md']) {
    const r = await transform(p);
    expect(r.status(), p).toBe(400);
    expect((await r.json()).message).toBe('Geschützte Notizen gehen nicht an die KI');
  }
  const ok = await transform('Start.md');
  expect(ok.status()).toBe(200);
  await ok.text();
  const pic = await page.request.post('/api/v1/ai/images', { headers: CSRF, data: { prompt: 'Geheimer Inhalt', note: { vaultId: vault, path: 'Geheim.md' } } });
  expect(pic.status()).toBe(400);

  // The editor of the free note: toolbar, context menu and palette offer AI …
  await openNote(page, 'Start.md');
  const free = page.locator('.cm-line', { hasText: 'Erster Absatz' });
  await free.click({ clickCount: 3 });
  await expect(page.locator('.sel-toolbar')).toBeVisible();
  await expect(page.locator('.sel-toolbar .sel-ai')).toHaveCount(1);
  await free.click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem', { name: /^Ask AI/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await palette(page, 'Bild erzeugen', false);
  await expect(page.locator('.palette-item').first()).toContainText('Bild erzeugen …');
  await page.keyboard.press('Escape');

  // … the unlocked protected note none of it.
  await openNote(page, 'Geheim.md');
  const secret = page.locator('.cm-line', { hasText: 'Geheimer Inhalt' });
  await secret.click({ clickCount: 3 });
  await expect(page.locator('.sel-toolbar')).toBeVisible();
  await expect(page.locator('.sel-toolbar .sel-ai')).toHaveCount(0);
  await secret.click({ button: 'right' });
  await expect(menu(page).getByRole('menuitem', { name: /^Kopieren/ })).toBeVisible();
  await expect(menu(page).getByRole('menuitem', { name: /^Ask AI/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await palette(page, 'Bild erzeugen', false);
  await expect(page.locator('.palette-item', { hasText: 'Bild erzeugen' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Reading view of a free note: a selection over the embedded protected note has no "Ask AI", the free text alone has.
  await openNote(page, 'Frei.md');
  await page.getByRole('button', { name: 'Leseansicht' }).click();
  await expect(page.locator('.markdown-body .embed-note')).toContainText('Geheimer Inhalt 4711');
  const select = (what: 'all' | 'free' | 'embed') =>
    page.evaluate((what) => {
      const s = window.getSelection()!;
      s.removeAllRanges();
      const r = document.createRange();
      const body = document.querySelector('.markdown-body')!;
      const paras = body.querySelectorAll(':scope > p');
      if (what === 'all') {
        r.setStart(paras[0], 0);
        r.setEnd(paras[paras.length - 1], paras[paras.length - 1].childNodes.length);
      } else r.selectNodeContents(what === 'free' ? paras[0] : body.querySelector('.embed-note p')!);
      s.addRange(r);
    }, what);
  for (const [what, ai] of [['all', 0], ['embed', 0], ['free', 1]] as const) {
    await select(what);
    await page.locator('.markdown-body > p').first().click({ button: 'right' });
    await expect(menu(page).getByRole('menuitem', { name: /^Kopieren/ })).toBeVisible();
    await expect(menu(page).getByRole('menuitem', { name: /^Ask AI/ }), what).toHaveCount(ai);
    await page.keyboard.press('Escape');
  }
});

test('Q-123: the panel at a protected note has no chip and no suggestions about it, says why, and a question goes without the note', async () => {
  await openNote(page, 'Geheim.md');
  await page.locator('.cm-content').click();
  await page.keyboard.press(`${mod}+j`);
  const panel = page.locator('.ai-vault-panel');
  await expect(panel.getByRole('textbox', { name: 'Nachricht an die KI' })).toBeVisible();
  const fresh = panel.getByRole('button', { name: 'Neuer Chat' });
  if (await fresh.isEnabled()) await fresh.click();
  await expect(panel.locator('.ai-context-chip.is-shielded')).toHaveText('Geschützte Notiz geht nicht mit');
  await expect(panel.locator('.ai-context-chip:not(.is-shielded)')).toHaveCount(0);
  await expect(panel.locator('.ai-suggestion')).toHaveCount(0);
  await expect(panel.locator('.ai-vault-panel-empty')).toContainText('Frag etwas zu deinen Vaults.');
  const sent: unknown[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/ai\/chats\/[^/]+\/messages$/.test(r.url())) sent.push(r.postDataJSON()?.context ?? null);
  });
  const answer = await askDone(page, 'Was steht in der Notiz?', '.ai-vault-panel');
  await expect(answer).toHaveAttribute('data-status', 'done');
  expect(sent).toEqual([null]);
  await expect(page.locator('.toast')).toHaveCount(0);
  // A free note: its chip is back.
  await openNote(page, 'Start.md');
  await expect(panel.locator('.ai-context-chip.is-on')).toHaveText('Start');
  await expect(panel.locator('.ai-context-chip.is-shielded')).toHaveCount(0);
  await panel.getByRole('button', { name: 'KI-Panel schließen' }).click();
});

/* ---------------- Q-124 / Q-125 chat list ---------------- */

test('Q-124: a chat deleted elsewhere leaves the list with a note on rename, pin, duplicate, export, save as note, delete and open', async () => {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const actions: [string, ((p: Page) => Promise<void>) | null][] = [
    ['Umbenennen …', async (p) => {
      const d = p.getByRole('dialog');
      await d.getByRole('textbox').fill('Neu benannt');
      await d.getByRole('button', { name: 'Speichern' }).click();
    }],
    ['Anpinnen', null],
    ['Duplizieren', null],
    ['Als Markdown exportieren', null],
    ['Als Notiz speichern …', async (p) => {
      const d = p.getByRole('dialog');
      await expect(d.getByRole('textbox').last()).toHaveValue(/^KI\//);
      await d.getByRole('button', { name: 'Speichern' }).click();
    }],
    ['Löschen', async (p) => {
      await p.getByRole('dialog').getByRole('button', { name: 'Löschen' }).click();
    }],
    ['', null],
  ];
  // The live channel (2.25, D1) takes a chat deleted elsewhere out of the list at once, before any right click (checked
  // at the end). Q-124 is about a delete it missed (stream down, a proxy that buffers): it is blocked here.
  const liveUrl = /\/api\/v1\/ai\/events/;
  await page.route(liveUrl, (r) => r.abort());
  try {
    for (const [label, after] of actions) {
      const id = await chatWith(`W4B ${label || 'Öffnen'}`, `Hallo ${label || 'Öffnen'}`);
      await page.goto('/#/ai');
      await page.reload();
      const item = page.locator(`.ai-chat-item[data-chat="${id}"]`);
      await expect(item).toBeVisible();
      // Deleted in another window.
      expect((await api.del(`/ai/chats/${id}`)).status()).toBe(200);
      if (!label) await item.click();
      else {
        await item.click({ button: 'right' });
        await menu(page).getByRole('menuitem', { name: new RegExp(`^${esc(label)}`) }).click();
        if (after) await after(page);
      }
      await expect(item, label).toHaveCount(0);
      // Deleting it is what the user wanted: no note then.
      if (label !== 'Löschen') await expect(toast(page, 'Der Chat wurde inzwischen gelöscht.'), label).toBeVisible();
      await expect(toast(page, 'Chat nicht gefunden')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(hashPath(page)).toBe('#/ai');
      await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
    }
  } finally {
    await page.unroute(liveUrl);
  }
  // With the live channel: the chat leaves the list by itself, without a note (it was not open).
  const id = await chatWith('W4B Live', 'Hallo Live');
  const connected = page.waitForResponse((r) => liveUrl.test(r.url()) && r.status() === 200);
  await page.goto('/#/ai');
  await page.reload();
  await connected;
  const item = page.locator(`.ai-chat-item[data-chat="${id}"]`);
  await expect(item).toBeVisible();
  expect((await api.del(`/ai/chats/${id}`)).status()).toBe(200);
  await expect(item).toHaveCount(0);
  await expect(toast(page, 'Der Chat wurde inzwischen gelöscht.')).toHaveCount(0);
  await expect(toast(page, 'Chat nicht gefunden')).toHaveCount(0);
});

test('Q-125: the chat search finds "äpfel", "öl" and "strasse" in "Äpfel", "ÖL" and "Straße" and marks them', async () => {
  await chatWith('Obst W4B', 'Ich mag Äpfel und Birnen');
  await chatWith('Motor W4B', 'Wann muss das ÖL gewechselt werden?');
  await chatWith('Adresse W4B', 'Die Hauptstraße 5 ist gesperrt');
  for (const [q, title, marked] of [['äpfel', 'Obst W4B', 'Äpfel'], ['APFEL', 'Obst W4B', 'Äpfel'], ['öl', 'Motor W4B', 'ÖL'], ['strasse', 'Adresse W4B', 'straße']] as const) {
    const hits = (await api.get(`/ai/search?q=${encodeURIComponent(q)}&limit=50`)).hits as { title: string; snippet: string }[];
    const hit = hits.find((h) => h.title === title);
    expect(hit, q).toBeTruthy();
    expect(hit!.snippet).toContain(`<mark>${marked}</mark>`);
  }
  await page.goto('/#/ai');
  await page.reload();
  const search = page.getByRole('searchbox', { name: 'Chats durchsuchen' });
  // The chat screen loads lazily (2.24): wait for the sidebar before asking whether the field is open.
  await expect(search.or(page.getByText('Chats durchsuchen').first())).toBeVisible();
  if (!(await search.isVisible())) await page.getByText('Chats durchsuchen').first().click();
  for (const [q, marked] of [['äpfel', 'Äpfel'], ['öl', 'ÖL'], ['strasse', 'straße']] as const) {
    await search.fill(q);
    await expect(page.locator('mark', { hasText: marked }).first()).toBeVisible();
  }
  await search.fill('');
});

/* ---------------- Q-129 English ---------------- */

test('Q-129: the AI view in English – "Folders", the tool source "Notes", the note path "AI/…", titles stop at 200 characters', async ({ browser }) => {
  const folder = (await api.post('/ai/folders', { name: 'W4B Ordner' })).folder as { id: string };
  expect(folder.id).toBeTruthy();
  const en = await newPage(browser, { locale: 'en-US' });
  await en.goto('/#/ai');
  await expect(en.locator('.ai-group-head')).toContainText('Folders');
  // A tool of the notes: its source in English.
  const answer = await askDone(en, 'ruf vault_search {"query":"Start"}');
  await answer.getByRole('button', { name: /Worked for/ }).click();
  await expect(answer.locator('.ai-tl-source').first()).toHaveText('· Notes');
  // Save as note: the folder in English.
  const id = new URL(en.url()).hash.split('/').pop()!;
  const item = en.locator(`.ai-chat-item[data-chat="${id}"]`);
  // The automatic title first (it would change the dialog's value while it is open).
  await expect(item).toContainText('Mock Titel');
  await item.click({ button: 'right' });
  await menu(en).getByRole('menuitem', { name: /^Save as note/ }).click();
  await expect(en.getByRole('dialog').getByRole('textbox').last()).toHaveValue(/^AI\//);
  await en.keyboard.press('Escape');
  // Rename: at most 200 characters (no raw validation message).
  await item.click({ button: 'right' });
  await menu(en).getByRole('menuitem', { name: /^Rename/ }).click();
  const box = en.getByRole('dialog').getByRole('textbox');
  await expect(box).toHaveValue('Mock Titel');
  await box.fill('x'.repeat(260));
  await expect(box).toHaveValue('x'.repeat(200));
  await en.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(en.getByRole('dialog')).toHaveCount(0);
  await expect(en.locator('.toast')).toHaveCount(0);
  await expect.poll(async () => ((await api.get(`/ai/chats/${id}`)).chat.title as string).length).toBe(200);
  await en.context().close();
});

/* ---------------- Q-131 undo while read-only ---------------- */

test('Q-131: undo/redo in an editor that became write-protected change nothing and discard nothing', async () => {
  await api.post(`/vaults/${vault}/files`, { path: 'Schutz', type: 'folder' });
  await note('Schutz/Notiz.md', 'Geschützt\n');
  const pid = (await api.post(`/vaults/${vault}/protections`, { path: 'Schutz', password: PROT_PW, lockRead: false })).protection.id as string;
  try {
    await page.request.post(`/api/v1/vaults/${vault}/protections/${pid}/unlock`, { headers: CSRF, data: { password: PROT_PW } });
    await openNote(page, 'Schutz/Notiz.md');
    await page.locator('.cm-line').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' bearbeitet');
    await expect.poll(() => read('Schutz/Notiz.md')).toBe('Geschützt bearbeitet\n');
    await api.post(`/vaults/${vault}/protections/lock`, { path: 'Schutz' });
    await expect(page.locator('.cm-content')).toHaveAttribute('contenteditable', 'false');
    // Keys (the editor lost the focus with its editability: Chrome sends the undo as beforeinput) …
    for (const k of [`${mod}+z`, `${mod}+z`, `${mod}+Shift+z`, `${mod}+y`]) {
      await page.keyboard.press(k);
      await page.waitForTimeout(150);
    }
    // … and with the focus in the text.
    await page.locator('.cm-line').first().click();
    await page.keyboard.press(`${mod}+z`);
    await page.waitForTimeout(800);
    expect(await doc(page)).toBe('Geschützt bearbeitet\n');
    await expect(page.getByText(/verworfen/)).toHaveCount(0);
    // The menu does not offer it.
    await page.locator('.cm-line').first().click({ button: 'right' });
    await expect(menu(page).getByRole('menuitem', { name: /^Kopieren/ })).toBeVisible();
    await expect(menu(page).getByRole('menuitem', { name: /^Rückgängig/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    expect(await read('Schutz/Notiz.md')).toBe('Geschützt bearbeitet\n');
  } finally {
    await api.del(`/vaults/${vault}/protections/${pid}`, page, { password: PROT_PW });
  }
});

/* ---------------- Q-136 / Q-137 editor ---------------- */

test('Q-136: Tab and Shift+Tab in a numbered list renumber the items, not the lines of code inside it', async () => {
  const cases: [string, string, string][] = [
    ['Liste1.md', '1. eins\n2. zwei\n    ```\n    5. code\n    7. mehr\n    ```\n3. drei\n', 'zwei'],
    ['Liste2.md', '1. eins\n    ```\n    1. code\n    9. code\n    ```\n2. zwei\n3. drei\n', 'drei'],
    ['Liste3.md', '1. eins\n    ~~~\n    4. x\n    ~~~\n2. zwei\n', 'zwei'],
  ];
  const tabbed: Record<string, string> = {
    'Liste1.md': '1. eins\n    1. zwei\n    ```\n    5. code\n    7. mehr\n    ```\n2. drei\n',
    'Liste2.md': '1. eins\n    ```\n    1. code\n    9. code\n    ```\n2. zwei\n    1. drei\n',
    'Liste3.md': '1. eins\n    ~~~\n    4. x\n    ~~~\n    1. zwei\n',
  };
  for (const [file, text, line] of cases) {
    await note(file, text);
    await openNote(page, file);
    // The editor of the note before may still be there for a moment.
    await expect.poll(() => doc(page)).toBe(text);
    await page.locator('.cm-line', { hasText: line }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.press('Tab');
    await expect.poll(() => doc(page), { message: file }).toBe(tabbed[file]);
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => doc(page), { message: file }).toBe(text);
  }
});

test("Q-137: dragging a picture's width works with a title and with brackets in the alt text", async () => {
  expect((await upload('b.png')).status()).toBe(200);
  const cases: [string, RegExp][] = [
    ["![alt](b.png 'Titel')", /^!\[alt\|\d+\]\(b\.png 'Titel'\)$/],
    ['![a [1]](b.png)', /^!\[a \[1\]\|\d+\]\(b\.png\)$/],
    ['![alt](b.png "Titel mit (Klammer)")', /^!\[alt\|\d+\]\(b\.png "Titel mit \(Klammer\)"\)$/],
  ];
  let i = 0;
  for (const [md, after] of cases) {
    const file = `Bild${i++}.md`;
    await note(file, `Text oben\n\n${md}\n\nText unten\n`);
    await openNote(page, file);
    await expect.poll(() => doc(page)).toContain(md);
    await page.locator('.cm-line', { hasText: 'Text unten' }).click();
    const img = page.locator('img.cm-embed-image').first();
    await expect(img).toBeVisible();
    // A small picture: its handle covers it.
    await img.hover({ force: true });
    const handle = page.locator('.cm-image-resize').first();
    const bb = (await handle.boundingBox())!;
    await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2);
    await page.mouse.down();
    await page.mouse.move(bb.x + bb.width / 2 + 40, bb.y + bb.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => (await doc(page)).split('\n')[2], { message: md }).toMatch(after);
  }
});

/* ---------------- Q-144 / Q-145 daily notes ---------------- */

test('Q-144/Q-145: daily notes named GGGG-[W]WW, "Do MMMM YYYY", "dd, D. MMMM YYYY" and "Tagebuch YYYY-MM-DD"; previous/next skip names that are no date', async ({ browser }) => {
  const settingsBefore = (await api.get(`/vaults/${vault}/settings`)).settings.dailyNotes;
  const p = await newPage(browser, { clock: new Date('2026-10-21T10:00:00+02:00') });
  const cases: [string, string, string[], string[]][] = [
    // format, today, other notes (present), the way back and forth from today
    ['GGGG-[W]WW', '2026-W43', ['2026-W42', '2026-W40', '2026-W44'], ['2026-W42', '2026-W40', '2026-W42', '2026-W43', '2026-W44']],
    ['Do MMMM YYYY', '21. Oktober 2026', ['20. Oktober 2026', '23. Oktober 2026'], ['20. Oktober 2026', '20. Oktober 2026', '21. Oktober 2026', '23. Oktober 2026']],
    ['dd, D. MMMM YYYY', 'Mi, 21. Oktober 2026', ['Mo, 19. Oktober 2026', 'Di, 19. Oktober 2026', 'Fr, 23. Oktober 2026'], ['Mo, 19. Oktober 2026', 'Mo, 19. Oktober 2026', 'Mi, 21. Oktober 2026', 'Fr, 23. Oktober 2026']],
    ['Tagebuch YYYY-MM-DD', 'Tagebuch 2026-10-21', ['Tagebuch 2026-10-19', 'Tagebuch 2026-02-31', 'Tagebuch 2026-10-25'], ['Tagebuch 2026-10-19', 'Tagebuch 2026-10-19', 'Tagebuch 2026-10-21', 'Tagebuch 2026-10-25']],
  ];
  const steps = ['prev', 'prev', 'next', 'next'];
  try {
    let k = 0;
    for (const [format, today, others, way] of cases) {
      const folder = `Tage${k++}`;
      await api.post(`/vaults/${vault}/files`, { path: folder, type: 'folder' });
      for (const o of others) await note(`${folder}/${o}.md`, `# ${o}\n`);
      expect((await api.put(`/vaults/${vault}/settings`, { dailyNotes: { folder, format, template: '' } })).status()).toBe(200);
      await p.goto(`/#/vault/${vault}`);
      await p.reload();
      await expect(p.getByRole('tree', { name: 'Dateien' })).toBeVisible();
      await palette(p, 'Heutige Notiz öffnen');
      await expect.poll(() => hashPath(p), { message: format }).toBe(`#/vault/${vault}/${folder}/${today}.md`);
      const seen: string[] = [];
      for (const [i, dir] of (format === 'GGGG-[W]WW' ? ['prev', 'prev', 'next', 'next', 'next'] : steps).entries()) {
        const at = hashPath(p);
        await palette(p, dir === 'prev' ? 'Vorherige Tagesnotiz öffnen' : 'Nächste Tagesnotiz öffnen');
        const want = `#/vault/${vault}/${folder}/${way[i]}.md`;
        if (want === at) await expect(toast(p, dir === 'prev' ? 'Keine frühere Tagesnotiz' : 'Keine spätere Tagesnotiz')).toBeVisible();
        await expect.poll(() => hashPath(p), { message: `${format} ${i}` }).toBe(want);
        seen.push(way[i]);
      }
      expect(seen).toEqual(way);
      await p.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
    }
  } finally {
    await api.put(`/vaults/${vault}/settings`, { dailyNotes: settingsBefore });
    await p.context().close();
  }
});

/* ---------------- Q-107 palette from the ribbon ---------------- */

test('Q-107: the command palette from the ribbon button runs an editor command and the focus is back in the text', async () => {
  await note('Palette.md', 'Erste Zeile\n');
  await openNote(page, 'Palette.md');
  await expect.poll(() => doc(page)).toBe('Erste Zeile\n');
  await page.locator('.cm-line').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  for (const [cmd, line] of [['Fett', '**xy**'], ['Kursiv', '*xy*'], ['Interner Link', '[[xy]]']] as const) {
    await page.locator('.ribbon').getByRole('button', { name: 'Befehlspalette' }).click();
    await page.locator('.palette input').fill(cmd);
    await expect(page.locator('.palette-item').first()).toContainText(`Editor: ${cmd}`);
    await page.keyboard.press('Enter');
    await expect(page.locator('.cm-content')).toBeFocused();
    await page.keyboard.type('xy');
    await expect.poll(async () => (await doc(page)).trimEnd().split('\n').pop()).toBe(line);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
  }
});
