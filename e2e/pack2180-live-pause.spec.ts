import path from 'node:path';
import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.0-beta.5 (L-36): a breath in the middle of a question does not end the turn. The fake microphone says
 * "Erzähl mir bitte etwas über" – 1.1 s pause – "die Geschichte von Köln." (e2e/fixtures/live-atempause.wav). Before,
 * 0.8 s of silence ended the turn and the question came in two halves.
 */

const admin = seed.admin;
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve('e2e/fixtures/live-atempause.wav')}`, '--autoplay-policy=no-user-gesture-required'],
  },
});

const CSRF = { 'X-Requested-With': 'vault' };
const QUESTION = 'Erzähl mir bitte etwas über die Geschichte von Köln.';

test('a breath in the middle of a question does not end the turn (beta.5, L-36)', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE', permissions: ['microphone'] });
  const page: Page = await ctx.newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  const api = {
    get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
    post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
    patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
    put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  };
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, voice: { enabled: true, sttEngine: 'server', ttsEngine: 'server', tone: 'neutral', url: `${base}/voice/v1`, sttModel: 'mock-stt', ttsModel: 'mock-tts', voices: '', fillers: false, backchannels: false, prosody: true, routerModel: '' } });
  // Its own mock connection, removed at the end (the other live tests set up theirs).
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Pause', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  const model = models.find((m) => m.modelId === 'mock-vision')!;
  try {
    await api.patch(`/admin/ai/models/${model.id}`, { enabled: true, vision: true, isDefault: true });
    await api.patch('/auth/me/settings', { ai: { defaultModel: model.id, liveCaptions: true } });
    await api.post('/_test/voice/next', { texts: [QUESTION, 'Die zweite Hälfte.'], reset: true });
    await page.goto('/#/ai');
    await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
    const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
    await expect(overlay.locator('.ai-status-word')).toHaveText('Spricht …', { timeout: 25_000 });
    // The whole sentence (and a pause after it) is over: one utterance went to the recognition, not two halves.
    await page.waitForTimeout(5000);
    expect(((await api.get('/_test/voice/last')).transcriptions as unknown[]).length).toBe(1);
    const chatId = new URL(page.url()).hash.split('/').pop()!;
    const messages = (await api.get(`/ai/chats/${chatId}`)).chat.messages as { role: string; content: string }[];
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([QUESTION]);
    await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  } finally {
    await api.post('/_test/voice/next', { texts: [], reset: true });
    await page.request.delete(`/api/v1/admin/ai/connections/${conn.id}`, { headers: CSRF });
    await api.put('/admin/ai/settings', { voice: { fillers: true, backchannels: true } });
  }
  await ctx.close();
});
