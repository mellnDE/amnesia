import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiPendingApproval, type CourseSummaryDTO, type VaultDTO } from '@vault/shared';
import { courseTitlePlaced } from '../src/services/ai/vault-tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.27: courses in lists (open straight as a course), `GET /courses` for the learning path (only the reader's own
 * vaults, their own progress), `course_create` with a path and cleaning up after a failure, `course_path`, progress
 * following renamed lessons, new block keys.
 */

type Ev = { type: string; message?: { id: string }; approval?: AiPendingApproval | null };
async function ask(c: Client, content: string, decide: 'allow' | 'deny' = 'allow') {
  const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId: null, content }),
  });
  let mid = '';
  const cards: AiPendingApproval[] = [];
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as Ev;
    if (ev.type === 'meta' && ev.message) mid = ev.message.id;
    if (ev.type === 'approval' && ev.approval) {
      cards.push(ev.approval);
      void c.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: decide });
    }
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  // The whole chat as text: the tool results are in it.
  const msgs = JSON.stringify((await c.get(`/ai/chats/${chat}`)).body);
  return { cards, msgs };
}

let srv: TestServer;
let owner: Client;
let bob: Client;
let eve: Client;

const PATH = {
  topic: 'Docker',
  level: 'beginner',
  prerequisites: ['Linux-Grundlagen', { title: 'Netzwerk-Basics', why: 'Ports und DNS', guide: 'IP, Port, DNS' }],
  next: [{ title: 'Kubernetes', requires: ['Linux'] }],
};
const COURSE = {
  name: 'Docker 2270',
  chapters: [{ title: 'Start', lessons: [{ title: 'Was ist Docker', content: 'Text' }] }],
  path: PATH,
};

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, autoTitle: false, tools: { vaultEnabled: true, vaultWriteEnabled: true } });
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use', 'vault.create'] });
  eve = await createUser(owner, srv, 'eve', { capabilities: ['ai.use'] });
});
afterAll(async () => {
  await srv?.close();
});

const listed = async (c: Client) => (await c.get('/vaults')).body.vaults as VaultDTO[];
const courses = async (c: Client) => (await c.get('/courses')).body.courses as CourseSummaryDTO[];

describe('course_create with a learning path', () => {
  it('writes the path (read leniently), the vault is listed as a course', async () => {
    const { cards } = await ask(bob, `ruf course_create json<<<${JSON.stringify(COURSE)}>>>`);
    expect(cards).toHaveLength(1);
    const v = (await listed(bob)).find((x) => x.name === 'Docker 2270')!;
    expect(v.course).toBe(true);
    const path = (await bob.get(`/vaults/${v.id}/settings`)).body.settings.course.path;
    expect(path).toMatchObject({ topic: 'Docker', level: 'einsteiger', prerequisites: [{ title: 'Linux-Grundlagen' }, { title: 'Netzwerk-Basics', guide: 'IP, Port, DNS' }], next: [{ title: 'Kubernetes', needs: ['Linux'] }] });
  });

  it('a failure halfway leaves nothing behind, and the same name works again', async () => {
    const ws = srv.services.workspace;
    const orig = ws.createEntry.bind(ws);
    let n = 0;
    ws.createEntry = (async (...a: Parameters<typeof ws.createEntry>) => {
      // The vault is made, its first note fails.
      if (++n === 1) throw new Error('Platte voll');
      return orig(...a);
    }) as typeof ws.createEntry;
    try {
      const { msgs } = await ask(bob, `ruf course_create json<<<${JSON.stringify({ ...COURSE, name: 'Halb 2270' })}>>>`);
      expect(msgs).toContain('Nichts ist geblieben');
    } finally {
      ws.createEntry = orig;
    }
    expect((await listed(bob)).some((x) => x.name === 'Halb 2270')).toBe(false);
    await ask(bob, `ruf course_create json<<<${JSON.stringify({ ...COURSE, name: 'Halb 2270' })}>>>`);
    expect((await listed(bob)).some((x) => x.name === 'Halb 2270' && x.course)).toBe(true);
  });
});

describe('course file names', () => {
  it('drop a number without a dot only when it is the place (live test: "1 Stellenwertsysteme")', () => {
    expect(courseTitlePlaced('1 Stellenwertsysteme', 1)).toBe('Stellenwertsysteme');
    expect(courseTitlePlaced('02 Hexadezimal', 2)).toBe('Hexadezimal');
    expect(courseTitlePlaced('10 Tipps', 3)).toBe('10 Tipps');
    expect(courseTitlePlaced('Kapitel 2: DNS', 2)).toBe('DNS');
    expect(courseTitlePlaced('3', 3)).toBe('3');
  });
});

