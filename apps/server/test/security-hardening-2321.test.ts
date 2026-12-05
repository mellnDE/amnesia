import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { courseBlockKey, createSseParser, type AiStreamEvent, type LearnStatsDTO } from '@vault/shared';
import { AGY_TOOLS_NOTE_NO_IMAGES, Antigravity } from '../src/services/ai/antigravity.js';
import { fakeAgyInstaller } from '../src/routes/ai-mock-agy.js';
import type { ProviderEvent, StreamRequest } from '../src/services/ai/providers.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * Security & hardening regression suite (beta post-2.32.0): S-220 … S-226.
 */

const QUIZ = {
  title: 'Quiz S-224',
  body: [
    {
      type: 'quiz',
      var: 'q',
      questions: [
        { question: 'Hauptstadt von Frankreich?', options: ['Paris', 'Rom'], answer: 'Paris' },
        { question: '2 + 2?', type: 'input', answer: '4' },
      ],
    },
  ],
};
const QUIZ_SRC = JSON.stringify(QUIZ);
const QUIZ_KEY = courseBlockKey('ui', QUIZ_SRC);

const python = (() => {
  try {
    return execFileSync('python3', ['--version']).toString().startsWith('Python 3');
  } catch {
    return false;
  }
})();

let srv: TestServer;
let admin: Client;
let bob: Client;
let carol: Client;
let runner: ChildProcess | null = null;
const models: Record<string, string> = {};

async function ask(c: Client, content: string, extraBody: Record<string, unknown> = {}) {
  const chatId = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId: null, content, ...extraBody }),
  });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d) as AiStreamEvent));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>;
  return { chatId, events, message: done.message };
}

beforeAll(async () => {
  let sock: string | null = null;
  if (python) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsb-s225-'));
    sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.resolve(__dirname, '../../../docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
  }
  srv = await startServer({ ai: { secretKey: null, mockProvider: true, ...(sock ? { sandboxSocket: sock } : {}) } });
  admin = await setupAdmin(srv);
  bob = await createUser(admin, srv, 'bob', { capabilities: ['ai.use', 'vault.create'] });
  carol = await createUser(admin, srv, 'carol', { capabilities: ['ai.use', 'vault.create'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const list = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of list) {
    models[m.modelId] = m.id;
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  }
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600 });
});

afterAll(async () => {
  await srv?.close();
  runner?.kill();
});

describe('S-220: course areas cannot be altered or deleted by non-admins when owned by others', () => {
  it('blocks non-admins from renaming or deleting foreign areas while allowing their own', async () => {
    const adminCourse = (await admin.post('/vaults', { name: 'Admin Linux' })).body.vault.id as string;
    await admin.put(`/vaults/${adminCourse}/settings`, { course: { enabled: true } });
    const bobCourse = (await bob.post('/vaults', { name: 'Bob Sport' })).body.vault.id as string;
    await bob.put(`/vaults/${bobCourse}/settings`, { course: { enabled: true } });

    const itArea = (await admin.post('/courses/areas', { name: 'Admin-IT', color: 'blue' })).body.area;
    await admin.put(`/courses/${adminCourse}/area`, { areaId: itArea.id });
    const emptyAdminArea = (await admin.post('/courses/areas', { name: 'Admin-Leer', color: 'green' })).body.area;

    // Bob has a course (so canEditAreas === true), yet must not touch Admin's areas.
    expect((await bob.patch(`/courses/areas/${itArea.id}`, { name: 'Gekapert' })).status).toBe(403);
    expect((await bob.del(`/courses/areas/${itArea.id}`)).status).toBe(403);
    expect((await bob.patch(`/courses/areas/${emptyAdminArea.id}`, { name: 'Gekapert 2' })).status).toBe(403);
    expect((await bob.del(`/courses/areas/${emptyAdminArea.id}`)).status).toBe(403);

    // Admin's area and assignment remain intact.
    const adminMap = (await admin.get('/courses/map')).body;
    expect(adminMap.areas.find((a: { id: string; name: string }) => a.id === itArea.id)?.name).toBe('Admin-IT');
    expect(adminMap.courses.find((c: { vaultId: string; areaId: string }) => c.vaultId === adminCourse)?.areaId).toBe(itArea.id);

    // Bob can still create, rename and delete his own empty area (non-empty own area blocked from delete).
    const bobArea = (await bob.post('/courses/areas', { name: 'Bob-Bereich', color: 'amber' })).body.area;
    await bob.put(`/courses/${bobCourse}/area`, { areaId: bobArea.id });
    expect((await bob.patch(`/courses/areas/${bobArea.id}`, { name: 'Bob-Umbenannt' })).status).toBe(200);
    expect((await bob.del(`/courses/areas/${bobArea.id}`)).status).toBe(403);
    await bob.put(`/courses/${bobCourse}/area`, { areaId: null });
    expect((await bob.del(`/courses/areas/${bobArea.id}`)).status).toBe(200);
  });
});

