import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.26 (T5): the course view. The AI creates a course with one approval card (outline); the vault opens from the
 * start page as a course; quizzes keep each reader's answers (the note stays as it is); "Erledigt, weiter" leads on;
 * another member has their own progress; "Bearbeiten" goes to the workspace and back.
 */

const admin = seed.admin;
const lena = seed.users[0];
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let conn = '';
let vault = '';
let defaultModelBefore: string | null = null;
let before = new Set<string>();
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

async function login(browser: Browser, user: { username: string; password: string }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'de-DE' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => {
    throw e;
  });
  await p.goto('/');
  await p.getByLabel('Benutzername').fill(user.username);
  await p.getByLabel('Passwort').fill(user.password);
  await p.getByRole('button', { name: 'Anmelden' }).click();
  await expect(p.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  return p;
}

const QUIZ = '```vault-ui\n' + JSON.stringify({ title: 'Kurzer Check', body: [{ type: 'quiz', var: 'q', questions: [{ question: 'Wie viele Geräte passen in ein /26-Netz?', options: ['30', '62', '126'], answer: '62' }] }] }) + '\n```';
const COURSE = {
  name: 'Kurs 2260 Netzwerke',
  intro: 'Willkommen im Kurs.',
  chapters: [
    { title: 'IP-Adressen', lessons: [{ title: 'IPv4', content: 'Eine IPv4-Adresse hat 32 Bit.' }, { title: 'Quiz', content: `Teste dich:\n\n${QUIZ}` }] },
    { title: 'Routing', lessons: [{ title: 'Grundlagen', content: 'Router verbinden Netze.' }] },
  ],
};

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser, admin);
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, tools: { vaultEnabled: true, vaultWriteEnabled: true } });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock 2260 Kurs', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  defaultModelBefore = (await api.get('/auth/me/settings')).settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models.find((m) => m.modelId === 'mock-model')!.id, toolsVault: true } });
  before = new Set(((await api.get('/ai/chats')).chats as { id: string }[]).map((c) => c.id));
  const users = (await api.get('/admin/users')).users as { username: string }[];
  if (!users.some((u) => u.username === lena.username)) await api.post('/admin/users', { username: lena.username, password: lena.password, displayName: lena.displayName });
});

