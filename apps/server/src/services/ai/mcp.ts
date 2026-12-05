import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { auth, extractWWWAuthenticateParams, UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { PromptListChangedNotificationSchema, ResourceListChangedNotificationSchema, ToolListChangedNotificationSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { MCP_APP_LIMITS, MCP_APP_MIME, mcpAppCsp, mcpAppResourceUri, mcpAppVisibility, type AiMcpApp, type AiMcpAppResult, type McpAppVisibility } from '@vault/shared';
import { type AiMcpApproval, type AiMcpPromptEntry, type AiMcpPromptInfo, type AiMcpResourceInfo, type AiMcpServerDTO, type AiMcpServerInput, type AiMcpTestResult, type AiMcpToolInfo, type AiMcpToolPolicy, type AiMcpUserServer, type UserDTO } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, forbidden, notFound } from '../../errors.js';
import { newId } from '../users.js';
import { sniffImageType } from '../avatars.js';
import type { Secrets } from './secrets.js';
import { guardedFetch } from './web.js';
import type { ToolEntry, ToolResult, ToolSource } from './tools.js';
import { parseJson as parse } from './ai-util.js';

/**
 * MCP servers for Ask AI (2.14): the admin's global ones (HTTP, SSE or a local program over stdio) for everyone or
 * chosen users and groups, and users' own remote servers (right "ai.mcp"). Connections open when first needed and
 * close after a while; tools, prompts and resources are cached until the server reports a change. Sign-in by bearer
 * token or OAuth 2.1 (discovery, dynamic registration, PKCE – by the SDK), once for everyone or per user.
 */

const IDLE_MS = 10 * 60_000;
const CONNECT_TIMEOUT_MS = 20_000;
const LIST_TTL_MS = 5 * 60_000;
const PENDING_MS = 15 * 60_000;
/** Characters of one tool result for the model. */
const RESULT_MAX = 40_000;
/** Pictures of a result that also go to a model that can see (checked PNG/JPEG/WebP, not too big). */
const MODEL_IMAGES_MAX = 4;
const MODEL_IMAGE_BYTES = 5 * 1024 * 1024;
/** Own servers of one user. */
const OWN_SERVERS_MAX = 20;
/** Lines of a stdio server's stderr kept for the admin. */
const LOG_LINES = 200;

export class McpAuthNeeded extends Error {
  constructor(readonly serverName: string) {
    super(`Für „${serverName}“ ist eine Anmeldung nötig`);
  }
}

interface Conn {
  client: Client;
  close: () => Promise<void>;
  lastUsed: number;
  /** Calls still running on it: the idle sweep leaves it open meanwhile (X-6). */
  inFlight: number;
  tools: { at: number; list: AiMcpToolInfo[]; schemas: Map<string, Record<string, unknown>>; ui: Map<string, McpToolUi> } | null;
  prompts: { at: number; list: AiMcpPromptInfo[] } | null;
  resources: { at: number; list: AiMcpResourceInfo[] } | null;
  /** UI resources read for MCP apps (2.20), by `ui://` address. */
  apps?: Map<string, { at: number; app: McpAppResource }>;
}

/** What a tool says about its view (MCP Apps, 2.20). */
export interface McpToolUi {
  resourceUri: string | null;
  visibility: McpAppVisibility[];
}

/** A UI resource as read from the server (2.20). */
export interface McpAppResource {
  html: string;
  /** `_meta.ui.csp` of the resource, unchecked. */
  csp?: unknown;
  prefersBorder?: boolean;
}

/** Settings of MCP that the service reads (the apps fields are optional for older callers and tests). */
export interface McpSettings {
  enabled: boolean;
  userPrivateHosts: boolean;
  appsEnabled?: boolean;
  appsCspAllowlist?: string[];
}

interface StoredOAuth {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens & { obtainedAt?: number };
  /** The redirect address used at sign-in (refresh needs the same client registration). */
  redirect?: string;
}

/**
 * Environment for local servers: only what they need, never the server's secrets. The npm cache and temp files live
 * in the container's own temp folder: npm's cache locks fail on shared mounts (virtiofs, Unraid's shfs → ECOMPROMISED).
 */
function stdioEnv(dir: string, scratch: string, own: Record<string, string>): Record<string, string> {
  const base: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    LANG: process.env.LANG ?? 'C.UTF-8',
    HOME: path.join(dir, 'home'),
    TMPDIR: path.join(scratch, 'tmp'),
    npm_config_cache: path.join(scratch, 'npm-cache'),
    npm_config_update_notifier: 'false',
    UV_CACHE_DIR: path.join(dir, 'uv-cache'),
    // Python fetched by uvx stays with the server (survives updates, not in the image).
    UV_PYTHON_INSTALL_DIR: path.join(dir, 'uv-python'),
    UV_TOOL_DIR: path.join(dir, 'uv-tools'),
    XDG_CACHE_HOME: path.join(dir, 'cache'),
    NO_UPDATE_NOTIFIER: '1',
  };
  for (const d of ['home', 'uv-cache', 'uv-python', 'uv-tools', 'cache']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  for (const d of ['tmp', 'npm-cache']) fs.mkdirSync(path.join(scratch, d), { recursive: true });
  return { ...base, ...own };
}

/** A part of a tool name the model sees ("GitHub Server" → "github_server"). */
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24) || 'server';

export class McpService {
  private conns = new Map<string, Promise<Conn>>();
  private pending = new Map<string, { serverId: string; userId: string | null; verifier?: string; redirect: string; expires: number; resourceMetadataUrl?: string; scope?: string }>();
  /** 2.32 (E): a sign-in (OAuth) expired; `userId` null: the admin's shared server. */
  authLost: ((e: { serverId: string; name: string; userId: string | null }) => void) | null = null;
  /** stderr of local servers (admin view). */
  private logs = new Map<string, string[]>();
  private timer: NodeJS.Timeout;
  readonly dir: string;

  constructor(
    private db: Database,
    private secrets: Secrets,
    dataDir: string,
    private settings: () => McpSettings,
    /** Version given to servers as client info (set by the app). */
    public version = '0',
  ) {
    this.dir = path.join(dataDir, 'mcp');
    this.timer = setInterval(() => void this.sweep(), 60_000);
    this.timer.unref();
  }

  /* ---------------- servers ---------------- */

  private row(id: string): Row {
    const r = this.db.get('SELECT * FROM ai_mcp_servers WHERE id = ?', id);
    if (!r) throw notFound('MCP-Server nicht gefunden');
    return r;
  }

