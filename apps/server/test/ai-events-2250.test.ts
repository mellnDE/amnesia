import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createSseParser, type AiLiveEvent } from '@vault/shared';
import { AiEvents, type AiEventAccess, type AiEventSink } from '../src/services/ai/ai-events.js';
import type { Database } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, waitFor, sleep, type TestServer } from './helpers.js';

/**
 * Live channel of Ask AI (2.25, D1, R2-F08): one event stream per user; events with ids and stamps only, to the owner
 * (package B: readers too), throttled while an answer streams, bounded per user and in total, slow readers lose events
 * (and get `resync`) instead of growing the server's memory, revoked rights close the stream.
 */

vi.setConfig({ testTimeout: 30_000 });

/* ---------------- the bus alone ---------------- */

class FakeSink implements AiEventSink {
  chunks: string[] = [];
  ended = false;
  pending = 0;
  /** Simulates a reader that does not read: every write stays in the buffer. */
  stuck = false;
  drains: (() => void)[] = [];
  write(chunk: string) {
    this.chunks.push(chunk);
    if (this.stuck) this.pending += chunk.length;
    return !this.stuck || this.pending < 16 * 1024;
  }
  end() {
    this.ended = true;
  }
  buffered() {
    return this.pending;
  }
  onDrain(fn: () => void) {
    this.drains.push(fn);
  }
  drain() {
    this.stuck = false;
    this.pending = 0;
    for (const fn of this.drains.splice(0)) fn();
  }
  events(): AiLiveEvent[] {
    return this.chunks.filter((c) => c.includes('data: ')).map((c) => JSON.parse(c.slice(c.indexOf('data: ') + 6).split('\n')[0]));
  }
}

const owners: Record<string, string> = { c1: 'alice', c2: 'bob', f1: 'alice' };
const access: AiEventAccess = {
  recipientsForChat: (id) => (owners[id] ? [owners[id]] : []),
  recipientsForFolder: (id) => (owners[id] ? [owners[id]] : []),
  canReadChat: (u, id) => owners[id] === u,
  canReadFolder: (u, id) => owners[id] === u,
};
const bus = (o: ConstructorParameters<typeof AiEvents>[1] = {}) => {
  const b = new AiEvents({} as Database, o);
  b.access = access;
  return b;
};

