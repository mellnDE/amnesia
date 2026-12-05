import { expect, test, type Browser, type Page } from './pw';
import seed from '../dev/seed.example.json' with { type: 'json' };

/**
 * 2.27: the course module again – a course opens from the start page straight as a course (its own loading frame, no
 * workspace in between), quizzes with typed answers one at a time and a total at the end (kept, the lesson done by
 * itself), the question text inside its box, a reset that empties the quizzes, the learning path matched with the
 * reader's courses ("Mit KI erstellen" asks for a course), the phone drawer with Escape.
 */

const admin = seed.admin;
const CSRF = { 'X-Requested-With': 'vault' };
test.describe.configure({ mode: 'serial' });

let page: Page;
let vault = '';
let linux = '';
let conn = '';
let defaultModelBefore: string | null = null;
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

const block = (spec: unknown) => '```vault-ui\n' + JSON.stringify(spec) + '\n```';
const LONG = 'Mit welchem Befehl listest du alle laufenden Container auf, und welche Option zeigt zusätzlich auch die beendeten Container an, die noch nicht gelöscht wurden?';

async function makeCourse(name: string, files: Record<string, string>, course: Record<string, unknown>) {
  const id = (await api.post('/vaults', { name })).vault.id as string;
  for (const f of new Set(Object.keys(files).filter((p) => p.includes('/')).map((p) => p.split('/')[0]))) await api.post(`/vaults/${id}/files`, { path: f, type: 'folder' });
  for (const [path, content] of Object.entries(files)) await api.post(`/vaults/${id}/files`, { path, type: 'file', content });
  await api.put(`/vaults/${id}/settings`, { course: { enabled: true, ...course } });
  return id;
}

test.beforeAll(async ({ browser, request }) => {
  const info = await (await request.get('/api/v1/info')).json();
  if (info.setupRequired) await request.post('/api/v1/setup', { headers: CSRF, data: { username: admin.username, password: admin.password } });
  page = await login(browser, admin);
  // A model, so the chat has its input ("Mit KI erstellen").
  const base = new URL('/api/v1/_test', page.url()).href;
  await api.put('/admin/ai/settings', { enabled: true });
  conn = (await api.post('/admin/ai/connections', { name: 'Mock 2270 Kurs', type: 'openai', baseUrl: `${base}/llm` })).connection.id;
  const models = (await api.post(`/admin/ai/connections/${conn}/sync`)).models as { id: string; modelId: string }[];
  for (const m of models) await api.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  defaultModelBefore = (await api.get('/auth/me/settings')).settings?.ai?.defaultModel ?? null;
  await api.patch('/auth/me/settings', { ai: { defaultModel: models.find((m) => m.modelId === 'mock-model')!.id } });
  linux = await makeCourse('Linux 2270', { '01 Shell/01 Befehle.md': '# Befehle' }, { path: { topic: 'Linux' } });
  await api.put(`/vaults/${linux}/course/progress`, { path: '01 Shell/01 Befehle.md', done: true });
  vault = await makeCourse(
    'Docker 2270',
    {
      '00 Überblick.md': 'Willkommen im Kurs.',
      '01 Start/01 Was ist Docker.md': 'Docker packt Programme in Container.',
      '01 Start/02 Quiz.md':
        'Teste dich:\n\n' +
        block({ title: 'Check', body: [{ type: 'quiz', var: 'q', questions: [{ question: LONG, options: ['docker ps -a', 'docker ls'], answer: 'docker ps -a' }] }] }) +
        '\n\n' +
        block({
          title: 'Abschluss',
          body: [
            {
              type: 'quiz',
              var: 'final',
              mode: 'step',
              questions: [
                { type: 'input', question: 'Welche Datei beschreibt ein Image?', answer: 'Dockerfile' },
                { type: 'truefalse', question: 'Ohne Volume bleiben Daten erhalten.', answer: false },
              ],
            },
          ],
        }),
    },
    {
      path: {
        topic: 'Docker',
        level: 'einsteiger',
        prerequisites: [
          { title: 'Linux', why: 'Container laufen auf Linux.', guide: 'cd, ls, chmod' },
          { title: 'Netzwerk-Basics', why: 'Ports und DNS.' },
        ],
        next: [{ title: 'Kubernetes', needs: ['Linux', 'Netzwerk-Basics'] }],
      },
    },
  );
});

