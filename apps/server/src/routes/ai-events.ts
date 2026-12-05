import type { FastifyInstance, FastifyRequest } from 'fastify';
import { can } from '@vault/shared';
import { requireCan, type Services } from '../app.js';
import { HttpError, forbidden } from '../errors.js';
import type { AiEventSink } from '../services/ai/ai-events.js';

/**
 * Live channel of Ask AI (2.25, D1): `GET /ai/events` streams what changed in the user's chats, folders and tasks
 * (ids and stamps only) to every open tab and device. Signed in by cookie (web) or bearer token (native apps, read with
 * `fetch`, since EventSource cannot send headers).
 */
export async function aiEventRoutes(api: FastifyInstance, s: Services) {
  const events = s.ai.events;
  // Whether a stream may stay open (checked on every heartbeat and on `recheckUser`).
  events.allowed = (userId, sessionId) => {
    const user = s.users.get(userId);
    return !!user && !user.disabled && can(user, 'ai.use') && s.ai.settings().enabled && s.users.sessionActive(sessionId);
  };

  // Opening is limited per user (S-143): a client that reconnects in a loop is slowed down; it falls back to polling.
  api.get('/ai/events', { config: { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai-events:${req.auth?.user.id ?? req.ip}` } } }, async (req, reply) => {
    const user = requireCan(req, 'ai.use');
    if (!s.ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    const res = reply.raw;
    const queued: string[] = [];
    const sink: AiEventSink = {
      write: (chunk) => res.write(chunk),
      end: () => res.end(),
      buffered: () => res.writableLength,
      onDrain: (fn) => res.once('drain', fn),
    };
    const conn = events.connect(user.id, req.auth!.sessionId, {
      ...sink,
      // Nothing may go out before the headers below.
      write: (chunk) => (res.headersSent ? res.write(chunk) : (queued.push(chunk), true)),
    });
    if (!conn) throw new HttpError(503, 'busy', 'Zu viele Live-Verbindungen');
    reply.hijack();
    // Headers set by hooks (CORS for the native apps) are not written by Fastify once the reply is hijacked.
    for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) res.setHeader(k, v as string);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // no-transform: proxies must not compress or buffer the stream.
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

/** Route prefix of the API. */
const PREFIX = '/api/v1';
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Chat id of a request about a message (`/ai/messages/:id/...`), read before the handler (the message may go). */
const messageChat = new WeakMap<FastifyRequest, string>();

/**
 * Writes a user makes through the API reach the live channel here, in one place instead of at every route: after a
 * successful write under `/ai/chats/:id`, `/ai/messages/:id`, `/ai/folders` or `/ai/schedules` the matching event goes
 * out (coalesced by the bus). Writes without a request (answers streaming, runner, scheduler, new and deleted chats)
 * publish in the services themselves.
 */
export function aiEventHooks(app: FastifyInstance, s: Services) {
  const events = s.ai.events;
  const route = (req: FastifyRequest) => {
    const url = req.routeOptions?.url;
    return url?.startsWith(`${PREFIX}/ai/`) ? url.slice(PREFIX.length) : null;
  };
  app.addHook('preHandler', async (req) => {
    if (!WRITES.has(req.method) || !req.auth || !events.connections) return;
    const r = route(req);
    const id = (req.params as { id?: string } | undefined)?.id;
    if (r?.startsWith('/ai/messages/:id') && id) {
      const m = s.db.get<{ chat_id: string }>('SELECT chat_id FROM ai_messages WHERE id = ?', id);
      if (m) messageChat.set(req, m.chat_id);
    }
  });
  app.addHook('onResponse', async (req, reply) => {
    if (!WRITES.has(req.method) || !req.auth || reply.statusCode >= 400 || !events.connections) return;
    const r = route(req);
    if (!r) return;
    const userId = req.auth.user.id;
    const id = (req.params as { id?: string } | undefined)?.id;
    // Only about chats and folders the caller may read (R3-DV01): some writes answer 200 for an unknown or foreign id
    // (`DELETE /ai/folders/:id`, `POST /ai/messages/:id/stop` → ok: false) – their owner must not be nudged by others.
    if (r.startsWith('/ai/folders')) return events.folderChanged(id && events.access.canReadFolder(userId, id) ? id : undefined, userId);
    if (r.startsWith('/ai/schedules')) return events.scheduleChanged(userId, id);
    if (r === '/ai/import' || /^\/ai\/chats\/:id\/(clone|fork)$/.test(r)) return events.chatCreated(undefined, userId);
    // New and deleted chats are told by the chat store (also for runs, retention and temporary chats).
    if (r === '/ai/chats' || (r === '/ai/chats/:id' && req.method === 'DELETE')) return;
    const chatId = r.startsWith('/ai/chats/:id') ? id : r.startsWith('/ai/messages/:id') ? messageChat.get(req) : undefined;
    if (!chatId || !events.access.canReadChat(userId, chatId)) return;
    if (r.startsWith('/ai/chats/:id/goal')) events.goal(chatId);
    else if (r.startsWith('/ai/chats/:id/queue')) events.queue(chatId);
    // Renaming, moving, pinning, archiving, tags: the list shows it.
    // The choice in a comparison moves the current answer: the list's hint (D1) may change with it (D1V-01).
    events.chatChanged(chatId, { meta: r === '/ai/chats/:id' || r === '/ai/messages/:id/arena' });
  });
}
