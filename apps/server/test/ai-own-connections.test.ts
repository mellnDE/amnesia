import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { ChatgptOAuth } from '../src/services/ai/chatgpt-oauth.js';
import { parseRateLimitHeaders, streamChat, type ConnectionConfig } from '../src/services/ai/providers.js';
import { connectionUsageSummaries } from '../src/services/ai/stats.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

const KID = 'own-test-key';
const { publicKey: rsaPub, privateKey: rsaPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...rsaPub.export({ format: 'jwk' }), kid: KID, use: 'sig', alg: 'RS256' };

const signJwt = (payload: Record<string, unknown>) => {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KID })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), rsaPriv).toString('base64url');
  return `${h}.${p}.${sig}`;
};

function startFakeOAuth(): Promise<{ url: string; setNonce: (n: string) => void; close: () => void }> {
  let nonce = '';
  let baseUrl = '';
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const url = req.url ?? '';
      if (url === '/.well-known/jwks.json') return void res.end(JSON.stringify({ keys: [jwk] }));
      if (url === '/api/accounts/oauth/token') {
        const b = Object.fromEntries(new URLSearchParams(raw));
        const idPayload = { iss: baseUrl, aud: b.client_id, sub: 'sub-own-1', email: 'own@example.com', nonce, exp: Math.floor(Date.now() / 1000) + 3600 };
        return void res.end(
          JSON.stringify({
            access_token: signJwt({ sub: 'sub-own-1' }),
            refresh_token: 'rt-own-1',
            expires_in: 3600,
            scope: 'openid email offline_access resource.invoke chatgpt.tokens.use.direct',
            id_token: signJwt(idPayload),
          }),
        );
      }
      if (url === '/v1/models') return void res.end(JSON.stringify({ models: [{ slug: 'gpt-own', display_name: 'GPT Own', visibility: 'list' }] }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) =>
    srv.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${(srv.address() as any).port}`;
      resolve({ url: baseUrl, setNonce: (n) => (nonce = n), close: () => srv.close() });
    }),
  );
}

function startFakeRateLimitedProvider(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/v1/models') {
        return void res.end(JSON.stringify({ data: [{ id: 'gpt-rl', name: 'GPT RL' }] }));
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'x-ratelimit-limit-requests': '100',
          'x-ratelimit-remaining-requests': '97',
          'x-ratelimit-reset-requests': '30s',
          'x-ratelimit-limit-tokens': '50000',
          'x-ratelimit-remaining-tokens': '48500',
          'x-ratelimit-reset-tokens': '1m0s',
        });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hallo RateLimit' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 5 } })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) =>
    srv.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() });
    }),
  );
}

async function ask(baseUrl: string, c: Client, chatId: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${baseUrl}/api/v1/ai/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.headers.get('content-type')?.includes('json')) {
    throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  }
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}

describe('Package C: Rate-limit header parsing', () => {
  it('parses Anthropic, OpenAI, Codex, and Retry-After headers', () => {
    const now = Date.UTC(2026, 11, 6, 12, 0, 0);

    const antHeaders = new Headers({
      'anthropic-ratelimit-requests-limit': '50',
      'anthropic-ratelimit-requests-remaining': '42',
      'anthropic-ratelimit-requests-reset': '2026-12-06T12:01:00.000Z',
      'anthropic-ratelimit-tokens-limit': '100000',
      'anthropic-ratelimit-tokens-remaining': '85000',
      'anthropic-ratelimit-tokens-reset': '2026-12-06T12:00:45.000Z',
    });
    expect(parseRateLimitHeaders(antHeaders, 'anthropic', now)).toEqual({
      rpmLimit: 50,
      rpmRemaining: 42,
      rpmResetAt: '2026-12-06T12:01:00.000Z',
      tpmLimit: 100000,
      tpmRemaining: 85000,
      tpmResetAt: '2026-12-06T12:00:45.000Z',
      source: 'anthropic',
      checkedAt: new Date(now).toISOString(),
    });

    const oaiHeaders = new Headers({
      'x-ratelimit-limit-requests': '500',
      'x-ratelimit-remaining-requests': '499',
      'x-ratelimit-reset-requests': '1m30s',
      'x-ratelimit-limit-tokens': '200000',
      'x-ratelimit-remaining-tokens': '199000',
      'x-ratelimit-reset-tokens': '250ms',
    });
    expect(parseRateLimitHeaders(oaiHeaders, 'openai', now)).toEqual({
      rpmLimit: 500,
      rpmRemaining: 499,
      rpmResetAt: new Date(now + 90_000).toISOString(),
      tpmLimit: 200000,
      tpmRemaining: 199000,
      tpmResetAt: new Date(now + 250).toISOString(),
      source: 'openai',
      checkedAt: new Date(now).toISOString(),
    });

    const codexHeaders = new Headers({
      'x-codex-limit-requests': '60',
      'x-codex-remaining-requests': '0',
      'retry-after': '45',
    });
    expect(parseRateLimitHeaders(codexHeaders, undefined, now)).toEqual({
      rpmLimit: 60,
      rpmRemaining: 0,
      rpmResetAt: new Date(now + 45_000).toISOString(),
      source: 'chatgpt',
      checkedAt: new Date(now).toISOString(),
    });

    expect(parseRateLimitHeaders(new Headers({ 'content-type': 'application/json' }), 'openai', now)).toBeNull();
  });

  it('yields rate_limits event during streamChat', async () => {
    const provider = await startFakeRateLimitedProvider();
    try {
      const cfg: ConnectionConfig = { type: 'openai', baseUrl: `${provider.url}/v1`, apiKey: 'sk-test', headers: {} };
      const events: any[] = [];
      for await (const ev of streamChat(cfg, { model: 'gpt-rl', system: '', messages: [{ role: 'user', text: 'hi', images: [] }], temperature: null, topP: null, maxTokens: null, contextLength: null, think: null }, new AbortController().signal)) {
        events.push(ev);
      }
      const rl = events.find((e) => e.type === 'rate_limits');
      expect(rl?.limits).toMatchObject({ rpmLimit: 100, rpmRemaining: 97, tpmLimit: 50000, tpmRemaining: 48500, source: 'openai' });
    } finally {
      provider.close();
    }
  });
});

describe('Package C: ChatgptOAuth userId binding', () => {
  it('binds pending OAuth state to userId and rejects completion by another user', async () => {
    const fake = await startFakeOAuth();
    try {
      const oauth = new ChatgptOAuth(fake.url, () => 'urn:uuid:11111111-1111-4111-8111-111111111111');
      const started = oauth.start('conn-1', null, { userId: 'user-a' });
      const parsed = new URL(started.url);
      fake.setNonce(parsed.searchParams.get('nonce')!);
      const cb = `http://127.0.0.1:1455/auth/callback?code=ok&state=${started.state}&client_id=oaiapp_123`;

      await expect(oauth.complete('conn-1', cb, null, { expectedUserId: 'user-b' })).rejects.toThrow(/abgelaufen|anderen Versuch/);

      const done = await oauth.complete('conn-1', cb, null, { expectedUserId: 'user-a' });
      expect(done.email).toBe('own@example.com');
    } finally {
      fake.close();
    }
  });
});

