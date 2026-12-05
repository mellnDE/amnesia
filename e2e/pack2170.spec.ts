import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.17.0: image generation against the fake image services of AI_MOCK – an image model in the chat (settings chip,
 * pictures, large view, mask editor, saving into a vault), the image tool of a chat model, the gallery, "Bild daraus
 * erzeugen" in a note, "Mit KI bearbeiten" in the file tree and the administration.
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

let vault = '';
const conns: string[] = [];
let before = new Set<string>();
const imageLast = async () => (await api.get('/_test/img/last')) as Record<string, any>;

/** Picks a model in the picker of the chat header. */
async function pickModel(name: string) {
  await page.locator('.ai-model-picker').click();
  await page.getByRole('menuitem', { name: new RegExp(name) }).click();
  await expect(page.locator('.ai-model-picker')).toContainText(name);
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, imageGen: { enabled: true, tool: true, toolApproval: 'ask', enhance: 'optional', dailyLimit: 0, maskEditor: true } });
  const img = (await api.post('/admin/ai/connections', { name: 'Bilder E2E', type: 'openai', baseUrl: `${base}/img/openai/v1`, apiKey: 'e2e' })).connection.id;
  conns.push(img);
  const models = (await api.post(`/admin/ai/connections/${img}/sync`)).models as { id: string; modelId: string; kind: string }[];
  const gpt = models.find((m) => m.modelId === 'gpt-image-1')!;
  await api.patch(`/admin/ai/models/${gpt.id}`, { enabled: true, displayName: 'GPT Image E2E' });
  // A chat model that calls the image tool ("ruf image_generate {…}").
  const chat = (await api.post('/admin/ai/connections', { name: 'Chat E2E 2170', type: 'openai', baseUrl: `${base}/llm/v1` })).connection.id;
  conns.push(chat);
  const chatModels = (await api.post(`/admin/ai/connections/${chat}/sync`)).models as { id: string; modelId: string }[];
  await api.patch(`/admin/ai/models/${chatModels.find((m) => m.modelId === 'mock-model')!.id}`, { enabled: true, displayName: 'Chat Bilder E2E' });
  vault = (await api.post('/vaults', { name: 'Bilder 2170' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: 'Garten.md', type: 'file', content: '# Garten\n\nEin Gewächshaus voller Tomaten\n' });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGNk+M+AFTBhFx4EAP0CAg+1Gk8QAAAAAElFTkSuQmCC', 'base64');
  await page.request.put(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent('Fotos/beet.png')}`, { headers: { ...CSRF, 'Content-Type': 'application/octet-stream' }, data: png });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  for (const c of conns) await api.del(`/admin/ai/connections/${c}`);
  for (const c of (await api.get('/ai/chats')).chats) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  for (const i of (await api.get('/ai/images')).images ?? []) await api.del(`/ai/images/${i.id}`);
});

test('an image model answers with pictures: settings chip, grid, meta bar, large view', async () => {
  await page.goto('/#/ai');
  await pickModel('GPT Image E2E');
  await expect(page.getByLabel('Nachricht an die KI')).toHaveAttribute('placeholder', 'Beschreibe das Bild …');
  // Tools and thinking give way to the picture settings.
  await expect(page.locator('.ai-tools-chip')).toHaveCount(0);
  await page.getByRole('button', { name: /Bild-Einstellungen/ }).click();
  const pop = page.getByRole('dialog', { name: 'Bild-Einstellungen' });
  await pop.getByRole('radio', { name: '1536×1024' }).click();
  await pop.getByRole('radiogroup', { name: 'Anzahl' }).getByRole('radio', { name: '2' }).click();
  await pop.getByRole('radiogroup', { name: 'Qualität' }).getByRole('radio', { name: 'Hoch' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /Bild-Einstellungen/ })).toContainText('1536×1024 · 2 Bilder · Hoch');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('Ein roter Fuchs im Schnee');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator('.ai-gen-grid.is-many .ai-gen-image')).toHaveCount(2);
  await expect(answer.locator('.ai-gen-meta')).toContainText('GPT Image E2E');
  expect((await imageLast()).openai.body).toMatchObject({ model: 'gpt-image-1', prompt: 'Ein roter Fuchs im Schnee', size: '1536x1024', n: 2, quality: 'high' });
  await answer.getByRole('button', { name: 'Prompt anzeigen' }).click();
  await expect(answer.locator('.ai-gen-prompt')).toContainText('Ein roter Fuchs im Schnee');
  // The next request would edit the last picture (the model edits): a chip says so, × makes a new one.
  await expect(page.locator('.ai-img-ref')).toContainText('Bearbeitet dieses Bild');
  await page.getByRole('button', { name: 'Neues Bild statt Bearbeitung' }).click();
  await expect(page.locator('.ai-img-ref')).toHaveCount(0);

  await answer.locator('.ai-gen-image-open').first().click();
  const box = page.getByRole('dialog', { name: 'Großansicht' });
  await expect(box).toContainText('Ein roter Fuchs im Schnee');
  await expect(box).toContainText('1536×1024');
  await page.keyboard.press('ArrowRight');
  await expect(box.locator('.ai-lightbox-pic img')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
});

test('the mask editor repaints a marked area: the edit becomes a question in the chat', async () => {
  const answer = page.locator('.ai-msg-assistant').last();
  const answers = await page.locator('.ai-msg-assistant').count();
  await answer.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Bild bearbeiten' });
  const canvas = editor.getByLabel('Maske malen');
  await expect(canvas).toBeVisible();
  const r = (await canvas.boundingBox())!;
  await page.mouse.move(r.x + r.width * 0.2, r.y + r.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width * 0.7, r.y + r.height * 0.4, { steps: 8 });
  await page.mouse.up();
  await editor.getByLabel('Anweisung').fill('Nordlichter am Himmel');
  await editor.getByRole('button', { name: 'Neu malen' }).click();
  await expect(editor).toHaveCount(0);
  // The edit is a new question with its own answer (not the one before).
  await expect(page.locator('.ai-msg-assistant')).toHaveCount(answers + 1);
  const edit = page.locator('.ai-msg-assistant').last();
  await expect(edit).toHaveAttribute('data-status', 'done');
  await expect(page.locator('.ai-msg-user').last()).toContainText('Nordlichter am Himmel');
  const last = (await imageLast()).openai;
  expect(last.path).toBe('edits');
  expect(last.files.mask[0]).toMatchObject({ type: 'image/png', alpha: true });
  expect(last.files.image[0]).toMatchObject({ width: 1536, height: 1024 });
});

test('saves a picture into a vault from the large view', async () => {
  await page.locator('.ai-msg-assistant').last().locator('.ai-gen-image-open').first().click();
  await page.getByRole('dialog', { name: 'Großansicht' }).getByRole('button', { name: 'In Vault speichern' }).click();
  const dlg = page.getByRole('dialog', { name: 'In Vault speichern' });
  await dlg.getByLabel('Vault').selectOption({ label: 'Bilder 2170' });
  await dlg.getByLabel('Ordner').fill('KI-Bilder');
  await dlg.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText(/Gespeichert: KI-Bilder\//)).toBeVisible();
  await page.keyboard.press('Escape');
  const tree = await api.get(`/vaults/${vault}/tree`);
  expect(JSON.stringify(tree)).toContain('KI-Bilder/nordlichter-am-himmel-1.png');
});

test('a chat model makes a picture with the image tool, after the OK', async () => {
  await page.goto('/#/ai');
  await pickModel('Chat Bilder E2E');
  await page.locator('.ai-tools-chip').click();
  await expect(page.locator('.ai-mcp-row[data-tool="images"]')).toContainText('Bilder erzeugen');
  await page.keyboard.press('Escape');
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('ruf image_generate {"prompt":"Eine gelbe Straßenbahn","aspect":"16:9"}');
  await input.press('Enter');
  const answer = page.locator('.ai-msg-assistant').last();
  const card = answer.locator('.ai-approval');
  await expect(card).toContainText('image_generate');
  await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
  await expect(answer).toHaveAttribute('data-status', 'done');
  await expect(answer.locator('.ai-gen-image')).toHaveCount(1);
  await expect(answer).toContainText('Bild erzeugt mit GPT Image E2E');
});

// 2.23: the gallery became the library "Dateien" (pictures under the chip "Bilder"; the search finds prompts too).
test('the gallery lists, searches and makes pictures without a chat', async () => {
  await page.getByRole('button', { name: 'Dateien', exact: true }).first().click();
  await expect(page).toHaveURL(/#\/ai\/dateien/);
  await page.getByRole('tab', { name: /Bilder/ }).click();
  await expect(page.locator('.ai-lib-card').first()).toBeVisible();
  await page.getByLabel('Dateien durchsuchen').fill('Straßenbahn');
  await expect(page.locator('.ai-lib-card')).toHaveCount(1);
  await page.getByLabel('Dateien durchsuchen').fill('');
  await page.getByRole('button', { name: 'Neues Bild' }).click();
  const dlg = page.getByRole('dialog', { name: 'Bild erzeugen' });
  await dlg.getByLabel('Beschreibung des Bildes').fill('Ein Leuchtturm bei Nacht');
  await dlg.getByRole('radiogroup', { name: 'Seitenverhältnis' }).getByRole('radio', { name: '9:16' }).click();
  await dlg.getByRole('button', { name: 'Erzeugen' }).click();
  // The new picture opens in the large view and is in the gallery.
  await expect(page.getByRole('dialog', { name: 'Großansicht' })).toContainText('Ein Leuchtturm bei Nacht');
  expect((await imageLast()).openai.body.size).toBe('1024x1536');
  await page.keyboard.press('Escape');
  await expect(page.locator('.ai-lib-card', { hasText: /leuchtturm/i })).not.toHaveCount(0);
});

test('"Bild daraus erzeugen" in a note puts the picture into the note', async () => {
  await page.goto(`/#/vault/${vault}/Garten.md`);
  const line = page.locator('.cm-line', { hasText: 'Gewächshaus' });
  await line.click({ clickCount: 3 });
  await line.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Ask AI/ }).hover();
  await page.getByRole('menuitem', { name: 'Bild daraus erzeugen …' }).click();
  const dlg = page.getByRole('dialog', { name: 'Bild erzeugen' });
  await expect(dlg.getByLabel('Beschreibung des Bildes')).toHaveValue(/Gewächshaus voller Tomaten/);
  await dlg.getByRole('button', { name: 'Erzeugen' }).click();
  await expect(dlg).toHaveCount(0);
  await expect.poll(async () => (await page.request.get(`/api/v1/vaults/${vault}/content?path=Garten.md`)).text(), { timeout: 10_000 }).toContain('![[ein-gewachshaus-voller-tomaten-1.png]]');
});

