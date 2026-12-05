import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { aiMcpPromptSchema, aiMcpResourceSchema, aiMcpServerPatchSchema, aiMcpServerSchema, aiMcpUserPrefsSchema, type AiMcpServerInput, type UserDTO } from '@vault/shared';
import { parse, requireCan, type Services } from '../app.js';
import { badRequest, forbidden } from '../errors.js';
import { McpAuthNeeded } from '../services/ai/mcp.js';
import { familyAllowed } from '../services/ai/tool-policy.js';

type IdParams = { Params: { id: string } };

/**
 * MCP servers of Ask AI (2.14). Admin: global servers (all transports) with access, test, log and the shared
 * sign-in. Users: the servers they may use, their own remote servers (right "ai.mcp"), their sign-ins, prompts and
 * resources. The OAuth callback is public: the `state` of a started sign-in names server and user.
 */
export async function aiMcpRoutes(api: FastifyInstance, s: Services) {
  const { ai, users, config } = s;
  const mcp = ai.mcp;

  const mcpOn = (req: FastifyRequest): UserDTO => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    if (!ai.settings().mcp.enabled) throw forbidden('MCP-Server sind abgeschaltet');
    return user;
  };
  const requireMcp = (req: FastifyRequest): UserDTO => {
    const user = mcpOn(req);
    // Family "MCP" of the user's groups (2.25, R3-AV04): no prompts, resources, tests or own servers without it.
    if (!familyAllowed(s.db, user.id, 'mcp')) throw forbidden('MCP-Server sind für deine Gruppen nicht freigegeben');
    return user;
  };
  const requireOwn = (req: FastifyRequest): UserDTO => {
    const user = requireMcp(req);
    if (!user.isAdmin && !user.capabilities.includes('ai.mcp')) throw forbidden('Eigene MCP-Server sind für dich nicht freigegeben');
    return user;
  };
  const admin = (req: FastifyRequest): UserDTO => requireCan(req, 'admin.settings');
  /** Where the provider sends the user back to: PUBLIC_URL, else this request's address. */
  const origin = (req: FastifyRequest) => config.publicUrl ?? `${req.protocol}://${req.host}`;
  /** Audit without secrets: names of variables and headers only. */
  const auditable = (input: Partial<AiMcpServerInput>) => ({
    ...input,
    env: input.env ? Object.keys(input.env) : undefined,
    headers: input.headers ? Object.keys(input.headers) : undefined,
    bearer: input.bearer === undefined ? undefined : '***',
    oauthClientSecret: input.oauthClientSecret === undefined ? undefined : '***',
  });
  const authError = (e: unknown) => {
    if (e instanceof McpAuthNeeded) throw badRequest(e.message);
    throw e;
  };

  /* ---------------- admin ---------------- */

  api.get('/admin/ai/mcp', async (req) => {
    admin(req);
    return { servers: mcp.list(null) };
  });
  api.post('/admin/ai/mcp', async (req) => {
    const me = admin(req);
    const input = parse(aiMcpServerSchema, req.body);
    const server = mcp.save(null, null, input);
    users.audit(me.id, 'ai.mcp.create', server.id, auditable(input));
    return { server };
  });
  api.patch<IdParams>('/admin/ai/mcp/:id', async (req) => {
    const me = admin(req);
    const input = parse(aiMcpServerPatchSchema, req.body);
    const server = mcp.save(null, req.params.id, input);
    users.audit(me.id, 'ai.mcp.update', server.id, auditable(input));
    return { server };
  });
  api.delete<IdParams>('/admin/ai/mcp/:id', async (req) => {
    const me = admin(req);
    mcp.delete(null, req.params.id);
    users.audit(me.id, 'ai.mcp.delete', req.params.id);
    return { ok: true };
  });
  api.post<IdParams>('/admin/ai/mcp/:id/test', async (req) => {
    const me = admin(req);
    return { result: await mcp.test(adminRow(req.params.id), me) };
  });
  api.get<IdParams>('/admin/ai/mcp/:id/log', async (req) => {
    admin(req);
    return { lines: mcp.log(req.params.id) };
  });
  api.post<IdParams>('/admin/ai/mcp/:id/oauth/start', async (req) => {
    const me = admin(req);
    return mcp.startOAuth(adminRow(req.params.id), me.id, origin(req));
  });
  api.delete<IdParams>('/admin/ai/mcp/:id/oauth', async (req) => {
    const me = admin(req);
    await mcp.signOut(adminRow(req.params.id), me.id);
    return { ok: true };
  });
  /** Servers in the "mcpServers" format of Claude Desktop, Cursor and others (JSON pasted by the admin). */
  api.post('/admin/ai/mcp/import', async (req) => {
    const me = admin(req);
    const { json } = parse(z.object({ json: z.string().max(200_000) }), req.body);
    const servers = mcpServersFromJson(json).map((input) => mcp.save(null, null, input));
    users.audit(me.id, 'ai.mcp.import', undefined, { names: servers.map((x) => x.name) });
    return { servers };
  });
  function adminRow(id: string) {
    const r = s.db.get('SELECT * FROM ai_mcp_servers WHERE id = ? AND owner_id IS NULL', id);
    if (!r) throw badRequest('MCP-Server nicht gefunden');
    return r;
  }

  /* ---------------- users ---------------- */

  api.get('/ai/mcp', async (req) => {
    const user = mcpOn(req);
    // Without the family "MCP" (2.25) the settings show nothing (no error).
    if (!familyAllowed(s.db, user.id, 'mcp')) return { servers: [], own: [], canAdd: false };
    const own = user.isAdmin || user.capabilities.includes('ai.mcp');
    return { servers: mcp.userServers(user), own: own ? mcp.list(user.id) : [], canAdd: own };
  });
  api.post('/ai/mcp/own', async (req) => {
    const user = requireOwn(req);
    const input = parse(aiMcpServerSchema, req.body);
    return { server: mcp.save(user.id, null, { ...input, access: 'all', users: [], groups: [] }) };
  });
  api.patch<IdParams>('/ai/mcp/own/:id', async (req) => {
    const user = requireOwn(req);
    const { access: _a, users: _u, groups: _g, ...input } = parse(aiMcpServerPatchSchema, req.body);
    return { server: mcp.save(user.id, req.params.id, input) };
  });
  api.delete<IdParams>('/ai/mcp/own/:id', async (req) => {
    mcp.delete(requireOwn(req).id, req.params.id);
    return { ok: true };
  });
  api.post<IdParams>('/ai/mcp/:id/test', async (req) => {
    const user = requireMcp(req);
    return { result: await mcp.test(mcp.visibleRow(user, req.params.id), user) };
  });
  api.post<IdParams>('/ai/mcp/:id/oauth/start', { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: (req) => `mcp-oauth:${req.auth?.user.id ?? req.ip}` } } }, async (req) => {
    const user = requireMcp(req);
    const r = mcp.visibleRow(user, req.params.id);
    // The shared sign-in of a global server is the admin's (in the administration).
    if (!r.owner_id && r.auth !== 'oauth_user') throw forbidden('Die Anmeldung für diesen Server richtet der Admin ein');
    return mcp.startOAuth(r, user.id, origin(req));
  });
  api.delete<IdParams>('/ai/mcp/:id/oauth', async (req) => {
    const user = requireMcp(req);
    const r = mcp.visibleRow(user, req.params.id);
    if (!r.owner_id && r.auth !== 'oauth_user') throw forbidden('Die Anmeldung für diesen Server richtet der Admin ein');
    await mcp.signOut(r, user.id);
    return { ok: true };
  });
  /** The tools of a server for the user's dialog: own servers with their rules, shared ones with the user's own. */
  api.get<IdParams>('/ai/mcp/:id/tools', async (req) => {
    const user = requireMcp(req);
    return { tools: await mcp.userTools(user, req.params.id).catch(authError) };
  });
  api.put<IdParams>('/ai/mcp/:id/prefs', async (req) => {
    const user = requireMcp(req);
    mcp.setUserPrefs(user, req.params.id, parse(aiMcpUserPrefsSchema, req.body).policy);
    return { ok: true };
  });
  api.get('/ai/mcp/prompts', async (req) => ({ prompts: await mcp.allPrompts(requireMcp(req)) }));
  api.post<IdParams>('/ai/mcp/:id/prompt', async (req) => {
    const user = requireMcp(req);
    const { name, arguments: args } = parse(aiMcpPromptSchema, req.body);
    return { text: await mcp.prompt(mcp.visibleRow(user, req.params.id), user, name, args).catch(authError) };
  });
  api.get('/ai/mcp/resources', async (req) => ({ resources: await mcp.allResources(requireMcp(req)) }));
  api.post<IdParams>('/ai/mcp/:id/resource', async (req) => {
    const user = requireMcp(req);
    const { uri } = parse(aiMcpResourceSchema, req.body);
    const res = await mcp.readResource(mcp.visibleRow(user, req.params.id), user, uri).catch(authError);
    const name = /\.\w{1,6}$/.test(res.name) ? res.name : `${res.name}.md`;
    return { file: await ai.upload(user, name, Buffer.from(res.text, 'utf8')) };
  });

  /** The provider sends the browser back here (popup or tab); the page tells the app and closes. */
  api.get<{ Querystring: { state?: string; code?: string; error?: string } }>('/ai/mcp/oauth/callback', async (req, reply: FastifyReply) => {
    const r = await mcp.finishOAuth(String(req.query.state ?? ''), req.query.code, req.query.error);
    const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
    const title = r.ok ? `Angemeldet bei „${esc(r.server)}“` : 'Anmeldung fehlgeschlagen';
    const text = r.ok ? 'Du kannst dieses Fenster schließen.' : esc(r.message ?? '');
    reply
      .type('text/html; charset=utf-8')
      .header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'")
      .header('Cache-Control', 'no-store');
    return `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<body style="font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;margin:0;background:#1e1e24;color:#dcddde">
<div style="text-align:center"><h1 style="font-size:18px">${title}</h1><p>${text}</p></div>
<script>if(window.opener){try{window.opener.postMessage({type:'vault-mcp-oauth',ok:${r.ok ? 'true' : 'false'}},'*')}catch(e){}${r.ok ? 'setTimeout(function(){window.close()},800)' : ''}}</script></body></html>`;
  });
}

