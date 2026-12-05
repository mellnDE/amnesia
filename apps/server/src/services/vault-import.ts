import fs from 'node:fs/promises';
import path from 'node:path';
import { isMarkdown, vaultNameSchema, type VaultDTO } from '@vault/shared';
import type { Services } from '../app.js';
import { extractArchive, type ExtractResult } from './archive.js';
import { newId } from './users.js';

/** Control characters and Unicode direction overrides/isolates/marks (they could disguise a name in the UI). */
const UNSAFE_NAME_CHARS = /[\p{Cc}\u200E\u200F\u061C\u202A-\u202E\u2066-\u2069]/gu;

/** A vault name taken from outside (folder or archive name): cleaned up, or null if nothing valid remains. */
export function cleanVaultName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const name = raw.normalize('NFC').replace(UNSAFE_NAME_CHARS, '').trim().slice(0, 100).trim();
  const r = vaultNameSchema.safeParse(name);
  return r.success ? r.data : null;
}

export interface ImportResult {
  vault: VaultDTO;
  files: number;
  notes: number;
  /** Entries of the archive left out (2.24, V1-08): how many, and the first ones with their reason. */
  skipped?: { count: number; entries: ExtractResult['skippedEntries'] };
}

/**
 * Creates a vault for `ownerId` and fills it via `fill(dir)`. The content is first written to a staging
 * folder and moved into place in one step; on any error nothing is left behind (no half-imported vault).
 * Returns the suggested name when the content consists of exactly one top-level folder (that folder is
 * unwrapped – the usual result of zipping a vault folder).
 */
export async function importVault(
  s: Services,
  ownerId: string,
  fill: (dir: string) => Promise<void | Pick<ExtractResult, 'skippedNamed' | 'skippedEntries'>>,
  opts: { name?: string; description?: string; fallbackName: string; unwrapSingleRoot?: boolean },
): Promise<ImportResult> {
  const staging = path.join(s.config.dataDir, 'tmp', `import-${newId()}`);
  let vault: VaultDTO | null = null;
  try {
    const filled = await fill(staging);
    let content = staging;
    let rootName: string | null = null;
    const top = await fs.readdir(staging, { withFileTypes: true });
    if (opts.unwrapSingleRoot !== false && top.length === 1 && top[0].isDirectory() && !top[0].name.startsWith('.')) {
      rootName = top[0].name;
      content = path.join(staging, rootName);
    }
    const name = cleanVaultName(opts.name) ?? cleanVaultName(rootName) ?? cleanVaultName(opts.fallbackName) ?? 'Importierter Vault';
    vault = s.vaults.create(ownerId, name, opts.description ?? '');
    await fs.rename(content, s.fsx.root(vault.id));
    const tree = await s.workspace.listTree(vault.id);
    const files = tree.filter((e) => e.type === 'file');
    const skipped = filled && filled.skippedEntries.length ? { count: filled.skippedNamed, entries: filled.skippedEntries } : undefined;
    return { vault, files: files.length, notes: files.filter((e) => isMarkdown(e.path)).length, ...(skipped ? { skipped } : {}) };
  } catch (e) {
    if (vault) {
      await s.workspace.deleteVault(vault.id).catch(() => undefined);
      await s.vaults.delete(vault.id);
      await s.fsx.removeVaultDir(vault.id);
    }
    throw e;
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}

/** Imports an uploaded archive (zip, 7z, rar, tar, …). */
export async function importArchive(s: Services, ownerId: string, data: Buffer, opts: { name?: string; description?: string; fileName?: string }): Promise<ImportResult> {
  const tmpDir = path.join(s.config.dataDir, 'tmp');
  await fs.mkdir(tmpDir, { recursive: true });
  const archive = path.join(tmpDir, `upload-${newId()}`);
  await fs.writeFile(archive, data);
  try {
    const fallbackName = opts.fileName?.normalize('NFC').replace(/(\.(zip|7z|rar|tar|tgz|tbz2?|txz|gz|bz2|xz))+$/i, '').trim() || 'Importierter Vault';
    return await importVault(s, ownerId, (dir) => extractArchive(archive, dir, { ...s.config.import, maxBytes: s.config.import.maxExtractedBytes }), { ...opts, fallbackName });
  } finally {
    await fs.rm(archive, { force: true });
  }
}
