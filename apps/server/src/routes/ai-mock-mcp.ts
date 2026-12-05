import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';

/**
 * Test MCP servers (only with AI_MOCK=1, 2.14):
 *  /_test/mcp            Streamable HTTP, stateless
 *  /_test/mcp-sse        the older SSE transport (GET stream + POST /messages)
 *  /_test/mcp-oauth      Streamable HTTP behind OAuth 2.1; /_test/oauth/* is its sign-in server (metadata,
 *                        dynamic registration, authorize answers right away with a redirect, token with PKCE check)
 * Tools: echo (read-only), notiz_schreiben (asks), bild (picture), fortschritt (progress), fehler (isError);
 * prompt "zusammenfassen" (argument thema); resource test://notizen/eins.
 */

/** A 1×1 PNG. */
const RED_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export function mockMcpServer(name = 'vault-test-mcp'): McpServer {
  const s = new McpServer({ name, version: '1.0.0' }, { instructions: 'Testserver für Vault Server.' });
  s.registerTool('echo', { title: 'Echo', description: 'Gibt den Text zurück.', inputSchema: { text: z.string() }, annotations: { readOnlyHint: true } }, async ({ text }) => ({
    content: [{ type: 'text', text: `Echo: ${text}` }],
  }));
  s.registerTool(
    'notiz_schreiben',
    { description: 'Legt eine Notiz an.', inputSchema: { pfad: z.string(), inhalt: z.string().optional() }, annotations: { readOnlyHint: false, destructiveHint: false } },
    async ({ pfad }) => ({ content: [{ type: 'text', text: `Angelegt: ${pfad}` }] }),
  );
  s.registerTool('bild', { description: 'Liefert ein Bild.', annotations: { readOnlyHint: true } }, async () => ({
    content: [
      { type: 'image', data: RED_PNG, mimeType: 'image/png' },
      { type: 'text', text: 'Ein kleines Bild.' },
    ],
  }));
  s.registerTool('fortschritt', { description: 'Dauert eine Weile und meldet Fortschritt.', inputSchema: { schritte: z.number().optional() }, annotations: { readOnlyHint: true } }, async ({ schritte }, extra) => {
    const n = schritte ?? 3;
    for (let i = 1; i <= n; i++) {
      await new Promise((r) => setTimeout(r, 150));
      const token = extra._meta?.progressToken;
      if (token !== undefined) await extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: i, total: n, message: `Schritt ${i}` } });
    }
    return { content: [{ type: 'text', text: `Fertig nach ${n} Schritten.` }] };
  });
  s.registerTool('fehler', { description: 'Schlägt immer fehl.', annotations: { readOnlyHint: true } }, async () => ({ isError: true, content: [{ type: 'text', text: 'Absichtlicher Fehler' }] }));
  s.registerPrompt('zusammenfassen', { title: 'Zusammenfassen', description: 'Fasst ein Thema zusammen.', argsSchema: { thema: z.string() } }, ({ thema }) => ({
    messages: [{ role: 'user', content: { type: 'text', text: `Fasse das Thema „${thema}“ in drei Sätzen zusammen.` } }],
  }));
  s.registerResource('notiz-eins', 'test://notizen/eins', { title: 'Notiz eins', description: 'Eine Test-Notiz.', mimeType: 'text/markdown' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'text/markdown', text: '# Notiz eins\nInhalt der Test-Notiz.' }],
  }));
  return s;
}