/**
 * Servers from the JSON other apps use (`{"mcpServers": {"name": {"command", "args", "env"} | {"url", "headers",
 * "type"}}}`, also the inner object alone). Unknown fields are ignored.
 */
export function mcpServersFromJson(json: string): AiMcpServerInput[] {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw badRequest('Kein gültiges JSON');
  }
  const root = data && typeof data === 'object' ? ((data as Record<string, unknown>).mcpServers ?? (data as Record<string, unknown>).servers ?? data) : null;
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw badRequest('Erwarte ein Objekt „mcpServers“');
  const out: AiMcpServerInput[] = [];
  for (const [name, raw] of Object.entries(root as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const c = raw as Record<string, unknown>;
    const strings = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) : undefined) as Record<string, string> | undefined;
    const url = typeof c.url === 'string' ? c.url : typeof c.serverUrl === 'string' ? c.serverUrl : '';
    const type = String(c.type ?? c.transport ?? '').toLowerCase();
    const input = parse(aiMcpServerSchema, {
      name: name.slice(0, 80),
      transport: url ? (type === 'sse' ? 'sse' : 'http') : 'stdio',
      url,
      command: typeof c.command === 'string' ? c.command : '',
      args: Array.isArray(c.args) ? c.args.filter((a): a is string => typeof a === 'string') : [],
      ...(strings(c.env) ? { env: strings(c.env) } : {}),
      ...(strings(c.headers) ? { headers: strings(c.headers) } : {}),
    });
    out.push(input);
  }
  if (!out.length) throw badRequest('Keine Server im JSON gefunden');
  return out;
}
