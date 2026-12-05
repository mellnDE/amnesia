import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createUser, setupAdmin, startServer, type Client, type TestServer } from './helpers.js';
import { Database } from '../src/db.js';
import { McpService } from '../src/services/ai/mcp.js';
import { Secrets } from '../src/services/ai/secrets.js';
import { Sandbox, SandboxError } from '../src/services/ai/sandbox.js';
import { ImageService } from '../src/services/ai/images/service.js';
import { ClaudeCode } from '../src/services/ai/claude-code.js';
import { deepFreeze, safeErrorText } from '../src/services/ai/ai-util.js';

/** Fixes of the review for 2.18.1, server part (register docs/plans/2026-10-18-ueberarbeitung.md, X-6 … X-23). */

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vault-x-'));

/** A plain OpenAI-compatible provider: answers every question with "Hallo". */
const fake = http.createServer(async (req, res) => {
  for await (const _ of req) void _;
  if (req.url?.endsWith('/models')) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'fake-model' }] }));
    return;
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hallo' } }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } })}\n\n`);
  res.end('data: [DONE]\n\n');
});

let server: TestServer;
let admin: Client;
let alice: Client;
const models: Record<string, string> = {};

beforeAll(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9/x' } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600, maxParallel: 10 });
  const enable = async (name: string, baseUrl: string, modelId: string) => {
    const conn = (await admin.post('/admin/ai/connections', { name, type: 'openai', baseUrl, apiKey: 'geheim-1234' })).body.connection.id as string;
    const list = (await admin.post(`/admin/ai/connections/${conn}/sync`)).body.models as { id: string; modelId: string }[];
    const m = list.find((x) => x.modelId === modelId)!;
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    return m.id;
  };
  models.chat = await enable('Fake', `${fakeUrl}/v1`, 'fake-model');
  await admin.patch(`/admin/ai/models/${models.chat}`, { isDefault: true });
  models.image = await enable('OpenAI Bilder', `${server.url}/api/v1/_test/img/openai/v1`, 'gpt-image-1');
});
afterAll(async () => {
  await server?.close();
  await new Promise((r) => fake.close(r));
});

const newChat = async () => (await alice.post('/ai/chats', {})).body.chat.id as string;
/** Sends a question and reads the whole answer stream (or the JSON error). */
async function ask(chat: string, body: Record<string, unknown>): Promise<{ status: number; text: string }> {
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
  return { status: res.status, text: await res.text() };
}
const aiFiles = () => {
  try {
    return fs.readdirSync(path.join(server.dataDir, 'ai-files')).sort();
  } catch {
    return [];
  }
};

