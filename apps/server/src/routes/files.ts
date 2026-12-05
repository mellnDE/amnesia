import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createEntrySchema, exportQuerySchema, isIgnoredPath, isMarkdown, isTextFile, moveEntrySchema, normalizeVaultPath, parseSearchClauses, searchUnits, type VaultGraphDTO } from '@vault/shared';
import { blockIdInsertion, findOutlineBlock, newBlockId, noteOutline } from '@vault/markdown';
import { assertPathAccess, parse, sendDownload, vaultAccess, type Services } from '../app.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { mimeType } from '../services/export.js';
import { searchBudget } from '../services/indexer.js';
import { vaultGraph } from '../services/vault-graph.js';
import { trashVisible } from './trash.js';
import { isTooLargeText } from '../services/workspace.js';

/** Notes listed at most for a search of tags without text (`tag:x`, the tag pane; paths only, no places – Q1-08). */
const TAG_LIST_LIMIT = 5000;

type VaultParams = { Params: { id: string } };
type PathQuery = { Querystring: { path?: string } };

/** Hidden entries (.vault, .obsidian, .trash …) are server-managed and never reachable through the file routes. */
function requirePath(p: string | undefined): string {
  const norm = p ? normalizeVaultPath(p) : null;
  if (!norm || isIgnoredPath(norm)) throw badRequest('Ungültiger oder fehlender Pfad');
  return norm;
}

/**
 * A single byte range of a `Range` header (RFC 9110): [start, end] inclusive, null for the whole file (no header,
 * several ranges or another unit – answered with 200), 'unsatisfiable' for 416.
 */
export function parseRange(header: string | undefined, size: number): [number, number] | null | 'unsatisfiable' {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  let start: number;
  let end: number;
  if (m[1]) {
    start = Number(m[1]);
    end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (m[2] && Number(m[2]) < start) return null; // invalid range: ignored like a missing header
  } else {
    // Suffix: the last n bytes.
    const n = Number(m[2]);
    if (n === 0) return 'unsatisfiable';
    start = Math.max(0, size - n);
    end = size - 1;
  }
  if (start >= size) return 'unsatisfiable';
  return [start, end];
}

/** Inline-safe types; everything else is served as download. */
const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp|bmp|avif)|application\/pdf|audio\/|video\/|text\/plain)/;

