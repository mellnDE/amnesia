import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isIgnoredPath, isMarkdown, normalizeVaultPath, noteTitle, type MentionLinkResultDTO } from '@vault/shared';
import { assertPathAccess, parse, vaultAccess, type Services } from '../app.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { localGraph, mentionEdits, mentionLink, mentionTerms, noteAliases, unlinkEdits, unlinkedMentions } from '../services/note-links.js';

/*
 * 2.19: local graph of a note and its unlinked mentions (right panel). Read access per vault, read-locked notes as in
 * the vault graph and the backlinks; linking writes through the live document (Yjs, versions, write protection).
 */

type VaultParams = { Params: { id: string } };

function requireNote(p: string | undefined): string {
  const norm = p ? normalizeVaultPath(p) : null;
  if (!norm || isIgnoredPath(norm)) throw badRequest('Ungültiger oder fehlender Pfad');
  if (!isMarkdown(norm)) throw badRequest('Keine Notiz');
  return norm;
}

const flag = (v: string | undefined, fallback: boolean) => (v === undefined ? fallback : v === '1' || v === 'true');

const placeSchema = z.object({ nth: z.number().int().min(0).max(100_000), text: z.string().min(1).max(1000) });
const linkSchema = z.object({
  /** The note the mentions name. */
  path: z.string().max(1000),
  items: z
    .array(z.object({ source: z.string().max(1000), places: z.array(placeSchema).max(1000).optional() }))
    .min(1)
    .max(100),
});
const unlinkSchema = z.object({
  changes: z
    .array(
      z.object({
        source: z.string().max(1000),
        edits: z.array(z.object({ at: z.number().int().min(0), link: z.string().min(1).max(2000), text: z.string().min(1).max(1000) })).max(5000),
      }),
    )
    .min(1)
    .max(100),
});

export async function noteLinkRoutes(api: FastifyInstance, s: Services) {
  const { workspace, indexer, protections, db } = s;
  const hiddenFor = (req: { auth: { sessionId: string } | null }, vaultId: string) => protections.lockChecker(vaultId, req.auth?.sessionId ?? null, 'read');

  /** The neighbourhood of a note: depth 1–3, tags and links without a note on request. */
  api.get<VaultParams & { Querystring: { path?: string; depth?: string; tags?: string; ghosts?: string } }>('/vaults/:id/graph/local', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requireNote(req.query.path);
    const depth = Math.max(1, Math.min(3, Number(req.query.depth) || 1));
    if (!(await workspace.tree(req.params.id)).has(path)) throw notFound('Notiz nicht gefunden');
    return localGraph(db, indexer, req.params.id, path, { depth, tags: flag(req.query.tags, false), ghosts: flag(req.query.ghosts, true) }, hiddenFor(req, req.params.id));
  });

  /** Notes mentioning the note (title or alias) without linking to it, a page at a time. */
  api.get<VaultParams & { Querystring: { path?: string; offset?: string; limit?: string } }>('/vaults/:id/mentions', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requireNote(req.query.path);
    if (!(await workspace.tree(req.params.id)).has(path)) throw notFound('Notiz nicht gefunden');
    const r = unlinkedMentions(db, indexer, req.params.id, path, { offset: Number(req.query.offset) || 0, limit: Number(req.query.limit) || undefined }, hiddenFor(req, req.params.id));
    return { terms: r.terms, notes: r.notes, next: r.next };
  });

  /**
   * Links mentions of `path` in the given notes: the picked places (by number and text) or every one. Each source is
   * edited in its live document; rights and write protection per source. Returns where the links stand (for undo).
   */
  api.post<VaultParams>('/vaults/:id/mentions/link', async (req): Promise<MentionLinkResultDTO> => {
    const vaultId = req.params.id;
    vaultAccess(s, req, vaultId, 'vault.write');
    const input = parse(linkSchema, req.body);
    const target = requireNote(input.path);
    await workspace.tree(vaultId);
    const hidden = hiddenFor(req, vaultId);
    const terms = mentionTerms(noteTitle(target), hidden(target) ? [] : noteAliases(db, vaultId, target));
    if (!terms.length) throw badRequest('Nichts zu verlinken');
    const { linkFormat, useWikilinks } = (await workspace.config.settings(vaultId)).files;
    const allPaths = workspace.allPaths(vaultId);
    const result: MentionLinkResultDTO = { linked: 0, changes: [], failed: [] };
    for (const item of input.items) {
      let source = item.source;
      try {
        source = requireNote(item.source);
        if (source === target) throw badRequest('Eine Notiz verlinkt sich nicht selbst');
        assertPathAccess(s, req, vaultId, source, 'write');
        const link = (shown: string, table: boolean) => mentionLink(target, shown, { fromPath: source, allPaths, linkFormat, useWikilinks, table });
        const r = await workspace.editRanges(vaultId, source, (text) => {
          const e = mentionEdits(text, terms, item.places ?? 'all', link);
          return e.edits.length ? e : null;
        });
        if (r?.done.length) {
          result.linked += r.done.length;
          result.changes.push({ source, edits: r.done });
        }
      } catch (e) {
        result.failed.push({ source, message: e instanceof HttpError || e instanceof Error ? e.message : String(e) });
      }
    }
    return result;
  });

  /** Undoes linked mentions (the `changes` of a link request): each link back to its text where it still stands. */
  api.post<VaultParams>('/vaults/:id/mentions/unlink', async (req) => {
    const vaultId = req.params.id;
    vaultAccess(s, req, vaultId, 'vault.write');
    const input = parse(unlinkSchema, req.body);
    let reverted = 0;
    const failed: { source: string; message: string }[] = [];
    for (const c of input.changes) {
      let source = c.source;
      try {
        source = requireNote(c.source);
        assertPathAccess(s, req, vaultId, source, 'write');
        const r = await workspace.editRanges(vaultId, source, (text) => {
          const edits = unlinkEdits(text, c.edits);
          return edits.length ? { edits } : null;
        });
        reverted += r?.edits.length ?? 0;
      } catch (e) {
        failed.push({ source, message: e instanceof Error ? e.message : String(e) });
      }
    }
    return { reverted, failed };
  });
}
