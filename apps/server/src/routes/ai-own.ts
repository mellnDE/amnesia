import net from 'node:net';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AI_DEFAULT_URLS,
  USER_CONNECTION_TYPES,
  aiClaudeLoginSchema,
  aiModelAddSchema,
  aiModelPatchSchema,
  aiOAuthCompleteSchema,
  isPlanConnection,
  type UserConnectionType,
  type UserDTO,
} from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { isPrivateAddress } from '../services/ai/web.js';

const OWN_CONNECTIONS_MAX = 10;

const BLOCKED_OWN_HEADERS = new Set([
  'host',
  'cookie',
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'x-key',
  'connection',
  'content-length',
  'transfer-encoding',
]);

const httpUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https?:\/\/[^\s]+$/, 'URL muss mit http:// oder https:// beginnen');

const ownConnectionCreateSchema = z.object({
  name: z.string().trim().min(1, 'Name darf nicht leer sein').max(80),
  type: z.enum(USER_CONNECTION_TYPES),
  baseUrl: httpUrl.optional(),
  apiKey: z.string().trim().max(1000).optional(),
  enabled: z.boolean().default(true),
  headers: z.record(z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/), z.string().max(1000)).default({}),
});

const ownConnectionPatchSchema = z.object({
  name: z.string().trim().min(1, 'Name darf nicht leer sein').max(80).optional(),
  baseUrl: httpUrl.optional(),
  apiKey: z.string().trim().max(1000).optional(),
  enabled: z.boolean().optional(),
  headers: z.record(z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/), z.string().max(1000)).optional(),
});

const ownModelPatchSchema = aiModelPatchSchema.omit({
  isDefault: true,
  access: true,
  users: true,
  groups: true,
  sort: true,
});

const oauthLogoutSchema = z.object({ resetClient: z.boolean().optional() }).strict().optional();

type IdParams = { Params: { id: string } };

/** Rejects loopback, private RFC1918, link-local, metadata and local hostnames for non-admin users. */
export function assertSafeUserBaseUrl(rawUrl: string, isAdmin: boolean): string {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    throw badRequest('Ungültige Basis-URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badRequest('Nur http:// oder https:// ist erlaubt');
  if (isAdmin) return rawUrl;
  if (u.username || u.password) throw badRequest('Zugangsdaten in der URL sind nicht erlaubt');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  if (!host) throw badRequest('Ungültige Basis-URL');
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw badRequest('Private oder lokale IP-Adressen sind für persönliche Verbindungen nicht erlaubt');
    return rawUrl;
  }
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === 'host.docker.internal' ||
    !host.includes('.') ||
    /\.(local|internal|lan|home|home\.arpa|localhost)$/i.test(host)
  ) {
    throw badRequest('Lokale oder interne Adressen sind für persönliche Verbindungen nicht erlaubt');
  }
  return rawUrl;
}

function sanitizeHeaders(raw: Record<string, string> | undefined): Record<string, string> {
  if (!raw) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    const lower = k.trim().toLowerCase();
    if (!lower || BLOCKED_OWN_HEADERS.has(lower) || lower.startsWith('proxy-')) continue;
    if (/[\r\n\0]/.test(v)) continue;
    out[k.trim()] = v;
  }
  return out;
}

/**
 * Per-user AI connections & personal quota (`ai.connections` capability).
 * Users can only access and manage their own connections (`owner_id = user.id AND shared_all = 0`).
 */
