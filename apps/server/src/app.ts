import { ModuleService } from './services/modules.js';
import { ModuleProxy } from './services/module-proxy.js';
import { ModuleRunnerService } from './services/module-runner.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { staticAllowed, staticCacheControl } from './static-cache.js';
import crossws from 'crossws/adapters/node';
import { z, ZodError, type ZodType } from 'zod';
import { AI_KNOWLEDGE_BUDGET, COURSE_PATH_LIMITS, LEARN_BADGE_NAMES, NOTIFY_TEXTS, can, courseNamed, courseTopicSame, type CourseMapEnd, effectiveAuditDays, isIgnoredPath, isTextFile, normalizeVaultPath, noteTitle, updateVaultSchema, type Action, type AiNoteContext, type AiNoteContextInput, type AiNoteRef, type UserDTO, type VaultRole } from '@vault/shared';
import { detectChromium, type Config } from './config.js';
import { Database } from './db.js';
import { HttpError, badRequest, forbidden, notFound, unauthorized } from './errors.js';
import { ExportService } from './services/export.js';
import { Indexer } from './services/indexer.js';
import { UserService } from './services/users.js';
import { VaultFS } from './services/vault-fs.js';
import { setVaultCourseFlag, VaultService } from './services/vaults.js';
import { parseCookies, SESSION_COOKIE, Workspace } from './services/workspace.js';
import { authRoutes } from './routes/auth.js';
import { adminRoutes } from './routes/admin.js';
import { vaultRoutes } from './routes/vaults.js';
import { fileRoutes } from './routes/files.js';
import { noteLinkRoutes } from './routes/note-links.js';
import { trashRoutes } from './routes/trash.js';
import { groupRoutes } from './routes/groups.js';
import { protectionRoutes } from './routes/protections.js';
import { profileRoutes } from './routes/profile.js';
import { GroupService } from './services/groups.js';
import { ProtectionService } from './services/protections.js';
import { OverviewService } from './services/overview.js';
import { overviewRoutes } from './routes/overview.js';
import { baseRoutes } from './routes/bases.js';
import { taskRoutes } from './routes/tasks.js';
import { InviteService } from './services/invites.js';
import { inviteRoutes } from './routes/invites.js';
import { migrateLegacyData } from './services/legacy-migration.js';
import { vaultConfigRoutes } from './routes/vault-config.js';
import { bookmarkRoutes } from './routes/bookmarks.js';
import { courseRoutes } from './routes/course.js';
import { moduleRoutes } from './routes/modules.js';
import { CourseMapService, type CourseRef, type CoursePathEdit } from './services/course-map.js';
import { CourseLearn, localDay, localHour } from './services/course-learn.js';
import { CourseTrackService } from './services/course-track.js';
import { OcrEngineDown, OcrService, tesseractEngine, type OcrEngineImpl } from './services/ocr.js';
import { widgetRoutes } from './routes/widgets.js';
import { widgetSandboxRoutes } from './routes/widget-sandbox.js';
import { appSandboxRoutes } from './routes/app-sandbox.js';
import { WeatherService } from './services/weather.js';
import { RecentService } from './services/recent.js';
import { AiService } from './services/ai/ai-service.js';
import { formatMb } from './services/ai/file-store.js';
import { loginFailuresOf } from './services/audit-log.js';
import { vaultToolSource } from './services/ai/vault-tools.js';
import { switchOn } from './services/ai/code-tools.js';
import { ftsAnyOf, NO_ROOM, readNoteRefs, searchVaults, VAULT_KNOWLEDGE_BUDGET, type KnowledgeDeps } from './services/ai/vault-knowledge.js';
import { FolderKnowledge, type FolderKnowledgeExtras } from './services/ai/folder-knowledge.js';
import { scopedReadDeps, scopeGate } from './services/ai/schedule-scope.js';
import type { ContextProvider } from './services/ai/prompt-builder.js';
import { aiRoutes } from './routes/ai.js';
import { aiOwnRoutes } from './routes/ai-own.js';
import { aiSkillRoutes } from './routes/ai-skills.js';
import { aiMcpRoutes } from './routes/ai-mcp.js';
import { aiMcpAppRoutes } from './routes/ai-mcp-apps.js';
import { aiMockRoutes, fakeClaudeInstaller } from './routes/ai-mock.js';
import { fakeAgyInstaller } from './routes/ai-mock-agy.js';
import { sniffImageType } from './services/avatars.js';
import { Antigravity } from './services/ai/antigravity.js';
import { ClaudeCode } from './services/ai/claude-code.js';
import { LiveService, type LiveSession } from './services/ai/live/live-service.js';
import { aiLiveRoutes } from './routes/ai-live.js';
import { aiFeedbackRoutes } from './routes/ai-feedback.js';
import { aiImportRoutes } from './routes/ai-import.js';
import { aiNoteRoutes } from './routes/ai-notes.js';
import { aiEmbeddingRoutes } from './routes/ai-embeddings.js';
import { aiAppRoutes } from './routes/ai-apps.js';
import { aiUiDataRoutes } from './routes/ai-ui-data.js';
import { aiRouteRoutes } from './routes/ai-route.js';
import { aiAppAskRoutes } from './routes/ai-app-ask.js';
import { aiRunnerRoutes } from './routes/ai-runner.js';
import { aiScheduleRoutes } from './routes/ai-schedules.js';
import { aiEventHooks, aiEventRoutes } from './routes/ai-events.js';
import { adminAuditRoutes } from './routes/admin-audit.js';
import { aiPreviewRoutes } from './routes/ai-preview.js';
import { aiLibraryRoutes } from './routes/ai-library.js';
import { notificationRoutes } from './routes/notifications.js';
import { Notifications } from './services/notifications.js';
import { linkPreviewRoutes } from './routes/link-preview.js';
import { Scheduler } from './services/ai/scheduler.js';
import { scheduleToolSource } from './services/ai/schedule-tools.js';
import { ChatRunner } from './services/ai/chat-runner.js';
import { EmbeddingService } from './services/ai/embeddings.js';

export const VERSION = '2.37.0';

export interface Services {
  config: Config;
  db: Database;
  users: UserService;
  vaults: VaultService;
  fsx: VaultFS;
  workspace: Workspace;
  indexer: Indexer;
  exporter: ExportService;
  groups: GroupService;
  protections: ProtectionService;
  overview: OverviewService;
  /** 2.28 (C): the central course map – areas and links between courses. */
  courseMap: CourseMapService;
  courseLearn: CourseLearn;
  courseTrack: CourseTrackService;
  ocr: OcrService;
  /** 2.28 (C): takes a course's learning path (`course.path`) into the map's links (after it was set). */
  syncCourse: (vaultId: string, userId?: string | null) => Promise<void>;
  invites: InviteService;
  weather: WeatherService;
  recent: RecentService;
  ai: AiService;
  live: LiveService;
  /** Queue, interrupt and goals of chats (2.22). */
  runner: ChatRunner;
  /** Scheduled tasks (2.22). */
  scheduler: Scheduler;
  /** Notifications and the live channel of every user (2.32, E). */
  notify: Notifications;
  /** 2.36 (B): installed modules – files, access, rights, key-value store. */
  modules: ModuleService;
  /** 2.37: isolated backend runner and internal outbound net proxy for modules. */
  moduleRunner: ModuleRunnerService;
  /** 2.32 (E): runs the streak reminder now (hourly otherwise; tests). */
  checkStreaks?: () => void;
}

export interface RequestAuth {
  user: UserDTO;
  sessionId: string;
  via: 'cookie' | 'bearer';
}

declare module 'fastify' {
  interface FastifyRequest {
    auth: RequestAuth | null;
  }
}

/** Throws unless the request is authenticated. */
export function requireUser(req: FastifyRequest): UserDTO {
  if (!req.auth) throw unauthorized();
  return req.auth.user;
}

