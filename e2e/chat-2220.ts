import { expect, type Browser, type Page } from '@playwright/test';
import seed from '../dev/seed.example.json' with { type: 'json' };

/** Shared setup of the 2.22 chat specs (queue, interrupt, goals): sign-in, a mock connection, chats, cleanup. */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
export const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

export interface Ctx {
  page: Page;
  modelId: string;
  chats: string[];
  connection: string;
}

export const apiOf = (page: Page) => ({
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: (url: string, data: unknown) => page.request.patch(`/api/v1${url}`, { headers: CSRF, data }),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
});

/** Signs in, makes the mock connection `name` with `mock-model` enabled and resets the settings these specs depend on. */
export async function setup(browser: Browser, request: { get: (u: string) => Promise<any>; post: (u: string, o: unknown) => Promise<unknown> }, name: string, viewport = { width: 1400, height: 900 }): Promise<Ctx> {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  const page = await (await browser.newContext({ viewport, locale: 'de-DE' })).newPage();
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  const api = apiOf(page);
  // All specs share one admin: earlier specs may have used up the AI limit or changed the settings.
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, automation: { goals: true, maxGoalTurns: 30 } });
  await api.patch('/auth/me/settings', { ai: { enterSends: true, enterWhileBusy: 'queue', goalTurns: 10 } });
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name, type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  const model = models.find((m) => m.modelId === 'mock-model')!;
  await api.patch(`/admin/ai/models/${model.id}`, { enabled: true });
  return { page, modelId: model.id, chats: [], connection: conn.id };
}

export async function cleanup(ctx: Ctx | undefined) {
  if (!ctx) return;
  const api = apiOf(ctx.page);
  for (const id of ctx.chats) await api.del(`/ai/chats/${id}`);
  await api.del(`/admin/ai/connections/${ctx.connection}`);
  await api.patch('/auth/me/settings', { ai: { enterWhileBusy: 'queue', goalTurns: 10 } });
}

/** A new chat with the mock model, opened in the AI mode. */
export async function openNewChat(ctx: Ctx, title: string) {
  const chat = (await apiOf(ctx.page).post('/ai/chats', { title, modelId: ctx.modelId })).chat;
  ctx.chats.push(chat.id);
  await ctx.page.goto(`/#/ai/${chat.id}`);
  await expect(ctx.page.getByLabel('Nachricht an die KI')).toBeVisible();
  return chat.id as string;
}

/** Starts the slow answer of the mock ("langsam": about 20 s) and waits until it writes. */
export async function startSlow(page: Page, text = 'Erzähl bitte langsam') {
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill(text);
  await input.press('Enter');
  await expect(page.locator('.ai-msg-assistant.is-streaming .ai-markdown')).toContainText('weiter');
}
