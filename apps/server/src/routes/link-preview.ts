import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LINK_PREVIEW_MAX_URL } from '@vault/shared';
import { parse, requireUser, type Services } from '../app.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { LinkPreviewError, LinkPreviewService, type PageFetcher } from '../services/link-preview.js';

const querySchema = z.object({
  url: z.string().min(1).max(LINK_PREVIEW_MAX_URL),
  refresh: z.enum(['0', '1']).optional(),
  /** AI answers: only what is cached already (S-133). */
  cached: z.enum(['0', '1']).optional(),
});

const perUser = (prefix: string) => (req: FastifyRequest) => `${prefix}:${req.auth?.user.id ?? req.ip}`;

/**
 * Link cards (2.24): GET /link-preview?url= returns the metadata of a linked page, GET /link-preview/image?u= the
 * proxied picture. Both need a session and the admin switch "Link-Vorschau erlauben"; rate limited per user.
 */
export async function linkPreviewRoutes(api: FastifyInstance, s: Services, given?: LinkPreviewService) {
  // AI_MOCK: YouTube's oEmbed answers from the test routes too.
  // 2.26: X posts through fxtwitter only while the admin allows it (the post's address goes to that third party).
  const xViaFx = () => s.users.getSettings().linkPreviewsX;
  const mock = s.config.ai.mockProvider
    ? { oembedUrl: 'https://yt.linkmock.test/oembed', youtubeWatchUrl: 'https://yt.linkmock.test/watch', redditBase: 'https://reddit.linkmock.test', fxBase: 'https://fx.linkmock.test', xOembedUrl: 'https://xoembed.linkmock.test/oembed' }
    : {};
  const service = given ?? new LinkPreviewService(s.db, s.config.dataDir, { ...mock, xViaFx });
  const allowed = (req: FastifyRequest) => {
    requireUser(req);
    if (!s.users.getSettings().linkPreviews) throw new HttpError(403, 'link_previews_off', 'Link-Vorschau ist auf diesem Server abgeschaltet');
  };

  // AI_MOCK (end-to-end tests): pages of *.linkmock.test come from the local test routes, without a network.
  if (s.config.ai.mockProvider && !given) service.setFetcher(mockFetcher(api));

  api.get('/link-preview', { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: perUser('lp') } } }, async (req) => {
    allowed(req);
    const q = parse(querySchema, req.query);
    try {
      return await service.get(q.url, { refresh: q.refresh === '1', cachedOnly: q.cached === '1' });
    } catch (e) {
      if (e instanceof LinkPreviewError) throw badRequest(e.message);
      throw e;
    }
  });

  api.get<{ Querystring: { u?: string } }>('/link-preview/image', { config: { rateLimit: { max: 240, timeWindow: '1 minute', keyGenerator: perUser('lpi') } } }, async (req, reply) => {
    allowed(req);
    let data: Buffer;
    try {
      data = await service.image(String(req.query.u ?? ''));
    } catch (e) {
      if (e instanceof LinkPreviewError) throw notFound(e.message);
      throw e;
    }
    reply.header('Cache-Control', 'private, max-age=604800, immutable');
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('Content-Disposition', 'inline; filename="vorschau.webp"');
    return reply.type('image/webp').send(data);
  });
  return service;
}

/** Fetcher of the end-to-end tests: https://<name>.linkmock.test/<path> → GET /api/v1/_test/links/<name>/<path>. */
function mockFetcher(api: FastifyInstance): PageFetcher {
  return async (url, opts) => {
    const u = new URL(url);
    if (!u.hostname.endsWith('.linkmock.test')) throw new LinkPreviewError('Im Testmodus nur *.linkmock.test');
    const name = u.hostname.slice(0, -'.linkmock.test'.length);
    const res = await api.inject({ method: 'GET', url: `/api/v1/_test/links/${name}${u.pathname}${u.search}` });
    if (res.statusCode >= 400) throw new LinkPreviewError(`Seite antwortet mit ${res.statusCode}`);
    const body = res.rawPayload;
    const max = opts.maxBytes ?? body.length;
    return { url, contentType: String(res.headers['content-type'] ?? ''), body: body.subarray(0, max), truncated: body.length > max };
  };
}
