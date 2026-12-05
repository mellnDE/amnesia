import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiPendingApproval, type CourseMapDTO } from '@vault/shared';
import { courseAreasHint, similarTitle } from '../src/services/ai/vault-tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.28 (C-7): the AI knows the areas of the course map and rebuilds them – one call, one approval card (steps, each
 * course before → after), all or nothing; only empty areas are deleted (counting every user's courses); areas change
 * only with the right to edit a course, a course only with the right to edit it; course_map names no foreign course.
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
  return { cards, msgs: JSON.stringify((await c.get(`/ai/chats/${chat}`)).body) };
}
const call = (tool: string, args: unknown) => `ruf ${tool} json<<<${JSON.stringify(args)}>>>`;

let srv: TestServer;
let owner: Client;
let bob: Client;
let eve: Client;
const ids: Record<string, string> = {};

async function course(c: Client, name: string) {
  const id = (await c.post('/vaults', { name })).body.vault.id as string;
  await c.post(`/vaults/${id}/files`, { path: 'Lektion.md', type: 'file', content: '# L' });
  await c.put(`/vaults/${id}/settings`, { course: { enabled: true } });
  ids[name] = id;
  return id;
}
const map = async (c: Client) => (await c.get('/courses/map')).body as CourseMapDTO;
const areaOf = async (name: string) => {
  const m = await map(owner);
  const aid = m.courses.find((c) => c.vaultId === ids[name])!.areaId;
  return m.areas.find((a) => a.id === aid)?.name ?? null;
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
  const it = (await owner.post('/courses/areas', { name: 'IT', color: 'blue' })).body.area.id as string;
  for (const n of ['Docker', 'Kubernetes', 'Podman', 'Git']) await owner.put(`/courses/${await course(owner, n)}/area`, { areaId: it });
  // Bob's own course in IT: the admin cannot see it, but it keeps IT from being deleted.
  await bob.put(`/courses/${await course(bob, 'Bobs Netzwerk')}/area`, { areaId: it });
  // Eve reads Docker only.
  const eveId = (await eve.get('/auth/me')).body.user.id;
  await owner.put(`/vaults/${ids.Docker}/members/${eveId}`, { role: 'viewer' });
});
afterAll(async () => {
  await srv?.close();
});

describe('course_map', () => {
  it('lists the areas with the courses the user sees; foreign courses only as a number', async () => {
    const { msgs } = await ask(owner, call('course_map', {}));
    expect(msgs).toContain('IT (blue, 5 Kurse): Docker, Git, Kubernetes, Podman + 1 Kurs(e) anderer Nutzer');
    expect(msgs).not.toContain('Bobs Netzwerk');
  });
});

