import crypto from 'node:crypto';
import fs, { type FileHandle } from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { basename, fitName, invalidNameReason, isIgnoredPath, normalizeVaultPath, type InvalidNameEntry, type TreeEntry } from '@vault/shared';
import { badRequest, conflict, HttpError, notFound } from '../errors.js';

/** Name of the tmp file of an atomic write (writeAtomic). */
const TMP_NAME = /^\.vs-[0-9a-f]{12}\.tmp$/;

/**
 * rename() with short retries: on Windows and SMB shares a virus scanner, the indexer or a client holding the file
 * open answers EBUSY/EPERM/EACCES for a moment (as graceful-fs does it).
 */
async function renameRetrying(from: string, to: string, beforeRename?: () => Promise<void>) {
  for (let attempt = 0; ; attempt++) {
    // Checked again before every attempt: a retry may come much later (K2).
    await beforeRename?.();
    try {
      return await fs.rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (attempt >= 8 || (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES')) throw e;
      await new Promise((r) => setTimeout(r, 20 * 2 ** Math.min(attempt, 4)));
    }
  }
}

/** Folding of names as the protections compare them (protections.ts `fold`): NFC and lower case. */
const foldName = (s: string) => s.normalize('NFC').toLowerCase();

const swapCase = (s: string) => s.replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));

/**
 * A folder listing kept for the spelling checks (Q-197). Valid while the folder's mtime and inode are unchanged (every
 * entry added, removed or renamed in it changes the mtime – also from outside), for at most LISTING_TTL_MS.
 */
interface Listing {
  mtimeMs: number;
  ino: number;
  at: number;
  /** name → is a folder (not a symlink) */
  names: Map<string, boolean>;
  folded: Set<string> | null;
}
const LISTING_TTL_MS = 5_000;
const MAX_LISTINGS = 2_048;

/**
 * Plain-folder storage of vaults: <dataDir>/vaults/<vaultId>/… — exactly what Obsidian expects,
 * so a vault folder can also be opened directly with Obsidian or served via SMB.
 */
export class VaultFS {
  readonly vaultsDir: string;

  constructor(dataDir: string) {
    this.vaultsDir = path.join(dataDir, 'vaults');
    fsSync.mkdirSync(this.vaultsDir, { recursive: true });
  }