test('"Mit KI bearbeiten" on a picture of the vault keeps the original and adds the result', async () => {
  await page.locator('[data-path="Fotos"]').click();
  await page.locator('[data-path="Fotos/beet.png"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Mit KI bearbeiten …' }).click();
  const editor = page.getByRole('dialog', { name: 'Bild bearbeiten' });
  await editor.getByLabel('Anweisung').fill('Sonnenblumen');
  await editor.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
  await expect(editor).toHaveCount(0, { timeout: 10_000 });
  await expect(page.locator('[data-path="Fotos/beet (KI).png"]')).toBeVisible();
  await expect(page.locator('[data-path="Fotos/beet.png"]')).toBeVisible();
  expect((await imageLast()).openai.path).toBe('edits');
});

test('administration: image settings, the image badge and the default image model', async () => {
  await page.goto('/#/admin/ki/bilder');
  await expect(page.getByText('Bildgenerierung aktivieren')).toBeVisible();
  // The image models are in the list of models (own page since beta.4).
  await page.getByRole('button', { name: 'Verbindungen & Modelle' }).click();
  const row = page.locator('tr[data-model="gpt-image-1"]').filter({ hasText: 'GPT Image E2E' });
  await expect(row.locator('.badge-image')).toContainText('Bild');
  await row.getByRole('button', { name: /als Standard-Bildmodell/ }).click();
  await expect.poll(async () => (await api.get('/admin/ai')).settings.imageGen.defaultModel).not.toBe('');
  await row.getByRole('button', { name: /einstellen/ }).click();
  const dlg = page.getByRole('dialog', { name: 'GPT Image E2E' });
  await expect(dlg.getByText('Standardwerte neuer Bilder')).toBeVisible();
  await expect(dlg.getByText('Kann Bilder sehen')).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Fertig' }).click();
  await api.put('/admin/ai/settings', { imageGen: { defaultModel: '' } });
});
