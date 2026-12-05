import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  API_VERSION,
  CAPABILITIES,
  PROFILE_EXPORT_MAX_BYTES,
  buildProfileExport,
  changePasswordSchema,
  loginSchema,
  parseProfileJson,
  prepareProfileImport,
  setupSchema,
  userSettingsPatchSchema,
  type AuthResult,
  type ProfileModuleKey,
  type ServerInfo,
  type ServerSettings,
} from '@vault/shared';
import { VERSION, parse, requireUser, setSessionCookie, userRateKey, type Services } from '../app.js';
import { HttpError, badRequest, notFound } from '../errors.js';
import { SESSION_COOKIE } from '../services/workspace.js';
import { effectiveAccess } from '../services/group-access.js';
import { loginFailuresOf, triedName } from '../services/audit-log.js';

const pick = ({ serverName, showNameOnLogin, showNameInHeader, invitesEnabled, defaultAccent, galaxyView, galaxyShape, galaxyLowPerf, defaultAppTheme, linkPreviews }: ServerSettings) => ({ serverName, showNameOnLogin, showNameInHeader, invitesEnabled, accent: defaultAccent, galaxyView, galaxyShape, galaxyLowPerf, defaultAppTheme, linkPreviews });

/** Creates a session and sets the session cookie (login, setup, invite registration). */
export function startSession(s: Services, req: FastifyRequest, reply: FastifyReply, userId: string, device?: string): AuthResult {
  const ua = String(req.headers['user-agent'] ?? '');
  const session = s.users.createSession(userId, device || describeAgent(ua));
  setSessionCookie(s, req, reply, session.token, session.expiresAt);
  return { user: s.users.get(userId)!, token: session.token, expiresAt: session.expiresAt };
}

/**
 * Failed attempts per key in a sliding window, counted before the slow check (parallel requests cannot pass the
 * limit together) and taken back on success. In memory: it only has to slow down floods (A1-02).
 */
export class FailureWindow {
  private hits = new Map<string, number[]>();
  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  /** Throws 429 when the key is over its budget; else counts one attempt and returns a function that takes it back. */
  take(key: string): () => void {
    const cutoff = Date.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      throw new HttpError(429, 'rate_limited', 'Zu viele fehlgeschlagene Anmeldungen von dieser Adresse. Bitte in einigen Minuten erneut versuchen.');
    }
    const stamp = Date.now();
    list.push(stamp);
    if (!this.hits.has(key) && this.hits.size > 20_000) this.prune(cutoff);
    this.hits.set(key, list);
    return () => {
      const cur = this.hits.get(key);
      const i = cur?.indexOf(stamp) ?? -1;
      if (cur && i >= 0) cur.splice(i, 1);
    };
  }

  private prune(cutoff: number) {
    for (const [k, v] of this.hits) if (!v.some((t) => t > cutoff)) this.hits.delete(k);
    if (this.hits.size > 20_000) this.hits.clear();
  }
}