/** The view of the weather tool (MCP Apps, 2.20): speaks the spec's JSON-RPC over postMessage, without the SDK. */
export const MOCK_MCP_APP_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>Wetter</title><style>body{font:14px sans-serif;margin:8px}button{margin:2px}</style></head>
<body><h3 id="titel">Wetter-App</h3><div id="input">-</div><div id="out">lädt …</div><div id="host">-</div>
<button id="nachladen">Nachladen</button><button id="speichern">Speichern</button><button id="verboten">Verboten</button><button id="fremd">Fremd</button>
<button id="frage">Frage senden</button><button id="link">Link öffnen</button><button id="kontext">Kontext setzen</button><button id="netz">Netz testen</button>
<div id="log">-</div>
<script type="module">
let seq = 0;
const waiting = {};
const $ = (id) => document.getElementById(id);
const log = (t) => { $('log').textContent = t; };
const req = (method, params) => new Promise((resolve, reject) => { const id = ++seq; waiting[id] = { resolve, reject }; window.parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*'); });
const note = (method, params) => window.parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || m.jsonrpc !== '2.0') return;
  if (m.id !== undefined && !m.method && waiting[m.id]) { const w = waiting[m.id]; delete waiting[m.id]; m.error ? w.reject(m.error) : w.resolve(m.result); return; }
  if (m.method === 'ui/notifications/tool-input') $('input').textContent = 'Ort: ' + m.params.arguments.ort;
  if (m.method === 'ui/notifications/tool-result') $('out').textContent = 'Temperatur: ' + m.params.structuredContent.temperatur + ' Grad';
  if (m.method === 'ui/resource-teardown' && m.id !== undefined) window.parent.postMessage({ jsonrpc: '2.0', id: m.id, result: {} }, '*');
});
const init = await req('ui/initialize', { protocolVersion: '2026-01-26', appInfo: { name: 'wetter', version: '1.0.0' }, appCapabilities: { availableDisplayModes: ['inline'] } });
$('host').textContent = 'Host: ' + init.hostInfo.name + ' · ' + init.hostContext.theme + ' · ' + init.hostContext.displayMode + ' · Netz: ' + (init.hostCapabilities.sandbox.csp.connectDomains.join(',') || 'keins');
note('ui/notifications/initialized', {});
note('ui/notifications/size-changed', { width: 400, height: 260 });
const call = (name, args) => req('tools/call', { name, arguments: args }).then((r) => log(name + ': ' + r.content[0].text), (err) => log(name + ' Fehler: ' + err.message));
$('nachladen').onclick = () => call('nachladen', { ort: 'Berlin' });
$('speichern').onclick = () => call('speichern', { ort: 'Berlin' });
$('verboten').onclick = () => call('nur_modell', {});
$('fremd').onclick = () => call('echo', { text: 'x' });
$('frage').onclick = () => req('ui/message', { role: 'user', content: [{ type: 'text', text: 'Wie wird das Wetter morgen in Berlin?' }] }).then(() => log('gesendet'), (err) => log('nicht gesendet: ' + err.message));
$('link').onclick = () => req('ui/open-link', { url: 'https://example.com/wetter' }).then(() => log('Link offen'), (err) => log('Link: ' + err.message));
$('kontext').onclick = () => req('ui/update-model-context', { structuredContent: { ort: 'Berlin', einheit: 'Celsius' } }).then(() => log('Kontext gesetzt'), (err) => log('Kontext: ' + err.message));
$('netz').onclick = () => fetch('https://example.com/').then(() => log('Netz: offen'), () => log('Netz: gesperrt'));
</script></body></html>`;

/**
 * Test server with MCP Apps (2.20): `wetter` has a view (`ui://wetter/ansicht`, CSP declared), `nachladen` only for
 * views, `speichern` asks, `nur_modell` is not for views, `gross` names a view over the size limit, `alt` uses the
 * deprecated flat `_meta["ui/resourceUri"]`.
 */