describe('course_areas', () => {
  it('splits IT in one call: a new area, three courses moved, one card with before → after', async () => {
    const steps = [
      { op: 'create', name: 'Containerisierung', color: 'teal' },
      { op: 'assign', course: 'Docker', area: 'containerisierung' },
      { op: 'assign', course: 'Kubernetes', area: 'Containerisierung' },
      { op: 'assign', course: 'Podman', area: 'Containerisierung' },
      { op: 'move', area: 'Containerisierung', position: 0 },
    ];
    const { cards, msgs } = await ask(owner, call('course_areas', { steps }));
    expect(cards).toHaveLength(1);
    expect(cards[0].areas).toEqual({
      steps: [
        { op: 'create', name: 'Containerisierung', color: 'teal' },
        { op: 'move', area: 'Containerisierung', position: 0 },
      ],
      moves: ['Docker', 'Kubernetes', 'Podman'].map((course) => ({ course, from: 'IT', to: 'Containerisierung' })),
    });
    expect(msgs).toContain('Kurskarte umgebaut');
    expect(await areaOf('Docker')).toBe('Containerisierung');
    expect(await areaOf('Git')).toBe('IT');
    expect((await map(owner)).areas.map((a) => a.name)).toEqual(['Containerisierung', 'IT']);
    const log = (await owner.get('/admin/audit?q=course.areas')).body;
    expect(JSON.stringify(log)).toContain('course.areas');
  });

  it('deleting an area with courses fails as a whole – also when the courses are someone else’s', async () => {
    const steps = [
      { op: 'rename', area: 'Containerisierung', name: 'Container' },
      { op: 'assign', course: 'Git', area: null },
      { op: 'delete', area: 'IT' },
    ];
    const { cards, msgs } = await ask(owner, call('course_areas', { steps }));
    expect(cards).toHaveLength(0);
    expect(msgs).toContain('enthält noch einen Kurs');
    expect(await areaOf('Docker')).toBe('Containerisierung');
    expect(await areaOf('Git')).toBe('IT');
  });

  it('an empty area may go; a denied card changes nothing', async () => {
    await owner.post('/courses/areas', { name: 'Leer' });
    const { cards } = await ask(owner, call('course_areas', { steps: [{ op: 'delete', area: 'leer' }] }), 'deny');
    expect(cards[0].areas!.steps).toEqual([{ op: 'delete', area: 'Leer' }]);
    expect((await map(owner)).areas.some((a) => a.name === 'Leer')).toBe(true);
    await ask(owner, call('course_areas', { steps: [{ op: 'delete', area: 'Leer' }] }));
    expect((await map(owner)).areas.some((a) => a.name === 'Leer')).toBe(false);
  });

  it('rights: a reader has no course_areas; a course of someone else cannot be moved', async () => {
    const { msgs } = await ask(eve, call('course_areas', { steps: [{ op: 'create', name: 'Eve' }] }));
    expect(msgs).not.toContain('Kurskarte umgebaut');
    expect((await map(owner)).areas.some((a) => a.name === 'Eve')).toBe(false);
    const { cards, msgs: m2 } = await ask(bob, call('course_areas', { steps: [{ op: 'assign', course: 'Docker', area: null }] }));
    expect(cards).toHaveLength(0);
    expect(m2).toContain('Den Kurs oder das geplante Thema „Docker“ gibt es nicht oder du darfst es nicht ändern');
    expect(await areaOf('Docker')).toBe('Containerisierung');
  });

  it('a rename onto an existing name and an unknown area are refused before the card', async () => {
    const { cards, msgs } = await ask(owner, call('course_areas', { steps: [{ op: 'rename', area: 'IT', name: 'containerisierung' }] }));
    expect(cards).toHaveLength(0);
    expect(msgs).toContain('gibt es schon');
    const { msgs: m2 } = await ask(owner, call('course_areas', { steps: [{ op: 'assign', course: 'Git', area: 'Sport' }] }));
    expect(m2).toContain('Den Bereich „Sport“ gibt es nicht');
  });

  it('counts as writing for group rules', async () => {
    const { toolFamilyOf } = await import('@vault/shared');
    expect(toolFamilyOf('vault', 'course_areas')).toBe('vaultWrite');
  });
});

describe('planned topics in areas (C-10)', () => {
  it('a planned topic of a learning path is placed by course_areas; course_map lists it; the map shows it to readers of the course only', async () => {
    const id = await course(owner, 'Netzwerk-Basis');
    await owner.put(`/vaults/${id}/settings`, { course: { path: { topic: 'Netzwerk', next: [{ title: 'Subnetting vertiefen' }, { title: 'Routing' }] } } });
    const steps = [
      { op: 'create', name: 'Netzwerk', color: 'teal' },
      { op: 'assign', course: 'Netzwerk-Basis', area: 'Netzwerk' },
      { op: 'assign', course: 'subnetting vertiefen', area: 'Netzwerk' },
    ];
    const { cards } = await ask(owner, call('course_areas', { steps }));
    expect(cards[0].areas!.moves).toEqual([
      { course: 'Netzwerk-Basis', from: null, to: 'Netzwerk' },
      { course: 'Subnetting vertiefen', from: null, to: 'Netzwerk', planned: true },
    ]);
    const m = await map(owner);
    const net = m.areas.find((a) => a.name === 'Netzwerk')!.id;
    expect(m.topicAreas).toEqual([{ key: 't:subnetting vertiefen', areaId: net }]);
    // Bob sees no link of that course: no planned topic either.
    expect((await map(bob)).topicAreas).toEqual([]);
    const { msgs } = await ask(owner, call('course_map', {}));
    expect(msgs).toContain('Netzwerk (teal, 1 Kurse, 1 geplant): Netzwerk-Basis; geplant: Subnetting vertiefen');
    expect(msgs).toContain('Geplante Themen ohne Bereich: Routing');
  });

  it('an area with a planned topic is not empty; the route sets a topic area; a course made from the topic takes the area', async () => {
    const { msgs } = await ask(owner, call('course_areas', { steps: [{ op: 'assign', course: 'Netzwerk-Basis', area: null }, { op: 'delete', area: 'Netzwerk' }] }));
    expect(msgs).toContain('enthält noch einen Kurs bzw. ein geplantes Thema');
    const net = (await map(owner)).areas.find((a) => a.name === 'Netzwerk')!.id;
    expect((await owner.put('/courses/topics/area', { title: 'Routing', areaId: net })).status).toBe(200);
    expect((await owner.put('/courses/topics/area', { title: 'Gibt es nicht', areaId: net })).status).toBe(404);
    expect((await eve.put('/courses/topics/area', { title: 'Routing', areaId: null })).status).toBe(403);
    expect((await map(owner)).topicAreas.map((t) => t.key).sort()).toEqual(['t:routing', 't:subnetting vertiefen']);
    const routing = await course(owner, 'Routing');
    expect(await areaOf('Routing')).toBe('Netzwerk');
    expect((await map(owner)).topicAreas.map((t) => t.key)).toEqual(['t:subnetting vertiefen']);
    expect(routing).toBeTruthy();
  });
});

