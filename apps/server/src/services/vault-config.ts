import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BOOKMARKS_FILE,
  VAULT_ORDER_FILE,
  VAULT_TABLES_FILE,
  TABLES_MAX_NOTES,
  TABLES_PER_NOTE,
  cleanVaultTables,
  compactWidths,
  type TableWidths,
  type VaultTables,
  VAULT_SETTINGS_FILE,
  VAULT_SNIPPETS_DIR,
  mergeVaultSettings,
  resolveVaultSettings,
  sanitizeSharedCss,
  snippetNameSchema,
  type VaultSettings,
  type VaultSettingsPatch,
} from '@vault/shared';
import { badRequest, notFound } from '../errors.js';
import type { VaultFS } from './vault-fs.js';

export type ConfigKind = 'settings' | 'order' | 'snippets' | 'tables';

export interface VaultSnippet {
  name: string;
  css: string;
}

interface Cached {
  raw?: Record<string, unknown>;
  /** Counts invalidations of `raw`: a read that started before one does not overwrite what came after (2.27). */
  rawGen?: number;
  order?: Record<string, string[]>;
  snippets?: VaultSnippet[];
  /** Column widths of Markdown tables (2.32, .vault/tables.json). */
  tables?: VaultTables;
}

const MAX_SNIPPET = 128 * 1024;

/** Paths below .vault/ (and .obsidian/types.json, .obsidian/bookmarks.json) that are watched for external changes. */
export function configKindOf(relPath: string): ConfigKind | 'types' | 'bookmarks' | null {
  if (relPath === VAULT_SETTINGS_FILE) return 'settings';
  if (relPath === VAULT_ORDER_FILE) return 'order';
  if (relPath === VAULT_TABLES_FILE) return 'tables';
  if (relPath.startsWith(VAULT_SNIPPETS_DIR + '/') && relPath.endsWith('.css') && !relPath.slice(VAULT_SNIPPETS_DIR.length + 1).includes('/')) return 'snippets';
  if (relPath === '.obsidian/types.json') return 'types';
  // Obsidian's bookmarks (2.19).
  if (relPath === BOOKMARKS_FILE) return 'bookmarks';
  return null;
}

/** Directories the watcher has to enter to see the config files. */
export const CONFIG_DIRS = ['.vault', VAULT_SNIPPETS_DIR, '.obsidian'];

/**
 * Vault configuration stored as files in the vault (`.vault/`), shared by all members and
 * editable over SMB: settings, custom file order and CSS snippets. Reads are cached; the cache is
 * dropped when the watcher reports an external change.
 */
export class VaultConfig {
  private cache = new Map<string, Cached>();
  private chains = new Map<string, Promise<unknown>>();
  /** Called after a change (own write or external edit) so open clients get the new values. */
  onChange: (vaultId: string, kind: ConfigKind) => void = () => {};

  /**
   * Vaults shown as a course (2.27): known for every vault after `scanCourses` at start and kept up to date with each
   * read or change of the settings, so lists can open a course vault as a course without reading files.
   */
  private courses = new Set<string>();

  constructor(private fsx: VaultFS) {}

  isCourse(vaultId: string): boolean {
    return this.courses.has(vaultId);
  }

  private noteCourse(vaultId: string, raw: Record<string, unknown>) {
    if (resolveVaultSettings(raw).course.enabled) this.courses.add(vaultId);
    else this.courses.delete(vaultId);
  }

  /** Reads the settings of these vaults once (at start; errors leave a vault out). */
  async scanCourses(vaultIds: string[]): Promise<void> {
    for (const id of vaultIds) await this.raw(id).catch(() => undefined);
  }

  private entry(vaultId: string): Cached {
    let c = this.cache.get(vaultId);
    if (!c) this.cache.set(vaultId, (c = {}));
    return c;
  }