export function mockMcpAppsServer(): McpServer {
  const s = new McpServer({ name: 'vault-test-mcp-apps', version: '1.0.0' });
  const ui = (uri: string, visibility?: string[]) => ({ ui: { resourceUri: uri, ...(visibility ? { visibility } : {}) } });
  s.registerTool('wetter', { title: 'Wetter', description: 'Zeigt das Wetter.', inputSchema: { ort: z.string() }, annotations: { readOnlyHint: true }, _meta: ui('ui://wetter/ansicht') }, async ({ ort }) => ({
    content: [{ type: 'text', text: `In ${ort} sind es 21 Grad.` }],
    structuredContent: { ort, temperatur: 21 },
  }));
  s.registerTool('nachladen', { description: 'Lädt neue Werte (nur für die Ansicht).', inputSchema: { ort: z.string() }, annotations: { readOnlyHint: true }, _meta: ui('ui://wetter/ansicht', ['app']) }, async ({ ort }) => ({
    content: [{ type: 'text', text: `Neu: ${ort} 22 Grad` }],
  }));
  s.registerTool('speichern', { description: 'Speichert den Ort.', inputSchema: { ort: z.string() }, annotations: { readOnlyHint: false }, _meta: ui('ui://wetter/ansicht') }, async ({ ort }) => ({
    content: [{ type: 'text', text: `Gespeichert: ${ort}` }],
  }));
  s.registerTool('nur_modell', { description: 'Nur für das Modell.', annotations: { readOnlyHint: true }, _meta: { ui: { visibility: ['model'] } } }, async () => ({ content: [{ type: 'text', text: 'Modell' }] }));
  s.registerTool('gross', { description: 'Ansicht zu groß.', annotations: { readOnlyHint: true }, _meta: ui('ui://wetter/gross') }, async () => ({ content: [{ type: 'text', text: 'Groß' }] }));
  s.registerTool('alt', { description: 'Altes Feld.', annotations: { readOnlyHint: true }, _meta: { 'ui/resourceUri': 'ui://wetter/ansicht' } }, async () => ({ content: [{ type: 'text', text: 'Alt' }], structuredContent: { ort: 'Alt', temperatur: 5 } }));
  s.registerResource('wetter-ansicht', 'ui://wetter/ansicht', { title: 'Wetter-Ansicht', mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'text/html;profile=mcp-app',
        text: MOCK_MCP_APP_HTML,
        _meta: { ui: { csp: { connectDomains: ['https://api.wetter.example'], resourceDomains: ['https://cdn.wetter.example'], frameDomains: ['https://frame.example'] }, prefersBorder: true } },
      },
    ],
  }));
  s.registerResource('wetter-gross', 'ui://wetter/gross', { mimeType: 'text/html;profile=mcp-app' }, async (uri) => ({
    contents: [{ uri: uri.href, mimeType: 'text/html;profile=mcp-app', text: `<!doctype html><p>${'x'.repeat(600 * 1024)}</p>` }],
  }));
  return s;
}

const origin = (req: FastifyRequest) => `${req.protocol}://${req.host}`;

/** One request to a stateless Streamable HTTP server (a fresh server per request). */
async function streamable(req: FastifyRequest, reply: FastifyReply, make: () => McpServer = () => mockMcpServer()) {
  const server = make();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await server.connect(transport);
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  const request = new Request(`${origin(req)}${req.url}`, { method: req.method, headers, body: req.method === 'POST' ? JSON.stringify(req.body) : undefined });
  const res = await transport.handleRequest(request, { parsedBody: req.method === 'POST' ? req.body : undefined });
  reply.code(res.status);
  res.headers.forEach((v, k) => reply.header(k, v));
  reply.raw.on('close', () => void server.close());
  return reply.send(res.body ? Readable.fromWeb(res.body as never) : '');
}