describe('links and merges in the rebuild (C-11)', () => {
  const linkNames = async () => {
    const m = await map(owner);
    const n = (e: { vaultId: string | null; title: string }) => (e.vaultId ? m.courses.find((c) => c.vaultId === e.vaultId)?.name : e.title);
    return m.links.map((l) => `${n(l.from)} > ${n(l.to)}`);
  };
  it('course_map names what stands alone in an area; link joins Docker → Podman, Kubernetes on one card', async () => {
    const { msgs } = await ask(owner, call('course_map', {}));
    expect(msgs).toContain('ohne Verbindung im Bereich: Docker, Kubernetes, Podman');
    const steps = [
      { op: 'link', from: 'Docker', to: 'Podman', why: 'Podman nutzt dieselben Images' },
      { op: 'link', from: 'docker', to: 'Kubernetes' },
      { op: 'link', from: 'Docker', to: 'Podman' },
    ];
    const { cards } = await ask(owner, call('course_areas', { steps }));
    expect(cards[0].areas).toEqual({
      steps: [],
      moves: [],
      links: [
        { from: 'Docker', to: 'Podman', why: 'Podman nutzt dieselben Images' },
        { from: 'Docker', to: 'Kubernetes' },
      ],
    });
    expect(await linkNames()).toEqual(expect.arrayContaining(['Docker > Podman', 'Docker > Kubernetes']));
    const again = await ask(owner, call('course_areas', { steps: [{ op: 'link', from: 'Docker', to: 'Podman' }] }));
    expect(again.cards).toHaveLength(0);
    expect(again.msgs).toContain('Damit ändert sich nichts.');
    const { msgs: m2 } = await ask(owner, call('course_map', {}));
    expect(m2).toMatch(/Verknüpfungen: (Docker → Podman, Docker → Kubernetes|Docker → Kubernetes, Docker → Podman)/);
  });

  it('rights: Bob cannot link courses he cannot open; a link needs a course end', async () => {
    const { cards, msgs } = await ask(bob, call('course_areas', { steps: [{ op: 'link', from: 'Docker', to: 'Bobs Netzwerk' }] }));
    expect(cards).toHaveLength(0);
    expect(msgs).toContain('„Docker“ ist weder ein Kurs noch ein geplantes Thema');
    const { msgs: m2 } = await ask(owner, call('course_areas', { steps: [{ op: 'link', from: 'Docker', to: 'docker' }] }));
    expect(m2).toContain('baut nicht auf sich selbst auf');
  });

  it('unlink of a link from a learning path takes it out of the path too (it does not come back)', async () => {
    expect(await linkNames()).toContain('Netzwerk-Basis > Routing');
    const { cards } = await ask(owner, call('course_areas', { steps: [{ op: 'unlink', from: 'Netzwerk-Basis', to: 'Routing' }] }));
    expect(cards[0].areas!.unlinks).toEqual([{ from: 'Netzwerk-Basis', to: 'Routing' }]);
    expect(await linkNames()).not.toContain('Netzwerk-Basis > Routing');
    const path = (await owner.get(`/vaults/${ids['Netzwerk-Basis']}/settings`)).body.settings.course.path;
    expect(path.next.map((n: { title: string }) => n.title)).toEqual(['Subnetting vertiefen']);
    const { msgs } = await ask(owner, call('course_areas', { steps: [{ op: 'unlink', from: 'Docker', to: 'Git' }] }));
    expect(msgs).toContain('Die Verknüpfung „Docker“ → „Git“ gibt es nicht.');
  });

  it('merge: a planned topic named like a course becomes its other name – links, area and later saves follow', async () => {
    await course(owner, 'Subnetting');
    const { msgs } = await ask(owner, call('course_map', {}));
    expect(msgs).toContain('Vermutlich doppelt');
    expect(msgs).toContain('„Subnetting vertiefen“ ≈ „Subnetting“');
    const { cards } = await ask(owner, call('course_areas', { steps: [{ op: 'merge', topic: 'subnetting vertiefen', into: 'Subnetting' }] }));
    expect(cards[0].areas!.merges).toEqual([{ topic: 'Subnetting vertiefen', into: 'Subnetting' }]);
    expect(await linkNames()).toContain('Netzwerk-Basis > Subnetting');
    expect(await areaOf('Subnetting')).toBe('Netzwerk');
    expect((await map(owner)).topicAreas).toEqual([]);
    const sub = (await owner.get(`/vaults/${ids.Subnetting}/settings`)).body.settings.course.path;
    expect(sub.aliases).toEqual(['Subnetting vertiefen']);
    // Saving the other course's path again keeps the link on the course.
    const basis = (await owner.get(`/vaults/${ids['Netzwerk-Basis']}/settings`)).body.settings.course.path;
    await owner.put(`/vaults/${ids['Netzwerk-Basis']}/settings`, { course: { path: basis } });
    expect(await linkNames()).toContain('Netzwerk-Basis > Subnetting');
    const { msgs: m2 } = await ask(owner, call('course_areas', { steps: [{ op: 'merge', topic: 'Docker', into: 'Subnetting' }] }));
    expect(m2).toContain('ist kein geplantes Thema');
  });

  it('similar titles: same first real word and half the words', () => {
    expect(similarTitle('Binärzahlen und Zweierpotenzen', 'Binärzahlen und Zahlensysteme')).toBe(true);
    expect(similarTitle('Subnetting und Routing vertiefen', 'Subnetting')).toBe(true);
    expect(similarTitle('Docker- und Container-Netzwerke', 'Docker Grundlagen')).toBe(false);
    expect(similarTitle('LLMs selbst hosten im Netzwerk', 'Lokale LLMs für Einsteiger')).toBe(false);
    expect(similarTitle('Docker Grundlagen', 'Grundlagen Netzwerke')).toBe(false);
  });
});