export async function fileRoutes(api: FastifyInstance, s: Services) {
  const { workspace, fsx, indexer, exporter, users, vaults, protections } = s;
  const hiddenFor = (req: { auth: { sessionId: string } | null }, vaultId: string) => protections.lockChecker(vaultId, req.auth?.sessionId ?? null, 'read');
  /** Text files too large to edit are not read whole as text (2.24, V1-03): download them via /raw. */
  const assertNotTooLarge = async (vaultId: string, path: string) => {
    const st = await fsx.stat(vaultId, path);
    if (st && isTooLargeText(st)) throw new HttpError(413, 'too_large', 'Die Datei ist zu groß zum Bearbeiten (höchstens 10 MB Text) – sie lässt sich nur herunterladen');
  };
  /** Rename/move/delete need write access to the path and everything below it. */
  const assertTreeWrite = (req: any, vaultId: string, path: string) => {
    if (protections.hasLockedWithin(vaultId, req.auth?.sessionId ?? null, path)) throw new HttpError(423, 'locked', 'Enthält kennwortgeschützte Inhalte – bitte zuerst entsperren');
  };
  /** Versions by id: the current path of the file, or – deleted – every path its versions were recorded under (S-59). */
  const assertHistoryAccess = (req: any, vaultId: string, fileId: string, mode: 'read' | 'write') => {
    for (const p of workspace.historyPaths(vaultId, fileId)) assertPathAccess(s, req, vaultId, p, mode);
  };

  api.get<VaultParams>('/vaults/:id/tree', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { entries: await workspace.listTree(req.params.id) };
  });

  // Files and folders with names the app does not allow, left out of the tree (Q-205; 2.19): what this session may
  // see only – nothing inside read-protected folders that are locked for it.
  api.get<VaultParams>('/vaults/:id/invalid-names', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return fsx.invalidNames(req.params.id, hiddenFor(req, req.params.id));
  });

  api.post<VaultParams>('/vaults/:id/files', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const input = parse(createEntrySchema, req.body);
    if (input.type === 'file' && input.content && !isTextFile(input.path)) throw badRequest('Inhalt nur für Textdateien');
    assertPathAccess(s, req, req.params.id, requirePath(input.path), 'write');
    const entry = await workspace.createEntry(req.params.id, input.path, input.type, input.content ?? '');
    return { entry };
  });

  api.patch<VaultParams>('/vaults/:id/files', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const input = parse(moveEntrySchema, req.body);
    assertTreeWrite(req, req.params.id, requirePath(input.from));
    assertPathAccess(s, req, req.params.id, requirePath(input.to), 'write');
    await workspace.moveEntry(req.params.id, input.from, input.to);
    return { ok: true };
  });

  api.delete<VaultParams & PathQuery>('/vaults/:id/files', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.write');
    assertTreeWrite(req, req.params.id, requirePath(req.query.path));
    const trashed = await workspace.deleteEntry(req.params.id, requirePath(req.query.path), user.displayName);
    // The name in the vault trash, for "Rückgängig" – only when this session may restore it (Q-24).
    const trash = trashed && trashVisible(s, req, req.params.id, trashed) ? trashed.name : null;
    // Read-protected parts trashed apart (Q-113): they do not come back with "Rückgängig" (K-2).
    return { ok: true, trash, sealedParts: trash ? (trashed!.apart ?? 0) : 0 };
  });

  /** Text content (live state of the realtime document if it is open). */
  api.get<VaultParams & PathQuery>('/vaults/:id/content', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requirePath(req.query.path);
    if (!isTextFile(path)) throw badRequest('Keine Textdatei');
    assertPathAccess(s, req, req.params.id, path, 'read');
    await assertNotTooLarge(req.params.id, path);
    const content = await workspace.readText(req.params.id, path);
    if (content === null) throw notFound('Datei nicht gefunden');
    return { path, content };
  });

  /** Replaces text content through the CRDT (used by imports and API clients). */
  api.put<VaultParams & PathQuery>('/vaults/:id/content', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const path = requirePath(req.query.path);
    const { content } = parse(z.object({ content: z.string().max(10_000_000) }), req.body);
    assertPathAccess(s, req, req.params.id, path, 'write');
    await workspace.setText(req.params.id, path, content);
    return { ok: true };
  });

  /** Raw file download (attachments, images). Served with a locked-down CSP to neutralize active content. */
  api.get<VaultParams & { Querystring: { path?: string; download?: string } }>('/vaults/:id/raw', async (req, reply) => {
    // Also on error answers (403/404/423): whatever a frame shows of this route stays sandboxed (2.19, N1).
    reply.header('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
    reply.header('Cache-Control', 'private, max-age=0, must-revalidate');
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requirePath(req.query.path);
    assertPathAccess(s, req, req.params.id, path, 'read');
    const type = mimeType(path);
    // Into a frame only a PDF, inline (embedded PDFs have no sandbox attribute, H1): anything else – or a download –
    // in a frame would make the browser save the file when a note is opened, without a click (N1).
    const dest = String(req.headers['sec-fetch-dest'] ?? '');
    if (['iframe', 'frame', 'embed', 'object'].includes(dest) && (type !== 'application/pdf' || req.query.download)) throw new HttpError(415, 'not_embeddable', 'Diese Datei lässt sich nicht einbetten');
    const inline = !req.query.download && INLINE_TYPES.test(type);
    // Streamed from the file, with Range (2.24, V1-05): videos and audio can be played and seeked (Safari/iOS need
    // 206), and a large attachment never sits in memory whole.
    const { handle, size } = await fsx.openForRead(req.params.id, path);
    reply.header('Accept-Ranges', 'bytes');
    const range = parseRange(req.headers.range, size);
    if (range === 'unsatisfiable') {
      await handle.close().catch(() => {});
      reply.header('Content-Range', `bytes */${size}`);
      throw new HttpError(416, 'range_not_satisfiable', 'Ungültiger Bereich');
    }
    if (size === 0) {
      await handle.close().catch(() => {});
      return sendDownload(reply, path.split('/').pop()!, type, Buffer.alloc(0), inline);
    }
    const [start, end] = range ?? [0, size - 1];
    if (range) reply.code(206).header('Content-Range', `bytes ${start}-${end}/${size}`);
    reply.header('Content-Length', String(end - start + 1));
    return sendDownload(reply, path.split('/').pop()!, type, handle.createReadStream({ start, end }), inline);
  });

  /** Upload (binary body). */
  api.put<VaultParams & { Querystring: { path?: string; overwrite?: string } }>('/vaults/:id/raw', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const path = requirePath(req.query.path);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    assertPathAccess(s, req, req.params.id, path, 'write');
    const entry = await workspace.uploadFile(req.params.id, path, req.body, req.query.overwrite === 'true');
    return { entry };
  });

  /* ---------------- index ---------------- */

  api.get<VaultParams & { Querystring: { q?: string } }>('/vaults/:id/search', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    await workspace.tree(req.params.id);
    const q = (req.query.q ?? '').trim();
    if (!q) return { hits: [] };
    // Excluded terms with punctuation are checked in the texts, up to a bound: `truncated` when it was reached (Q-200).
    const budget = searchBudget();
    // `tag:` goes through the search like the other operators (Q1-08: with words, `OR`, `-tag:`). Without any text the
    // tagged notes are listed as before (paths only, no places): more of them than text hits.
    const units = searchUnits(q);
    const textless = !units.words.length && !units.phrases.length;
    const limit = textless && parseSearchClauses(q).some((c) => c.tags.length) ? TAG_LIST_LIMIT : 50;
    const hidden = hiddenFor(req, req.params.id);
    const notes = indexer.search(req.params.id, q, limit, hidden, budget);
    // 2.30 (D): pictures whose recognised text matches, after the notes (not for a list of tagged notes).
    const hits = textless ? notes : [...notes, ...s.ocr.search(req.params.id, q, Math.min(20, limit), hidden)];
    return budget.truncated ? { hits, truncated: true } : { hits };
  });

  api.get<VaultParams & PathQuery>('/vaults/:id/links', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requirePath(req.query.path);
    await workspace.tree(req.params.id);
    const hidden = hiddenFor(req, req.params.id);
    return { backlinks: indexer.backlinks(req.params.id, path, hidden), outgoing: hidden(path) ? [] : indexer.outgoing(req.params.id, path) };
  });

  api.get<VaultParams>('/vaults/:id/tags', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    await workspace.tree(req.params.id);
    return { tags: indexer.tags(req.params.id, hiddenFor(req, req.params.id)) };
  });

  /** Aliases of the notes for the [[ suggestions (2.19, Q-37); read-locked notes left out. */
  api.get<VaultParams>('/vaults/:id/aliases', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    await workspace.tree(req.params.id);
    return { aliases: indexer.aliases(req.params.id, hiddenFor(req, req.params.id)) };
  });

  /** Headings and blocks of a note (live text) for `[[Note#` / `[[Note#^` suggestions (2.19, Q-37). */
  api.get<VaultParams & PathQuery>('/vaults/:id/outline', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requirePath(req.query.path);
    if (!isMarkdown(path)) throw badRequest('Keine Notiz');
    assertPathAccess(s, req, req.params.id, path, 'read');
    await assertNotTooLarge(req.params.id, path);
    const content = await workspace.readText(req.params.id, path);
    if (content === null) throw notFound('Datei nicht gefunden');
    return { path, ...noteOutline(content) };
  });

  /**
   * Gives a block of a note a block id, like Obsidian when a block without one is picked in `[[Note#^` (2.19): the block
   * is named by its line and text (found again by its text when lines moved); it keeps an id it got meanwhile. Returns
   * the id the block has now.
   */
  api.post<VaultParams>('/vaults/:id/block-id', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const input = parse(z.object({ path: z.string(), line: z.number().int().min(0), text: z.string().max(1000), id: z.string().regex(/^[A-Za-z0-9-]{1,64}$/) }), req.body);
    const path = requirePath(input.path);
    if (!isMarkdown(path)) throw badRequest('Keine Notiz');
    assertPathAccess(s, req, req.params.id, path, 'write');
    let id: string | null = null;
    await workspace.editText(req.params.id, path, (text) => {
      const outline = noteOutline(text);
      const block = findOutlineBlock(outline, input);
      if (!block) return null;
      if (block.id) {
        id = block.id;
        return null;
      }
      // Another block carries this id already (a stale suggestion): a new one.
      const taken = outline.blocks.filter((b) => b.id).map((b) => b.id!);
      id = taken.some((x) => x.toLowerCase() === input.id.toLowerCase()) ? newBlockId(taken) : input.id;
      return blockIdInsertion(text, block, id);
    });
    if (!id) throw new HttpError(409, 'block_gone', 'Der Block wurde inzwischen geändert – bitte erneut auswählen');
    return { id };
  });

  /** The vault as a graph (2.20, graph view): notes, tags, attachments, links without a note – what the tree shows. */
  api.get<VaultParams>('/vaults/:id/graph', async (req): Promise<VaultGraphDTO> => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const tree = await workspace.tree(req.params.id);
    return vaultGraph(s.db, indexer, req.params.id, tree, hiddenFor(req, req.params.id));
  });

  /* ---------------- history ---------------- */

  api.get<VaultParams & PathQuery>('/vaults/:id/history', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const path = requirePath(req.query.path);
    assertPathAccess(s, req, req.params.id, path, 'read');
    return { versions: workspace.versions(req.params.id, path) };
  });

  /** Deleted files with versions (read-locked paths are left out). */
  api.get<VaultParams>('/vaults/:id/history/deleted', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const hidden = hiddenFor(req, req.params.id);
    return { files: workspace.deletedFiles(req.params.id, hidden) };
  });

  api.get<{ Params: { id: string; versionId: string } }>('/vaults/:id/history/:versionId/versions', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const v = workspace.version(req.params.id, Number(req.params.versionId));
    if (!v) throw notFound('Version nicht gefunden');
    assertHistoryAccess(req, req.params.id, v.fileId, 'read');
    return { versions: workspace.deletedFileVersions(req.params.id, Number(req.params.versionId)) };
  });

  api.get<{ Params: { id: string; versionId: string } }>('/vaults/:id/history/:versionId', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const v = workspace.version(req.params.id, Number(req.params.versionId));
    if (!v) throw notFound('Version nicht gefunden');
    assertHistoryAccess(req, req.params.id, v.fileId, 'read');
    return { path: v.path, content: v.content };
  });

  api.post<{ Params: { id: string; versionId: string } }>('/vaults/:id/history/:versionId/restore', async (req) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.write');
    const v = workspace.version(req.params.id, Number(req.params.versionId));
    if (v) assertHistoryAccess(req, req.params.id, v.fileId, 'write');
    const path = await workspace.restoreVersion(req.params.id, Number(req.params.versionId), user.displayName);
    users.audit(user.id, 'file.restore', req.params.id, { versionId: Number(req.params.versionId), path });
    return { ok: true, path };
  });

  /* ---------------- export ---------------- */

  api.get<VaultParams & { Querystring: Record<string, string> }>('/vaults/:id/export', async (req, reply) => {
    const { user } = vaultAccess(s, req, req.params.id, 'vault.export');
    const q = parse(exportQuerySchema, req.query);
    if (q.path) q.path = requirePath(q.path);
    if (q.scope === 'page' && q.path) assertPathAccess(s, req, req.params.id, q.path, 'read');
    const vault = vaults.get(req.params.id, 'viewer')!;
    const result = await exporter.export(req.params.id, vault.name, q, hiddenFor(req, req.params.id), user.id);
    users.audit(user.id, 'vault.export', req.params.id, q);
    return sendDownload(reply, result.filename, result.contentType, result.body);
  });
}
