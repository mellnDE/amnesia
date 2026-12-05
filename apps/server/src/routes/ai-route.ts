import type { FastifyInstance } from 'fastify';
import { aiRouteRequestSchema, type AiRouteResult } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { forbidden, HttpError } from '../errors.js';
import { fetchRoute, RouteCache, RouteLimiter, RoutingError, type RoutingOptions } from '../services/ai/routing.js';

/**
 * Road routes for maps of interactive views (2.20, S-78): the browser sends the stops, the server asks the routing
 * server the admin set up (`routing.url`; never an address from the request) and returns the simplified line. Any
 * failure is a 502 with a code – the map then draws the straight line.
 */
export async function aiRouteRoutes(api: FastifyInstance, s: Services, opts: RoutingOptions & { perMinute?: number } = {}) {
  const { ai } = s;
  const cache = new RouteCache();
  const limiter = new RouteLimiter(opts.perMinute ?? 30);
  const running = new Map<string, Promise<AiRouteResult>>();

  api.post('/ai/route', async (req) => {
    const user = requireCan(req, 'ai.use');
    const set = ai.settings();
    if (!set.enabled) throw forbidden('Ask AI ist deaktiviert');
    if (!set.tools.uiEnabled || !set.routing.url) throw new HttpError(409, 'routing_off', 'Straßenrouten sind nicht eingerichtet');
    const input = parse(aiRouteRequestSchema, req.body);
    const profile = input.profile ?? set.routing.profile;
    const key = RouteCache.key(set.routing.url, profile, input.points);
    const hit = cache.get(key);
    if (hit) return hit;
    let job = running.get(key);
    if (!job) {
      if (!limiter.take(user.id)) throw new HttpError(429, 'rate_limited', 'Zu viele Routen-Anfragen. Bitte kurz warten.');
      job = fetchRoute(set.routing.url, profile, input.points, opts);
      running.set(key, job);
      void job.then(
        (r) => cache.set(key, r),
        () => {},
      );
      void job.finally(() => running.delete(key)).catch(() => {});
    }
    try {
      return await job;
    } catch (e) {
      if (e instanceof RoutingError) {
        req.log.warn({ code: e.code }, 'routing failed');
        throw new HttpError(502, e.code, e.message);
      }
      throw e;
    }
  });
}
