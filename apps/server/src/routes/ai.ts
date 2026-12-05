import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { AiChatDTO } from '@vault/shared';
import {
  aiHelperInputSchema,
  aiHelperPatchSchema,
  aiFolderKnowledgeAddSchema,
  aiConnectionInputSchema,
  aiConnectionPatchSchema,
  aiCreateChatSchema,
  aiForkChatSchema,
  aiFolderSharesSchema,
  aiChatSharesSchema,
  aiEditMessageSchema,
  aiFetchUrlSchema,
  aiToolApprovalSchema,
  aiAskAnswerSchema,
  aiUiStateSchema,
  aiUiEditSchema,
  aiUiVersionSchema,
  aiMemorySchema,
  aiMemoryCategorySchema,
  aiMemoryCategoryPatchSchema,
  aiMemoryPatchSchema,
  aiFolderOrderSchema,
  aiPresetOrderSchema,
  aiFolderPatchSchema,
  aiFolderSchema,
  aiModelPatchSchema,
  aiOAuthCompleteSchema,
  aiClaudeLoginSchema,
  aiPresetPatchSchema,
  aiPresetSchema,
  aiRegenerateSchema,
  aiSendMessageSchema,
  aiTransformSchema,
  aiServerSettingsPatchSchema,
  aiUpdateChatSchema,
  aiComfyWorkflowSchema,
  aiImageRequestSchema,
  aiModelAddSchema,
  aiSaveImageSchema,
  isIgnoredPath,
  isMarkdown,
  normalizeVaultPath,
  noteTitle,
  type AiMessageDTO,
  type AiNoteContextInput,
  type AiStreamEvent,
  type AiTransformEvent,
  type AiImageEvent,
  NOTIFY_TEXTS,
  type UserDTO,
} from '@vault/shared';
import { assertPathAccess, noteContextFor, noteForAi, notesContextFor, parse, requireCan, vaultAccess, type Services } from '../app.js';
import { pickNotes } from '../services/ai/vault-knowledge.js';
import { connectionUsageSummaries } from '../services/ai/stats.js';
import { chatBusyError } from '../services/ai/chat-runner.js';
import type { ShareChange } from '../services/ai/sharing.js';
import { noteSuggestContext } from './ai-notes.js';
import { sniffImageType } from '../services/avatars.js';
import { fileLink } from '@vault/markdown';
import { badRequest, forbidden, notFound } from '../errors.js';

const oauthLogoutSchema = z.object({ resetClient: z.boolean().optional() }).strict().optional();

type IdParams = { Params: { id: string } };

/**
 * Ask AI. Admin: connections, models (access per user / group) and settings. Users with "ai.use": chats,
 * folders, presets, attachments and streamed answers (server-sent events).
 */
/** A vault path as the file layer resolves it; hidden entries (.vault, .obsidian …) stay out. */
function vaultFilePath(p: string): string {
  const norm = normalizeVaultPath(p);
  if (!norm || isIgnoredPath(norm)) throw badRequest('Ungültiger Pfad');
  return norm;
}

