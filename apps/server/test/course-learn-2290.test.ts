import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { courseBlockKey, learnAddDays, learnLevel, learnStreak, type LearnStatsDTO, type PracticeItemDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.29 (L-1 to L-4): saved quiz answers and flash cards become practice items (Leitner boxes), XP once per event, the
 * streak with its joker, badges; the tutor's levels (solution after two hints); code exercises checked in the sandbox
 * with the lesson's tests (never the browser's).
 */

const QUIZ = {
  title: 'Quiz',
  body: [
    {
      type: 'quiz',
      var: 'q',
      questions: [
        { question: 'Hauptstadt von Frankreich?', options: ['Paris', 'Rom'], answer: 'Paris' },
        { question: '2 + 2?', type: 'input', answer: '4' },
      ],
    },
    { type: 'flashcard', var: 'k', cards: [{ front: 'Hund', back: 'dog' }, { front: 'Katze', back: 'cat' }] },
  ],
};
const QUIZ_SRC = JSON.stringify(QUIZ);
const QUIZ_KEY = courseBlockKey('ui', QUIZ_SRC);
const EXERCISE = { body: [{ type: 'exercise', var: 'e', title: 'Summe', task: 'Schreibe summe(a, b).', code: 'def summe(a, b):\n    pass\n', tests: 'assert summe(1, 2) == 3\nprint("ok")', solution: 'def summe(a, b):\n    return a + b\n' }] };
const EX_SRC = JSON.stringify(EXERCISE);
const EX_KEY = courseBlockKey('ui', EX_SRC);

const python = (() => {
  try {
    return execFileSync('python3', ['--version']).toString().startsWith('Python 3');
  } catch {
    return false;
  }
})();

let srv: TestServer;
let owner: Client;
let bob: Client;
let vault = '';
let runner: ChildProcess | null = null;

beforeAll(async () => {
  let sock: string | null = null;
  if (python) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsb-'));
    sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.resolve(__dirname, '../../../docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
  }
  srv = await startServer({ ai: { secretKey: null, mockProvider: true, ...(sock ? { sandboxSocket: sock } : {}) } });
  owner = await setupAdmin(srv);
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, autoTitle: false });
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  vault = (await owner.post('/vaults', { name: 'Lernen 2290' })).body.vault.id;
  await owner.post(`/vaults/${vault}/files`, { path: '01 Start/Quiz.md', type: 'file', content: `# Quiz\n\n\`\`\`vault-ui\n${QUIZ_SRC}\n\`\`\`\n` });
  await owner.post(`/vaults/${vault}/files`, { path: '01 Start/Code.md', type: 'file', content: `# Code\n\n\`\`\`vault-ui\n${EX_SRC}\n\`\`\`\n` });
  await owner.put(`/vaults/${vault}/settings`, { course: { enabled: true } });
  const bobId = (await owner.get('/admin/users')).body.users.find((u: { username: string }) => u.username === 'bob').id;
  await owner.put(`/vaults/${vault}/members/${bobId}`, { role: 'viewer' });
});
afterAll(async () => {
  await srv?.close();
  runner?.kill();
});

const stats = async (c: Client, v?: string) => (await c.get(`/courses/learn${v ? `?vault=${v}` : ''}`)).body as LearnStatsDTO;
const practice = async (c: Client) => (await c.get('/courses/practice')).body.items as PracticeItemDTO[];
const save = (c: Client, p: string, block: string, state: unknown, done?: boolean) => c.put(`/vaults/${vault}/course/progress`, { path: p, block, state, ...(done === undefined ? {} : { done }) });

describe('streak and level (shared)', () => {
  it('counts days in a row, a joker bridges one missing day per week, the best run', () => {
    const today = '2026-11-13';
    const days = (...back: number[]) => back.map((n) => learnAddDays(today, -n));
    expect(learnStreak(days(0, 1, 2), today)).toMatchObject({ days: 3, today: true, joker: true, best: 3 });
    // Nothing yet today: yesterday's run still holds.
    expect(learnStreak(days(1, 2), today)).toMatchObject({ days: 2, today: false });
    // Day 2 missing: bridged, the joker is used.
    expect(learnStreak(days(0, 1, 3, 4), today)).toMatchObject({ days: 4, joker: false });
    // Two days missing: the run ends.
    expect(learnStreak(days(0, 3, 4, 5), today).days).toBe(1);
    expect(learnStreak(days(0, 3, 4, 5), today).best).toBe(3);
    expect(learnLevel(0)).toEqual({ level: 1, from: 0, to: 100 });
    expect(learnLevel(150)).toEqual({ level: 2, from: 100, to: 300 });
  });
});