export function requireCan(req: FastifyRequest, action: Action): UserDTO {
  const user = requireUser(req);
  if (!can(user, action)) throw forbidden();
  return user;
}

/** Sets the session cookie (login, setup, invite registration, and its daily renewal A1-10). */
export function setSessionCookie(s: { config: Config }, req: FastifyRequest, reply: FastifyReply, token: string, expiresAt: string) {
  const secure = s.config.cookieSecure === 'auto' ? req.protocol === 'https' : s.config.cookieSecure;
  reply.setCookie(SESSION_COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure, expires: new Date(expiresAt) });
}

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest(r.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ` : '') + i.message).join('; '), r.error.issues);
  return r.data;
}

export function createServices(config: Config): Services {
  const log = (msg: string, extra?: unknown) => {
    if (config.logLevel !== 'silent') console.log(`[vault] ${msg}`, extra ?? '');
  };
  const db = new Database(path.join(config.dataDir, 'vault-server.db'), (version, d) => migrateLegacyData(version, d, path.join(config.dataDir, 'vaults'), log));
  const users = new UserService(db, config.sessionTtlDays);
  // Update to 2.25: the old "Standardrechte" become the group „Standard“ with every existing user (once).
  users.ensureDefaultGroup();
  const vaults = new VaultService(db);
  const fsx = new VaultFS(config.dataDir);
  let workspace: Workspace;
  const indexer = new Indexer(db, (vaultId) => workspace.allPaths(vaultId));
  const protections = new ProtectionService(db);
  workspace = new Workspace(db, fsx, vaults, users, indexer, { storeDebounceMs: config.storeDebounceMs, watchFiles: config.watchFiles, log }, protections);
  // 2.27: lists know which vaults are courses (read once at start, then kept up to date with the settings).
  setVaultCourseFlag((id) => workspace.config.isCourse(id));
  const courseMap = new CourseMapService(db);
  const courseLearn = new CourseLearn(db);
  const courseTrack = new CourseTrackService(db);
  /** All course vaults of the server as the map matches titles against them. */
  const courseRefs = async (): Promise<CourseRef[]> => {
    const out: CourseRef[] = [];
    for (const id of vaults.allIds().filter((v) => workspace.config.isCourse(v))) {
      const name = db.get<{ name: string }>('SELECT name FROM vaults WHERE id = ?', id)?.name ?? '';
      const path = (await workspace.config.settings(id).catch(() => null))?.course.path;
      out.push({ vaultId: id, name, topic: path?.topic ?? null, aliases: path?.aliases ?? [] });
    }
    return out;
  };
  const syncCourse = async (vaultId: string, userId: string | null = null) => {
    const refs = await courseRefs();
    const settings = await workspace.config.settings(vaultId);
    courseMap.syncPath(vaultId, settings.course.enabled ? settings.course.path : null, refs, userId);
    const self = refs.find((r) => r.vaultId === vaultId);
    if (self) courseMap.adopt(self);
  };
  /** 2.28 (C-11): a learning path changed by a rebuild of the map (an entry out, another name in), then synced. */
  const editCoursePath = async (e: CoursePathEdit, userId: string | null) => {
    const settings = await workspace.config.settings(e.vaultId);
    const refs = await courseRefs();
    const self = refs.find((r) => r.vaultId === e.vaultId);
    const path = { ...(settings.course.path ?? {}) };
    const names = (t: string, end: CourseMapEnd) => (end.vaultId ? (() => { const c = refs.find((r) => r.vaultId === end.vaultId); return !!c && courseNamed(c, t); })() : courseTopicSame(t, end.title));
    if ('drop' in e) {
      const list = path[e.drop.list];
      if (!list) return;
      path[e.drop.list] = (list as { title: string }[]).filter((i) => !names(i.title, e.drop.end)) as never;
    } else {
      const aliases = path.aliases ?? [];
      if (!self || !courseNamed(self, e.alias)) path.aliases = [...aliases, e.alias].slice(0, COURSE_PATH_LIMITS.aliases);
      // The course does not build on itself under its new name.
      const notSelf = (t: string) => !courseTopicSame(t, e.alias);
      if (path.prerequisites) path.prerequisites = path.prerequisites.filter((i) => notSelf(i.title));
      if (path.next) path.next = path.next.filter((i) => notSelf(i.title));
    }
    await workspace.config.updateSettings(e.vaultId, { course: { path } });
    await syncCourse(e.vaultId, userId);
  };
  // 2.28 (C): the learning paths of courses from before the map become its links (once per course).
  void workspace.config
    .scanCourses(vaults.allIds())
    .then(async () => {
      for (const id of vaults.allIds().filter((v) => workspace.config.isCourse(v) && !courseMap.imported(v))) await syncCourse(id);
    })
    .catch((e) => log('course scan failed', String(e)));
  const exporter = new ExportService(workspace, fsx, () => config.chromiumPath ?? detectChromium());
  exporter.log = log;
  // Vault deletions a restart interrupted (V1-10): finished in the background.
  for (const id of vaults.pendingDeletions()) void vaults.delete(id).then(() => fsx.removeVaultDir(id)).catch((e) => log('vault deletion failed', { id, error: String(e) }));
  const groups = new GroupService(db);
  const overview = new OverviewService(db);
  workspace.accessGuard = (userId, sessionId, vaultId) =>
    overview.isArchived(userId, vaultId) && !overview.isUnlocked(userId, sessionId) ? 'Archiv gesperrt' : null;
  const invites = new InviteService(db, users, vaults);
  const weather = new WeatherService(config.weather);
  const recent = new RecentService(db);
  // With AI_MOCK the "installation" of Claude Code writes a fake CLI (end-to-end tests).
  const claude = new ClaudeCode(config.dataDir, config.ai.claudeCodeRegistry, config.ai.mockProvider ? fakeClaudeInstaller : undefined, config.ai.claudeShareAll);
  // Gemini plan through the Antigravity CLI (2.32 G); with AI_MOCK its "installation" writes a fake CLI and the release
  // list may point at the test server.
  const agy = new Antigravity(
    config.dataDir,
    config.ai.antigravityReleases,
    config.ai.mockProvider ? fakeAgyInstaller : undefined,
    config.ai.antigravityShareAll,
    config.ai.mockProvider ? ['storage.googleapis.com', `127.0.0.1:${config.port}`, `localhost:${config.port}`] : undefined,
  );
  // With AI_MOCK the fake image services answer at once: jobs are polled quickly (tests).
  // Notifications (2.32, E): the bell, popups and the live channel /events.
  const notify = new Notifications({ db, users, log });
  const ai = new AiService(db, users, config.dataDir, config.ai.secretKey, config.ai.chatgptAuthUrl, claude, config.ai.sandboxSocket, config.ai.mockProvider ? 30 : 1500, agy, config.ai.chatgptShareAll);
  ai.log = log;
  // Pictures of a vault for the image tool ("Vault/Pfad/bild.png"): with the user's rights, not behind a lock.
  ai.vaultImage = async (user, ref, scope) => {
    const clean = ref.replace(/^\/+/, '');
    // A scheduled task's run with a scope (2.24): only pictures inside it exist.
    const gate = scopeGate(scope);
    // Archived vaults stay out (as for the vault tools).
    const list = overview.decorate(user.id, vaults.listForUser(user.id)).filter((v) => !v.archived && (!gate || gate.vault(v.id)));
    const vault = [...list].sort((a, b) => b.name.length - a.name.length).find((v) => clean === v.name || clean.startsWith(`${v.name}/`) || clean.startsWith(`${v.id}/`));
    if (!vault) throw new Error('Vault nicht gefunden');
    const raw = clean.startsWith(`${vault.id}/`) ? clean.slice(vault.id.length + 1) : clean.slice(vault.name.length + 1);
    // As the file layer resolves it ("//Geheim/x.png" is "Geheim/x.png"), hidden entries stay out.
    const rel = normalizeVaultPath(raw);
    if (!rel || isIgnoredPath(rel) || (gate && !gate.inside(vault.id, rel)) || protections.lockChecker(vault.id, null, 'read')(rel)) throw new Error('Datei nicht gefunden oder geschützt');
    let data: Buffer;
    try {
      data = await fsx.readBuffer(vault.id, rel);
    } catch {
      throw new Error('Datei nicht gefunden');
    }
    const kind = sniffImageType(data);
    if (!kind) throw new Error('Nur PNG, JPEG und WebP lassen sich bearbeiten');
    return { data, mime: `image/${kind}`, name: rel.split('/').pop() ?? 'bild.png' };
  };
  ai.mcp.version = VERSION;
  // The notes of the user's vaults as tools of the model (read only, with the user's rights).
  ai.toolSources.push(
    vaultToolSource({
      enabled: () => ai.settings().tools.vaultEnabled,
      userDefault: (user) => users.userSettings(user.id).ai.toolsVault !== false,
      vaults: (user) => overview.decorate(user.id, vaults.listForUser(user.id)),
      tree: async (vaultId) => {
        await workspace.tree(vaultId);
        return workspace.listTree(vaultId);
      },
      search: (vaultId, query, limit, hidden) => indexer.search(vaultId, query, limit, hidden),
      read: (vaultId, path) => workspace.readText(vaultId, path),
      locked: (vaultId) => protections.lockChecker(vaultId, null, 'read'),
      write: {
        enabled: () => ai.settings().tools.vaultWriteEnabled,
        canCreateVault: (user) => can(user, 'vault.create'),
        canWrite: (user, vaultId) => can(user, 'vault.write', { role: vaults.roleOf(user.id, vaultId) }),
        writeLocked: (vaultId) => protections.lockChecker(vaultId, null, 'write'),
        lockedWithin: (vaultId) => (path) => protections.hasLockedWithin(vaultId, null, path),
        createVault: async (user, name, description) => {
          const vault = vaults.create(user.id, name, description);
          await fsx.createVaultDir(vault.id);
          users.audit(user.id, 'vault.create', vault.id, { name: vault.name, by: 'ai' });
          return vault;
        },
        createNote: async (vaultId, path, content) => {
          await workspace.createEntry(vaultId, path, 'file', content);
        },
        setNote: (vaultId, path, content) => workspace.setText(vaultId, path, content),
        move: (vaultId, from, to) => workspace.moveEntry(vaultId, from, to),
        createFolder: async (vaultId, path) => {
          await workspace.createEntry(vaultId, path, 'folder');
        },
        remove: async (vaultId, path) => {
          await workspace.deleteEntry(vaultId, path, 'Ask AI');
        },
        holdsHidden: (vaultId, folder) => fsx.holdsIgnored(vaultId, folder),
        readFile: (vaultId, path) => fsx.readBuffer(vaultId, path),
        writeFile: async (vaultId, path, data) => {
          await workspace.uploadFile(vaultId, path, data);
        },
        // Loop guard of scheduled tasks (2.22): paths a run writes start no task (note-events.ts).
        aiWrite: (chatId, vaultId, path) => workspace.noteEvents.aiWrite(chatId, vaultId, path),
        aiRun: (chatId, fn) => workspace.noteEvents.asRun(chatId, fn),
        makeCourse: async (vaultId, path, area) => {
          await workspace.config.updateSettings(vaultId, { course: { enabled: true, ...(path ? { path } : {}) } });
          await syncCourse(vaultId);
          if (area) courseMap.setArea(vaultId, courseMap.areaNamed(null, area).id);
        },
        setCoursePath: async (vaultId, path, area) => {
          await workspace.config.updateSettings(vaultId, { course: { path } });
          await syncCourse(vaultId);
          if (area) courseMap.setArea(vaultId, courseMap.areaNamed(null, area).id);
        },
        // 2.28 (C-7): the areas of the course map for the AI (course_map, course_areas).
        courseAreas: (vaultIds) => ({ areas: courseMap.areas(), areaOf: courseMap.areaOf(), topics: courseMap.plannedTopics(vaultIds), topicAreas: courseMap.liveTopicAreas(), links: courseMap.linkEnds() }),
        planCourseAreas: (steps) => courseMap.planAreaSteps(steps),
        applyCourseAreas: async (userId, steps) => {
          const { card, pathEdits } = courseMap.applyAreaSteps(userId, steps);
          // 2.28 (C-11): links removed from a learning path go out of it, merged topics become another name.
          for (const e of pathEdits) await editCoursePath(e, userId).catch((err) => log('course path edit failed', { vaultId: e.vaultId, error: String(err) }));
          users.audit(userId, 'course.areas', undefined, { ...card, by: 'ai' });
          return card;
        },
        dropVault: async (vaultId) => {
          await vaults.delete(vaultId);
          await workspace.deleteVault(vaultId);
          await fsx.removeVaultDir(vaultId);
        },
        canRename: (user, vaultId) => can(user, 'vault.rename', { role: vaults.roleOf(user.id, vaultId) }),
        rename: async (user, vaultId, name, description) => {
          const input = updateVaultSchema.safeParse({ name, ...(description !== undefined ? { description } : {}) });
          if (!input.success) return `Ungültiger Name: ${input.error.issues[0]?.message ?? name}`;
          vaults.update(vaultId, input.data);
          users.audit(user.id, 'vault.update', vaultId, { ...input.data, by: 'ai' });
          return null;
        },
      },
    }),
  );
  // Knowledge from the vaults (2.19): notes as context (K1), the vault search before an answer (K2), the fixed
  // knowledge of chat folders (K3) – read like the vault tools, with the user's rights, every protection locked.
  const knowledge: KnowledgeDeps = {
    enabled: () => ai.settings().tools.vaultEnabled,
    vaults: (user) => overview.decorate(user.id, vaults.listForUser(user.id)),
    tree: async (vaultId) => {
      await workspace.tree(vaultId);
      return workspace.listTree(vaultId);
    },
    search: (vaultId, query, limit, hidden) => indexer.search(vaultId, query, limit, hidden),
    // Any of the words in one query (M2: was one query per word); hidden notes go before the cut (ftsAnyOf).
    searchAny: (vaultId, words, limit, hidden) => ftsAnyOf(db, vaultId, words, limit, hidden),
    read: (vaultId, path) => workspace.readText(vaultId, path),
    locked: (vaultId) => protections.lockChecker(vaultId, null, 'read'),
  };
  ai.vaultKnowledge = knowledge;
  // Similar notes (2.19, K4): embeddings of the notes in the background; every protected note stays out.
  ai.embeddings = new EmbeddingService({
    db,
    settings: () => ai.settings().embeddings,
    connection: (id) => ai.connectionConfig(id),
    locked: (vaultId) => protections.lockChecker(vaultId, null, 'write'),
    version: (vaultId) => indexer.version(vaultId),
    vaults: () => vaults.listAll().map((v) => ({ id: v.id, name: v.name })),
    log,
  });
  const folderExtras: FolderKnowledgeExtras = {
    // Whole vaults in a folder's knowledge (2.23): the semantic search adds to the full text when embeddings are on.
    semantic: async (vaultId, question, limit, hidden) =>
      (await (ai.embeddings?.semanticSearch([vaultId], question, { limit, hidden: () => hidden, signal: AbortSignal.timeout(8000) }) ?? Promise.resolve([]))).map((h) => h.path),
  };
  ai.folderKnowledge = new FolderKnowledge(db, knowledge, folderExtras);
  // K3 first: the folder's knowledge (a share of the window), then K2 with numbered sources.
  // Their material shares what is left of MATERIAL_SHARE of the window (`room`, M4); with the vault search on, the
  // folder's knowledge leaves it 40 %.
  // The chat's own knowledge (2.24, "Wissen für diesen Chat") goes in the same call: one budget and one block.
  // Both keep to the scope of a scheduled task's run (2.24): they read through the scoped deps (`ai.scopeAware`).
  const knowledgeProvider: ContextProvider = async ({ user, question, folderId, chatId, options, room = Infinity }) => {
    if ((!folderId && !chatId) || !ai.folderKnowledge) return null;
    const gate = scopeGate(options?.scope);
    const fk = gate ? new FolderKnowledge(db, scopedReadDeps(knowledge, gate), folderExtras) : ai.folderKnowledge;
    const r = await fk.forQuestion(user, folderId ?? null, question, Math.max(0, Math.min(AI_KNOWLEDGE_BUDGET, options?.vaultKnowledge ? Math.floor(room * 0.6) : room)), chatId);
    return r.info ? { system: r.rule, material: r.material, extra: { knowledge: r.info } } : null;
  };
  const searchProvider: ContextProvider = async ({ user, question, options, room = Infinity, firstSource }) => {
    if (!options?.vaultKnowledge || !knowledge.enabled()) return null;
    const gate = scopeGate(options.scope);
    const r = await searchVaults(gate ? scopedReadDeps(knowledge, gate) : knowledge, user, question, { scope: gate ? gate.scope.vaultId : options.vaultScope, budget: Math.max(0, Math.min(VAULT_KNOWLEDGE_BUDGET, room)), first: firstSource });
    return {
      // No room left in the window: nothing at all goes along (not even a rule).
      system: r.rule ?? (r.info.error === NO_ROOM ? null : 'Vor deiner Antwort wurde in den Notizen des Nutzers gesucht, aber nichts Passendes gefunden. Sag das kurz, wenn die Frage seine Notizen betrifft, und erfinde keine Notizen.'),
      material: r.block,
      sources: r.sources,
      extra: { vaultSearch: r.info },
    };
  };
  ai.contextProviders.push(knowledgeProvider, searchProvider);
  ai.scopeAware.add(knowledgeProvider);
  ai.scopeAware.add(searchProvider);
  // Live voice mode (2.18 beta): spoken conversations over the WebSocket /live.
  const live = new LiveService(ai, users, config.dataDir, log, config.import.bsdtarPath);
  // Queue, interrupt and goals (2.22): driven by the end of each answer.
  const runner = new ChatRunner({ db, ai, users, notify, ...(config.ai.mockProvider ? { retryMs: [300, 600, 900] } : {}) });
  // Scheduled tasks (2.22): runs without the user at times, on note events and for due tasks.
  let scheduler: Scheduler | null = null;
  const canReadVault = (user: UserDTO, vaultId: string) => {
    try {
      vaultAccessFor(services, user, null, vaultId, 'vault.read');
      return true;
    } catch {
      return false;
    }
  };
  const aiVaults = (user: UserDTO) => overview.decorate(user.id, vaults.listForUser(user.id)).filter((v) => !v.archived);
  ai.toolSources.push(
    scheduleToolSource({
      scheduler: () => scheduler,
      vaults: aiVaults,
      offered: (ctx) => ai.settings().tools.vaultEnabled && switchOn(ctx.options.tools, 'vault', users.userSettings(ctx.user.id).ai.toolsVault !== false) && aiVaults(ctx.user).some((v) => !v.hideFromSearch),
    }),
  );
  // 2.30 (D): text in pictures for the search – Tesseract (default) or a vision model chosen by an admin.
  const tesseracts = new Map<string, OcrEngineImpl>();
  const ocr = new OcrService({
    db,
    settings: () => users.getSettings(),
    vaultIds: () => vaults.allIds(),
    tree: (id) => workspace.listTree(id),
    read: (id, path) => fsx.readBuffer(id, path),
    engine: (st) => {
      if (st.ocrEngine === 'tesseract') return tesseracts.get(st.ocrLanguages) ?? tesseracts.set(st.ocrLanguages, tesseractEngine(st.ocrLanguages)).get(st.ocrLanguages)!;
      if (st.ocrEngine !== 'vision' || !st.ocrVisionModelId) return null;
      const modelId = st.ocrVisionModelId;
      // With the access of the admin who chose the model (and counted for them, kind "ocr").
      const admin = () => {
        const u = st.ocrVisionBy ? users.get(st.ocrVisionBy) : null;
        return u && u.isAdmin && !u.disabled ? u : null;
      };
      return {
        async check() {
          const u = admin();
          if (!u) return { ok: false, reason: 'Das Vision-Modell muss ein aktiver Admin wählen' };
          const why = ai.visionProblem(u, modelId);
          return why ? { ok: false, reason: why } : { ok: true };
        },
        async recognize(image, signal) {
          const u = admin();
          if (!u) throw new Error('Kein Admin für das Vision-Modell');
          try {
            return await ai.readImageText(u, modelId, { mime: 'image/jpeg', base64: image.toString('base64') }, signal);
          } catch (e) {
            // The model's server (unreachable, time limit, rate limit, quota): a pause, not an unreadable picture.
            throw new OcrEngineDown(e instanceof Error ? e.message : String(e));
          }
        },
      };
    },
    log: (msg, err) => log(msg, err instanceof Error ? err.message : err),
  });
  const moduleProxy = new ModuleProxy(config.modules.proxySocket);
  const moduleRunner = new ModuleRunnerService(config.modules.runnerSocket, moduleProxy);
  const modules = new ModuleService({ db, dataDir: config.dataDir, bsdtarPath: config.import.bsdtarPath, groupIdsOf: (id) => groups.groupIdsOf(id) });
  // 2.37: evict running module backends when updated, disabled, or uninstalled.
  modules.onEvict = (id) => void moduleRunner.evict(id);
  const services = { config, db, users, vaults, fsx, workspace, indexer, exporter, groups, protections, overview, courseMap, courseLearn, courseTrack, ocr, syncCourse, invites, weather, recent, ai, live, runner, notify, modules, moduleRunner, scheduler: null as unknown as Scheduler };
  services.scheduler = scheduler = new Scheduler({
    db,
    notify,
    ai,
    users,
    noteEvents: workspace.noteEvents,
    canReadVault,
    vaultName: (user, vaultId) => vaults.get(vaultId, vaults.roleOf(user.id, vaultId) ?? 'viewer')?.name ?? '',
    readLocked: (vaultId) => protections.lockChecker(vaultId, null, 'read'),
    entryKind: async (vaultId, path) => {
      await workspace.tree(vaultId);
      const e = (await workspace.listTree(vaultId)).find((x) => x.path === path);
      return e ? (e.type === 'folder' ? 'folder' : 'file') : null;
    },
    tagsOf: (vaultId, path) => db.all<{ tag: string }>('SELECT tag FROM note_tags WHERE vault_id = ? AND path = ?', vaultId, path).map((r) => r.tag),
    noteContexts: async (user, refs, budget) => notesContextFor(services, user, null, refs, budget),
    runner,
    log,
  });
  // 2.32 (E): notifications that follow the answers – a finished answer (the client hides it in the open chat), a goal
  // waiting for an approval. Runs of scheduled tasks report through the scheduler, goal turns at the goal's end.
  // 2.32 (N-14 … N-16): not while a tab shows the chat in front (the server knows it from the tabs); after the chat's
  // automatic title (no "Neuer Chat"); one per chat (a newer answer replaces the note of the one before).
  ai.finishedListeners.push((e) => {
    if (e.status !== 'done' && e.status !== 'error') return;
    const holder = ai.chatHolder(e.chatId);
    if (holder?.startsWith('schedule:')) return;
    void ai.titleSettled(e.chatId, CHAT_DONE_TITLE_WAIT_MS).then(() => {
      const c = db.get<{ title: string; temporary: number }>('SELECT title, temporary FROM ai_chats WHERE id = ?', e.chatId);
      if (!c || c.temporary) return;
      if (db.get("SELECT 1 FROM ai_chat_goals WHERE chat_id = ? AND status = 'active'", e.chatId)) return;
      // Another answer of the chat runs already (a queued question): its end notes it.
      if (ai.chatBusy(e.chatId)) return;
      const link = `#/ai/${e.chatId}`;
      notify.deleteByLink(e.user.id, 'chat.done', link);
      if (notify.events.viewing(e.user.id, e.chatId)) return;
      notify.notify(e.user.id, 'chat.done', { title: e.status === 'done' ? NOTIFY_TEXTS.chatDone : NOTIFY_TEXTS.chatFailed, params: { name: (c.title || 'Neuer Chat').slice(0, 120) }, link });
      // The server may close (database finalized) while the title is awaited: then nothing is noted.
    }).catch(() => undefined);
  });
  ai.approvalListeners.push((e) => {
    if (!db.get("SELECT 1 FROM ai_chat_goals WHERE chat_id = ? AND status = 'active'", e.chatId)) return;
    const c = db.get<{ title: string }>('SELECT title FROM ai_chats WHERE id = ?', e.chatId);
    notify.notify(e.userId, 'goal', { title: NOTIFY_TEXTS.goalApproval, params: { name: (c?.title || 'Chat').slice(0, 120) }, link: `#/ai/${e.chatId}`, dedupe: `approval:${e.messageId}:${e.callId}` });
  });
  // 2.32 (E): a limit nearly reached – once a day when 90 % are passed (files: the library's space; pictures: the day's).
  ai.quotaListeners.push((userId, what) => {
    const day = localDay();
    if (what === 'files') {
      const { used, limit } = ai.libraryUsage(userId);
      if (limit > 0 && used >= limit * 0.9) notify.notify(userId, 'quota', { title: NOTIFY_TEXTS.quotaFiles, body: NOTIFY_TEXTS.quotaFilesBody, params: { used: formatMb(used), limit: formatMb(limit) }, link: '#/ai/dateien', dedupe: `quota:files:${day}` });
      return;
    }
    const user = users.get(userId);
    if (!user) return;
    const limit = ai.images.dailyLimit(user);
    const used = ai.images.usedToday(userId);
    if (limit > 0 && used >= limit * 0.9) notify.notify(userId, 'quota', { title: NOTIFY_TEXTS.quotaImages, body: NOTIFY_TEXTS.quotaImagesBody, params: { used, limit }, link: null, dedupe: `quota:images:${day}` });
  });
  // 2.32 (E, N-3): days of the streak in the user's time zone ("auto" = the browser's, unknown here: the server's).
  courseLearn.tzOf = (userId) => {
    const tz = users.userSettings(userId).locale?.timeZone;
    return tz && tz !== 'auto' ? tz : undefined;
  };
  courseLearn.awarded = (e) => {
    if (e.kind === 'course') {
      const v = vaults.get(e.vaultId, 'viewer');
      if (v) notify.notify(e.userId, 'course', { title: NOTIFY_TEXTS.courseDone, params: { name: v.name.slice(0, 120) }, link: `#/kurs/${e.vaultId}`, dedupe: `course:${e.vaultId}` });
    }
    // Badges belong to the game (XP, streak): only when it is on.
    if (!e.badges.length || users.userSettings(e.userId).appearance.courseGame === false) return;
    for (const b of e.badges) notify.notify(e.userId, 'course', { title: NOTIFY_TEXTS.badge, params: { name: LEARN_BADGE_NAMES[b], badge: b }, link: '#/learn/practice', dedupe: `badge:${b}` });
  };
  // 2.32 (E): admin hints and expired sign-ins. A connection or MCP server of one user tells that user, the shared ones
  // all admins. Once a day per cause (once per version for Claude Code).
  const adminIds = () => db.all<{ id: string }>('SELECT id FROM users WHERE is_admin = 1 AND disabled = 0').map((r) => r.id);
  claude.authLost = (connectionId) => {
    const c = db.get<{ name: string; owner_id: string | null }>('SELECT name, owner_id FROM ai_connections WHERE id = ?', connectionId);
    if (!c) return;
    const input = { title: NOTIFY_TEXTS.adminClaude, body: NOTIFY_TEXTS.adminClaudeBody, params: { name: c.name.slice(0, 120) }, link: c.owner_id ? '#/ai' : '#/admin/ki', dedupe: `claude:${connectionId}:${localDay()}` };
    if (c.owner_id) notify.notify(c.owner_id, 'admin', input);
    else notify.notifyMany(adminIds(), 'admin', input);
  };
  claude.newVersion = (latest, installed) =>
    notify.notifyMany(adminIds(), 'admin', { title: NOTIFY_TEXTS.adminClaudeCode, body: NOTIFY_TEXTS.adminClaudeCodeBody, params: { version: latest.slice(0, 40), installed: installed.slice(0, 40) }, link: '#/admin/ki', dedupe: `claudecode:${latest.slice(0, 40)}` });
  agy.authLost = (connectionId) => {
    const c = db.get<{ name: string; owner_id: string | null }>('SELECT name, owner_id FROM ai_connections WHERE id = ?', connectionId);
    if (!c) return;
    const input = { title: NOTIFY_TEXTS.adminAgy, body: NOTIFY_TEXTS.adminClaudeBody, params: { name: c.name.slice(0, 120) }, link: c.owner_id ? '#/ai' : '#/admin/ki', dedupe: `agy:${connectionId}:${localDay()}` };
    if (c.owner_id) notify.notify(c.owner_id, 'admin', input);
    else notify.notifyMany(adminIds(), 'admin', input);
  };
  agy.newVersion = (latest, installed) =>
    notify.notifyMany(adminIds(), 'admin', { title: NOTIFY_TEXTS.adminAgyCli, body: NOTIFY_TEXTS.adminClaudeCodeBody, params: { version: latest.slice(0, 40), installed: installed.slice(0, 40) }, link: '#/admin/ki', dedupe: `agycli:${latest.slice(0, 40)}` });
  ai.taskModelFailed = (name) =>
    notify.notifyMany(adminIds(), 'admin', { title: NOTIFY_TEXTS.adminTaskModel, body: NOTIFY_TEXTS.adminTaskModelBody, params: { name: name.slice(0, 120) }, link: '#/admin/ki', dedupe: `taskmodel:${localDay()}` });
  loginFailuresOf(users).many = (n) => {
    const hour = new Date().toISOString().slice(0, 13);
    notify.notifyMany(adminIds(), 'admin', { title: NOTIFY_TEXTS.adminLogins, body: NOTIFY_TEXTS.adminLoginsBody, params: { n }, link: '#/admin/protokoll', dedupe: `logins:${hour}` });
  };
  ai.mcp.authLost = (e) => {
    const input = { title: NOTIFY_TEXTS.mcpAuth, params: { name: e.name.slice(0, 120) }, link: e.userId ? '#/ai' : '#/admin/ki', dedupe: `mcp:${e.serverId}:${e.userId ?? 'shared'}:${localDay()}` };
    if (e.userId) notify.notify(e.userId, 'mcp.auth', input);
    else notify.notifyMany(adminIds(), 'mcp.auth', input);
  };
  // Notes of questions the runner sends: read with the user's rights when they go out.
  runner.resolve = async (user, chatId, extras, sessionId) => {
    const context = await noteContextFor(services, user, sessionId, extras.context);
    const contexts = await notesContextFor(services, user, sessionId, extras.notes, ai.noteBudget(user, chatId, extras.modelId));
    return { ...(context ? { context } : {}), ...(contexts ? { contexts } : {}) };
  };
  live.noteContext = (user, sessionId, c) => noteContextFor(services, user, sessionId, c);
  live.vaultNames = (user) => vaults.listForUser(user.id).map((v) => v.name);
  return services;
}

