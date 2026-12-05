import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CourseTargetDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.30 (C): the fixed track to a target course – one target per user, the line computed per reader from the map as
 * they see it. Rights: only courses the reader can open, nothing about foreign ones (no titles, same 404).
 */

let srv: TestServer;
let admin: Client;
let eve: Client;
let linux = '';
let docker = '';
let k8s = '';
let secret = '';

const target = async (c: Client) => (await c.get('/courses/target')).body as CourseTargetDTO;
const titles = (t: CourseTargetDTO) => t.steps.map((s) => `${s.title}:${s.kind}:${s.status}${s.skipped ? ':skipped' : ''}`);
async function course(c: Client, name: string, path?: unknown) {
  const id = (await c.post('/vaults', { name })).body.vault.id as string;
  await c.post(`/vaults/${id}/files`, { path: 'Lektion.md', type: 'file', content: '# L' });
  expect((await c.put(`/vaults/${id}/settings`, { course: { enabled: true, ...(path ? { path } : {}) } })).status).toBe(200);
  return id;
}
const finish = (c: Client, id: string) => c.put(`/vaults/${id}/course/progress`, { path: 'Lektion.md', done: true });

beforeAll(async () => {
  srv = await startServer();
  admin = await setupAdmin(srv);
  eve = await createUser(admin, srv, 'eve', { capabilities: [] });
  linux = await course(admin, 'Linux-Grundlagen', { topic: 'Linux' });
  docker = await course(admin, 'Docker', { topic: 'Docker', prerequisites: [{ title: 'Linux' }, { title: 'Netzwerk-Basics' }] });
  k8s = await course(admin, 'Kubernetes', { topic: 'Kubernetes', prerequisites: [{ title: 'Docker' }] });
  // A course only the admin opens, in front of Linux.
  secret = await course(admin, 'Geheime Vorstufe', { topic: 'Geheim', next: [{ title: 'Linux' }] });
  const eveId = (await eve.get('/auth/me')).body.user.id;
  for (const id of [linux, docker, k8s]) expect((await admin.put(`/vaults/${id}/members/${eveId}`, { role: 'viewer' })).status).toBe(200);
});
afterAll(async () => {
  await srv?.close();
});