describe('Package C: Per-user AI connections, SSRF, isolation & usage', () => {
  let server: TestServer;
  let admin: Client;
  let alice: Client;
  let bob: Client;
  let carol: Client;
  let provider: { url: string; close: () => void };

  beforeAll(async () => {
    provider = await startFakeRateLimitedProvider();
    server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptShareAll: false } });
    admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'ai.connections'] });
    bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use', 'ai.connections'] });
    carol = await createUser(admin, server, 'carol', { capabilities: ['ai.use'] });
  });

  afterAll(async () => {
    await server.close();
    provider.close();
  });

  it('gates /ai/own/* and canManageOwnConnections via capability ai.connections', async () => {
    // Enable at least one model so /ai/config works cleanly.
    const adminConn = (await admin.post('/admin/ai/connections', { name: 'ServerRL', type: 'openai', baseUrl: `${provider.url}/v1`, apiKey: 'sk-srv' })).body.connection.id;
    const synced = await admin.post(`/admin/ai/connections/${adminConn}/sync`);
    await admin.patch(`/admin/ai/models/${synced.body.models[0].id}`, { enabled: true });

    expect((await carol.get('/ai/config')).body.canManageOwnConnections).toBe(false);
    expect((await carol.get('/ai/own/connections')).status).toBe(403);
    expect((await carol.post('/ai/own/connections', { name: 'Mine', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1' })).status).toBe(403);
    expect((await carol.get('/ai/own/usage')).status).toBe(403);

    expect((await alice.get('/ai/config')).body.canManageOwnConnections).toBe(true);
    expect((await admin.get('/ai/config')).body.canManageOwnConnections).toBe(true);
    expect((await alice.get('/ai/own/connections')).status).toBe(200);
    expect((await admin.get('/ai/own/connections')).status).toBe(200);

    // Group policy can grant ai.connections too.
    const grp = (await admin.post('/admin/groups', { name: 'PowerUsers' })).body.group.id;
    const carolId = (await admin.get('/admin/users')).body.users.find((u: any) => u.username === 'carol').id;
    expect((await admin.put(`/admin/groups/${grp}/members/${carolId}`, {})).status).toBe(200);
    expect((await admin.patch(`/admin/groups/${grp}/policy`, { capabilities: ['ai.connections'] })).status).toBe(200);
    expect((await carol.get('/ai/config')).body.canManageOwnConnections).toBe(true);
    expect((await carol.get('/ai/own/connections')).status).toBe(200);
    await admin.patch(`/admin/groups/${grp}/policy`, { capabilities: [] });
  });

  it('blocks SSRF URLs on openai for non-admin users, allows public URLs and allows admins', async () => {
    const blockedUrls = [
      'http://localhost:11434/v1',
      'http://127.0.0.1:8080/v1',
      'http://0.0.0.0:8080/v1',
      'http://[::1]:8080/v1',
      'http://10.0.0.1/v1',
      'http://172.16.0.5/v1',
      'http://192.168.1.10/v1',
      'http://169.254.169.254/latest/meta-data',
      'http://ollama.local/v1',
      'http://llm.internal/v1',
      'http://ollama/v1',
    ];
    for (const baseUrl of blockedUrls) {
      const res = await alice.post('/ai/own/connections', { name: 'Bad', type: 'openai', baseUrl, apiKey: 'sk-1' });
      expect(res.status, `expected 400 for ${baseUrl}`).toBe(400);
    }

    // Disallowed provider type for users.
    const ollamaRes = await alice.post('/ai/own/connections', { name: 'Ollama', type: 'ollama', baseUrl: 'https://example.com' });
    expect(ollamaRes.status).toBe(400);

    // Public URL succeeds for non-admin.
    const pubRes = await alice.post('/ai/own/connections', { name: 'Public OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-pub-1234' });
    expect(pubRes.status).toBe(200);
    expect(pubRes.body.connection).toMatchObject({ name: 'Public OpenAI', isOwn: true, keyHint: '…1234' });

    // SSRF guard also applies on PATCH.
    const patchBad = await alice.patch(`/ai/own/connections/${pubRes.body.connection.id}`, { baseUrl: 'http://127.0.0.1:8080/v1' });
    expect(patchBad.status).toBe(400);
    await alice.req('DELETE', `/ai/own/connections/${pubRes.body.connection.id}`);

    // Admin can still create a local own connection for testing/local usage.
    const adminLocal = await admin.post('/ai/own/connections', { name: 'Admin Local', type: 'openai', baseUrl: `${provider.url}/v1`, apiKey: 'sk-adm' });
    expect(adminLocal.status).toBe(200);
    await admin.req('DELETE', `/ai/own/connections/${adminLocal.body.connection.id}`);
  });

  it('isolates personal connections and models between users and caps at 10 connections', async () => {
    const aConn = (await alice.post('/ai/own/connections', { name: 'Alice OpenAI', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-alice-9999' })).body.connection;
    // Insert a model on Alice's connection directly (since api.openai.com is not reachable offline) and enable it.
    const modelId = 'alice-model-1';
    server.services.db.run(
      "INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind) VALUES (?, ?, 'gpt-4o', 'Alice GPT-4o', 1, 1, 0, '', 999, 'chat')",
      modelId,
      aConn.id,
    );

    // Alice sees it as isOwn in /ai/config and /ai/own/connections.
    const aCfg = await alice.get('/ai/config');
    expect(aCfg.body.models.find((m: any) => m.id === modelId)).toMatchObject({ isOwn: true, name: 'Alice GPT-4o' });
    expect((await alice.get('/ai/own/connections')).body.connections.some((c: any) => c.id === aConn.id)).toBe(true);

    // Bob does NOT see Alice's connection or model anywhere, and gets 404 on every :id endpoint.
    const bCfg = await bob.get('/ai/config');
    expect(bCfg.body.models.some((m: any) => m.id === modelId)).toBe(false);
    expect((await bob.get('/ai/own/connections')).body.connections.some((c: any) => c.id === aConn.id)).toBe(false);
    expect((await bob.patch(`/ai/own/connections/${aConn.id}`, { name: 'Stolen' })).status).toBe(404);
    expect((await bob.req('DELETE', `/ai/own/connections/${aConn.id}`)).status).toBe(404);
    expect((await bob.post(`/ai/own/connections/${aConn.id}/test`, {})).status).toBe(404);
    expect((await bob.post(`/ai/own/connections/${aConn.id}/sync`, {})).status).toBe(404);
    expect((await bob.post(`/ai/own/connections/${aConn.id}/oauth/start`, {})).status).toBe(404);
    expect((await bob.patch(`/ai/own/models/${modelId}`, { displayName: 'Hijacked' })).status).toBe(404);
    expect((await bob.req('DELETE', `/ai/own/models/${modelId}`)).status).toBe(404);

    // Bob cannot manage server-wide admin connections via /ai/own/*.
    const adminConnId = (await admin.get('/admin/ai')).body.connections[0].id;
    expect((await bob.patch(`/ai/own/connections/${adminConnId}`, { name: 'Hijacked' })).status).toBe(404);

    // Enforce max 10 personal connections per user.
    const extraIds: string[] = [];
    for (let i = 2; i <= 10; i++) {
      const r = await alice.post('/ai/own/connections', { name: `Conn ${i}`, type: 'anthropic', apiKey: `sk-ant-${i}` });
      expect(r.status).toBe(200);
      extraIds.push(r.body.connection.id);
    }
    const eleventh = await alice.post('/ai/own/connections', { name: 'Conn 11', type: 'google', apiKey: 'g-11' });
    expect(eleventh.status).toBe(400);

    for (const id of [aConn.id, ...extraIds]) await alice.req('DELETE', `/ai/own/connections/${id}`);
  });

  it('persists rate-limit headers from chat responses and exposes connection usage summaries', async () => {
    await admin.put('/admin/ai/settings', { autoTitle: false, followUps: false });
    const adminRes = await admin.get('/admin/ai');
    expect(adminRes.body.chatgptShareAll).toBe(false);
    const rlConn = adminRes.body.connections.find((c: any) => c.name === 'ServerRL');
    const rlModel = adminRes.body.models.find((m: any) => m.connectionId === rlConn.id);

    const chatId = (await alice.post('/ai/chats', { modelId: rlModel.id })).body.chat.id;
    const events = await ask(server.url, alice, chatId, { parentId: null, content: 'Hallo', modelId: rlModel.id });
    expect(events.find((e) => e.type === 'done')).toBeTruthy();

    const adminAfter = await admin.get('/admin/ai');
    const updatedConn = adminAfter.body.connections.find((c: any) => c.id === rlConn.id);
    expect(updatedConn.rateLimits).toMatchObject({ rpmLimit: 100, rpmRemaining: 97, tpmLimit: 50000, tpmRemaining: 48500 });
    expect(updatedConn.usage).toMatchObject({ todayRequests: 1, todayTokens: 17, weekRequests: 1, weekTokens: 17, monthRequests: 1, monthTokens: 17 });

    const summaries = connectionUsageSummaries(server.services.db, [rlConn.id]);
    expect(summaries[rlConn.id]).toMatchObject({ todayRequests: 1, todayTokens: 17 });

    const ownUsage = await alice.get('/ai/own/usage?days=7');
    expect(ownUsage.status).toBe(200);
    expect(ownUsage.body.today).toEqual({ requests: 1, tokens: 17 });
    expect(ownUsage.body.week).toEqual({ requests: 1, tokens: 17 });
    expect(ownUsage.body.byConnection.length).toBeGreaterThan(0);
  });

  it('enforces AI_CHATGPT_SHARE_ALL=false while preserving legacy null-owner and owned ChatGPT connections', async () => {
    // sharedAll=true is refused when AI_CHATGPT_SHARE_ALL is off.
    const refused = await admin.post('/admin/ai/connections', { name: 'GPT Shared', type: 'chatgpt', baseUrl: 'https://api.openai.com/v1', sharedAll: true });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('AI_CHATGPT_SHARE_ALL');

    // Legacy null-owner ChatGPT connection (no ownerId, no sharedAll) remains visible via USER_ACCESS_SQL.
    const legacy = await admin.post('/admin/ai/connections', { name: 'GPT Legacy', type: 'chatgpt', baseUrl: 'https://api.openai.com/v1' });
    expect(legacy.status).toBe(200);
    expect(legacy.body.connection).toMatchObject({ owner: null, ownerId: null, sharedAll: false });
    server.services.db.run(
      "INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind) VALUES ('m-gpt-leg', ?, 'gpt-5', 'Legacy GPT', 1, 1, 0, '', 991, 'chat')",
      legacy.body.connection.id,
    );
    expect((await alice.get('/ai/config')).body.models.some((m: any) => m.id === 'm-gpt-leg')).toBe(true);
    expect((await bob.get('/ai/config')).body.models.some((m: any) => m.id === 'm-gpt-leg')).toBe(true);

    // Owned ChatGPT connection (ownerId: alice) is visible ONLY to Alice.
    const aliceId = (await admin.get('/admin/users')).body.users.find((u: any) => u.username === 'alice').id;
    const owned = await admin.post('/admin/ai/connections', { name: 'GPT Alice', type: 'chatgpt', baseUrl: 'https://api.openai.com/v1', ownerId: aliceId });
    expect(owned.status).toBe(200);
    expect(owned.body.connection).toMatchObject({ ownerId: aliceId, sharedAll: false });
    server.services.db.run(
      "INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind) VALUES ('m-gpt-alice', ?, 'gpt-5', 'Alice GPT', 1, 1, 0, '', 992, 'chat')",
      owned.body.connection.id,
    );
    expect((await alice.get('/ai/config')).body.models.find((m: any) => m.id === 'm-gpt-alice')).toMatchObject({ isOwn: true });
    expect((await bob.get('/ai/config')).body.models.some((m: any) => m.id === 'm-gpt-alice')).toBe(false);

    await admin.req('DELETE', `/admin/ai/connections/${legacy.body.connection.id}`);
    await admin.req('DELETE', `/admin/ai/connections/${owned.body.connection.id}`);
  });
});

describe('Package C: AI_CHATGPT_SHARE_ALL=true test mode', () => {
  let server: TestServer;
  let admin: Client;
  let alice: Client;
  let bob: Client;

  beforeAll(async () => {
    server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptShareAll: true } });
    admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice2', { capabilities: ['ai.use'] });
    bob = await createUser(admin, server, 'bob2', { capabilities: ['ai.use'] });
  });

  afterAll(async () => {
    await server.close();
  });

  it('allows sharedAll=true for chatgpt when AI_CHATGPT_SHARE_ALL=1 and exposes flag in /admin/ai', async () => {
    const adm = await admin.get('/admin/ai');
    expect(adm.body.chatgptShareAll).toBe(true);

    const created = await admin.post('/admin/ai/connections', { name: 'GPT ShareAll', type: 'chatgpt', baseUrl: 'https://api.openai.com/v1', sharedAll: true });
    expect(created.status).toBe(200);
    expect(created.body.connection).toMatchObject({ sharedAll: true, owner: null, ownerId: null });

    server.services.db.run(
      "INSERT INTO ai_models (id, connection_id, model_id, display_name, enabled, vision, thinking, efforts, sort, kind) VALUES ('m-gpt-share', ?, 'gpt-5', 'Shared GPT', 1, 1, 0, '', 993, 'chat')",
      created.body.connection.id,
    );
    expect((await alice.get('/ai/config')).body.models.some((m: any) => m.id === 'm-gpt-share')).toBe(true);
    expect((await bob.get('/ai/config')).body.models.some((m: any) => m.id === 'm-gpt-share')).toBe(true);
  });

  it('prevents non-admin user.manage/group.manage from granting ai.connections and hardens trailing-dot/key SSRF', async () => {
    const mgr = await createUser(admin, server, 'mgr', {
      capabilities: ['user.manage', 'group.manage', 'ai.use', 'ai.connections'],
    });

    // Non-admin user.manage cannot grant ai.connections when creating or updating a user
    const createAttempt = await mgr.post('/admin/users', {
      username: 'peon',
      displayName: 'Peon',
      password: 'Password!234',
      capabilities: ['ai.use', 'ai.connections'],
    });
    expect(createAttempt.status).toBe(403);

    const peonRes = await mgr.post('/admin/users', {
      username: 'peon',
      displayName: 'Peon',
      password: 'Password!234',
      capabilities: ['ai.use'],
    });
    expect(peonRes.status).toBe(200);
    const patchAttempt = await mgr.patch(`/admin/users/${peonRes.body.user.id}`, {
      capabilities: ['ai.use', 'ai.connections'],
    });
    expect(patchAttempt.status).toBe(403);

    // Non-admin group.manage cannot grant ai.connections to a group (even if mgr holds ai.connections)
    const grpRes = await mgr.post('/admin/groups', { name: 'TeamA' });
    expect(grpRes.status).toBe(200);
    const grpPatch = await mgr.patch(`/admin/groups/${grpRes.body.group.id}/policy`, {
      capabilities: ['ai.use', 'ai.connections'],
    });
    expect(grpPatch.status).toBe(403);

    // Trailing-dot local SSRF, custom baseUrl on plan connection, and baseUrl change without key re-entry
    expect((await mgr.post('/ai/own/connections', { name: 'DotLocalhost', type: 'openai', baseUrl: 'http://localhost./v1', apiKey: 'sk-1' })).status).toBe(400);
    expect((await mgr.post('/ai/own/connections', { name: 'DotLocal', type: 'openai', baseUrl: 'http://printer.local./v1', apiKey: 'sk-1' })).status).toBe(400);
    expect((await mgr.post('/ai/own/connections', { name: 'PlanCustomUrl', type: 'chatgpt', baseUrl: 'https://evil.example.com/v1' })).status).toBe(400);

    const okConn = await mgr.post('/ai/own/connections', { name: 'PubKeyed', type: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-secret-key' });
    expect(okConn.status).toBe(200);
    const moveUrlNoKey = await mgr.patch(`/ai/own/connections/${okConn.body.connection.id}`, {
      baseUrl: 'https://attacker.example.com/v1',
    });
    expect(moveUrlNoKey.status).toBe(400);
  });
});
