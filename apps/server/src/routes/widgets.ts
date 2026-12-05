import type { FastifyInstance } from 'fastify';
import { isMarkdown, normalizeVaultPath, type RecentFileDTO } from '@vault/shared';
import { z } from 'zod';
import { assertPathAccess, parse, requireUser, userRateKey, vaultAccess, type Services } from '../app.js';
import { badRequest, notFound } from '../errors.js';

/** Backends of the start page widgets: weather (Open-Meteo through the server) and recently opened notes. */
export async function widgetRoutes(api: FastifyInstance, s: Services) {
  const { weather, recent } = s;
  const limit = { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateKey('widgets') } } };

  const enabled = () => {
    if (!s.config.weather.enabled) throw notFound('Das Wetter-Widget ist auf diesem Server deaktiviert');
  };

  api.get<{ Querystring: { q?: string } }>('/widgets/geocode', limit, async (req) => {
    requireUser(req);
    enabled();
    return { places: await weather.geocode(String(req.query.q ?? '')) };
  });

  api.get<{ Querystring: Record<string, string> }>('/widgets/weather', limit, async (req) => {
    requireUser(req);
    enabled();
    const q = parse(
      z.object({ lat: z.coerce.number().min(-90).max(90), lon: z.coerce.number().min(-180).max(180), unit: z.enum(['c', 'f']).default('c') }),
      req.query,
    );
    return { weather: await weather.weather(q.lat, q.lon, q.unit) };
  });

  /** The client reports opened notes (throttled). */
  api.post<{ Params: { id: string } }>('/vaults/:id/recent', async (req) => {
    // Access first: strangers learn nothing about the vault from validation errors.
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    const body = parse(z.object({ path: z.string().min(1).max(1024), edited: z.boolean().optional() }), req.body);
    const edited = !!body.edited;
    // Edits ("Weitermachen") only from members who may write.
    if (edited) vaultAccess(s, req, req.params.id, 'vault.write');
    // Same spelling as the tree and the protections ("./a.md", "a//b.md" or "a\\b.md" would slip past a path check).
    const path = normalizeVaultPath(body.path);
    if (!path) throw badRequest('Ungültiger Pfad');
    if (!isMarkdown(path)) return { ok: true };
    assertPathAccess(s, req, req.params.id, path, edited ? 'write' : 'read');
    recent.touch(user.id, req.params.id, path, edited);
    return { ok: true };
  });

  /** Only notes the user can still reach: member of the vault, not archived, file still exists. */
  api.get<{ Querystring: { limit?: string; mode?: string } }>('/auth/me/recent', async (req): Promise<{ files: RecentFileDTO[] }> => {
    const user = requireUser(req);
    const mode = req.query.mode === 'edited' ? 'edited' : 'opened';
    return { files: recentFilesOf(s, user.id, mode, Math.min(50, Math.max(1, Number(req.query.limit) || 10))) };
  });
}

/**
 * The notes a user opened or edited last that they can still reach: member of the vault, not archived, file still
 * exists (the start page widget, and the `notes.recent` host call of modules, 2.36 B).
 */
export function recentFilesOf(s: Services, userId: string, mode: 'opened' | 'edited', max: number): RecentFileDTO[] {
  const archived = s.overview.archivedIds(userId);
  const out: RecentFileDTO[] = [];
  const trees = new Map<string, Set<string>>();
  for (const r of s.recent.list(userId, mode)) {
    if (out.length >= max) break;
    if (archived.has(r.vaultId) || !s.vaults.roleOf(userId, r.vaultId)) continue;
    let paths = trees.get(r.vaultId);
    if (!paths) trees.set(r.vaultId, (paths = new Set(s.workspace.allPaths(r.vaultId))));
    if (!paths.has(r.path)) continue;
    out.push(r);
  }
  return out;
}