describe('planned topics linked to each other (C-12)', () => {
  it('the AI links two planned topics; only readers who see both topics see the link; the route needs both topics and the rights of areas', async () => {
    const id = await course(owner, 'Grundlagen 2212');
    await owner.put(`/vaults/${id}/settings`, { course: { path: { next: [{ title: 'Thema A 2212' }, { title: 'Thema B 2212' }, { title: 'Thema C 2212' }] } } });
    const { cards } = await ask(owner, call('course_areas', { steps: [{ op: 'link', from: 'Thema A 2212', to: 'thema b 2212', why: 'A vor B' }] }));
    expect(cards[0].areas!.links).toEqual([{ from: 'Thema A 2212', to: 'Thema B 2212', why: 'A vor B', fromPlanned: true, toPlanned: true }]);
    const pair = (m: CourseMapDTO) => m.links.find((l) => l.from.title === 'Thema A 2212' && l.to.title === 'Thema B 2212');
    const link = pair(await map(owner))!;
    expect(link.canEdit).toBe(true);
    expect(pair(await map(bob))).toBeUndefined();
    // By hand: both topics must be the user's; a reader without them gets 404 on delete.
    expect((await owner.post('/courses/links', { from: { title: 'Thema B 2212' }, to: { title: 'Gibt es nicht 2212' } })).status).toBe(400);
    const made = await owner.post('/courses/links', { from: { title: 'Thema B 2212' }, to: { title: 'Thema C 2212' } });
    expect(made.status).toBe(200);
    expect((await bob.del(`/courses/links/${made.body.id}`)).status).toBe(404);
    expect((await bob.post('/courses/links', { from: { title: 'Thema B 2212' }, to: { title: 'Thema C 2212' } })).status).toBe(400);
    expect((await owner.del(`/courses/links/${made.body.id}`)).status).toBe(200);
    expect((await owner.del(`/courses/links/${link.id}`)).status).toBe(200);
  });
});

describe('the hint', () => {
  it('names the areas; the rebuild only with the right to change them', () => {
    expect(courseAreasHint(['IT (4)', 'Sport (1)'], false)).toBe('Kurskarte – Bereiche: IT (4), Sport (1). Gib bei course_create (path.area) einen vorhandenen Bereich an; einen neuen nur, wenn keiner passt.');
    expect(courseAreasHint(['IT (7)'], true)).toContain('course_areas mit allen Schritten in einem Aufruf');
  });
});