export async function aiOwnRoutes(api: FastifyInstance, s: Services) {
  const { ai, users } = s;

  const requireOwnAi = (req: FastifyRequest): UserDTO => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    requireCan(req, 'ai.connections');
    return user;
  };

  const ownConnection = (user: UserDTO, id: string) => {
    const r = s.db.get('SELECT * FROM ai_connections WHERE id = ? AND owner_id = ? AND shared_all = 0', id, user.id);
    if (!r) throw notFound('Verbindung nicht gefunden');
    return r;
  };

  const ownModel = (user: UserDTO, modelId: string) => {
    const m = s.db.get(
      `SELECT m.* FROM ai_models m
       JOIN ai_connections c ON c.id = m.connection_id
       WHERE m.id = ? AND c.owner_id = ? AND c.shared_all = 0`,
      modelId,
      user.id,
    );
    if (!m) throw notFound('Modell nicht gefunden');
    return m;
  };

  const allowedType = (type: string): type is UserConnectionType => (USER_CONNECTION_TYPES as readonly string[]).includes(type);

  api.get('/ai/own/connections', async (req) => {
    const user = requireOwnAi(req);
    return {
      connections: ai.ownConnections(user.id),
      models: ai.ownModels(user.id),
      cliStatus: {
        claudeCode: await ai.claude.status(false),
        antigravity: await ai.agy.status(false),
      },
    };
  });

  api.post('/ai/own/connections', async (req) => {
    const user = requireOwnAi(req);
    const count = s.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_connections WHERE owner_id = ? AND shared_all = 0', user.id)?.n ?? 0;
    if (count >= OWN_CONNECTIONS_MAX) throw badRequest(`Höchstens ${OWN_CONNECTIONS_MAX} eigene Verbindungen erlaubt`);
    const body = req.body as { type?: unknown } | undefined;
    if (body && typeof body.type === 'string' && !allowedType(body.type)) {
      throw badRequest('Dieser Verbindungstyp ist für persönliche Verbindungen nicht erlaubt');
    }
    const input = parse(ownConnectionCreateSchema, req.body);
    if (isPlanConnection(input.type) && input.baseUrl && input.baseUrl !== AI_DEFAULT_URLS[input.type]) {
      throw badRequest('Für Abos kann keine eigene Adresse hinterlegt werden');
    }
    const baseUrl = isPlanConnection(input.type)
      ? AI_DEFAULT_URLS[input.type]
      : input.type === 'openai'
        ? assertSafeUserBaseUrl(input.baseUrl || AI_DEFAULT_URLS.openai, user.isAdmin)
        : assertSafeUserBaseUrl(input.baseUrl || AI_DEFAULT_URLS[input.type], user.isAdmin);
    const created = ai.createConnection(
      {
        name: input.name,
        type: input.type,
        baseUrl,
        apiKey: isPlanConnection(input.type) ? undefined : input.apiKey,
        enabled: input.enabled,
        headers: sanitizeHeaders(input.headers),
        ownerId: user.id,
        sharedAll: false,
      },
      user.id,
    );
    // Defense-in-depth: restrict connection access to the owner only.
    await ai.updateConnection(created.id, { access: 'restricted', users: [user.id], groups: [] }, user.id);
    const connection = { ...ai.ownConnections(user.id).find((c) => c.id === created.id)!, isOwn: true };
    users.audit(user.id, 'ai.connection.create', connection.id, { name: input.name, type: input.type, own: true });
    return { connection };
  });

  api.patch<IdParams>('/ai/own/connections/:id', async (req) => {
    const user = requireOwnAi(req);
    const existing = ownConnection(user, req.params.id);
    const patch = parse(ownConnectionPatchSchema, req.body);
    if (isPlanConnection(existing.type) && patch.baseUrl !== undefined && patch.baseUrl !== AI_DEFAULT_URLS[existing.type as keyof typeof AI_DEFAULT_URLS]) {
      throw badRequest('Für Abos kann keine eigene Adresse hinterlegt werden');
    }
    const baseUrl = isPlanConnection(existing.type)
      ? undefined
      : patch.baseUrl !== undefined
        ? assertSafeUserBaseUrl(patch.baseUrl, user.isAdmin)
        : undefined;
    if (baseUrl !== undefined && baseUrl !== existing.base_url && existing.api_key_enc && patch.apiKey === undefined) {
      throw badRequest('Beim Ändern der Adresse bitte den API-Schlüssel erneut angeben');
    }
    const headers = patch.headers !== undefined ? sanitizeHeaders(patch.headers) : undefined;
    await ai.updateConnection(
      req.params.id,
      {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(patch.apiKey !== undefined && !isPlanConnection(existing.type) ? { apiKey: patch.apiKey } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(headers !== undefined ? { headers } : {}),
        ownerId: user.id,
        sharedAll: false,
      },
      user.id,
    );
    const connection = { ...ai.ownConnections(user.id).find((c) => c.id === req.params.id)!, isOwn: true };
    users.audit(user.id, 'ai.connection.update', connection.id, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.apiKey !== undefined ? { apiKey: '***' } : {}),
      own: true,
    });
    return { connection };
  });

  api.delete<IdParams>('/ai/own/connections/:id', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    await ai.deleteConnection(req.params.id);
    users.audit(user.id, 'ai.connection.delete', req.params.id, { own: true });
    return { ok: true };
  });

  api.post<IdParams>('/ai/own/connections/:id/test', async (req) => {
    const user = requireOwnAi(req);
    const r = ownConnection(user, req.params.id);
    if (!isPlanConnection(r.type)) assertSafeUserBaseUrl(r.base_url, user.isAdmin);
    const models = await ai.providerModels(req.params.id);
    return { ok: true, count: models.length };
  });

  api.post<IdParams>('/ai/own/connections/:id/sync', async (req) => {
    const user = requireOwnAi(req);
    const r = ownConnection(user, req.params.id);
    if (!isPlanConnection(r.type)) assertSafeUserBaseUrl(r.base_url, user.isAdmin);
    const synced = await ai.syncModels(req.params.id);
    users.audit(user.id, 'ai.models.sync', req.params.id, { added: synced.added, own: true });
    return { ...synced, models: synced.models.map((m) => ({ ...m, isOwn: true })) };
  });

  api.post<IdParams>('/ai/own/connections/:id/models', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    const model = await ai.addModel(req.params.id, parse(aiModelAddSchema, req.body));
    users.audit(user.id, 'ai.model.add', req.params.id, { modelId: model.modelId, own: true });
    return { model: { ...model, isOwn: true } };
  });

  /* ChatGPT OAuth for personal ChatGPT subscription */
  api.post<IdParams>('/ai/own/connections/:id/oauth/start', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    return ai.oauthStart(req.params.id, user.id);
  });

  api.post<IdParams>('/ai/own/connections/:id/oauth/complete', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    const { callbackUrl } = parse(aiOAuthCompleteSchema, req.body);
    const connection = { ...(await ai.oauthComplete(req.params.id, callbackUrl, user.id)), isOwn: true };
    users.audit(user.id, 'ai.connection.signin', connection.id, { email: connection.oauth?.email, own: true });
    return { connection };
  });

  api.post<IdParams>('/ai/own/connections/:id/oauth/logout', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    const body = parse(oauthLogoutSchema, req.body ?? undefined);
    const connection = { ...(await ai.oauthLogout(req.params.id, !!body?.resetClient)), isOwn: true };
    users.audit(user.id, 'ai.connection.signout', connection.id, { own: true });
    return { connection };
  });

  /* CLI plan login (Claude Code / Antigravity) */
  api.post<IdParams>('/ai/own/connections/:id/cli/login/start', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    return ai.cliLoginStart(req.params.id);
  });

  api.post<IdParams>('/ai/own/connections/:id/cli/login/complete', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    const { code } = parse(aiClaudeLoginSchema, req.body);
    const connection = { ...(await ai.cliLoginComplete(req.params.id, code)), isOwn: true };
    users.audit(user.id, 'ai.connection.signin', connection.id, { email: connection.oauth?.email, own: true });
    return { connection };
  });

  for (const route of ['/ai/own/connections/:id/cli/login/logout', '/ai/own/connections/:id/cli/logout']) {
    api.post<IdParams>(route, async (req) => {
      const user = requireOwnAi(req);
      ownConnection(user, req.params.id);
      const connection = { ...(await ai.cliLogout(req.params.id)), isOwn: true };
      users.audit(user.id, 'ai.connection.signout', connection.id, { own: true });
      return { connection };
    });
  }

  api.post<IdParams>('/ai/own/connections/:id/cli/usage', async (req) => {
    const user = requireOwnAi(req);
    ownConnection(user, req.params.id);
    return { connection: { ...(await ai.cliUsage(req.params.id)), isOwn: true } };
  });

  api.patch<IdParams>('/ai/own/models/:id', async (req) => {
    const user = requireOwnAi(req);
    ownModel(user, req.params.id);
    const patch = parse(ownModelPatchSchema, req.body);
    const model = { ...ai.updateModel(req.params.id, patch), isOwn: true };
    users.audit(user.id, 'ai.model.update', model.id, { ...patch, systemPrompt: patch.systemPrompt === undefined ? undefined : '…', own: true });
    return { model };
  });

  api.delete<IdParams>('/ai/own/models/:id', async (req) => {
    const user = requireOwnAi(req);
    ownModel(user, req.params.id);
    ai.deleteModel(req.params.id);
    users.audit(user.id, 'ai.model.delete', req.params.id, { own: true });
    return { ok: true };
  });

  api.get<{ Querystring: { days?: string } }>('/ai/own/usage', async (req) => {
    const user = requireOwnAi(req);
    const days = Number(req.query.days ?? 7);
    return ai.ownUsage(user.id, Number.isFinite(days) ? days : 7);
  });
}