test.afterAll(async () => {
  for (const id of [vault, linux]) if (id) await api.del(`/vaults/${id}`);
  await api.patch('/auth/me/settings', { ai: { defaultModel: defaultModelBefore } });
  if (conn) await api.del(`/admin/ai/connections/${conn}`);
});

test('from "Lernen" a course opens straight as a course: its own frame, never the workspace; the start page has no courses', async () => {
  // The start page was open while the courses were made: load it anew.
  await page.goto('/#/');
  await page.reload();
  await page.getByRole('heading', { name: 'Meine Vaults' }).waitFor();
  // 2.30 (B): courses are left off the start page; they live under "Lernen".
  await expect(page.locator('.vault-card', { hasText: 'Docker 2270' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Lernen/ }).click();
  await expect(page.locator('.learn-tile', { hasText: 'Docker 2270' }).first()).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __seen: string[] };
    w.__seen = [];
    new MutationObserver(() => {
      if (document.querySelector('.file-tree, .tab-bar')) w.__seen.push('workspace');
      if (document.querySelector('.course.is-loading')) w.__seen.push('frame');
      if ([...document.querySelectorAll('.course .faint')].some((e) => /Lädt/.test(e.textContent ?? ''))) w.__seen.push('loading-text');
    }).observe(document.body, { childList: true, subtree: true, attributes: true });
  });
  await page.locator('.learn-tile', { hasText: 'Docker 2270' }).first().click();
  await expect(page).toHaveURL(new RegExp(`#/kurs/${vault}/`));
  await expect(page.locator('.course-lesson-title')).toHaveText('Überblick');
  const seen = await page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
  expect(seen).not.toContain('workspace');
  expect(seen).not.toContain('loading-text');
  // The bar shows the share without running up first.
  await expect(page.locator('.course-top-count')).toHaveText('0 von 3 · 0 %');
});

test('the question text sits inside its box; typed answers one at a time, a total at the end, the lesson done by itself', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/02 Quiz.md')}`);
  const q = page.locator('.course-page .iu-quiz-q').first();
  await expect(q).toBeVisible();
  const box = (await q.boundingBox())!;
  const text = (await q.locator('.iu-quiz-qtext').boundingBox())!;
  expect(text.y).toBeGreaterThan(box.y + 4);
  expect(text.y + text.height).toBeLessThan(box.y + box.height);

  const step = page.locator('.course-page .iu-quiz.is-step');
  await expect(step).toContainText('Frage 1 von 2');
  await expect(step.getByRole('button', { name: 'Prüfen' })).toBeDisabled();
  await step.getByPlaceholder('Antwort eintippen').fill('dockerfle');
  await step.getByPlaceholder('Antwort eintippen').press('Enter');
  await expect(step).toContainText('Richtig');
  await step.getByRole('button', { name: /Weiter/ }).click();
  await step.getByText('Wahr', { exact: true }).click();
  await step.getByRole('button', { name: 'Prüfen' }).click();
  await expect(step).toContainText('Leider falsch');
  await step.getByRole('button', { name: /Ergebnis zeigen/ }).click();
  await expect(step.getByRole('status')).toHaveText('1 von 2 Punkten');
  await expect(step).toContainText('50 % · Noch nicht bestanden');
  // The wrong one again: the right one keeps its answer.
  await step.getByRole('button', { name: 'Falsche wiederholen' }).click();
  await expect(step).toContainText('Frage 2 von 2');
  await step.getByText('Falsch', { exact: true }).click();
  await step.getByRole('button', { name: 'Prüfen' }).click();
  await step.getByRole('button', { name: /Ergebnis zeigen/ }).click();
  await expect(step.getByRole('status')).toHaveText('2 von 2 Punkten');
  // Passed: the lesson is done by itself, kept after a reload.
  await expect(page.locator('.course-lesson-title')).toContainText('Erledigt');
  await page.reload();
  await expect(page.locator('.course-page .iu-quiz.is-step').getByRole('status')).toHaveText('2 von 2 Punkten');
  await expect(page.locator('.course-top-count')).toHaveText('1 von 3 · 33 %');
});

