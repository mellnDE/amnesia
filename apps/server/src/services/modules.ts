/**
 * 2.36 B: the module host – installed modules (ZIP from the admin), who sees them, their rights and their key-value
 * store. Modules in 2.36 have a frontend only: it runs in a sandboxed frame (opaque origin, no network, a host script
 * first) and reaches the server only through `POST /modules/:id/host/:method`, which checks the module's grants and the
 * user's own rights (routes/modules.ts). Plan: docs/plans/2026-11-30-2.36/plan.md, threat model docs/security/MODULES.md.
 *
 * Files: /data/modules/<id>/<file_token>/… (a new token per version; the old token is refused at once, its folder is
 * removed a little later or at the next start). Installs of one id run one after the other.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  MODULE_PERMISSIONS,
  moduleManifestProblems,
  can,
  MODULE_LIMITS,
  moduleManifestSchema,
  requestedPermissions,
  type Action,
  type ModuleAccess,
  type ModuleAdminDTO,
  type ModuleAdminPatch,
  type ModuleCommandInfo,
  type ModuleInfo,
  type ModuleInstallResult,
  type ModuleManifest,
  type ModulePermission,
  type ModuleTrustedKeyDTO,
  type ModuleWidgetInfo,
  type UserDTO,
} from '@vault/shared';
import { now, type Database, type Row } from '../db.js';
import { badRequest, conflict, HttpError, notFound } from '../errors.js';
import { extractArchive } from './archive.js';
import { validateEd25519PublicKey, verifyModuleDirectory, type VerifyModuleResult } from './module-signing.js';

/** A request that would exceed the module's store (413). */
const tooLarge = (msg: string) => new HttpError(413, 'too_large', msg);

export interface ModuleServiceDeps {
  db: Database;
  dataDir: string;
  bsdtarPath: string;
  groupIdsOf: (userId: string) => string[];
  /** Delay before an old version's folder goes (tests: 0). */
  oldVersionGraceMs?: number;
}

type ModuleRow = {
  id: string;
  install_uid: string;
  file_token: string;
  version: string;
  manifest: string;
  size: number;
  enabled: number;
  pending: number;
  access: ModuleAccess;
  installed_at: string;
  installed_by: string | null;
  updated_at: string;
  signed_by: string | null;
  trusted: number;
};

/** Lowercase file name without a leading dot: never served (Sonnet R1-06). */
const HIDDEN_FILE = (name: string) =>
  name.startsWith('.') ||
  name.toLowerCase() === 'module.json' ||
  name.toLowerCase() === 'module.sig' ||
  name.toLowerCase().endsWith('.map');

/** One upload: from its secret file token (new per upload), but not the token itself. */
const revisionOf = (r: { file_token: string }) => createHash('sha256').update(`revision:${r.file_token}`).digest('hex').slice(0, 16);

export class ModuleService {
  private locks = new Map<string, Promise<unknown>>();
  private timers = new Set<NodeJS.Timeout>();
  public onEvict?: (id: string) => void;

  constructor(private d: ModuleServiceDeps) {}

  get root() {
    return path.join(this.d.dataDir, 'modules');
  }

  /* ---------------- reading & trusted keys ---------------- */

  private row(id: string): ModuleRow | undefined {
    return this.d.db.get<ModuleRow>('SELECT * FROM modules WHERE id = ?', id);
  }

  private manifestOf(r: ModuleRow): ModuleManifest {
    return moduleManifestSchema.parse(JSON.parse(r.manifest));
  }

  private rawGrants(id: string): string[] {
    return this.d.db.all<{ permission: string }>('SELECT permission FROM module_grants WHERE module_id = ? ORDER BY permission', id).map((r) => r.permission);
  }

  private grants(id: string): ModulePermission[] {
    const known = new Set<string>(MODULE_PERMISSIONS);
    return this.rawGrants(id).filter((p): p is ModulePermission => known.has(p));
  }

  private netGrants(id: string): string[] {
    return this.rawGrants(id).filter((p) => p.startsWith('net:')).sort();
  }

  private keyRow(id: string): { publicKeyPem: string; name: string } | null {
    const r = this.d.db.get<{ name: string; public_key_pem: string }>('SELECT name, public_key_pem FROM module_trusted_keys WHERE id = ?', id);
    return r ? { name: r.name, publicKeyPem: r.public_key_pem } : null;
  }

