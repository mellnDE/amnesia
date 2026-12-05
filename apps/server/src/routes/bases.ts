import type { FastifyInstance } from 'fastify';
import { addTag, applyEdit, removeProperty, removeTag, rewriteFrontmatter, setProperty, updateFrontmatter } from '@vault/markdown';
import { fileOrderSchema, tableWidthsSchema, isIgnoredPath, isMarkdown, normalizeVaultPath, patchPropertiesSchema, propertyTypesSchema, type BaseFileDTO, type PropertyType } from '@vault/shared';
import { assertPathAccess, parse, vaultAccess, type Services } from '../app.js';
import { badRequest, notFound } from '../errors.js';

const TYPES_FILE = '.obsidian/types.json';

/** Properties (frontmatter) editing, data for bases and the custom file order. */
export async function baseRoutes(api: FastifyInstance, s: Services) {
  const { workspace, indexer, protections, fsx } = s;

  /** All files of a vault with stats; notes additionally with frontmatter, tags and links. */
  api.get<{ Params: { id: string } }>('/vaults/:id/base-data', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    const tree = await workspace.tree(req.params.id);
    const hidden = protections.lockChecker(req.params.id, req.auth?.sessionId ?? null, 'read');
    const notes = indexer.baseData(req.params.id, hidden);
    const files: BaseFileDTO[] = [];
    for (const e of tree.values()) {
      if (e.type !== 'file') continue;
      const f: BaseFileDTO = { path: e.path, size: e.size ?? 0, ctime: e.ctime ?? e.mtime ?? 0, mtime: e.mtime ?? 0 };
      const n = notes.get(e.path);
      if (n) Object.assign(f, n);
      else if (isMarkdown(e.path)) f.props = {}; // read-locked notes: only file facts
      files.push(f);
    }
    return { files };
  });

  /** Sets/removes frontmatter properties of a note through the live document (used by base tables). */
  api.patch<{ Params: { id: string } }>('/vaults/:id/properties', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const input = parse(patchPropertiesSchema, req.body);
    const path = normalizeVaultPath(input.path);
    if (!path || !isMarkdown(path) || isIgnoredPath(path)) throw badRequest('Eigenschaften gibt es nur in Notizen (.md)');
    assertPathAccess(s, req, req.params.id, path, 'write');
    const text = await workspace.readText(req.params.id, path);
    if (text === null) throw notFound('Notiz nicht gefunden');
    let edit;
    try {
      if (input.rewrite)
        edit = rewriteFrontmatter(text, (fm) => {
          for (const key of input.remove) delete fm[key];
          for (const [key, value] of Object.entries(input.set)) fm[key] = value;
        });
      else
      edit = updateFrontmatter(text, (doc) => {
        for (const key of input.remove) removeProperty(doc, key);
        for (const [key, value] of Object.entries(input.set)) {
          if (key === '+tags' && typeof value === 'string') addTag(doc, value);
          else if (key === '-tags' && typeof value === 'string') removeTag(doc, value);
          else setProperty(doc, key, value);
        }
      });
    } catch (e) {
      throw badRequest((e as Error).message);
    }
    if (edit) await workspace.setText(req.params.id, path, applyEdit(text, edit));
    return { ok: true };
  });

  /** Property types, stored like Obsidian in .obsidian/types.json. */
  api.get<{ Params: { id: string } }>('/vaults/:id/property-types', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { types: await readTypes(req.params.id) };
  });

  api.put<{ Params: { id: string } }>('/vaults/:id/property-types', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const patch = parse(propertyTypesSchema, req.body);
    // Like Obsidian, the file always lists its built-in types first (aliases, cssclasses, tags).
    const types = { ...OBSIDIAN_DEFAULT_TYPES, ...(await readTypes(req.params.id)), ...patch };
    let raw: Record<string, unknown> = {};
    try {
      raw = JSON.parse((await fsx.readText(req.params.id, TYPES_FILE)) ?? '{}');
    } catch {
      /* rewrite a broken file */
    }
    await fsx.writeText(req.params.id, TYPES_FILE, JSON.stringify({ ...raw, types }, null, 2));
    workspace.onTypesChange(req.params.id);
    return { types };
  });

  const OBSIDIAN_DEFAULT_TYPES: Record<string, PropertyType> = { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' };

  async function readTypes(vaultId: string): Promise<Record<string, PropertyType>> {
    try {
      const raw = JSON.parse((await fsx.readText(vaultId, TYPES_FILE)) ?? '{}');
      const r = propertyTypesSchema.safeParse(raw?.types ?? {});
      return r.success ? r.data : {};
    } catch {
      return {};
    }
  }

  /* ---------------- custom file order (.vault/order.json) ---------------- */

  api.get<{ Params: { id: string } }>('/vaults/:id/order', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { order: await workspace.fileOrder(req.params.id) };
  });

  api.put<{ Params: { id: string } }>('/vaults/:id/order', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const input = parse(fileOrderSchema, req.body);
    const folder = input.folder ? normalizeVaultPath(input.folder) : '';
    if (folder === null) throw badRequest('Ungültiger Ordner');
    if (input.names.some((n) => n.includes('/'))) throw badRequest('Ungültiger Name');
    // Only existing folders: otherwise .vault/order.json could grow without bound with made-up keys.
    if (folder && (await workspace.tree(req.params.id)).get(folder)?.type !== 'folder') throw badRequest('Ungültiger Ordner');
    await workspace.setFileOrder(req.params.id, folder, input.names);
    return { order: await workspace.fileOrder(req.params.id) };
  });

  /* ---------------- column widths of Markdown tables (.vault/tables.json, 2.32) ---------------- */

  api.get<{ Params: { id: string } }>('/vaults/:id/tables', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.read');
    return { tables: await workspace.tableWidths(req.params.id) };
  });

  api.put<{ Params: { id: string } }>('/vaults/:id/tables', async (req) => {
    vaultAccess(s, req, req.params.id, 'vault.write');
    const input = parse(tableWidthsSchema, req.body);
    const path = normalizeVaultPath(input.path);
    // Only existing notes: otherwise .vault/tables.json could grow with made-up paths (bounds in VaultConfig too).
    if (!path || (await workspace.tree(req.params.id)).get(path)?.type !== 'file') throw badRequest('Ungültige Notiz');
    // A locked note: its table is not editable either (the width is part of how the note looks).
    assertPathAccess(s, req, req.params.id, path, 'write');
    await workspace.setTableWidths(req.params.id, path, input.key, input.widths);
    return { widths: (await workspace.tableWidths(req.params.id))[path]?.[input.key] ?? null };
  });
}
