import type { FastifyInstance } from 'fastify';
import { updateProfileSchema } from '@vault/shared';
import { parse, requireUser, userRateKey, type Services } from '../app.js';
import { badRequest, notFound } from '../errors.js';
import { processAvatar } from '../services/avatars.js';

export async function profileRoutes(api: FastifyInstance, s: Services) {
  const { users, workspace } = s;

  /** Self-service profile: display name, online/invisible status, invitation opt-out. */
  api.patch('/auth/me', async (req) => {
    const me = requireUser(req);
    const input = parse(updateProfileSchema, req.body);
    const user = users.updateProfile(me.id, input);
    // Presence changes apply to open realtime connections immediately (they re-authenticate).
    if (input.presence !== undefined && input.presence !== me.presence) workspace.disconnectUser(me.id);
    if (input.allowInvites !== undefined) users.audit(me.id, 'profile.invites', undefined, { allowInvites: input.allowInvites });
    return { user };
  });

  api.put('/auth/me/avatar', { bodyLimit: 3 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '10 minutes', keyGenerator: userRateKey('avatar') } } }, async (req) => {
    const me = requireUser(req);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    const image = await processAvatar(req.body);
    return { user: users.setAvatar(me.id, image) };
  });

  api.delete('/auth/me/avatar', async (req) => {
    const me = requireUser(req);
    return { user: users.setAvatar(me.id, null) };
  });

  /**
   * Profile pictures are always server-generated WebP files. They are served with a fixed type,
   * nosniff and a sandboxing CSP, so even a crafted upload can never be interpreted as HTML/script.
   */
  api.get<{ Params: { userId: string }; Querystring: { v?: string } }>('/users/:userId/avatar', async (req, reply) => {
    requireUser(req);
    const avatar = users.avatar(req.params.userId);
    if (!avatar) throw notFound('Kein Profilbild');
    const etag = `"av-${req.params.userId}-${avatar.version}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'private, max-age=86400');
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('Content-Disposition', 'inline; filename="avatar.webp"');
    if (req.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply.type('image/webp').send(avatar.data);
  });
}
