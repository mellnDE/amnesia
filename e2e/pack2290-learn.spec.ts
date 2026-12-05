import { expect, test, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.29 (L-1 to L-4): a wrong quiz answer in a lesson comes back on the practice page ("Üben" in the top bar with the
 * number due), XP and streak in the course header, the tutor's hints (mock AI), a code exercise run and checked in the
 * sandbox (the lesson is done, +XP).
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let vault = '';
const api = {
  get: async (url: string) => (await page.request.get(`/api/v1${url}`)).json(),
  post: async (url: string, data: unknown = {}) => (await page.request.post(`/api/v1${url}`, { headers: CSRF, data })).json(),
  patch: async (url: string, data: unknown) => (await page.request.patch(`/api/v1${url}`, { headers: CSRF, data })).json(),
  put: (url: string, data: unknown) => page.request.put(`/api/v1${url}`, { headers: CSRF, data }),
  del: (url: string) => page.request.delete(`/api/v1${url}`, { headers: CSRF }),
};

const QUIZ = { title: 'Quiz', body: [{ type: 'quiz', var: 'q', questions: [{ question: 'Hauptstadt von Italien 2290?', options: ['Rom', 'Mailand'], answer: 'Rom' }] }] };
const CODE = {
  body: [{ type: 'exercise', var: 'e', title: 'Summe 2290', task: 'Schreibe `summe(a, b)`.', code: 'def summe(a, b):\n    pass\n', tests: 'assert summe(2, 3) == 5', solution: 'def summe(a, b):\n    return a + b\n' }],
};

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await (await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'de-DE' })).newPage();
  page.on('pageerror', (e) => {
    throw e;
  });
  await page.goto('/');
  await page.getByLabel('Benutzername').fill(admin.username);
  await page.getByLabel('Passwort').fill(admin.password);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await expect(page.getByRole('heading', { name: 'Meine Vaults' })).toBeVisible();
  const base = new URL('/api/v1/_test', page.url()).href;
  const conn = (await api.post('/admin/ai/connections', { name: 'Mock 2290', type: 'openai', baseUrl: `${base}/llm` })).connection;
  const models = (await api.post(`/admin/ai/connections/${conn.id}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await api.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, tools: { codeEnabled: true } });
  vault = (await api.post('/vaults', { name: 'Lernen 2290' })).vault.id;
  await api.post(`/vaults/${vault}/files`, { path: '01 Start/01 Quiz.md', type: 'file', content: `# Quiz\n\n\`\`\`vault-ui\n${JSON.stringify(QUIZ)}\n\`\`\`\n` });
  await api.post(`/vaults/${vault}/files`, { path: '01 Start/02 Code.md', type: 'file', content: `# Code\n\nEine Übung.\n\n\`\`\`vault-ui\n${JSON.stringify(CODE)}\n\`\`\`\n` });
  await api.put(`/vaults/${vault}/settings`, { course: { enabled: true } });
});

test.afterAll(async () => {
  await api.del(`/vaults/${vault}`);
  const s = await api.get('/admin/ai');
  for (const c of s.connections.filter((c: { name: string }) => c.name === 'Mock 2290')) await api.del(`/admin/ai/connections/${c.id}`);
});