  listKeys(): ModuleTrustedKeyDTO[] {
    return this.d.db
      .all<{ id: string; name: string; fingerprint: string; added_at: string; added_by: string | null }>(
        'SELECT id, name, fingerprint, added_at, added_by FROM module_trusted_keys ORDER BY added_at DESC, name ASC',
      )
      .map((r) => ({ id: r.id, name: r.name, fingerprint: r.fingerprint, addedAt: r.added_at, addedBy: r.added_by }));
  }

  addKey(name: string, publicKeyPem: string, adminId: string): ModuleTrustedKeyDTO {
    const { publicKeyPem: canonicalPem, fingerprint } = validateEd25519PublicKey(publicKeyPem);
    const existing = this.d.db.get<{ id: string }>('SELECT id FROM module_trusted_keys WHERE fingerprint = ?', fingerprint);
    if (existing) throw conflict('Dieser Schlüssel ist bereits hinterlegt');
    const id = fingerprint.slice(0, 16);
    const ts = now();
    this.d.db.run(
      'INSERT INTO module_trusted_keys (id, name, public_key_pem, fingerprint, added_at, added_by) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      name,
      canonicalPem,
      fingerprint,
      ts,
      adminId,
    );
    return { id, name, fingerprint, addedAt: ts, addedBy: adminId };
  }

  removeKey(id: string): boolean {
    const affected = this.d.db.all<{ id: string }>('SELECT id FROM modules WHERE signed_by = ?', id);
    let removed = false;
    this.d.db.transaction(() => {
      const res = this.d.db.run('DELETE FROM module_trusted_keys WHERE id = ?', id);
      if (!res.changes) return;
      removed = true;
      this.d.db.run('UPDATE modules SET trusted = 0, pending = 1, enabled = 0, updated_at = ? WHERE signed_by = ?', now(), id);
    });
    if (removed) {
      for (const m of affected) this.onEvict?.(m.id);
    }
    return removed;
  }

  private dto(r: ModuleRow): ModuleAdminDTO {
    const manifest = this.manifestOf(r);
    const req = requestedPermissions(manifest);
    const key = r.signed_by ? this.keyRow(r.signed_by) : null;
    return {
      id: r.id,
      version: r.version,
      name: manifest.name,
      icon: manifest.icon,
      manifest,
      size: r.size,
      enabled: !!r.enabled,
      pending: !!r.pending,
      access: r.access,
      groupIds: this.d.db.all<{ group_id: string }>('SELECT group_id FROM module_groups WHERE module_id = ? ORDER BY group_id', r.id).map((g) => g.group_id),
      granted: this.grants(r.id),
      requested: req.known,
      revision: revisionOf(r),
      installedAt: r.installed_at,
      installedBy: r.installed_by,
      updatedAt: r.updated_at,
      signedBy: r.signed_by ?? null,
      signatureKeyName: key?.name ?? null,
      signatureValid: !!(r.signed_by && key),
      trusted: !!r.trusted,
      trustedRequested: !!manifest.trusted,
      hasBackend: !!manifest.backend,
      netGranted: this.netGrants(r.id),
      netRequested: req.net,
    };
  }

  list(): ModuleAdminDTO[] {
    return this.d.db.all<ModuleRow>('SELECT * FROM modules ORDER BY id').map((r) => this.dto(r));
  }

  get(id: string): ModuleAdminDTO | null {
    const r = this.row(id);
    return r ? this.dto(r) : null;
  }

  /** Switched on, rights confirmed, and the user is in its audience. */
  visibleTo(r: ModuleRow, user: UserDTO): boolean {
    if (!r.enabled || r.pending) return false;
    // Rights the manifest names (`requires`) count for installed modules too.
    if (!(this.manifestOf(r).requires ?? []).every((a) => can(user, a as Action))) return false;
    if (r.access === 'all') return true;
    if (r.access !== 'groups') return false;
    const mine = new Set(this.d.groupIdsOf(user.id));
    return this.d.db.all<{ group_id: string }>('SELECT group_id FROM module_groups WHERE module_id = ?', r.id).some((g) => mine.has(g.group_id));
  }