  dto(r: Row): AiMcpServerDTO {
    const oauth = parse<{ clientId?: string; scopes?: string }>(r.oauth_json, {});
    const secret = parse<StoredOAuth & { clientSecret?: string }>(this.secrets.decrypt(r.oauth_enc), {});
    const env = parse<Record<string, string>>(this.secrets.decrypt(r.env_enc), {});
    const headers = parse<Record<string, string>>(this.secrets.decrypt(r.headers_enc), {});
    return {
      id: r.id,
      name: r.name,
      scope: r.owner_id ? 'own' : 'global',
      transport: r.transport,
      url: r.url,
      command: r.command,
      args: parse<string[]>(r.args_json, []),
      envKeys: Object.keys(env),
      headerKeys: Object.keys(headers).filter((k) => k.toLowerCase() !== 'authorization'),
      hasBearer: Object.keys(headers).some((k) => k.toLowerCase() === 'authorization'),
      auth: r.auth,
      oauth: { clientId: oauth.clientId ?? '', scopes: oauth.scopes ?? '', hasSecret: !!secret.clientSecret },
      enabled: !!r.enabled,
      access: r.access,
      users: this.db.all<{ user_id: string }>('SELECT user_id FROM ai_mcp_server_users WHERE server_id = ?', r.id).map((x) => x.user_id),
      groups: this.db.all<{ group_id: string }>('SELECT group_id FROM ai_mcp_server_groups WHERE server_id = ?', r.id).map((x) => x.group_id),
      defaultOn: !!r.default_on,
      timeoutSec: Math.round(r.timeout_ms / 1000),
      policy: parse(r.policy_json, {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  /** The admin's servers (owner null) or a user's own. */
  list(owner: string | null): AiMcpServerDTO[] {
    return this.db.all(`SELECT * FROM ai_mcp_servers WHERE ${owner ? 'owner_id = ?' : 'owner_id IS NULL'} ORDER BY name COLLATE NOCASE`, ...(owner ? [owner] : [])).map((r) => this.dto(r));
  }

  /** Servers a user may use: global ones they are allowed, their own (with the right). */
  private visibleRows(user: UserDTO): Row[] {
    if (!this.settings().enabled) return [];
    return this.db.all(
      `SELECT * FROM ai_mcp_servers s
       WHERE s.enabled = 1 AND (
         (s.owner_id = ? AND ? = 1)
         OR (s.owner_id IS NULL AND (
               s.access = 'all'
               OR EXISTS (SELECT 1 FROM ai_mcp_server_users su WHERE su.server_id = s.id AND su.user_id = ?)
               OR EXISTS (SELECT 1 FROM ai_mcp_server_groups sg JOIN group_members gm ON gm.group_id = sg.group_id WHERE sg.server_id = s.id AND gm.user_id = ?))))
       ORDER BY s.owner_id IS NOT NULL, s.name COLLATE NOCASE`,
      user.id,
      user.isAdmin || user.capabilities.includes('ai.mcp') ? 1 : 0,
      user.id,
      user.id,
    );
  }

  visibleRow(user: UserDTO, id: string): Row {
    const r = this.visibleRows(user).find((x) => x.id === id);
    if (!r) throw notFound('MCP-Server nicht gefunden');
    return r;
  }

  /** Each user signs in (shared admin sign-in otherwise; own servers belong to one user anyway). */
  private perUser(r: Row): boolean {
    return r.auth === 'oauth_user';
  }

  private usesOAuth(r: Row): boolean {
    return r.auth === 'oauth' || r.auth === 'oauth_user';
  }

  userServers(user: UserDTO): AiMcpUserServer[] {
    return this.visibleRows(user).map((r) => ({
      id: r.id,
      name: r.name,
      scope: r.owner_id ? 'own' : 'global',
      transport: r.transport,
      defaultOn: !!r.default_on,
      needsSignIn: this.perUser(r) || (!!r.owner_id && this.usesOAuth(r)),
      signedIn: this.hasTokens(r, user.id),
    }));
  }

  private hasTokens(r: Row, userId: string): boolean {
    if (!this.usesOAuth(r)) return true;
    return !!this.loadOAuth(r, this.perUser(r) ? userId : null).tokens;
  }

  /** Checks and stores a server (`owner` null = the admin's). Secrets are encrypted; stdio only for the admin. */
  save(owner: string | null, id: string | null, input: Partial<AiMcpServerInput>): AiMcpServerDTO {
    const before = id ? this.row(id) : null;
    if (before && (before.owner_id ?? null) !== owner) throw notFound('MCP-Server nicht gefunden');
    const transport = input.transport ?? before?.transport ?? 'http';
    if (owner && transport === 'stdio') throw forbidden('Lokale Server (stdio) kann nur der Admin einrichten');
    if (owner && !before && (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_mcp_servers WHERE owner_id = ?', owner)?.n ?? 0) >= OWN_SERVERS_MAX) throw badRequest(`Höchstens ${OWN_SERVERS_MAX} eigene MCP-Server`);
    if (owner && input.auth === 'oauth_user') throw badRequest('Für eigene Server gilt die eigene Anmeldung (OAuth)');
    const url = (input.url ?? before?.url ?? '').trim();
    const command = (input.command ?? before?.command ?? '').trim();
    if (transport === 'stdio' ? !command : !/^https?:\/\/\S+$/.test(url)) throw badRequest(transport === 'stdio' ? 'Befehl fehlt' : 'Adresse muss mit http:// oder https:// beginnen');
    const headers = { ...parse<Record<string, string>>(this.secrets.decrypt(before?.headers_enc), {}) };
    if (input.headers) {
      const auth = Object.entries(headers).find(([k]) => k.toLowerCase() === 'authorization');
      for (const k of Object.keys(headers)) delete headers[k];
      Object.assign(headers, input.headers);
      if (auth && input.bearer === undefined) headers[auth[0]] = auth[1];
    }
    if (input.bearer !== undefined) {
      for (const k of Object.keys(headers)) if (k.toLowerCase() === 'authorization') delete headers[k];
      if (input.bearer.trim()) headers.Authorization = input.bearer.trim().startsWith('Bearer ') ? input.bearer.trim() : `Bearer ${input.bearer.trim()}`;
    }
    const env = input.env ?? parse<Record<string, string>>(this.secrets.decrypt(before?.env_enc), {});
    const oauth = { ...parse<{ clientId?: string; scopes?: string }>(before?.oauth_json, {}) };
    if (input.oauthClientId !== undefined) oauth.clientId = input.oauthClientId || undefined;
    if (input.oauthScopes !== undefined) oauth.scopes = input.oauthScopes || undefined;
    const stored = parse<StoredOAuth & { clientSecret?: string }>(this.secrets.decrypt(before?.oauth_enc), {});
    if (input.oauthClientSecret !== undefined) stored.clientSecret = input.oauthClientSecret || undefined;
    // A new address or client: the old sign-in no longer fits.
    const reset = before && ((input.url !== undefined && input.url !== before.url) || (input.oauthClientId !== undefined && (input.oauthClientId || undefined) !== parse<{ clientId?: string }>(before.oauth_json, {}).clientId));
    if (reset) {
      delete stored.client;
      delete stored.tokens;
    }
    const at = now();
    const rowId = id ?? newId();
    const values = {
      name: input.name ?? before?.name ?? 'MCP',
      transport,
      url: transport === 'stdio' ? '' : url,
      command: transport === 'stdio' ? command : '',
      args: JSON.stringify(input.args ?? parse(before?.args_json, [])),
      env: Object.keys(env).length ? this.secrets.encrypt(JSON.stringify(env)) : null,
      headers: Object.keys(headers).length ? this.secrets.encrypt(JSON.stringify(headers)) : null,
      auth: input.auth ?? before?.auth ?? 'none',
      oauth: JSON.stringify(oauth),
      oauthEnc: Object.keys(stored).length ? this.secrets.encrypt(JSON.stringify(stored)) : null,
      enabled: (input.enabled ?? (before ? !!before.enabled : true)) ? 1 : 0,
      access: owner ? 'all' : (input.access ?? before?.access ?? 'all'),
      defaultOn: (input.defaultOn ?? (before ? !!before.default_on : true)) ? 1 : 0,
      timeout: (input.timeoutSec ?? (before ? before.timeout_ms / 1000 : 60)) * 1000,
      policy: JSON.stringify(input.policy ?? parse(before?.policy_json, {})),
    };
    this.db.transaction(() => {
      if (before) {
        this.db.run(
          `UPDATE ai_mcp_servers SET name = ?, transport = ?, url = ?, command = ?, args_json = ?, env_enc = ?, headers_enc = ?, auth = ?, oauth_json = ?, oauth_enc = ?,
             enabled = ?, access = ?, default_on = ?, timeout_ms = ?, policy_json = ?, updated_at = ? WHERE id = ?`,
          values.name, values.transport, values.url, values.command, values.args, values.env, values.headers, values.auth, values.oauth, values.oauthEnc,
          values.enabled, values.access, values.defaultOn, values.timeout, values.policy, at, rowId,
        );
        if (reset) this.db.run('DELETE FROM ai_mcp_tokens WHERE server_id = ?', rowId);
      } else {
        this.db.run(
          `INSERT INTO ai_mcp_servers (id, owner_id, name, transport, url, command, args_json, env_enc, headers_enc, auth, oauth_json, oauth_enc, enabled, access, default_on, timeout_ms, policy_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          rowId, owner, values.name, values.transport, values.url, values.command, values.args, values.env, values.headers, values.auth, values.oauth, values.oauthEnc,
          values.enabled, values.access, values.defaultOn, values.timeout, values.policy, at, at,
        );
      }
      if (!owner && input.users) {
        this.db.run('DELETE FROM ai_mcp_server_users WHERE server_id = ?', rowId);
        for (const u of new Set(input.users)) this.db.run('INSERT OR IGNORE INTO ai_mcp_server_users (server_id, user_id) SELECT ?, id FROM users WHERE id = ?', rowId, u);
      }
      if (!owner && input.groups) {
        this.db.run('DELETE FROM ai_mcp_server_groups WHERE server_id = ?', rowId);
        for (const g of new Set(input.groups)) this.db.run('INSERT OR IGNORE INTO ai_mcp_server_groups (server_id, group_id) SELECT ?, id FROM groups WHERE id = ?', rowId, g);
      }
    });
    void this.disconnect(rowId);
    return this.dto(this.row(rowId));
  }

  delete(owner: string | null, id: string) {
    const r = this.row(id);
    if ((r.owner_id ?? null) !== owner) throw notFound('MCP-Server nicht gefunden');
    this.db.run('DELETE FROM ai_mcp_servers WHERE id = ?', id);
    void this.disconnect(id);
    this.logs.delete(id);
    fs.rmSync(path.join(this.dir, id), { recursive: true, force: true });
  }

  log(id: string): string[] {
    this.row(id);
    return this.logs.get(id) ?? [];
  }

  /* ---------------- OAuth ---------------- */

  private loadOAuth(r: Row, userId: string | null): StoredOAuth & { clientSecret?: string } {
    const shared = parse<StoredOAuth & { clientSecret?: string }>(this.secrets.decrypt(r.oauth_enc), {});
    if (!userId) return shared;
    const mine = this.db.get<{ tokens_enc: string }>('SELECT tokens_enc FROM ai_mcp_tokens WHERE server_id = ? AND user_id = ?', r.id, userId);
    return { ...shared, tokens: parse<OAuthTokens>(this.secrets.decrypt(mine?.tokens_enc), undefined as unknown as OAuthTokens) };
  }

  private saveShared(id: string, patch: (s: StoredOAuth & { clientSecret?: string }) => void) {
    const r = this.row(id);
    const s = parse<StoredOAuth & { clientSecret?: string }>(this.secrets.decrypt(r.oauth_enc), {});
    patch(s);
    this.db.run('UPDATE ai_mcp_servers SET oauth_enc = ? WHERE id = ?', Object.keys(s).length ? this.secrets.encrypt(JSON.stringify(s)) : null, id);
  }

  private saveUserTokens(serverId: string, userId: string, tokens: OAuthTokens | null) {
    if (!tokens) this.db.run('DELETE FROM ai_mcp_tokens WHERE server_id = ? AND user_id = ?', serverId, userId);
    else
      this.db.run(
        'INSERT INTO ai_mcp_tokens (server_id, user_id, tokens_enc, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(server_id, user_id) DO UPDATE SET tokens_enc = excluded.tokens_enc, updated_at = excluded.updated_at',
        serverId,
        userId,
        this.secrets.encrypt(JSON.stringify(tokens)),
        now(),
      );
  }

  /** The SDK's view of our storage for one server and (per-user sign-in) user. */
  private provider(r: Row, userId: string | null, redirect: string | undefined, flow?: { state: string; capture: (url: URL) => void }): OAuthClientProvider {
    const self = this;
    const oauth = parse<{ clientId?: string; scopes?: string }>(r.oauth_json, {});
    const tokenOwner = this.perUser(r) ? userId : null;
    const stored = () => this.loadOAuth(this.row(r.id), tokenOwner);
    const redirectUrl = redirect ?? stored().redirect;
    return {
      get redirectUrl() {
        return redirectUrl;
      },
      get clientMetadata(): OAuthClientMetadata {
        return {
          client_name: 'Vault Server',
          redirect_uris: redirectUrl ? [redirectUrl] : [],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: stored().clientSecret ? 'client_secret_post' : 'none',
          ...(oauth.scopes ? { scope: oauth.scopes } : {}),
        };
      },
      state: () => flow?.state ?? randomBytes(16).toString('hex'),
      clientInformation() {
        const s = stored();
        if (oauth.clientId) return { client_id: oauth.clientId, ...(s.clientSecret ? { client_secret: s.clientSecret } : {}) };
        return s.client;
      },
      saveClientInformation(info) {
        self.saveShared(r.id, (s) => {
          s.client = info;
        });
      },
      tokens: () => stored().tokens,
      saveTokens(tokens) {
        const t = { ...tokens, obtainedAt: Date.now() };
        if (tokenOwner) self.saveUserTokens(r.id, tokenOwner, t);
        else
          self.saveShared(r.id, (s) => {
            s.tokens = t;
          });
        if (redirect)
          self.saveShared(r.id, (s) => {
            s.redirect = redirect;
          });
      },
      redirectToAuthorization(url) {
        if (!flow) throw new McpAuthNeeded(r.name);
        flow.capture(url);
      },
      saveCodeVerifier(v) {
        const p = flow && self.pending.get(flow.state);
        if (p) p.verifier = v;
      },
      codeVerifier() {
        const p = flow && self.pending.get(flow.state);
        if (!p?.verifier) throw new Error('Kein PKCE-Code für diese Anmeldung');
        return p.verifier;
      },
      invalidateCredentials(scope) {
        if (scope === 'all' || scope === 'tokens') {
          if (tokenOwner) self.saveUserTokens(r.id, tokenOwner, null);
          else
            self.saveShared(r.id, (s) => {
              delete s.tokens;
            });
        }
        if (scope === 'all' || scope === 'client')
          self.saveShared(r.id, (s) => {
            delete s.client;
          });
      },
    };
  }

  /**
   * Starts a sign-in: the address to open (the provider's page). `userId` null = the shared sign-in (admin, or the
   * owner of an own server). The provider redirects back to `<origin>/api/v1/ai/mcp/oauth/callback`.
   */
  async startOAuth(r: Row, userId: string | null, origin: string): Promise<{ url: string }> {
    if (!this.usesOAuth(r)) throw badRequest('Dieser Server nutzt kein OAuth');
    const redirect = `${origin.replace(/\/$/, '')}/api/v1/ai/mcp/oauth/callback`;
    const state = randomBytes(24).toString('base64url');
    this.pending.set(state, { serverId: r.id, userId: this.perUser(r) ? userId : null, redirect, expires: Date.now() + PENDING_MS });
    let url: URL | null = null;
    const provider = this.provider(r, userId, redirect, { state, capture: (u) => (url = u) });
    const scope = parse<{ scopes?: string }>(r.oauth_json, {}).scopes;
    try {
      const hint = await this.authHint(r);
      const p = this.pending.get(state)!;
      p.resourceMetadataUrl = hint.resourceMetadataUrl?.href;
      p.scope = scope || hint.scope;
      const result = await auth(provider, { serverUrl: r.url, fetchFn: this.fetchFor(r), ...(hint.resourceMetadataUrl ? { resourceMetadataUrl: hint.resourceMetadataUrl } : {}), ...(scope || hint.scope ? { scope: scope || hint.scope } : {}) });
      if (result === 'AUTHORIZED') {
        this.pending.delete(state);
        await this.disconnect(r.id);
        return { url: '' };
      }
    } catch (e) {
      this.pending.delete(state);
      throw badRequest(`Anmeldung nicht möglich: ${(e as Error).message}`);
    }
    if (!url) throw badRequest('Der Server hat keine Anmeldeseite genannt');
    return { url: (url as URL).href };
  }

  /**
   * What the server says about its sign-in when asked without one: many name their metadata only in the
   * WWW-Authenticate header of the 401 (RFC 9728), not at the well-known address.
   */
  private async authHint(r: Row): Promise<{ resourceMetadataUrl?: URL; scope?: string }> {
    try {
      const res = await (this.fetchFor(r) ?? fetch)(r.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vault-server', version: this.version } } }),
        signal: AbortSignal.timeout(10_000),
      });
      await res.body?.cancel();
      return res.status === 401 ? extractWWWAuthenticateParams(res) : {};
    } catch {
      return {};
    }
  }

  /** The provider sent the user back: exchanges the code (state bound to server and user, single use). */
  async finishOAuth(state: string, code: string | undefined, error: string | undefined): Promise<{ ok: boolean; server: string; message?: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.expires < Date.now()) return { ok: false, server: '', message: 'Die Anmeldung ist abgelaufen oder unbekannt. Bitte erneut starten.' };
    const r = this.db.get('SELECT * FROM ai_mcp_servers WHERE id = ?', p.serverId);
    if (!r) return { ok: false, server: '', message: 'Server gelöscht' };
    if (error || !code) return { ok: false, server: r.name, message: error ? `Abgelehnt: ${error}` : 'Kein Code erhalten' };
    // The pending entry is needed once more for the PKCE verifier.
    this.pending.set(state, p);
    try {
      const provider = this.provider(r, p.userId, p.redirect, { state, capture: () => undefined });
      // The same metadata as at the start (else the SDK sees another issuer and drops the registered client).
      const result = await auth(provider, {
        serverUrl: r.url,
        authorizationCode: code,
        fetchFn: this.fetchFor(r),
        ...(p.resourceMetadataUrl ? { resourceMetadataUrl: new URL(p.resourceMetadataUrl) } : {}),
        ...(p.scope ? { scope: p.scope } : {}),
      });
      if (result !== 'AUTHORIZED') return { ok: false, server: r.name, message: 'Anmeldung nicht abgeschlossen' };
      await this.disconnect(r.id);
      return { ok: true, server: r.name };
    } catch (e) {
      return { ok: false, server: r.name, message: (e as Error).message };
    } finally {
      this.pending.delete(state);
    }
  }

  /** Forgets a sign-in (the user's own, or the shared one with `userId` null). */
  async signOut(r: Row, userId: string | null) {
    if (this.perUser(r) && userId) this.saveUserTokens(r.id, userId, null);
    else
      this.saveShared(r.id, (s) => {
        delete s.tokens;
      });
    await this.disconnect(r.id);
  }

  /* ---------------- connections ---------------- */

  /** User servers reach only public addresses (unless the admin allows the local network). */
  private fetchFor(r: Row): typeof fetch | undefined {
    return r.owner_id && !this.settings().userPrivateHosts ? (guardedFetch as typeof fetch) : undefined;
  }

  private key(r: Row, user: UserDTO | null): string {
    return this.perUser(r) && user ? `${r.id}:${user.id}` : r.id;
  }

  private async open(r: Row, user: UserDTO | null): Promise<Conn> {
    // Without a sign-in there is nothing to try: the server would only answer 401.
    if (this.usesOAuth(r) && !this.loadOAuth(r, this.perUser(r) ? (user?.id ?? null) : null).tokens) throw new McpAuthNeeded(r.name);
    // MCP Apps (2.20): servers may offer tools with views when the client says it can show them.
    const client = new Client({ name: 'vault-server', version: this.version }, { capabilities: this.appsOn() ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [MCP_APP_MIME] } } } : {} });
    const headers = parse<Record<string, string>>(this.secrets.decrypt(r.headers_enc), {});
    const authProvider = this.usesOAuth(r) ? this.provider(r, user?.id ?? null, undefined) : undefined;
    const fetchFn = this.fetchFor(r);
    let transport;
    if (r.transport === 'stdio') {
      if (r.owner_id) throw forbidden('Lokale Server (stdio) nur vom Admin');
      const dir = path.join(this.dir, r.id);
      const env = stdioEnv(dir, path.join(os.tmpdir(), 'vault-mcp', r.id), parse<Record<string, string>>(this.secrets.decrypt(r.env_enc), {}));
      const t = new StdioClientTransport({ command: r.command, args: parse<string[]>(r.args_json, []), env, cwd: dir, stderr: 'pipe' });
      const log = (line: string) => {
        const list = this.logs.get(r.id) ?? [];
        list.push(`${new Date().toISOString().slice(11, 19)} ${line}`.slice(0, 500));
        this.logs.set(r.id, list.slice(-LOG_LINES));
      };
      (t.stderr as Readable | null)?.on('data', (c: Buffer) => c.toString('utf8').split('\n').filter(Boolean).forEach(log));
      transport = t;
    } else if (r.transport === 'sse') {
      transport = new SSEClientTransport(new URL(r.url), { requestInit: { headers }, ...(authProvider ? { authProvider } : {}), ...(fetchFn ? { fetch: fetchFn, eventSourceInit: { fetch: fetchFn } } : {}) });
    } else {
      transport = new StreamableHTTPClientTransport(new URL(r.url), { requestInit: { headers }, ...(authProvider ? { authProvider } : {}), ...(fetchFn ? { fetch: fetchFn } : {}) });
    }
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    } catch (e) {
      await transport.close().catch(() => undefined);
      // Refused, or the refresh failed and a new sign-in would be needed (the SDK then asks for the provider's page).
      const signedOut = this.usesOAuth(r) && !this.loadOAuth(this.row(r.id), this.perUser(r) ? (user?.id ?? null) : null).tokens;
      if (e instanceof UnauthorizedError || e instanceof McpAuthNeeded || signedOut || /\b401\b|unauthori[sz]ed/i.test((e as Error).message)) {
        // 2.32 (E): there was a sign-in (checked above) and it no longer holds – whoever signs in hears of it.
        if (this.usesOAuth(r)) {
          try {
            this.authLost?.({ serverId: r.id, name: r.name, userId: this.perUser(r) ? (user?.id ?? null) : (r.owner_id ?? null) });
          } catch {
            // a notice must not change the error
          }
        }
        throw new McpAuthNeeded(r.name);
      }
      throw new Error(`Verbindung zu „${r.name}“ fehlgeschlagen: ${(e as Error).message}`);
    }
    const conn: Conn = { client, close: () => client.close(), lastUsed: Date.now(), inFlight: 0, tools: null, prompts: null, resources: null };
    const key = this.key(r, user);
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      conn.tools = null;
    });
    client.setNotificationHandler(PromptListChangedNotificationSchema, async () => {
      conn.prompts = null;
    });
    client.setNotificationHandler(ResourceListChangedNotificationSchema, async () => {
      conn.resources = null;
    });
    // A closed connection (server gone, process ended) opens again on the next use.
    client.onclose = () => {
      void this.conns.get(key)?.then((c) => {
        if (c === conn) this.conns.delete(key);
      });
    };
    return conn;
  }

  /** The connection for a server and user (opened when needed, shared where the sign-in is shared). */
  private async conn(r: Row, user: UserDTO | null): Promise<Conn> {
    const key = this.key(r, user);
    let p = this.conns.get(key);
    if (!p) {
      p = this.open(r, user);
      this.conns.set(key, p);
      p.catch(() => this.conns.delete(key));
    }
    const c = await p;
    c.lastUsed = Date.now();
    return c;
  }

  /** Runs `fn` on the connection; while it runs the connection counts as busy, afterwards as just used. */
  private async using<T>(r: Row, user: UserDTO | null, fn: (c: Conn) => Promise<T>): Promise<T> {
    const c = await this.conn(r, user);
    c.inFlight++;
    try {
      return await fn(c);
    } finally {
      c.inFlight--;
      c.lastUsed = Date.now();
    }
  }

  async disconnect(serverId: string) {
    for (const [k, p] of [...this.conns]) {
      if (k !== serverId && !k.startsWith(`${serverId}:`)) continue;
      this.conns.delete(k);
      await p.then((c) => c.close()).catch(() => undefined);
    }
  }

  private async sweep() {
    for (const [k, p] of [...this.conns]) {
      const c = await p.catch(() => null);
      if (c && c.inFlight <= 0 && Date.now() - c.lastUsed > IDLE_MS) {
        this.conns.delete(k);
        await c.close().catch(() => undefined);
      }
    }
    for (const [s, p] of this.pending) if (p.expires < Date.now()) this.pending.delete(s);
  }

  async close() {
    clearInterval(this.timer);
    await Promise.all([...this.conns.keys()].map((k) => this.disconnect(k.split(':')[0])));
  }

  /* ---------------- what a server offers ---------------- */

  private approvalOf(r: Row, t: { name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }): { approval: AiMcpApproval; off: boolean } {
    const rule = parse<Record<string, { off?: boolean; approval?: AiMcpApproval }>>(r.policy_json, {})[t.name] ?? {};
    const fallback: AiMcpApproval = t.annotations?.readOnlyHint && !t.annotations?.destructiveHint ? 'auto' : 'ask';
    return { approval: rule.approval ?? fallback, off: !!rule.off };
  }

  /** The user's own rules for the tools of a shared server (empty for own servers: their rules are the server's). */
  userPrefs(userId: string, serverId: string): Record<string, AiMcpToolPolicy> {
    return parse<Record<string, AiMcpToolPolicy>>(this.db.get<{ policy_json: string }>('SELECT policy_json FROM ai_mcp_user_prefs WHERE user_id = ? AND server_id = ?', userId, serverId)?.policy_json, {});
  }

  setUserPrefs(user: UserDTO, serverId: string, policy: Record<string, AiMcpToolPolicy>) {
    const r = this.visibleRow(user, serverId);
    if (r.owner_id) throw badRequest('Eigene Server stellst du direkt am Server ein');
    // Only what changes something is kept.
    const clean = Object.fromEntries(Object.entries(policy).filter(([, p]) => p.off || p.approval).map(([k, p]) => [k, { ...(p.off ? { off: true } : {}), ...(p.approval ? { approval: p.approval } : {}) }]));
    if (!Object.keys(clean).length) this.db.run('DELETE FROM ai_mcp_user_prefs WHERE user_id = ? AND server_id = ?', user.id, r.id);
    else this.db.run('INSERT INTO ai_mcp_user_prefs (user_id, server_id, policy_json) VALUES (?, ?, ?) ON CONFLICT(user_id, server_id) DO UPDATE SET policy_json = excluded.policy_json', user.id, r.id, JSON.stringify(clean));
  }

  /**
   * What applies to a user for a tool: the admin's rule, narrowed by the user's own (off; "never" by the admin stays
   * never; otherwise the user's choice – "auto" is what "always allow" does anyway).
   */
  static effective(t: AiMcpToolInfo, pref: AiMcpToolPolicy | undefined): AiMcpToolInfo {
    if (!pref) return t;
    return { ...t, off: t.off || !!pref.off, approval: t.approval === 'never' ? 'never' : (pref.approval ?? t.approval), pref };
  }

  /** The tools of a server for the user's settings dialog (shared servers with the user's own rules). */
  async userTools(user: UserDTO, id: string): Promise<AiMcpToolInfo[]> {
    const r = this.visibleRow(user, id);
    const { list } = await this.tools(r, user);
    if (r.owner_id) return list;
    const prefs = this.userPrefs(user.id, r.id);
    return list.map((t) => ({ ...t, ...(prefs[t.name] ? { pref: prefs[t.name] } : {}) }));
  }

  async tools(r: Row, user: UserDTO | null): Promise<{ list: AiMcpToolInfo[]; schemas: Map<string, Record<string, unknown>>; ui: Map<string, McpToolUi> }> {
    const c = await this.conn(r, user);
    if (c.tools && Date.now() - c.tools.at < LIST_TTL_MS) return c.tools;
    if (!c.client.getServerCapabilities()?.tools) {
      c.tools = { at: Date.now(), list: [], schemas: new Map(), ui: new Map() };
      return c.tools;
    }
    const list: AiMcpToolInfo[] = [];
    const schemas = new Map<string, Record<string, unknown>>();
    const ui = new Map<string, McpToolUi>();
    let cursor: string | undefined;
    do {
      const page = await c.client.listTools(cursor ? { cursor } : {}, { timeout: CONNECT_TIMEOUT_MS });
      for (const t of page.tools) {
        const { approval, off } = this.approvalOf(r, t);
        list.push({ name: t.name, title: t.title ?? t.annotations?.title, description: t.description ?? '', readOnly: !!t.annotations?.readOnlyHint, destructive: !!t.annotations?.destructiveHint, approval, off });
        schemas.set(t.name, t.inputSchema as Record<string, unknown>);
        ui.set(t.name, { resourceUri: mcpAppResourceUri(t._meta), visibility: mcpAppVisibility(t._meta) });
      }
      cursor = page.nextCursor;
    } while (cursor && list.length < 500);
    c.tools = { at: Date.now(), list, schemas, ui };
    return c.tools;
  }

  async prompts(r: Row, user: UserDTO | null): Promise<AiMcpPromptInfo[]> {
    const c = await this.conn(r, user);
    if (c.prompts && Date.now() - c.prompts.at < LIST_TTL_MS) return c.prompts.list;
    if (!c.client.getServerCapabilities()?.prompts) return (c.prompts = { at: Date.now(), list: [] }).list;
    const page = await c.client.listPrompts({}, { timeout: CONNECT_TIMEOUT_MS });
    const list = page.prompts.map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: (p.arguments ?? []).map((a) => ({ name: a.name, description: a.description, required: a.required })) }));
    return (c.prompts = { at: Date.now(), list }).list;
  }

  async resources(r: Row, user: UserDTO | null): Promise<AiMcpResourceInfo[]> {
    const c = await this.conn(r, user);
    if (c.resources && Date.now() - c.resources.at < LIST_TTL_MS) return c.resources.list;
    if (!c.client.getServerCapabilities()?.resources) return (c.resources = { at: Date.now(), list: [] }).list;
    const page = await c.client.listResources({}, { timeout: CONNECT_TIMEOUT_MS });
    const list = page.resources.slice(0, 500).map((x) => ({ uri: x.uri, name: x.name, title: x.title, description: x.description, mimeType: x.mimeType }));
    return (c.resources = { at: Date.now(), list }).list;
  }

  /** The text of a prompt with its arguments (its messages joined: goes into the input field). */
  async prompt(r: Row, user: UserDTO, name: string, args: Record<string, string>): Promise<string> {
    const res = await this.using(r, user, (c) => c.client.getPrompt({ name, arguments: args }, { timeout: CONNECT_TIMEOUT_MS }));
    return res.messages
      .map((m) => {
        const content = m.content as { type: string; text?: string; resource?: { text?: string; uri?: string } };
        if (content.type === 'text') return content.text ?? '';
        if (content.type === 'resource') return content.resource?.text ?? content.resource?.uri ?? '';
        return '';
      })
      .filter(Boolean)
      .join('\n\n');
  }

  /** The text of a resource (binary ones are refused: attachments are text or pictures). */
  async readResource(r: Row, user: UserDTO, uri: string): Promise<{ name: string; text: string; mimeType?: string }> {
    const res = await this.using(r, user, (c) => c.client.readResource({ uri }, { timeout: CONNECT_TIMEOUT_MS }));
    const texts = res.contents.map((x) => ('text' in x && typeof x.text === 'string' ? x.text : null)).filter((x): x is string => x !== null);
    if (!texts.length) throw badRequest('Die Ressource ist keine Textdatei');
    const name = (uri.split(/[/:]/).filter(Boolean).pop() ?? 'ressource').slice(0, 120);
    return { name, text: texts.join('\n\n'), mimeType: res.contents[0]?.mimeType };
  }

  /** "Verbindung testen": what the server offers, or why it does not work. */
  async test(r: Row, user: UserDTO | null): Promise<AiMcpTestResult> {
    try {
      await this.disconnect(r.id);
      const c = await this.conn(r, user);
      const v = c.client.getServerVersion();
      const [tools, prompts, resources] = await Promise.all([this.tools(r, user), this.prompts(r, user).catch(() => []), this.resources(r, user).catch(() => [])]);
      return { ok: true, server: v ? { name: v.name, version: v.version } : undefined, instructions: c.client.getInstructions()?.slice(0, 2000), tools: tools.list, prompts, resources };
    } catch (e) {
      return { ok: false, needsLogin: e instanceof McpAuthNeeded, error: (e as Error).message, tools: [], prompts: [], resources: [] };
    }
  }

  /** Prompts of all servers the user may use (failing servers are left out). */
  async allPrompts(user: UserDTO): Promise<AiMcpPromptEntry[]> {
    const rows = this.visibleRows(user).filter((r) => this.hasTokens(r, user.id));
    const lists = await Promise.all(rows.map((r) => this.prompts(r, user).then((l) => l.map((p) => ({ ...p, serverId: r.id, serverName: r.name }))).catch(() => [] as AiMcpPromptEntry[])));
    return lists.flat();
  }

  async allResources(user: UserDTO): Promise<(AiMcpResourceInfo & { serverId: string; serverName: string })[]> {
    const rows = this.visibleRows(user).filter((r) => this.hasTokens(r, user.id));
    const lists = await Promise.all(rows.map((r) => this.resources(r, user).then((l) => l.map((x) => ({ ...x, serverId: r.id, serverName: r.name }))).catch(() => [])));
    return lists.flat();
  }

  /* ---------------- MCP Apps (2.20) ---------------- */

  /** Whether tools may show views (MCP and MCP Apps on). */
  appsOn(): boolean {
    const s = this.settings();
    return s.enabled && s.appsEnabled !== false;
  }

  /**
   * A UI resource of a server (`resources/read`): HTML (`text/html;profile=mcp-app`) as text or base64, at most
   * `MCP_APP_LIMITS.html` bytes; kept for a while per connection.
   */
  async appResource(r: Row, user: UserDTO | null, uri: string): Promise<McpAppResource> {
    if (!/^ui:\/\//.test(uri)) throw badRequest('Keine UI-Ressource');
    const c = await this.conn(r, user);
    const cached = c.apps?.get(uri);
    if (cached && Date.now() - cached.at < LIST_TTL_MS) return cached.app;
    const res = await this.using(r, user, (x) => x.client.readResource({ uri }, { timeout: CONNECT_TIMEOUT_MS }));
    const item = (res.contents.find((x) => x.uri === uri) ?? res.contents[0]) as { uri: string; mimeType?: string; text?: unknown; blob?: unknown; _meta?: Record<string, unknown> } | undefined;
    if (!item) throw badRequest('Die UI-Ressource ist leer');
    const mime = (item.mimeType ?? '').replace(/\s+/g, '').toLowerCase();
    // The spec asks for exactly this type; plain HTML of older servers is taken as well, anything else is not.
    if (mime && mime !== MCP_APP_MIME && !/^text\/html(;|$)/.test(mime)) throw badRequest(`Die UI-Ressource hat den Typ „${mime.slice(0, 80)}“`);
    let html: string;
    if (typeof item.text === 'string') {
      if (Buffer.byteLength(item.text, 'utf8') > MCP_APP_LIMITS.html) throw badRequest('Die UI-Ressource ist zu groß');
      html = item.text;
    } else if (typeof item.blob === 'string') {
      // Checked before decoding: base64 is 4/3 of the bytes.
      if (item.blob.length > Math.ceil((MCP_APP_LIMITS.html * 4) / 3) + 4) throw badRequest('Die UI-Ressource ist zu groß');
      const data = Buffer.from(item.blob, 'base64');
      if (data.length > MCP_APP_LIMITS.html) throw badRequest('Die UI-Ressource ist zu groß');
      html = data.toString('utf8');
    } else throw badRequest('Die UI-Ressource enthält kein HTML');
    const meta = (item._meta?.ui && typeof item._meta.ui === 'object' ? item._meta.ui : {}) as Record<string, unknown>;
    const app: McpAppResource = { html, ...(meta.csp !== undefined ? { csp: meta.csp } : {}), ...(typeof meta.prefersBorder === 'boolean' ? { prefersBorder: meta.prefersBorder } : {}) };
    (c.apps ??= new Map()).set(uri, { at: Date.now(), app });
    if (c.apps.size > 50) c.apps.delete(c.apps.keys().next().value!);
    return app;
  }

  /**
   * The view of a tool call, kept with the step: the resource, the call's arguments and result (shortened), the
   * domains it may reach (only those on the admin's allowlist, sealed for the sandbox page). Undefined when the tool
   * has no view, apps are off or the resource cannot be read (the call itself still counts).
   */
  async appFor(r: Row, user: UserDTO, tool: AiMcpApp['tool'], ui: McpToolUi | undefined, args: Record<string, unknown>, res: CallToolResult): Promise<AiMcpApp | undefined> {
    if (!ui?.resourceUri || !this.appsOn()) return undefined;
    let resource: McpAppResource;
    try {
      resource = await this.appResource(r, user, ui.resourceUri);
    } catch {
      return undefined;
    }
    const allow = this.settings().appsCspAllowlist ?? [];
    const { csp, blocked } = mcpAppCsp(resource.csp, allow);
    const open = csp.connect.length || csp.resource.length;
    const inputJson = JSON.stringify(args ?? {});
    return {
      uri: ui.resourceUri,
      html: resource.html,
      tool: { name: tool.name, ...(tool.title ? { title: tool.title } : {}), ...(tool.description ? { description: tool.description.slice(0, 2000) } : {}), ...(tool.inputSchema && JSON.stringify(tool.inputSchema).length <= 8000 ? { inputSchema: tool.inputSchema } : {}) },
      input: inputJson.length <= MCP_APP_LIMITS.input ? args : {},
      result: McpService.appResult(res),
      ...(open ? { csp, cspToken: this.secrets.encrypt(JSON.stringify(csp)) } : {}),
      ...(blocked.length ? { blocked: blocked.slice(0, 20) } : {}),
      ...(resource.prefersBorder !== undefined ? { prefersBorder: resource.prefersBorder } : {}),
    };
  }

  /** A tool result for a view: as it is, or only its shortened text when it is too big. */
  static appResult(res: CallToolResult): AiMcpAppResult {
    const full: AiMcpAppResult = { content: res.content ?? [], ...(res.structuredContent ? { structuredContent: res.structuredContent } : {}), ...(res.isError ? { isError: true } : {}), ...(res._meta ? { _meta: res._meta } : {}) };
    if (JSON.stringify(full).length <= MCP_APP_LIMITS.result) return full;
    const text = (res.content ?? [])
      .map((p) => (p.type === 'text' ? p.text : ''))
      .join('\n')
      .slice(0, MCP_APP_LIMITS.result / 2);
    return { content: [{ type: 'text', text }], ...(res.isError ? { isError: true } : {}), truncated: true };
  }

  /** The CSP sealed by `appFor`, or null when it was tampered with or the key changed. */
  openCspToken(token: string): { connect: string[]; resource: string[] } | null {
    const raw = this.secrets.decrypt(token);
    if (!raw) return null;
    const v = parse<{ connect?: unknown; resource?: unknown }>(raw, {});
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
    return { connect: list(v.connect), resource: list(v.resource) };
  }

  /**
   * A tool a view may call (`tools/call` from the view): only of the same server, visible to the user, switched on,
   * with `app` in its visibility. Gives what applies (approval with the user's own rules).
   */
  async appTool(user: UserDTO, serverId: string, name: string): Promise<{ r: Row; tool: AiMcpToolInfo }> {
    if (!this.appsOn()) throw forbidden('MCP-Apps sind abgeschaltet');
    const r = this.visibleRow(user, serverId);
    if (!this.hasTokens(r, user.id)) throw new McpAuthNeeded(r.name);
    const { list, ui } = await this.tools(r, user);
    const raw = list.find((t) => t.name === name);
    if (!raw) throw notFound(`Werkzeug „${name.slice(0, 100)}“ gibt es auf diesem Server nicht`);
    if (!(ui.get(name)?.visibility ?? ['model', 'app']).includes('app')) throw forbidden('Dieses Werkzeug ist nicht für Apps freigegeben');
    const tool = r.owner_id ? raw : McpService.effective(raw, this.userPrefs(user.id, r.id)[name]);
    if (tool.off) throw forbidden('Dieses Werkzeug ist abgeschaltet');
    return { r, tool };
  }

  /** Runs a tool for a view (after `appTool` and the approval); the result as the view gets it. */
  async runAppTool(r: Row, user: UserDTO, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<AiMcpAppResult> {
    const res = (await this.using(r, user, (c) =>
      c.client.callTool({ name, arguments: args }, undefined, { signal, timeout: r.timeout_ms, resetTimeoutOnProgress: true, maxTotalTimeout: r.timeout_ms * 10, onprogress: () => undefined }),
    )) as CallToolResult;
    return McpService.appResult(res);
  }

  /* ---------------- tools for the model ---------------- */

  /**
   * A tool call's result as text for the model; pictures become files of the answer and, when they are real
   * pictures, go to models that can see as well (the loop in `generate` decides whether the model gets them).
   */
  static toResult(res: CallToolResult): ToolResult {
    const texts: string[] = [];
    const files: { name: string; data: Buffer }[] = [];
    const images: { mime: string; base64: string }[] = [];
    for (const [i, part] of (res.content ?? []).entries()) {
      if (part.type === 'text') texts.push(part.text);
      else if (part.type === 'image') {
        const data = Buffer.from(part.data, 'base64');
        const type = sniffImageType(data);
        // Readable pictures are stored as WebP (file store): the name the model hears is the one under the answer (G-23).
        const ext = type ? 'webp' : (part.mimeType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png');
        const name = `bild-${i + 1}.${ext}`;
        files.push({ name, data });
        if (type && data.length <= MODEL_IMAGE_BYTES && images.length < MODEL_IMAGES_MAX) images.push({ mime: `image/${type}`, base64: data.toString('base64') });
        texts.push(`[Bild ${name} – wird dem Nutzer unter der Antwort gezeigt]`);
      } else if (part.type === 'audio') texts.push('[Audio – kann hier nicht wiedergegeben werden]');
      else if (part.type === 'resource') texts.push('text' in part.resource && typeof part.resource.text === 'string' ? part.resource.text : `[Datei ${part.resource.uri}]`);
      else if (part.type === 'resource_link') texts.push(`[Ressource ${part.name}: ${part.uri}]`);
    }
    if (res.structuredContent && !texts.length) texts.push(JSON.stringify(res.structuredContent, null, 2));
    let text = texts.join('\n\n') || '(kein Ergebnis)';
    if (text.length > RESULT_MAX) text = `${text.slice(0, RESULT_MAX)}\n\n[… gekürzt]`;
    return { text, isError: !!res.isError, ...(files.length ? { files } : {}), ...(images.length ? { images } : {}) };
  }

  /** Tool source: the tools of the servers switched on for this question (`options.mcp`, else the default ones). */
  toolSource(): ToolSource {
    const svc = this;
    return {
      tools: async (ctx) => {
        if (!this.settings().enabled) return { tools: [] };
        const rows = this.visibleRows(ctx.user).filter((r) => (ctx.options.mcp ? ctx.options.mcp.includes(r.id) : !!r.default_on) && this.hasTokens(r, ctx.user.id));
        const entries = await Promise.all(
          rows.map(async (r): Promise<ToolEntry[]> => {
            try {
              const { list: raw, schemas, ui } = await this.tools(r, ctx.user);
              const prefs = r.owner_id ? {} : this.userPrefs(ctx.user.id, r.id);
              const list = raw.map((t) => McpService.effective(t, prefs[t.name]));
              const prefix = `mcp_${slug(r.name)}_`;
              return list
                // Tools only for views (`visibility: ["app"]`) are never offered to the model (MCP Apps).
                .filter((t) => !t.off && (ui.get(t.name)?.visibility.includes('model') ?? true))
                .map((t) => ({
                  name: `${prefix}${t.name}`,
                  source: `mcp:${r.id}`,
                  sourceName: r.name,
                  tool: t.name,
                  description: `${t.title ? `${t.title}: ` : ''}${t.description}`.slice(0, 2000) || t.name,
                  parameters: schemas.get(t.name) ?? { type: 'object', properties: {} },
                  approval: t.approval,
                  ...(t.destructive ? { destructive: true } : {}),
                  ...(t.readOnly ? { readOnly: true } : {}),
                  mode: 'tool' as const,
                  // The server's limit applies per pause (progress resets it, see below); in all at most ten times that.
                  timeoutMs: r.timeout_ms * 10,
                  run: async function* (args, run) {
                    // Progress notifications keep a long call alive (the time limit starts again with each).
                    const res = (await svc.using(r, ctx.user, (c) =>
                      c.client.callTool({ name: t.name, arguments: args }, undefined, {
                        signal: run.signal,
                        timeout: r.timeout_ms,
                        resetTimeoutOnProgress: true,
                        maxTotalTimeout: r.timeout_ms * 10,
                        onprogress: () => undefined,
                      }),
                    )) as CallToolResult;
                    const app = await svc.appFor(r, ctx.user, { name: t.name, title: t.title, description: t.description, inputSchema: schemas.get(t.name) }, ui.get(t.name), args, res);
                    return { ...McpService.toResult(res), ...(app ? { app } : {}) };
                  },
                }));
            } catch {
              // A server that fails or needs a sign-in leaves its tools out; the answer still works.
              return [];
            }
          }),
        );
        const tools = entries.flat();
        const names = [...new Set(tools.map((t) => t.sourceName))];
        return { tools, hint: tools.length ? `Werkzeuge von MCP-Servern (${names.join(', ')}) stehen bereit; ihre Namen beginnen mit „mcp_“.` : null };
      },
    };
  }
}
