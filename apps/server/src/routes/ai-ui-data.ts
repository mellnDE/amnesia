import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { BaseFile } from '@vault/bases';
import { aiUiDataSchema, isMarkdown, jsonValue, noteTitle, normalizeVaultPath, UI_DATA_LIMITS, type UiDataResult, type UiDataRow, type UiDataSource, type PropertyType, type UserDTO, type VaultDTO } from '@vault/shared';
import { parse, requireUser, vaultAccessFor, type Services } from '../app.js';
import { HttpError } from '../errors.js';
import { searchBudget } from '../services/indexer.js';
import { basesRunner } from '../services/bases-runner.js';

/**
 * Data from the vault for interactive views and mini apps (2.20 extra "Daten aus dem Vault"): rows of a base view or
 * a search, read with the viewer's rights. Read only. Protected notes are always left out, also when the session
 * unlocked them (S-51/S-71: values of a view can go to the model with "send"); a base view counts left-out notes on
 * file facts only (path, size, dates – what the tree shows anyway), a search never counts them.
 */

export class DataError extends Error {}

/** Loads one source with the viewer's rights (also for `vault.ai.ask`, 2.20); a `DataError` is a sentence for the user. */
export type UiDataLoad = (user: UserDTO, sessionId: string | null, src: UiDataSource, hint: string | undefined, list: () => VaultDTO[]) => Promise<UiDataResult>;