  /** The installed modules a user sees, as `GET /modules` lists them (with the address of their page). */
  visibleFor(user: UserDTO): ModuleInfo[] {
    return this.d.db
      .all<ModuleRow>('SELECT * FROM modules WHERE enabled = 1 AND pending = 0 ORDER BY id')
      .filter((r) => this.visibleTo(r, user))
      .map((r) => {
        const m = this.manifestOf(r);
        const widgets: ModuleWidgetInfo[] | undefined = m.widgets?.length
          ? m.widgets.map((w) => {
              const minHeight = w.minHeight ?? 120;
              const maxHeight = w.maxHeight ?? 800;
              const defaultHeight = w.defaultHeight ?? Math.min(maxHeight, Math.max(minHeight, 240));
              return {
                id: w.id,
                title: w.title,
                ...(w.i18n ? { i18n: w.i18n } : {}),
                entry: `module-files/${r.id}/${r.file_token}/${w.entry}`,
                defaultHeight,
                minHeight,
                maxHeight,
              };
            })
          : undefined;
        const commands: ModuleCommandInfo[] | undefined = m.commands?.length
          ? m.commands.map((c) => ({
              id: c.id,
              title: c.title,
              ...(c.i18n ? { i18n: c.i18n } : {}),
              ...(c.icon ? { icon: c.icon } : {}),
              action: c.action,
              scope: c.scope ?? 'global',
            }))
          : undefined;
        return {
          id: m.id,
          version: m.version,
          name: m.name,
          icon: m.icon,
          builtin: false,
          order: m.nav?.order ?? null,
          ...(m.i18n ? { i18n: m.i18n } : {}),
          entry: `module-files/${r.id}/${r.file_token}/${m.frontend}`,
          ...(widgets ? { widgets } : {}),
          ...(commands ? { commands } : {}),
          hasBackend: !!m.backend,
          trusted: !!r.trusted,
        };
      });
  }

  /** For a host call: the module if the user sees it, with what it was granted. */
  forCall(id: string, user: UserDTO): { row: ModuleRow; granted: Set<string> } | null {
    const r = this.row(id);
    if (!r || !this.visibleTo(r, user)) return null;
    return { row: r, granted: new Set([...this.rawGrants(id), 'storage']) };
  }

  /** Resolves backend runtime metadata for a visible module with a backend entry. */
  backendInfo(id: string, user: UserDTO): { row: ModuleRow; revision: string; entry: string; moduleDir: string; allowedHosts: string[] } | null {
    const r = this.row(id);
    if (!r || !this.visibleTo(r, user)) return null;
    const m = this.manifestOf(r);
    if (!m.backend) return null;
    const entry = this.safeRelative(m.backend);
    if (!entry) return null;
    return {
      row: r,
      revision: revisionOf(r),
      entry,
      moduleDir: path.join(this.root, r.id, r.file_token),
      allowedHosts: this.netGrants(id).map((p) => p.slice(4)),
    };
  }

  /* ---------------- install / update ---------------- */