test.afterAll(async () => {
  if (vault) await api.del(`/vaults/${vault}`);
  for (const c of (await api.get('/ai/chats')).chats as { id: string }[]) if (!before.has(c.id)) await api.del(`/ai/chats/${c.id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore } });
  await api.del(`/admin/ai/connections/${conn}`);
});

test('the AI creates a course: one card with the outline, then a vault that is a course', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill(`ruf course_create json<<<${JSON.stringify(COURSE)}>>>`);
  await input.press('Enter');
  const card = page.getByRole('group', { name: /Freigabe für/ });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText('Kurs anlegen');
  await expect(card).toContainText('2 Kapitel, 3 Lektionen, 1 mit Quiz');
  await expect(card.locator('.ai-approval-course li')).toHaveCount(2);
  await card.getByRole('button', { name: 'Erlauben', exact: true }).click();
  await expect(page.locator('.ai-msg-assistant').last()).toHaveAttribute('data-status', 'done', { timeout: 20_000 });
  vault = ((await api.get('/vaults')).vaults as { id: string; name: string }[]).find((v) => v.name === COURSE.name)!.id;
  expect(vault).toBeTruthy();
  expect((await api.get(`/vaults/${vault}/settings`)).settings.course).toMatchObject({ enabled: true });
});

test('from the start page the vault opens as a course; the quiz keeps the reader’s answer, the note stays as it is', async () => {
  await page.goto('/#/');
  await page.getByRole('heading', { name: 'Meine Vaults' }).waitFor();
  await page.goto(`/#/vault/${vault}`);
  await expect(page).toHaveURL(new RegExp(`#/kurs/${vault}/`));
  // Where to continue: the first lesson (nothing done yet).
  await expect(page.locator('.course-lesson-title')).toHaveText('Überblick');
  await expect(page.locator('.course-nav')).toContainText('IP-Adressen');
  await expect(page.locator('.course-top-count')).toHaveText('0 von 4 · 0 %');
  await page.getByRole('button', { name: /Erledigt, weiter zu IPv4/ }).click();
  await expect(page.locator('.course-lesson-title')).toHaveText('IPv4');
  await expect(page.locator('.course-crumb')).toHaveText('IP-Adressen · Lektion 1 von 2');
  await page.locator('.course-nav-item', { hasText: 'Quiz' }).click();
  await expect(page).toHaveURL(/Quiz\.md$/);
  await page.locator('.course-page').getByText('62', { exact: true }).click();
  await page.locator('.course-page').getByRole('button', { name: 'Auswerten' }).click();
  await expect(page.locator('.course-page')).toContainText('1 von 1 Punkten');
  await expect.poll(async () => JSON.stringify((await api.get(`/vaults/${vault}/course/progress`)).items)).toContain('"score":1');
  await page.reload();
  await expect(page.locator('.course-page')).toContainText('1 von 1 Punkten');
  const note = (await page.request.get(`/api/v1/vaults/${vault}/content?path=${encodeURIComponent('01 IP-Adressen/02 Quiz.md')}`)).ok() ? await page.request.get(`/api/v1/vaults/${vault}/raw?path=${encodeURIComponent('01 IP-Adressen/02 Quiz.md')}`) : null;
  if (note) expect(await note.text()).not.toContain('"state"');
  await expect(page.locator('.course-top-count')).toHaveText('2 von 4 · 50 %');
  // 2.27: the passed quiz marked its lesson as done.
  await expect(page.locator('.course-nav-item.is-done')).toHaveCount(2);
});

test('another member has their own progress', async ({ browser }) => {
  const users = (await api.get('/admin/users')).users as { id: string; username: string }[];
  await api.put(`/vaults/${vault}/members/${users.find((u) => u.username === lena.username)!.id}`, { role: 'viewer' });
  const p = await login(browser, lena);
  await p.goto(`/#/kurs/${vault}`);
  await expect(p.locator('.course-lesson-title')).toHaveText('Überblick');
  await expect(p.locator('.course-top-count')).toHaveText('0 von 4 · 0 %');
  // A reader: no "Bearbeiten".
  await expect(p.getByRole('button', { name: 'Bearbeiten' })).toHaveCount(0);
  await p.locator('.course-nav-item', { hasText: 'Quiz' }).click();
  await expect(p.locator('.course-page')).toContainText('Wie viele Geräte');
  await expect(p.locator('.course-page')).not.toContainText('1 von 1 Punkten');
  await p.context().close();
});

test('"Bearbeiten" goes to the workspace at the lesson; the course button brings it back', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 IP-Adressen/01 IPv4.md')}`);
  await expect(page.locator('.course-lesson-title')).toHaveText('IPv4');
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await expect(page).toHaveURL(new RegExp(`#/vault/${vault}/`));
  await expect(page.locator('.cm-content')).toContainText('32 Bit');
  await page.getByRole('button', { name: 'Kurs-Ansicht' }).click();
  await expect(page).toHaveURL(new RegExp(`#/kurs/${vault}/`));
  await expect(page.locator('.course-lesson-title')).toHaveText('IPv4');
});

test('/kurs in the chat asks for a course on the topic', async () => {
  await page.goto('/#/ai');
  await page.getByRole('button', { name: 'Neuer Chat', exact: true }).click();
  const input = page.getByLabel('Nachricht an die KI');
  await input.fill('/kurs Grundlagen Python');
  await input.press('Enter');
  await expect(page.locator('.ai-msg-user').last()).toContainText('Lege mir einen Kurs (Lernpfad) zum Thema „Grundlagen Python“ an.');
});
