import path from 'node:path';
import { openAppSettings } from './open-settings';
import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };
import { setWebSearch, webSearchIcon } from './web-search';

/**
 * 2.18 beta: the live voice mode in a real Chrome. Chrome's fake devices play a German question (macOS `say`,
 * e2e/fixtures/live-frage.wav: 0.5 s silence, 4.5 s speech, 3.2 s silence, looped) into the microphone and a test
 * picture into the camera; Silero VAD finds the speech in the browser, the fake speech server (AI_MOCK) recognizes
 * the queued text and speaks the mock LLM's answer as a tone. The looped question talks into the answer: barge-in.
 */

const admin = seed.admin;
test.describe.configure({ mode: 'serial' });
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve('e2e/fixtures/live-frage.wav')}`, '--autoplay-policy=no-user-gesture-required'],
  },
});

const CSRF = { 'X-Requested-With': 'vault' };
let page: Page;
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
};

async function login(browser: Browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE', permissions: ['microphone', 'camera'] });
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

const QUESTION = 'Hallo, kannst du mir bitte erklären, wie lange Koffein im Körper wirkt und warum das so ist?';

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser);
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, voice: { enabled: true, sttEngine: 'server', ttsEngine: 'server', tone: 'neutral', url: `${base}/voice/v1`, sttModel: 'mock-stt', ttsModel: 'mock-tts', voices: '', fillers: true, backchannels: true, prosody: true } });
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Live', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, vision: m.modelId === 'mock-vision', ...(m.modelId === 'mock-vision' ? { isDefault: true } : {}) });
  await api.patch('/auth/me/settings', { ai: { defaultModel: models.find((m) => m.modelId === 'mock-vision')!.id, liveCaptions: true, liveTone: true } });
  // The page loaded its settings at login; the voice label is off by default since 2.18.1 (R-9).
  await page.reload();
});

test('a spoken conversation: listening, the question, the answer as speech, an interruption, back in the chat', async () => {
  await api.post('/_test/voice/next', { texts: [QUESTION, 'Warte, und bei Entkoffeiniertem?', 'Und danach?'], reset: true });
  await page.goto('/#/ai');
  const live = page.getByRole('button', { name: 'Live-Gespräch starten' });
  await expect(live).toBeVisible();
  await live.click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  await expect(overlay).toBeVisible();
  // The galaxy listens; the browser found the speech and the end of the turn.
  await expect(overlay.locator('.ai-status-word')).toHaveText(/Hört zu|Verbindet/);
  await expect(overlay.locator('.live-transcript')).toContainText(QUESTION, { timeout: 20_000 });
  await expect(overlay.locator('.ai-status-word')).toHaveText('Spricht …', { timeout: 15_000 });
  await expect(overlay.locator('.live-transcript')).toContainText('KI');
  // The tone of the voice is shown after the first turn (still learning the baseline: "ruhig" or similar).
  await expect(overlay.locator('.ai-status-meta')).toContainText('Stimme:');
  // The fake speech server got audio of the length of the question (16 kHz WAV) and the language.
  const heard = (await api.get('/_test/voice/last')).transcriptions[0];
  expect(heard).toMatchObject({ model: 'mock-stt', language: 'de' });
  expect(heard.seconds).toBeGreaterThan(3);
  // The looped question talks into the answer: it stops, and the answer keeps only what was heard.
  const chatId = await expect
    .poll(async () => {
      const chats = (await api.get('/ai/chats')).chats as { id: string }[];
      for (const c of chats) {
        const chat = (await api.get(`/ai/chats/${c.id}`)).chat;
        if (chat.messages.some((m: any) => m.role === 'assistant' && m.extra?.live?.interrupted)) return c.id;
      }
      return null;
    }, { timeout: 30_000 })
    .not.toBeNull();
  void chatId;
  await expect(overlay.locator('.live-cut').first()).toBeVisible({ timeout: 10_000 });
  // The spoken question is stored with its tone; Escape ends the conversation and the chat shows it.
  await page.keyboard.press('Escape');
  await expect(overlay).toBeHidden();
  await expect(page.locator('.ai-msg').filter({ hasText: QUESTION }).first()).toBeVisible();
  const chats = (await api.get('/ai/chats')).chats as { id: string }[];
  const chat = (await api.get(`/ai/chats/${chats[0].id}`)).chat;
  const question = chat.messages.find((m: any) => m.role === 'user' && m.content === QUESTION);
  expect(question.extra.live).toBeTruthy();
});

test('the camera goes along: the model gets the picture of the turn', async () => {
  await api.post('/_test/voice/next', { texts: ['Was siehst du auf meinem Bild?', 'Und jetzt?', 'Noch mal?'], reset: true });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  // The session runs first (under load the click came before it, L-22).
  await expect(overlay.locator('.ai-status-word')).toHaveText('Hört zu …', { timeout: 20_000 });
  await overlay.getByRole('button', { name: 'Kamera an' }).click();
  await expect(overlay.locator('.live-cam video')).toBeVisible();
  await expect(overlay.locator('.live-transcript')).toContainText('Was siehst du auf meinem Bild?', { timeout: 25_000 });
  await expect
    .poll(async () => JSON.stringify((await api.get('/_test/llm/last')).last ?? {}).includes('image_url'), { timeout: 20_000 })
    .toBe(true);
  // Microphone off: the galaxy rests.
  await overlay.getByRole('button', { name: 'Stumm schalten' }).click();
  await expect(overlay.locator('.ai-status-word')).toHaveText('Stumm');
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
});

test('the switches of the input go along: web search on in the new chat, still on afterwards', async () => {
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, mode: 'tool' } });
  await api.post('/_test/voice/next', { texts: ['Was gibt es heute Neues?', 'Und sonst?', 'Noch was?'], reset: true });
  // Reloaded: the client config now offers the web search.
  await page.goto('/#/ai');
  await page.reload();
  await setWebSearch(page, true);
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  await expect(overlay.locator('.live-transcript')).toContainText('Was gibt es heute Neues?', { timeout: 25_000 });
  // The model can search (it said it had no internet before).
  await expect
    .poll(async () => ((await api.get('/_test/llm/last')).last?.tools ?? []).map((t: any) => t.function?.name), { timeout: 20_000 })
    .toContain('web_search');
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
  // Back in the chat the live mode started: the web search is still on.
  await expect(page.locator('.ai-msg-user').first()).toBeVisible();
  await expect(webSearchIcon(page)).toHaveCount(1);
  await setWebSearch(page, false);
  await api.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
});

test('the details show the thoughts, the tool steps, tokens and times (beta.3)', async () => {
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${base}/searxng`, fetchPages: false, mode: 'tool' } });
  await api.post('/_test/voice/next', { texts: ['Ich denk mal: werkzeug Wetter morgen?', 'Und sonst?', 'Noch was?'], reset: true });
  await page.goto('/#/ai');
  await page.reload();
  await setWebSearch(page, true);
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  // No small galaxy next to the word any more (the large one shows the state).
  await expect(overlay.locator('.live-status .ai-status-spinner')).toHaveCount(0);
  // The details open from the bar only (2.18.1, L-58): a dialog, focus inside.
  await overlay.getByRole('button', { name: 'Details', exact: true }).click();
  const details = overlay.getByRole('dialog', { name: 'Details' });
  await expect(details).toBeVisible();
  await expect(details.getByRole('button', { name: 'Details schließen' })).toBeFocused();
  const turn = details.locator('.live-turn').first();
  await expect(turn.locator('.live-turn-q')).toContainText('werkzeug Wetter morgen', { timeout: 25_000 });
  // Thoughts and the web search as in the chat (closed once the answer is done; opened here).
  const steps = turn.locator('.ai-reasoning-toggle');
  await expect(steps).toBeVisible({ timeout: 20_000 });
  if ((await steps.getAttribute('aria-expanded')) !== 'true') await steps.click();
  await expect(turn.locator('.ai-timeline')).toContainText('Gesucht nach „mock suche“');
  // Who answered and the times (the looped question may cut the answer: the times come anyway).
  await expect(turn.locator('.live-turn-model')).toContainText('mock-vision');
  await expect(turn.locator('.live-turn-stats')).toContainText('erster Ton', { timeout: 20_000 });
  await expect(turn.locator('.live-turn-stats')).toContainText('Erkennung');
  // Measured in the browser (2.34, LL-1): from the last word to the answer's voice; a sensible figure.
  const v2v = details.locator('.live-turn-stats span', { hasText: 'Stimme zu Stimme' }).first();
  await expect(v2v).toBeVisible({ timeout: 20_000 });
  const secs = Number((await v2v.textContent())!.replace(/[^\d,]/g, '').replace(',', '.'));
  expect(secs).toBeGreaterThan(0.2);
  expect(secs).toBeLessThan(30);
  // Closed again with the button of the bar.
  await overlay.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(details).toBeHidden();
  // Escape closes only the sheet, focus returns to the bar button; the conversation goes on.
  await overlay.getByRole('button', { name: 'Details', exact: true }).click();
  await expect(details).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(overlay).toBeVisible();
  await expect(overlay.getByRole('button', { name: 'Details', exact: true })).toBeFocused();
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
  await setWebSearch(page, false);
  await api.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
});