describe('X-7: indexes for lookups by chat and parent (migration 25)', () => {
  it('has the indexes on the right columns', () => {
    const dir = tmp();
    const db = new Database(path.join(dir, 'x.db'));
    try {
      const cols = (name: string) => db.all<{ name: string }>(`PRAGMA index_info(${name})`).map((r) => r.name);
      expect(cols('ai_files_chat')).toEqual(['chat_id']);
      expect(cols('ai_images_chat')).toEqual(['chat_id']);
      expect(cols('ai_messages_parent')).toEqual(['parent_id']);
      const plan = db.all<{ detail: string }>('EXPLAIN QUERY PLAN SELECT id FROM ai_files WHERE chat_id = ?', 'x').map((r) => r.detail).join(' ');
      expect(plan).toContain('ai_files_chat');
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('X-10: deleting a chat is one transaction, the bytes go afterwards', () => {
  const store = () => (server.services.ai as unknown as { chatStore: { dropChat: (id: string) => void; d: { files: { remove: (rows: unknown[]) => void } } } }).chatStore;
  const addFile = (chatId: string, userId: string) => {
    const id = `f${Math.random().toString(36).slice(2, 10)}`;
    server.services.db.run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, created_at) VALUES (?, ?, ?, 'a.txt', 'text/plain', 1, 'file', ?)", id, userId, chatId, new Date().toISOString());
    fs.mkdirSync(path.join(server.dataDir, 'ai-files'), { recursive: true });
    fs.writeFileSync(path.join(server.dataDir, 'ai-files', id), 'x');
    return id;
  };
  const aliceId = async () => (await alice.get('/auth/me')).body.user.id as string;

  it('keeps everything when the delete fails, and removes the bytes only once the rows are gone', async () => {
    const uid = await aliceId();
    const chat = await newChat();
    const file = addFile(chat, uid);
    const db = server.services.db;
    db.raw.exec("CREATE TEMP TRIGGER no_chat_delete BEFORE DELETE ON main.ai_chats BEGIN SELECT RAISE(ABORT, 'kaputt'); END;");
    try {
      expect(() => store().dropChat(chat)).toThrow(/kaputt/);
    } finally {
      db.raw.exec('DROP TRIGGER no_chat_delete');
    }
    // Nothing happened: chat, row and bytes are still there.
    expect(db.get('SELECT 1 FROM ai_chats WHERE id = ?', chat)).toBeTruthy();
    expect(db.get('SELECT chat_id FROM ai_files WHERE id = ?', file)?.chat_id).toBe(chat);
    expect(fs.existsSync(path.join(server.dataDir, 'ai-files', file))).toBe(true);

    const files = store().d.files;
    const remove = files.remove.bind(files);
    const seen: { rowsLeft: number }[] = [];
    const spy = vi.spyOn(files, 'remove').mockImplementation((rows) => {
      seen.push({ rowsLeft: db.all('SELECT 1 FROM ai_files WHERE id = ?', file).length + db.all('SELECT 1 FROM ai_chats WHERE id = ?', chat).length });
      remove(rows);
    });
    try {
      store().dropChat(chat);
    } finally {
      spy.mockRestore();
    }
    expect(seen).toEqual([{ rowsLeft: 0 }]);
    expect(fs.existsSync(path.join(server.dataDir, 'ai-files', file))).toBe(false);
  });

  it('a failure removing the bytes does not undo the delete', async () => {
    const uid = await aliceId();
    const chat = await newChat();
    addFile(chat, uid);
    const files = store().d.files;
    const spy = vi.spyOn(files, 'remove').mockImplementation(() => {
      throw new Error('EACCES');
    });
    try {
      expect(() => store().dropChat(chat)).not.toThrow();
    } finally {
      spy.mockRestore();
    }
    expect(server.services.db.get('SELECT 1 FROM ai_chats WHERE id = ?', chat)).toBeFalsy();
  });
});

describe('X-11: the rate limit counts only accepted requests; a mask does not stay behind', () => {
  it('refused requests (unknown skill) do not use up the limit', async () => {
    await admin.put('/admin/ai/settings', { rateLimitPerMinute: 2 });
    try {
      const chat = await newChat();
      for (let i = 0; i < 3; i++) {
        const r = await ask(chat, { content: 'Hallo', skills: ['gibt-es-nicht'] });
        expect(r.status).toBe(404);
      }
      const ok = await ask(chat, { content: 'Hallo' });
      expect(ok.status).toBe(200);
      expect(ok.text).toContain('Hallo');
      // Accepted requests still count: one more is allowed, then the limit.
      expect((await ask(chat, { content: 'Noch mal' })).status).toBe(200);
      expect((await ask(chat, { content: 'Und noch mal' })).status).toBe(429);
    } finally {
      (server.services.ai as unknown as { recent: Map<string, number[]> }).recent.clear();
      await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    }
  });

  it('removes the mask file when the question cannot be stored', async () => {
    const chat = await newChat();
    const mask = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer();
    const before = aiFiles();
    const db = server.services.db;
    db.raw.exec("CREATE TEMP TRIGGER no_message BEFORE INSERT ON main.ai_messages BEGIN SELECT RAISE(ABORT, 'kaputt'); END;");
    let r: { status: number; text: string };
    try {
      r = await ask(chat, { content: 'Mach den Himmel blau', modelId: models.image, image: { mask: `data:image/png;base64,${mask.toString('base64')}` } });
    } finally {
      db.raw.exec('DROP TRIGGER no_message');
    }
    expect(r.status).toBe(500);
    expect(aiFiles()).toEqual(before);
    expect(db.get("SELECT 1 FROM ai_files WHERE name = 'maske.png'")).toBeFalsy();
  });
});

describe('N-22: a failure while storing the answer leaves no running entry', () => {
  const running = () => (server.services.ai as unknown as { running: Map<string, unknown> }).running;

  it('send and regenerate: the parallel limit is free again after the failed transaction', async () => {
    await admin.put('/admin/ai/settings', { maxParallel: 1 });
    const db = server.services.db;
    try {
      const chat = await newChat();
      const before = running().size;
      // Fails after the answer row was inserted (and registered, before the fix): the chat's model is set last.
      db.raw.exec("CREATE TEMP TRIGGER no_model BEFORE UPDATE OF model_id ON main.ai_chats BEGIN SELECT RAISE(ABORT, 'kaputt'); END;");
      try {
        expect((await ask(chat, { content: 'Hallo' })).status).toBe(500);
      } finally {
        db.raw.exec('DROP TRIGGER no_model');
      }
      expect(running().size).toBe(before);
      const ok = await ask(chat, { content: 'Hallo' });
      expect(ok.status).toBe(200);
      expect(ok.text).toContain('Hallo');

      const answer = db.get<{ id: string }>("SELECT id FROM ai_messages WHERE chat_id = ? AND role = 'assistant' AND status = 'done'", chat)!;
      db.raw.exec("CREATE TEMP TRIGGER no_touch BEFORE UPDATE OF updated_at ON main.ai_chats BEGIN SELECT RAISE(ABORT, 'kaputt'); END;");
      try {
        expect((await alice.post(`/ai/messages/${answer.id}/regenerate`, {})).status).toBe(500);
      } finally {
        db.raw.exec('DROP TRIGGER no_touch');
      }
      expect(running().size).toBe(before);
      expect((await ask(chat, { content: 'Noch mal', parentId: null })).status).toBe(200);
    } finally {
      await admin.put('/admin/ai/settings', { maxParallel: 10 });
    }
  });
});

describe('X-12: a sandbox answer cut off does not crash the server', () => {
  async function socketServer(handler: http.RequestListener) {
    const dir = tmp();
    const sock = path.join(dir, 's.sock');
    const srv = http.createServer(handler);
    await new Promise<void>((r) => srv.listen(sock, r));
    return {
      sock,
      close: async () => {
        srv.closeAllConnections();
        await new Promise((r) => srv.close(r));
        fs.rmSync(dir, { recursive: true, force: true });
      },
    };
  }
  const input = { files: [], script: 'x.py', args: [], stdin: '', timeoutMs: 5000 };

  it('rejects when stopped during the answer', async () => {
    const s = await socketServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"exitCode": 0, "stdout": "');
      // never ends
    });
    try {
      const ctl = new AbortController();
      const p = new Sandbox(s.sock).run(input, ctl.signal);
      await new Promise((r) => setTimeout(r, 100));
      ctl.abort();
      await expect(p).rejects.toThrow();
    } finally {
      await s.close();
    }
  });

  it('rejects with a sandbox error when the runner goes away mid-answer', async () => {
    const s = await socketServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"exitCode": 0, "stdout": "');
      setTimeout(() => res.socket?.destroy(), 50);
    });
    try {
      await expect(new Sandbox(s.sock).run(input)).rejects.toBeInstanceOf(SandboxError);
    } finally {
      await s.close();
    }
  });
});

