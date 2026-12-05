import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { archiveLockSchema, archiveUnlockSchema, overviewPrefsSchema, updateVaultGroupSchema, vaultGroupSchema, vaultStateSchema, isMarkdown, type VaultSearchResult, type VaultUniverse } from '@vault/shared';
import { createLinkResolver, splitVaultTarget } from '@vault/markdown';
import { parse, requireUser, userRateKey, vaultAccess, type Services } from '../app.js';
import { HttpError, badRequest } from '../errors.js';
import { searchBudget } from '../services/indexer.js';

/** At most this many vaults in a space's search (a longer list: the client sends none). */
export const SEARCH_VAULTS_MAX = 100;

/** `?vaults=a,b` or `?vaults=a&vaults=b` → the ids (well-formed, deduplicated, at most 100); null: no filter. */
export function searchVaultFilter(raw: unknown): Set<string> | null {
  if (raw === undefined) return null;
  const parts = (Array.isArray(raw) ? raw : [raw]).filter((x): x is string => typeof x === 'string').join(',').split(',');
  const ids = [...new Set(parts.map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_-]{1,64}$/.test(x)))].slice(0, SEARCH_VAULTS_MAX);
  return new Set(ids);
}

/** The user's own vault overview: groups, order, archive and the search across all vaults. */
/** Folders and notes per vault in the vault graph (more would not be readable anyway). */
const UNIVERSE_MAX_ENTRIES = 3000;

