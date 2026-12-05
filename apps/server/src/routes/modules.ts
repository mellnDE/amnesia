import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  BUILTIN_MODULES,
  can,
  isIgnoredPath,
  isMarkdown,
  MODULE_FILE_TYPES,
  MODULE_HOST_CALLS,
  MODULE_LIMITS,
  moduleAdminPatchSchema,
  moduleInfo,
  moduleTrustedKeyCreateSchema,
  normalizeVaultPath,
  type Action,
  type ModuleAdminDTO,
  type ModuleHostMethod,
  type ModuleInfo,
  type ModuleInstallResult,
  type ModuleManifest,
  type ModuleTrustedKeyDTO,
  type UserDTO,
} from '@vault/shared';
import { parse, requireCan, requireUser, vaultAccessFor, type Services } from '../app.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../errors.js';
import { MODULE_SDK_JS } from '../module-sdk.js';
import { MODULE_SHIM_JS } from '../modules-shim.js';
import { courseVaultsOf } from './course.js';
import { recentFilesOf } from './widgets.js';

/**
 * Whether a user may see a built-in module – the one place that decides it (2.36 A1: the web app no longer guesses,
 * it asks `GET /modules`). Rights in `requires` (all of them); Ask AI only with a model connection; Lernen only with a
 * course the user can open. Installed modules: `ModuleService.visibleTo` (enabled, confirmed, access list).
 */
async function visible(s: Services, user: UserDTO, m: ModuleManifest): Promise<boolean> {
  if (!(m.requires ?? []).every((r) => can(user, r as Action))) return false;
  if (m.id === 'ai') return s.ai.available();
  if (m.id === 'learn') return (await courseVaultsOf(s, user.id, true)).length > 0;
  return true;
}

/**
 * The policy of a module page (2.36 B5): its own files only, no network, no forms, no frames, embedded by
 * the app only. Opaque origin through `sandbox allow-scripts` (no `allow-same-origin`): no cookies, no storage of the
 * app, `fetch` blocked by `connect-src 'none'`. Spike B0 (docs/plans/2026-11-30-2.36/befunde.md).
 */
export const MODULE_FRAME_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  'media-src data: blob:',
  "connect-src 'none'",
  // No `webrtc 'block'`: Chrome does not know it yet and logs an error on every load (checked 2.36); the shim and the
  // opaque origin of about:blank frames stand in for it (docs/security/MODULES.md).
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  // Any embedder: the native apps load the app from another origin (Sonnet B-02). The page has no cookies and its
  // files are public by token anyway.
  'frame-ancestors *',
  'sandbox allow-scripts',
].join('; ');

/** The policy of a module's SVG files: pictures only – no script, no network (security check V-03). */
export const MODULE_SVG_CSP = ["default-src 'none'", "style-src 'unsafe-inline'", "img-src 'self' data:", "font-src 'self' data:", 'frame-ancestors *', 'sandbox'].join('; ');

/** What a module may ship and how it is served (anything else: 404); one list with `npm run module:pack`. */
const MODULE_MIME: Readonly<Record<string, string>> = MODULE_FILE_TYPES;

const SHIM_PATH = '/api/v1/module-sdk/v1/shim.js';

/** How far the doctype is looked for (whitespace and comments before it); beyond that the shim goes first. */
const SHIM_SCAN = 64 * 1024;

/**
 * The shim first, right after the doctype (before any script of the module can run). Comments may stand before the
 * doctype (Sonnet B-08); they are skipped by the rules of the HTML tokenizer – `<!-->` and `<!--->` are whole comments,
 * `-->` or `--!>` ends one – in one linear pass: no backtracking (security check V-01, a regex took exponential time),
 * and a script between two comments is never taken for part of one (V-02). Anything else before a doctype, or no
 * doctype at all: the shim goes first (quirks mode is the price).
 */
export function withShim(html: string): string {
  const tag = `<script src="${SHIM_PATH}"></script>`;
  let i = html.charCodeAt(0) === 0xfeff ? 1 : 0;
  const end = Math.min(html.length, SHIM_SCAN);
  while (i < end) {
    const c = html.charCodeAt(i);
    // HTML whitespace: tab, LF, FF, CR, space.
    if (c === 9 || c === 10 || c === 12 || c === 13 || c === 32) {
      i++;
      continue;
    }
    if (html.startsWith('<!--', i)) {
      if (html.startsWith('<!-->', i)) {
        i += 5;
        continue;
      }
      if (html.startsWith('<!--->', i)) {
        i += 6;
        continue;
      }
      const a = html.indexOf('-->', i + 4);
      const b = html.indexOf('--!>', i + 4);
      if (a < 0 && b < 0) break;
      i = b >= 0 && (a < 0 || b < a) ? b + 4 : a + 3;
      continue;
    }
    if (html.slice(i, i + 9).toLowerCase() === '<!doctype') {
      const close = html.indexOf('>', i + 9);
      if (close < 0) break;
      return html.slice(0, close + 1) + tag + html.slice(close + 1);
    }
    break;
  }
  return tag + html;
}