describe('practice from saved answers (L-1) and XP (L-3)', () => {
  it('a checked quiz: each question an item (right → box 1, wrong → due now), XP for passing once', async () => {
    const st = { answers: [[0], []], texts: [[], ['5']], seen: [true, true], at: 2, checked: true, score: 1, total: 2 };
    expect((await save(bob, '01 Start/Quiz.md', QUIZ_KEY, { q: st })).status).toBe(200);
    // Saving the same again counts nothing new.
    await save(bob, '01 Start/Quiz.md', QUIZ_KEY, { q: st });
    const due = await practice(bob);
    // The wrong one (2 + 2 = 5) is due now; the right one tomorrow.
    expect(due.map((i) => i.question?.question)).toEqual(['2 + 2?']);
    expect(due[0]).toMatchObject({ vaultId: vault, course: 'Lernen 2290', lesson: 'Quiz', kind: 'quiz', box: 0 });
    const s = await stats(bob);
    expect(s.items).toBe(2);
    expect(s.due).toBe(1);
    // 1 of 2 is below the pass mark of 60 %: no quiz XP yet.
    expect(s.xp).toBe(0);
  });

  it('flash cards: known and not known become items', async () => {
    await save(bob, '01 Start/Quiz.md', QUIZ_KEY, { q: { answers: [[0], []], texts: [[], ['5']], seen: [true, true], at: 2, checked: true, score: 1, total: 2 }, k: { index: 2, known: [0], unknown: [1], score: 1, total: 2 } });
    const due = await practice(bob);
    expect(due.map((i) => i.card?.front ?? i.question?.question).sort()).toEqual(['2 + 2?', 'Katze']);
  });

  it('answers on the practice page are checked by the server: right → up a box, +XP once a day', async () => {
    const item = (await practice(bob)).find((i) => i.kind === 'quiz')!;
    const wrong = (await bob.post('/courses/practice/answer', { vaultId: vault, path: item.path, block: item.block, item: item.item, typed: ['3'] })).body;
    expect(wrong).toMatchObject({ right: false, box: 0, xp: 0 });
    const right = (await bob.post('/courses/practice/answer', { vaultId: vault, path: item.path, block: item.block, item: item.item, typed: ['4'] })).body;
    expect(right).toMatchObject({ right: true, box: 1, xp: 2 });
    expect((await bob.post('/courses/practice/answer', { vaultId: vault, path: item.path, block: item.block, item: item.item, typed: ['4'] })).body.xp).toBe(0);
    const card = (await practice(bob)).find((i) => i.kind === 'card')!;
    expect((await bob.post('/courses/practice/answer', { vaultId: vault, path: card.path, block: card.block, item: card.item, known: true })).body.right).toBe(true);
    expect(await practice(bob)).toEqual([]);
    // Someone else's course: not found.
    expect((await bob.post('/courses/practice/answer', { vaultId: 'nope', path: item.path, block: item.block, item: item.item, typed: ['4'] })).status).toBe(404);
  });

  it('a lesson done and a passed quiz give XP once; the streak starts today; badges', async () => {
    await save(bob, '01 Start/Quiz.md', QUIZ_KEY, { q: { answers: [[0], []], texts: [[], ['4']], seen: [true, true], at: 2, checked: true, score: 2, total: 2 } }, true);
    await save(bob, '01 Start/Quiz.md', QUIZ_KEY, { q: { answers: [[0], []], texts: [[], ['4']], seen: [true, true], at: 2, checked: true, score: 2, total: 2 } }, true);
    const s = await stats(bob, vault);
    // two practice answers 2 + 2, lesson 10, quiz 20, perfect 10
    expect(s.xp).toBe(44);
    expect(s.streak).toMatchObject({ days: 1, today: true });
    const earned = s.badges.filter((b) => b.earned).map((b) => b.id);
    expect(earned).toEqual(expect.arrayContaining(['first-lesson', 'first-quiz', 'quiz-perfect']));
    expect(earned).not.toContain('first-course');
    expect(s.course).toMatchObject({ xp: 44, quizzes: 1, quizShare: 1 });
  });

  it('2.31 (D): progress per course in the stats – XP, quiz share, due; only readable courses (S-215)', async () => {
    const s = await stats(bob);
    expect(s.courses).toEqual([{ vaultId: vault, xp: 44, quizzes: 1, quizShare: 1, due: expect.any(Number) }]);
    // A course of someone else: nothing of it in the list, even with XP in it.
    const other = (await owner.post('/vaults', { name: 'Fremd 2310' })).body.vault.id as string;
    await owner.put(`/vaults/${other}/settings`, { course: { enabled: true } });
    srv.services.db.run("INSERT INTO course_xp (user_id, vault_id, kind, ref, xp, day, at) SELECT user_id, ?, 'lesson', 'x-2310', 5, day, at FROM course_xp WHERE user_id = (SELECT user_id FROM course_xp LIMIT 1) LIMIT 1", other);
    expect((await stats(bob)).courses!.map((c) => c.vaultId)).toEqual([vault]);
    // Bob loses access: the course leaves the list (his total XP stays his).
    const bobId = (await owner.get('/admin/users')).body.users.find((u: { username: string }) => u.username === 'bob').id;
    expect((await owner.del(`/vaults/${vault}/members/${bobId}`)).status).toBeLessThan(300);
    expect((await stats(bob)).courses).toEqual([]);
    await owner.put(`/vaults/${vault}/members/${bobId}`, { role: 'viewer' });
    expect((await stats(bob)).courses!.map((c) => c.vaultId)).toEqual([vault]);
    // The owner learned nothing: an empty list.
    expect((await stats(owner)).courses).toEqual([]);
    srv.services.db.run("DELETE FROM course_xp WHERE ref = 'x-2310'");
  });

  it('a changed question drops its item', async () => {
    const changed = { ...QUIZ, body: [{ ...QUIZ.body[0], questions: [{ question: 'Ganz neu?', options: ['a', 'b'], answer: 'a' }] }] };
    expect(srv.services.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM course_review WHERE item LIKE 'q:%'")!.n).toBe(2);
    srv.services.db.run("UPDATE course_review SET due_at = '2000-01-01T00:00:00.000Z'");
    await owner.put(`/vaults/${vault}/content?path=${encodeURIComponent('01 Start/Quiz.md')}`, { content: `# Quiz\n\n\`\`\`vault-ui\n${JSON.stringify(changed)}\n\`\`\`\n` });
    expect(await practice(bob)).toEqual([]);
    expect(srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course_review')!.n).toBe(0);
  });
});

describe('the tutor (L-2)', () => {
  it('a hint by level; the solution only after two hints; needs Ask AI', async () => {
    const one = await bob.post(`/vaults/${vault}/course/help`, { path: '01 Start/Code.md', level: 1, question: 'Wie addiere ich?' });
    expect(one.status).toBe(200);
    expect(one.body.text).toContain('Hinweis 1');
    const asked = (await owner.get('/_test/llm/last')).body;
    expect(JSON.stringify(asked)).toContain('Stufe: 1');
    expect(JSON.stringify(asked)).toContain('Wie addiere ich?');
    expect((await bob.post(`/vaults/${vault}/course/help`, { path: '01 Start/Code.md', level: 3, hints: ['a'] })).status).toBe(400);
    const sol = await bob.post(`/vaults/${vault}/course/help`, { path: '01 Start/Code.md', level: 3, hints: ['a', 'b'] });
    expect(sol.body.text).toContain('Lösung');
    const eve = await createUser(owner, srv, 'eve2290', { capabilities: [] });
    expect((await eve.post(`/vaults/${vault}/course/help`, { path: '01 Start/Code.md', level: 1 })).status).toBe(404);
  });
});

describe.skipIf(!python)('code exercises in the sandbox (L-4)', () => {
  it('runs code; checks with the lesson\'s tests; passed once gives XP', async () => {
    await srv.services.ai.sandbox.status(true);
    const run = (await bob.post('/courses/exercise/run', { lang: 'python', code: 'print(6 * 7)' })).body;
    expect(run).toMatchObject({ ok: true, stdout: '42\n' });
    const bad = (await bob.post(`/vaults/${vault}/course/exercise/check`, { path: '01 Start/Code.md', block: EX_KEY, var: 'e', code: 'def summe(a, b):\n    return a - b\n' })).body;
    expect(bad).toMatchObject({ passed: false, xp: 0 });
    expect(bad.stderr).toContain('AssertionError');
    const good = (await bob.post(`/vaults/${vault}/course/exercise/check`, { path: '01 Start/Code.md', block: EX_KEY, var: 'e', code: 'def summe(a, b):\n    return a + b\n' })).body;
    expect(good).toMatchObject({ passed: true, xp: 25 });
    expect((await bob.post(`/vaults/${vault}/course/exercise/check`, { path: '01 Start/Code.md', block: EX_KEY, var: 'e', code: 'def summe(a, b):\n    return b + a\n' })).body.xp).toBe(0);
    // A block or variable that is no exercise.
    expect((await bob.post(`/vaults/${vault}/course/exercise/check`, { path: '01 Start/Code.md', block: EX_KEY, var: 'x', code: '' })).status).toBe(404);
    // Off for the server: refused.
    await owner.put('/admin/ai/settings', { tools: { codeEnabled: false } });
    expect((await bob.post('/courses/exercise/run', { lang: 'python', code: 'print(1)' })).status).toBe(403);
    await owner.put('/admin/ai/settings', { tools: { codeEnabled: true } });
  });
});