export async function overviewRoutes(api: FastifyInstance, s: Services) {
  const { overview, users, vaults, workspace, indexer, protections } = s;

  api.get('/overview', async (req) => {
    const user = requireUser(req);
    return { overview: overview.overview(user.id, req.auth!.sessionId) };
  });

  api.put('/overview', async (req) => {
    const user = requireUser(req);
    const input = parse(overviewPrefsSchema, req.body);
    if (input.own) overview.setSection(user.id, 'own', input.own);
    if (input.shared) overview.setSection(user.id, 'shared', input.shared);
    if (input.groupOrder) overview.orderGroups(user.id, input.groupOrder);
    return { overview: overview.overview(user.id, req.auth!.sessionId) };
  });

  api.post('/vault-groups', async (req) => {
    const user = requireUser(req);
    return { group: overview.createGroup(user.id, parse(vaultGroupSchema, req.body)) };
  });

  api.patch<{ Params: { gid: string } }>('/vault-groups/:gid', async (req) => {
    const user = requireUser(req);
    return { group: overview.updateGroup(user.id, req.params.gid, parse(updateVaultGroupSchema, req.body)) };
  });

  api.delete<{ Params: { gid: string } }>('/vault-groups/:gid', async (req) => {
    const user = requireUser(req);
    overview.deleteGroup(user.id, req.params.gid);
    return { ok: true };
  });

  api.put<{ Params: { id: string } }>('/vaults/:id/state', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.read');
    const input = parse(vaultStateSchema, req.body);
    overview.setState(user.id, req.params.id, input);
    if (input.archived === true && !overview.isUnlocked(user.id, req.auth!.sessionId)) workspace.disconnectSession(req.auth!.sessionId, req.params.id);
    return { vault: overview.decorate(user.id, [vaults.get(req.params.id, vaults.roleOf(user.id, req.params.id) ?? 'viewer')!])[0] };
  });

  /**
   * Search over all accessible vaults: names/descriptions plus the best text passages per vault. `vaults` (2.34, the
   * search of a space): only these of them – it narrows, it never widens; unknown or foreign ids are left out silently.
   */
  api.get<{ Querystring: { q?: string; archive?: string; vaults?: string | string[] } }>(
    '/vaults/search',
    { config: { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: userRateKey('vault-search') } } },
    async (req) => {
    const user = requireUser(req);
    const q = (req.query.q ?? '').trim();
    if (q.length < 2) return { results: [] };
    const archiveMode = req.query.archive === '1';
    const unlocked = overview.isUnlocked(user.id, req.auth!.sessionId);
    if (archiveMode && !unlocked) throw new HttpError(423, 'archive_locked', 'Archiv ist gesperrt');
    const needle = q.toLocaleLowerCase('de');
    const results: VaultSearchResult[] = [];
    // One budget for the texts read for excluded terms with punctuation (Q-200), shared by all vaults of the request.
    const budget = searchBudget();
    const only = searchVaultFilter(req.query.vaults);
    const searched = overview.decorate(user.id, vaults.listForUser(user.id)).filter((v) => !!v.archived === archiveMode && !v.hideFromSearch && (!only || only.has(v.id)));
    // The first access after a restart builds the index of every vault: all at once, not one after the other (Q-198).
    // A vault whose tree cannot be built is left out, not the whole search (Q-205).
    const ok = await Promise.all(searched.map((v) => workspace.tree(v.id).then(() => true, (e) => (req.log.warn({ vaultId: v.id, err: String(e) }, 'vault tree failed'), false))));
    for (const [i, v] of searched.entries()) {
      if (!ok[i]) continue;
      // One vault at a time, other requests in between – also before the first (Q-192).
      await new Promise((r) => setImmediate(r));
      const hidden = protections.lockChecker(v.id, req.auth!.sessionId, 'read');
      // 2.30 (D): pictures whose text matches come after the notes (at most 3 hits per vault in all).
      const notes = indexer.search(v.id, q, 3, hidden, budget);
      const hits = notes.length < 3 ? [...notes, ...s.ocr.search(v.id, q, 3 - notes.length, hidden)] : notes;
      const nameMatch = v.name.toLocaleLowerCase('de').includes(needle) || v.description.toLocaleLowerCase('de').includes(needle);
      if (hits.length || nameMatch) results.push({ vault: { id: v.id, name: v.name, description: v.description, icon: v.icon }, nameMatch, hits });
      if (results.length >= 50) break;
    }
    results.sort((a, b) => Number(b.nameMatch) - Number(a.nameMatch));
    return budget.truncated ? { results, truncated: true } : { results };
  });

  /**
   * The vault graph: all vaults of the user that are neither archived nor hidden from search, with their folders
   * and notes (locked ones left out) and the links between them.
   */
  api.get('/vaults/universe', async (req, reply) => {
    const user = requireUser(req);
    const list = overview.decorate(user.id, vaults.listForUser(user.id)).filter((v) => !v.archived && !v.hideFromSearch);
    const out: VaultUniverse = { serverName: users.getSettings().serverName, vaults: [], links: [] };
    const files = new Map<string, string[]>();
    // Trees of all vaults at once (their first build after a restart reads every vault, Q-198).
    const trees = await Promise.all(list.map((v) => workspace.listTree(v.id).catch((e) => (req.log.warn({ vaultId: v.id, err: String(e) }, 'vault tree failed'), []))));
    for (const [i, v] of list.entries()) {
      const hidden = protections.lockChecker(v.id, req.auth!.sessionId, 'read');
      const entries = trees[i].filter((e) => !hidden(e.path) && !e.path.split('/').some((part) => part.startsWith('.')) && (e.type === 'folder' || isMarkdown(e.path)));
      const shown = entries.slice(0, UNIVERSE_MAX_ENTRIES);
      files.set(v.id, shown.filter((e) => e.type === 'file').map((e) => e.path));
      // 2.30 (B): courses are marked; the app leaves them out unless the reader shows them.
      out.vaults.push({ id: v.id, name: v.name, icon: v.icon, ...(workspace.config.isCourse(v.id) ? { course: true } : {}), entries: shown.map((e) => ({ path: e.path, type: e.type })), truncated: shown.length < entries.length });
    }
    const names = list.map((v) => v.name);
    const byName = new Map(list.map((v) => [v.name.trim().toLowerCase(), v.id]));
    const resolvers = new Map<string, ReturnType<typeof createLinkResolver>>();
    const resolverOf = (id: string) => resolvers.get(id) ?? resolvers.set(id, createLinkResolver(files.get(id) ?? [])).get(id)!;
    for (const v of list) {
      const shown = new Set(files.get(v.id));
      // Only targets with a vault prefix (Q1-04: not every link row of every vault).
      for (const { src, target } of indexer.vaultLinks(v.id)) {
        if (!shown.has(src)) continue;
        const hit = splitVaultTarget(target, names);
        const toVault = hit && byName.get(hit.vault.trim().toLowerCase());
        if (!hit || !toVault || toVault === v.id) continue;
        const resolved = hit.path ? resolverOf(toVault)(hit.path) : null;
        out.links.push({ fromVault: v.id, fromPath: src, toVault, toPath: resolved });
        if (out.links.length >= 5000) break;
      }
    }
    const payload = JSON.stringify(out);
    const etag = `"u-${createHash('sha1').update(payload).digest('base64url')}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'private, no-cache');
    if (req.headers['if-none-match'] === etag) return reply.status(304).send();
    return reply.type('application/json; charset=utf-8').send(payload);
  });

  /* ---------------- archive lock ---------------- */

  api.put('/auth/me/archive-lock', { config: { rateLimit: { max: 10, timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest) => `archive-lock:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
    const me = requireUser(req);
    const input = parse(archiveLockSchema, req.body);
    // Shares the budget of wrong answers with the archive unlock and the password change (A1-01).
    if (!(await overview.reauth(me.id, () => users.checkPassword(me.id, input.currentPassword)))) throw badRequest('Aktuelles Passwort ist falsch');
    await overview.setLock(me.id, input.mode, input.pin);
    // Other sessions lose an existing unlock: close their archived vaults.
    for (const vaultId of overview.archivedIds(me.id)) workspace.disconnectUser(me.id, vaultId);
    users.audit(me.id, 'archive.lock.set', undefined, { mode: input.mode });
    return { user: users.get(me.id), overview: overview.overview(me.id, req.auth!.sessionId) };
  });

  api.post('/archive/unlock', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `unlock:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
    const me = requireUser(req);
    const { secret } = parse(archiveUnlockSchema, req.body);
    try {
      await overview.unlock(me.id, req.auth!.sessionId, secret, (pw) => users.checkPassword(me.id, pw));
    } catch (e) {
      // Wrong answers are bounded by the budget and logged each; refusals while locked only once per window (A1-06).
      if (e instanceof HttpError && e.status === 400) users.audit(me.id, 'archive.unlock.failed', undefined, { ip: req.ip });
      if (e instanceof HttpError && e.status === 429) users.auditThrottled(me.id, 'archive.unlock.blocked', undefined, { ip: req.ip });
      throw e;
    }
    return { overview: overview.overview(me.id, req.auth!.sessionId) };
  });

  api.post('/archive/lock', async (req) => {
    const me = requireUser(req);
    overview.lock(req.auth!.sessionId);
    for (const vaultId of overview.archivedIds(me.id)) workspace.disconnectSession(req.auth!.sessionId, vaultId);
    return { overview: overview.overview(me.id, req.auth!.sessionId) };
  });

}