/** Headers every module file carries: loadable from the frame's opaque origin (Spike B0), never sniffed. */
function crossOrigin(reply: FastifyReply) {
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Cross-Origin-Resource-Policy', 'cross-origin');
  reply.header('X-Content-Type-Options', 'nosniff');
  // DNS lookups are a way out that the CSP does not cover in every browser (a link rel=dns-prefetch the page adds).
  reply.header('X-DNS-Prefetch-Control', 'off');
}

const requireAdmin = (req: FastifyRequest): UserDTO => {
  const user = requireUser(req);
  if (!user.isAdmin) throw forbidden('Nur Administratoren dürfen Module installieren und freigeben');
  return user;
};

const moduleId = (id: string) => {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(id)) throw notFound('Modul nicht gefunden');
  return id;
};

type ModuleRunnerStatus = { configured: boolean; ok: boolean; node?: string; isolation?: string; error?: string };

type ModuleRunnerLike = {
  status(fresh?: boolean): Promise<ModuleRunnerStatus>;
  known(): boolean;
  invoke(opts: {
    moduleId: string;
    revision: string;
    entry: string;
    moduleDir: string;
    method: string;
    payload: unknown;
    userId: string;
    allowedHosts: string[];
    timeoutMs?: number;
  }): Promise<unknown>;
  evict(moduleId: string): Promise<void>;
};

const runnerOf = (s: Services): ModuleRunnerLike | undefined => (s as Services & { moduleRunner?: ModuleRunnerLike }).moduleRunner;

const HOST_60_METHODS = new Set(['notes.create', 'notes.write', 'notes.append', 'notes.delete', 'backend.call']);