describe('AiEvents (bus)', () => {
  it('delivers to the owner only, with ids and a stamp, never content', () => {
    const b = bus();
    const a = new FakeSink();
    const x = new FakeSink();
    b.connect('alice', 's1', a);
    b.connect('bob', 's2', x);
    b.chatChanged('c1', { meta: true });
    b.chatCreated('c1');
    b.folderChanged('f1', 'alice');
    expect(a.events().map((e) => e.type)).toEqual(['hello', 'chat.changed', 'chat.created', 'folder.changed']);
    expect(a.events()[1]).toMatchObject({ type: 'chat.changed', chatId: 'c1', meta: true });
    expect(Object.keys(a.events()[1]).sort()).toEqual(['chatId', 'meta', 'stamp', 'type']);
    // retry hint for EventSource clients
    expect(a.chunks[0]).toMatch(/^retry: \d+\n\n/);
    expect(x.events().map((e) => e.type)).toEqual(['hello']);
    b.closeAll();
  });

  it('checks the right to read at sending (a revoked reader hears nothing more)', () => {
    const b = bus();
    const a = new FakeSink();
    b.connect('alice', 's1', a);
    owners.c1 = 'carol';
    b.chatChanged('c1', { flush: true });
    owners.c1 = 'alice';
    expect(a.events().filter((e) => e.type === 'chat.changed')).toHaveLength(0);
    b.closeAll();
  });

  it('chat.deleted goes to the readers known before the delete', () => {
    const b = bus();
    const a = new FakeSink();
    b.connect('alice', 's1', a);
    b.chatDeleted('gone', ['alice', 'bob']);
    expect(a.events().at(-1)).toMatchObject({ type: 'chat.deleted', chatId: 'gone' });
    b.closeAll();
  });

  it('costs nothing while nobody listens (no rights lookup)', () => {
    const b = bus();
    const spy = vi.fn(() => ['alice']);
    b.access = { ...access, recipientsForChat: spy };
    for (let i = 0; i < 100; i++) b.chatChanged('c1');
    b.goal('c1');
    expect(spy).not.toHaveBeenCalled();
  });

  it('S-143: at most 8 connections per user (the oldest closes), a total limit refuses more', () => {
    const b = bus({ total: 10 });
    const sinks = Array.from({ length: 9 }, () => new FakeSink());
    sinks.forEach((s) => expect(b.connect('alice', 's1', s)).not.toBeNull());
    expect(b.connectionsOf('alice')).toBe(8);
    expect(sinks[0].ended).toBe(true);
    expect(sinks.slice(1).every((s) => !s.ended)).toBe(true);
    expect(b.connect('bob', 's2', new FakeSink())).not.toBeNull();
    expect(b.connect('bob', 's2', new FakeSink())).not.toBeNull();
    expect(b.connect('carol', 's3', new FakeSink())).toBeNull();
    expect(b.stats.refused).toBe(1);
    b.closeAll();
    expect(b.connections).toBe(0);
  });

  it('heartbeat: a comment line every 25 s; a user without the right or session is closed', () => {
    vi.useFakeTimers();
    try {
      const b = bus();
      const a = new FakeSink();
      const x = new FakeSink();
      let ok = true;
      b.allowed = (u) => u === 'bob' || ok;
      b.connect('alice', 's1', a);
      b.connect('bob', 's2', x);
      vi.advanceTimersByTime(25_000);
      expect(a.chunks.at(-1)).toBe(': ping\n\n');
      ok = false;
      vi.advanceTimersByTime(25_000);
      expect(a.ended).toBe(true);
      expect(x.ended).toBe(false);
      expect(b.connections).toBe(1);
      b.closeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('endSession, endUser and recheckUser close at once', () => {
    const b = bus();
    const s1 = new FakeSink();
    const s2 = new FakeSink();
    const s3 = new FakeSink();
    b.connect('alice', 's1', s1);
    b.connect('alice', 's2', s2);
    b.connect('bob', 's3', s3);
    b.endSession('s1');
    expect([s1.ended, s2.ended, s3.ended]).toEqual([true, false, false]);
    b.allowed = (u) => u !== 'bob';
    b.recheckUser('bob');
    expect(s3.ended).toBe(true);
    b.endUser('alice', 's2');
    expect(s2.ended).toBe(false);
    b.endUser('alice');
    expect(s2.ended).toBe(true);
    expect(b.connections).toBe(0);
  });

  it('throttles chat.changed to one per second and chat (the last one is never lost, meta merges, flush goes at once)', () => {
    vi.useFakeTimers();
    try {
      const b = bus();
      const a = new FakeSink();
      b.connect('alice', 's1', a);
      const changed = () => a.events().filter((e) => e.type === 'chat.changed');
      for (let i = 0; i < 50; i++) {
        b.chatChanged('c1', { meta: i === 10 });
        vi.advanceTimersByTime(20);
      }
      // 1 s of streaming: the first at once, then one after the window.
      expect(changed()).toHaveLength(2);
      vi.advanceTimersByTime(1000);
      expect(changed()).toHaveLength(2);
      expect(changed()[1]).toMatchObject({ meta: true });
      b.chatChanged('c1');
      b.chatChanged('c1', { meta: true, flush: true });
      expect(changed()).toHaveLength(4);
      expect(changed()[3]).toMatchObject({ meta: true });
      // Other chats are not held back by it.
      owners.c3 = 'alice';
      b.chatChanged('c3');
      expect(changed()).toHaveLength(5);
      delete owners.c3;
      b.closeAll();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a slow reader loses events instead of growing memory, gets resync after draining, and is closed if it never drains', () => {
    vi.useFakeTimers();
    try {
      const b = bus({ maxBuffered: 4096 });
      const slow = new FakeSink();
      const fast = new FakeSink();
      b.connect('alice', 's1', slow);
      b.connect('alice', 's2', fast);
      slow.stuck = true;
      // 100 000 events at a reader that reads nothing.
      for (let i = 0; i < 100_000; i++) b.chatDeleted(`x${i}`, ['alice']);
      // Only the first writes reached its buffer (below the socket's high-water mark), the rest was dropped.
      expect(slow.pending).toBeLessThan(20 * 1024);
      expect(slow.chunks.length).toBeLessThan(400);
      expect(fast.events().filter((e) => e.type === 'chat.deleted')).toHaveLength(100_000);
      expect(b.stats.dropped).toBeGreaterThan(99_000);
      slow.drain();
      expect(slow.events().at(-1)?.type).toBe('resync');
      // Again stuck, never drains: closed after two heartbeats.
      slow.stuck = true;
      for (let i = 0; i < 2000; i++) b.chatDeleted(`y${i}`, ['alice']);
      vi.advanceTimersByTime(50_000);
      expect(slow.ended).toBe(true);
      expect(fast.ended).toBe(false);
      expect(b.stats.closedSlow).toBe(1);
      b.closeAll();
    } finally {
      vi.useRealTimers();
    }
  });
});

/* ---------------- over HTTP ---------------- */

/** OpenAI-compatible: writes slowly for about 3.5 s. */
function fakeLlm(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'gpt-test' }] }));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      let closed = false;
      res.on('close', () => (closed = !res.writableFinished));
      for (let i = 0; i < 70; i++) {
        if (closed) return;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Wort ' } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 50));
      }
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() })));
}