export async function aiMockMcpRoutes(api: FastifyInstance) {
  api.all('/_test/mcp', (req, reply) => streamable(req, reply));
  api.all('/_test/mcp-apps', (req, reply) => streamable(req, reply, mockMcpAppsServer));

  /* ---------------- the older SSE transport ---------------- */
  const sse = new Map<string, SSEServerTransport>();
  api.get('/_test/mcp-sse', async (req, reply) => {
    reply.hijack();
    const transport = new SSEServerTransport('/api/v1/_test/mcp-sse/messages', reply.raw);
    sse.set(transport.sessionId, transport);
    reply.raw.on('close', () => sse.delete(transport.sessionId));
    await mockMcpServer('vault-test-sse').connect(transport);
  });
  api.post<{ Querystring: { sessionId?: string } }>('/_test/mcp-sse/messages', async (req, reply) => {
    const t = sse.get(String(req.query.sessionId ?? ''));
    if (!t) return reply.code(404).send({ error: 'unknown session' });
    reply.hijack();
    await t.handlePostMessage(req.raw, reply.raw, req.body);
  });

  /* ---------------- OAuth 2.1: protected server and its sign-in server ---------------- */
  const issuer = (req: FastifyRequest) => `${origin(req)}/api/v1/_test/oauth`;
  const clients = new Map<string, { redirect_uris: string[] }>();
  const codes = new Map<string, { clientId: string; challenge: string; redirect: string }>();
  const tokens = new Set<string>();
  const refresh = new Map<string, string>();
  let issued = 0;

  api.get('/_test/mcp-oauth/.well-known/oauth-protected-resource', async (req) => ({ resource: `${origin(req)}/api/v1/_test/mcp-oauth`, authorization_servers: [issuer(req)] }));
  const metadata = async (req: FastifyRequest) => ({
    issuer: issuer(req),
    authorization_endpoint: `${issuer(req)}/authorize`,
    token_endpoint: `${issuer(req)}/token`,
    registration_endpoint: `${issuer(req)}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    jwks_uri: `${issuer(req)}/jwks`,
  });
  api.get('/_test/oauth/.well-known/openid-configuration', metadata);
  api.post<{ Body: { redirect_uris?: string[] } }>('/_test/oauth/register', async (req, reply) => {
    const id = `mock-client-${clients.size + 1}`;
    clients.set(id, { redirect_uris: req.body?.redirect_uris ?? [] });
    return reply.code(201).send({ ...req.body, client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000) });
  });
  api.get<{ Querystring: Record<string, string> }>('/_test/oauth/authorize', async (req, reply) => {
    const q = req.query;
    const client = clients.get(q.client_id) ?? (q.client_id === 'fester-client' ? { redirect_uris: [q.redirect_uri] } : undefined);
    if (!client || !client.redirect_uris.includes(q.redirect_uri) || q.code_challenge_method !== 'S256') return reply.code(400).send({ error: 'invalid_request' });
    const code = randomBytes(12).toString('hex');
    codes.set(code, { clientId: q.client_id, challenge: q.code_challenge, redirect: q.redirect_uri });
    const back = new URL(q.redirect_uri);
    back.searchParams.set('code', code);
    if (q.state) back.searchParams.set('state', q.state);
    return reply.redirect(back.href);
  });
  api.post<{ Body: Record<string, string> }>('/_test/oauth/token', async (req, reply) => {
    const b = req.body ?? {};
    const issue = () => {
      const access = `mcp-token-${++issued}`;
      const r = `mcp-refresh-${issued}`;
      tokens.add(access);
      refresh.set(r, access);
      return { access_token: access, token_type: 'Bearer', expires_in: 3600, refresh_token: r };
    };
    if (b.grant_type === 'authorization_code') {
      const c = codes.get(b.code);
      codes.delete(b.code);
      const ok = c && c.clientId === b.client_id && c.redirect === b.redirect_uri && createHash('sha256').update(b.code_verifier ?? '').digest('base64url') === c.challenge;
      return ok ? issue() : reply.code(400).send({ error: 'invalid_grant' });
    }
    if (b.grant_type === 'refresh_token' && refresh.has(b.refresh_token)) {
      tokens.delete(refresh.get(b.refresh_token)!);
      refresh.delete(b.refresh_token);
      return issue();
    }
    return reply.code(400).send({ error: 'invalid_grant' });
  });
  /** Tests: all issued tokens become invalid (as if they had expired at the provider). */
  api.post('/_test/oauth/revoke-all', async () => {
    tokens.clear();
    return { ok: true };
  });
  api.all('/_test/mcp-oauth', async (req, reply) => {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
    if (!tokens.has(token)) {
      return reply
        .code(401)
        .header('WWW-Authenticate', `Bearer resource_metadata="${origin(req)}/api/v1/_test/mcp-oauth/.well-known/oauth-protected-resource"`)
        .send({ error: 'invalid_token' });
    }
    return streamable(req, reply);
  });
}
