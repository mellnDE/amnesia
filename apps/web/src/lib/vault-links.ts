import { createLinkResolver, obsidianUriTarget, splitVaultTarget } from '@vault/markdown';
import type { VaultDTO } from '@vault/shared';
import { api } from './connection';
import { readUserItem, writeUserItem } from './user-storage';
import { navigate } from './router';
import { jumped, rememberHere } from './back-to';

/**
 * Links into another vault: `[[Vault:Folder/Note]]`, `[[Vault:]]` and `obsidian://open?vault=…&file=…`.
 * The names of the user's vaults are fetched once and kept for a minute.
 */
let cache: { at: number; list: Promise<VaultDTO[]> } | null = null;
let known: string[] = [];
let knownVaults: VaultDTO[] = [];
/** Told when the known vault names change (views redraw their links). */
const listeners = new Set<() => void>();
export function onVaultNames(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The user's vaults, kept for a minute (or `maxAge` ms: an opened note asks afresh, for the names of its links). */
export function vaultList(maxAge = 60_000): Promise<VaultDTO[]> {
  if (!cache || Date.now() - cache.at > maxAge) {
    const list = api.vaults().then(
      (vs) => {
        const names = vs.map((v) => v.name);
        const changed = names.join('\n') !== known.join('\n');
        known = names;
        knownVaults = vs;
        if (changed) for (const fn of listeners) fn();
        return vs;
      },
      (e) => {
        cache = null;
        throw e;
      },
    );
    cache = { at: Date.now(), list };
  }
  return cache.list;
}

let probed = 0;
/**
 * Synchronous check with the names known so far (for rendering); call `vaultList()` once to fill them. A prefix
 * that names no known vault may be a vault made since: the names are fetched again (at most every few seconds).
 */
export function isVaultLink(target: string): boolean {
  if (splitVaultTarget(target, known)) return true;
  if (target.indexOf(':') > 0 && Date.now() - probed > 3_000) {
    probed = Date.now();
    void vaultList(0).catch(() => {});
  }
  return false;
}

/** Name of one of the user's vaults, if known. */
export function vaultNameOf(id: string): string | undefined {
  return knownVaults.find((v) => v.id === id)?.name;
}

/** Names of the user's other vaults (not archived) known so far, for the [[ completion. */
export function otherVaultNames(currentVaultId: string): string[] {
  return knownVaults.filter((v) => v.id !== currentVaultId && !v.archived).map((v) => v.name);
}

const files = new Map<string, { at: number; list: Promise<string[]> }>();

/** File paths of a vault by its name (kept for a minute), for `[[Vault:` completion. */
export async function vaultFiles(name: string): Promise<string[]> {
  const vault = (await vaultList()).find((v) => v.name === name);
  if (!vault) return [];
  const hit = files.get(vault.id);
  if (hit && Date.now() - hit.at < 60_000) return hit.list;
  const list = api.tree(vault.id).then((entries) => entries.filter((e) => e.type === 'file').map((e) => e.path));
  files.set(vault.id, { at: Date.now(), list });
  list.catch(() => files.delete(vault.id));
  return list;
}

/** A link target of an `obsidian://` URI or the target itself. */
export function linkTarget(hrefOrTarget: string): string {
  return obsidianUriTarget(hrefOrTarget) ?? hrefOrTarget;
}

/**
 * Follows a link into another vault: opens that vault with the note the link names (resolved like a wikilink
 * there) and returns 'opened'. Returns false when the target names no vault of the user (then it is an ordinary
 * link), or – for a link into the current vault – the path inside it.
 */
export async function followVaultLink(target: string, currentVaultId: string): Promise<false | 'opened' | { local: string }> {
  if (!target.includes(':')) return false;
  const list = await vaultList().catch(() => [] as VaultDTO[]);
  const hit = splitVaultTarget(target, list.map((v) => v.name));
  const vault = hit && list.find((v) => v.name === hit.vault);
  if (!hit || !vault) return false;
  if (vault.id === currentVaultId) return { local: hit.path };
  let path: string | null = null;
  if (hit.path) {
    try {
      const entries = await api.tree(vault.id);
      path = createLinkResolver(entries.filter((e) => e.type === 'file').map((e) => e.path))(hit.path);
    } catch {
      /* the vault opens without a note */
    }
  }
  rememberHere();
  navigate({ name: 'vault', vaultId: vault.id, path });
  jumped(vaultNameOf);
  return 'opened';
}

const REVEAL_KEY = 'vault.reveal';

/** Opens a vault with a folder unfolded (and its parents) and marked in the file tree. */
export function openFolder(vaultId: string, path: string) {
  try {
    const key = `vault.expanded.${vaultId}`;
    // Per user like the file tree (Q-10).
    const open = new Set<string>(JSON.parse(readUserItem(key) ?? '[]'));
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) open.add(parts.slice(0, i).join('/'));
    writeUserItem(key, JSON.stringify([...open]));
    sessionStorage.setItem(REVEAL_KEY, JSON.stringify({ vaultId, path }));
  } catch {
    /* storage blocked: the vault still opens */
  }
  navigate({ name: 'vault', vaultId, path: null });
}

/** The folder to mark once the file tree of this vault is there (taken only once). */
export function takeReveal(vaultId: string): string | null {
  try {
    const raw = sessionStorage.getItem(REVEAL_KEY);
    if (!raw) return null;
    const r = JSON.parse(raw) as { vaultId: string; path: string };
    if (r.vaultId !== vaultId) return null;
    sessionStorage.removeItem(REVEAL_KEY);
    return r.path;
  } catch {
    return null;
  }
}
