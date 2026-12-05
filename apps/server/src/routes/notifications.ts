import type { FastifyInstance, FastifyRequest } from 'fastify';
import { NOTIFY_TAB_RE, notificationReadSchema, notificationViewingSchema } from '@vault/shared';
import { parse, requireUser, type Services } from '../app.js';
import { HttpError } from '../errors.js';

/**
 * Notifications (2.32, Paket E): the list of the bell, marking read, deleting – and the live channel `GET /events` of
 * every signed-in user (not tied to Ask AI). Read with `fetch` so the native apps can send their bearer token.
 */
export async function notificationRoutes(api: FastifyInstance, s: Services) {
  const n = s.notify;
  n.events.allowed = (userId, sessionId) => {
    const user = s.users.get(userId);
    return !!user && !user.disabled && s.users.sessionActive(sessionId);
  };

  api.get<{ Querystring: { before?: string } }>('/notifications', async (req) => {
    const user = requireUser(req);
    const before = typeof req.query.before === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(req.query.before) ? req.query.before : undefined;
    return n.list(user.id, before);
  });

  api.post('/notifications/read', async (req) => {
    const user = requireUser(req);
    const input = parse(notificationReadSchema, req.body);
    n.markRead(user.id, 'all' in input ? 'all' : input.ids);
    return { unread: n.unread(user.id) };
  });

  // 2.32 (N-14): the chat a tab shows in front – its answers are not noted while it does, its notes of answers go.
  api.post('/notifications/viewing', async (req) => {
    const user = requireUser(req);
    const input = parse(notificationViewingSchema, req.body);
    const ok = n.events.setViewing(user.id, input.tab, input.chatId);
    if (ok && input.chatId) n.deleteByLink(user.id, 'chat.done', `#/ai/${input.chatId}`);
    return { ok };
  });

  api.delete<{ Params: { id: string } }>('/notifications/:id', async (req) => {
    const user = requireUser(req);
    n.delete(user.id, [req.params.id]);
    return { unread: n.unread(user.id) };
  });

  api.get<{ Querystring: { tab?: string } }>('/events', { config: { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `events:${req.auth?.user.id ?? req.ip}` } } }, async (req, reply) => {
    const user = requireUser(req);
    const res = reply.raw;
    const queued: string[] = [];
    const tab = typeof req.query.tab === 'string' && NOTIFY_TAB_RE.test(req.query.tab) ? req.query.tab : null;
    const conn = n.events.connect(
      user.id,
      req.auth!.sessionId,
      {
        write: (chunk) => (res.headersSent ? res.write(chunk) : (queued.push(chunk), true)),
        end: () => res.end(),
        buffered: () => res.writableLength,
      },
      tab,
    );
    if (!conn) throw new HttpError(503, 'busy', 'Zu viele Live-Verbindungen');
    reply.hijack();
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) res.setHeader(k, v as string);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-Content-Type-Options': 'nosniff',
    });
    res.socket?.setNoDelay(true);
    res.write(queued.join(''));
    queued.length = 0;
    res.on('close', () => conn.close());
  });
}