/** Largest body accepted before sign-in (JSON of login, setup, invite registration). */
const ANON_BODY_LIMIT = 64 * 1024;
/** How long a chat's "fertig" waits for the chat's automatic title (2.32, N-15). */
const CHAT_DONE_TITLE_WAIT_MS = 15_000;

export async function buildApp(config: Config): Promise<{ app: FastifyInstance; services: Services; close: () => Promise<void> }> {
  const services = createServices(config);
  const { users, workspace } = services;

  if (config.bootstrapAdmin && users.count() === 0) {
    await users.create({ ...config.bootstrapAdmin, isAdmin: true, capabilities: ['vault.create', 'vault.delete', 'vault.share', 'user.manage'] }, { noDefaultGroup: true });
  }
  users.purgeExpiredSessions();
  // Before listen; in batches (R3-P05) all the same.
  await users.pruneAudit(effectiveAuditDays(users.getSettings().auditRetentionDays, config.auditRetentionDays), config.auditMaxRows);
  services.ai.embeddings?.start();
  services.scheduler.start();
  services.ocr.start();
  services.notify.start();
  // 2.32 (E): the streak reminder – hourly; from 19 o'clock in the user's zone, once a day, only with the game on.
  const checkStreaks = () => {
    for (const userId of services.courseLearn.recentLearners()) {
      try {
        const st = users.userSettings(userId);
        if (st.appearance.courseGame === false) continue;
        const tz = services.courseLearn.tzOf(userId);
        if (localHour(new Date(), tz) < 19) continue;
        const days = services.courseLearn.streakAtRisk(userId);
        if (days > 0) services.notify.notify(userId, 'streak', { title: NOTIFY_TEXTS.streak, body: NOTIFY_TEXTS.streakBody, params: { n: days }, link: '#/learn/practice', dedupe: `streak:${services.courseLearn.today(userId)}` });
      } catch (e) {
        services.ai.log?.('streak reminder failed', e);
      }
    }
  };
  const streakTimer = setInterval(checkStreaks, 3600_000);
  streakTimer.unref();
  // 2.32 (E): once a day whether a newer Claude Code is out (only when installed; not with the mock).
  const claudeTimer = setInterval(() => {
    if (config.ai.mockProvider) return;
    void services.ai.claude.status(false).then((st) => (st.installed ? services.ai.claude.status(true) : null)).catch(() => undefined);
    void services.ai.agy.status(false).then((st) => (st.installed ? services.ai.agy.status(true) : null)).catch(() => undefined);
  }, 24 * 3600_000);
  claudeTimer.unref();
  services.checkStreaks = checkStreaks;
  // Consistency sweep after the start (S-131): search rows no note points to any more. Bounded and in batches; notes
  // deleted while the server was off go when their vault's tree is built (vectors go with the registry row, FK cascade).
  const sweepTimer = setTimeout(() => {
    void services.indexer
      .sweepOrphans()
      .then((n) => n && app.log.info({ rows: n }, 'index sweep: search rows of deleted notes removed'))
      .catch((e: unknown) => app.log.warn({ error: String(e) }, 'index sweep failed'));
  }, 5_000);
  sweepTimer.unref();
  const purgeTimer = setInterval(() => {
    for (const id of users.purgeExpiredSessions()) {
      workspace.endSession(id);
      services.live.endSession(id);
      services.ai.events.endSession(id);
      services.notify.events.endSession(id);
    }
    void workspace.pruneVersions().catch(() => {});
    // Retention of the audit log (A1-06).
    // In batches with a turn of the event loop between them (R3-P05).
    void users
      .pruneAudit(effectiveAuditDays(users.getSettings().auditRetentionDays, config.auditRetentionDays), config.auditMaxRows)
      .catch((e: unknown) => app.log.warn({ error: String(e) }, 'audit retention failed'));
  }, 3600_000);
  purgeTimer.unref();
  // Expired unlocks of password protections: close the affected realtime documents so clients re-authenticate read-only.
  const unlockTimer = setInterval(() => {
    for (const { sessionId, vaultId } of services.protections.sweepExpired()) workspace.disconnectSession(sessionId, vaultId);
    // Archive unlock expired: archived vaults of that session are closed again.
    for (const { sessionId, userId } of services.overview.sweepExpired()) {
      for (const vaultId of services.overview.archivedIds(userId)) workspace.disconnectSession(sessionId, vaultId);
    }
  }, 30_000);
  unlockTimer.unref();

  const app = Fastify({
    logger: config.logLevel === 'silent' ? false : { level: config.logLevel },
    trustProxy: config.trustProxy,
    bodyLimit: 20 * 1024 * 1024,
  });

  await app.register(cookie);
  // Native apps (Tauri: tauri://localhost, http://tauri.localhost) call the API cross-origin with bearer tokens.
  // Cookies are never accepted cross-origin (credentials: false).
  await app.register(cors, { origin: true, credentials: false, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Authorization', 'Content-Type', 'X-Requested-With'], exposedHeaders: ['Content-Disposition'] });
  // preHandler: the login limiter keys on the username, which requires the parsed body.
  await app.register(rateLimit, { global: false, hook: 'preHandler' });

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 200 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  const MAX_TICKETS_PER_USER = 20;
  const MAX_TICKETS = 5000;
  const downloadTickets = new Map<string, { userId: string; sessionId: string; path: string; expires: number }>();
  app.decorateRequest('auth', null);
  // Open live conversations end with the server (N-13): their WebSockets would keep `server.close()` waiting.
  app.addHook('onClose', async () => services.live.close());
  // Live channel streams (2.25, D1) are hijacked replies: they would keep `server.close()` waiting as well.
  app.addHook('onClose', async () => services.ai.events.closeAll());
  aiEventHooks(app, services);
  app.addHook('onClose', async () => clearTimeout(sweepTimer));
  app.addHook('onClose', async () => services.ocr.close());
  app.addHook('onClose', async () => services.modules.stop());
  app.addHook('onClose', async () => services.moduleRunner.close());
  // 2.37: internal outbound proxy for module backends (Unix socket only) and non-blocking runner probe.
  if (config.modules.proxySocket) {
    await services.moduleRunner.start().catch((e) => app.log.warn({ err: e }, 'module proxy failed'));
  }
  if (config.modules.runnerSocket) {
    void services.moduleRunner.status().catch(() => undefined);
  }
  // 2.36 (B): temp folders and folders of old module versions from before the start – awaited before listen, so no
  // install can run meanwhile (Sonnet B-10).
  await services.modules.cleanup().catch((e) => app.log.warn({ err: e }, 'module cleanup failed'));
  app.addHook('onRequest', async (req, reply) => {
    const header = req.headers.authorization;
    let token: string | undefined;
    let via: RequestAuth['via'] = 'bearer';
    if (header?.startsWith('Bearer ')) token = header.slice(7).trim();
    else {
      token = req.cookies[SESSION_COOKIE];
      via = 'cookie';
    }
    const session = users.resolveToken(token);
    req.auth = session ? { user: session.user, sessionId: session.sessionId, via } : null;
    // Sliding expiry reaches the browser too (A1-10): the cookie gets the new expiry at most once a day.
    if (session?.renewCookie && via === 'cookie' && token) setSessionCookie(services, req, reply, token, session.renewCookie);

    // One-time download tickets (native apps hand downloads to the system browser, which has no token).
    const ticketParam = !req.auth && req.method === 'GET' ? new URL(req.url, 'http://x').searchParams.get('ticket') : null;
    if (ticketParam) {
      const t = downloadTickets.get(ticketParam);
      downloadTickets.delete(ticketParam);
      const url = new URL(req.url, 'http://x');
      url.searchParams.delete('ticket');
      if (t && t.expires > Date.now() && url.pathname + url.search === t.path) {
        const user = users.get(t.userId);
        // The ticket lives only as long as the session that asked for it (logout/revoke invalidates it).
        if (user && !user.disabled && users.sessionActive(t.sessionId)) req.auth = { user, sessionId: t.sessionId, via: 'bearer' };
      }
    }

    // Anonymous requests (login, setup, invites) are small: large or binary bodies need a session first,
    // otherwise anybody could make the server buffer hundreds of megabytes.
    // The fake services of the tests (AI_MOCK=1 only) take audio from the server itself, without a session.
    if (!req.auth && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !(config.ai.mockProvider && req.url.startsWith('/api/v1/_test/voice/'))) {
      // Same normalization as Fastify's parser lookup (case, whitespace); chunked bodies have no length to check.
      const type = String(req.headers['content-type'] ?? '').trim().toLowerCase();
      const length = Number(req.headers['content-length'] ?? 0);
      const chunked = req.headers['transfer-encoding'] !== undefined;
      if (type.startsWith('application/octet-stream') || length > ANON_BODY_LIMIT || chunked) throw new HttpError(401, 'unauthorized', 'Nicht angemeldet');
    }

    // CSRF: cookie-authenticated state changes must carry a custom header (cannot be sent cross-site without CORS preflight).
    if (req.auth?.via === 'cookie' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers['x-requested-with'] !== 'vault') {
      throw new HttpError(403, 'csrf', 'Fehlender CSRF-Header');
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    const type = String(reply.getHeader('content-type') ?? '');
    if (type.startsWith('text/html') && !req.url.startsWith('/api/')) {
      reply.header('X-Frame-Options', 'DENY');
      // Microphone and camera only for this site itself (live mode), never for embedded frames (widgets, sandbox).
      reply.header('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=()');
      reply.header(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          // wasm-unsafe-eval: WebAssembly only (onnxruntime-web for voice activity and end of turn in the live mode, 2.18 beta); no eval of JS.
          "script-src 'self' blob: 'wasm-unsafe-eval'",
          "worker-src 'self' blob:",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "media-src 'self' blob:",
          "font-src 'self' data:",
          // https: for map styles and vector tiles (MapLibre fetches them); images may load from https: anyway.
          "connect-src 'self' ws: wss: https:",
          // youtube-nocookie.com: the inline player of link cards (2.24, only after a click and with "Videos direkt abspielen").
          "frame-src 'self' blob: https://www.youtube-nocookie.com",
          "object-src 'none'",
          "base-uri 'self'",
          "frame-ancestors 'none'",
        ].join('; '),
      );
    }
    return payload;
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ error: err.code, message: err.message, details: err.details });
    if (err instanceof ZodError) return reply.status(400).send({ error: 'bad_request', message: err.message });
    if (err.statusCode === 429) return reply.status(429).send({ error: 'rate_limited', message: 'Zu viele Versuche. Bitte später erneut versuchen.' });
    if (err.validation || (err.statusCode && err.statusCode < 500)) return reply.status(err.statusCode ?? 400).send({ error: 'bad_request', message: err.message });
    req.log.error(err);
    return reply.status(500).send({ error: 'internal', message: 'Interner Serverfehler' });
  });

  await app.register(
    async (api) => {
      await authRoutes(api, services);
      await adminRoutes(api, services);
      await adminAuditRoutes(api, services);
      await inviteRoutes(api, services);
      await vaultRoutes(api, services);
      await fileRoutes(api, services);
      await noteLinkRoutes(api, services);
      await trashRoutes(api, services);
      await groupRoutes(api, services);
      await protectionRoutes(api, services);
      await profileRoutes(api, services);
      await overviewRoutes(api, services);
      await baseRoutes(api, services);
      await taskRoutes(api, services);
      await vaultConfigRoutes(api, services);
      await bookmarkRoutes(api, services);
      await courseRoutes(api, services);
      await moduleRoutes(api, services);
      await widgetRoutes(api, services);
      await widgetSandboxRoutes(api);
      await appSandboxRoutes(api);
      await aiRoutes(api, services);
      await aiOwnRoutes(api, services);
      await aiSkillRoutes(api, services);
      await aiMcpRoutes(api, services);
      await aiMcpAppRoutes(api, services);
      await aiLiveRoutes(api, services);
      await aiFeedbackRoutes(api, services);
      await aiImportRoutes(api, services);
      await aiNoteRoutes(api, services);
      await aiEmbeddingRoutes(api, services);
      await aiAppRoutes(api, services);
      await aiUiDataRoutes(api, services);
      await aiRouteRoutes(api, services);
      await aiAppAskRoutes(api, services);
      await aiRunnerRoutes(api, services);
      await aiScheduleRoutes(api, services);
      await aiEventRoutes(api, services);
      await aiPreviewRoutes(api, services);
      await aiLibraryRoutes(api, services);
      await notificationRoutes(api, services);
      await linkPreviewRoutes(api, services);
      // Own encapsulated scope: the mock's form parser must not apply to the real API.
      if (config.ai.mockProvider) await api.register(async (mock) => aiMockRoutes(mock));
      api.get('/health', async () => ({ ok: true }));
      api.post('/downloads', { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `dl:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
        const user = requireUser(req);
        const { path: target } = parse(z.object({ path: z.string().max(4000) }), req.body);
        const url = new URL(target, 'http://x');
        if (!/^\/api\/v1\/vaults\/[A-Za-z0-9_-]+\/(export|raw)$/.test(url.pathname)) throw badRequest('Nur Export- und Datei-Downloads');
        let mine = 0;
        for (const [k, v] of downloadTickets) {
          if (v.expires < Date.now()) downloadTickets.delete(k);
          else if (v.userId === user.id) mine++;
        }
        // Bounded (A1-14): a few open tickets per user and in total; each lives 30 s.
        if (mine >= MAX_TICKETS_PER_USER || downloadTickets.size >= MAX_TICKETS) throw new HttpError(429, 'rate_limited', 'Zu viele offene Downloads. Bitte kurz warten.');
        const ticket = crypto.randomBytes(24).toString('base64url');
        downloadTickets.set(ticket, { userId: user.id, sessionId: req.auth!.sessionId, path: url.pathname + url.search, expires: Date.now() + 30_000 });
        url.searchParams.set('ticket', ticket);
        return { url: url.pathname + url.search };
      });
    },
    { prefix: '/api/v1' },
  );

  // Web client (single page app)
  if (config.webDir && fs.existsSync(path.join(config.webDir, 'index.html'))) {
    // Pre-compressed .br/.gz from the build (W1-05), hashed assets cached for a year, no source maps (W1-08).
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      index: ['index.html'],
      preCompressed: true,
      cacheControl: false,
      allowedPath: (pathName) => staticAllowed(pathName),
      setHeaders: (reply, file) => void reply.header('Cache-Control', staticCacheControl(file)),
    });
    const indexFile = path.join(config.webDir, 'index.html');
    app.setNotFoundHandler((req, reply) => {
      // Not for /.well-known/ (OAuth and other discovery): a 200 page there misleads clients that probe it.
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/.well-known/') && !path.extname(req.url.split('?')[0])) {
        // Read per request (tiny file) so a rebuilt client never references stale asset hashes.
        return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-cache').send(fs.readFileSync(indexFile, 'utf8'));
      }
      return reply.status(404).send({ error: 'not_found', message: 'Nicht gefunden' });
    });
  } else {
    app.get('/', async (_req, reply) => reply.type('text/plain').send('Vault Server läuft. Web-Client nicht gebaut (npm run build).'));
  }

  // Realtime sync: WebSocket upgrade on /sync handled by Hocuspocus.
  const ws = crossws({
    hooks: {
      open: (peer) => {
        (peer as any)._hp = workspace.hocuspocus.handleConnection(peer.websocket as any, peer.request as Request);
      },
      message: (peer, message) => (peer as any)._hp?.handleMessage(message.uint8Array()),
      close: (peer, event) => (peer as any)._hp?.handleClose({ code: event.code, reason: event.reason }),
      error: (peer, error) => app.log.warn({ err: error }, 'websocket error'),
    },
    serverOptions: { maxPayload: 50 * 1024 * 1024 },
  });
  // Live voice mode (2.18 beta): JSON frames plus binary audio (in: PCM16 of the utterance; out: 4-byte seq + PCM16).
  const liveWs = crossws({
    hooks: {
      open: (peer) => {
        const cookieToken = parseCookies(peer.request?.headers.get('cookie'))[SESSION_COOKIE] ?? null;
        (peer as any)._live = services.live.connect(
          {
            send: (msg) => peer.send(JSON.stringify(msg)),
            sendAudio: (seq, pcm) => {
              const frame = Buffer.allocUnsafe(4 + pcm.length);
              frame.writeUInt32BE(seq, 0);
              pcm.copy(frame, 4);
              peer.send(frame);
            },
            close: (code, reason) => peer.close(code, reason),
            terminate: () => peer.terminate(),
          },
          cookieToken,
        );
      },
      message: (peer, message) => {
        const session = (peer as any)._live as LiveSession | undefined;
        session?.receive(typeof message.rawData === 'string' ? message.rawData : message.uint8Array());
      },
      close: (peer) => ((peer as any)._live as LiveSession | undefined)?.closed(),
      error: (peer, error) => app.log.warn({ err: error }, 'live websocket error'),
    },
    serverOptions: { maxPayload: 4 * 1024 * 1024 },
  });
  app.server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/live') {
      stripCrossSiteCookie(req, config.trustProxy);
      return liveWs.handleUpgrade(req, socket, head);
    }
    if (url.pathname !== '/sync') return socket.destroy();
    stripCrossSiteCookie(req, config.trustProxy);
    ws.handleUpgrade(req, socket, head);
  });

  workspace.startWatcher();

  const close = async () => {
    clearInterval(purgeTimer);
    clearInterval(unlockTimer);
    services.live.close();
    services.ai.events.closeAll();
    clearInterval(streakTimer);
    clearInterval(claudeTimer);
    services.notify.stop();
    services.runner.close();
    services.scheduler.close();
    await services.ai.close();
    await services.exporter.close();
    await workspace.close();
    // Upgraded sockets are not tracked by fastify: an open /sync socket would keep app.close() waiting forever.
    ws.closeAll(1001, 'server shutdown', true);
    liveWs.closeAll(1001, 'server shutdown', true);
    await app.close();
    services.db.close();
  };
  return { app, services, close };
}

/** Resolves the caller's role for a vault and checks an action. Missing read access yields 404 (no existence leak). */
export function vaultAccess(services: Services, req: FastifyRequest, vaultId: string, action: Action): { user: UserDTO; role: VaultRole | null } {
  return vaultAccessFor(services, requireUser(req), req.auth?.sessionId ?? null, vaultId, action);
}

/** vaultAccess for a user and session outside an HTTP request (the live mode's WebSocket, 2.18.0-beta.5). */
export function vaultAccessFor(services: Services, user: UserDTO, sessionId: string | null, vaultId: string, action: Action): { user: UserDTO; role: VaultRole | null } {
  if (!services.vaults.exists(vaultId)) throw notFound('Vault nicht gefunden');
  const role = services.vaults.roleOf(user.id, vaultId);
  // Non-members get 404 (no existence leak). Exception: admins deleting a vault from the administration.
  if (!can(user, 'vault.read', { role }) && !(action === 'vault.delete' && can(user, action, { role }))) throw notFound('Vault nicht gefunden');
  if (!can(user, action, { role })) throw forbidden();
  services.overview.assertAccessible(user.id, sessionId, vaultId);
  return { user, role };
}

/**
 * The note a question is about (2.15.0, AI panel in the vault; since beta.5 also spoken questions): read with the
 * user's rights; protected notes never go to the model (like the vault tools), whatever the session unlocked.
 */
const NOTE_CONTEXT_MAX = 30_000;
export async function noteContextFor(services: Services, user: UserDTO, sessionId: string | null, c: AiNoteContextInput | undefined): Promise<AiNoteContext | undefined> {
  if (!c) return undefined;
  const { role, path } = noteForAi(services, user, sessionId, c.vaultId, c.path);
  const text = await services.workspace.readText(c.vaultId, path);
  if (text === null) throw notFound('Notiz nicht gefunden');
  const vault = services.vaults.get(c.vaultId, role ?? 'viewer');
  const cut = text.length > NOTE_CONTEXT_MAX ? `${text.slice(0, NOTE_CONTEXT_MAX)}\n\n[… gekürzt, ${text.length - NOTE_CONTEXT_MAX} Zeichen weggelassen]` : text;
  const selection = c.selection?.trim() ? c.selection : undefined;
  if (c.note === false && !selection) return undefined;
  return { vaultId: c.vaultId, vaultName: vault?.name ?? '', path, title: noteTitle(path), ...(c.note === false ? {} : { text: cut }), ...(selection ? { selection } : {}) };
}

/**
 * Notes and folders picked as context of a question (2.19, K1): read with the user's rights now. A chip whose vault
 * the user may no longer read (or that is in the locked archive) is left out (`leftOut: 'missing'`), the question still
 * goes; read-protected notes are left out (`leftOut: 'protected'`, never their text), also when the session unlocked
 * them; folders give their notes up to the budget.
 */
export async function notesContextFor(services: Services, user: UserDTO, _sessionId: string | null, refs: AiNoteRef[] | undefined, budget: number): Promise<AiNoteContext[] | undefined> {
  if (!refs?.length || !services.ai.vaultKnowledge) return undefined;
  return readNoteRefs(services.ai.vaultKnowledge, user, refs, budget);
}

/**
 * A note whose text goes to a model (question context, text actions, a picture described by a selection): read
 * access to the vault, a text file inside it, never behind a read protection – also not when the session unlocked it
 * (S-51, S-67).
 */
export function noteForAi(services: Services, user: UserDTO, sessionId: string | null, vaultId: string, notePath: string): { role: VaultRole | null; path: string } {
  const { role } = vaultAccessFor(services, user, sessionId, vaultId, 'vault.read');
  const [path] = services.fsx.resolve(vaultId, notePath);
  if (!isTextFile(path)) throw badRequest('Nur Notizen und Textdateien gehen als Kontext');
  if (services.protections.lockChecker(vaultId, null, 'read')(path)) throw badRequest('Geschützte Notizen gehen nicht an die KI');
  return { role, path };
}

/** Per-user rate-limit key for authenticated routes (falls back to IP before auth; S-226). */
export function userRateKey(tag: string) {
  return (req: FastifyRequest) => `${tag}:${req.auth?.user.id ?? req.ip}`;
}

/** Enforces password protections for a path (423 Locked). */
export function assertPathAccess(services: Services, req: FastifyRequest, vaultId: string, path: string, mode: 'read' | 'write') {
  services.protections.assert(vaultId, req.auth?.sessionId ?? null, path, mode);
}

export function sendDownload(reply: FastifyReply, filename: string, contentType: string, body: Buffer | NodeJS.ReadableStream, inline = false) {
  const encoded = encodeURIComponent(filename);
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, '');
  reply.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encoded}`);
  return reply.type(contentType).send(body);
}

/**
 * WebSockets have no CORS: a page on another site (or a sibling subdomain, which SameSite allows) could open
 * /sync with the user's cookie. Such connections lose the cookie – bearer tokens (native apps) still work.
 */
export function stripCrossSiteCookie(req: { headers: Record<string, string | string[] | undefined> }, trustProxy: boolean) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !req.headers.cookie) return;
  let host: string | null = null;
  try {
    host = new URL(origin).host;
  } catch {
    host = null;
  }
  const forwarded = trustProxy ? String(req.headers['x-forwarded-host'] ?? '').split(',')[0].trim() : '';
  if (!host || (host !== req.headers.host && host !== forwarded)) delete req.headers.cookie;
}
