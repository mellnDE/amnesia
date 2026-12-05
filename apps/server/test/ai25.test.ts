import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { chatgptErrorText, parseCallback } from '../src/services/ai/chatgpt-oauth.js';
import { guessThinking, streamChat, type ConnectionConfig, type ProviderEvent, type StreamRequest } from '../src/services/ai/providers.js';
import { WEB_SEARCH_TOOL } from '../src/services/ai/ai-service.js';
import { Database, MIGRATIONS } from '../src/db.js';
import { usageStats } from '../src/services/ai/stats.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.5: Ask AI – ChatGPT plan via "Sign in with ChatGPT", usage statistics. */

const KID = 'test-key-1';
const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...rsaPub.export({ format: 'jwk' }), kid: KID, use: 'sig', alg: 'RS256' };

const signJwt = (payload: Record<string, unknown>, tamperSig = false) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  let sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), rsaPriv).toString('base64url');
  if (tamperSig) sig = (sig.startsWith('A') ? 'B' : 'A') + sig.slice(1);
  return `${h}.${p}.${sig}`;
};

/** Fake OpenAI: JWKS, token endpoint (codes, refresh), revoke, models and Responses API. */
const openai = {
  url: '',
  bodies: [] as any[],
  tokenRequests: [] as Record<string, string>[],
  revokes: [] as Record<string, string>[],
  nonce: '',
  expiresIn: 3600,
  revoke: false,
  refreshError: null as string | null,
  idClaims: {} as Record<string, unknown>,
  tamperSig: false,
  unauthorizedOnce: false,
  toolTurnOnce: false,
  authErrorCode: null as string | null,
};
function fakeOpenAI(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const url = req.url ?? '';
      if (url === '/.well-known/jwks.json') {
        return void res.end(JSON.stringify({ keys: [jwk] }));
      }
      if (url === '/api/accounts/oauth/revoke') {
        openai.revokes.push(Object.fromEntries(new URLSearchParams(raw)));
        return void res.end(JSON.stringify({ ok: true }));
      }
      if (url === '/api/accounts/oauth/token') {
        const b = Object.fromEntries(new URLSearchParams(raw));
        openai.tokenRequests.push(b);
        if (b.grant_type === 'refresh_token' && openai.refreshError) {
          res.statusCode = 400;
          return void res.end(JSON.stringify({ error: openai.refreshError }));
        }
        if ((b.grant_type === 'refresh_token' && openai.revoke) || (b.grant_type === 'authorization_code' && b.code !== 'good-code')) {
          res.statusCode = 400;
          return void res.end(JSON.stringify({ error: 'invalid_grant' }));
        }
        const idPayload = {
          iss: openai.url,
          aud: b.client_id,
          sub: 'u1',
          email: 'plan@example.com',
          nonce: openai.nonce,
          exp: Math.floor(Date.now() / 1000) + 3600,
          ...openai.idClaims,
        };
        return void res.end(
          JSON.stringify({
            access_token: signJwt({ sub: String(idPayload.sub), n: openai.tokenRequests.length }),
            refresh_token: `rt-plain-${openai.tokenRequests.length}`,
            expires_in: openai.expiresIn,
            scope: 'openid email offline_access resource.invoke chatgpt.tokens.use.direct',
            ...(b.grant_type === 'authorization_code' ? { id_token: signJwt(idPayload, openai.tamperSig) } : {}),
          }),
        );
      }
      if (url === '/v1/models') return void res.end(JSON.stringify({ models: [{ slug: 'gpt-plan', display_name: 'GPT Plan', visibility: 'list' }, { slug: 'secret', visibility: 'hide' }] }));
      if (url === '/v1/responses') {
        const body = JSON.parse(raw);
        openai.bodies.push({ body, auth: req.headers.authorization });
        if (openai.authErrorCode) {
          res.statusCode = 401;
          return void res.end(JSON.stringify({ error: { code: openai.authErrorCode, message: 'Unauthorized' } }));
        }
        if (openai.unauthorizedOnce) {
          openai.unauthorizedOnce = false;
          res.statusCode = 401;
          return void res.end(JSON.stringify({ error: { code: 'invalid_token', message: 'Token expired' } }));
        }
        const hasToolOutput = body.input.some((m: any) => m.type === 'function_call_output');
        const lastUser = body.input.filter((m: any) => m.role === 'user').at(-1);
        const q = (lastUser?.content?.[0]?.text ?? '') as string;
        if (q.includes('limit')) {
          res.statusCode = 429;
          return void res.end(JSON.stringify({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'limit' } }));
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const ev = (type: string, d: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
        if (openai.toolTurnOnce && !hasToolOutput) {
          openai.toolTurnOnce = false;
          openai.unauthorizedOnce = true;
          ev('response.output_item.done', { item: { id: 'fc_1', type: 'function_call', status: 'completed', call_id: 'call_1', name: 'web_search', arguments: '{"query":"test"}' } });
          ev('response.completed', { response: { usage: { input_tokens: 10, output_tokens: 5 } } });
          return void res.end();
        }
        if (q.includes('abbruch')) {
          ev('response.output_text.delta', { delta: 'halb' });
          return void res.end();
        }
        if (q.includes('unvollstaendig')) {
          ev('response.output_text.delta', { delta: 'Teilweise' });
          ev('response.incomplete', { response: { incomplete_details: { reason: 'max_output_tokens' }, usage: { input_tokens: 15, output_tokens: 48 } } });
          return void res.end();
        }
        ev('response.reasoning_summary_text.delta', { delta: 'Überlege. ' });
        ev('response.output_text.delta', { delta: 'Plan ' });
        ev('response.output_text.delta', { delta: 'antwortet' });
        ev('response.completed', { response: { usage: { input_tokens: 30, output_tokens: 2 } } });
        return void res.end();
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const addr = `http://127.0.0.1:${(server.address() as any).port}`;
      openai.url = addr;
      resolve({ url: addr, close: () => server.close() });
    }),
  );
}