test('a wrong answer comes back on the practice page; the top bar counts it; XP in the course header', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/01 Quiz.md')}`);
  const quiz = page.locator('.course-page .iu-quiz');
  await quiz.getByText('Mailand', { exact: true }).click();
  await quiz.getByRole('button', { name: 'Auswerten' }).click();
  await expect(quiz.getByRole('status')).toHaveText('0 von 1 Punkten');
  // Saved and evaluated by the server: one item due.
  await expect.poll(async () => (await api.get('/courses/learn')).due).toBe(1);
  await page.goto('/#/');
  // 2.30 (B): "Lernen" carries the count; practice is its tab "Üben" (with the count too).
  const button = page.getByRole('button', { name: 'Lernen – 1 zum Üben fällig' });
  await expect(button).toBeVisible();
  await button.click();
  await expect(page).toHaveURL(/#\/learn$/);
  await page.getByRole('tab', { name: /Üben/ }).click();
  await expect(page).toHaveURL(/#\/learn\/practice$/);
  const card = page.locator('.learn-card');
  await expect(card).toContainText('Lernen 2290 › Quiz');
  await card.getByText('Rom', { exact: true }).click();
  await card.getByRole('button', { name: 'Prüfen' }).click();
  await expect(card.locator('.iu-quiz')).toContainText('Richtig');
  await expect(card.locator('.learn-result')).toContainText('Richtig – kommt später wieder');
  await expect(card.locator('.learn-result')).toContainText('+2 XP');
  await card.getByRole('button', { name: 'Weiter' }).click();
  await expect(card).toContainText('Runde geschafft');
  await expect(card).toContainText('1 richtig, 0 noch nicht');
  // Streak today; the badges.
  await expect(page.locator('.learn-stat.is-hot')).toContainText('1 Tag');
  await expect(page.locator('.learn-badges li')).toHaveCount(11);
  // Switched off: no XP and streak.
  await page.getByLabel('XP und Serie zeigen').uncheck();
  await expect(page.locator('.learn-summary')).toHaveCount(0);
  await page.getByLabel('XP und Serie zeigen').check();
  await expect(page.locator('.learn-summary')).toBeVisible();
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/01 Quiz.md')}`);
  await expect(page.locator('.learn-chip')).toContainText('2 XP');
});

test('the tutor: two hints, then the solution', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/01 Quiz.md')}`);
  await page.getByRole('button', { name: 'Hilfe', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'Lernhilfe' });
  await expect(panel.getByRole('button', { name: 'Lösung zeigen' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Hinweis', exact: true }).click();
  await expect(panel.locator('.tutor-hint')).toContainText('Hinweis 1');
  await panel.getByRole('button', { name: 'Weiterer Hinweis' }).click();
  await expect(panel.locator('.tutor-hint').nth(1)).toContainText('Hinweis 2');
  await panel.getByRole('button', { name: 'Lösung zeigen' }).click();
  await expect(panel.locator('.tutor-hint.is-solution')).toContainText('Schritt für Schritt');
  await panel.getByRole('button', { name: 'Schließen' }).click();
  await expect(panel).toHaveCount(0);
});

test('a code exercise: run, a failing check, the solution, a passing check marks the lesson done', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/02 Code.md')}`);
  const ex = page.locator('.course-page .iu-exercise');
  await expect(ex).toContainText('Summe 2290');
  const code = ex.getByLabel('Dein Code');
  await code.fill('print(6 * 7)');
  await ex.getByRole('button', { name: 'Ausführen' }).click();
  await expect(ex.locator('.iu-exercise-out')).toContainText('42');
  await code.fill('def summe(a, b):\n    return a - b\n');
  await ex.getByRole('button', { name: 'Prüfen' }).click();
  await expect(ex.locator('.iu-exercise-out')).toContainText('Noch nicht – ein Test schlägt fehl');
  await ex.getByRole('button', { name: 'Lösung zeigen' }).click();
  await expect(ex.locator('.iu-exercise-solution')).toContainText('return a + b');
  // "Hilfe" of the exercise opens the tutor with the task and the code.
  await ex.getByRole('button', { name: 'Hilfe' }).click();
  const panel = page.getByRole('complementary', { name: 'Lernhilfe' });
  await expect(panel.getByLabel('Wobei hängst du?')).toHaveValue(/Summe 2290/);
  await expect(panel.getByLabel('Dein Ansatz (freiwillig)')).toHaveValue(/return a - b/);
  await panel.getByRole('button', { name: 'Schließen' }).click();
  await code.fill('def summe(a, b):\n    return a + b\n');
  await ex.getByRole('button', { name: 'Prüfen' }).click();
  await expect(ex.locator('.iu-exercise-out')).toContainText('Alle Tests bestanden');
  await expect(ex).toContainText('bestanden');
  await expect(page.locator('.course-lesson-title')).toContainText('Erledigt');
  // Kept after a reload.
  await page.reload();
  await expect(page.locator('.course-page .iu-exercise')).toHaveClass(/is-passed/);
});