describe('S-221 & S-223: Antigravity image policy/quota gate and silent tool-chain turn counting', () => {
  it('suppresses CLI images and updates prompt when allowProviderImages=false, and counts sequential tool turns', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-s221-'));
    const version = '1.5.18';
    const releases = http.createServer((r, res) => {
      if (r.url?.startsWith('/manifests/')) return void res.end(JSON.stringify({ version, url: `http://${r.headers.host}/agy.tar.gz`, sha512: crypto.createHash('sha512').update(version).digest('hex') }));
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => releases.listen(0, '127.0.0.1', r));
    const base = `127.0.0.1:${(releases.address() as { port: number }).port}`;
    const agy = new Antigravity(dir, `http://${base}`, fakeAgyInstaller, false, [base]);
    try {
      await agy.install().version;
      await agy.loginStart('c1');
      await agy.loginComplete('c1', 'mock-code');

      const baseReq = (text: string, extra: Partial<StreamRequest> = {}): StreamRequest => ({
        model: 'gemini-4-carbon',
        system: 'SYS',
        messages: [{ role: 'user', text, images: [] }],
        temperature: null,
        topP: null,
        maxTokens: null,
        contextLength: null,
        think: true,
        ...extra,
      });

      // S-221: allowProviderImages=false omits image-generator permission in prompt and skips collecting PNGs.
      const ev: ProviderEvent[] = [];
      for await (const e of agy.stream('c1', baseReq('Mach ein bild vom Wal', { allowProviderImages: false }), new AbortController().signal)) ev.push(e);
      expect(ev.filter((e) => e.type === 'files')).toEqual([]);
      const last = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity', 'accounts', 'c1', '.mock-last.json'), 'utf8'));
      expect(last.system).toBe(`SYS\n\n${AGY_TOOLS_NOTE_NO_IMAGES}`);

      // S-223: sequential tool calls without text/thoughts between them advance `turn` (0, 1, 2).
      const tools = [{ name: 'echo', description: 'Echo', parameters: { type: 'object', properties: { n: { type: 'number' } } } }];
      const turns: number[] = [];
      for await (const e of agy.stream('c1', baseReq('ruf echo {"n":1} ruf echo {"n":2} ruf echo {"n":3}', { tools }), new AbortController().signal)) {
        if (e.type === 'tool_call') {
          turns.push(e.turn);
          e.reply(`ok ${String(e.call.args.n)}`);
        }
      }
      expect(turns).toEqual([0, 1, 2]);
    } finally {
      agy.close();
      releases.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('S-222: helper respects tools.maxCallsPerTurn', () => {
  it('caps tool calls per turn inside ask_helper', async () => {
    const vaultId = (await bob.post('/vaults', { name: 'HelperLimitVault' })).body.vault.id as string;
    await bob.post(`/vaults/${vaultId}/files`, { path: 'A.md', type: 'file', content: 'alpha' });
    const helper = (await bob.post('/ai/helpers', { name: 'Searcher', modelId: models['mock-model'], description: 'Sucht.' })).body.helper;
    expect(helper.id).toBeTruthy();
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 1, maxTurns: 3 } });
    try {
      const task = 'ruf vaults_list {} ruf vaults_list {} ruf vaults_list {}';
      const { message } = await ask(bob, `ruf ask_helper json<<<${JSON.stringify({ helper: 'Searcher', task })}>>>`);
      const hStep = (message.extra.steps ?? []).find((s) => s.kind === 'tool' && s.source === 'helpers');
      expect(hStep && hStep.kind === 'tool' ? hStep.helper?.steps.length : 99).toBeLessThanOrEqual(1);
    } finally {
      await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 8, maxTurns: 12 } });
    }
  });
});

