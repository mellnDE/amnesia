import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createSseParser,
  MCP_APP_LIMITS,
  mcpAppCsp,
  mcpAppCspHeader,
  mcpAppOrigin,
  mcpAppOriginAllowed,
  mcpAppResourceUri,
  mcpAppsAllowlistSchema,
  mcpAppVisibility,
  type AiStreamEvent,
  type AiToolStep,
} from '@vault/shared';
import { McpService } from '../src/services/ai/mcp.js';
import { MOCK_MCP_APP_HTML } from '../src/routes/ai-mock-mcp.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.20: MCP Apps host – UI resources of MCP tools, CSP allowlist, tool calls of views with approvals, model context. */

describe('MCP Apps: domains and CSP', () => {
  it('accepts only https origins, a wildcard only as a leading "*." before two labels', () => {
    expect(mcpAppOrigin('https://api.example.com')).toBe('https://api.example.com');
    expect(mcpAppOrigin(' HTTPS://API.Example.com/ ')).toBe('https://api.example.com');
    expect(mcpAppOrigin('https://*.example.com')).toBe('https://*.example.com');
    expect(mcpAppOrigin('https://api.example.com:8443')).toBe('https://api.example.com:8443');
    expect(mcpAppOrigin('https://api.example.com:443')).toBe('https://api.example.com');
    for (const bad of [
      'http://api.example.com',
      'wss://api.example.com',
      'https://*',
      'https://*.com',
      '*',
      'https://*.*.example.com',
      'https://a.*.example.com',
      'https://example.com/path',
      'https://user@example.com',
      'https://localhost',
      'https://exa mple.com',
      "https://example.com 'unsafe-inline'",
      'https://example.com;script-src *',
      'https://example.com:0',
      'https://example.com:99999',
      'data:',
      "'self'",
      42,
      null,
    ]) {
      expect(mcpAppOrigin(bad), String(bad)).toBeNull();
    }
  });

  it('matches declared origins against the allowlist (exact or under "*.")', () => {
    const allow = ['https://api.example.com', 'https://*.cdn.example.org'];
    expect(mcpAppOriginAllowed('https://api.example.com', allow)).toBe(true);
    expect(mcpAppOriginAllowed('https://x.cdn.example.org', allow)).toBe(true);
    expect(mcpAppOriginAllowed('https://a.b.cdn.example.org', allow)).toBe(true);
    // The wildcard covers sub-domains only, not the domain itself or look-alikes.
    expect(mcpAppOriginAllowed('https://cdn.example.org', allow)).toBe(false);
    expect(mcpAppOriginAllowed('https://evilcdn.example.org', allow)).toBe(false);
    expect(mcpAppOriginAllowed('https://other.example.com', allow)).toBe(false);
    expect(mcpAppOriginAllowed('https://api.example.com:8443', allow)).toBe(false);
    // A declared wildcard needs exactly that wildcard on the list.
    expect(mcpAppOriginAllowed('https://*.cdn.example.org', allow)).toBe(true);
    expect(mcpAppOriginAllowed('https://*.example.com', allow)).toBe(false);
    expect(mcpAppOriginAllowed('http://api.example.com', allow)).toBe(false);
  });

  it('splits declared domains into allowed and blocked ones; frames and base URIs are never allowed', () => {
    const { csp, blocked } = mcpAppCsp(
      {
        connectDomains: ['https://api.example.com', 'https://evil.example.net', "https://x.com 'unsafe-eval'"],
        resourceDomains: ['https://a.cdn.example.org'],
        frameDomains: ['https://api.example.com'],
        baseUriDomains: ['https://api.example.com'],
      },
      ['https://api.example.com', 'https://*.cdn.example.org'],
    );
    expect(csp).toEqual({ connect: ['https://api.example.com'], resource: ['https://a.cdn.example.org'] });
    expect(blocked).toEqual(['https://evil.example.net', "https://x.com 'unsafe-eval'", 'https://api.example.com']);
    // Nothing on the allowlist: nothing allowed at all.
    expect(mcpAppCsp({ connectDomains: ['https://api.example.com'] }, []).csp).toEqual({ connect: [], resource: [] });
    expect(mcpAppCsp(undefined, ['https://api.example.com'])).toEqual({ csp: { connect: [], resource: [] }, blocked: [] });
  });

  it('builds a network-less CSP by default and adds only allowed domains', () => {
    const none = mcpAppCspHeader(null);
    expect(none).toContain("connect-src 'none'");
    expect(none).toContain("default-src 'none'");
    expect(none).toContain("frame-src 'none'");
    expect(none).toContain('sandbox allow-scripts');
    expect(none).not.toContain('allow-same-origin');
    expect(none).not.toContain('unsafe-eval');
    expect(none).not.toMatch(/https:/);
    const open = mcpAppCspHeader({ connect: ['https://api.example.com'], resource: ['https://*.cdn.example.org'] });
    expect(open).toContain('connect-src https://api.example.com;');
    expect(open).toContain("script-src 'unsafe-inline' https://*.cdn.example.org;");
    expect(open).toContain('img-src data: blob: https://*.cdn.example.org;');
    expect(open).toContain("frame-src 'none'");
  });

  it('validates and normalizes the admin allowlist', () => {
    expect(mcpAppsAllowlistSchema.parse(['https://API.example.com/', 'https://api.example.com', 'https://*.example.org'])).toEqual(['https://api.example.com', 'https://*.example.org']);
    expect(mcpAppsAllowlistSchema.safeParse(['http://example.com']).success).toBe(false);
    expect(mcpAppsAllowlistSchema.safeParse(['*']).success).toBe(false);
    expect(mcpAppsAllowlistSchema.safeParse(Array.from({ length: 101 }, (_, i) => `https://h${i}.example.com`)).success).toBe(false);
  });

  it('reads the resource address and visibility of a tool (also the deprecated flat field)', () => {
    expect(mcpAppResourceUri({ ui: { resourceUri: 'ui://srv/view' } })).toBe('ui://srv/view');
    expect(mcpAppResourceUri({ 'ui/resourceUri': 'ui://srv/old' })).toBe('ui://srv/old');
    expect(mcpAppResourceUri({ ui: { resourceUri: 'https://evil.example.com/x.html' } })).toBeNull();
    expect(mcpAppResourceUri(undefined)).toBeNull();
    expect(mcpAppVisibility(undefined)).toEqual(['model', 'app']);
    expect(mcpAppVisibility({ ui: { visibility: ['app', 'other'] } })).toEqual(['app']);
  });

  it('keeps a result for the view as it is, or only shortened text when it is too big', () => {
    const small = McpService.appResult({ content: [{ type: 'text', text: 'ok' }], structuredContent: { a: 1 } });
    expect(small).toEqual({ content: [{ type: 'text', text: 'ok' }], structuredContent: { a: 1 } });
    const big = McpService.appResult({ content: [{ type: 'text', text: 'y'.repeat(100_000) }], structuredContent: { a: 'z'.repeat(100_000) } });
    expect(big.truncated).toBe(true);
    expect(big.structuredContent).toBeUndefined();
    expect(JSON.stringify(big).length).toBeLessThanOrEqual(MCP_APP_LIMITS.result);
  });
});

