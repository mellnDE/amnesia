import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CourseMapDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.28 (C): the central course map – the learning paths of courses become links in the database (fixed to a vault when
 * a title names a course, else a planned topic that a later course takes over), areas, and the rights: a reader sees
 * only courses they can open; links and areas change only with the right to edit a course.
 */

let srv: TestServer;
let admin: Client;
let bob: Client;
let eve: Client;
let linux = '';
let docker = '';
let bobsOwn = '';

const map = async (c: Client) => (await c.get('/courses/map')).body as CourseMapDTO;
async function course(c: Client, name: string, path?: unknown) {
  const id = (await c.post('/vaults', { name })).body.vault.id as string;
  await c.post(`/vaults/${id}/files`, { path: 'Lektion.md', type: 'file', content: '# L' });
  expect((await c.put(`/vaults/${id}/settings`, { course: { enabled: true, ...(path ? { path } : {}) } })).status).toBe(200);
  return id;
}

beforeAll(async () => {
  srv = await startServer();
  admin = await setupAdmin(srv);
  bob = await createUser(admin, srv, 'bob', { capabilities: ['vault.create'] });
  eve = await createUser(admin, srv, 'eve', { capabilities: [] });
  linux = await course(admin, 'Linux-Grundlagen', { topic: 'Linux' });
  docker = await course(admin, 'Docker', { topic: 'Docker', prerequisites: [{ title: 'Linux', why: 'Shell' }, { title: 'Netzwerk-Basics' }], next: [{ title: 'Kubernetes', needs: ['YAML'] }] });
  const eveId = (await eve.get('/auth/me')).body.user.id;
  // Eve reads Docker only.
  expect((await admin.put(`/vaults/${docker}/members/${eveId}`, { role: 'viewer' })).status).toBe(200);
});
afterAll(async () => {
  await srv?.close();
});

