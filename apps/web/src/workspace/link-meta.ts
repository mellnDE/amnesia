import type { NoteAliasDTO, NoteOutlineDTO } from '@vault/shared';

/**
 * Aliases and note outlines for the [[ suggestions (2.19, Q-37), cached per vault and per note version: the
 * suggestions ask on every key, the server only when a note changed (its mtime/size in the tree) or the aliases are
 * older than `aliasTtl` (then the old list answers at once and a fresh one is loaded for the next time).
 */
export interface LinkMetaFetch {
  aliases(vaultId: string): Promise<NoteAliasDTO[]>;
  outline(vaultId: string, path: string): Promise<NoteOutlineDTO>;
}

const MAX_OUTLINES = 200;

export function createLinkMeta(fetch: LinkMetaFetch, o: { aliasTtl?: number; now?: () => number } = {}) {
  const ttl = o.aliasTtl ?? 5000;
  const now = o.now ?? Date.now;
  const aliasCache = new Map<string, { at: number; list: NoteAliasDTO[]; loading: Promise<NoteAliasDTO[]> | null }>();
  const outlines = new Map<string, { stamp: string; value: Promise<NoteOutlineDTO> }>();

  const loadAliases = (vaultId: string): Promise<NoteAliasDTO[]> => {
    const entry = aliasCache.get(vaultId);
    if (entry?.loading) return entry.loading;
    const loading = fetch.aliases(vaultId).then(
      (list) => {
        aliasCache.set(vaultId, { at: now(), list, loading: null });
        return list;
      },
      () => {
        // Failed (offline): the old list stays, asked again next time.
        const old = aliasCache.get(vaultId);
        if (old) old.loading = null;
        else aliasCache.delete(vaultId);
        return old?.list ?? [];
      },
    );
    if (entry) entry.loading = loading;
    else aliasCache.set(vaultId, { at: -Infinity, list: [], loading });
    return loading;
  };

  return {
    /** The vault's aliases: the cached list at once (refreshed in the background when old), else loaded. */
    aliases(vaultId: string): readonly NoteAliasDTO[] | Promise<readonly NoteAliasDTO[]> {
      const entry = aliasCache.get(vaultId);
      if (entry && entry.at !== -Infinity) {
        if (now() - entry.at >= ttl) void loadAliases(vaultId);
        return entry.list;
      }
      return loadAliases(vaultId);
    },
    /** Headings and blocks of a note in the version `stamp` (tree mtime and size). */
    outline(vaultId: string, path: string, stamp: string): Promise<NoteOutlineDTO> {
      const key = vaultId + '\0' + path;
      const hit = outlines.get(key);
      if (hit && hit.stamp === stamp) return hit.value;
      const value = fetch.outline(vaultId, path);
      outlines.delete(key);
      outlines.set(key, { stamp, value });
      // A failed request is not kept.
      value.catch(() => outlines.get(key)?.value === value && outlines.delete(key));
      if (outlines.size > MAX_OUTLINES) outlines.delete(outlines.keys().next().value!);
      return value;
    },
    /** The note changed (a block id was written): ask the server again next time. */
    forget(vaultId: string, path: string) {
      outlines.delete(vaultId + '\0' + path);
    },
  };
}

export type LinkMeta = ReturnType<typeof createLinkMeta>;