describe('X-13: shutting down waits for the MCP connections', () => {
  it('awaits mcp.close() from the app close()', async () => {
    const s = await startServer();
    let closed = false;
    vi.spyOn(s.services.ai.mcp, 'close').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      closed = true;
    });
    const p = s.services.ai.close();
    expect(p).toBeInstanceOf(Promise);
    await p;
    expect(closed).toBe(true);
    await s.close();
  });
});

describe('X-6: the idle sweep leaves connections with running calls open', () => {
  it('skips busy connections and counts a finished call as use', async () => {
    const dir = tmp();
    const db = new Database(path.join(dir, 'x.db'));
    const svc = new McpService(db, new Secrets(dir, null), dir, () => ({ enabled: true, userPrivateHosts: false }));
    const priv = svc as unknown as { conns: Map<string, Promise<unknown>>; sweep: () => Promise<void>; conn: unknown; using: <T>(r: unknown, u: unknown, fn: (c: { inFlight: number }) => Promise<T>) => Promise<T> };
    try {
      const conn = { inFlight: 0, lastUsed: 0, close: vi.fn(async () => undefined) };
      priv.conns.set('srv', Promise.resolve(conn));
      priv.conn = async () => conn;
      // A long call: idle for the sweep by its timestamp, but busy.
      await priv.using({}, null, async (c) => {
        expect(c.inFlight).toBe(1);
        conn.lastUsed = 0;
        await priv.sweep();
        expect(conn.close).not.toHaveBeenCalled();
        expect(priv.conns.has('srv')).toBe(true);
      });
      expect(conn.inFlight).toBe(0);
      expect(Date.now() - conn.lastUsed).toBeLessThan(1000);
      // Just used: still not idle.
      await priv.sweep();
      expect(conn.close).not.toHaveBeenCalled();
      // A failing call also frees the connection.
      await expect(priv.using({}, null, async () => Promise.reject(new Error('nein')))).rejects.toThrow('nein');
      expect(conn.inFlight).toBe(0);
      // Really idle: closed.
      conn.lastUsed = 0;
      await priv.sweep();
      expect(conn.close).toHaveBeenCalledTimes(1);
      expect(priv.conns.has('srv')).toBe(false);
    } finally {
      await svc.close();
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('X-21: a picture download stops at the size limit', () => {
  it('aborts an oversized body instead of buffering it, with or without a length', async () => {
    let finished = false;
    let closedEarly = false;
    const srv = http.createServer((req, res) => {
      if (req.url === '/klein.png') return res.end(Buffer.alloc(500, 1));
      if (req.url === '/lang.png') {
        res.writeHead(200, { 'content-length': String(10_000_000) });
        res.write(Buffer.alloc(100));
        return;
      }
      // Chunked, no length: 200 pieces of 10 KB, slowly.
      res.writeHead(200, { 'content-type': 'image/png' });
      let i = 0;
      const timer = setInterval(() => {
        if (res.destroyed || i >= 200) {
          clearInterval(timer);
          if (i >= 200) {
            finished = true;
            res.end();
          }
          return;
        }
        i++;
        res.write(Buffer.alloc(10_000, 2));
      }, 2);
      res.on('close', () => {
        if (!finished) closedEarly = true;
        clearInterval(timer);
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
    const dir = tmp();
    const db = new Database(path.join(dir, 'x.db'));
    const images = new ImageService({ db, filesDir: dir, settings: () => ({}) as never, connection: async () => ({}) as never, record: () => undefined });
    const fetchResult = (url: string, max: number) =>
      (images as unknown as { fetchResult: (c: unknown, u: string, m: number, s: AbortSignal) => Promise<Buffer> }).fetchResult({ type: 'openai', baseUrl: base, apiKey: null, headers: {} }, url, max, AbortSignal.timeout(10_000));
    try {
      expect((await fetchResult(`${base}/klein.png`, 1000)).length).toBe(500);
      await expect(fetchResult(`${base}/lang.png`, 50_000)).rejects.toThrow('größer als erlaubt');
      await expect(fetchResult(`${base}/gross.png`, 50_000)).rejects.toThrow('größer als erlaubt');
      await vi.waitFor(() => expect(closedEarly).toBe(true));
      expect(finished).toBe(false);
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('X-17: the server settings are cached frozen', () => {
  it('returns the same frozen object until they are written', async () => {
    const ai = server.services.ai;
    const a = ai.settings();
    expect(ai.settings()).toBe(a);
    expect(Object.isFrozen(a)).toBe(true);
    expect(Object.isFrozen(a.webSearch)).toBe(true);
    expect(Object.isFrozen(a.suggestions)).toBe(true);
    expect(() => (a.suggestions as string[]).push('x')).toThrow(TypeError);
    const b = ai.updateSettings({ banner: 'Neu' });
    expect(b).not.toBe(a);
    expect(b.banner).toBe('Neu');
    expect(a.banner).not.toBe('Neu');
    ai.updateSettings({ banner: '' });
  });

  it('deepFreeze freezes nested objects and arrays and leaves primitives alone', () => {
    const o = deepFreeze({ a: { b: [1, { c: 2 }] }, d: 'x' });
    expect(Object.isFrozen(o.a.b[1])).toBe(true);
    expect(deepFreeze(5)).toBe(5);
    expect(deepFreeze(null)).toBe(null);
  });
});

describe('X-9: tool errors reach the user cleaned', () => {
  it('drops stacks, paths, credentials and tokens and keeps the message', () => {
    const e = new Error('Notiz nicht gefunden: Ordner/Notiz.md');
    expect(safeErrorText(e)).toBe('Notiz nicht gefunden: Ordner/Notiz.md');
    const stacked = new Error('kaputt\n    at foo (/app/dist/server.js:12:3)\n    at bar (node:internal/x:1:1)');
    expect(safeErrorText(stacked)).toBe('kaputt');
    const t = safeErrorText(new Error('fetch https://bob:geheim@api.example.com/v1/x?api_key=sk-abcdefghijkl failed in /data/ai-files/123 with Bearer abcdef123456 token=xyz123 C:\\Users\\bob\\x.txt'));
    expect(t).not.toMatch(/geheim|sk-abcdefghijkl|abcdef123456|xyz123|\/data\/ai-files|bob\\/);
    expect(t).toContain('https://api.example.com/v1/x?…');
    expect(safeErrorText(new Error(''))).toBe('unbekannter Fehler');
    expect(safeErrorText('x'.repeat(500)).length).toBe(300);
  });
});

describe('X-23: completing the Claude sign-in leaves no listener or timer', () => {
  it('removes the close listener and clears the 30 s timer', async () => {
    const dir = tmp();
    const cc = new ClaudeCode(dir);
    const proc = Object.assign(new EventEmitter(), {
      stdin: { write: () => setTimeout(() => proc.emit('close', 0), 5) },
      kill: vi.fn(),
    });
    const priv = cc as unknown as { logins: Map<string, unknown>; authStatus: () => Promise<unknown> };
    priv.logins.set('conn1', { proc, output: '', timer: setTimeout(() => undefined, 60_000) });
    priv.authStatus = async () => ({ loggedIn: true });
    const set = vi.spyOn(globalThis, 'setTimeout');
    const cleared = vi.spyOn(globalThis, 'clearTimeout');
    try {
      await cc.loginComplete('conn1', 'code123');
      expect(proc.listenerCount('close')).toBe(0);
      // The 30 s wait is cleared once the CLI has ended.
      const wait = set.mock.results[set.mock.calls.findIndex((c) => c[1] === 30_000)]?.value;
      expect(wait).toBeTruthy();
      expect(cleared.mock.calls.some((c) => c[0] === wait)).toBe(true);
      expect(proc.kill).toHaveBeenCalled();
    } finally {
      set.mockRestore();
      cleared.mockRestore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