  root(vaultId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(vaultId)) throw badRequest('Ungültige Vault-ID');
    return path.join(this.vaultsDir, vaultId);
  }

  /** Validates a vault-relative path and returns [normalizedPath, absolutePath]. */
  resolve(vaultId: string, relPath: string): [string, string] {
    const norm = normalizeVaultPath(relPath);
    if (!norm) throw badRequest(`Ungültiger Pfad: ${relPath}`);
    const root = this.root(vaultId);
    const abs = path.join(root, ...norm.split('/'));
    if (!abs.startsWith(root + path.sep)) throw badRequest('Pfad außerhalb des Vaults');
    return [norm, abs];
  }

  /**
   * resolve() plus the real file system: symlinks (made outside the server, e.g. over SMB or by Obsidian)
   * must not lead out of the vault – neither a linked parent folder nor a linked file itself.
   */
  async resolveReal(vaultId: string, relPath: string): Promise<[string, string]> {
    const [norm, abs] = this.resolve(vaultId, relPath);
    const base = this.root(vaultId);
    const root = await fs.realpath(base).catch(() => base);
    const st = await fs.lstat(abs).catch(() => null);
    if (st?.isSymbolicLink()) throw notFound('Datei nicht gefunden');
    // The deepest existing ancestor decides where a new or existing entry really lives.
    for (let p = abs; ; p = path.dirname(p)) {
      // fs/promises realpath is the native one: it returns the spelling stored on disk.
      const real = await fs.realpath(p).catch(() => null);
      if (real !== null) {
        if (real !== root && !real.startsWith(root + path.sep)) throw badRequest('Pfad außerhalb des Vaults');
        // S-63: the file system may fold names further than the server does (APFS: "Strasse" = "Straße",
        // "TRESORΣ" = "Tresorσ"; NTFS: σ = ς). Such a spelling passed the protection check (NFC + lower case)
        // and still reached the protected entry. Only spellings the server folds alike get through (fail-closed).
        const asked = path.relative(base, p).split(path.sep).join('/');
        const stored = path.relative(root, real).split(path.sep).join('/');
        if (foldName(asked) !== foldName(stored)) throw notFound('Datei nicht gefunden');
        break;
      }
      if (path.dirname(p) === p) break;
    }
    // glibc's realpath(3) keeps the asked spelling: on Linux with a case-insensitive file system (Docker Desktop bind
    // mounts, CIFS/SMB, ext4 casefold) the check above sees nothing. Unless the vault is known to be case-sensitive,
    // every existing segment must be listed in its folder under a name the server folds alike.
    // Q-197: not where realpath shows the spelling on disk (macOS, Windows) – the check above has decided already. The
    // listings are kept while the folder is unchanged; a name missing from a kept listing is looked up afresh.
    if ((await this.caseSensitive(vaultId)) !== true && !(await this.realpathShowsSpelling(vaultId))) {
      let dir = base;
      for (const part of norm.split('/')) {
        const next = path.join(dir, part);
        if (!(await this.exists(next))) break;
        if (!(await this.listedAlike(dir, part))) throw notFound('Datei nicht gefunden');
        dir = next;
      }
    }
    return [norm, abs];
  }

  /**
   * resolve() with the spelling the entries have on disk. On case-insensitive file systems (macOS, Windows, many
   * SMB mounts) "notes/a.md" reaches "Notes/a.md", but the registry, protections and recent list compare paths
   * exactly – an operation in the wrong spelling would leave their rows behind. Every existing segment gets the
   * name of the directory entry it reaches (same inode); segments that do not exist (new entries) stay as given.
   * With keepLast the last segment is left alone (target of a rename, e.g. a case-only one). On case-sensitive
   * file systems another spelling is another (missing) entry, so nothing changes there.
   */
  async onDisk(vaultId: string, relPath: string, keepLast = false): Promise<string> {
    const [norm] = this.resolve(vaultId, relPath);
    // Hot path (setText, link updates after a move): on a case-sensitive file system an ASCII path can only be
    // spelled one way – no directory listings. Non-ASCII names may still differ in Unicode form (case-sensitive APFS).
    const sensitive = await this.caseSensitive(vaultId);
    if (/^[\x20-\x7e]*$/.test(norm) && sensitive === true) return norm;
    // Q-197: where realpath names the entries as stored (macOS, Windows), one call instead of a listing per segment.
    if (sensitive !== true) {
      const real = await this.onDiskByRealpath(vaultId, norm, keepLast);
      if (real !== null) return real;
    }
    const parts = norm.split('/');
    const out: string[] = [];
    let dir = this.root(vaultId);
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (keepLast && i === parts.length - 1) {
        out.push(part);
        break;
      }
      let hit: { name: string; isDir: boolean } | null = null;
      // A kept listing may miss an entry made meanwhile: a miss is looked up afresh once.
      for (const fresh of [false, true]) {
        const listed = await this.listing(dir, fresh);
        if (!listed) break;
        const { list, cached } = listed;
        const exact = list.names.get(part);
        if (exact !== undefined) hit = { name: part, isDir: exact };
        else if (this.folded(list).has(foldName(part))) {
          const want = path.join(dir, part);
          for (const [name, isDir] of list.names) {
            if (foldName(name) === foldName(part) && (await this.sameEntry(path.join(dir, name), want))) {
              hit = { name, isDir };
              break;
            }
          }
        }
        if (hit || !cached) break;
      }
      if (hit === null) {
        out.push(...parts.slice(i));
        break;
      }
      out.push(hit.name);
      // Do not list folders behind a symlink (it may lead out of the vault; resolveReal refuses such paths anyway).
      if (i < parts.length - 1 && !hit.isDir) {
        out.push(...parts.slice(i + 1));
        break;
      }
      dir = path.join(dir, hit.name);
    }
    return out.join('/');
  }

  /**
   * onDisk() by realpath where it returns the stored names: the deepest existing part of the path in its spelling on
   * disk, the rest as given. null (list the folders instead) when realpath keeps the asked spelling (glibc), or when
   * it leads elsewhere – a symlink on the way, or a spelling the server folds differently ("Strasse" for "Straße").
   */
  private async onDiskByRealpath(vaultId: string, norm: string, keepLast: boolean): Promise<string | null> {
    if (!(await this.realpathShowsSpelling(vaultId))) return null;
    const base = this.root(vaultId);
    const root = await fs.realpath(base).catch(() => null);
    if (root === null) return null;
    const parts = norm.split('/');
    for (let i = keepLast ? parts.length - 1 : parts.length; i > 0; i--) {
      const real = await fs.realpath(path.join(base, ...parts.slice(0, i))).catch(() => null);
      if (real === null) continue;
      if (!real.startsWith(root + path.sep)) return null;
      const stored = path.relative(root, real).split(path.sep);
      if (stored.length !== i || stored.some((s, k) => foldName(s) !== foldName(parts[k]!))) return null;
      return [...stored, ...parts.slice(i)].join('/');
    }
    return norm;
  }

  /**
   * Listing of a folder for the spelling checks, kept while the folder is unchanged (Q-197: every access listed every
   * folder of its path – files × folder size). `cached` says whether it came from the cache.
   */
  private async listing(dir: string, fresh = false): Promise<{ list: Listing; cached: boolean } | null> {
    const st = await fs.stat(dir).catch(() => null);
    if (!st?.isDirectory()) return null;
    const kept = this.listings.get(dir);
    const now = Date.now();
    if (!fresh && kept && kept.mtimeMs === st.mtimeMs && kept.ino === st.ino && now - kept.at < LISTING_TTL_MS) return { list: kept, cached: true };
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) return null;
    const list: Listing = { mtimeMs: st.mtimeMs, ino: st.ino, at: now, names: new Map(entries.map((e) => [e.name, e.isDirectory()])), folded: null };
    this.listings.delete(dir);
    // Kept only when a later change must show in the mtime: a change within the same timestamp tick as this listing
    // (coarse timestamps of FAT/SMB: 1–2 s, the kernel's clock tick otherwise) would keep it.
    if (now - st.mtimeMs > (st.mtimeMs % 1000 === 0 ? 2_000 : 100)) {
      this.listings.set(dir, list);
      if (this.listings.size > MAX_LISTINGS) this.listings.delete(this.listings.keys().next().value!);
    }
    return { list, cached: false };
  }

  private folded(list: Listing): Set<string> {
    return (list.folded ??= new Set([...list.names.keys()].map(foldName)));
  }

  /** Whether `part` is listed in `dir` under a name the server folds alike (S-63); unreadable folders pass. */
  private async listedAlike(dir: string, part: string): Promise<boolean> {
    for (const fresh of [false, true]) {
      const listed = await this.listing(dir, fresh);
      if (!listed) return true;
      if (listed.list.names.has(part) || this.folded(listed.list).has(foldName(part))) return true;
      if (!listed.cached) return false;
    }
    return false;
  }

  /** Drops the kept listing of a folder, with `below` also of everything below it (own moves and deletes). */
  private forgetListings(abs: string, below = true) {
    this.listings.delete(abs);
    if (below) for (const dir of this.listings.keys()) if (dir.startsWith(abs + path.sep)) this.listings.delete(dir);
  }

  /** Per vault: the entry probed with (folder and name) and whether its name in swapped case is another entry. */
  private probes = new Map<string, { dir: string; name: string; sensitive: boolean }>();
  /** Per vault: until when a probe that found nothing usable is not repeated. */
  private probeMisses = new Map<string, number>();
  /** Folder listings for the spelling checks (Q-197), see listing(). */
  private listings = new Map<string, Listing>();

  /**
   * Probes the vault's file system with an existing ASCII entry of the vault root in swapped case (same inode =
   * case-insensitive). Q-197: a root without such an entry ("Übersicht/" only) was never known, and every access
   * listed every folder of its path. Then the vault folder's own name in the vaults directory is probed, as long as
   * it lies on the same file system (not a mount of its own). Cached per vault; null when nothing can be probed.
   */
  private async probe(vaultId: string): Promise<{ dir: string; name: string; sensitive: boolean } | null> {
    const known = this.probes.get(vaultId);
    if (known) return known;
    // Nothing to probe with: asked again after a while, not on every access (one listing of the root each).
    if ((this.probeMisses.get(vaultId) ?? 0) > Date.now()) return null;
    const miss = () => {
      this.probeMisses.set(vaultId, Date.now() + LISTING_TTL_MS);
      return null;
    };
    const root = this.root(vaultId);
    const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => null);
    if (!entries) return null;
    const names = entries.map((e) => e.name);
    let dir = root;
    // Not a symlink: realpath would follow it (realpathShowsSpelling).
    let name = entries.find((e) => !e.isSymbolicLink() && /^[\x20-\x7e]+$/.test(e.name) && /[A-Za-z]/.test(e.name))?.name;
    if (!name) {
      const [inVault, vaults] = await Promise.all([fs.stat(root).catch(() => null), fs.stat(this.vaultsDir).catch(() => null)]);
      if (!inVault || !vaults || inVault.dev !== vaults.dev || !/[A-Za-z]/.test(vaultId)) return miss();
      dir = this.vaultsDir;
      name = vaultId;
    }
    const swapped = swapCase(name);
    const sensitive = (dir === root && names.includes(swapped)) || !(await this.sameEntry(path.join(dir, name), path.join(dir, swapped)));
    // The vault folder's name tells only that the vaults directory folds case: folding may be set per folder (ext4/f2fs
    // casefold, NTFS), so a "case-sensitive" from there is not believed for the vault (null: list the folders).
    if (dir !== root && sensitive) return miss();
    const probe = { dir, name, sensitive };
    this.probes.set(vaultId, probe);
    return probe;
  }

  /** Whether the vault's folder is on a case-sensitive file system; null when nothing can be probed yet. */
  private async caseSensitive(vaultId: string): Promise<boolean | null> {
    return (await this.probe(vaultId))?.sensitive ?? null;
  }

  /**
   * Whether realpath() names entries as stored on disk (macOS, Windows) and not as asked (glibc on a case-insensitive
   * mount), on a case-insensitive file system. Asked anew on every call (one realpath of the probe entry), so the
   * answer never outlives the conditions it was made under; false (list the folders) when unsure.
   */
  private async realpathShowsSpelling(vaultId: string): Promise<boolean> {
    const probe = await this.probe(vaultId);
    if (!probe || probe.sensitive) return false;
    const swapped = swapCase(probe.name);
    const asked = path.join(probe.dir, swapped);
    // Not a symlink (realpath would follow it and name its target – fail-closed).
    const st = await fs.lstat(asked).catch(() => null);
    const real = st && !st.isSymbolicLink() ? await fs.realpath(asked).catch(() => null) : null;
    const stored = real === null ? null : path.basename(real);
    // Gone, replaced by a symlink, or realpath leads elsewhere: probe again next time.
    if (stored === null || foldName(stored) !== foldName(swapped)) {
      this.probes.delete(vaultId);
      return false;
    }
    return stored !== swapped;
  }

  /** Inverse of resolve(): absolute path → [vaultId, relPath], or null if outside the vaults dir. */
  relative(abs: string): { vaultId: string; path: string } | null {
    const rel = path.relative(this.vaultsDir, abs);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    const parts = rel.split(path.sep);
    const vaultId = parts.shift()!;
    return { vaultId, path: parts.join('/') };
  }

  async createVaultDir(vaultId: string) {
    await fs.mkdir(this.root(vaultId), { recursive: true });
  }

  async removeVaultDir(vaultId: string) {
    this.probes.delete(vaultId);
    this.probeMisses.delete(vaultId);
    this.forgetListings(this.root(vaultId));
    await fs.rm(this.root(vaultId), { recursive: true, force: true });
  }

  /** True when the folder holds something the tree never shows (dot entries, node_modules, symlinks, names the app does not allow). */
  async holdsIgnored(vaultId: string, folder: string): Promise<boolean> {
    const [, abs] = this.resolve(vaultId, folder);
    const walk = async (dir: string): Promise<boolean> => {
      let entries: fsSync.Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return false;
      }
      for (const e of entries) {
        // Names left out of the tree (Q-205) count as hidden too: a move of the listed entries would leave them behind.
        if (isIgnoredPath(e.name) || e.isSymbolicLink() || normalizeVaultPath(e.name) !== e.name) return true;
        if (e.isDirectory() && (await walk(path.join(dir, e.name)))) return true;
      }
      return false;
    };
    return walk(abs);
  }

  /**
   * Entries whose name the app does not allow (left out of `list`, Q-205), in path order, at most `max`; `total`
   * counts them all. Names only (no stat per file); hidden entries (.trash, dot names, symlinks) are not looked at,
   * and nothing below an invalid folder (it is left out as a whole). `hidden`: paths the caller may not see (read
   * protection) – neither listed nor counted nor looked into.
   */
  async invalidNames(vaultId: string, hidden: (path: string) => boolean = () => false, max = 500): Promise<{ entries: InvalidNameEntry[]; total: number }> {
    const entries: InvalidNameEntry[] = [];
    let total = 0;
    const walk = async (dir: string, prefix: string) => {
      let list: fsSync.Dirent[];
      try {
        list = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const e of list) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (isIgnoredPath(rel) || e.isSymbolicLink() || !(e.isDirectory() || e.isFile()) || hidden(rel)) continue;
        if (normalizeVaultPath(e.name) !== e.name) {
          total++;
          if (entries.length < max) entries.push({ path: rel, type: e.isDirectory() ? 'folder' : 'file', ...(invalidNameReason(e.name) ?? { reason: 'chars' }) });
        } else if (e.isDirectory()) await walk(path.join(dir, e.name), rel);
      }
    };
    await walk(this.root(vaultId), '');
    return { entries, total };
  }

  /**
   * Every entry of the vault, or – with `folder` – below that folder (without the folder itself).
   * `onInvalid`: names made outside the server that no request could reach (":" and other characters the app does
   * not allow, a trailing dot or space, "\\"): left out of the list – with them every later read failed (Q-205).
   */
  async list(vaultId: string, folder = '', onInvalid?: (path: string) => void): Promise<TreeEntry[]> {
    const root = this.root(vaultId);
    const out: TreeEntry[] = [];
    const walk = async (dir: string, prefix: string) => {
      let entries: fsSync.Dirent[];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (isIgnoredPath(rel) || e.isSymbolicLink()) continue;
        if (normalizeVaultPath(e.name) !== e.name) {
          onInvalid?.(rel);
          continue;
        }
        const abs = path.join(dir, e.name);
        if (e.isDirectory()) {
          out.push({ path: rel, type: 'folder' });
          await walk(abs, rel);
        } else if (e.isFile()) {
          try {
            const st = await fs.stat(abs);
            out.push({ path: rel, type: 'file', size: st.size, mtime: Math.round(st.mtimeMs), ctime: Math.round(st.birthtimeMs || st.ctimeMs) });
          } catch {
            /* vanished */
          }
        }
      }
    };
    if (!folder) await walk(root, '');
    else {
      // Not through a symlink, not under a spelling the server folds differently (S-63).
      const [norm, abs] = await this.resolveReal(vaultId, folder);
      const st = await fs.lstat(abs).catch(() => null);
      if (st?.isDirectory() && !isIgnoredPath(norm)) await walk(abs, norm);
    }
    return out;
  }

  async stat(vaultId: string, relPath: string): Promise<TreeEntry | null> {
    const [norm, abs] = this.resolve(vaultId, relPath);
    try {
      // Not under a spelling the server folds differently (S-63), not through a symlink.
      await this.resolveReal(vaultId, relPath);
      const st = await fs.lstat(abs);
      if (st.isSymbolicLink()) return null;
      return st.isDirectory() ? { path: norm, type: 'folder' } : { path: norm, type: 'file', size: st.size, mtime: Math.round(st.mtimeMs), ctime: Math.round(st.birthtimeMs || st.ctimeMs) };
    } catch {
      return null;
    }
  }

  async readText(vaultId: string, relPath: string): Promise<string | null> {
    try {
      const [, abs] = await this.resolveReal(vaultId, relPath);
      return await fs.readFile(abs, 'utf8');
    } catch (e) {
      if (e instanceof HttpError && e.status === 400) throw e;
      return null;
    }
  }

  async readBuffer(vaultId: string, relPath: string): Promise<Buffer> {
    const [, abs] = await this.resolveReal(vaultId, relPath);
    const st = await fs.lstat(abs).catch(() => null);
    if (!st || !st.isFile()) throw notFound('Datei nicht gefunden');
    return fs.readFile(abs);
  }

  /**
   * A regular file opened for streaming (2.24, V1-05: downloads with Range, no full read into memory). The caller
   * owns the handle (a stream made from it closes it). Symlinks and folders are 404 like in readBuffer.
   */
  async openForRead(vaultId: string, relPath: string): Promise<{ handle: FileHandle; size: number; mtimeMs: number }> {
    const [, abs] = await this.resolveReal(vaultId, relPath);
    let handle: FileHandle;
    try {
      handle = await fs.open(abs, fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0));
    } catch {
      throw notFound('Datei nicht gefunden');
    }
    const st = await handle.stat().catch(() => null);
    if (!st || !st.isFile()) {
      await handle.close().catch(() => {});
      throw notFound('Datei nicht gefunden');
    }
    return { handle, size: st.size, mtimeMs: st.mtimeMs };
  }

  /**
   * The beginning of a text file, at most `maxBytes` (2.24, V1-03: a text file too large to edit is indexed by its
   * beginning only); a character cut at the end is dropped. null when the file is missing.
   */
  async readTextHead(vaultId: string, relPath: string, maxBytes: number): Promise<string | null> {
    try {
      const [, abs] = await this.resolveReal(vaultId, relPath);
      const h = await fs.open(abs, 'r');
      try {
        const buf = Buffer.alloc(maxBytes);
        const { bytesRead } = await h.read(buf, 0, maxBytes, 0);
        return new TextDecoder().decode(buf.subarray(0, bytesRead)).replace(/\uFFFD+$/, '');
      } finally {
        await h.close();
      }
    } catch (e) {
      if (e instanceof HttpError && e.status === 400) throw e;
      return null;
    }
  }

  /**
   * Atomic replace so watchers / SMB clients never see half-written files, and an aborted write (disk full) leaves
   * the old file intact. The tmp name is short and unique (Q-65): ".<name>.<pid>.tmp" made every save of a name
   * near the file system's limit fail with ENAMETOOLONG. Dot names are ignored by the watcher and the tree.
   */
  private async writeAtomic(abs: string, data: string | Buffer, beforeRename?: () => Promise<void>) {
    await fs.mkdir(path.dirname(abs), { recursive: true });
    const tmp = path.join(path.dirname(abs), `.vs-${crypto.randomBytes(6).toString('hex')}.tmp`);
    try {
      await fs.writeFile(tmp, data);
      // The replaced file keeps its permissions (e.g. 0640 set over SMB), not the server's umask.
      const old = await fs.stat(abs).catch(() => null);
      if (old) await fs.chmod(tmp, old.mode & 0o7777).catch(() => {});
      await renameRetrying(tmp, abs, beforeRename);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  /** `beforeRename` runs right before the file is replaced and may throw to keep the old one. */
  async writeText(vaultId: string, relPath: string, content: string, beforeRename?: () => Promise<void>) {
    const [, abs] = await this.resolveReal(vaultId, relPath);
    await this.writeAtomic(abs, content, beforeRename);
  }

  /**
   * Removes tmp files of atomic writes left behind by a crash (".vs-<hex>.tmp", older than `maxAgeMs`). Hidden like
   * all dot entries, so tree and watcher never show them.
   */
  async sweepTmp(vaultId: string, maxAgeMs = 3_600_000): Promise<number> {
    let removed = 0;
    const walk = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [] as fsSync.Dirent[]);
      for (const e of entries) {
        const abs = path.join(dir, e.name);
        if (e.isDirectory() && e.name !== 'node_modules') await walk(abs);
        else if (e.isFile() && TMP_NAME.test(e.name)) {
          const st = await fs.stat(abs).catch(() => null);
          if (st && Date.now() - st.mtimeMs > maxAgeMs && (await fs.rm(abs, { force: true }).then(() => true, () => false))) removed++;
        }
      }
    };
    await walk(this.root(vaultId));
    return removed;
  }

  /** Writes an upload (Q-71f: atomic like writeText, also when it replaces an existing file). */
  async writeBuffer(vaultId: string, relPath: string, data: Buffer, overwrite = false) {
    const [, abs] = await this.resolveReal(vaultId, relPath);
    const taken = async () => {
      if (!overwrite && (await this.exists(abs))) throw conflict('Datei existiert bereits');
    };
    await taken();
    // Checked again right before the rename, which would replace a file created meanwhile.
    await this.writeAtomic(abs, data, taken);
  }

  async createFolder(vaultId: string, relPath: string) {
    const [, abs] = await this.resolveReal(vaultId, relPath);
    if (await this.exists(abs)) throw conflict('Ordner existiert bereits');
    await fs.mkdir(abs, { recursive: true });
  }

  async createFile(vaultId: string, relPath: string, content: string) {
    const [, abs] = this.resolve(vaultId, relPath);
    if (await this.exists(abs)) throw conflict('Datei existiert bereits');
    await this.writeText(vaultId, relPath, content);
  }

  async move(vaultId: string, from: string, to: string) {
    const [normFrom, absFrom] = await this.resolveReal(vaultId, from);
    // A target the file system takes for an existing entry under another name ("Strasse.md" for "Straße.md", S-63).
    const [normTo, absTo] = await this.resolveReal(vaultId, to).catch(async (e) => {
      if (e instanceof HttpError && e.status === 404 && (await this.exists(this.resolve(vaultId, to)[1]))) throw conflict('Der Name kollidiert auf diesem Dateisystem mit einem vorhandenen Eintrag');
      throw e;
    });
    if (normFrom === normTo) return;
    if (normTo.startsWith(normFrom + '/')) throw badRequest('Ordner kann nicht in sich selbst verschoben werden');
    if (!(await this.exists(absFrom))) throw notFound('Quelle nicht gefunden');
    // Case-only renames ("note.md" → "Note.md") are allowed on case-insensitive file systems, where the target
    // "exists" because it is the source itself. On case-sensitive ones (Linux) it may be another file.
    if (await this.exists(absTo)) {
      if (normFrom.toLowerCase() !== normTo.toLowerCase() || !(await this.sameEntry(absFrom, absTo))) throw conflict('Ziel existiert bereits');
    }
    await fs.mkdir(path.dirname(absTo), { recursive: true });
    // Case only ("SubX" → "subx"): via a temporary name – some case-insensitive mounts (Docker Desktop, SMB) keep the
    // old spelling on a direct rename, and the index then lost the folder's notes (Q1-06).
    let source = absFrom;
    if (normFrom.toLowerCase() === normTo.toLowerCase()) {
      source = path.join(path.dirname(absFrom), `.${path.basename(absFrom)}.case-${process.pid}-${Date.now()}`);
      await fs.rename(absFrom, source).catch((e) => {
        throw (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? notFound('Quelle nicht gefunden') : e;
      });
    }
    // Moved or deleted outside the server since the check above (Q-71a): 404, not 500.
    await fs.rename(source, absTo).catch(async (e) => {
      if (source !== absFrom) await fs.rename(source, absFrom).catch(() => {});
      throw (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? notFound('Quelle nicht gefunden') : e;
    });
    this.forgetListings(absFrom);
    this.forgetListings(path.dirname(absFrom), false);
    this.forgetListings(path.dirname(absTo), false);
  }

  /** Soft delete into the vault's ".trash" folder, like Obsidian's "Move to Obsidian trash". Returns the name in ".trash". */
  async trash(vaultId: string, relPath: string): Promise<string> {
    const [norm, abs] = await this.resolveReal(vaultId, relPath);
    if (!(await this.exists(abs))) throw notFound('Datei nicht gefunden');
    const trashDir = path.join(this.root(vaultId), '.trash');
    await fs.mkdir(trashDir, { recursive: true });
    const name = basename(norm);
    let target = path.join(trashDir, name);
    // Shortened where " 1" would make the name too long for the file system (Q-65).
    for (let i = 1; await this.exists(target); i++) target = path.join(trashDir, fitName(name, ` ${i}`));
    await fs.rename(abs, target).catch((e) => {
      throw (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? notFound('Datei nicht gefunden') : e;
    });
    this.forgetListings(abs);
    this.forgetListings(path.dirname(abs), false);
    return path.basename(target);
  }

  /** Permanent delete (vault setting "Gelöschte Dateien: endgültig löschen"). */
  async remove(vaultId: string, relPath: string) {
    const [, abs] = await this.resolveReal(vaultId, relPath);
    if (!(await this.exists(abs))) throw notFound('Datei nicht gefunden');
    await fs.rm(abs, { recursive: true, force: true });
    this.forgetListings(abs);
    this.forgetListings(path.dirname(abs), false);
  }

  /** True when both paths name the same directory entry (same inode on the same device). */
  private async sameEntry(a: string, b: string): Promise<boolean> {
    const [sa, sb] = await Promise.all([fs.lstat(a, { bigint: true }).catch(() => null), fs.lstat(b, { bigint: true }).catch(() => null)]);
    return !!sa && !!sb && sa.ino === sb.ino && sa.dev === sb.dev;
  }

  private async exists(abs: string): Promise<boolean> {
    try {
      await fs.lstat(abs);
      return true;
    } catch {
      return false;
    }
  }
}
