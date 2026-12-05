import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hostPort, Reachability, tcpConnect, type Connector } from '../src/services/ai/reachability.js';
import { ProviderError } from '../src/services/ai/providers.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * R2-01: a task model whose server is gone (local Ollama off) made every title, memory and follow-up wait ~10 s for
 * the system's connect timeout and fail silently. Now a short connect check fails at once, remembered for a while,
 * and the admin sees it; nothing switches to another model.
 */

describe('Reachability', () => {
  it('reads host and port of http(s) URLs only', () => {
    expect(hostPort('http://192.168.1.10:11434')).toEqual({ host: '192.168.1.10', port: 11434 });
    expect(hostPort('https://api.example.com/v1')).toEqual({ host: 'api.example.com', port: 443 });
    expect(hostPort('http://[::1]:8080/')).toEqual({ host: '::1', port: 8080 });
    expect(hostPort('http://ollama')).toEqual({ host: 'ollama', port: 80 });
    expect(hostPort('file:///x')).toBeNull();
    expect(hostPort('kein url')).toBeNull();
    expect(hostPort('')).toBeNull();
  });

  it('fails fast, remembers failures for a while and successes longer, and checks once for parallel callers', async () => {
    let clock = 1_000_000;
    let up = false;
    let calls = 0;
    const connect: Connector = async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 5));
      if (!up) throw Object.assign(new Error('x'), { code: 'EHOSTUNREACH' });
    };
    const r = new Reachability({ connect, now: () => clock, okMs: 60_000, failMs: 15_000 });
    // Two callers at once: one check.
    const both = await Promise.allSettled([r.ensure('c', 'http://o:11434'), r.ensure('c', 'http://o:11434')]);
    expect(both.map((b) => b.status)).toEqual(['rejected', 'rejected']);
    expect((both[0] as PromiseRejectedResult).reason).toBeInstanceOf(ProviderError);
    expect(String((both[0] as PromiseRejectedResult).reason.message)).toBe('Verbindung fehlgeschlagen: EHOSTUNREACH');
    expect(calls).toBe(1);
    // Within 15 s: no new check, still failing.
    clock += 10_000;
    await expect(r.ensure('c', 'http://o:11434')).rejects.toThrow(/EHOSTUNREACH/);
    expect(calls).toBe(1);
    // Back after 15 s.
    up = true;
    clock += 6_000;
    await r.ensure('c', 'http://o:11434');
    expect(calls).toBe(2);
    expect(r.state('c')).toMatchObject({ reachable: true });
    // Reachable: remembered for 60 s.
    up = false;
    clock += 59_000;
    await r.ensure('c', 'http://o:11434');
    expect(calls).toBe(2);
    // A forced check (admin page) asks now.
    expect(await r.check('c', 'http://o:11434', true)).toMatchObject({ reachable: false, error: 'EHOSTUNREACH' });
    // No URL (local CLI): nothing to check.
    await r.ensure('x', null);
    expect(calls).toBe(3);
  });

  it('connects over TCP: a listening port, a closed one, a timeout', async () => {
    const server = http.createServer((_q, s) => s.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    await expect(tcpConnect('127.0.0.1', port, 2000)).resolves.toBeUndefined();
    server.close();
    await new Promise((r) => setTimeout(r, 50));
    await expect(tcpConnect('127.0.0.1', port, 2000)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    // 10.255.255.1 is not routed in most networks; when it is refused at once instead, the timeout is not reached.
    const t0 = Date.now();
    await expect(tcpConnect('10.255.255.1', 9, 300)).rejects.toBeTruthy();
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('task model that is gone', () => {
  let srv: TestServer;
  let admin: Client;
  let deadModel = '';
  let liveModel = '';

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(srv);
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    for (const m of (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[]) {
      await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
      if (m.modelId === 'mock-model') liveModel = m.id;
    }
    // "Ollama im Homelab", switched off: a connection whose host never answers (the connector simulates the wait).
    const dead = (await admin.post('/admin/ai/connections', { name: 'Ollama Homelab', type: 'ollama', baseUrl: 'http://192.0.2.10:11434' })).body.connection;
    // Added like a model from the list (the sync would need the server): enabled chat model of that connection.
    deadModel = 'deadmodel000001';
    srv.services.db.run("INSERT INTO ai_models (id, connection_id, model_id, enabled) VALUES (?, ?, 'ministral-3:3b', 1)", deadModel, dead.id);
    await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, memory: true, autoTitle: true, titleModel: deadModel });
  }, 30_000);
  afterAll(async () => srv?.close());

  it('sorting a memory in does not wait for the connect timeout, again and again', async () => {
    let calls = 0;
    (srv.services.ai as any).reach = new Reachability({
      connectMs: 2500,
      connect: async (_h, _p, ms) => {
        calls++;
        // Like an unreachable host: nothing happens until the limit.
        await new Promise((r) => setTimeout(r, Math.min(ms, 400)));
        throw Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
      },
    });
    const t0 = Date.now();
    const first = await admin.post('/ai/memories', { content: 'Ich habe eine Katze namens Mila' });
    expect(first.status).toBe(200);
    expect(first.body.memory.category).toBe('sonstiges');
    const t1 = Date.now();
    for (let i = 0; i < 3; i++) expect((await admin.post('/ai/memories', { content: `Fakt ${i}` })).status).toBe(200);
    // The first one waited for the (shortened) check, the next ones not at all.
    expect(t1 - t0).toBeLessThan(2000);
    expect(Date.now() - t1).toBeLessThan(600);
    expect(calls).toBe(1);
  });

  it('shows the admin that the task model cannot be reached, and when it is back', async () => {
    let up = false;
    (srv.services.ai as any).reach = new Reachability({
      connect: async () => {
        if (!up) throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' });
      },
    });
    const down = await admin.get('/admin/ai/task-model-status');
    expect(down.status).toBe(200);
    expect(down.body.status).toMatchObject({ modelId: deadModel, connection: 'Ollama Homelab', reachable: false, error: 'ECONNREFUSED' });
    up = true;
    expect((await admin.get('/admin/ai/task-model-status')).body.status).toMatchObject({ reachable: true });
    // Without a task model of its own (the chat's model): nothing to show.
    await admin.put('/admin/ai/settings', { titleModel: '' });
    expect((await admin.get('/admin/ai/task-model-status')).body.status).toBeNull();
    await admin.put('/admin/ai/settings', { titleModel: deadModel });
  });

  it('a working connection is checked once and then remembered (no check per request)', async () => {
    let calls = 0;
    (srv.services.ai as any).reach = new Reachability({
      connect: async (h, p, ms) => {
        calls++;
        return tcpConnect(h, p, ms);
      },
    });
    await admin.put('/admin/ai/settings', { titleModel: liveModel });
    for (let i = 0; i < 3; i++) expect((await admin.post('/ai/memories', { content: `Ich mag Tee ${i}` })).status).toBe(200);
    expect(calls).toBe(1);
    await admin.put('/admin/ai/settings', { titleModel: deadModel });
  });

  it('only for admins', async () => {
    const anon = new Client(srv.url);
    expect((await anon.get('/admin/ai/task-model-status')).status).toBe(401);
  });
});
