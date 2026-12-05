import fs from 'node:fs';
import path from 'node:path';
import { VAULT_ORDER_FILE, VAULT_SETTINGS_FILE } from '@vault/shared';
import type { Database } from '../db.js';

/**
 * Upgrade 1.x → 2.0 (runs before migration 8 drops the extension tables): the custom file order and
 * the extension settings move into each vault's `.vault/` folder; word statistics settings become the
 * vault owner's personal settings.
 */
export function migrateLegacyData(version: number, db: Database, vaultsDir: string, log: (msg: string, extra?: unknown) => void = () => {}) {
  if (version !== 8) return;
  const has = (table: string) => !!db.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table);
  const json = (s: string | null | undefined): any => {
    try {
      return s ? JSON.parse(s) : null;
    } catch {
      return null;
    }
  };

  const orders = new Map<string, Record<string, string[]>>();
  if (has('file_order')) {
    for (const r of db.all<{ vault_id: string; folder: string; names: string }>('SELECT vault_id, folder, names FROM file_order')) {
      const names = json(r.names);
      if (!Array.isArray(names) || !names.length) continue;
      const o = orders.get(r.vault_id) ?? {};
      o[r.folder] = names.filter((n: unknown) => typeof n === 'string');
      orders.set(r.vault_id, o);
    }
  }
  const enabled = new Set<string>();
  if (has('vault_extensions')) for (const r of db.all<{ vault_id: string; extension_id: string }>('SELECT vault_id, extension_id FROM vault_extensions')) enabled.add(`${r.vault_id}:${r.extension_id}`);
  const extSettings = new Map<string, Record<string, any>>();
  if (has('vault_extension_settings')) {
    for (const r of db.all<{ vault_id: string; extension_id: string; settings: string }>('SELECT vault_id, extension_id, settings FROM vault_extension_settings')) {
      extSettings.set(`${r.vault_id}:${r.extension_id}`, json(r.settings) ?? {});
    }
  }

  const vaults = db.all<{ id: string; owner_id: string }>('SELECT id, owner_id FROM vaults');
  const ownersWithStats = new Set<string>();
  for (const v of vaults) {
    const dir = path.join(vaultsDir, v.id);
    if (!fs.existsSync(dir)) continue;
    const settings: Record<string, any> = {};
    const organize = extSettings.get(`${v.id}:organize-md`) ?? {};
    if (enabled.has(`${v.id}:organize-md`)) {
      settings.structure = { sort: 'custom', foldersFirst: organize.foldersFirst === true, unsorted: organize.unsorted === 'start' ? 'start' : 'end' };
    }
    const toc = extSettings.get(`${v.id}:toc-generator`);
    if (toc && Object.keys(toc).length) {
      const t: Record<string, unknown> = {};
      for (const k of ['linkStyle', 'listStyle', 'minLevel', 'maxLevel', 'indent', 'title', 'autoUpdate']) if (k in toc) t[k] = toc[k];
      settings.toc = t;
    }
    try {
      if (Object.keys(settings).length) writeJsonMerged(path.join(dir, ...VAULT_SETTINGS_FILE.split('/')), settings);
      const order = orders.get(v.id);
      if (order) writeJsonMerged(path.join(dir, ...VAULT_ORDER_FILE.split('/')), order);
    } catch (e) {
      log('could not move vault settings to .vault', { vault: v.id, error: String(e) });
    }

    // Word statistics: the owner's settings (first vault wins), only if the extension was used.
    const ws = extSettings.get(`${v.id}:word-stats`);
    if (enabled.has(`${v.id}:word-stats`) && !ownersWithStats.has(v.owner_id)) {
      ownersWithStats.add(v.owner_id);
      const s = ws ?? {};
      const wordStats: Record<string, unknown> = {
        statusBar: ['time', 'words', 'chars', 'off'].includes(s.status) ? s.status : 'time',
        vaultPanel: s.panel !== false,
      };
      if (typeof s.wordsPerMinute === 'number') wordStats.wordsPerMinute = s.wordsPerMinute;
      if (typeof s.countCode === 'boolean') wordStats.countCode = s.countCode;
      if (typeof s.countFrontmatter === 'boolean') wordStats.countFrontmatter = s.countFrontmatter;
      const row = db.get<{ value: string }>("SELECT value FROM user_prefs WHERE user_id = ? AND key = 'settings'", v.owner_id);
      const current = json(row?.value) ?? {};
      if (!current.wordStats) {
        current.wordStats = wordStats;
        db.run("INSERT INTO user_prefs (user_id, key, value) VALUES (?, 'settings', ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value", v.owner_id, JSON.stringify(current));
      }
    }
  }
  log('moved custom order and extension settings to .vault/', { vaults: vaults.length });
}

/** Writes JSON, keeping keys of an existing file (a .vault/ folder may already exist, e.g. from an import). */
function writeJsonMerged(file: string, value: Record<string, unknown>) {
  let existing: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) existing = parsed;
  } catch {
    /* new file */
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...value, ...existing }, null, 2) + '\n');
}