/** 2.35 M1 / 2.36: the modules a user may see, the administration of installed ones, their host API and files. */
export async function moduleRoutes(api: FastifyInstance, s: Services) {
  const { modules, users } = s;

  api.get('/modules', async (req): Promise<{ apiVersion: number; modules: ModuleInfo[] }> => {
    const user = requireUser(req);
    const out: ModuleInfo[] = [];
    for (const m of BUILTIN_MODULES) if (await visible(s, user, m)) out.push(moduleInfo(m));
    out.push(...modules.visibleFor(user));
    return { apiVersion: 1, modules: out };
  });

  /* ---------------- administration (2.36 B4 / 2.37) ---------------- */

  api.get('/admin/modules', async (req): Promise<{ modules: ModuleAdminDTO[]; runner: ModuleRunnerStatus }> => {
    requireCan(req, 'admin.settings');
    const runner = runnerOf(s);
    return {
      modules: modules.list(),
      runner: runner ? await runner.status() : { configured: false, ok: false },
    };
  });

  api.get('/admin/modules/keys', async (req): Promise<{ keys: ModuleTrustedKeyDTO[] }> => {
    requireCan(req, 'admin.settings');
    return { keys: modules.listKeys() };
  });

  api.post('/admin/modules/keys', async (req): Promise<{ key: ModuleTrustedKeyDTO }> => {
    const me = requireAdmin(req);
    const input = parse(moduleTrustedKeyCreateSchema, req.body);
    const key = modules.addKey(input.name, input.publicKeyPem, me.id);
    users.audit(me.id, 'module.key.add', key.id, { name: key.name, fingerprint: key.fingerprint });
    return { key };
  });

  api.delete<{ Params: { keyId: string } }>('/admin/modules/keys/:keyId', async (req) => {
    const me = requireAdmin(req);
    const keyId = req.params.keyId;
    if (!keyId || keyId.length > 128) throw notFound('Schlüssel nicht gefunden');
    if (!modules.removeKey(keyId)) throw notFound('Schlüssel nicht gefunden');
    users.audit(me.id, 'module.key.remove', keyId);
    return { ok: true };
  });

  api.post(
    '/admin/modules',
    { bodyLimit: MODULE_LIMITS.uploadBytes, config: { rateLimit: { max: 20, timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest) => `module-install:${req.auth?.user.id ?? req.ip}` } } },
    async (req): Promise<ModuleInstallResult> => {
      const me = requireAdmin(req);
      if (!Buffer.isBuffer(req.body) || !req.body.length) throw badRequest('Erwarte das Modul als ZIP (application/octet-stream)');
      const res = await modules.install(req.body, me.id);
      const details = { version: res.module.version, added: res.added, removed: res.removed, netAdded: res.netAdded, netRemoved: res.netRemoved };
      if (res.update) users.audit(me.id, 'module.update', res.module.id, { ...details, from: res.update.from });
      else users.audit(me.id, 'module.install', res.module.id, details);
      return res;
    },
  );

  api.patch<{ Params: { id: string } }>('/admin/modules/:id', async (req): Promise<{ module: ModuleAdminDTO }> => {
    const me = requireAdmin(req);
    const input = parse(moduleAdminPatchSchema, req.body);
    const { module, changes } = await modules.patch(moduleId(req.params.id), input, me.id);
    for (const c of changes) {
      if (c === 'confirm') users.audit(me.id, 'module.grant', module.id, { granted: module.granted, netGranted: module.netGranted });
      else if (c === 'trust') users.audit(me.id, 'module.trust', module.id, { signedBy: module.signedBy, revision: module.revision });
      else if (c === 'untrust') users.audit(me.id, 'module.untrust', module.id);
      else if (c === 'access' || c === 'groups') users.audit(me.id, 'module.access', module.id, { access: module.access, groupIds: module.groupIds });
      else if (c === 'enable') users.audit(me.id, 'module.enable', module.id);
      else users.audit(me.id, 'module.disable', module.id);
    }
    return { module };
  });

  api.delete<{ Params: { id: string } }>('/admin/modules/:id', async (req) => {
    const me = requireAdmin(req);
    const id = moduleId(req.params.id);
    if (!(await modules.uninstall(id))) throw notFound('Modul nicht gefunden');
    users.audit(me.id, 'module.uninstall', id);
    return { ok: true };
  });

  /* ---------------- host API (2.36 B4 / 2.37): what a module may ask, with the user's rights and its grants ---------------- */

  const hostLimit = {
    rateLimit: {
      max: (req: FastifyRequest) => {
        const m = (req.params as { method?: string }).method ?? '';
        if (m === 'notify') return 10;
        if (HOST_60_METHODS.has(m)) return 60;
        return 240;
      },
      timeWindow: '1 minute',
      keyGenerator: (req: FastifyRequest) => {
        // Only known ids and methods make their own counter (Sonnet B-07).
        const p = req.params as { id?: string; method?: string };
        const id = /^[a-z][a-z0-9-]{0,39}$/.test(p.id ?? '') ? p.id : '-';
        const method = Object.hasOwn(MODULE_HOST_CALLS, p.method ?? '') ? p.method : '-';
        return `module-host:${req.auth?.user.id ?? req.ip}:${id}:${method}`;
      },
    },
  };

  api.post<{ Params: { id: string; method: string } }>('/modules/:id/host/:method', { config: hostLimit }, async (req) => {
    const user = requireUser(req);
    const id = moduleId(req.params.id);
    const found = modules.forCall(id, user);
    // Not installed, off, or not for this user: the same answer (nothing to learn about other modules). Its own code,
    // so the app asks for its list again only then – not on "note not found" (Sonnet C-04).
    if (!found) throw new HttpError(404, 'module_gone', 'Modul nicht gefunden');
    const method = req.params.method as ModuleHostMethod;
    if (!Object.hasOwn(MODULE_HOST_CALLS, method)) throw notFound('Unbekannte Methode');
    const call = MODULE_HOST_CALLS[method];
    if (!found.granted.has(call.permission)) throw new HttpError(403, 'module_permission', `Dem Modul fehlt das Recht „${call.permission}“`);
    const args = parse(call.args as never, req.body ?? {}) as Record<string, unknown>;
    const name = (JSON.parse(found.row.manifest) as ModuleManifest).name;
    return { result: await host(s, req, user, id, name, method, args) };
  });

  /* ---------------- files (2.36 B5): no session needed – the token of a switched-on module is the key ---------------- */

  api.get('/module-sdk/v1/shim.js', async (_req, reply) => {
    crossOrigin(reply);
    reply.header('Cache-Control', 'no-cache');
    return reply.type('text/javascript; charset=utf-8').send(MODULE_SHIM_JS);
  });

  /** 2.36 C5: the SDK for module pages (`<script src="/api/v1/module-sdk/v1.js">`). */
  api.get('/module-sdk/v1.js', async (_req, reply) => {
    crossOrigin(reply);
    reply.header('Cache-Control', 'no-cache');
    return reply.type('text/javascript; charset=utf-8').send(MODULE_SDK_JS);
  });

  api.get<{ Params: { id: string; token: string; '*': string } }>('/module-files/:id/:token/*', async (req, reply) => {
    const gone = () => reply.status(404).type('text/plain; charset=utf-8').send('Nicht gefunden');
    const f = await modules.file(req.params.id, req.params.token, req.params['*'] ?? '');
    if (!f) return gone();
    const mime = MODULE_MIME[path.extname(f.abs).toLowerCase()];
    if (!mime) return gone();
    crossOrigin(reply);
    const html = mime.startsWith('text/html');
    if (html) reply.header('Content-Security-Policy', MODULE_FRAME_CSP);
    // An SVG never runs script: the frame could navigate to it and have a page without the shim (V-03).
    else if (mime === 'image/svg+xml') reply.header('Content-Security-Policy', MODULE_SVG_CSP);
    if (html) {
      reply.header('Cache-Control', 'no-store');
      // Read whole on every load without a session: bounded (security check, memory per request).
      if ((await fsp.stat(f.abs)).size > MODULE_LIMITS.htmlBytes) return reply.status(413).type('text/plain; charset=utf-8').send('Die Seite ist zu groß');
      const text = await fsp.readFile(f.abs, 'utf8');
      return reply.type(mime).send(withShim(text));
    }
    // A new token per version: the files of one never change.
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    return reply.type(mime).send(fs.createReadStream(f.abs));
  });
}