  /** Serializes writes per vault (read-modify-write of the JSON files). */
  private serial<T>(vaultId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(vaultId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(
      vaultId,
      next.catch(() => {}),
    );
    return next;
  }

  private async readJson(vaultId: string, file: string): Promise<Record<string, unknown>> {
    const text = await this.fsx.readText(vaultId, file);
    if (!text) return {};
    try {
      const v = JSON.parse(text);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }

  private async writeJson(vaultId: string, file: string, value: unknown) {
    await this.fsx.writeText(vaultId, file, JSON.stringify(value, null, 2) + '\n');
  }

  invalidate(vaultId: string, kind?: ConfigKind) {
    const c = this.cache.get(vaultId);
    if (!c) return;
    if (!kind || kind === 'settings') {
      delete c.raw;
      c.rawGen = (c.rawGen ?? 0) + 1;
      // Changed outside (sync, file edit): read again soon so the course flag follows.
      if (kind === 'settings') setTimeout(() => void this.raw(vaultId).catch(() => undefined), 0);
    }
    if (!kind || kind === 'order') delete c.order;
    if (!kind || kind === 'snippets') delete c.snippets;
    if (!kind || kind === 'tables') delete c.tables;
  }

  forget(vaultId: string) {
    this.cache.delete(vaultId);
    this.courses.delete(vaultId);
  }

  /* ---------------- settings ---------------- */

  private async raw(vaultId: string): Promise<Record<string, unknown>> {
    const c = this.entry(vaultId);
    if (c.raw) return c.raw;
    const gen = c.rawGen ?? 0;
    const raw = await this.readJson(vaultId, VAULT_SETTINGS_FILE);
    if (c.raw || (c.rawGen ?? 0) !== gen) return c.raw ?? raw;
    c.raw = raw;
    this.noteCourse(vaultId, raw);
    return raw;
  }

  async settings(vaultId: string): Promise<VaultSettings> {
    return resolveVaultSettings(await this.raw(vaultId));
  }

  updateSettings(vaultId: string, patch: VaultSettingsPatch): Promise<VaultSettings> {
    return this.serial(vaultId, async () => {
      const c = this.entry(vaultId);
      delete c.raw;
      c.rawGen = (c.rawGen ?? 0) + 1;
      const next = mergeVaultSettings(await this.raw(vaultId), patch);
      await this.writeJson(vaultId, VAULT_SETTINGS_FILE, next);
      c.rawGen = (c.rawGen ?? 0) + 1;
      c.raw = next;
      this.noteCourse(vaultId, next);
      this.onChange(vaultId, 'settings');
      return resolveVaultSettings(next);
    });
  }

  /* ---------------- custom file order ---------------- */

  /** folder ("" = root) → entry names in display order. */
  async order(vaultId: string): Promise<Record<string, string[]>> {
    const c = this.entry(vaultId);
    if (!c.order) {
      const raw = await this.readJson(vaultId, VAULT_ORDER_FILE);
      c.order = Object.fromEntries(
        Object.entries(raw)
          .filter(([, v]) => Array.isArray(v))
          .map(([k, v]) => [k, [...new Set((v as unknown[]).filter((x): x is string => typeof x === 'string'))]]),
      );
    }
    return c.order;
  }

  /** Sets the order of several folders at once (empty list = remove). */
  setOrders(vaultId: string, changes: Map<string, string[]>): Promise<Record<string, string[]>> {
    return this.serial(vaultId, async () => {
      this.invalidate(vaultId, 'order');
      const order = { ...(await this.order(vaultId)) };
      for (const [folder, names] of changes) {
        const unique = [...new Set(names)];
        if (unique.length) order[folder] = unique;
        else delete order[folder];
      }
      const sorted = Object.fromEntries(Object.entries(order).sort(([a], [b]) => a.localeCompare(b)));
      await this.writeJson(vaultId, VAULT_ORDER_FILE, sorted);
      this.entry(vaultId).order = sorted;
      this.onChange(vaultId, 'order');
      return sorted;
    });
  }

  /* ---------------- table column widths (2.32) ---------------- */

  /** note path → table key → widths (.vault/tables.json, cleaned). */
  async tables(vaultId: string): Promise<VaultTables> {
    const c = this.entry(vaultId);
    if (!c.tables) c.tables = cleanVaultTables(await this.readJson(vaultId, VAULT_TABLES_FILE));
    return c.tables;
  }

  /**
   * Changes the widths of tables: per note path a map of table key → widths (null = automatic again), or null for the
   * whole note (deleted). `move` re-keys notes (renames and moves, old path → new path) in the same write.
   */
  setTables(vaultId: string, changes: Map<string, Record<string, TableWidths | null> | null>, move?: Map<string, string>): Promise<VaultTables> {
    return this.serial(vaultId, async () => {
      this.invalidate(vaultId, 'tables');
      const tables: VaultTables = { ...(await this.tables(vaultId)) };
      let changed = false;
      for (const [from, to] of move ?? []) {
        if (!tables[from]) continue;
        tables[to] = tables[from];
        delete tables[from];
        changed = true;
      }
      for (const [note, entry] of changes) {
        if (entry === null) {
          if (tables[note]) changed = true;
          delete tables[note];
          continue;
        }
        const next = { ...(tables[note] ?? {}) };
        for (const [key, widths] of Object.entries(entry)) {
          const w = compactWidths(widths);
          if (w) next[key] = w;
          else delete next[key];
        }
        if (!Object.keys(next).length) delete tables[note];
        else {
          if (!tables[note] && Object.keys(tables).length >= TABLES_MAX_NOTES) throw badRequest('Zu viele Tabellen mit eigener Spaltenbreite in diesem Vault');
          if (Object.keys(next).length > TABLES_PER_NOTE) throw badRequest('Zu viele Tabellen mit eigener Spaltenbreite in dieser Notiz');
          tables[note] = next;
        }
        changed = true;
      }
      if (!changed) return (this.entry(vaultId).tables = tables);
      const sorted = Object.fromEntries(Object.entries(tables).sort(([a], [b]) => a.localeCompare(b)));
      await this.writeJson(vaultId, VAULT_TABLES_FILE, sorted);
      this.entry(vaultId).tables = sorted;
      this.onChange(vaultId, 'tables');
      return sorted;
    });
  }

  /* ---------------- CSS snippets ---------------- */

  private snippetDir(vaultId: string): string {
    return path.join(this.fsx.root(vaultId), ...VAULT_SNIPPETS_DIR.split('/'));
  }

  /** All snippets of the vault (raw CSS as written by the owner). */
  async snippets(vaultId: string): Promise<VaultSnippet[]> {
    const c = this.entry(vaultId);
    if (!c.snippets) {
      const dir = this.snippetDir(vaultId);
      const names = await fs.readdir(dir).catch(() => [] as string[]);
      const out: VaultSnippet[] = [];
      for (const file of names.sort((a, b) => a.localeCompare(b, 'de'))) {
        if (!file.endsWith('.css') || file.startsWith('.')) continue;
        const name = file.slice(0, -4);
        if (!snippetNameSchema.safeParse(name).success) continue;
        const st = await fs.lstat(path.join(dir, file)).catch(() => null);
        if (!st?.isFile() || st.size > MAX_SNIPPET) continue;
        out.push({ name, css: await fs.readFile(path.join(dir, file), 'utf8') });
      }
      c.snippets = out;
    }
    return c.snippets;
  }

  /** Active snippets, sanitized for other users (no external requests). */
  async activeCss(vaultId: string): Promise<VaultSnippet[]> {
    const active = new Set((await this.settings(vaultId)).snippets);
    return (await this.snippets(vaultId)).filter((s) => active.has(s.name)).map((s) => ({ name: s.name, css: sanitizeSharedCss(s.css) }));
  }

  setSnippet(vaultId: string, name: string, css: string): Promise<void> {
    const n = snippetNameSchema.parse(name);
    if (Buffer.byteLength(css) > MAX_SNIPPET) throw badRequest('Snippet zu groß (max. 128 KB)');
    return this.serial(vaultId, async () => {
      await this.fsx.writeText(vaultId, `${VAULT_SNIPPETS_DIR}/${n}.css`, css);
      this.invalidate(vaultId, 'snippets');
      this.onChange(vaultId, 'snippets');
    });
  }

  deleteSnippet(vaultId: string, name: string): Promise<void> {
    const n = snippetNameSchema.parse(name);
    return this.serial(vaultId, async () => {
      const file = path.join(this.snippetDir(vaultId), `${n}.css`);
      const st = await fs.lstat(file).catch(() => null);
      if (!st?.isFile()) throw notFound('Snippet nicht gefunden');
      await fs.rm(file);
      this.invalidate(vaultId, 'snippets');
      this.onChange(vaultId, 'snippets');
    });
  }
}