describe('S-224: quiz scores and lesson XP are verified server-side', () => {
  it('recomputes forged quiz scores and ignores fake paths or non-course vaults for XP', async () => {
    const courseVault = (await admin.post('/vaults', { name: 'Kurs S-224' })).body.vault.id as string;
    await admin.post(`/vaults/${courseVault}/files`, { path: '01 Start/Quiz.md', type: 'file', content: `# Quiz\n\n\`\`\`vault-ui\n${QUIZ_SRC}\n\`\`\`\n` });
    await admin.put(`/vaults/${courseVault}/settings`, { course: { enabled: true } });
    const plainVault = (await admin.post('/vaults', { name: 'Normal S-224' })).body.vault.id as string;
    await admin.post(`/vaults/${plainVault}/files`, { path: 'Note.md', type: 'file', content: 'Hallo' });

    const carolId = (await admin.get('/admin/users')).body.users.find((u: { username: string }) => u.username === 'carol').id;
    await admin.put(`/vaults/${courseVault}/members/${carolId}`, { role: 'viewer' });
    await admin.put(`/vaults/${plainVault}/members/${carolId}`, { role: 'viewer' });

    // Forged perfect score with wrong answers: server recomputes score to 0 and awards 0 XP.
    const saved = await carol.put(`/vaults/${courseVault}/course/progress`, {
      path: '01 Start/Quiz.md',
      block: QUIZ_KEY,
      state: { q: { answers: [[1], []], texts: [[], ['999']], checked: true, score: 2, total: 2 } },
    });
    expect(saved.status).toBe(200);
    expect((saved.body.item.state[QUIZ_KEY] as { q: { score: number; total: number } }).q).toMatchObject({ score: 0, total: 2 });

    // Non-existent lesson path and non-course vault must not award XP.
    await carol.put(`/vaults/${courseVault}/course/progress`, { path: '01 Start/Erfunden.md', done: true });
    await carol.put(`/vaults/${plainVault}/course/progress`, { path: 'Note.md', done: true });

    const stats = (await carol.get(`/courses/learn?vault=${courseVault}`)).body as LearnStatsDTO;
    expect(stats.xp).toBe(0);
    const earned = stats.badges.filter((b) => b.earned).map((b) => b.id);
    expect(earned).not.toContain('quiz-perfect');
    expect(earned).not.toContain('first-quiz');
    expect(earned).not.toContain('first-course');
    expect(stats.course?.quizShare).toBe(0);
  });
});

describe('S-225 & S-226: per-user exercise concurrency guard and per-user rate limit keys', () => {
  it.skipIf(!python)('allows only one concurrent code exercise run per user', async () => {
    const slow = bob.post('/courses/exercise/run', { lang: 'python', code: 'import time\ntime.sleep(0.8)\nprint("ok")' });
    await new Promise((r) => setTimeout(r, 80));
    const second = await bob.post('/courses/exercise/run', { lang: 'python', code: 'print("two")' });
    const first = await slow;
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
  });

  it('keys authenticated route rate limits per user rather than locking out another user on the same IP', async () => {
    // Exhaust bob's 10/10min budget on PUT /auth/me/archive-lock with invalid requests (400 after rate-limit check).
    let limited = false;
    for (let i = 0; i < 12; i++) {
      const r = await bob.put('/auth/me/archive-lock', { mode: 'none', currentPassword: '' });
      if (r.status === 429) {
        limited = true;
        break;
      }
    }
    expect(limited).toBe(true);
    // Carol on the exact same IP is not blocked by Bob's rate-limit budget.
    const carolRes = await carol.put('/auth/me/archive-lock', { mode: 'none', currentPassword: '' });
    expect(carolRes.status).not.toBe(429);
  });
});