describe('learning paths become links', () => {
  it('a title naming a course is a fixed link, the rest planned topics', async () => {
    const m = await map(admin);
    const pairs = m.links.map((l) => `${l.from.vaultId ?? l.from.title} > ${l.to.vaultId ?? l.to.title}`);
    expect(pairs.sort()).toEqual([`${docker} > Kubernetes`, `${linux} > ${docker}`, `Netzwerk-Basics > ${docker}`].sort());
    expect(m.links.find((l) => l.from.vaultId === linux)).toMatchObject({ why: 'Shell', canEdit: true, from: { title: 'Linux-Grundlagen' } });
    expect(m.links.find((l) => l.to.title === 'Kubernetes')!.needs).toEqual(['YAML']);
    const row = srv.services.db.get<{ from_vault: string }>("SELECT from_vault FROM course_links WHERE why = 'Shell'");
    expect(row!.from_vault).toBe(linux);
  });

  it('setting the path again replaces its links; a course made later takes over a planned topic', async () => {
    await admin.put(`/vaults/${docker}/settings`, { course: { path: { topic: 'Docker', prerequisites: [{ title: 'Linux' }], next: [{ title: 'Kubernetes' }] } } });
    expect((await map(admin)).links).toHaveLength(2);
    const k8s = await course(admin, 'Kubernetes');
    const l = (await map(admin)).links.find((x) => x.from.vaultId === docker)!;
    expect(l.to).toEqual({ vaultId: k8s, title: 'Kubernetes' });
    // Stored with the vault now (renaming the course keeps the link).
    expect(srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course_links WHERE to_vault = ?', k8s)!.n).toBe(1);
  });

  it('courses from before the map are taken over once at the start', () => {
    expect(srv.services.courseMap.imported(docker)).toBe(true);
    expect(srv.services.courseMap.imported(linux)).toBe(true);
  });
});

describe('rights', () => {
  it('a reader sees only their courses and the links among them; may change nothing', async () => {
    const m = await map(eve);
    expect(m.courses.map((c) => c.vaultId)).toEqual([docker]);
    expect(m.courses[0].canEdit).toBe(false);
    expect(m.canEditAreas).toBe(false);
    // Linux and Kubernetes are not hers: only links with a planned or own end remain – here none.
    expect(m.links.every((l) => (l.from.vaultId === docker || !l.from.vaultId) && (l.to.vaultId === docker || !l.to.vaultId))).toBe(true);
    expect((await eve.post('/courses/links', { from: { title: 'Git' }, to: { vaultId: docker } })).status).toBe(403);
    expect((await eve.post('/courses/areas', { name: 'IT' })).status).toBe(403);
    expect((await eve.put(`/courses/${docker}/area`, { areaId: null })).status).toBe(403);
  });

  it('a link to a course one cannot open is refused (no existence leak)', async () => {
    bobsOwn = await course(bob, 'Bobs Kurs');
    expect((await bob.post('/courses/links', { from: { vaultId: linux }, to: { vaultId: bobsOwn } })).status).toBe(404);
    const ok = await bob.post('/courses/links', { from: { title: 'Mathe' }, to: { vaultId: bobsOwn }, why: 'Rechnen' });
    expect(ok.status).toBe(200);
    // Others cannot see or delete it.
    expect((await eve.del(`/courses/links/${ok.body.id}`)).status).toBe(404);
    expect((await bob.patch(`/courses/links/${ok.body.id}`, { why: 'Logik' })).status).toBe(200);
    expect((await map(bob)).links.find((l) => l.id === ok.body.id)!.why).toBe('Logik');
    expect((await bob.del(`/courses/links/${ok.body.id}`)).status).toBe(200);
  });

  it('nothing on itself, not two planned ends', async () => {
    expect((await admin.post('/courses/links', { from: { vaultId: linux }, to: { vaultId: linux } })).status).toBe(400);
    expect((await admin.post('/courses/links', { from: { title: 'A' }, to: { title: 'B' } })).status).toBe(400);
  });
});

describe('areas', () => {
  it('made, given to courses, moved, deleted (its courses keep their links)', async () => {
    const it = (await admin.post('/courses/areas', { name: 'IT', color: 'blue' })).body.area;
    const sport = (await bob.post('/courses/areas', { name: 'Sport' })).body.area;
    // The same name again: the same area.
    expect((await admin.post('/courses/areas', { name: 'it' })).body.area.id).toBe(it.id);
    expect((await admin.put(`/courses/${docker}/area`, { areaId: it.id })).status).toBe(200);
    expect((await admin.put(`/courses/${linux}/area`, { areaId: it.id })).status).toBe(200);
    // Bob may not place a course he cannot edit.
    expect((await bob.put(`/courses/${docker}/area`, { areaId: sport.id })).status).toBe(404);
    let m = await map(admin);
    expect(m.courses.find((c) => c.vaultId === docker)!.areaId).toBe(it.id);
    await admin.patch(`/courses/areas/${sport.id}`, { position: 0 });
    m = await map(admin);
    expect(m.areas.map((a) => a.name)).toEqual(['Sport', 'IT']);
    const links = m.links.length;
    expect((await admin.del(`/courses/areas/${it.id}`)).status).toBe(200);
    m = await map(admin);
    expect(m.courses.find((c) => c.vaultId === docker)!.areaId).toBeNull();
    expect(m.links).toHaveLength(links);
  });

  it('a vault that is no course gets no area', async () => {
    const plain = (await admin.post('/vaults', { name: 'Notizen' })).body.vault.id;
    expect((await admin.put(`/courses/${plain}/area`, { areaId: null })).status).toBe(400);
  });
});

describe('update from 2.27', () => {
  it('the learning paths of existing courses become links once, at the start', async () => {
    // As before the map: no links, nothing taken over.
    srv.services.db.run('DELETE FROM course_links');
    srv.services.db.run('DELETE FROM course_path_imported');
    const dataDir = srv.dataDir;
    await srv.stop();
    srv = await startServer({ dataDir });
    await waitFor(() => srv.services.courseMap.imported(docker), 5000, 'import');
    const rows = srv.services.db.all<{ from_vault: string | null; to_vault: string | null; origin: string }>('SELECT from_vault, to_vault, origin FROM course_links WHERE origin = ?', docker);
    expect(rows).toHaveLength(2);
    expect(rows.some((r) => r.from_vault === linux && r.to_vault === docker)).toBe(true);
    // Once: a link deleted on the map stays deleted after the next start.
    srv.services.db.run('DELETE FROM course_links WHERE origin = ?', docker);
    await srv.stop();
    srv = await startServer({ dataDir });
    await new Promise((r) => setTimeout(r, 300));
    expect(srv.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM course_links WHERE origin = ?', docker)!.n).toBe(0);
  });
});
