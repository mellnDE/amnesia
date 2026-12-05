// Connections to model providers: storage, API keys, the ChatGPT plan (OAuth) and the Claude plan (Claude Code CLI).
import crypto from 'node:crypto';
import { CHATGPT_IMAGE_MODEL, isCliPlan, isImageOnlyType, isPlanConnection, type AiConnectionDTO, type AiConnectionInput, type AiOAuthInfo, type AiPlanLimits, type AiProviderType, type AiRateLimits } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, notFound } from '../../errors.js';
import { newId } from '../users.js';
import { parseJson } from './ai-util.js';
import { connectionAccess } from './model-access.js';
import { ChatgptOAuth, parseCallback, REFRESH_MARGIN_MS, type ChatgptTokens } from './chatgpt-oauth.js';
import { AGY_KNOWN_MODELS, AGY_LIMIT, AGY_REAUTH, type Antigravity } from './antigravity.js';
import { CLAUDE_LIMIT, CLAUDE_REAUTH, fallbackModels, mergeLimits, type ClaudeCode } from './claude-code.js';
import { listImageModels } from './images/index.js';
import { listModels, ProviderError, type ConnectionConfig, type ProviderModel } from './providers.js';
import type { Secrets } from './secrets.js';
import { fetchPublic } from './web.js';

const UUID_V4_HOST_RE = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CHATGPT_REAUTH_CODES = new Set([
  'reauth',
  'invalid_token',
  'invalid_api_key',
  'subscription_sharing_invalid_user',
  'subscription_sharing_v2_invalid_user',
  'chatpass_v2_scope_not_authorized',
  'chatpass_v2_invalid_authorization_context',
]);

/** What a plan connection keeps besides its credentials (`oauth_json`). */
type OauthMeta = { clientId: string | null; email: string; sub: string; connectedAt: string | null; limitHitAt: string | null; reauth: boolean; plan: string; limits: AiPlanLimits | null };

export class AiConnections {
  readonly chatgpt: ChatgptOAuth;
  /** Running token refreshes per ChatGPT connection (refresh tokens rotate: only one at a time). */
  private refreshing = new Map<string, Promise<string>>();

  constructor(
    private db: Database,
    private secrets: Secrets,
    private claude: ClaudeCode,
    chatgptAuthUrl: string,
    /** Gemini plan through the Antigravity CLI (2.32 G). */
    readonly agy: Antigravity | null = null,
    /** Test mode only: allows sharing a ChatGPT connection with everyone (`AI_CHATGPT_SHARE_ALL=1`). */
    readonly chatgptShareAll = false,
  ) {
    this.chatgpt = new ChatgptOAuth(chatgptAuthUrl, () => this.hostId());
  }