export async function aiRoutes(api: FastifyInstance, s: Services) {
  const { ai, users } = s;

  /** Ask AI must be switched on for users (admins can configure it while it is off). */
  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  /* ---------------- admin ---------------- */

  api.get('/admin/ai', async (req) => {
    requireCan(req, 'admin.settings');
    const connections = ai.connections();
    const summaries = connectionUsageSummaries(
      s.db,
      connections.map((c) => c.id),
    );
    return {
      settings: ai.settings(),
      connections: connections.map((c) => ({ ...c, usage: summaries[c.id] })),
      models: ai.models(),
      chatgptShareAll: ai.chatgptShareAll,
    };
  });

  // R2-01: the admin page asks apart, so a task model that is gone does not hold up the page (up to ~2.5 s).
  api.get('/admin/ai/task-model-status', async (req) => {
    requireCan(req, 'admin.settings');
    return { status: await ai.taskModelStatus() };
  });

  api.put('/admin/ai/settings', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const input = parse(aiServerSettingsPatchSchema, req.body);
    // Writing suggestions: any enabled chat model (B-19); the pages say when the text leaves the server.
    if (input.ghostText?.modelId && !ai.isGhostChoice(input.ghostText.modelId)) throw badRequest('Für Schreibvorschläge gehen nur aktivierte Chat-Modelle');
    const settings = ai.updateSettings(input);
    users.audit(me.id, 'ai.settings.update', undefined, input);
    // Ask AI switched off: the live channel closes at once (D1), not only at the next heartbeat.
    if (input.enabled === false) ai.events.closeAll();
    return { settings };
  });

  api.post('/admin/ai/connections', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const input = parse(aiConnectionInputSchema, req.body);
    const connection = ai.createConnection(input, me.id);
    users.audit(me.id, 'ai.connection.create', connection.id, { name: input.name, type: input.type, baseUrl: input.baseUrl, ...(connection.sharedAll ? { sharedAll: true } : {}) });
    return { connection };
  });

  api.patch<IdParams>('/admin/ai/connections/:id', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const input = parse(aiConnectionPatchSchema, req.body);
    const connection = await ai.updateConnection(req.params.id, input, me.id);
    // Header values may hold proxy secrets: the audit log only names them.
    users.audit(me.id, 'ai.connection.update', connection.id, { ...input, apiKey: input.apiKey === undefined ? undefined : '***', headers: input.headers === undefined ? undefined : Object.keys(input.headers) });
    return { connection };
  });

  api.delete<IdParams>('/admin/ai/connections/:id', async (req) => {
    const me = requireCan(req, 'admin.settings');
    await ai.deleteConnection(req.params.id);
    users.audit(me.id, 'ai.connection.delete', req.params.id);
    return { ok: true };
  });

  api.post<IdParams>('/admin/ai/connections/:id/test', async (req) => {
    requireCan(req, 'admin.settings');
    const models = await ai.providerModels(req.params.id);
    return { ok: true, count: models.length };
  });

  api.post<IdParams>('/admin/ai/connections/:id/sync', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const r = await ai.syncModels(req.params.id);
    users.audit(me.id, 'ai.models.sync', req.params.id, { added: r.added });
    return r;
  });

  /* ChatGPT plan: sign-in in a new tab, then the admin pastes the address the browser landed on. */
  api.post<IdParams>('/admin/ai/connections/:id/oauth/start', async (req) => {
    const me = requireCan(req, 'admin.settings');
    return ai.oauthStart(req.params.id, me.id);
  });

  api.post<IdParams>('/admin/ai/connections/:id/oauth/complete', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { callbackUrl } = parse(aiOAuthCompleteSchema, req.body);
    const connection = await ai.oauthComplete(req.params.id, callbackUrl, me.id);
    users.audit(me.id, 'ai.connection.signin', connection.id, { email: connection.oauth?.email });
    return { connection };
  });

  api.post<IdParams>('/admin/ai/connections/:id/oauth/logout', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const body = parse(oauthLogoutSchema, req.body ?? undefined);
    const resetClient = !!body?.resetClient;
    const connection = await ai.oauthLogout(req.params.id, resetClient);
    users.audit(me.id, 'ai.connection.signout', connection.id, resetClient ? { resetClient: true } : undefined);
    return { connection };
  });

  /* Claude plan: Claude Code is loaded into the data volume on request; the sign-in runs through its own login. */
  api.get<{ Querystring: { check?: string } }>('/admin/ai/claude-code', async (req) => {
    requireCan(req, 'admin.settings');
    return ai.claude.status(req.query.check === '1');
  });

  api.delete('/admin/ai/claude-code', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const before = (await ai.claude.status()).installed;
    await ai.claudeUninstall();
    users.audit(me.id, 'ai.claudecode.uninstall', undefined, { version: before });
    return ai.claude.status();
  });

  api.post('/admin/ai/claude-code/install', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const before = (await ai.claude.status()).installed;
    // Runs in the background (a few minutes for 250 MB); the page polls the status.
    ai.claude
      .install()
      .version.then((version) => users.audit(me.id, 'ai.claudecode.install', undefined, { from: before, version }))
      .catch(() => {});
    return ai.claude.status();
  });

  api.post<IdParams>('/admin/ai/connections/:id/claude/login/start', async (req) => {
    requireCan(req, 'admin.settings');
    return ai.claudeLoginStart(req.params.id);
  });

  api.post<IdParams>('/admin/ai/connections/:id/claude/login/complete', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { code } = parse(aiClaudeLoginSchema, req.body);
    const connection = await ai.claudeLoginComplete(req.params.id, code);
    users.audit(me.id, 'ai.connection.signin', connection.id, { email: connection.oauth?.email, owner: connection.owner?.id, ...(connection.sharedAll ? { sharedAll: true } : {}) });
    return { connection };
  });

  /** Current limits of the plan through its CLI (Claude: claude.ai's usage page; Gemini: `/usage`). Old path kept. */
  for (const route of ['/admin/ai/connections/:id/cli/usage', '/admin/ai/connections/:id/claude/usage']) {
    api.post<IdParams>(route, async (req) => {
      requireCan(req, 'admin.settings');
      return { connection: await ai.cliUsage(req.params.id) };
    });
  }

  api.post<IdParams>('/admin/ai/connections/:id/claude/logout', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const connection = await ai.claudeLogout(req.params.id);
    users.audit(me.id, 'ai.connection.signout', connection.id);
    return { connection };
  });

  /* Gemini plan (2.32 G): the Antigravity CLI is loaded into the data volume on request (Google's release, SHA-512). */
  api.get<{ Querystring: { check?: string } }>('/admin/ai/antigravity', async (req) => {
    requireCan(req, 'admin.settings');
    return ai.agy.status(req.query.check === '1');
  });

  api.delete('/admin/ai/antigravity', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const before = (await ai.agy.status()).installed;
    await ai.agyUninstall();
    users.audit(me.id, 'ai.antigravity.uninstall', undefined, { version: before });
    return ai.agy.status();
  });

  api.post('/admin/ai/antigravity/install', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const before = (await ai.agy.status()).installed;
    ai.agy
      .install()
      .version.then((version) => users.audit(me.id, 'ai.antigravity.install', undefined, { from: before, version }))
      .catch(() => {});
    return ai.agy.status();
  });

  /** Sign-in of a plan through a CLI (Claude Code or Antigravity): the provider's page, then its code. */
  api.post<IdParams>('/admin/ai/connections/:id/cli/login/start', async (req) => {
    requireCan(req, 'admin.settings');
    return ai.cliLoginStart(req.params.id);
  });

  api.post<IdParams>('/admin/ai/connections/:id/cli/login/complete', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const { code } = parse(aiClaudeLoginSchema, req.body);
    const connection = await ai.cliLoginComplete(req.params.id, code);
    users.audit(me.id, 'ai.connection.signin', connection.id, { email: connection.oauth?.email, owner: connection.owner?.id, ...(connection.sharedAll ? { sharedAll: true } : {}) });
    return { connection };
  });

  api.post<IdParams>('/admin/ai/connections/:id/cli/logout', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const connection = await ai.cliLogout(req.params.id);
    users.audit(me.id, 'ai.connection.signout', connection.id);
    return { connection };
  });

  /** Usage statistics: who used which model how much (no contents). */
  api.get<{ Querystring: { days?: string } }>('/admin/ai/stats', async (req) => {
    requireCan(req, 'admin.settings');
    const days = Number(req.query.days ?? 30);
    return ai.usage(Number.isFinite(days) ? days : 30);
  });

  api.post('/admin/ai/websearch/test', async (req) => {
    requireCan(req, 'admin.settings');
    const body = (req.body ?? {}) as { url?: unknown; engines?: unknown };
    return ai.testWebSearch(typeof body.url === 'string' ? body.url.slice(0, 500) : undefined, typeof body.engines === 'string' ? body.engines.slice(0, 1000) : undefined);
  });

  api.post('/admin/ai/websearch/engines', async (req) => {
    requireCan(req, 'admin.settings');
    const body = (req.body ?? {}) as { url?: unknown };
    return ai.webSearchEngines(typeof body.url === 'string' ? body.url.slice(0, 500) : undefined);
  });

  api.patch<IdParams>('/admin/ai/models/:id', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const input = parse(aiModelPatchSchema, req.body);
    const model = ai.updateModel(req.params.id, input);
    users.audit(me.id, 'ai.model.update', model.id, { ...input, systemPrompt: input.systemPrompt === undefined ? undefined : '…' });
    return { model };
  });

  // A model added by hand (fal.ai, Replicate, names the provider does not list; 2.17.0).
  api.post<IdParams>('/admin/ai/connections/:id/models', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const model = await ai.addModel(req.params.id, parse(aiModelAddSchema, req.body));
    users.audit(me.id, 'ai.model.add', req.params.id, { modelId: model.modelId });
    return { model };
  });
  // ComfyUI workflows (API format): each one is an image model of its connection.
  api.get<IdParams>('/admin/ai/connections/:id/workflows', async (req) => {
    requireCan(req, 'admin.settings');
    return { workflows: ai.workflows(req.params.id) };
  });
  api.post<IdParams>('/admin/ai/connections/:id/workflows', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const me = requireCan(req, 'admin.settings');
    const input = parse(aiComfyWorkflowSchema, req.body);
    const out = ai.addWorkflow(req.params.id, input.name, input.workflow);
    users.audit(me.id, 'ai.workflow.add', req.params.id, { name: input.name });
    return out;
  });
  api.delete<{ Params: { id: string; wid: string } }>('/admin/ai/connections/:id/workflows/:wid', async (req) => {
    const me = requireCan(req, 'admin.settings');
    ai.deleteWorkflow(req.params.id, req.params.wid);
    users.audit(me.id, 'ai.workflow.delete', req.params.id, { workflow: req.params.wid });
    return { ok: true };
  });

  api.delete<IdParams>('/admin/ai/models/:id', async (req) => {
    const me = requireCan(req, 'admin.settings');
    ai.deleteModel(req.params.id);
    users.audit(me.id, 'ai.model.delete', req.params.id);
    return { ok: true };
  });

  /* ---------------- users ---------------- */

  api.get('/ai/config', async (req) => {
    const user = requireAi(req);
    // The sandbox's state (cached 30 s): right after a start it is not known yet, and code would show as unavailable.
    if (ai.sandbox.socket) await ai.sandbox.status();
    return ai.clientConfig(user);
  });

  // `?limit=` (2.24, K1-07): how many of the newest (default 2000, at most 20 000); `more`: there are older ones.
  api.get<{ Querystring: { q?: string; archived?: string; limit?: string } }>('/ai/chats', async (req) => {
    const user = requireAi(req);
    const opts = { archived: req.query.archived === '1', limit: req.query.limit ? Number(req.query.limit) : undefined };
    return { chats: ai.chats(user.id, { ...opts, q: req.query.q }), folders: ai.folders(user.id), ...(req.query.q?.trim() ? {} : { more: ai.chatsMore(user.id, opts) }) };
  });

  // Chats about notes of a vault (AI panel, 2.15.0): only with read access to the vault.
  api.get<{ Querystring: { vaultId?: string } }>('/ai/vault-chats', async (req) => {
    const user = requireAi(req);
    const vaultId = String(req.query.vaultId ?? '');
    if (!vaultId) throw badRequest('vaultId fehlt');
    vaultAccess(s, req, vaultId, 'vault.read');
    return { chats: ai.vaultChats(user.id, vaultId) };
  });

  // Spotlight (8 hits) and the sidebar (2.18.2, Q-47: up to 50, `archived=1` searches the archive).
  api.get<{ Querystring: { q?: string; limit?: string; archived?: string } }>('/ai/search', async (req) => {
    const user = requireAi(req);
    const limit = Number.parseInt(String(req.query.limit ?? ''), 10);
    return { hits: ai.searchChats(user.id, String(req.query.q ?? '').slice(0, 200), Number.isFinite(limit) ? limit : 8, req.query.archived === '1' || req.query.archived === 'true') };
  });

  api.post('/ai/chats', async (req) => {
    const user = requireAi(req);
    return { chat: ai.createChat(user, parse(aiCreateChatSchema, req.body)) };
  });

  // With the goal and the queue (2.22): the client polls this while answers run.
  // `?since=<stamp>` (2.24, K1-06): polling while an answer runs elsewhere gets `{unchanged: true}` as long as the
  // chat, its goal and its queue did not change, instead of every message again. The answer carries the new `stamp`.
  // Readers of a shared chat (2.25, Paket B) get the cleaned view (`chatFor`); of the owner's goal and queue only the
  // state (`readerExtras`).
  api.get<IdParams & { Querystring: { since?: string } }>('/ai/chats/:id', async (req) => {
    const user = requireAi(req);
    const access = ai.chatAccess(user, req.params.id);
    if (!access) throw notFound('Chat nicht gefunden');
    const ownerId = access === 'owner' ? user.id : String(s.db.get<{ user_id: string }>('SELECT user_id FROM ai_chats WHERE id = ?', req.params.id)?.user_id ?? '');
    const decorate = (c: AiChatDTO) => (access === 'owner' ? s.runner.decorate(ownerId, c) : readerExtras(s.runner.decorate(ownerId, c)));
    const extras = decorate({ id: req.params.id } as AiChatDTO);
    const stamp = `${ai.chatStamp(user.id, req.params.id)}.${createHash('sha1').update(JSON.stringify([extras.goal, extras.queue])).digest('base64url').slice(0, 12)}`;
    if (req.query.since && req.query.since === stamp) return { unchanged: true, stamp };
    return { chat: decorate(ai.chatFor(user, req.params.id)), stamp };
  });

  /* ---------------- sharing (2.25, Paket B) ---------------- */

  // Changing share lists: bounded per user (each change recomputes access and may move chats).
  const shareLimit = { config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai-share:${req.auth?.user.id ?? req.ip}` } } };

  /** After a change of a share list: audit, `share.changed` to everyone whose view changed, moved chats to their owners. */
  const shareDone = (user: { id: string }, kind: 'folder' | 'chat', id: string, change: ShareChange) => {
    if (change.added.length || change.changedRole.length) users.audit(user.id, `ai.${kind}.share`, id, { added: change.added, ...(change.changedRole.length ? { role: change.changedRole } : {}) });
    if (change.removed.length) users.audit(user.id, `ai.${kind}.unshare`, id, { removed: change.removed, ...(change.moved.length ? { moved: change.moved.length } : {}) });
    for (const m of change.moved) ai.events.chatChanged(m.chatId, { meta: true });
    ai.events.shareChanged([...new Set([user.id, ...change.affected, ...change.moved.map((m) => m.userId)])], kind === 'folder' ? { folderId: id } : { chatId: id });
  };

  // Whom the caller may share with: active users but the caller, the caller's groups (all groups for group managers).
  api.get('/ai/share-targets', async (req) => ai.sharing.targets(requireAi(req)));
  // "Mit mir geteilt": folders and chats of others the caller may read (`archived=1`: the owners' archived chats).
  api.get<{ Querystring: { archived?: string } }>('/ai/shared', async (req) => ai.shared(requireAi(req).id, { archived: req.query.archived === '1' }));
  api.get<IdParams>('/ai/folders/:id/shares', async (req) => ai.sharing.folderShares(requireAi(req).id, req.params.id));
  /** 2.32 (E): who may read it now and could not before hears of it (users and members of groups). */
  const notifyShared = (user: UserDTO, kind: 'chat' | 'folder', id: string, before: Set<string>) => {
    const now = kind === 'chat' ? ai.events.access.recipientsForChat(id) : ai.events.access.recipientsForFolder(id);
    const fresh = now.filter((u) => u !== user.id && !before.has(u));
    if (!fresh.length) return;
    const name = (kind === 'chat' ? s.db.get<{ title: string }>('SELECT title FROM ai_chats WHERE id = ?', id)?.title : s.db.get<{ name: string }>('SELECT name FROM ai_folders WHERE id = ?', id)?.name) || 'Chat';
    s.notify.notifyMany(fresh, 'share', { title: kind === 'chat' ? NOTIFY_TEXTS.shareChat : NOTIFY_TEXTS.shareFolder, params: { who: user.displayName || user.username, name: name.slice(0, 120) }, link: kind === 'chat' ? `#/ai/${id}` : `#/ai/folder/${id}` });
  };
  api.put<IdParams>('/ai/folders/:id/shares', shareLimit, async (req) => {
    const user = requireAi(req);
    const before = new Set(ai.events.access.recipientsForFolder(req.params.id));
    const change = ai.sharing.setFolderShares(user, req.params.id, parse(aiFolderSharesSchema, req.body).shares);
    shareDone(user, 'folder', req.params.id, change);
    notifyShared(user, 'folder', req.params.id, before);
    return change.dto;
  });
  api.get<IdParams>('/ai/chats/:id/shares', async (req) => ai.sharing.chatShares(requireAi(req).id, req.params.id));
  api.put<IdParams>('/ai/chats/:id/shares', shareLimit, async (req) => {
    const user = requireAi(req);
    const before = new Set(ai.events.access.recipientsForChat(req.params.id));
    const change = ai.sharing.setChatShares(user, req.params.id, parse(aiChatSharesSchema, req.body).shares);
    shareDone(user, 'chat', req.params.id, change);
    notifyShared(user, 'chat', req.params.id, before);
    return change.dto;
  });

  api.patch<IdParams>('/ai/chats/:id', async (req) => {
    const user = requireAi(req);
    const patch = parse(aiUpdateChatSchema, req.body);
    // Moving a chat out of a shared folder ends the readers' access through it (R3-BV05): they hear `share.changed`
    // like after a share removed (the `chat.changed` of the move only reaches who may still read it).
    const before = patch.folderId !== undefined ? ai.events.access.recipientsForChat(req.params.id) : [];
    const chat = ai.updateChat(user.id, req.params.id, patch);
    const lost = before.filter((u) => u !== user.id && !ai.events.access.canReadChat(u, req.params.id));
    if (lost.length) ai.events.shareChanged(lost, { chatId: req.params.id });
    return { chat };
  });

  // `?files=delete` (2.24, "Dateien mit löschen"): the chat's library files that no other chat uses go too.
  api.delete<IdParams & { Querystring: { files?: string } }>('/ai/chats/:id', async (req) => {
    const deleted = ai.deleteChat(requireAi(req).id, req.params.id, { files: req.query.files === 'delete' });
    return { ok: true, ...(deleted.length ? { filesDeleted: deleted.length } : {}) };
  });
  // How many library files the chat has and how many only it uses (2.24: the delete dialog asks only then).
  api.get<IdParams>('/ai/chats/:id/files-count', async (req) => ai.chatFilesCount(requireAi(req).id, req.params.id));

  // Duplicating and forking copy a whole chat (files too): bounded per user (2.25, C1).
  const copyLimit = (name: string) => ({ config: { rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `${name}:${req.auth?.user.id ?? req.ip}` } } });
  api.post<IdParams>('/ai/chats/:id/clone', copyLimit('ai-clone'), async (req) => ({ chat: ai.cloneChat(requireAi(req), req.params.id) }));
  // Keeps a temporary chat (2.26, T1); only the owner (`chatRow`), others get 404.
  api.post<IdParams>('/ai/chats/:id/keep', copyLimit('ai-keep'), async (req) => ({ chat: ai.keepChat(requireAi(req), req.params.id) }));
  // Fork (2.25, C1): the whole visible chat, or with `messageId` the path up to that message. Source: any chat the
  // caller may read (404 otherwise, also for a message of another chat).
  api.post<IdParams>('/ai/chats/:id/fork', copyLimit('ai-fork'), async (req) => {
    const user = requireAi(req);
    const body = parse(aiForkChatSchema, req.body ?? {});
    return { chat: ai.forkChat({ user, sourceChatId: req.params.id, messageId: body.messageId }) };
  });
  // The fork bar (2.25, C1): original and its forks; others' forks only with name and date.
  api.get<IdParams>('/ai/chats/:id/forks', async (req) => ai.chatForks(requireAi(req), req.params.id));

  api.get<IdParams & { Querystring: Record<'you' | 'assistant' | 'locale' | 'tz', unknown> }>('/ai/chats/:id/export', async (req, reply) => {
    const user = requireAi(req);
    // A repeated parameter (?locale=a&locale=b) arrives as an array: only single strings count.
    const q = (k: 'you' | 'assistant' | 'locale' | 'tz', max: number) => {
      const v = req.query[k];
      return typeof v === 'string' ? v.slice(0, max) : undefined;
    };
    // locale and tz (2.18.2, A-5): the time of each message in the user's language and zone.
    const md = ai.exportMarkdown(user.id, req.params.id, { you: q('you', 40) ?? 'Du', assistant: q('assistant', 40) ?? 'Assistent', locale: q('locale', 35), tz: q('tz', 64) });
    return reply.type('text/markdown; charset=utf-8').header('Content-Disposition', 'attachment; filename="chat.md"').send(md);
  });

  const noteContext = (req: FastifyRequest, c: AiNoteContextInput | undefined) => noteContextFor(s, requireCan(req, 'ai.use'), req.auth?.sessionId ?? null, c);

  api.post<IdParams>('/ai/chats/:id/messages', async (req, reply) => {
    const user = requireAi(req);
    const input = parse(aiSendMessageSchema, req.body);
    const context = await noteContext(req, input.context);
    // Notes and folders picked as context (2.19, K1): read now with the user's rights, protected ones left out.
    const contexts = await notesContextFor(s, user, req.auth?.sessionId ?? null, input.notes, ai.noteBudget(user, req.params.id, input.modelId));
    // 2.22 (S-87): never two answers at once in one chat – while one runs (or a goal, the queue or a scheduled run
    // holds the chat) the client queues the question or interrupts. Checked right before sending (no await between).
    // Not for "regenerate" (the arena's comparison runs beside its pair on purpose) or the live mode (sends itself).
    if (ai.chatBusy(req.params.id)) {
      ai.chat(user.id, req.params.id); // another user's chat: 404, not 409
      throw chatBusyError();
    }
    return stream(req, reply, ai.send(user, req.params.id, { ...input, context, contexts }));
  });

  // The note menu of the chat input (`@`, `[[`, 2.19 K1) and the knowledge picker: notes and folders of the user's
  // vaults by name (the panel's vault first); read-protected ones are listed as locked and never taken.
  api.get<{ Querystring: { q?: unknown; vaultId?: unknown } }>('/ai/note-picks', async (req) => {
    const user = requireAi(req);
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '';
    const scope = typeof req.query.vaultId === 'string' ? req.query.vaultId.slice(0, 64) : undefined;
    return { items: ai.vaultKnowledge ? await pickNotes(ai.vaultKnowledge, user, q, scope) : [] };
  });

  // Text actions on a selection in a note (2.15.0): streamed, nothing stored.
  api.post('/ai/transform', async (req, reply) => {
    const user = requireAi(req);
    const input = parse(aiTransformSchema, req.body);
    // The text of a read-protected note never goes to a model (S-67, like the context of a question).
    const { path } = noteForAi(s, user, req.auth?.sessionId ?? null, input.vaultId, input.path);
    const ctrl = new AbortController();
    // A writing suggestion (2.19, K9): never in a protected note at all (also write-only protections), own limit.
    if (input.ghost) {
      if (input.action !== 'continue') throw badRequest('Schreibvorschläge setzen nur den Text fort');
      if (s.protections.lockChecker(input.vaultId, null, 'write')(path)) throw badRequest('Geschützte Notizen gehen nicht an die KI');
      return writeSse<AiTransformEvent>(req, reply, ai.ghost(user, input, noteTitle(path), ctrl.signal), { onClose: () => ctrl.abort() });
    }
    // Tags and a title for the note (2.19, K5): its title, the vault's tags (most used first; none only protected notes
    // carry) and the note's own tags go with it.
    const note = input.action === 'tags' || input.action === 'title' ? noteSuggestContext(s, input.vaultId, path) : undefined;
    const events = ai.transform(user, input, ctrl.signal, note);
    await writeSse<AiTransformEvent>(req, reply, events, { onClose: () => ctrl.abort() });
  });

  api.post<IdParams>('/ai/messages/:id/regenerate', async (req, reply) => {
    const user = requireAi(req);
    const input = parse(aiRegenerateSchema, req.body ?? {});
    // 409 chat_busy while the chat is busy (2.24, K1-09; a comparison only while a goal, the queue or a run holds it).
    return stream(req, reply, ai.regenerate(user, req.params.id, input.modelId, { compare: input.compare, exclusive: true }));
  });

  api.post<IdParams>('/ai/messages/:id/stop', async (req) => ({ ok: ai.stop(requireAi(req).id, req.params.id) }));
  // A tool call waits for the user's OK (approval card in the answer).
  api.post<IdParams>('/ai/messages/:id/tool-approval', async (req) => {
    const { callId, decision } = parse(aiToolApprovalSchema, req.body);
    ai.decideTool(requireAi(req).id, req.params.id, callId, decision);
    return { ok: true };
  });
  // The model asks the user (`ask_user`, 2.20): the answer of the form card, or "Überspringen".
  api.post<IdParams>('/ai/messages/:id/ask-answer', async (req) => {
    const { callId, skipped, values } = parse(aiAskAnswerSchema, req.body);
    ai.answerAsk(requireAi(req).id, req.params.id, callId, { skipped, values });
    return { ok: true };
  });
  // The values of an interactive view of an answer (2.20), kept for reloads.
  api.put<IdParams>('/ai/messages/:id/ui-state', async (req) => {
    const { block, state } = parse(aiUiStateSchema, req.body);
    return { uiState: ai.saveUiState(requireAi(req).id, req.params.id, block, state) };
  });
  // "Bearbeiten lassen" (2.20): the model changes a view as asked; the versions stay with the answer.
  api.post<IdParams>('/ai/messages/:id/ui-edit', async (req, reply) => {
    const user = requireAi(req);
    const input = parse(aiUiEditSchema, req.body);
    // The user went away: the model stops too.
    const ctrl = new AbortController();
    reply.raw.once('close', () => !reply.raw.writableEnded && ctrl.abort());
    return { extra: await ai.editUiBlock(user, req.params.id, input, ctrl.signal) };
  });
  api.put<IdParams>('/ai/messages/:id/ui-version', async (req) => {
    const { block, current } = parse(aiUiVersionSchema, req.body);
    return { extra: ai.switchUiVersion(requireAi(req).id, req.params.id, block, current) };
  });
  api.get('/ai/tool-grants', async (req) => ({ grants: ai.toolGrants(requireAi(req)) }));
  api.get<IdParams>('/ai/chats/:id/files', async (req) => ({ files: ai.chatFiles(requireAi(req).id, req.params.id) }));
  api.delete<{ Params: { id: string; fileId: string } }>('/ai/chats/:id/files/:fileId', async (req) => {
    ai.deleteChatFile(requireAi(req).id, req.params.id, req.params.fileId);
    return { ok: true };
  });
  api.get<IdParams & { Querystring: { path?: string } }>('/ai/chats/:id/workspace/file', async (req, reply) => {
    const f = ai.workspaceFile(requireAi(req).id, req.params.id, String(req.query.path ?? ''));
    reply.header('Content-Disposition', `attachment; filename="${f.name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    reply.header('X-Content-Type-Options', 'nosniff');
    return reply.type('application/octet-stream').send(f.data);
  });
  api.delete<IdParams & { Querystring: { path?: string } }>('/ai/chats/:id/workspace', async (req) => {
    ai.deleteWorkspaceFile(requireAi(req).id, req.params.id, req.query.path || undefined);
    return { ok: true };
  });
  api.get<IdParams>('/ai/chats/:id/tool-grants', async (req) => ({ grants: ai.chatToolGrants(requireAi(req), req.params.id) }));
  api.delete<IdParams & { Querystring: { source?: string; tool?: string } }>('/ai/chats/:id/tool-grants', async (req) => {
    ai.revokeChatToolGrant(requireAi(req).id, req.params.id, req.query.source, req.query.tool);
    return { ok: true };
  });
  api.delete<{ Querystring: { source?: string; tool?: string } }>('/ai/tool-grants', async (req) => {
    ai.revokeToolGrant(requireAi(req).id, req.query.source, req.query.tool);
    return { ok: true };
  });

  api.patch<IdParams>('/ai/messages/:id', async (req) => {
    const user = requireAi(req);
    return { message: ai.editMessage(user.id, req.params.id, parse(aiEditMessageSchema, req.body).content) };
  });

  /* helpers (2.32, F): the user's own profiles; their models are checked at saving and again at every call */
  api.get('/ai/helpers', async (req) => ({ helpers: ai.helpers.list(requireAi(req)) }));
  api.post('/ai/helpers', async (req) => ({ helper: ai.helpers.create(requireAi(req), parse(aiHelperInputSchema, req.body)) }));
  api.patch<IdParams>('/ai/helpers/:id', async (req) => ({ helper: ai.helpers.update(requireAi(req), req.params.id, parse(aiHelperPatchSchema, req.body)) }));
  api.delete<IdParams>('/ai/helpers/:id', async (req) => {
    ai.helpers.remove(requireAi(req).id, req.params.id);
    return { ok: true };
  });

  /* memory: only with the server's memory switched on */
  const requireMemory = (req: FastifyRequest) => {
    const user = requireAi(req);
    if (!ai.settings().memory) throw forbidden('Das Gedächtnis ist deaktiviert');
    return user;
  };
  api.get('/ai/memories', async (req) => ({ memories: ai.memories(requireMemory(req).id) }));
  api.post('/ai/memories', async (req) => ({ memory: await ai.addMemory(requireMemory(req), parse(aiMemorySchema, req.body)) }));
  // Sorts the whole memory into categories with the task model (2.21, "Einsortieren").
  api.post('/ai/memories/sort', async (req) => ai.sortMemories(requireMemory(req)));
  api.patch<IdParams>('/ai/memories/:id', async (req) => ({ memory: ai.updateMemory(requireMemory(req).id, req.params.id, parse(aiMemoryPatchSchema, req.body)) }));
  api.delete<IdParams>('/ai/memories/:id', async (req) => {
    ai.deleteMemory(requireMemory(req).id, req.params.id);
    return { ok: true };
  });
  api.delete('/ai/memories', async (req) => {
    ai.clearMemories(requireMemory(req).id);
    return { ok: true };
  });
  // Own categories of the memory (2.24): the list holds the fixed ones too; only own ones can be changed (owner only).
  api.get('/ai/memory-categories', async (req) => ({ categories: ai.memoryCategories(requireMemory(req).id) }));
  api.post('/ai/memory-categories', async (req) => ({ category: ai.addMemoryCategory(requireMemory(req).id, parse(aiMemoryCategorySchema, req.body)) }));
  api.patch<IdParams>('/ai/memory-categories/:id', async (req) => ({ category: ai.updateMemoryCategory(requireMemory(req).id, req.params.id, parse(aiMemoryCategoryPatchSchema, req.body)) }));
  api.delete<IdParams>('/ai/memory-categories/:id', async (req) => ai.deleteMemoryCategory(requireMemory(req).id, req.params.id));

  api.get('/ai/folders', async (req) => ({ folders: ai.folders(requireAi(req).id) }));
  api.post('/ai/folders', async (req) => {
    const user = requireAi(req);
    const input = parse(aiFolderSchema, req.body);
    return { folder: ai.createFolder(user, input.name, input.sort, input.settings) };
  });
  api.put('/ai/folders/order', async (req) => ({ folders: ai.reorderFolders(requireAi(req).id, parse(aiFolderOrderSchema, req.body).ids) }));
  api.patch<IdParams>('/ai/folders/:id', async (req) => ({ folder: ai.updateFolder(requireAi(req), req.params.id, parse(aiFolderPatchSchema, req.body)) }));
  api.delete<IdParams>('/ai/folders/:id', async (req) => {
    const user = requireAi(req);
    // Who saw the folder (2.25, Paket B): members hear that it is gone; their chats in it go to "ohne Ordner" (SET NULL).
    const readers = ai.folderAccess(user, req.params.id) === 'owner' ? ai.events.access.recipientsForFolder(req.params.id) : [];
    ai.deleteFolder(user.id, req.params.id);
    if (readers.length > 1) ai.events.shareChanged(readers, { folderId: req.params.id });
    return { ok: true };
  });
  // The fixed knowledge of a folder (2.19, K3): notes, folders and files every chat in it gets with each question.
  const knowledgeOf = () => {
    if (!ai.folderKnowledge) throw notFound('Nicht verfügbar');
    return ai.folderKnowledge;
  };
  api.get<IdParams>('/ai/folders/:id/knowledge', async (req) => knowledgeOf().list(requireAi(req), req.params.id));
  api.post<IdParams>('/ai/folders/:id/knowledge', async (req) => {
    const user = requireAi(req);
    const input = parse(aiFolderKnowledgeAddSchema, req.body);
    // A vault the user is no member of: 404 like the API (423 for the locked archive); also for a whole vault (2.23).
    if (input.kind !== 'file') vaultAccess(s, req, input.vaultId, 'vault.read');
    return knowledgeOf().add(user, req.params.id, input);
  });
  // The vaults for "Ganzer Vault …" (2.23): readable ones with their searchable notes, the added ones marked.
  api.get<IdParams>('/ai/folders/:id/knowledge/vaults', async (req) => ({ items: await knowledgeOf().vaultPicks(requireAi(req), req.params.id) }));
  api.delete<{ Params: { id: string; itemId: string } }>('/ai/folders/:id/knowledge/:itemId', async (req) => knowledgeOf().remove(requireAi(req), req.params.id, req.params.itemId));
  // The knowledge of a single chat (2.24, "Wissen für diesen Chat"): vaults, folders and notes (no files); owner only.
  api.get<IdParams>('/ai/chats/:id/knowledge', async (req) => knowledgeOf().listChat(requireAi(req), req.params.id));
  api.post<IdParams>('/ai/chats/:id/knowledge', async (req) => {
    const user = requireAi(req);
    const input = parse(aiFolderKnowledgeAddSchema, req.body);
    // The chat first (someone else's: 404 before anything about the vault is told).
    if (!s.db.get('SELECT 1 FROM ai_chats WHERE id = ? AND user_id = ?', req.params.id, user.id)) throw notFound('Chat nicht gefunden');
    if (input.kind !== 'file') vaultAccess(s, req, input.vaultId, 'vault.read');
    return knowledgeOf().addChat(user, req.params.id, input);
  });
  api.get<IdParams>('/ai/chats/:id/knowledge/vaults', async (req) => ({ items: await knowledgeOf().chatVaultPicks(requireAi(req), req.params.id) }));
  // R2-F07: the vault picker of a new chat (its knowledge waits in the input and is added once the chat exists).
  api.get('/ai/knowledge/vaults', async (req) => ({ items: await knowledgeOf().draftVaultPicks(requireAi(req)) }));
  api.delete<{ Params: { id: string; itemId: string } }>('/ai/chats/:id/knowledge/:itemId', async (req) => knowledgeOf().removeChat(requireAi(req), req.params.id, req.params.itemId));

  api.get('/ai/presets', async (req) => ({ presets: ai.presets(requireAi(req).id) }));
  api.post('/ai/presets', async (req) => ({ preset: ai.savePreset(requireAi(req).id, null, parse(aiPresetSchema, req.body)) }));
  api.put('/ai/presets/order', async (req) => ({ presets: ai.reorderPresets(requireAi(req).id, parse(aiPresetOrderSchema, req.body).ids) }));
  api.patch<IdParams>('/ai/presets/:id', async (req) => ({ preset: ai.savePreset(requireAi(req).id, req.params.id, parse(aiPresetPatchSchema, req.body)) }));
  api.delete<IdParams>('/ai/presets/:id', async (req) => {
    ai.deletePreset(requireAi(req).id, req.params.id);
    return { ok: true };
  });

  /* ---------------- pictures (2.17.0) ---------------- */

  /** Image generation must be on (and Ask AI). */
  const requireImages = (req: FastifyRequest) => {
    const user = requireAi(req);
    if (!ai.settings().imageGen.enabled) throw forbidden('Die Bildgenerierung ist ausgeschaltet');
    return user;
  };

  // A picture without a chat (editor, mask editor, gallery): streamed progress, then the stored pictures.
  api.post('/ai/images', { bodyLimit: 30 * 1024 * 1024 }, async (req, reply) => {
    const user = requireImages(req);
    const input = parse(aiImageRequestSchema, req.body);
    // A description taken from a note ("Bild daraus erzeugen …"): not from a read-protected one (S-67).
    if (input.note) noteForAi(s, user, req.auth?.sessionId ?? null, input.note.vaultId, input.note.path);
    let vaultInput = null;
    if (input.vaultRef) {
      // A picture of a vault: read with the user's rights (and not behind a password protection).
      vaultAccess(s, req, input.vaultRef.vaultId, 'vault.read');
      const refPath = vaultFilePath(input.vaultRef.path);
      assertPathAccess(s, req, input.vaultRef.vaultId, refPath, 'read');
      let data: Buffer;
      try {
        data = await s.fsx.readBuffer(input.vaultRef.vaultId, refPath);
      } catch {
        throw notFound('Datei nicht gefunden');
      }
      const kind = sniffImageType(data);
      if (!kind) throw badRequest('Nur PNG, JPEG und WebP lassen sich bearbeiten');
      vaultInput = { data, mime: `image/${kind}`, name: input.vaultRef.path.split('/').pop() ?? 'bild.png' };
    }
    const ctrl = new AbortController();
    const events = ai.imageRequest(user, input, vaultInput, ctrl.signal);
    await writeSse<AiImageEvent>(req, reply, events, { ping: true, onClose: () => ctrl.abort() });
  });

  api.get<{ Querystring: { cursor?: string; q?: string; model?: string } }>('/ai/images', async (req) => {
    const user = requireImages(req);
    return ai.gallery(user.id, { cursor: req.query.cursor || undefined, q: req.query.q || undefined, modelId: req.query.model || undefined });
  });
  // A picture without prompt (an upload, a file of code; 2.23): null instead of a 404 – it is no error of the large view.
  api.get<IdParams>('/ai/images/:id', async (req) => {
    const user = requireAi(req);
    // A picture in a chat shared with the caller (2.25, Paket B) is read as its owner's.
    const owner = ai.fileReader(user, req.params.id) ?? user.id;
    try {
      const image = ai.images.image(owner, req.params.id);
      if (owner === user.id) return { image };
      // A reader (R3-BV02): prompt and parameters only when the picture was made in a chat they may read (there they
      // see the prompt anyway); a picture made elsewhere – another chat, the gallery – and used here from the library
      // keeps its prompt private. The picture it was made from stays out (like `image.inputs` in the cleaned view).
      if (!image.chatId || !ai.chatAccess(user, image.chatId)) return { image: null };
      return { image: { ...image, sourceId: null } };
    } catch (e) {
      if (ai.fileData(owner, req.params.id).kind === 'image') return { image: null };
      throw e;
    }
  });
  api.delete<IdParams>('/ai/images/:id', async (req) => {
    ai.deleteImage(requireAi(req).id, req.params.id);
    return { ok: true };
  });

  // A picture of the AI – or since 2.23 any file of the library (original bytes) – into a vault (attachment folder of
  // the note, optionally embedded in it).
  api.post<IdParams>('/ai/files/:id/save', async (req) => {
    const user = requireAi(req);
    const input = parse(aiSaveImageSchema, req.body);
    const f = ai.fileData(user.id, req.params.id);
    const picture = f.kind === 'image';
    vaultAccess(s, req, input.vaultId, 'vault.write');
    const settings = await s.workspace.config.settings(input.vaultId);
    await s.workspace.tree(input.vaultId);
    const existing = new Set(s.workspace.allPaths(input.vaultId));
    const ext = picture ? (f.mime === 'image/jpeg' ? 'jpg' : f.mime.split('/')[1] || 'png') : (f.name.match(/\.([A-Za-z0-9]{1,10})$/)?.[1] ?? '');
    const known = picture ? /\.(png|jpe?g|webp)$/i : /\.[A-Za-z0-9]{1,10}$/;
    const wanted = input.name ? (known.test(input.name) || !ext ? input.name : `${input.name}.${ext}`) : f.name;
    // Paths as the file layer sees them ("/A//B" is "A/B"): the lock checks must see the same.
    const notePath = input.notePath ? vaultFilePath(input.notePath) : undefined;
    const folder = input.folder !== undefined && input.folder.trim() !== '' ? vaultFilePath(input.folder) : input.folder;
    const target = vaultFilePath(ai.imageTarget(settings.files, wanted, existing, { folder, notePath }));
    const embed = !!input.embed && !!notePath && isMarkdown(notePath);
    // Both checks before anything is written (no picture left behind when the note is locked).
    assertPathAccess(s, req, input.vaultId, target, 'write');
    if (embed) assertPathAccess(s, req, input.vaultId, notePath!, 'write');
    await s.workspace.uploadFile(input.vaultId, target, f.data);
    let embedded = false;
    if (embed && notePath) {
      const text = await s.workspace.readText(input.vaultId, notePath);
      if (text !== null) {
        // In the vault's link format (shortest: the name, the path only when it is not unique – like Obsidian).
        const { linkFormat, useWikilinks } = settings.files;
        const link = fileLink(target, { fromPath: notePath, allPaths: [...existing, target], linkFormat, useWikilinks, embed: true });
        await s.workspace.setText(input.vaultId, notePath, `${text.trimEnd()}\n\n${link}\n`);
        embedded = true;
      }
    }
    users.audit(user.id, picture ? 'ai.image.save' : 'ai.file.save', input.vaultId, { path: target });
    return { path: target, embedded };
  });

  // `temporary=1`: for a temporary chat – not checked against the library's space (F1-12; `send` checks it should
  // the file go into a normal chat after all).
  api.post<{ Querystring: { name?: string; temporary?: string } }>('/ai/files', { bodyLimit: 101 * 1024 * 1024 }, async (req) => {
    const user = requireAi(req);
    if (!Buffer.isBuffer(req.body)) throw badRequest('Erwarte application/octet-stream');
    return { file: await ai.upload(user, String(req.query.name ?? 'Datei'), req.body, { temporary: req.query.temporary === '1' }) };
  });

  // Pages are loaded by the server: limited per user.
  api.post('/ai/files/url', { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `ai-url:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
    const user = requireAi(req);
    return { file: await ai.attachUrl(user, parse(aiFetchUrlSchema, req.body).url) };
  });

  api.get<IdParams>('/ai/files/:id', async (req, reply) => {
    const user = requireAi(req);
    // Own files, and files attached in a chat the caller may read (2.25, Paket B); anything else 404.
    const f = ai.fileData(ai.fileReader(user, req.params.id) ?? user.id, req.params.id);
    reply.header('Cache-Control', 'private, max-age=86400');
    // Files made by tools (scripts) and original uploads are only downloaded, never shown in the browser.
    if (f.kind !== 'image') reply.header('Content-Disposition', `attachment; filename="${f.name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox");
    return reply.type(f.mime).send(f.data);
  });
}

/**
 * The owner's goal and queue as a reader sees them (2.25, Paket B): only the state (2.25.1, D2: with the round plan and
 * whether each round's check said reached, without the reasons). The goal's text, its progress note,
 * summary and allowed tools are the owner's instructions (like the chat's instructions, which readers never get), and
 * queued questions are not sent yet (drafts) – what the goal and queue send shows up as messages anyway.
 */
function readerExtras(c: AiChatDTO): AiChatDTO {
  const g = c.goal;
  return {
    ...c,
    goal: g
      ? {
          chatId: g.chatId,
          goal: '',
          status: g.status,
          turnsUsed: g.turnsUsed,
          maxTurns: g.maxTurns,
          summary: '',
          createdAt: g.createdAt,
          updatedAt: g.updatedAt,
          // 2.25.1 (D2, S-203): the plan (its foci show up as the rounds' questions anyway) and whether each round was
          // reached – not the checker's reasons (they quote the owner's tool results and progress note).
          plan: g.plan ?? [],
          checks: (g.checks ?? []).map((c) => ({ turn: c.turn, reached: c.reached, ...(c.blocked ? { blocked: true } : {}), reason: '', source: c.source, at: c.at })),
          ...(g.focus !== undefined ? { focus: g.focus } : {}),
        }
      : (g ?? null),
    queue: { items: [], held: !!c.queue?.held },
  };
}

/**
 * Streams an answer as server-sent events. The generation continues when the client goes away
 * (the answer is stored and shows up on the next load); only "stop" ends it early.
 */
export function stream(req: FastifyRequest, reply: FastifyReply, run: { userMessage: AiMessageDTO | null; answer: AiMessageDTO; stream: AsyncGenerator<AiStreamEvent> }) {
  return writeSse<AiStreamEvent>(req, reply, run.stream, { first: { type: 'meta', userMessage: run.userMessage, message: run.answer }, ping: true });
}

/**
 * Writes `events` as server-sent events on the hijacked reply. `first` goes out before them, `ping` keeps a quiet
 * stream open (proxies), `onClose` runs when the client goes away. A failure ends the stream with an error event.
 */
async function writeSse<E extends { type: string }>(req: FastifyRequest, reply: FastifyReply, events: AsyncIterable<E>, o: { first?: E; ping?: boolean; onClose?: () => void }) {
  reply.hijack();
  const res = reply.raw;
  // Headers set by hooks (CORS for the native apps) are not written by Fastify once the reply is hijacked.
  for (const [k, v] of Object.entries(reply.getHeaders())) if (v !== undefined) res.setHeader(k, v as string);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });
  let open = true;
  res.on('close', () => {
    open = false;
    o.onClose?.();
  });
  const send = (ev: E) => {
    if (open) res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };
  if (o.first) send(o.first);
  const ping = o.ping ? setInterval(() => open && res.write(': ping\n\n'), 15_000) : null;
  try {
    for await (const ev of events) send(ev);
  } catch (e) {
    req.log.error(e);
    send({ type: 'error', message: 'Interner Fehler' } as unknown as E);
  } finally {
    if (ping) clearInterval(ping);
    if (open) res.end();
  }
}