test('a reset empties the quizzes at once', async () => {
  await page.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/02 Quiz.md')}`);
  await expect(page.locator('.course-page .iu-quiz.is-step').getByRole('status')).toHaveText('2 von 2 Punkten');
  await page.getByRole('button', { name: 'Weitere Aktionen' }).click();
  await page.getByText('Fortschritt zurücksetzen …').click();
  await page.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(page.locator('.course-top-count')).toHaveText('0 von 3 · 0 %');
  await page.locator('.course-nav-item', { hasText: 'Quiz' }).click();
  await expect(page.locator('.course-page .iu-quiz.is-step')).toContainText('Frage 1 von 2');
});

test('the learning path: the course map zoomed to the course – before, this course, after (2.28)', async () => {
  await page.goto(`/#/kurs/${vault}`);
  await page.getByRole('button', { name: 'Lernpfad' }).click();
  await expect(page).toHaveURL(new RegExp(`#/lernpfad/${vault}$`));
  const cards = page.locator('.cm-card');
  await expect(cards.filter({ hasText: 'Linux 2270' })).toContainText('abgeschlossen');
  await expect(cards.filter({ hasText: 'Netzwerk-Basics' })).toContainText('geplant');
  await expect(cards.filter({ hasText: 'Docker 2270' })).toHaveClass(/is-self/);
  // The course's panel: its foundations with the guide, what comes after.
  const panel = page.locator('.cm-panel');
  await expect(panel.getByRole('heading', { name: 'Docker 2270' })).toBeVisible();
  await expect(panel).toContainText('Einsteiger');
  const linuxRow = panel.locator('.cm-links li', { hasText: 'Linux 2270' });
  await linuxRow.getByText('Anleitung').click();
  await expect(linuxRow).toContainText('cd, ls, chmod');
  await expect(panel.locator('.cm-links li', { hasText: 'Kubernetes' })).toContainText('geplant');
  // A missing topic: the chat with "/kurs" and the topic.
  await cards.filter({ hasText: 'Netzwerk-Basics' }).click();
  await page.locator('.cm-panel').getByRole('button', { name: 'Mit KI erstellen' }).click();
  await expect(page).toHaveURL(/#\/ai/);
  await expect(page.locator('textarea.ai-input').first()).toHaveValue(/^\/kurs Netzwerk-Basics \(als Vorkenntnis für den Kurs „Docker 2270“\)/);
});

test('phone: the chapters are a drawer that Escape closes and that is out of reach when closed', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 375, height: 760 }, locale: 'de-DE', storageState: await page.context().storageState() });
  const p = await ctx.newPage();
  await p.goto(`/#/kurs/${vault}/${encodeURIComponent('01 Start/01 Was ist Docker.md')}`);
  await expect(p.locator('.course-lesson-title')).toHaveText('Was ist Docker');
  await expect(p.locator('#course-nav')).toHaveAttribute('inert', '');
  await p.getByRole('button', { name: 'Kapitel', exact: true }).click();
  await expect(p.locator('#course-nav')).not.toHaveAttribute('inert', '');
  await expect(p.locator('.course-nav-item.is-active')).toBeFocused();
  await p.keyboard.press('ArrowDown');
  await expect(p.locator('.course-nav-item', { hasText: 'Quiz' })).toBeFocused();
  await p.keyboard.press('Escape');
  await expect(p.locator('#course-nav')).toHaveAttribute('inert', '');
  await expect(p.getByRole('button', { name: 'Kapitel', exact: true })).toBeFocused();
  await ctx.close();
});