export async function authRoutes(api: FastifyInstance, s: Services) {
  const { users } = s;
  // Failed logins per IP across all user names (A1-02): invented names cost an argon2 run each, too.
  const ipFailures = new FailureWindow(s.config.loginIpFailureLimit, 5 * 60_000);
  const failures = loginFailuresOf(users);
  // What waits for the end of its minute is written at shutdown.
  api.addHook('onClose', async () => failures.close());

  api.get('/info', async (): Promise<ServerInfo> => ({
    product: 'vault-server',
    version: VERSION,
    apiVersion: API_VERSION,
    ...pick(users.getSettings()),
    setupRequired: users.count() === 0,
    iconVersion: users.iconVersion(),
    mapTileUrl: s.config.mapTileUrl,
    weatherEnabled: s.config.weather.enabled,
    aiEnabled: s.ai.available(),
  }));

  api.post('/setup', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const input = parse(setupSchema, req.body);
    // Checked again together with the insert, after the slow hash (A1-08: two setups at once → one admin, 409).
    const user = await users.create(
      {
        ...input,
        isAdmin: true,
        capabilities: [...CAPABILITIES],
      },
      { onlyIfEmpty: true },
    );
    users.audit(user.id, 'setup');
    return startSession(s, req, reply, user.id);
  });

  api.post(
    '/auth/login',
    {
      config: {
        rateLimit: {
          max: s.config.loginRateLimit,
          timeWindow: '5 minutes',
          // Same normalization as the lookup (trimmed, case-insensitive): " Admin" must not get a fresh budget.
          keyGenerator: (req: FastifyRequest) => `${req.ip}:${String((req.body as any)?.username ?? '').trim().toLowerCase()}`,
        },
      },
    },
    async (req, reply) => {
      const input = parse(loginSchema, req.body);
      const release = ipFailures.take(req.ip);
      let user;
      try {
        user = await users.verifyPassword(input.username, input.password);
      } catch (e) {
        // Refused by the busy gate (429): no wrong answer from this address.
        if (e instanceof HttpError && e.status === 429) release();
        // 2.25 (E7): failed sign-ins in the audit log, summed up per address and minute; the name only, never the password.
        else if (e instanceof HttpError && e.status === 401) failures.record(req.ip, triedName(input.username));
        throw e;
      }
      release();
      users.audit(user.id, 'login', undefined, { ip: req.ip });
      return startSession(s, req, reply, user.id, input.device);
    },
  );

  api.post('/auth/logout', async (req, reply) => {
    if (req.auth) {
      users.deleteSession(req.auth.sessionId);
      s.workspace.endSession(req.auth.sessionId);
      s.live.endSession(req.auth.sessionId);
      s.ai.events.endSession(req.auth.sessionId);
      s.notify.events.endSession(req.auth.sessionId);
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  api.get('/auth/me', async (req) => {
    const user = requireUser(req);
    // 2.25.1 (P2-a): the optional Ask AI settings pages, known before the AI config is loaded.
    return { user, aiSettingsPages: s.ai.settingsPageCount(user) };
  });

  /** Own rights with their origin (2.25: account dialog, read only). */
  api.get('/auth/me/access', async (req) => {
    const user = requireUser(req);
    return { access: effectiveAccess(s.db, user, s.ai.settings().files.libraryMaxMb ?? 0, users.getSettings().defaultGroupId) };
  });

  /** Personal interface settings (all devices). */
  api.get('/auth/me/settings', async (req) => {
    const user = requireUser(req);
    return { settings: users.userSettings(user.id), ownTheme: users.ownThemeFlags(user.id) };
  });

  api.patch(
    '/auth/me/settings',
    {
      bodyLimit: 1024 * 1024,
      config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: userRateKey('settings') } },
    },
    async (req) => {
      const user = requireUser(req);
      return { settings: users.updateUserSettings(user.id, parse(userSettingsPatchSchema, req.body)), ownTheme: users.ownThemeFlags(user.id) };
    },
  );

  /** Versioned profile export (`vault-profile.v1.json`) – strictly allowlisted, never secrets or PII by default. */
  api.get<{ Querystring: { modules?: string; personal?: string; custom?: string } }>(
    '/auth/me/settings/export',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: userRateKey('settings-export') } } },
    async (req, reply) => {
      const user = requireUser(req);
      const settings = users.userSettings(user.id);
      const allowedMods: ProfileModuleKey[] = ['design', 'spaces', 'editor', 'hotkeys', 'wordStats', 'locale'];
      const modules = req.query.modules
        ? req.query.modules
            .split(',')
            .map((x) => x.trim())
            .filter((x): x is ProfileModuleKey => (allowedMods as string[]).includes(x))
        : undefined;
      const accessibleVaults = s.overview.decorate(user.id, s.vaults.listForUser(user.id)).filter((v) => !v.archived);
      const ov = s.overview.overview(user.id, req.auth!.sessionId);
      const profile = buildProfileExport(settings, {
        modules: modules?.length ? modules : undefined,
        includePersonalDates: req.query.personal === '1',
        includeCustomWidgets: req.query.custom === '1',
        appVersion: VERSION,
        sourceServerName: users.getSettings().serverName,
        ownTheme: users.ownThemeFlags(user.id),
        refs: {
          vaults: Object.fromEntries(accessibleVaults.map((v) => [v.id, { name: v.name, ...(s.workspace.config.isCourse(v.id) ? { course: true } : {}) }])),
          vaultGroups: Object.fromEntries(ov.groups.map((g) => [g.id, { name: g.name }])),
        },
      });
      reply.header('Cache-Control', 'no-store');
      reply.header('Content-Disposition', 'attachment; filename="vault-profile.v1.json"');
      return { profile };
    },
  );

  /** Hardened profile import: strict schema, max 256 KB, CSS sanitization, custom-widget gate & IDOR filtering. */
  api.post(
    '/auth/me/settings/import',
    {
      bodyLimit: PROFILE_EXPORT_MAX_BYTES,
      config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: userRateKey('settings-import') } },
    },
    async (req) => {
      const user = requireUser(req);
      const body = req.body as Record<string, unknown> | null;
      if (!body || typeof body !== 'object' || !body.profile) throw badRequest('Profil fehlt');
      let profile;
      try {
        profile = parseProfileJson(body.profile);
      } catch (e) {
        throw badRequest(e instanceof Error ? `Ungültiges Profil: ${e.message}` : 'Ungültiges Profil');
      }
      const mode = body.mode === 'replace' ? 'replace' : 'merge';
      const allowCustomWidgets = body.allowCustomWidgets === true;
      const allowCssSkins = body.allowCssSkins === true;
      const defaultSpaceStrategy = body.defaultSpaceStrategy === 'asNew' ? 'asNew' : 'overwrite';
      const allowedMods: ProfileModuleKey[] = ['design', 'spaces', 'editor', 'hotkeys', 'wordStats', 'locale'];
      const modules = Array.isArray(body.modules)
        ? body.modules.filter((x): x is ProfileModuleKey => typeof x === 'string' && (allowedMods as string[]).includes(x))
        : undefined;

      // Collect caller-accessible IDs so foreign references are stripped without any existence oracle (IDOR defense).
      const userVaults = s.overview.decorate(user.id, s.vaults.listForUser(user.id)).filter((v) => !v.archived);
      const vaultIds = new Set(userVaults.map((v) => v.id));
      const courseIds = new Set(userVaults.filter((v) => s.workspace.config.isCourse(v.id)).map((v) => v.id));
      const groupIds = new Set(s.overview.overview(user.id, req.auth!.sessionId).groups.map((g) => g.id));
      const aiFolderIds = new Set(s.db.all<{ id: string }>('SELECT id FROM ai_folders WHERE user_id = ?', user.id).map((r) => r.id));
      const aiAppIds = new Set(s.db.all<{ id: string }>('SELECT id FROM ai_apps WHERE user_id = ?', user.id).map((r) => r.id));

      const current = users.userSettings(user.id);
      const res = prepareProfileImport(current, profile, {
        mode,
        modules: modules?.length ? modules : undefined,
        allowCustomWidgets,
        allowCssSkins,
        defaultSpaceStrategy,
        accessible: { vaultIds, courseIds, groupIds, aiFolderIds, aiAppIds },
      });
      const validatedPatch = parse(userSettingsPatchSchema, res.patch);
      const next = users.updateUserSettings(user.id, validatedPatch);
      users.audit(user.id, 'settings.import', undefined, {
        mode,
        skippedRefs: res.skippedRefs,
        strippedCustomWidgets: res.strippedCustomWidgets,
        sanitizedSkins: res.sanitizedSkins,
      });
      return {
        settings: next,
        ownTheme: users.ownThemeFlags(user.id),
        skippedRefs: res.skippedRefs,
        strippedCustomWidgets: res.strippedCustomWidgets,
        sanitizedSkins: res.sanitizedSkins,
        warnings: res.warnings,
      };
    },
  );

  // Re-authentication with the account password (A1-01): rate limit per user plus the shared budget of wrong answers
  // (the same as unlocking the archive), so a stolen session cannot guess the password.
  api.post('/auth/password', { config: { rateLimit: { max: 10, timeWindow: '10 minutes', keyGenerator: (req: FastifyRequest) => `pw:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
    const user = requireUser(req);
    const input = parse(changePasswordSchema, req.body);
    if (!(await s.overview.reauth(user.id, () => users.checkPassword(user.id, input.currentPassword)))) throw badRequest('Aktuelles Passwort ist falsch');
    await users.setOwnPassword(user.id, input.newPassword, req.auth!.sessionId);
    // The other sessions were signed out – their open realtime connections go with them.
    s.workspace.disconnectUser(user.id, undefined, req.auth!.sessionId);
    s.live.endUser(user.id, 'Sitzung beendet', req.auth!.sessionId);
    s.ai.events.endUser(user.id, req.auth!.sessionId);
    s.notify.events.endUser(user.id, req.auth!.sessionId);
    users.audit(user.id, 'password.change');
    return { ok: true };
  });

  api.get('/auth/sessions', async (req) => {
    const user = requireUser(req);
    return { sessions: users.listSessions(user.id, req.auth!.sessionId) };
  });

  api.delete<{ Params: { id: string } }>('/auth/sessions/:id', async (req) => {
    const user = requireUser(req);
    if (!/^[0-9a-f]{16}$/.test(req.params.id)) throw notFound();
    for (const id of users.revokeSession(user.id, req.params.id)) {
      s.workspace.endSession(id);
      s.live.endSession(id);
      s.ai.events.endSession(id);
      s.notify.events.endSession(id);
    }
    return { ok: true };
  });

  /** Public user directory for the sharing dialog. */
  api.get('/users', async (req) => {
    requireUser(req);
    return { users: users.directory() };
  });
}

function describeAgent(ua: string): string {
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const app = /Tauri/i.test(ua) ? 'App' : /Firefox\//.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : ua ? 'Client' : 'Unbekannt';
  return os ? `${app} (${os})` : app;
}