/* ---------------- with a server and the test MCP server ---------------- */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let serverId = '';

async function askLive(c: Client, url: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d) as AiStreamEvent));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  return events;
}
const send = async (content: string, c = alice) => askLive(c, `/ai/chats/${(await c.post('/ai/chats', {})).body.chat.id}/messages`, { parentId: null, content });
const final = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
const chatOf = (messageId: string) => server.services.db.get<{ chat_id: string }>('SELECT chat_id FROM ai_messages WHERE id = ?', messageId)!.chat_id;
const toolStep = (events: AiStreamEvent[]) => final(events).extra.steps?.find((s): s is AiToolStep => s.kind === 'tool');

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
  serverId = (await admin.post('/admin/ai/mcp', { name: 'Wetter', transport: 'http', url: `${server.url}/api/v1/_test/mcp-apps` })).body.server.id;
});
afterAll(() => server.close());

describe('MCP Apps: settings', () => {
  it('has the switch on and an empty allowlist by default; the admin list is validated', async () => {
    expect((await admin.get('/admin/ai')).body.settings.mcp).toEqual({ enabled: true, userPrivateHosts: false, appsEnabled: true, appsCspAllowlist: [] });
    expect((await admin.put('/admin/ai/settings', { mcp: { appsCspAllowlist: ['http://api.wetter.example'] } })).status).toBe(400);
    expect((await admin.put('/admin/ai/settings', { mcp: { appsCspAllowlist: ['https://*'] } })).status).toBe(400);
    const ok = await admin.put('/admin/ai/settings', { mcp: { appsCspAllowlist: ['https://API.wetter.example/'] } });
    expect(ok.status).toBe(200);
    expect((await admin.get('/admin/ai')).body.settings.mcp.appsCspAllowlist).toEqual(['https://api.wetter.example']);
    expect((await alice.get('/ai/config')).body.mcp.apps).toBe(true);
    await admin.put('/admin/ai/settings', { mcp: { appsCspAllowlist: [] } });
  });
});