export function uiDataLoader(s: Services): UiDataLoad {
  const { workspace, indexer, protections } = s;

  /** The vault of a source: by name among the user's vaults, else the hint (the vault open in the browser), else the only one. */
  function vaultFor(user: UserDTO, src: UiDataSource, hint: string | undefined, list: () => VaultDTO[]): { id: string; name: string } {
    if (src.vault) {
      const want = src.vault.normalize('NFC').toLowerCase();
      const hits = list().filter((v) => v.name.normalize('NFC').toLowerCase() === want);
      if (hits.length > 1) throw new DataError(`Der Vault-Name „${src.vault}“ ist mehrdeutig`);
      if (!hits.length) throw new DataError(`Vault „${src.vault}“ nicht gefunden`);
      return { id: hits[0].id, name: hits[0].name };
    }
    if (hint) {
      const v = list().find((x) => x.id === hint);
      if (v) return { id: v.id, name: v.name };
    }
    const all = list();
    if (all.length === 1) return { id: all[0].id, name: all[0].name };
    throw new DataError(all.length ? 'Bitte gib den Vault an ("vault": "Name")' : 'Du hast keinen Vault');
  }

  async function load(user: UserDTO, sessionId: string | null, src: UiDataSource, hint: string | undefined, list: () => VaultDTO[]): Promise<UiDataResult> {
    const vault = vaultFor(user, src, hint, list);
    try {
      vaultAccessFor(s, user, sessionId, vault.id, 'vault.read');
    } catch (e) {
      throw new DataError(e instanceof HttpError ? e.message : String(e));
    }
    // Never the session's unlocks: protected notes stay out of views.
    const hidden = protections.lockChecker(vault.id, null, 'read');
    const protectedAreas = [...protections.markers(vault.id).values()].some((m) => m.lockRead);
    const tree = await workspace.tree(vault.id);
    const limit = Math.min(src.limit ?? UI_DATA_LIMITS.rows, UI_DATA_LIMITS.rows);
    const notes = indexer.baseData(vault.id, hidden);
    const base = { vault: vault.name, ...(protectedAreas ? { protectedAreas } : {}) };

    if ('query' in src) {
      const q = src.query.trim();
      let paths: string[];
      let truncated = false;
      if (/^tag:/i.test(q)) {
        paths = indexer.notesWithTag(vault.id, q.slice(4).trim().replace(/^#/, ''), hidden).sort((a, b) => a.localeCompare(b));
      } else {
        const budget = searchBudget();
        paths = indexer.search(vault.id, q, limit + 1, hidden, budget).map((h) => h.path);
        truncated = !!budget.truncated;
      }
      paths = paths.filter((p) => !hidden(p));
      if (paths.length > limit) truncated = true;
      const rows = paths.slice(0, limit).map((path): UiDataRow => {
        const props = notes.get(path)?.props ?? {};
        const keys = src.props ?? Object.keys(props).slice(0, UI_DATA_LIMITS.props);
        const row: UiDataRow = { name: noteTitle(path), path };
        for (const k of keys) {
          const hit = Object.keys(props).find((x) => x === k) ?? Object.keys(props).find((x) => x.toLowerCase() === k.toLowerCase());
          if (k !== 'name' && k !== 'path') row[k] = hit === undefined ? null : jsonValue(props[hit]);
        }
        return row;
      });
      return { ...base, rows, label: q, ...(truncated ? { truncated } : {}) };
    }

    // A base view: the .base file by path or by its name (unique).
    let want = normalizeVaultPath(src.base.replace(/^\/+/, ''));
    if (!want) throw new DataError('Ungültiger Pfad der Base');
    if (!/\.base$/i.test(want)) want += '.base';
    const bases = [...tree.values()].filter((e) => e.type === 'file' && /\.base$/i.test(e.path)).map((e) => e.path);
    const low = want.toLowerCase();
    let path = bases.find((p) => p === want) ?? bases.find((p) => p.toLowerCase() === low);
    if (!path) {
      const named = bases.filter((p) => p.split('/').pop()!.toLowerCase() === low.split('/').pop());
      if (named.length > 1) throw new DataError(`Mehrere Bases heißen „${want.split('/').pop()}“ – bitte mit Ordner angeben`);
      path = named[0];
    }
    if (!path) throw new DataError(`Base „${src.base}“ nicht gefunden`);
    if (hidden(path)) throw new DataError('Die Base ist geschützt');
    const text = await workspace.readText(vault.id, path);
    if (text === null) throw new DataError(`Base „${src.base}“ nicht gefunden`);
    const visible: BaseFile[] = [];
    const locked: BaseFile[] = [];
    for (const e of tree.values()) {
      if (e.type !== 'file') continue;
      const f: BaseFile = { path: e.path, size: e.size ?? 0, ctime: e.ctime ?? e.mtime ?? 0, mtime: e.mtime ?? 0 };
      if (hidden(e.path)) {
        // Only file facts: what the tree shows anyway.
        locked.push(isMarkdown(e.path) ? { ...f, props: {}, tags: [], links: [] } : f);
        continue;
      }
      const n = notes.get(e.path);
      if (n) Object.assign(f, n);
      else if (isMarkdown(e.path)) f.props = {};
      visible.push(f);
    }
    const types = await workspaceTypes(vault.id);
    // Formulas run in a worker with time and memory limits (Q1-01/Q1-02): no base can block or crash the server.
    const out = await basesRunner().run({ text, path, view: src.view, props: src.props, limit, visible, locked, types });
    if (!out.ok) throw new DataError(out.error);
    return { ...base, rows: out.rows, label: out.label, ...(out.truncated ? { truncated: true } : {}), ...(out.hidden ? { hidden: out.hidden } : {}) };
  }

  async function workspaceTypes(vaultId: string): Promise<Record<string, PropertyType>> {
    try {
      const raw = JSON.parse((await s.fsx.readText(vaultId, '.obsidian/types.json')) ?? '{}') as { types?: unknown };
      return raw && typeof raw.types === 'object' && raw.types ? (raw.types as Record<string, PropertyType>) : {};
    } catch {
      return {};
    }
  }

  return load;
}

export async function aiUiDataRoutes(api: FastifyInstance, s: Services) {
  const { vaults } = s;
  const load = uiDataLoader(s);

  // Formulas of other members' bases run here: rate-limited and evaluated in a bounded worker (Q1-01). Reading data
  // needs only the vault rights (note mini apps of users without AI, user decision 2026-11-06); asking the AI from an
  // app (vault.ai.ask, ai-app-ask.ts) still requires ai.use.
  const limit = { config: { rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai-ui-data:${req.auth?.user.id ?? req.ip}` } } };
  /** Rows for the declared sources of one view; an error of one source does not fail the others. */
  api.post('/ai/ui-data', limit, async (req: FastifyRequest) => {
    const user = requireUser(req);
    const input = parse(aiUiDataSchema, req.body);
    let cached: VaultDTO[] | null = null;
    const list = () => (cached ??= vaults.listForUser(user.id));
    const results: Record<string, UiDataResult> = {};
    for (const [name, src] of Object.entries(input.sources)) {
      try {
        results[name] = await load(user, req.auth?.sessionId ?? null, src, input.vaultId, list);
      } catch (e) {
        if (!(e instanceof DataError)) throw e;
        results[name] = { rows: [], vault: src.vault ?? '', label: 'base' in src ? src.base : src.query, error: e.message };
      }
    }
    return { results };
  });
}