  dto(r: Row): AiConnectionDTO {
    const key = this.secrets.decrypt(r.api_key_enc);
    const oauth = r.type === 'chatgpt';
    const plan = isPlanConnection(r.type);
    // Plans through a CLI (Claude Code, Antigravity) belong to one user.
    const claude = isCliPlan(r.type);
    const owner = r.owner_id ? this.db.get<{ id: string; display_name: string; username: string }>('SELECT id, display_name, username FROM users WHERE id = ?', r.owner_id) : null;
    const rateLimits = this.oauthMeta(r).limits?.rateLimits ?? null;
    return {
      id: r.id,
      name: r.name,
      type: r.type,
      baseUrl: r.base_url,
      enabled: !!r.enabled,
      hasKey: !!key,
      // ChatGPT: the stored "key" holds the tokens – nothing of it leaves the server.
      keyHint: key && !oauth ? `…${key.slice(-4)}` : '',
      headers: parseJson(r.headers_json, {}),
      modelCount: (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_models WHERE connection_id = ?', r.id)?.n ?? 0) as number,
      createdAt: r.created_at,
      oauth: oauth ? this.oauthInfo(r, !!key) : claude ? this.claudeInfo(r) : null,
      owner: owner ? { id: owner.id, name: owner.display_name || owner.username } : null,
      ownerId: r.owner_id ?? null,
      sharedAll: plan && !!r.shared_all,
      ...(rateLimits ? { rateLimits } : {}),
      ...connectionAccess(this.db, r.id),
    };
  }

  list(): AiConnectionDTO[] {
    return this.db.all('SELECT * FROM ai_connections ORDER BY created_at').map((r) => this.dto(r));
  }

  row(id: string): Row {
    const r = this.db.get('SELECT * FROM ai_connections WHERE id = ?', id);
    if (!r) throw notFound('Verbindung nicht gefunden');
    return r;
  }

  /** How to reach a connection; ChatGPT connections get a fresh access token. */
  async config(r: Row, opts?: { forceRefresh?: boolean }): Promise<ConnectionConfig> {
    if (r.type === 'claude-code') {
      const id = r.id as string;
      const onLimits = (info: Record<string, unknown>) => {
        const row = this.db.get('SELECT * FROM ai_connections WHERE id = ?', id);
        if (row) this.setOauthMeta(id, { limits: mergeLimits(this.oauthMeta(row).limits, info) });
      };
      return { type: 'claude-code', baseUrl: r.base_url, apiKey: null, headers: {}, local: { stream: (req, signal) => this.claude.stream(id, req, signal, onLimits) } };
    }
    if (r.type === 'antigravity') {
      const id = r.id as string;
      const agy = this.requireAgy();
      return { type: 'antigravity', baseUrl: r.base_url, apiKey: null, headers: {}, local: { stream: (req, signal) => agy.stream(id, req, signal) } };
    }
    const ownerAdmin = r.owner_id ? Boolean(this.db.get<{ is_admin: number }>('SELECT is_admin FROM users WHERE id = ?', r.owner_id)?.is_admin) : true;
    const guarded = Boolean(r.owner_id && !ownerAdmin && !isPlanConnection(r.type));
    const apiKey = r.type === 'chatgpt' ? await this.chatgptToken(r, opts?.forceRefresh) : this.secrets.decrypt(r.api_key_enc);
    return { type: r.type as AiProviderType, baseUrl: r.base_url, apiKey, headers: parseJson(r.headers_json, {}), ...(guarded ? { guarded: true } : {}) };
  }

  /* ---------------- ChatGPT plan (Sign in with ChatGPT) ---------------- */

  /** Stable id of this server towards OpenAI (one per installation; must be urn:uuid:<UUIDv4>). */
  private hostId(): string {
    // Values in `settings` are JSON (the server settings read them all).
    const known = parseJson<string | null>(this.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'ai.hostId'")?.value, null);
    if (known && UUID_V4_HOST_RE.test(known)) return known;
    const next = `urn:uuid:${crypto.randomUUID()}`;
    this.db.run("INSERT INTO settings(key, value) VALUES ('ai.hostId', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(next));
    return next;
  }

  private oauthMeta(r: Row): OauthMeta {
    return { clientId: null, email: '', sub: '', connectedAt: null, limitHitAt: null, reauth: false, plan: '', limits: null, ...parseJson(r.oauth_json, {}) };
  }

  private setOauthMeta(id: string, patch: Partial<OauthMeta>) {
    const r = this.row(id);
    this.db.run('UPDATE ai_connections SET oauth_json = ? WHERE id = ?', JSON.stringify({ ...this.oauthMeta(r), ...patch }), id);
  }

  private oauthInfo(r: Row, signedIn: boolean): AiOAuthInfo {
    const m = this.oauthMeta(r);
    return {
      status: signedIn ? 'connected' : m.reauth ? 'reauth' : 'signed_out',
      email: m.email,
      connectedAt: signedIn ? m.connectedAt : null,
      limitHitAt: signedIn ? m.limitHitAt : null,
      ...(signedIn && m.limits ? { limits: m.limits } : {}),
    };
  }

  /** Claude Code: the sign-in as last seen (kept in oauth_json; Claude Code holds the credentials itself). */
  private claudeInfo(r: Row): AiOAuthInfo {
    const m = this.oauthMeta(r);
    const signedIn = !!m.connectedAt && !m.reauth;
    return { status: signedIn ? 'connected' : m.reauth ? 'reauth' : 'signed_out', email: m.email, connectedAt: signedIn ? m.connectedAt : null, limitHitAt: signedIn ? m.limitHitAt : null, limits: signedIn ? m.limits : null, plan: m.plan };
  }

  requireAgy(): Antigravity {
    if (!this.agy) throw badRequest('Die Antigravity CLI ist auf diesem Server nicht verfügbar');
    return this.agy;
  }

  /** The CLI of a plan connection (Claude Code or Antigravity). */
  private cliRow(id: string): Row {
    const r = this.row(id);
    if (!isCliPlan(r.type)) throw badRequest('Keine Abo-Verbindung über eine CLI');
    return r;
  }

  private cliOf(type: string): ClaudeCode | Antigravity {
    return type === 'antigravity' ? this.requireAgy() : this.claude;
  }

  /** Starts the sign-in of a plan through a CLI: the address of the provider's page (2.32 G: both CLIs). */
  async cliLoginStart(id: string): Promise<{ url: string }> {
    const r = this.cliRow(id);
    return { url: await this.cliOf(r.type).loginStart(id) };
  }

  /** Hands the code from the provider's page to the CLI. */
  async cliLoginComplete(id: string, code: string): Promise<AiConnectionDTO> {
    const r = this.cliRow(id);
    const auth = await this.cliOf(r.type).loginComplete(id, code);
    this.setOauthMeta(id, { email: auth.email, plan: auth.plan, connectedAt: now(), limitHitAt: null, reauth: false, limits: null });
    return this.dto(this.row(id));
  }

  async cliLogout(id: string): Promise<AiConnectionDTO> {
    const r = this.cliRow(id);
    await this.cliOf(r.type).logout(id);
    this.setOauthMeta(id, { email: '', plan: '', connectedAt: null, limitHitAt: null, reauth: false, limits: null });
    return this.dto(this.row(id));
  }

  /** The Antigravity CLI leaves the server: every Gemini plan connection is signed out (connections and models stay). */
  async agyUninstall() {
    const rows = this.db.all<{ id: string }>("SELECT id FROM ai_connections WHERE type = 'antigravity'");
    await this.requireAgy().uninstall(rows.map((r) => r.id));
    for (const r of rows) this.setOauthMeta(r.id, { email: '', plan: '', connectedAt: null, limitHitAt: null, reauth: false, limits: null });
  }

  private claudeRow(id: string): Row {
    const r = this.row(id);
    if (r.type !== 'claude-code') throw badRequest('Keine Claude-Code-Verbindung');
    return r;
  }

  /** Starts the sign-in of a Claude Code connection: the address of Anthropic's page. */
  async claudeLoginStart(id: string): Promise<{ url: string }> {
    this.claudeRow(id);
    return { url: await this.claude.loginStart(id) };
  }

  /** Hands the code from Anthropic's page to Claude Code. */
  async claudeLoginComplete(id: string, code: string): Promise<AiConnectionDTO> {
    this.claudeRow(id);
    const auth = await this.claude.loginComplete(id, code);
    this.setOauthMeta(id, { email: auth.email, plan: auth.plan, connectedAt: now(), limitHitAt: null, reauth: false, limits: null });
    return this.dto(this.row(id));
  }

  /**
   * Fetches the plan's limits through the CLI (no answer needed, nothing of the plan used): Claude Code from claude.ai,
   * the Antigravity CLI with `/usage` (2.32 G).
   */
  async cliUsage(id: string): Promise<AiConnectionDTO> {
    const r = this.cliRow(id);
    if (this.claudeInfo(r).status !== 'connected') throw badRequest(r.type === 'antigravity' ? 'Das Gemini-Abo ist nicht angemeldet' : 'Das Claude-Abo ist nicht angemeldet');
    let limits: AiPlanLimits | null;
    try {
      limits = await this.cliOf(r.type).usage(id);
    } catch (e) {
      throw badRequest(`Die Limits ließen sich nicht abrufen: ${(e as Error).message}`);
    }
    if (!limits) throw badRequest('Das Abo meldet keine Limits');
    this.setOauthMeta(id, { limits });
    return this.dto(this.row(id));
  }

  /** Claude Code leaves the server: every Claude plan connection is signed out (connections and models stay). */
  async claudeUninstall() {
    const rows = this.db.all<{ id: string }>("SELECT id FROM ai_connections WHERE type = 'claude-code'");
    await this.claude.uninstall(rows.map((r) => r.id));
    for (const r of rows) this.setOauthMeta(r.id, { email: '', plan: '', connectedAt: null, limitHitAt: null, reauth: false, limits: null });
  }

  async claudeLogout(id: string): Promise<AiConnectionDTO> {
    this.claudeRow(id);
    await this.claude.logout(id);
    this.setOauthMeta(id, { email: '', plan: '', connectedAt: null, limitHitAt: null, reauth: false, limits: null });
    return this.dto(this.row(id));
  }

  private chatgptRow(id: string): Row {
    const r = this.row(id);
    if (r.type !== 'chatgpt') throw badRequest('Keine ChatGPT-Verbindung');
    return r;
  }

  /** Address for the sign-in at OpenAI (opened by the admin or user in a new tab). */
  oauthStart(id: string, userId: string | null = null): { url: string } {
    const r = this.chatgptRow(id);
    const meta = this.oauthMeta(r);
    return { url: this.chatgpt.start(id, meta.clientId, { forceConsent: !!meta.reauth || (!!meta.clientId && !meta.connectedAt), userId }).url };
  }

  /** Finishes the sign-in with the address the browser landed on. */
  async oauthComplete(id: string, callbackUrl: string, userId: string | null = null): Promise<AiConnectionDTO> {
    const r = this.chatgptRow(id);
    const meta = this.oauthMeta(r);
    const cb = parseCallback(callbackUrl);
    const sameClient = !cb.clientId || cb.clientId === meta.clientId;
    const expectedSub = sameClient && meta.clientId && meta.sub ? meta.sub : undefined;
    let result;
    try {
      result = await this.chatgpt.complete(id, callbackUrl, meta.clientId, {
        expectedSub,
        ...(userId !== null ? { expectedUserId: userId } : {}),
        onClientId: (clientId) => {
          if (clientId !== meta.clientId) this.setOauthMeta(id, { clientId });
        },
      });
    } catch (e) {
      throw badRequest(e instanceof ProviderError ? e.message : (e as Error).message);
    }
    this.db.run('UPDATE ai_connections SET api_key_enc = ? WHERE id = ?', this.secrets.encrypt(JSON.stringify(result.tokens)), id);
    this.setOauthMeta(id, { clientId: result.clientId, email: result.email, sub: result.sub, connectedAt: now(), limitHitAt: null, reauth: false });
    return this.dto(this.row(id));
  }

  /** Forgets the tokens (sign out); the issued client id is kept unless `resetClient` is set. */
  async oauthLogout(id: string, resetClient = false): Promise<AiConnectionDTO> {
    const r = this.chatgptRow(id);
    const meta = this.oauthMeta(r);
    const tokens = parseJson<ChatgptTokens | null>(this.secrets.decrypt(r.api_key_enc), null);
    if (meta.clientId && tokens?.refreshToken) {
      await this.chatgpt.revoke(meta.clientId, tokens.refreshToken).catch(() => undefined);
    }
    this.db.run('UPDATE ai_connections SET api_key_enc = NULL WHERE id = ?', id);
    this.setOauthMeta(id, {
      connectedAt: null,
      limitHitAt: null,
      reauth: false,
      ...(resetClient ? { clientId: null, sub: '', email: '' } : {}),
    });
    return this.dto(this.row(id));
  }

  /** A valid access token of a ChatGPT connection; refreshed shortly before it runs out or when forced. */
  private async chatgptToken(r: Row, forceRefresh = false): Promise<string> {
    const raw = this.secrets.decrypt(r.api_key_enc);
    const tokens = parseJson<ChatgptTokens | null>(raw, null);
    const whereReauth = r.owner_id ? 'Einstellungen → Ask AI' : 'Administration → Ask AI';
    if (!tokens?.accessToken) throw new ProviderError(`Die ChatGPT-Verbindung ist nicht angemeldet. Bitte unter ${whereReauth} anmelden.`, 401, 'reauth');
    if (!forceRefresh && tokens.expiresAt - Date.now() > REFRESH_MARGIN_MS) return tokens.accessToken;
    const running = this.refreshing.get(r.id);
    if (running) return running;
    const p = (async () => {
      const meta = this.oauthMeta(r);
      if (!meta.clientId || !tokens.refreshToken) throw new ProviderError(`Die ChatGPT-Anmeldung ist abgelaufen. Bitte unter ${whereReauth} neu anmelden.`, 401, 'reauth');
      try {
        const next = await this.chatgpt.refresh(meta.clientId, tokens.refreshToken);
        this.db.run('UPDATE ai_connections SET api_key_enc = ? WHERE id = ?', this.secrets.encrypt(JSON.stringify({ ...next, idToken: next.idToken ?? tokens.idToken })), r.id);
        return next.accessToken;
      } catch (e) {
        if (e instanceof ProviderError && e.code === 'reauth') {
          const invalidClient = e.cause instanceof ProviderError && e.cause.code === 'invalid_client';
          this.db.run('UPDATE ai_connections SET api_key_enc = NULL WHERE id = ?', r.id);
          this.setOauthMeta(r.id, { reauth: true, connectedAt: null, ...(invalidClient ? { clientId: null } : {}) });
        }
        throw e;
      }
    })().finally(() => this.refreshing.delete(r.id));
    this.refreshing.set(r.id, p);
    return p;
  }

  /** Remembers (or clears) that the plan's limit was reached. */
  noteLimit(connectionId: string, hit: boolean) {
    const r = this.db.get('SELECT * FROM ai_connections WHERE id = ?', connectionId);
    if (!r || !isPlanConnection(r.type)) return;
    const m = this.oauthMeta(r);
    if (hit) this.setOauthMeta(connectionId, { limitHitAt: m.limitHitAt ?? now() });
    else if (m.limitHitAt) this.setOauthMeta(connectionId, { limitHitAt: null });
  }

  /** Persists parsed HTTP rate-limit headers into `oauth_json.limits.rateLimits`. */
  noteRateLimits(connectionId: string, snapshot: AiRateLimits) {
    const r = this.db.get('SELECT * FROM ai_connections WHERE id = ?', connectionId);
    if (!r) return;
    const prev = this.oauthMeta(r).limits;
    const next: AiPlanLimits = {
      fiveHour: prev?.fiveHour ?? null,
      sevenDay: prev?.sevenDay ?? null,
      ...(prev?.extra ? { extra: prev.extra } : {}),
      updatedAt: snapshot.checkedAt,
      rateLimits: snapshot,
    };
    this.setOauthMeta(connectionId, { limits: next });
  }

  /** A failed answer of a plan connection: limit reached, or the sign-in is no longer valid. */
  notePlanError(connectionId: string, code: string | undefined) {
    if (code === 'subscription_sharing_usage_limit_exceeded' || code === 'subscription_sharing_v2_usage_limit_exceeded' || code === CLAUDE_LIMIT || code === AGY_LIMIT) {
      this.noteLimit(connectionId, true);
    }
    if (code === CLAUDE_REAUTH || code === AGY_REAUTH) {
      const r = this.db.get('SELECT * FROM ai_connections WHERE id = ?', connectionId);
      if (r && isCliPlan(r.type) && this.oauthMeta(r).connectedAt) this.setOauthMeta(connectionId, { reauth: true, connectedAt: null });
    }
    if (code && CHATGPT_REAUTH_CODES.has(code)) {
      const r = this.db.get('SELECT * FROM ai_connections WHERE id = ?', connectionId);
      if (r && r.type === 'chatgpt') {
        this.db.run('UPDATE ai_connections SET api_key_enc = NULL WHERE id = ?', connectionId);
        this.setOauthMeta(connectionId, { reauth: true, connectedAt: null });
      }
    }
  }

  /* ---------------- storage ---------------- */

  /** Resolves owner / sharedAll for a connection, preserving legacy null-owner ChatGPT connections. */
  private ownerFor(type: string, ownerId: string | null | undefined, actorId: string | null, sharedAll = false): string | null {
    if (sharedAll) {
      // Everyone instead of one owner: only in the test mode the server is started with (one variable per plan).
      if (type === 'antigravity' && !this.agy?.shareAll) throw badRequest('„Gehört zu: Alle“ gibt es nur im Testmodus des Servers (AI_ANTIGRAVITY_SHARE_ALL=1).');
      if (type === 'claude-code' && !this.claude.shareAll) throw badRequest('„Gehört zu: Alle“ gibt es nur im Testmodus des Servers (AI_CLAUDE_SHARE_ALL=1).');
      if (type === 'chatgpt' && !this.chatgptShareAll) throw badRequest('„Gehört zu: Alle“ gibt es nur im Testmodus des Servers (AI_CHATGPT_SHARE_ALL=1).');
      if (!isPlanConnection(type)) throw badRequest('„Gehört zu: Alle“ gibt es nur für Abo-Verbindungen.');
      return null;
    }
    if (isCliPlan(type)) {
      const id = ownerId || actorId;
      if (!id || !this.db.get('SELECT 1 FROM users WHERE id = ?', id)) throw badRequest(type === 'antigravity' ? 'Bitte auswählen, wem das Gemini-Abo gehört' : 'Bitte auswählen, wem das Claude-Abo gehört');
      return id;
    }
    if (ownerId) {
      if (!this.db.get('SELECT 1 FROM users WHERE id = ?', ownerId)) throw badRequest('Ausgewählter Benutzer existiert nicht');
      return ownerId;
    }
    return null;
  }

  create(input: AiConnectionInput, actorId: string | null = null): AiConnectionDTO {
    const id = newId();
    const shared = isPlanConnection(input.type) && !!input.sharedAll;
    const owner = this.ownerFor(input.type, input.ownerId, actorId, shared);
    this.db.run(
      'INSERT INTO ai_connections (id, name, type, base_url, api_key_enc, enabled, headers_json, created_at, owner_id, shared_all) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      input.name,
      input.type,
      input.baseUrl,
      // ChatGPT and Claude Code: no key, the sign-in brings the access.
      input.apiKey && !isPlanConnection(input.type) ? this.secrets.encrypt(input.apiKey) : null,
      input.enabled ? 1 : 0,
      JSON.stringify(input.headers ?? {}),
      now(),
      owner,
      shared ? 1 : 0,
    );
    return this.dto(this.row(id));
  }

  async update(id: string, patch: Partial<AiConnectionInput>, actorId: string | null = null): Promise<AiConnectionDTO> {
    const r = this.row(id);
    const type = patch.type ?? r.type;
    // Switching to or from a plan drops what was stored (key vs. sign-in); plans take no key.
    const switched = type !== r.type && (isPlanConnection(type) || isPlanConnection(r.type));
    // Shared with everyone (test mode): kept unless the patch says otherwise or names an owner.
    const shared = isPlanConnection(type) && (patch.sharedAll ?? (patch.ownerId ? false : !!r.shared_all));
    const nextOwnerInput = patch.ownerId === undefined ? r.owner_id : patch.ownerId;
    const owner = shared ? this.ownerFor(type, null, actorId, true) : this.ownerFor(type, nextOwnerInput, actorId, false);
    // A plan belongs to one person: a new owner (or another type, or sharing) signs the old one out.
    const signOut = isPlanConnection(r.type) && (type !== r.type || owner !== r.owner_id || shared !== !!r.shared_all);
    // A new key that comes with the switch to a key-based type is kept (B-9).
    const key = isPlanConnection(type)
      ? switched || signOut
        ? null
        : r.api_key_enc
      : patch.apiKey
        ? this.secrets.encrypt(patch.apiKey)
        : switched || patch.apiKey !== undefined
          ? null
          : r.api_key_enc;
    if (signOut) {
      if (isCliPlan(r.type)) await this.cliOf(r.type).logout(id);
      else if (r.type === 'chatgpt' && r.api_key_enc) {
        const meta = this.oauthMeta(r);
        const tokens = parseJson<ChatgptTokens | null>(this.secrets.decrypt(r.api_key_enc), null);
        if (meta.clientId && tokens?.refreshToken) {
          await this.chatgpt.revoke(meta.clientId, tokens.refreshToken).catch(() => undefined);
        }
      }
    }
    if (switched || signOut) this.db.run('UPDATE ai_connections SET oauth_json = NULL WHERE id = ?', id);
    this.db.run('UPDATE ai_connections SET owner_id = ?, shared_all = ? WHERE id = ?', owner, shared ? 1 : 0, id);
    this.db.run(
      'UPDATE ai_connections SET name = ?, type = ?, base_url = ?, api_key_enc = ?, enabled = ?, headers_json = ? WHERE id = ?',
      patch.name ?? r.name,
      patch.type ?? r.type,
      patch.baseUrl ?? r.base_url,
      key,
      patch.enabled === undefined ? r.enabled : patch.enabled ? 1 : 0,
      patch.headers === undefined ? r.headers_json : JSON.stringify(patch.headers),
      id,
    );
    return this.dto(this.row(id));
  }

  /** The owner of personal/plan connections is deleted: sign plans out and remove personal API-key connections. */
  async ownerDeleted(userId: string) {
    const rows = this.db.all<{ id: string; type: string }>('SELECT id, type FROM ai_connections WHERE owner_id = ?', userId);
    for (const r of rows) {
      if (isCliPlan(r.type)) {
        await Promise.resolve()
          .then(() => this.cliOf(r.type).logout(r.id))
          .catch(() => undefined);
        this.db.run('UPDATE ai_connections SET oauth_json = NULL WHERE id = ?', r.id);
      } else if (r.type === 'chatgpt') {
        await this.oauthLogout(r.id, true).catch(() => undefined);
        this.db.run('UPDATE ai_connections SET enabled = 0, oauth_json = NULL WHERE id = ?', r.id);
      } else {
        this.db.run('DELETE FROM ai_connections WHERE id = ?', r.id);
      }
    }
  }

  async delete(id: string) {
    const r = this.row(id);
    if (r.type === 'claude-code') await this.claude.remove(id);
    if (r.type === 'antigravity' && this.agy) await this.agy.remove(id);
    this.db.run('DELETE FROM ai_connections WHERE id = ?', id);
  }

  /** Lists the provider's models (connection test). */
  async providerModels(id: string): Promise<ProviderModel[]> {
    const row = this.row(id);
    if (row.type === 'claude-code') {
      // The models of the account; without a sign-in (or if the CLI cannot be asked) the known ones.
      if (this.claudeInfo(row).status !== 'connected') return fallbackModels();
      try {
        return await this.claude.models(id);
      } catch {
        return fallbackModels();
      }
    }
    if (row.type === 'antigravity') {
      // The models of the account (`agy models`); without a sign-in the ones Google's docs name.
      if (this.claudeInfo(row).status !== 'connected') return AGY_KNOWN_MODELS;
      try {
        return await this.requireAgy().models(id);
      } catch (e) {
        throw badRequest((e as Error).message);
      }
    }
    try {
      const conn = await this.config(row);
      // Services that only make pictures list their image models (fal.ai and Replicate: added by hand).
      if (isImageOnlyType(row.type)) return await listImageModels(conn, AbortSignal.timeout(15_000), this.imageCtx());
      const list = await listModels(conn);
      // The ChatGPT plan makes pictures through the Responses API's tool: one model entry for it.
      if (row.type === 'chatgpt' && !list.some((m) => m.id === CHATGPT_IMAGE_MODEL)) list.push({ id: CHATGPT_IMAGE_MODEL, name: 'Bilder (ChatGPT)', vision: false, thinking: false, image: true });
      return list;
    } catch (e) {
      if (e instanceof ProviderError && e.rateLimits) this.noteRateLimits(id, e.rateLimits);
      throw badRequest(e instanceof ProviderError ? e.message : (e as Error).name === 'TimeoutError' ? 'Zeitüberschreitung' : (e as Error).message);
    }
  }

  /** What image adapters need outside a generation (lists, schemas). */
  imageCtx() {
    return { pollMs: 1000, fetchResult: async (url: string, signal: AbortSignal) => (await fetchPublic(url, { maxBytes: 5 * 1024 * 1024, timeoutMs: 15_000, signal })).body };
  }
}