interface Stream {
  status: number;
  type: string;
  events: AiLiveEvent[];
  ended: boolean;
  abort: () => void;
}

async function openStream(server: TestServer, auth: { token?: string | null; cookie?: string }): Promise<Stream> {
  const ctl = new AbortController();
  const headers: Record<string, string> = { Accept: 'text/event-stream' };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (auth.cookie) headers.Cookie = auth.cookie;
  const res = await fetch(`${server.url}/api/v1/ai/events`, { headers, signal: ctl.signal });
  const s: Stream = { status: res.status, type: res.headers.get('content-type') ?? '', events: [], ended: false, abort: () => ctl.abort() };
  if (!res.ok) {
    s.ended = true;
    return s;
  }
  const parser = createSseParser((_e, data) => s.events.push(JSON.parse(data)));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(dec.decode(value, { stream: true }));
      }
    } catch {
      // aborted
    }
    s.ended = true;
  })();
  await waitFor(() => s.events.some((e) => e.type === 'hello'), 3000, 'hello');
  return s;
}

let llm: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

beforeAll(async () => {
  llm = await fakeLlm();
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Test', type: 'openai', baseUrl: llm.url })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
  await admin.patch(`/admin/ai/models/${models[0].id}`, { enabled: true, isDefault: true });
  await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, autoTitle: false, memory: false });
});
afterAll(async () => {
  await server.close();
  llm.close();
});

const types = (s: Stream) => s.events.map((e) => e.type);

