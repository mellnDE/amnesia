import { normalizeVaultPath, type AiScheduleScope, type SearchHit, type TreeEntry, type UserDTO, type VaultDTO } from '@vault/shared';

/**
 * The scope of a scheduled task's run (2.24): one vault, one folder (with its subfolders) or one note instead of every
 * vault the user may read. Enforced here, by wrapping what the vault tools and the vault knowledge read and write:
 * outside the scope a vault, folder or note is not found (not "denied" – the model cannot learn that it exists).
 *
 * Paths are compared after the file layer's normalization (`normalizeVaultPath`: no "..", no empty or "." parts) and
 * in NFC: "Ordner/../x" is outside, "Ordner2" is not inside "Ordner" (the prefix ends at a slash).
 */

export type NarrowScope = Exclude<AiScheduleScope, { kind: 'all' }>;

/** A scope that narrows anything (not missing, not `all`). */
export const narrows = (s: AiScheduleScope | null | undefined): s is NarrowScope => !!s && s.kind !== 'all';

/** A path as the file layer resolves it, in NFC; null when it can never name an entry ("..", empty). */
export function cleanScopePath(raw: string): string | null {
  return normalizeVaultPath(String(raw ?? '').normalize('NFC'));
}

export interface ScopeGate {
  scope: NarrowScope;
  /** The vault of the scope. */
  vault: (vaultId: string) => boolean;
  /** Readable: the scope's note, its folder and everything below it, any path of its vault. */
  inside: (vaultId: string, path: string) => boolean;
  /** Writable target: below the folder (not the folder itself), the note itself, any path of the vault. */
  writable: (vaultId: string, path: string) => boolean;
  /** May be moved away or deleted: below the folder, any path of the vault – never the scope's folder or note itself. */
  removable: (vaultId: string, path: string) => boolean;
}

export function scopeGate(scope: AiScheduleScope | null | undefined): ScopeGate | null {
  if (!narrows(scope)) return null;
  // An invalid stored path matches nothing (closed, not open).
  const root = scope.kind === 'vault' ? '' : (cleanScopePath(scope.path) ?? '\u0000');
  const norm = (vaultId: string, raw: string): string | null => (vaultId === scope.vaultId ? cleanScopePath(raw) : null);
  const below = (p: string) => p.startsWith(`${root}/`);
  return {
    scope,
    vault: (vaultId) => vaultId === scope.vaultId,
    inside: (vaultId, raw) => {
      if (vaultId !== scope.vaultId) return false;
      if (scope.kind === 'vault') return true;
      const p = norm(vaultId, raw);
      return !!p && (p === root || (scope.kind === 'folder' && below(p)));
    },
    writable: (vaultId, raw) => {
      const p = norm(vaultId, raw);
      if (!p) return false;
      if (scope.kind === 'vault') return true;
      return scope.kind === 'note' ? p === root : below(p);
    },
    removable: (vaultId, raw) => {
      const p = norm(vaultId, raw);
      if (!p) return false;
      if (scope.kind === 'vault') return true;
      return scope.kind === 'folder' && below(p);
    },
  };
}

/** What the vault tools and the vault knowledge read (both deps objects have these). */
export interface ReadDeps {
  vaults: (user: UserDTO) => VaultDTO[];
  tree: (vaultId: string) => Promise<TreeEntry[]>;
  search: (vaultId: string, query: string, limit: number, hidden: (path: string) => boolean) => SearchHit[];
  read: (vaultId: string, path: string) => Promise<string | null>;
  locked: (vaultId: string) => (path: string) => boolean;
  searchAny?: (vaultId: string, words: string[], limit: number, hidden: (path: string) => boolean) => string[];
}

/**
 * The same deps, seen through the scope: other vaults are not listed, the tree holds only what is inside, the search
 * leaves out everything else before its cut, reading outside gives nothing, and a path outside counts as locked (so
 * every check that skips locked notes skips it too).
 */
export function scopedReadDeps<T extends ReadDeps>(deps: T, gate: ScopeGate): T {
  const out: T = {
    ...deps,
    vaults: (user: UserDTO) => deps.vaults(user).filter((v) => gate.vault(v.id)),
    tree: async (vaultId: string) => (gate.vault(vaultId) ? (await deps.tree(vaultId)).filter((e) => gate.inside(vaultId, e.path)) : []),
    search: (vaultId: string, query: string, limit: number, hidden: (path: string) => boolean) => (gate.vault(vaultId) ? deps.search(vaultId, query, limit, (p) => hidden(p) || !gate.inside(vaultId, p)).filter((h) => gate.inside(vaultId, h.path)) : []),
    read: async (vaultId: string, path: string) => (gate.inside(vaultId, path) ? deps.read(vaultId, path) : null),
    locked: (vaultId: string) => {
      const locked = deps.locked(vaultId);
      return (p: string) => !gate.inside(vaultId, p) || locked(p);
    },
  };
  if (deps.searchAny) {
    const any = deps.searchAny;
    out.searchAny = (vaultId, words, limit, hidden) => (gate.vault(vaultId) ? any(vaultId, words, limit, (p) => hidden(p) || !gate.inside(vaultId, p)).filter((p) => gate.inside(vaultId, p)) : []);
  }
  return out;
}

export const OUTSIDE_SCOPE = 'Außerhalb des Bereichs dieser Aufgabe';

/** Where a run may work, in words for the model's hint ("im Ordner „Projekte“ des Vaults „Privat“"). */
export function scopeText(scope: NarrowScope, vaultName: string): string {
  if (scope.kind === 'vault') return `nur im Vault „${vaultName}“`;
  if (scope.kind === 'folder') return `nur im Ordner „${scope.path}“ (mit Unterordnern) des Vaults „${vaultName}“`;
  return `nur in der Notiz „${scope.path}“ des Vaults „${vaultName}“`;
}
