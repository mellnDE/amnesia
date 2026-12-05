import path from 'node:path';
import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.18.0-beta.5 (L-32): a short sound into the AI's voice does not cut it. The fake microphone plays a question,
 * then – while the answer is spoken – a short "Ja, genau." (e2e/fixtures/live-mhm.wav). Before, every sound of 320 ms
 * stopped the answer; now the server hears it and lets the voice go on.
 */

const admin = seed.admin;
test.use({
  launchOptions: {
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.resolve('e2e/fixtures/live-mhm.wav')}`, '--autoplay-policy=no-user-gesture-required'],
  },
});

const CSRF = { 'X-Requested-With': 'vault' };
const LONG = 'Erzähl mir bitte ausführlich etwas über den Rhein, über seine Quelle in den Alpen, den Bodensee, den Rheinfall bei Schaffhausen, die Burgen am Mittelrhein, die Loreley, die großen Städte Köln und Düsseldorf und die Mündung in die Nordsee.';

test('a short "Ja, genau." into the voice does not cut the answer (beta.5, L-32)', async ({ browser, request }) => {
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
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock Mhm', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  const model = models.find((m) => m.modelId === 'mock-vision')!;
  try {
    await api.patch(`/admin/ai/models/${model.id}`, { enabled: true, vision: true, isDefault: true });
    await api.patch('/auth/me/settings', { ai: { defaultModel: model.id, liveCaptions: true } });
    // Then silence: the fake microphone keeps going, and under load (parallel run) its next default text
    // („Testfrage n …“) came while the answer still played and counted as a question of its own.
    await api.post('/_test/voice/next', { texts: [LONG, 'Ja, genau.', ...Array(20).fill('')], reset: true });
    await page.goto('/#/ai');
    await page.getByRole('button', { name: 'Live-Gespräch starten' }).click();
    const overlay = page.getByRole('dialog', { name: 'Live-Modus' });
    await expect(overlay.locator('.ai-status-word')).toHaveText('Spricht …', { timeout: 25_000 });
    // The short "Ja, genau." came and was heard by the server…
    await expect.poll(async () => ((await api.get('/_test/voice/last')).transcriptions as unknown[]).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    // …and the voice goes on: nothing crossed out, still speaking.
    await page.waitForTimeout(800);
    await expect(overlay.locator('.live-cut')).toHaveCount(0);
    await expect(overlay.locator('.ai-status-word')).toHaveText('Spricht …');
    // Stored: one question, its answer not interrupted (before: cut, and "Ja, genau." became a question of its own).
    await page.waitForTimeout(1500);
    const chatId = new URL(page.url()).hash.split('/').pop()!;
    const messages = (await api.get(`/ai/chats/${chatId}`)).chat.messages as { role: string; content: string; extra?: any }[];
    expect(messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([LONG]);
    expect(messages.find((m) => m.role === 'assistant')?.extra?.live?.interrupted).toBeFalsy();
    await overlay.getByRole('button', { name: 'Live-Modus beenden' }).click();
  } finally {
    await api.post('/_test/voice/next', { texts: [], reset: true });
    await page.request.delete(`/api/v1/admin/ai/connections/${conn.id}`, { headers: CSRF });
    await api.put('/admin/ai/settings', { voice: { fillers: true, backchannels: true } });
  }
  await ctx.close();
});