let fake: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let connId: string;
let modelId: string;

async function ask(c: Client, url: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}
const answerOf = (events: AiStreamEvent[]) => events.find((e) => e.type === 'done' || e.type === 'error') as any;

beforeAll(async () => {
  fake = await fakeOpenAI();
  server = await startServer({ ai: { secretKey: null, mockProvider: false, chatgptAuthUrl: fake.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
});
afterAll(async () => {
  await server.close();
  fake.close();
});

describe('Sign in with ChatGPT', () => {
  it('reads the pasted callback address', () => {
    expect(parseCallback('http://127.0.0.1:1455/auth/callback?code=abc&state=xyz&client_id=oaiapp_1')).toEqual({ code: 'abc', state: 'xyz', clientId: 'oaiapp_1', error: null });
    expect(parseCallback('?code=abc&state=xyz&issued=oaiapp_2').clientId).toBe('oaiapp_2');
    expect(parseCallback('http://127.0.0.1:1455/auth/callback?error=access_denied&error_description=Nein').error).toBe('access_denied: Nein');
  });

  it('signs in with PKCE, stores the tokens encrypted and never shows them', async () => {
    const created = await admin.post('/admin/ai/connections', { name: 'ChatGPT', type: 'chatgpt', baseUrl: `${fake.url}/v1`, apiKey: 'ignoriert' });
    expect(created.status).toBe(200);
    connId = created.body.connection.id;
    expect(created.body.connection).toMatchObject({ hasKey: false, keyHint: '', oauth: { status: 'signed_out', email: '' } });
    expect((await alice.post(`/admin/ai/connections/${connId}/oauth/start`)).status).toBe(403);

    const start = new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url);
    expect(start.origin + start.pathname).toBe(`${fake.url}/api/accounts/authorize`);
    const q = Object.fromEntries(start.searchParams);
    expect(q).toMatchObject({
      client_id: 'dynamic_agent_client',
      agent_name_hint: 'Vault Server',
      response_type: 'code',
      redirect_uri: 'http://127.0.0.1:1455/auth/callback',
      resource: 'https://api.openai.com/v1',
      code_challenge_method: 'S256',
    });
    expect(q.scope.split(' ')).toContain('chatgpt.tokens.use.direct');
    expect(q.ext_agent_host_id).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    // Stored as JSON like every server setting: /info (which reads them all) keeps working.
    expect((await new Client(server.url).get('/info')).status).toBe(200);
    openai.nonce = q.nonce;

    // Legacy vault-... hostId in settings is migrated automatically to urn:uuid:<UUIDv4>.
    server.services.db.run("UPDATE settings SET value = ? WHERE key = 'ai.hostId'", JSON.stringify('vault-legacy123'));
    const migrated = new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams;
    expect(migrated.get('ext_agent_host_id')).toMatch(/^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(JSON.parse(server.services.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'ai.hostId'")!.value)).toBe(migrated.get('ext_agent_host_id'));
    openai.nonce = migrated.get('nonce')!;

    // Wrong state, then a wrong code: refused, but issued clientId is persisted before tokenRequest fails.
    expect((await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, { callbackUrl: `http://127.0.0.1:1455/auth/callback?code=good-code&state=falsch&client_id=oaiapp_t` })).status).toBe(400);
    const bad = await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, { callbackUrl: `http://127.0.0.1:1455/auth/callback?code=bad&state=${migrated.get('state')}&client_id=oaiapp_t` });
    expect(bad.status).toBe(400);

    // Next start uses persisted clientId AND sets prompt=consent because clientId exists while not connected.
    const start2 = Object.fromEntries(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams);
    expect(start2.client_id).toBe('oaiapp_t');
    expect(start2.prompt).toBe('consent');
    openai.nonce = start2.nonce;
    const done = await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, { callbackUrl: `http://127.0.0.1:1455/auth/callback?code=good-code&state=${start2.state}&client_id=oaiapp_t` });
    expect(done.status).toBe(200);
    expect(done.body.connection).toMatchObject({ hasKey: true, keyHint: '', oauth: { status: 'connected', email: 'plan@example.com', limitHitAt: null } });
    const exchange = openai.tokenRequests.at(-1)!;
    expect(exchange).toMatchObject({ grant_type: 'authorization_code', client_id: 'oaiapp_t', redirect_uri: 'http://127.0.0.1:1455/auth/callback', resource: 'https://api.openai.com/v1' });
    expect(exchange.code_verifier.length).toBeGreaterThan(40);
    const stored = server.services.db.get<{ api_key_enc: string }>('SELECT api_key_enc FROM ai_connections WHERE id = ?', connId)!;
    expect(stored.api_key_enc).not.toContain('rt-plain-');
    expect(JSON.stringify((await admin.get('/admin/ai')).body)).not.toContain('rt-plain-');
    expect(JSON.stringify((await admin.get('/admin/audit')).body)).not.toContain('rt-plain-');

    // The next sign-in uses the issued client id.
    expect(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams.get('client_id')).toBe('oaiapp_t');
  });

  it('lists the plan models and answers through the Responses API', async () => {
    const sync = await admin.post(`/admin/ai/connections/${connId}/sync`);
    // 2.17.0: besides the chat models the entry for pictures (the Responses API's image tool).
    expect(sync.body.models.map((m: any) => [m.modelId, m.kind])).toEqual([
      ['gpt-plan', 'chat'],
      ['image_generation', 'image'],
    ]);
    modelId = sync.body.models[0].id;
    await admin.patch(`/admin/ai/models/${modelId}`, { enabled: true, isDefault: true, thinking: true });
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    const events = await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Hallo Plan', think: true });
    const msg = answerOf(events).message;
    expect(msg).toMatchObject({ content: 'Plan antwortet', reasoning: 'Überlege. ', tokensIn: 30, tokensOut: 2 });
    const sent = openai.bodies.find((b) => b.body.input.at(-1).content[0].text === 'Hallo Plan')!;
    expect(sent.auth).toMatch(/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(sent.body).toMatchObject({ model: 'gpt-plan', store: false, stream: true, reasoning: { summary: 'auto' } });
    expect(sent.body).not.toHaveProperty('temperature');
    expect(sent.body).not.toHaveProperty('max_output_tokens');
    expect(sent.body.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: 'Hallo Plan' }] }]);
    expect(typeof sent.body.instructions === 'string' || sent.body.instructions === undefined).toBe(true);

    // A stream that ends without response.completed is an error.
    const cut = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'abbruch' }));
    expect(cut.type).toBe('error');
  });

  it('notes the plan limit and clears it with the next answer', async () => {
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    const err = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'über dem limit' }));
    expect(err.type).toBe('error');
    expect(err.message).toContain('Nutzungslimit des ChatGPT-Abos');
    const conn = (await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === connId);
    expect(conn.oauth.limitHitAt).toBeTruthy();
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'wieder gut' });
    expect((await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === connId).oauth.limitHitAt).toBeNull();
  });

  it('refreshes the access token shortly before it runs out and asks for a new sign-in when revoked', async () => {
    // Sign in again with short-lived tokens.
    openai.expiresIn = 60;
    const s = Object.fromEntries(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams);
    openai.nonce = s.nonce;
    await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, { callbackUrl: `http://127.0.0.1:1455/auth/callback?code=good-code&state=${s.state}&client_id=oaiapp_t` });
    openai.expiresIn = 3600;
    const before = openai.tokenRequests.length;
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'mit neuem Token' });
    const refresh = openai.tokenRequests.slice(before).find((r) => r.grant_type === 'refresh_token');
    expect(refresh).toMatchObject({ client_id: 'oaiapp_t', refresh_token: `rt-plain-${before}` });
    // The rotated token is used next time (no second refresh while it is valid).
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'noch einmal' });
    expect(openai.tokenRequests.slice(before).filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1);

    // Revoked: the connection asks for a new sign-in.
    openai.expiresIn = 60;
    const s2 = Object.fromEntries(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams);
    openai.nonce = s2.nonce;
    await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, { callbackUrl: `http://127.0.0.1:1455/auth/callback?code=good-code&state=${s2.state}&client_id=oaiapp_t` });
    openai.revoke = true;
    const err = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'abgelaufen' }));
    expect(err.message).toContain('neu anmelden');
    expect((await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === connId)).toMatchObject({ hasKey: false, oauth: { status: 'reauth' } });
    openai.revoke = false;
    openai.expiresIn = 3600;

    const revokesBefore = openai.revokes.length;
    const out = await admin.post(`/admin/ai/connections/${connId}/oauth/logout`);
    expect(out.body.connection.oauth.status).toBe('signed_out');
    // Revoked state had already cleared api_key_enc; sign in again to test explicit revocation + resetClient.
    const s3 = Object.fromEntries(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams);
    openai.nonce = s3.nonce;
    await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, { callbackUrl: `http://127.0.0.1:1455/auth/callback?code=good-code&state=${s3.state}&client_id=oaiapp_t` });
    const out2 = await admin.post(`/admin/ai/connections/${connId}/oauth/logout`, { resetClient: true });
    expect(out2.body.connection.oauth).toMatchObject({ status: 'signed_out', email: '' });
    expect(openai.revokes.length).toBe(revokesBefore + 1);
    expect(openai.revokes.at(-1)).toMatchObject({ client_id: 'oaiapp_t', token_type_hint: 'refresh_token' });
    // After resetClient: next oauth/start uses dynamic_agent_client again.
    expect(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams.get('client_id')).toBe('dynamic_agent_client');
  });

  it('verifies id_token via JWKS and enforces expectedSub until resetClient', async () => {
    const startAndComplete = async (claims: Record<string, unknown>, tamper = false, clientId = 'oaiapp_t') => {
      const s = Object.fromEntries(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams);
      openai.nonce = s.nonce;
      openai.idClaims = claims;
      openai.tamperSig = tamper;
      try {
        return await admin.post(`/admin/ai/connections/${connId}/oauth/complete`, {
          callbackUrl: `http://127.0.0.1:1455/auth/callback?code=good-code&state=${s.state}&client_id=${clientId}`,
        });
      } finally {
        openai.idClaims = {};
        openai.tamperSig = false;
      }
    };

    expect((await startAndComplete({}, true)).status).toBe(400);
    expect((await startAndComplete({ iss: 'https://evil.example' })).status).toBe(400);
    expect((await startAndComplete({ aud: 'other-client' })).status).toBe(400);
    expect((await startAndComplete({ nonce: 'wrong-nonce' })).status).toBe(400);
    expect((await startAndComplete({ exp: Math.floor(Date.now() / 1000) - 300 })).status).toBe(400);

    // Valid sign-in as user u1.
    expect((await startAndComplete({ sub: 'u1', email: 'u1@example.com' })).status).toBe(200);
    // Auth error marks reauth: true, keeping sub=u1 and clientId=oaiapp_t.
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    openai.authErrorCode = 'chatpass_v2_scope_not_authorized';
    let errEv: any;
    try {
      errEv = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'auth kaputt' }));
    } finally {
      openai.authErrorCode = null;
    }
    expect(errEv.type).toBe('error');
    expect(errEv.message).toContain('neu anmelden');
    expect((await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === connId).oauth.status).toBe('reauth');

    // Reauth with a different sub is rejected until resetClient is used.
    const wrongUser = await startAndComplete({ sub: 'u2', email: 'u2@example.com' });
    expect(wrongUser.status).toBe(400);
    expect(wrongUser.body.message).toContain('Anderes Konto');

    await admin.post(`/admin/ai/connections/${connId}/oauth/logout`, { resetClient: true });
    const switched = await startAndComplete({ sub: 'u2', email: 'u2@example.com' }, false, 'oaiapp_u2');
    expect(switched.status).toBe(200);
    expect(switched.body.connection.oauth).toMatchObject({ status: 'connected', email: 'u2@example.com' });

    // invalid_client on refresh clears clientId alongside reauth: true.
    openai.expiresIn = 60;
    expect((await startAndComplete({ sub: 'u2', email: 'u2@example.com' }, false, 'oaiapp_u2')).status).toBe(200);
    openai.expiresIn = 3600;
    openai.refreshError = 'invalid_client';
    const inv = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'invalid client' }));
    expect(inv.type).toBe('error');
    openai.refreshError = null;
    expect(new URL((await admin.post(`/admin/ai/connections/${connId}/oauth/start`)).body.url).searchParams.get('client_id')).toBe('dynamic_agent_client');

    // Re-connect cleanly for subsequent tests.
    expect((await startAndComplete({ sub: 'u1', email: 'plan@example.com' }, false, 'oaiapp_t')).status).toBe(200);
  });

  it('handles gpt-6 thinking, response.incomplete truncation, multi-turn 401 refresh, and speech rejection', async () => {
    expect(guessThinking('gpt-5')).toBe(true);
    expect(guessThinking('gpt-6')).toBe(true);
    expect(guessThinking('gpt-10-mini')).toBe(true);
    expect(guessThinking('gpt-4o')).toBe(false);
    expect(chatgptErrorText('subscription_sharing_v2_usage_limit_exceeded')).toContain('Nutzungslimit');
    expect(chatgptErrorText('chatpass_v2_invalid_authorization_context')).toContain('neu anmelden');
    expect(chatgptErrorText('subscription_sharing_route_not_supported')).toContain('unterstützt');

    // response.incomplete with max_output_tokens yields truncated instead of throwing.
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    const trunc = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'unvollstaendig' }));
    expect(trunc).toMatchObject({ type: 'done' });
    expect(trunc.message.content).toBe('Teilweise');
    expect(trunc.message.extra.truncated).toBe(true);

    // Multi-turn tool loop: turn 0 emits tool_call, turn 1 receives 401 once -> refreshes token & retries turn 1.
    server.services.ai.toolSources.push({
      tools: () => ({
        tools: [
          {
            name: WEB_SEARCH_TOOL.name,
            source: 'test',
            sourceName: 'Test',
            tool: WEB_SEARCH_TOOL.name,
            description: WEB_SEARCH_TOOL.description,
            parameters: WEB_SEARCH_TOOL.parameters,
            approval: 'auto',
            mode: 'search',
            async *run() {
              return { text: 'Suchergebnis' };
            },
          },
        ],
      }),
    });
    const reqBefore = openai.tokenRequests.length;
    openai.toolTurnOnce = true;
    const multi = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'mit werkzeug', tools: { webSearch: true } }));
    expect(multi.type).toBe('done');
    expect(multi.message.content).toBe('Plan antwortet');
    expect(openai.tokenRequests.slice(reqBefore).some((r) => r.grant_type === 'refresh_token')).toBe(true);

    // Live STT/TTS rejects chatgpt connections.
    expect((await admin.put('/admin/ai/settings', { voice: { connectionId: connId } })).status).toBe(400);
    expect((await admin.put('/admin/ai/settings', { voice: { ttsConnectionId: connId } })).status).toBe(400);
  });
});