describe('the fixed track', () => {
  it('nothing set: an empty answer', async () => {
    expect(await target(admin)).toMatchObject({ target: null, steps: [], finished: false, createdAt: null });
    expect((await target(admin)).lost).toBeUndefined();
  });

  it('setting a course gives one line: foundations first (also the missing topic), the target last', async () => {
    const r = await admin.put('/courses/target', { vaultId: k8s });
    expect(r.status).toBe(200);
    const t = r.body as CourseTargetDTO;
    expect(t.target).toEqual({ key: `v:${k8s}`, vaultId: k8s, title: 'Kubernetes' });
    expect(titles(t)).toEqual(['Geheime Vorstufe:course:open', 'Linux-Grundlagen:course:open', 'Netzwerk-Basics:missing:missing', 'Docker:course:open', 'Kubernetes:course:open']);
    expect(t).toMatchObject({ current: 0, passed: 0, finished: false });
    expect(t.createdAt).toBeTruthy();
    expect(await target(admin)).toEqual(t);
  });

  it('progress moves the start; a missing topic holds the track until skipped; skipping can be taken back', async () => {
    await finish(admin, secret);
    await finish(admin, linux);
    let t = await target(admin);
    expect(t.current).toBe(2);
    expect(t.steps[2]).toMatchObject({ kind: 'missing', title: 'Netzwerk-Basics' });
    t = (await admin.post('/courses/target/skip', { key: t.steps[2].key })).body;
    expect(t.steps[2].skipped).toBe(true);
    expect(t).toMatchObject({ current: 3, passed: 3 });
    t = (await admin.post('/courses/target/skip', { key: t.steps[2].key, skipped: false })).body;
    expect(t.current).toBe(2);
    await admin.post('/courses/target/skip', { key: t.steps[2].key });
  });

  it('skip: only steps of the own track, never the target; bad input 400', async () => {
    expect((await admin.post('/courses/target/skip', { key: `v:${k8s}` })).status).toBe(404);
    expect((await admin.post('/courses/target/skip', { key: 't:gibt es nicht' })).status).toBe(404);
    expect((await admin.post('/courses/target/skip', { key: '' })).status).toBe(400);
    expect((await admin.post('/courses/target/skip', { key: 'v:x', extra: 1 })).status).toBe(400);
    expect((await eve.post('/courses/target/skip', { key: `v:${docker}` })).status).toBe(404); // no target set
  });

  it('a made course takes the place of the missing topic; the skip mark goes with the topic', async () => {
    const net = await course(admin, 'Netzwerk-Basics');
    const t = await target(admin);
    expect(titles(t)).toContain('Netzwerk-Basics:course:open');
    expect(t.steps.find((s) => s.vaultId === net)!.skipped).toBe(false);
    expect(t.current).toBe(t.steps.findIndex((s) => s.vaultId === net));
    await finish(admin, net);
    await finish(admin, docker);
    await finish(admin, k8s);
    expect(await target(admin)).toMatchObject({ finished: true, current: 5, passed: 5 });
  });

  it('per reader: each their own target, and only courses they can open are in the line', async () => {
    expect((await target(eve)).target).toBeNull();
    const t = (await eve.put('/courses/target', { vaultId: k8s })).body as CourseTargetDTO;
    expect(t.steps.map((s) => s.title)).not.toContain('Geheime Vorstufe');
    expect(JSON.stringify(t)).not.toContain(secret);
    // „Netzwerk-Basics“ is a course by now that Eve cannot open: its link is not hers, the step is gone (not „missing“).
    expect(t.steps.map((s) => s.title)).toEqual(['Linux-Grundlagen', 'Docker', 'Kubernetes']);
    // Eve's own progress, not the admin's.
    expect(t.steps.every((s) => s.status === 'open')).toBe(true);
    expect((await target(admin)).finished).toBe(true);
  });

  it('a course the reader cannot open and an unknown one answer alike; a topic must be on their map', async () => {
    const foreign = await eve.put('/courses/target', { vaultId: secret });
    const unknown = await eve.put('/courses/target', { vaultId: 'gibt-es-nicht' });
    expect(foreign.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(foreign.body).toEqual(unknown.body);
    expect((await eve.put('/courses/target', { title: 'Geheim' })).status).toBe(404);
    expect((await eve.put('/courses/target', { title: 'Nie gehört' })).status).toBe(404);
    expect((await eve.put('/courses/target', {})).status).toBe(400);
    expect((await eve.put('/courses/target', { vaultId: k8s, title: 'x' })).status).toBe(400);
    // Still the old target.
    expect((await target(eve)).target?.vaultId).toBe(k8s);
    expect((await new Client(srv.url).get('/courses/target')).status).toBe(401);
  });

  it('a planned topic as target: its foundations lead to a step "missing" at the end', async () => {
    await admin.put(`/vaults/${k8s}/settings`, { course: { path: { topic: 'Kubernetes', prerequisites: [{ title: 'Docker' }], next: [{ title: 'Service Mesh' }] } } });
    const t = (await admin.put('/courses/target', { title: 'Service Mesh' })).body as CourseTargetDTO;
    expect(t.target).toEqual({ key: 't:service mesh', vaultId: null, title: 'Service Mesh' });
    expect(t.steps[t.steps.length - 1]).toMatchObject({ kind: 'missing', title: 'Service Mesh' });
    expect(t.finished).toBe(false);
    expect(t.current).toBe(t.steps.length - 1);
    // Setting a target again drops the skipped steps of the old one.
    expect(srv.services.db.get<{ skipped_json: string }>('SELECT skipped_json FROM course_targets WHERE target_title = ?', 'Service Mesh')!.skipped_json).toBe('[]');
  });

  it('access lost: `lost` without title or steps; back when access returns', async () => {
    const eveId = (await eve.get('/auth/me')).body.user.id;
    await admin.del(`/vaults/${k8s}/members/${eveId}`);
    const t = await target(eve);
    expect(t).toMatchObject({ target: null, lost: true, steps: [] });
    expect(JSON.stringify(t)).not.toContain('Kubernetes');
    await admin.put(`/vaults/${k8s}/members/${eveId}`, { role: 'viewer' });
    expect((await target(eve)).target?.title).toBe('Kubernetes');
  });

  it('target deleted: the row goes with the course; DELETE clears', async () => {
    const tmp = await course(admin, 'Wegwerfkurs');
    expect((await admin.put('/courses/target', { vaultId: tmp })).status).toBe(200);
    expect((await admin.del(`/vaults/${tmp}`)).status).toBe(200);
    const adminId = (await admin.get('/auth/me')).body.user.id;
    expect(srv.services.db.get('SELECT 1 FROM course_targets WHERE user_id = ?', adminId)).toBeUndefined();
    expect(await target(admin)).toMatchObject({ target: null });
    expect((await target(admin)).lost).toBeUndefined();
    expect((await eve.del('/courses/target')).status).toBe(200);
    expect((await target(eve)).target).toBeNull();
  });
});