  /** One install per id at a time (Sonnet R3-03). */
  private async locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const before = this.locks.get(id) ?? Promise.resolve();
    const run = before.then(fn, fn);
    const settled = run.catch(() => undefined);
    this.locks.set(id, settled);
    try {
      return await run;
    } finally {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    }
  }

  /** Installs or updates a module from a ZIP. Off and visible to nobody until the admin confirms its rights. */
  async install(zip: Buffer, adminId: string): Promise<ModuleInstallResult> {
    // Only ZIP (local file header). extractArchive alone would take 7z and RAR too (Sonnet R3-02).
    if (zip.length < 4 || zip.readUInt32LE(0) !== 0x04034b50) throw badRequest('Erwarte ein ZIP-Archiv');
    if (zip.length > MODULE_LIMITS.uploadBytes) throw tooLarge('Das Modul ist zu groß (höchstens 20 MB)');
    const tmp = path.join(this.root, '.tmp', randomUUID());
    const archive = `${tmp}.zip`;
    await fs.mkdir(path.dirname(tmp), { recursive: true });
    await fs.writeFile(archive, zip);
    try {
      const out = path.join(tmp, 'x');
      const res = await extractArchive(archive, out, { bsdtarPath: this.d.bsdtarPath, maxBytes: MODULE_LIMITS.extractedBytes, maxFiles: MODULE_LIMITS.files, timeoutMs: MODULE_LIMITS.extractMs });
      // Nothing may be left out silently: a module would be incomplete (links, odd or clashing names).
      if (res.skippedNamed > 0) throw badRequest(`Das Archiv enthält Einträge, die nicht übernommen werden können: ${res.skippedEntries.map((e) => e.path).slice(0, 5).join(', ')}`);
      const dir = await this.moduleRoot(out);
      const manifest = await this.readManifest(dir);
      const sig = await verifyModuleDirectory(dir, (keyId) => this.keyRow(keyId));
      if (manifest.trusted === true && !sig.valid) {
        throw badRequest(sig.error ?? 'Vertrauenswürdige Module benötigen eine gültige ed25519-Signatur eines hinterlegten Schlüssels');
      }
      const size = res.bytes;
      return await this.locked(manifest.id, () => this.place(manifest, dir, size, adminId, sig));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
      await fs.rm(archive, { force: true });
    }
  }

  /** `module.json` at the top, or in the one folder an archive tool wrapped around everything. */
  private async moduleRoot(dir: string): Promise<string> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    if (entries.some((e) => e.isFile() && e.name === 'module.json')) return dir;
    if (entries.length === 1 && entries[0].isDirectory()) {
      const inner = path.join(dir, entries[0].name);
      if ((await fs.readdir(inner)).includes('module.json')) return inner;
    }
    throw badRequest('module.json fehlt im Archiv');
  }

  private async readManifest(dir: string): Promise<ModuleManifest> {
    const file = path.join(dir, 'module.json');
    const st = await fs.stat(file);
    if (st.size > MODULE_LIMITS.manifestBytes) throw badRequest('module.json ist zu groß');
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      throw badRequest('module.json ist kein gültiges JSON');
    }
    const r = moduleManifestSchema.safeParse(raw);
    if (!r.success) throw badRequest(`module.json passt nicht zum Schema: ${r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; ')}`);
    const m = r.data;
    const problems = moduleManifestProblems(m);
    // `!m.frontend` is covered by the problems already; it stays for the type of `m.frontend` below.
    if (problems.length || !m.frontend) throw badRequest(problems[0] ?? '„frontend“ fehlt');
    const entry = this.safeRelative(m.frontend);
    if (!entry || !/\.html?$/i.test(entry)) throw badRequest('„frontend“ muss eine HTML-Datei im Modul sein');
    const st2 = await fs.lstat(path.join(dir, entry)).catch(() => null);
    if (!st2?.isFile()) throw badRequest(`Die Einstiegsdatei „${entry}“ fehlt`);
    let backendEntry: string | undefined;
    if (m.backend !== undefined) {
      const b = this.safeRelative(m.backend);
      if (!b || !/\.m?js$/i.test(b)) throw badRequest('„backend“ muss eine .js- oder .mjs-Datei im Modul sein');
      const stb = await fs.lstat(path.join(dir, b)).catch(() => null);
      if (!stb?.isFile()) throw badRequest(`Die Backend-Datei „${b}“ fehlt`);
      backendEntry = b;
    }
    for (const w of m.widgets ?? []) {
      const we = this.safeRelative(w.entry);
      if (!we || !/\.html?$/i.test(we)) throw badRequest(`Widget „${w.id}“: entry muss eine HTML-Datei im Modul sein`);
      const stw = await fs.lstat(path.join(dir, we)).catch(() => null);
      if (!stw?.isFile()) throw badRequest(`Die Widget-Datei „${we}“ fehlt`);
    }
    return { ...m, frontend: entry, ...(backendEntry !== undefined ? { backend: backendEntry } : {}) };
  }

  /** A relative path inside the module: no "..", no absolute path, no hidden parts. Null when not allowed. */
  safeRelative(p: string): string | null {
    // Already decoded (manifest text, or the route's wildcard, which Fastify decodes): never decoded a second time.
    if (p.includes('\\') || p.includes('\0')) return null;
    const parts = p.split('/').filter((x) => x !== '');
    if (!parts.length || parts.some((x) => x === '.' || x === '..' || HIDDEN_FILE(x))) return null;
    return parts.join('/');
  }

  private async place(manifest: ModuleManifest, dir: string, size: number, adminId: string, sig: VerifyModuleResult): Promise<ModuleInstallResult> {
    const old = this.row(manifest.id);
    const token = randomBytes(16).toString('hex');
    const dest = path.join(this.root, manifest.id, token);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(dir, dest);
    const req = requestedPermissions(manifest);
    const requested = req.known;
    const requestedNet = req.net;
    const ts = now();
    let added: ModulePermission[] = requested.filter((p) => p !== 'storage');
    let removed: ModulePermission[] = [];
    let netAdded: string[] = [...requestedNet];
    let netRemoved: string[] = [];
    const newSignedBy = sig.valid && sig.keyId ? sig.keyId : null;
    try {
      this.d.db.transaction(() => {
        if (!old) {
          this.d.db.run(
            "INSERT INTO modules (id, install_uid, file_token, version, manifest, size, enabled, pending, access, installed_at, installed_by, updated_at, signed_by, trusted) VALUES (?, ?, ?, ?, ?, ?, 0, 1, 'none', ?, ?, ?, ?, 0)",
            manifest.id,
            randomUUID(),
            token,
            manifest.version,
            JSON.stringify(manifest),
            size,
            ts,
            adminId,
            ts,
            newSignedBy,
          );
          return;
        }
        const granted = this.grants(manifest.id);
        const grantedNet = this.netGrants(manifest.id);
        added = requested.filter((p) => !granted.includes(p) && p !== 'storage');
        removed = granted.filter((p) => !requested.includes(p));
        netAdded = requestedNet.filter((p) => !grantedNet.includes(p));
        netRemoved = grantedNet.filter((p) => !requestedNet.includes(p));
        // Fewer or the same rights: the grants stay (minus the dropped ones). More: off until confirmed.
        for (const p of [...removed, ...netRemoved]) {
          this.d.db.run('DELETE FROM module_grants WHERE module_id = ? AND permission = ?', manifest.id, p);
        }
        const hadTrust = !!old.trusted;
        const keepTrust = hadTrust && !!manifest.trusted && !!newSignedBy && newSignedBy === old.signed_by ? 1 : 0;
        const trustBroken = hadTrust && !keepTrust;
        const needsPending = old.pending || added.length > 0 || netAdded.length > 0 || trustBroken ? 1 : 0;
        this.d.db.run(
          'UPDATE modules SET file_token = ?, version = ?, manifest = ?, size = ?, signed_by = ?, trusted = ?, pending = ?, enabled = CASE WHEN ? THEN 0 ELSE enabled END, updated_at = ? WHERE id = ?',
          token,
          manifest.version,
          JSON.stringify(manifest),
          size,
          newSignedBy,
          keepTrust,
          needsPending,
          needsPending,
          ts,
          manifest.id,
        );
      });
    } catch (e) {
      await fs.rm(dest, { recursive: true, force: true });
      throw e;
    }
    if (old) {
      this.onEvict?.(manifest.id);
      this.removeLater(path.join(this.root, manifest.id, old.file_token));
    }
    return {
      module: this.get(manifest.id)!,
      update: old ? { from: old.version, downgrade: compareVersions(manifest.version, old.version) < 0 } : null,
      added,
      removed,
      netAdded,
      netRemoved,
    };
  }

  /**
   * The old version's folder goes a little later (or at the next start), so reads already streaming can finish. Its
   * files are no longer served (the token changed): an open frame of the old version is reloaded by the app (Sonnet B-04).
   */
  private removeLater(dir: string) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      void fs.rm(dir, { recursive: true, force: true });
    }, this.d.oldVersionGraceMs ?? 60_000);
    t.unref?.();
    this.timers.add(t);
  }

  /** At start: temp folders and folders of versions no longer installed go (Sonnet R3-03). */
  async cleanup() {
    await fs.rm(path.join(this.root, '.tmp'), { recursive: true, force: true });
    const ids = await fs.readdir(this.root, { withFileTypes: true }).catch(() => []);
    for (const e of ids) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const r = this.row(e.name);
      const dir = path.join(this.root, e.name);
      if (!r) {
        await fs.rm(dir, { recursive: true, force: true });
        continue;
      }
      for (const v of await fs.readdir(dir)) if (v !== r.file_token) await fs.rm(path.join(dir, v), { recursive: true, force: true });
    }
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /* ---------------- administration ---------------- */

  async patch(id: string, input: ModuleAdminPatch, adminId: string): Promise<{ module: ModuleAdminDTO; changes: string[] }> {
    const r = this.row(id);
    if (!r) throw notFound('Modul nicht gefunden');
    if (input.trusted === true) {
      if (!input.confirmTrust) throw badRequest('Zum Setzen von „trusted“ ist confirmTrust erforderlich');
      if (input.revision !== revisionOf(r)) throw new HttpError(409, 'module_changed', 'Das Modul wurde inzwischen aktualisiert – bitte die Rechte erneut prüfen');
      if (!r.signed_by || !this.keyRow(r.signed_by)) {
        throw badRequest('Vertrauenswürdige Module benötigen eine gültige ed25519-Signatur eines hinterlegten Schlüssels');
      }
      const sig = await verifyModuleDirectory(path.join(this.root, id, r.file_token), (kid) => this.keyRow(kid));
      if (!sig.valid || sig.keyId !== r.signed_by) {
        throw badRequest(sig.error ?? 'Die ed25519-Signatur des Moduls ist ungültig');
      }
    }
    const changes: string[] = [];
    this.d.db.transaction(() => {
      if (input.confirm) {
        if (input.revision !== revisionOf(r)) throw new HttpError(409, 'module_changed', 'Das Modul wurde inzwischen aktualisiert – bitte die Rechte erneut prüfen');
        const manifest = this.manifestOf(r);
        const req = requestedPermissions(manifest);
        const existing = new Set(this.rawGrants(id));
        const needsWriteConfirm = req.known.some((p) => (p === 'notes:write' || p === 'notes:delete') && !existing.has(p));
        if (needsWriteConfirm && !input.confirmWrite) {
          throw badRequest('Schreib- oder Löschrechte für Notizen müssen ausdrücklich bestätigt werden (confirmWrite)');
        }
        const ts = now();
        for (const p of [...req.known.filter((k) => k !== 'storage'), ...req.net]) {
          this.d.db.run('INSERT OR IGNORE INTO module_grants (module_id, permission, granted_at, granted_by) VALUES (?, ?, ?, ?)', id, p, ts, adminId);
        }
        this.d.db.run('UPDATE modules SET pending = 0 WHERE id = ?', id);
        changes.push('confirm');
      }
      if (input.trusted === true) {
        this.d.db.run('UPDATE modules SET trusted = 1 WHERE id = ?', id);
        changes.push('trust');
      } else if (input.trusted === false) {
        this.d.db.run('UPDATE modules SET trusted = 0 WHERE id = ?', id);
        changes.push('untrust');
      }
      if (input.groupIds) {
        const known = new Set(this.d.db.all<{ id: string }>('SELECT id FROM groups').map((g) => g.id));
        const bad = input.groupIds.filter((g) => !known.has(g));
        if (bad.length) throw badRequest('Unbekannte Gruppe');
        this.d.db.run('DELETE FROM module_groups WHERE module_id = ?', id);
        for (const g of new Set(input.groupIds)) this.d.db.run('INSERT INTO module_groups (module_id, group_id) VALUES (?, ?)', id, g);
        changes.push('groups');
      }
      if (input.access) {
        this.d.db.run('UPDATE modules SET access = ? WHERE id = ?', input.access, id);
        changes.push('access');
      }
      if (input.enabled !== undefined) {
        const pending = this.row(id)!.pending;
        if (input.enabled && pending) throw badRequest('Erst die Rechte des Moduls bestätigen');
        this.d.db.run('UPDATE modules SET enabled = ? WHERE id = ?', input.enabled ? 1 : 0, id);
        changes.push(input.enabled ? 'enable' : 'disable');
      }
      this.d.db.run('UPDATE modules SET updated_at = ? WHERE id = ?', now(), id);
    });
    if (input.enabled === false || input.trusted === false) this.onEvict?.(id);
    return { module: this.get(id)!, changes };
  }

  /** Removes the module, its files and all its stored data. */
  async uninstall(id: string): Promise<boolean> {
    return this.locked(id, async () => {
      const r = this.row(id);
      if (!r) return false;
      this.onEvict?.(id);
      this.d.db.run('DELETE FROM modules WHERE id = ?', id);
      await fs.rm(path.join(this.root, id), { recursive: true, force: true });
      return true;
    });
  }

  /* ---------------- files ---------------- */

  /** The file behind `module-files/<id>/<token>/<rel>`: only of a switched-on module with that token. */
  async file(id: string, token: string, rel: string): Promise<{ abs: string; entry: boolean } | null> {
    const r = this.row(id);
    if (!r || !r.enabled || r.pending || r.file_token !== token || !/^[0-9a-f]{32}$/.test(token)) return null;
    const safe = this.safeRelative(rel);
    if (!safe) return null;
    const manifest = this.manifestOf(r);
    if (manifest.backend) {
      const backendSafe = this.safeRelative(manifest.backend);
      if (backendSafe) {
        const safeLower = safe.toLowerCase();
        const backendLower = backendSafe.toLowerCase();
        if (safeLower === backendLower) return null;
        const slash = backendLower.lastIndexOf('/');
        if (slash > 0) {
          const backendDir = backendLower.slice(0, slash);
          if (safeLower === backendDir || safeLower.startsWith(backendDir + '/')) return null;
        }
      }
    }
    const base = path.join(this.root, id, token);
    const abs = path.join(base, safe);
    if (!abs.startsWith(base + path.sep)) return null;
    const st = await fs.lstat(abs).catch(() => null);
    if (!st?.isFile()) return null;
    return { abs, entry: safe === manifest.frontend };
  }

  /* ---------------- key-value store ---------------- */

  storageGet(id: string, userId: string, key: string): unknown {
    const r = this.d.db.get<{ value: string }>('SELECT value FROM module_storage WHERE module_id = ? AND user_id = ? AND key = ?', id, userId, key);
    return r ? JSON.parse(r.value) : null;
  }

  storageList(id: string, userId: string): string[] {
    return this.d.db.all<{ key: string }>('SELECT key FROM module_storage WHERE module_id = ? AND user_id = ? ORDER BY key LIMIT ?', id, userId, MODULE_LIMITS.storageKeys).map((r) => r.key);
  }

  storageRemove(id: string, userId: string, key: string) {
    this.d.db.run('DELETE FROM module_storage WHERE module_id = ? AND user_id = ? AND key = ?', id, userId, key);
  }

  /** Writes a JSON value; the size check and the write are one transaction (Sonnet R2-01). */
  storageSet(id: string, userId: string, key: string, value: unknown) {
    const json = JSON.stringify(value ?? null);
    const bytes = Buffer.byteLength(json);
    if (bytes > MODULE_LIMITS.valueBytes) throw tooLarge('Der Wert ist zu groß (höchstens 256 KB)');
    this.d.db.transaction(() => {
      const used = this.d.db.get<Row>('SELECT COALESCE(SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) AS n FROM module_storage WHERE module_id = ? AND user_id = ? AND key != ?', id, userId, key)!.n as number;
      if (used + bytes + Buffer.byteLength(key) > MODULE_LIMITS.storagePerUser) throw tooLarge('Der Speicher des Moduls ist voll (1 MB je Nutzer)');
      const keys = this.d.db.get<Row>('SELECT COUNT(*) AS n FROM module_storage WHERE module_id = ? AND user_id = ? AND key != ?', id, userId, key)!.n as number;
      if (keys >= MODULE_LIMITS.storageKeys) throw tooLarge(`Der Speicher des Moduls ist voll (höchstens ${MODULE_LIMITS.storageKeys} Schlüssel je Nutzer)`);
      this.d.db.run('INSERT INTO module_storage (module_id, user_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (module_id, user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at', id, userId, key, json, now());
    });
  }
}

/** SemVer-ish order of two versions (numbers part by part; a pre-release after "-" counts lower). */
export function compareVersions(a: string, b: string): number {
  const [ma, pa] = a.split('-', 2);
  const [mb, pb] = b.split('-', 2);
  const na = ma.split('.').map((x) => Number(x) || 0);
  const nb = mb.split('.').map((x) => Number(x) || 0);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) if ((na[i] ?? 0) !== (nb[i] ?? 0)) return (na[i] ?? 0) - (nb[i] ?? 0);
  if (pa === pb) return 0;
  if (pa === undefined) return 1;
  if (pb === undefined) return -1;
  return pa < pb ? -1 : 1;
}
