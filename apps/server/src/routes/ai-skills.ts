import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { aiSkillPatchSchema, aiSkillSchema, aiSkillUrlSchema, type UserDTO } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { badRequest, forbidden } from '../errors.js';
import { SKILL_UPLOAD_MAX } from '../services/ai/skills.js';
import { textOf } from '../services/ai/skill-tools.js';

type IdParams = { Params: { id: string } };
type ImportQuery = { Querystring: { name?: string; replace?: string } };

/**
 * Skills of Ask AI (2.14). Users: their own (when the admin allows it) plus the global ones they may use; the admin
 * manages the global ones with their access. Import from a zip / .skill / SKILL.md upload or an address.
 */
export async function aiSkillRoutes(api: FastifyInstance, s: Services) {
  const { ai, users } = s;
  const skills = ai.skills;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    if (!ai.settings().skills.enabled) throw forbidden('Skills sind abgeschaltet');
    return user;
  };
  const upload = (req: FastifyRequest<ImportQuery>) => {
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    return { name: String(req.query.name ?? 'skill.zip'), data: req.body, replace: req.query.replace === '1' };
  };
  const sendZip = (reply: FastifyReply, zip: { name: string; data: Uint8Array }) =>
    reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename="${zip.name.replace(/[^\w.-]/g, '_')}"`)
      .send(Buffer.from(zip.data));
  const urlLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai-skill-url:${req.auth?.user.id ?? req.ip}` } } };

  /* ---------------- users ---------------- */

  api.get('/ai/skills', async (req) => ({ skills: skills.list(requireAi(req)) }));
  api.get<IdParams>('/ai/skills/:id', async (req) => ({ skill: skills.detail(requireAi(req), req.params.id) }));
  api.get<IdParams & { Querystring: { path?: string } }>('/ai/skills/:id/file', async (req) => {
    const user = requireAi(req);
    const skill = skills.detail(user, req.params.id);
    const file = skill.files.find((f) => f.path === req.query.path);
    if (!file) throw badRequest('Datei nicht gefunden');
    return { path: file.path, size: file.size, text: textOf(skills.readFile(skill.id, file.path)) };
  });
  api.get<IdParams>('/ai/skills/:id/export', async (req, reply) => sendZip(reply, skills.exportZip(requireAi(req), req.params.id)));

  api.post<ImportQuery>('/ai/skills/import', { bodyLimit: SKILL_UPLOAD_MAX + 1024 }, async (req) => {
    const user = requireAi(req);
    const { name, data, replace } = upload(req);
    return skills.importResult(user, skills.importFile(user.id, name, data, replace));
  });
  api.post('/ai/skills/import-url', urlLimit, async (req) => {
    const user = requireAi(req);
    const { url, replace } = parse(aiSkillUrlSchema, req.body);
    return skills.importResult(user, await skills.importUrl(user.id, url, replace));
  });
  api.post('/ai/skills', async (req) => {
    const user = requireAi(req);
    const id = skills.create(user.id, parse(aiSkillSchema, req.body));
    return { skill: skills.detail(user, id) };
  });
  api.patch<IdParams>('/ai/skills/:id', async (req) => {
    const user = requireAi(req);
    const { access: _a, users: _u, groups: _g, ...patch } = parse(aiSkillPatchSchema, req.body);
    skills.update(user.id, req.params.id, patch);
    return { skill: skills.detail(user, req.params.id) };
  });
  api.delete<IdParams>('/ai/skills/:id', async (req) => {
    skills.delete(requireAi(req).id, req.params.id);
    return { ok: true };
  });

  /* ---------------- admin: global skills ---------------- */

  const admin = (req: FastifyRequest): UserDTO => requireCan(req, 'admin.settings');

  api.get('/admin/ai/sandbox', async (req) => {
    admin(req);
    return { sandbox: await ai.sandbox.status(true) };
  });
  api.get('/admin/ai/skills', async (req) => {
    admin(req);
    return { skills: skills.adminList() };
  });
  api.post<ImportQuery>('/admin/ai/skills/import', { bodyLimit: SKILL_UPLOAD_MAX + 1024 }, async (req) => {
    const me = admin(req);
    const { name, data, replace } = upload(req);
    const r = skills.importFile(null, name, data, replace);
    users.audit(me.id, 'ai.skill.import', undefined, { name, ids: r.ids });
    return skills.importResult(null, r);
  });
  api.post('/admin/ai/skills/import-url', urlLimit, async (req) => {
    const me = admin(req);
    const { url, replace } = parse(aiSkillUrlSchema, req.body);
    const r = await skills.importUrl(null, url, replace);
    users.audit(me.id, 'ai.skill.import', undefined, { url, ids: r.ids });
    return skills.importResult(null, r);
  });
  api.post('/admin/ai/skills', async (req) => {
    const me = admin(req);
    const id = skills.create(null, parse(aiSkillSchema, req.body));
    users.audit(me.id, 'ai.skill.create', id);
    return { skill: skills.adminList().find((x) => x.id === id) };
  });
  api.patch<IdParams>('/admin/ai/skills/:id', async (req) => {
    const me = admin(req);
    const patch = parse(aiSkillPatchSchema, req.body);
    skills.update(null, req.params.id, patch);
    users.audit(me.id, 'ai.skill.update', req.params.id, { ...patch, body: patch.body === undefined ? undefined : '…' });
    return { skill: skills.adminList().find((x) => x.id === req.params.id) };
  });
  api.delete<IdParams>('/admin/ai/skills/:id', async (req) => {
    const me = admin(req);
    skills.delete(null, req.params.id);
    users.audit(me.id, 'ai.skill.delete', req.params.id);
    return { ok: true };
  });
  api.get<IdParams & { Querystring: { path?: string } }>('/admin/ai/skills/:id/file', async (req) => {
    admin(req);
    const skill = skills.adminList().find((x) => x.id === req.params.id);
    const file = skill?.files.find((f) => f.path === req.query.path);
    if (!skill || !file) throw badRequest('Datei nicht gefunden');
    return { path: file.path, size: file.size, text: textOf(skills.readFile(skill.id, file.path)) };
  });
  api.get<IdParams>('/admin/ai/skills/:id/export', async (req, reply) => {
    admin(req);
    return sendZip(reply, skills.exportZip(null, req.params.id));
  });
}