describe('usage statistics', () => {
  it('counts requests per user, model, connection and kind – without contents', async () => {
    expect((await alice.get('/admin/ai/stats')).status).toBe(403);
    const stats = (await admin.get('/admin/ai/stats?days=30')).body;
    expect(stats.days).toBe(30);
    expect(stats.perDay).toHaveLength(31);
    expect(stats.totals.requests).toBeGreaterThanOrEqual(7);
    expect(stats.totals.errors).toBeGreaterThanOrEqual(3);
    expect(stats.totals.users).toBe(1);
    expect(stats.byUser[0]).toMatchObject({ label: 'alice' });
    expect(stats.byModel[0]).toMatchObject({ label: 'GPT Plan', sub: 'ChatGPT' });
    expect(stats.byConnection[0]).toMatchObject({ label: 'ChatGPT', sub: 'chatgpt' });
    expect(stats.byKind.map((k: any) => k.key)).toEqual(expect.arrayContaining(['chat', 'title']));
    expect(stats.byModel[0].tokensIn).toBeGreaterThanOrEqual(30);
    expect(JSON.stringify(stats)).not.toContain('Hallo Plan');
    // Deleting the chats keeps the statistics.
    for (const c of (await alice.get('/ai/chats')).body.chats) await alice.del(`/ai/chats/${c.id}`);
    expect((await admin.get('/admin/ai/stats?days=0')).body.totals.requests).toBe(stats.totals.requests);
  });

  it('carries over the answers stored before 2.5', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-mig-'));
    const file = path.join(dir, 'db.sqlite');
    const raw = new DatabaseSync(file);
    for (const sql of MIGRATIONS.slice(0, 12)) raw.exec(sql);
    raw.exec('PRAGMA user_version = 12');
    raw.exec(`INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u1', 'bea', 'Bea', 'x', '2026-01-01T00:00:00Z');
      INSERT INTO ai_connections (id, name, type, base_url, created_at) VALUES ('c1', 'Ollama', 'ollama', 'http://x', '2026-01-01T00:00:00Z');
      INSERT INTO ai_models (id, connection_id, model_id) VALUES ('m1', 'c1', 'qwen');
      INSERT INTO ai_chats (id, user_id, title, created_at, updated_at) VALUES ('ch', 'u1', 't', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      INSERT INTO ai_messages (id, chat_id, role, content, model_id, model_name, status, tokens_in, tokens_out, created_at) VALUES
        ('a', 'ch', 'user', 'frage', NULL, NULL, 'done', NULL, NULL, '2026-01-02T10:00:00Z'),
        ('b', 'ch', 'assistant', 'antwort', 'm1', 'qwen', 'done', 10, 5, '2026-01-02T10:00:01Z'),
        ('c', 'ch', 'assistant', '', 'm1', 'qwen', 'error', NULL, NULL, '2026-01-03T10:00:01Z');`);
    raw.close();
    const db = new Database(file);
    const stats = usageStats(db, 0, Date.parse('2026-01-05T12:00:00Z'));
    expect(stats.totals).toMatchObject({ requests: 2, tokensIn: 10, tokensOut: 5, errors: 1, users: 1 });
    expect(stats.byUser[0].label).toBe('Bea');
    expect(stats.byConnection[0]).toMatchObject({ label: 'Ollama', sub: 'ollama' });
    expect(stats.perDay.map((d) => d.day)).toEqual(['2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05']);
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
