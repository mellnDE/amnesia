import type { FastifyInstance } from 'fastify';
import { isMarkdown, snippetNameSchema, vaultSettingsPatchSchema, type VaultStatsDTO } from '@vault/shared';
import { z } from 'zod';
import { parse, vaultAccess, type Services } from '../app.js';
import type { WordStatVariants } from '../services/indexer.js';
import { isTooLargeText } from '../services/workspace.js';

type VaultParams = { Params: { id: string } };

/** Vault configuration in `.vault/` (settings, CSS snippets) and vault statistics. */
export async function vaultConfigRoutes(api: FastifyInstance, s: Services) {
  const { workspace, protections, users, indexer } = s;
  const config = workspace.config;

  api.get<VaultParams>('/vaults/:id/settings', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { settings: await config.settings(req.params.id) };
  });

  api.put<VaultParams>('/vaults/:id/settings', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.settings');
    const patch = parse(vaultSettingsPatchSchema, req.body);
    const settings = await config.updateSettings(req.params.id, patch);
    // 2.28 (C): a course switched on or off, or its learning path changed by hand: the map follows.
    if (patch.course?.enabled !== undefined || patch.course?.path !== undefined) await s.syncCourse(req.params.id, user.id);
    users.audit(user.id, 'vault.settings', req.params.id, patch);
    return { settings };
  });

  /* ---------------- CSS snippets (.vault/snippets/*.css) ---------------- */

  api.get<VaultParams>('/vaults/:id/snippets', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const active = new Set((await config.settings(req.params.id)).snippets);
    return { snippets: (await config.snippets(req.params.id)).map((x) => ({ ...x, enabled: active.has(x.name) })) };
  });

  api.put<{ Params: { id: string; name: string } }>('/vaults/:id/snippets/:name', { bodyLimit: 256 * 1024 }, async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.settings');
    const name = parse(snippetNameSchema, req.params.name);
    const { css } = parse(z.object({ css: z.string().max(128 * 1024) }), req.body);
    await config.setSnippet(req.params.id, name, css);
    users.audit(user.id, 'vault.snippet', req.params.id, { name });
    return { ok: true };
  });

  api.delete<{ Params: { id: string; name: string } }>('/vaults/:id/snippets/:name', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.settings');
    const name = parse(snippetNameSchema, req.params.name);
    await config.deleteSnippet(req.params.id, name);
    const settings = await config.settings(req.params.id);
    if (settings.snippets.includes(name)) await config.updateSettings(req.params.id, { snippets: settings.snippets.filter((n) => n !== name) });
    users.audit(user.id, 'vault.snippet.delete', req.params.id, { name });
    return { ok: true };
  });

  /* ---------------- statistics (word stats panel) ---------------- */

  api.get<VaultParams & { Querystring: { code?: string; frontmatter?: string } }>('/vaults/:id/stats', async (req): Promise<{ stats: VaultStatsDTO }> => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const vaultId = req.params.id;
    const tree = await workspace.listTree(vaultId);
    const locked = protections.lockChecker(vaultId, req.auth!.sessionId, 'read');
    const variant = (req.query.code === '1' ? 'c' : '') + (req.query.frontmatter === '1' ? 'f' : '');
    const stats = indexer.wordStats(vaultId);
    const out: VaultStatsDTO = { notes: 0, words: 0, chars: 0, attachments: 0, locked: 0 };
    for (const e of tree) {
      if (e.type !== 'file') continue;
      if (!isMarkdown(e.path)) {
        out.attachments++;
        continue;
      }
      if (locked(e.path)) {
        out.locked++;
        continue;
      }
      // Over the edit limit (R2-U09): opens no editor, so its words would only distort the counts – named in a hint.
      if (e.tooLarge || isTooLargeText(e)) {
        out.tooLarge = (out.tooLarge ?? 0) + 1;
        continue;
      }
      const st = stats.get(e.path)?.[variant as keyof WordStatVariants];
      out.notes++;
      if (st) {
        out.words += st[0];
        out.chars += st[1];
      }
    }
    return { stats: out };
  });
}