/** Validates vault write access, path safety and password protection for module note mutations. */
function prepareNoteWrite(s: Services, req: FastifyRequest, user: UserDTO, args: Record<string, unknown>): { vaultId: string; p: string } {
  const vaultId = String(args.vaultId);
  vaultAccessFor(s, user, req.auth?.sessionId ?? null, vaultId, 'vault.write');
  const p = normalizeVaultPath(String(args.path));
  if (!p || !isMarkdown(p)) throw badRequest('Nur Notizen (Markdown) können bearbeitet werden');
  if (isIgnoredPath(p)) throw notFound('Notiz nicht gefunden');
  if (s.protections.lockChecker(vaultId, null, 'write')(p) || s.protections.lockChecker(vaultId, null, 'read')(p)) {
    throw forbidden('Geschützte Notizen dürfen von Modulen nicht geändert werden');
  }
  return { vaultId, p };
}

/** One host call, already checked against the module's grants; the user's own rights are checked here. */
async function host(s: Services, req: FastifyRequest, user: UserDTO, id: string, moduleName: string, method: ModuleHostMethod, args: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case 'vaults.list':
      return s.overview
        .decorate(user.id, s.vaults.listForUser(user.id))
        .filter((v) => !v.archived)
        .map((v) => ({ id: v.id, name: v.name, icon: v.icon, course: !!v.course }));
    case 'notes.recent':
      return recentFilesOf(s, user.id, 'opened', (args.limit as number | undefined) ?? 10).map((r) => ({ vaultId: r.vaultId, vaultName: r.vaultName, path: r.path, openedAt: r.openedAt, editedAt: r.editedAt }));
    case 'notes.read': {
      const vaultId = String(args.vaultId);
      vaultAccessFor(s, user, req.auth?.sessionId ?? null, vaultId, 'vault.read');
      const p = normalizeVaultPath(String(args.path));
      if (!p || !isMarkdown(p)) throw badRequest('Nur Notizen (Markdown) können gelesen werden');
      // Hidden parts (".trash", ".obsidian", ".vault" …) are no notes of the vault: not for modules (Sonnet B-01).
      if (isIgnoredPath(p)) throw notFound('Notiz nicht gefunden');
      // Password-protected notes never reach a module, even when unlocked in this session (like the AI context).
      if (s.protections.lockChecker(vaultId, null, 'read')(p)) throw forbidden('Geschützte Notizen gehen nicht an Module');
      const st = await s.fsx.stat(vaultId, p).catch(() => null);
      if (!st || st.type !== 'file') throw notFound('Notiz nicht gefunden');
      if ((st.size ?? 0) > MODULE_LIMITS.noteBytes) throw new HttpError(413, 'too_large', 'Die Notiz ist zu groß für ein Modul');
      const text = await s.workspace.readText(vaultId, p);
      if (text === null) throw notFound('Notiz nicht gefunden');
      return { vaultId, path: p, text };
    }
    case 'notes.create': {
      const { vaultId, p } = prepareNoteWrite(s, req, user, args);
      const text = String(args.text);
      if (Buffer.byteLength(text, 'utf8') > MODULE_LIMITS.noteBytes) throw new HttpError(413, 'too_large', 'Die Notiz ist zu groß für ein Modul');
      if (await s.fsx.stat(vaultId, p).catch(() => null)) throw conflict('Notiz existiert bereits');
      await s.workspace.createEntry(vaultId, p, 'file', text);
      s.users.audit(user.id, 'module.note.write', vaultId, { moduleId: id, path: p, op: 'create' });
      return { vaultId, path: p };
    }
    case 'notes.write': {
      const { vaultId, p } = prepareNoteWrite(s, req, user, args);
      const text = String(args.text);
      if (Buffer.byteLength(text, 'utf8') > MODULE_LIMITS.noteBytes) throw new HttpError(413, 'too_large', 'Die Notiz ist zu groß für ein Modul');
      const st = await s.fsx.stat(vaultId, p).catch(() => null);
      if (!st || st.type !== 'file') throw notFound('Notiz nicht gefunden');
      await s.workspace.setText(vaultId, p, text);
      s.users.audit(user.id, 'module.note.write', vaultId, { moduleId: id, path: p, op: 'write' });
      return { vaultId, path: p };
    }
    case 'notes.append': {
      const { vaultId, p } = prepareNoteWrite(s, req, user, args);
      const add = String(args.text);
      const st = await s.fsx.stat(vaultId, p).catch(() => null);
      if (!st || st.type !== 'file') throw notFound('Notiz nicht gefunden');
      const cur = await s.workspace.readText(vaultId, p);
      if (cur === null) throw notFound('Notiz nicht gefunden');
      const updated = cur + add;
      if (Buffer.byteLength(updated, 'utf8') > MODULE_LIMITS.noteBytes) throw new HttpError(413, 'too_large', 'Die Notiz ist zu groß für ein Modul');
      await s.workspace.setText(vaultId, p, updated);
      s.users.audit(user.id, 'module.note.write', vaultId, { moduleId: id, path: p, op: 'append' });
      return { vaultId, path: p };
    }
    case 'notes.delete': {
      const { vaultId, p } = prepareNoteWrite(s, req, user, args);
      const st = await s.fsx.stat(vaultId, p).catch(() => null);
      if (!st || st.type !== 'file') throw notFound('Notiz nicht gefunden');
      await s.workspace.deleteEntry(vaultId, p, `Modul: ${moduleName}`);
      s.users.audit(user.id, 'module.note.delete', vaultId, { moduleId: id, path: p });
      return { vaultId, path: p };
    }
    case 'learn.stats': {
      const ids = (await courseVaultsOf(s, user.id)).map((c) => c.vault.id);
      const st = s.courseLearn.stats(user.id, ids);
      return { xp: st.xp, today: st.today, level: st.level, streak: st.streak.days, due: st.due, items: st.items };
    }
    case 'notify': {
      const link = `#/m/${id}`;
      const since = new Date(Date.now() - 86_400_000).toISOString();
      const today = s.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND kind IN ('module', 'module:hidden') AND link = ? AND created_at >= ?", user.id, link, since)!.n;
      if (today >= MODULE_LIMITS.notifyPerDay) throw new HttpError(429, 'rate_limited', `Höchstens ${MODULE_LIMITS.notifyPerDay} Hinweise je Modul und Tag`);
      const n = s.notify.notify(user.id, 'module', {
        title: 'Modul „{module}“: {title}',
        body: args.body ? '{body}' : null,
        params: { module: moduleName, title: String(args.title), ...(args.body ? { body: String(args.body) } : {}) },
        link,
      });
      return { sent: !!n };
    }
    case 'storage.get':
      return { value: s.modules.storageGet(id, user.id, String(args.key)) };
    case 'storage.set':
      s.modules.storageSet(id, user.id, String(args.key), args.value);
      return { ok: true };
    case 'storage.remove':
      s.modules.storageRemove(id, user.id, String(args.key));
      return { ok: true };
    case 'storage.list':
      return { keys: s.modules.storageList(id, user.id) };
    case 'backend.call': {
      const info = s.modules.backendInfo(id, user);
      if (!info) throw badRequest('Dieses Modul hat kein Backend');
      const runner = runnerOf(s);
      if (!runner || !(await runner.status()).ok) {
        throw new HttpError(503, 'runner_unavailable', 'Der Container für Modul-Backends ist nicht verfügbar');
      }
      const opaqueUserId = createHash('sha256').update(`${id}:${user.id}`).digest('hex').slice(0, 24);
      return await runner.invoke({
        moduleId: id,
        revision: info.revision,
        entry: info.entry,
        moduleDir: info.moduleDir,
        method: String(args.method),
        payload: args.payload,
        userId: opaqueUserId,
        allowedHosts: info.allowedHosts,
      });
    }
  }
}