describe('MCP Apps: views of tool calls', () => {
  it('offers the model only tools visible to it', async () => {
    await send('ruf mcp_wetter_wetter {"ort":"Berlin"}');
    const req = (await new Client(server.url).get('/_test/llm/last')).body.last;
    const names = req.tools.map((t: any) => t.function.name);
    expect(names).toEqual(expect.arrayContaining(['mcp_wetter_wetter', 'mcp_wetter_speichern', 'mcp_wetter_nur_modell']));
    // `visibility: ["app"]`: only for views.
    expect(names).not.toContain('mcp_wetter_nachladen');
  });

  it('keeps the UI resource with the step: HTML, arguments, result; no domains without the allowlist', async () => {
    const events = await send('ruf mcp_wetter_wetter {"ort":"Berlin"}');
    const step = toolStep(events)!;
    expect(step).toMatchObject({ state: 'done', source: `mcp:${serverId}`, tool: 'wetter' });
    expect(step.app).toMatchObject({
      uri: 'ui://wetter/ansicht',
      html: MOCK_MCP_APP_HTML,
      input: { ort: 'Berlin' },
      result: { structuredContent: { ort: 'Berlin', temperatur: 21 } },
      tool: { name: 'wetter', title: 'Wetter' },
      prefersBorder: true,
    });
    expect(step.app!.csp).toBeUndefined();
    expect(step.app!.cspToken).toBeUndefined();
    expect(step.app!.blocked).toEqual(['https://api.wetter.example', 'https://cdn.wetter.example', 'https://frame.example']);
    // The live event carried it as well, and a reload shows it (stored with the message).
    const live = events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool').at(-1)!.step;
    expect(live.app?.html).toBe(MOCK_MCP_APP_HTML);
    const chat = (await alice.get(`/ai/chats/${chatOf(final(events).id)}`)).body.chat;
    const stored = chat.messages.find((m: any) => m.id === final(events).id).extra.steps.find((s: any) => s.kind === 'tool');
    expect(stored.app.html).toBe(MOCK_MCP_APP_HTML);
  });

  it('takes the deprecated flat field, skips a resource over the size limit', async () => {
    expect(toolStep(await send('ruf mcp_wetter_alt'))!.app).toMatchObject({ uri: 'ui://wetter/ansicht', result: { structuredContent: { temperatur: 5 } } });
    const big = toolStep(await send('ruf mcp_wetter_gross'))!;
    expect(big.state).toBe('done');
    expect(big.app).toBeUndefined();
  });

  it('allows declared domains only when they are on the allowlist; the sandbox page builds its CSP from the sealed token', async () => {
    await admin.put('/admin/ai/settings', { mcp: { appsCspAllowlist: ['https://api.wetter.example'] } });
    // The resource is cached per connection; the CSP is worked out per call.
    const step = toolStep(await send('ruf mcp_wetter_wetter {"ort":"Köln"}'))!;
    expect(step.app!.csp).toEqual({ connect: ['https://api.wetter.example'], resource: [] });
    expect(step.app!.blocked).toEqual(['https://cdn.wetter.example', 'https://frame.example']);
    const token = step.app!.cspToken!;
    expect(token).toBeTruthy();
    const anon = new Client(server.url);
    const page = await anon.get(`/ai/mcp-app-sandbox?t=${encodeURIComponent(token)}`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain('connect-src https://api.wetter.example;');
    expect(page.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(page.body).toContain('vault-mcp-ready');
    expect(page.body).toContain('localStorage');
    // A forged or changed token: no network.
    const forged = await anon.get(`/ai/mcp-app-sandbox?t=${encodeURIComponent(token.slice(0, -4) + 'AAAA')}`);
    expect(forged.headers.get('content-security-policy')).toContain("connect-src 'none'");
    expect((await anon.get('/ai/mcp-app-sandbox?connect=https://evil.example.com')).headers.get('content-security-policy')).toContain("connect-src 'none'");
    // The admin takes the domain off the list: old tokens lose it too.
    await admin.put('/admin/ai/settings', { mcp: { appsCspAllowlist: [] } });
    expect((await anon.get(`/ai/mcp-app-sandbox?t=${encodeURIComponent(token)}`)).headers.get('content-security-policy')).toContain("connect-src 'none'");
    // Switched off: no views for new calls.
    await admin.put('/admin/ai/settings', { mcp: { appsEnabled: false } });
    expect(toolStep(await send('ruf mcp_wetter_wetter {"ort":"Bonn"}'))!.app).toBeUndefined();
    expect((await alice.get('/ai/config')).body.mcp.apps).toBe(false);
    await admin.put('/admin/ai/settings', { mcp: { appsEnabled: true } });
  });
});

describe('MCP Apps: what a view may do', () => {
  let messageId = '';
  let callId = '';
  const call = (body: unknown, c = alice) => c.post(`/ai/messages/${messageId}/mcp-app/${encodeURIComponent(callId)}/tool`, body);

  beforeAll(async () => {
    const events = await send('ruf mcp_wetter_wetter {"ort":"Berlin"}');
    messageId = final(events).id;
    callId = toolStep(events)!.id;
  });

  it('calls tools of its own server that are meant for views, read-only ones without asking', async () => {
    const r = await call({ name: 'nachladen', arguments: { ort: 'Berlin' } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ result: { content: [{ type: 'text', text: 'Neu: Berlin 22 Grad' }] } });
  });

  it('never calls tools not meant for views, of other servers, or of other users', async () => {
    expect((await call({ name: 'nur_modell', arguments: {} })).status).toBe(403);
    // `echo` lives on another server (and not on this one).
    expect((await call({ name: 'echo', arguments: { text: 'x' } })).status).toBe(404);
    expect((await call({ name: 'nachladen', arguments: { ort: 'x' } }, bob)).status).toBe(404);
    expect((await admin.post(`/ai/messages/${messageId}/mcp-app/unbekannt/tool`, { name: 'nachladen', arguments: {} })).status).toBe(404);
  });

  it('goes through the approval: a card with a nonce bound to the arguments, deny, allow, "in this chat"', async () => {
    const first = await call({ name: 'speichern', arguments: { ort: 'Berlin' } });
    expect(first.status).toBe(200);
    expect(first.body.result).toBeUndefined();
    expect(first.body.approval).toMatchObject({ source: `mcp:${serverId}`, sourceName: 'Wetter', tool: 'speichern', nonce: expect.any(String) });
    const nonce = first.body.approval.nonce;
    // Other arguments with the same nonce do not run (and the nonce is used up).
    expect((await call({ name: 'speichern', arguments: { ort: 'Paris' }, approval: { nonce, decision: 'allow' } })).status).toBe(400);
    expect((await call({ name: 'speichern', arguments: { ort: 'Berlin' }, approval: { nonce, decision: 'allow' } })).status).toBe(400);
    // Deny.
    const again = (await call({ name: 'speichern', arguments: { ort: 'Berlin' } })).body.approval.nonce;
    expect((await call({ name: 'speichern', arguments: { ort: 'Berlin' }, approval: { nonce: again, decision: 'deny' } })).body).toEqual({ denied: true });
    // Another user cannot use a nonce of alice.
    const third = (await call({ name: 'speichern', arguments: { ort: 'Berlin' } })).body.approval.nonce;
    expect((await call({ name: 'speichern', arguments: { ort: 'Berlin' }, approval: { nonce: third, decision: 'allow' } }, bob)).status).toBe(404);
    // Allow once: runs; the next call asks again.
    const fourth = (await call({ name: 'speichern', arguments: { ort: 'Berlin' } })).body.approval.nonce;
    expect((await call({ name: 'speichern', arguments: { ort: 'Berlin' }, approval: { nonce: fourth, decision: 'allow' } })).body).toEqual({
      result: { content: [{ type: 'text', text: 'Gespeichert: Berlin' }] },
    });
    expect((await call({ name: 'speichern', arguments: { ort: 'Berlin' } })).body.approval).toBeTruthy();
    // "In this chat": from now on without asking, also for calls of the model in this chat.
    const fifth = (await call({ name: 'speichern', arguments: { ort: 'Hamburg' } })).body.approval.nonce;
    await call({ name: 'speichern', arguments: { ort: 'Hamburg' }, approval: { nonce: fifth, decision: 'chat' } });
    expect((await call({ name: 'speichern', arguments: { ort: 'Bremen' } })).body).toEqual({ result: { content: [{ type: 'text', text: 'Gespeichert: Bremen' }] } });
  });

  it('respects the admin rule "never" and the user switching a tool off', async () => {
    await admin.patch(`/admin/ai/mcp/${serverId}`, { policy: { nachladen: { approval: 'never' } } });
    await server.services.ai.mcp.disconnect(serverId);
    expect((await call({ name: 'nachladen', arguments: { ort: 'Berlin' } })).status).toBe(403);
    await admin.patch(`/admin/ai/mcp/${serverId}`, { policy: {} });
    await alice.put(`/ai/mcp/${serverId}/prefs`, { policy: { nachladen: { off: true } } });
    await server.services.ai.mcp.disconnect(serverId);
    expect((await call({ name: 'nachladen', arguments: { ort: 'Berlin' } })).status).toBe(403);
    await alice.put(`/ai/mcp/${serverId}/prefs`, { policy: {} });
    expect((await call({ name: 'nachladen', arguments: { ort: 'Berlin' } })).status).toBe(200);
  });

  it('keeps the model context of a view with the answer (small, removable)', async () => {
    const url = `/ai/messages/${messageId}/mcp-app/${encodeURIComponent(callId)}/context`;
    const r = await alice.put(url, { context: { structuredContent: { ort: 'Berlin', einheit: 'Celsius' } } });
    expect(r.status).toBe(200);
    expect(r.body.mcpAppContext[callId]).toMatchObject({ structuredContent: { ort: 'Berlin', einheit: 'Celsius' }, at: expect.any(String) });
    const chat = (await alice.get(`/ai/chats/${chatOf(messageId)}`)).body.chat;
    expect(chat.messages.find((m: any) => m.id === messageId).extra.mcpAppContext[callId].structuredContent).toEqual({ ort: 'Berlin', einheit: 'Celsius' });
    expect((await alice.put(url, { context: { structuredContent: { x: 'y'.repeat(5000) } } })).status).toBe(400);
    expect((await bob.put(url, { context: { structuredContent: { a: 1 } } })).status).toBe(404);
    expect((await alice.put(url, { context: null })).body.mcpAppContext).toEqual({});
  });

  it('limits the calls of the views of one answer', async () => {
    let limited = false;
    for (let i = 0; i < MCP_APP_LIMITS.callsPerMinute + 2 && !limited; i++) limited = (await call({ name: 'nachladen', arguments: { ort: 'Berlin' } })).status === 429;
    expect(limited).toBe(true);
  });

  it('is off with the switch', async () => {
    await admin.put('/admin/ai/settings', { mcp: { appsEnabled: false } });
    expect((await call({ name: 'nachladen', arguments: { ort: 'Berlin' } })).status).toBe(403);
    await admin.put('/admin/ai/settings', { mcp: { appsEnabled: true } });
  });
});