test('a fast router answers simple questions, the chosen model the hard ones (beta.3)', async () => {
  const models = (await api.get('/admin/ai')).models as { id: string; modelId: string }[];
  await api.put('/admin/ai/settings', { voice: { routerModel: models.find((m) => m.modelId === 'mock-model')!.id } });
  await api.post('/_test/voice/next', { texts: ['Hallo, wie geht es dir?', 'Erklär mir bitte, warum der Himmel blau ist.', 'Und sonst?', 'Noch was?'], reset: true });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  // The status line says who answers: the fast model for the greeting, the chosen one (mock-vision) for the hard one.
  await expect(overlay.locator('.live-answerer')).toHaveText('Schnelles Modell: mock-model', { timeout: 25_000 });
  await expect(overlay.locator('.live-answerer')).toHaveText('Ausführliches Modell: mock-vision', { timeout: 30_000 });
  // After the hard one, small talk is the fast model's again (it stayed with the big one, beta.5, L-26).
  await expect(overlay.locator('.live-answerer')).toHaveText('Schnelles Modell: mock-model', { timeout: 30_000 });
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
  await api.put('/admin/ai/settings', { voice: { routerModel: '' } });
});

test('models and tools in the conversation; a tool waits for a spoken yes (beta.4)', async () => {
  // Restored at the end: later specs (in a shard of the parallel run too) expect the admin's vault tools as before.
  const { vaultEnabled, vaultWriteEnabled } = (await api.get('/admin/ai')).settings.tools;
  await api.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
  await api.post('/_test/voice/next', { texts: ['Hallo, wie geht es dir?', 'Hallo nochmal.', 'Und noch was?', 'Und dann?'], reset: true });
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  // One sheet (variant B): the models of the conversation, thinking, the tools.
  await overlay.getByRole('button', { name: 'Einstellungen des Gesprächs' }).click();
  const sheet = overlay.getByRole('dialog', { name: 'Einstellungen des Gesprächs' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByLabel('Ausführliches Modell')).toHaveValue(/.+/);
  // The same rows as the settings (L-50/L-58): focus starts on the first one; the pause as a segmented control.
  await expect(sheet.getByLabel('Ausführliches Modell')).toBeFocused();
  await expect(sheet.getByRole('radiogroup', { name: 'Wartezeit nach dem Sprechen' }).getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'true');
  await expect(sheet).toContainText('Werkzeuge im Gespräch');
  await expect(sheet.locator('[data-tool="vault"]')).toBeVisible();
  // Another thorough model: the next answer comes from it (the details say who answered).
  await sheet.getByLabel('Ausführliches Modell').selectOption({ label: 'mock-model' });
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await overlay.getByRole('button', { name: 'Details', exact: true }).click();
  const details = overlay.getByRole('dialog', { name: 'Details' });
  await expect(details.locator('.live-turn-model').filter({ hasText: 'mock-model' }).first()).toBeVisible({ timeout: 40_000 });
  await overlay.getByRole('button', { name: 'Details', exact: true }).click();
  // A tool switched off in the sheet is not offered with the next question.
  await overlay.getByRole('button', { name: 'Einstellungen des Gesprächs' }).click();
  await sheet.getByRole('switch', { name: 'Notizen der Vaults' }).uncheck({ force: true });
  await page.keyboard.press('Escape');
  const asked = (await api.get('/_test/llm/last')).last?.messages?.length ?? 0;
  await expect.poll(async () => (await api.get('/_test/llm/last')).last?.messages?.length ?? 0, { timeout: 40_000 }).toBeGreaterThan(asked);
  const tools = ((await api.get('/_test/llm/last')).last?.tools ?? []).map((x: { function?: { name: string } }) => x.function?.name);
  expect(tools.some((n: string) => n?.startsWith('vault_'))).toBe(false);
  // The switches are those of the input: on again for what follows.
  await overlay.getByRole('button', { name: 'Einstellungen des Gesprächs' }).click();
  await sheet.getByRole('switch', { name: 'Notizen der Vaults' }).check({ force: true });
  await page.keyboard.press('Escape');
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
  // A tool that waits for the OK: the card of the chat, said aloud, and the spoken yes decides. The fake microphone
  // starts its next loop while „Sag einfach ja oder nein“ still plays: a „Ja“ begun there may be the AI's own echo
  // and is ignored (2.18.1, R-13/M1′); the repeated „Ja“ after the question decides.
  await api.post('/_test/voice/next', { texts: ['ruf vault_create {"name":"E2E Einkauf"}', 'Ja.', 'Ja.', 'Wie geht es weiter?', 'Und dann?'], reset: true });
  await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const card = overlay.locator('.live-approval');
  await expect(card).toContainText('Vault anlegen', { timeout: 30_000 });
  await expect(card).toContainText('Möchte den Vault „E2E Einkauf“ anlegen.');
  await expect(card).toContainText('Oder sag „ja“ bzw. „nein“');
  await expect(card).toBeHidden({ timeout: 30_000 });
  await expect.poll(async () => ((await api.get('/vaults')).vaults as { name: string }[]).some((v) => v.name === 'E2E Einkauf'), { timeout: 15_000 }).toBe(true);
  await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(overlay).toBeHidden();
  await api.put('/admin/ai/settings', { tools: { vaultEnabled, vaultWriteEnabled } });
  await api.post('/_test/voice/next', { texts: [], reset: true });
});

test('the AI tab has a register: pages with their own address, on the phone a list first (beta.4)', async () => {
  await page.goto('/#/admin');
  await page.getByRole('tab', { name: 'Ask AI', exact: true }).click();
  await expect(page).toHaveURL(/#\/admin\/ki$/);
  const nav = page.getByRole('navigation', { name: 'Bereiche' });
  await expect(nav.getByRole('button', { name: 'Allgemein' })).toHaveAttribute('aria-current', 'page');
  await expect(nav).toContainText('Grundlagen');
  await expect(page.getByRole('heading', { name: 'Standardverhalten' })).toBeVisible();
  await nav.getByRole('button', { name: 'Live-Modus' }).click();
  await expect(page).toHaveURL(/#\/admin\/ki\/live$/);
  await expect(page.getByRole('heading', { name: 'Live-Modus', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Standardverhalten' })).toHaveCount(0);
  // From another tab, the address opens the page.
  await page.getByRole('tab', { name: 'Benutzer', exact: true }).click();
  await page.goto('/#/admin/ki/websuche');
  await expect(page.getByLabel('Art der Websuche')).toBeVisible();
  // Phone: the page, "Alle Bereiche" shows the list.
  await page.setViewportSize({ width: 390, height: 820 });
  await page.getByRole('button', { name: 'Alle Bereiche' }).click();
  await expect(nav).toBeVisible();
  await nav.getByRole('button', { name: 'Statistik' }).click();
  await expect(page.locator('.ai-stats')).toBeVisible();
  await expect(nav).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 860 });
});

test('the admin sets it up and tests the speech service', async () => {
  await page.goto('/#/admin/ki/live');
  await expect(page.getByRole('heading', { name: 'Live-Modus', exact: true })).toBeVisible();
  // Each block has its own test (L-1: one silent test at the bottom looked like a placeholder).
  await page.getByRole('button', { name: 'Spracherkennung testen' }).click();
  await expect(page.getByText(/Erkannt: „.+“ in \d+ m?s\. Läuft auf: .*mock-stt/)).toBeVisible();
  const played = page.waitForResponse((r) => r.url().includes('/admin/ai/live/test'));
  await page.getByRole('button', { name: 'Sprachausgabe testen' }).click();
  expect(((await (await played).json()) as { audio?: string }).audio).toMatch(/^data:audio\/wav;base64,/);
  await expect(page.getByText(/Erster Ton nach \d+ m?s, fertig nach .* Läuft auf: .*mock-tts\./)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sprachausgabe testen' })).toBeEnabled({ timeout: 10_000 });
  // Built in: the voices to load show up with their size; back to the speech server.
  // 2.18.1 (W-8): where it runs is a segmented control.
  const output = page.getByRole('radiogroup', { name: 'Sprachausgabe läuft' });
  await output.getByRole('radio', { name: 'Eingebaut' }).click();
  await expect(page.getByText('Piper-Stimmen auf dem Prozessor', { exact: false })).toBeVisible();
  await expect(page.getByText('Thorsten (mit Gefühl)', { exact: true })).toBeVisible();
  await expect(page.getByText(/Nicht geladen \(80 MB/)).toBeVisible();
  await output.getByRole('radio', { name: 'Sprachdienst' }).click();
  await expect(page.getByLabel('Modell für Sprachausgabe')).toBeVisible();
  // What the speech server offers (beta.3): asked by itself, the voices to tick, suggestions for the model.
  await expect(page.getByText('2 Modelle · 3 Stimmen · 2 Sprachen · vom Dienst')).toBeVisible();
  await expect(page.locator('#live-tts-models option')).toHaveCount(2);
  await page.getByRole('checkbox', { name: 'kerstin' }).check();
  await page.getByRole('checkbox', { name: 'eva' }).check();
  await page.getByLabel('Standardstimme').selectOption('eva');
  await expect.poll(async () => (await api.get('/admin/ai')).settings.voice.voices).toBe('eva, kerstin');
  await api.put('/admin/ai/settings', { voice: { voices: '' } });
});

test('a user listens to the voice before talking', async () => {
  await page.goto('/#/ai');
  await openAppSettings(page);
  // 2.18.1: Ask AI has sub-pages; the voice is on "Live-Modus".
  await page.locator('.settings-nav').getByRole('button', { name: 'Live-Modus' }).click();
  const listen = page.getByRole('button', { name: 'Probehören' });
  await listen.scrollIntoViewIfNeeded();
  const preview = page.waitForResponse((r) => r.url().includes('/ai/live/preview'));
  await listen.click();
  const res = await preview;
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('audio/wav');
  await expect(listen).toBeEnabled({ timeout: 10_000 });
  await page.keyboard.press('Escape');
});

test('in a vault the conversation stays in the AI panel next to the note, with the note and a selection (beta.5, L-25, L-30)', async () => {
  const vault = (await api.post('/vaults', { name: 'Live im Panel' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: 'Rosen.md', type: 'file', content: '# Rosen\n\nDie Rosen brauchen im Herbst einen leichten Rückschnitt.\n\nLavendel\n' });
  await api.post('/_test/voice/next', { texts: ['Was steht in meiner Notiz?', 'Und sonst?', 'Danke.'], reset: true });
  await page.goto(`/#/vault/${vault}/Rosen.md`);
  await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Ask AI' });
  // A word selected in the note goes along with the next spoken question.
  await page.locator('.cm-content').getByText('Lavendel', { exact: true }).dblclick();
  await panel.getByRole('button', { name: 'Live-Gespräch starten' }).click();
  const stage = panel.getByRole('region', { name: 'Live-Modus' });
  await expect(stage).toBeVisible();
  // Not full screen, not the AI view: the note stays.
  await expect(page.getByRole('dialog', { name: 'Live-Modus' })).toHaveCount(0);
  await expect(page.locator('.cm-content')).toContainText('Lavendel');
  expect(page.url()).toContain('/vault/');
  await expect(stage.locator('.live-transcript')).toContainText('Was steht in meiner Notiz?', { timeout: 20_000 });
  await expect(stage.locator('.live-transcript')).toContainText('KI', { timeout: 15_000 });
  // The question was stored with the note and the selection.
  const chats = (await api.get('/ai/chats')).chats as { id: string }[];
  const found = await (async () => {
    for (const c of chats) {
      const q = ((await api.get(`/ai/chats/${c.id}`)).chat.messages as { role: string; content: string; extra?: any }[]).find((m) => m.role === 'user' && m.content === 'Was steht in meiner Notiz?');
      if (q) return q;
    }
  })();
  expect(found?.extra?.context).toMatchObject({ vaultId: vault, path: 'Rosen.md', selection: 'Lavendel' });
  // Full screen and back into the panel.
  await stage.getByRole('button', { name: 'Vollbild' }).click();
  const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
  await expect(overlay).toBeVisible();
  await overlay.getByRole('button', { name: 'Zurück ins Panel' }).click();
  await expect(overlay).toHaveCount(0);
  await expect(stage).toBeVisible();
  await stage.getByRole('button', { name: 'Live-Modus beenden' }).click();
  await expect(stage).toHaveCount(0);
  // The input is back.
  await expect(panel.getByRole('button', { name: 'Live-Gespräch starten' })).toBeVisible();
});