describe('GET /ai/events', () => {
  it('needs a session and Ask AI; answers as an event stream for proxies (no buffering, no transform)', async () => {
    expect((await openStream(server, {})).status).toBe(401);
    const res = await fetch(`${server.url}/api/v1/ai/events`, { headers: { Authorization: `Bearer ${alice.token}` } });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    expect(res.headers.get('cache-control')).toContain('no-transform');
    await res.body?.cancel();
    // Own rights only (out of „Standard“, which has Ask AI on a fresh server).
    const carol = await createUser(admin, server, 'carol', { capabilities: [] });
    expect((await openStream(server, { token: carol.token })).status).toBe(403);
  });

  it('works with the session cookie (web)', async () => {
    const r = await fetch(`${server.url}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'alice', password: 'alice-password' }) });
    const cookie = (r.headers.get('set-cookie') ?? '').split(';')[0];
    expect(cookie).toContain('=');
    const s = await openStream(server, { cookie });
    expect(s.status).toBe(200);
    s.abort();
  });

  it('S-142: creating, renaming and deleting reach the owner – another user hears nothing', async () => {
    const a = await openStream(server, { token: alice.token });
    const b = await openStream(server, { token: bob.token });
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    await waitFor(() => a.events.some((e) => e.type === 'chat.created' && e.chatId === id), 3000, 'created');
    await alice.patch(`/ai/chats/${id}`, { title: 'Neu' });
    await waitFor(() => a.events.some((e) => e.type === 'chat.changed' && e.chatId === id && e.meta), 3000, 'renamed');
    await alice.post('/ai/folders', { name: 'Ordner' });
    await waitFor(() => types(a).includes('folder.changed'), 3000, 'folder');
    // Bob trying alice's chat: refused, and no event for anyone.
    const before = a.events.length;
    expect((await bob.patch(`/ai/chats/${id}`, { title: 'fremd' })).status).toBe(404);
    expect((await alice.del(`/ai/chats/${id}`)).status).toBe(200);
    await waitFor(() => a.events.some((e) => e.type === 'chat.deleted' && e.chatId === id), 3000, 'deleted');
    expect(a.events.slice(before).map((e) => e.type)).toEqual(['chat.deleted']);
    await sleep(200);
    expect(types(b)).toEqual(['hello']);
    // Ids and stamps only: nothing of the title went out.
    expect(JSON.stringify(a.events)).not.toContain('Neu');
    a.abort();
    b.abort();
  });

  it('R3-DV01: a write that answers 200 for a foreign id does not nudge the owner (Gegenprüfung Welle 1)', async () => {
    const a = await openStream(server, { token: alice.token });
    const chat = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const folder = (await alice.post('/ai/folders', { name: 'Fremdziel' })).body.folder.id as string;
    const sent = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'Hallo' }) });
    await sent.text();
    const answer = ((await alice.get(`/ai/chats/${chat}`)).body.chat as { messages: { id: string; role: string }[] }).messages.find((m) => m.role === 'assistant')!.id;
    await sleep(1200);
    const before = a.events.length;
    // Both answer 200 to bob (ok: false / nothing deleted) – alice's tabs hear nothing of it.
    expect((await bob.post(`/ai/messages/${answer}/stop`)).status).toBe(200);
    expect((await bob.del(`/ai/folders/${folder}`)).status).toBe(200);
    await sleep(300);
    expect(a.events.slice(before)).toEqual([]);
    // Her own writes still go out (and a deleted folder of hers too, without its id).
    await alice.post(`/ai/messages/${answer}/stop`);
    await alice.del(`/ai/folders/${folder}`);
    await waitFor(() => types(a).slice(before).includes('chat.changed') && types(a).slice(before).includes('folder.changed'), 3000, 'own writes');
    a.abort();
  });

  it('a streaming answer: at most about one event per second, then the end at once', async () => {
    const a = await openStream(server, { token: alice.token });
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const t0 = Date.now();
    const sent = await fetch(`${server.url}/api/v1/ai/chats/${id}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'Hallo' }) });
    const body = await sent.text();
    if (process.env.DEBUG_EV) console.log(sent.status, body.slice(0, 600));
    const secs = (Date.now() - t0) / 1000;
    await sleep(100);
    const changed = a.events.filter((e) => e.type === 'chat.changed' && e.chatId === id);
    expect(changed.length).toBeGreaterThanOrEqual(2);
    expect(changed.length).toBeLessThanOrEqual(Math.ceil(secs) + 3);
    expect(changed.at(-1)).toMatchObject({ meta: true });
    a.abort();
  });

  it('S-143: a 9th connection closes the oldest', async () => {
    const list: Stream[] = [];
    for (let i = 0; i < 9; i++) list.push(await openStream(server, { token: bob.token }));
    await waitFor(() => list[0].ended, 3000, 'oldest closed');
    expect(list.slice(1).every((s) => !s.ended)).toBe(true);
    expect(server.services.ai.events.connectionsOf((await bob.get('/auth/me')).body.user.id)).toBe(8);
    list.forEach((s) => s.abort());
  });

  it('logout, revoked rights and disabling close the stream', async () => {
    const dave = await createUser(admin, server, 'dave', { capabilities: ['ai.use'] });
    const daveId = (await dave.get('/auth/me')).body.user.id as string;
    const s1 = await openStream(server, { token: dave.token });
    await dave.post('/auth/logout');
    await waitFor(() => s1.ended, 3000, 'logout');
    await dave.login('dave', 'dave-password');
    const s2 = await openStream(server, { token: dave.token });
    await admin.patch(`/admin/users/${daveId}`, { capabilities: [] });
    await waitFor(() => s2.ended, 3000, 'rights revoked');
    await admin.patch(`/admin/users/${daveId}`, { capabilities: ['ai.use'] });
    const s3 = await openStream(server, { token: dave.token });
    await admin.patch(`/admin/users/${daveId}`, { disabled: true });
    await waitFor(() => s3.ended, 3000, 'disabled');
    expect(server.services.ai.events.connectionsOf(daveId)).toBe(0);
  });
});