describe('course_path', () => {
  it('sets the path of a course the user may change; not of another vault', async () => {
    const plain = (await bob.post('/vaults', { name: 'Notizen 2270' })).body.vault.id as string;
    const { msgs: bad } = await ask(bob, `ruf course_path json<<<${JSON.stringify({ vault: 'Notizen 2270', path: { topic: 'X' } })}>>>`);
    expect(bad).toContain('ist kein Kurs');
    expect((await bob.get(`/vaults/${plain}/settings`)).body.settings.course.path).toBeNull();
    const { cards } = await ask(bob, `ruf course_path json<<<${JSON.stringify({ vault: 'Halb 2270', path: { topic: 'Halbzeug', next: [{ title: 'Ganz' }] } })}>>>`);
    expect(cards).toHaveLength(1);
    const v = (await listed(bob)).find((x) => x.name === 'Halb 2270')!;
    expect((await bob.get(`/vaults/${v.id}/settings`)).body.settings.course.path).toEqual({ topic: 'Halbzeug', next: [{ title: 'Ganz' }] });
  });

  it('an invalid path is refused before the approval', async () => {
    const { cards, msgs } = await ask(bob, `ruf course_path json<<<${JSON.stringify({ vault: 'Halb 2270', path: { next: [{ title: '' }] } })}>>>`);
    expect(cards).toHaveLength(0);
    expect(msgs).toContain('Ungültiger Lernpfad');
  });

  it('counts as writing for group rules', async () => {
    const { toolFamilyOf } = await import('@vault/shared');
    expect(toolFamilyOf('vault', 'course_path')).toBe('vaultWrite');
  });
});

describe('GET /courses', () => {
  it('lists only the reader’s own course vaults with their own done lessons', async () => {
    const v = (await listed(bob)).find((x) => x.name === 'Docker 2270')!;
    expect((await courses(eve)).map((c) => c.name)).toEqual([]);
    const mine = await courses(bob);
    expect(mine.map((c) => c.name).sort()).toEqual(['Docker 2270', 'Halb 2270']);
    expect(mine.find((c) => c.vaultId === v.id)).toMatchObject({ topic: 'Docker', level: 'einsteiger', lessons: 1, done: 0, hasPath: true });
    await bob.put(`/vaults/${v.id}/course/progress`, { path: '01 Start/01 Was ist Docker.md', done: true });
    // A row for a note that is no lesson (hidden folder) does not count.
    await bob.put(`/vaults/${v.id}/course/progress`, { path: '_privat/x.md', done: true });
    expect((await courses(bob)).find((c) => c.vaultId === v.id)!.done).toBe(1);
  });

  it('a vault switched off as a course leaves the list at once', async () => {
    const v = (await listed(bob)).find((x) => x.name === 'Halb 2270')!;
    await bob.put(`/vaults/${v.id}/settings`, { course: { enabled: false } });
    expect((await listed(bob)).find((x) => x.id === v.id)!.course).toBeUndefined();
    expect((await courses(bob)).some((c) => c.vaultId === v.id)).toBe(false);
  });
});

describe('progress follows lessons', () => {
  it('renaming a lesson or its chapter keeps every reader’s progress; a row at the target gives way', async () => {
    const v = (await listed(bob)).find((x) => x.name === 'Docker 2270')!;
    const ws = srv.services.workspace;
    await bob.put(`/vaults/${v.id}/course/progress`, { path: '01 Start/01 Was ist Docker.md', block: 'h1abc', state: { q: { checked: true, score: 1, total: 1 } } });
    await ws.moveEntry(v.id, '01 Start/01 Was ist Docker.md', '01 Start/01 Docker.md');
    let items = (await bob.get(`/vaults/${v.id}/course/progress`)).body.items as { path: string; doneAt: string | null; state: Record<string, unknown> }[];
    expect(items.find((x) => x.path === '01 Start/01 Docker.md')).toMatchObject({ state: { h1abc: { q: { score: 1 } } } });
    expect(items.find((x) => x.path === '01 Start/01 Docker.md')!.doneAt).toBeTruthy();
    await ws.moveEntry(v.id, '01 Start', '01 Einstieg');
    items = (await bob.get(`/vaults/${v.id}/course/progress`)).body.items;
    expect(items.map((x) => x.path)).toContain('01 Einstieg/01 Docker.md');
    expect(items.map((x) => x.path)).not.toContain('01 Start/01 Docker.md');
  });

  it('accepts block keys by content hash, not other names', async () => {
    const v = (await listed(bob)).find((x) => x.name === 'Docker 2270')!;
    expect((await bob.put(`/vaults/${v.id}/course/progress`, { path: 'a.md', block: 'h0z9', state: {} })).status).toBe(200);
    expect((await bob.put(`/vaults/${v.id}/course/progress`, { path: 'a.md', block: 'quiz', state: {} })).status).toBe(400);
  });
});
