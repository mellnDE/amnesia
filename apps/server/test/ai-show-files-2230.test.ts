import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent, type UserDTO } from '@vault/shared';
import { ChatWorkspaces, CODE_MAX, codeToolSource, pickFiles } from '../src/services/ai/code-tools.js';
import type { Sandbox } from '../src/services/ai/sandbox.js';
import type { ToolEntry, ToolResult } from '../src/services/ai/tools.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.23.0: which files of code runs stay under the answer (`show_files`), a new version of the same file replaces the
 * old one, the model gets its pictures back, and the code limit of 1 million characters.
 */

const python = (() => {
  try {
    return execFileSync('python3', ['--version']).toString().startsWith('Python 3');
  } catch {
    return false;
  }
})();

/** Runs a tool entry to its end (no status events expected). */
async function runEntry(entry: ToolEntry, args: Record<string, unknown>, chatId = 'c1'): Promise<ToolResult> {
  const it = entry.run(args, { user: { id: 'u1' } as UserDTO, chatId, messageId: 'm1', signal: new AbortController().signal, extra: {}, room: Infinity });
  for (;;) {
    const r = await it.next();
    if (r.done) return r.value;
  }
}

describe('show_files: paths only from the chat workspace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-'));
  const ws = new ChatWorkspaces(dir);
  ws.replace('c1', [
    { path: 'chart.png', data: Buffer.from('png') },
    { path: 'sub/daten.csv', data: Buffer.from('a,b') },
  ]);

  it('picks existing files (relative, ./ allowed, duplicates once)', () => {
    const r = pickFiles(ws, 'c1', ['chart.png', './sub/daten.csv', 'chart.png']);
    expect(r.isError).toBeFalsy();
    expect(r.show?.map((f) => [f.path, f.data.toString()])).toEqual([
      ['chart.png', 'png'],
      ['sub/daten.csv', 'a,b'],
    ]);
    expect(r.summary).toBe('2 Dateien');
    expect(pickFiles(ws, 'c1', []).show).toEqual([]);
    expect(pickFiles(ws, 'c1', 'chart.png').show?.map((f) => f.path)).toEqual(['chart.png']);
  });

  it('refuses ways out of the workspace, inputs, missing files and links', () => {
    for (const bad of ['../c2/x.png', 'sub/../../x', '/etc/passwd', 'dateien/eingabe.csv', '', 42, null]) {
      const r = pickFiles(ws, 'c1', [bad]);
      expect(r.isError, String(bad)).toBe(true);
      expect(r.show).toBeUndefined();
    }
    expect(pickFiles(ws, 'c1', undefined).isError).toBe(true);
    expect(pickFiles(ws, 'c1', Array.from({ length: 21 }, () => 'chart.png')).isError).toBe(true);
    const missing = pickFiles(ws, 'c1', ['fehlt.png']);
    expect(missing.text).toContain('Nicht im Arbeitsordner: fehlt.png');
    expect(missing.text).toContain('Vorhanden: chart.png, sub/daten.csv');
    // A link planted in the workspace (the runner never sends one back) is not a file of it.
    const secret = path.join(dir, 'geheim.txt');
    fs.writeFileSync(secret, 'geheim');
    fs.symlinkSync(secret, path.join(dir, 'c1', 'link.txt'));
    fs.symlinkSync(path.join(dir), path.join(dir, 'c1', 'linkdir'));
    const link = pickFiles(ws, 'c1', ['link.txt']);
    expect(link.isError).toBe(true);
    expect(pickFiles(ws, 'c1', ['linkdir/geheim.txt']).isError).toBe(true);
    expect(ws.list('c1').map((f) => f.path)).toEqual(['chart.png', 'sub/daten.csv']);
  });
});

describe('run_code: code limit of 1 million characters', () => {
  const sandbox = {
    status: async () => ({ ok: true, packages: [] }),
    run: async () => {
      throw new Error('must not run');
    },
  } as unknown as Sandbox;
  const ws = new ChatWorkspaces(fs.mkdtempSync(path.join(os.tmpdir(), 'cl-')));
  const source = codeToolSource({ sandbox, workspaces: ws, settings: () => ({ enabled: true, approval: 'ask' }), userDefault: () => true, chatFiles: () => [] });
  const offer = async () => source.tools({ user: { id: 'u1' } as UserDTO, chatId: 'c1', options: {} });

  it('offers show_files with run_code, without approval', async () => {
    const o = await offer();
    expect(o.tools.map((e) => [e.name, e.approval])).toEqual([
      ['run_code', 'ask'],
      ['show_files', 'auto'],
    ]);
    expect(o.hint).toContain('show_files');
  });

  it('refuses longer code with a tip; the card says it is shortened', async () => {
    expect(CODE_MAX).toBe(1_000_000);
    const run = (await offer()).tools[0];
    const long = await runEntry(run, { code: 'x'.repeat(CODE_MAX + 1) });
    expect(long.isError).toBe(true);
    expect(long.text).toContain('höchstens 1.000.000');
    expect(long.text).toContain('in Dateien im Arbeitsordner');
    expect(long.text).toContain('mehreren kleineren Läufen');
    const card = run.codeOf!({ code: 'y'.repeat(50_000) })!;
    expect(card.text.length).toBe(20_000);
    expect(card.length).toBe(50_000);
    expect(run.codeOf!({ code: 'print(1)' })).toEqual({ language: 'python', text: 'print(1)' });
  });

  it('without the sandbox neither tool is offered', async () => {
    const off = codeToolSource({ sandbox: { status: async () => ({ ok: false }) } as unknown as Sandbox, workspaces: ws, settings: () => ({ enabled: true, approval: 'ask' }), userDefault: () => true, chatFiles: () => [] });
    expect((await off.tools({ user: { id: 'u1' } as UserDTO, chatId: 'c1', options: {} })).tools).toEqual([]);
  });
});

describe.skipIf(!python)('show_files in a chat', () => {
  let srv: TestServer;
  let owner: Client;
  let runner: ChildProcess;
  let visionId = '';

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsf-'));
    const sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.resolve(__dirname, '../../../docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
    srv = await startServer({ ai: { secretKey: null, mockProvider: true, sandboxSocket: sock } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}), ...(m.modelId === 'mock-vision' ? { vision: true } : {}) });
    visionId = models.find((m) => m.modelId === 'mock-vision')!.id;
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600, tools: { codeApproval: 'auto' } });
  });
  afterAll(async () => {
    runner?.kill();
    await srv?.close();
  });

  const ask = async (content: string, opts: { modelId?: string } = {}) => {
    const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content, attachments: [], ...(opts.modelId ? { modelId: opts.modelId } : {}) }),
    });
    const events: AiStreamEvent[] = [];
    let messageId = '';
    const queue: Promise<unknown>[] = [];
    const p = createSseParser((_e, d) => {
      const ev = JSON.parse(d) as AiStreamEvent;
      if (ev.type === 'meta') messageId = ev.message.id;
      if (ev.type === 'approval' && ev.approval) queue.push(owner.post(`/ai/messages/${messageId}/tool-approval`, { callId: ev.approval.id, decision: 'allow' }));
      events.push(ev);
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      p.push(dec.decode(value, { stream: true }));
    }
    p.end();
    await Promise.all(queue);
    const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>;
    return { chat, message: done.message, steps: events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool').map((e) => e.step) };
  };
  const fileRows = (chatId: string) => srv.services.db.all<{ id: string; name: string }>('SELECT id, name FROM ai_files WHERE chat_id = ? ORDER BY name', chatId);
  const lastRequest = async () => (await new Client(srv.url).get('/_test/llm/last')).body.last;

  it('only the chosen file stays under the answer; the others stay in the workspace', async () => {
    const r = await ask('zeig-dateien');
    const done = r.steps.filter((s) => s.state !== 'running');
    expect(done.map((s) => [s.tool, s.state])).toEqual([
      ['run_code', 'done'],
      ['show_files', 'done'],
    ]);
    expect(done[0].files?.map((f) => f.path)).toEqual(['chart.png', 'pruef.png']);
    expect(done[1]).toMatchObject({ source: 'code', summary: 'chart.png' });
    expect(r.message.attachments.map((a) => [a.name, a.kind, a.path])).toEqual([['chart.webp', 'image', 'chart.png']]);
    // The hidden picture left the answer and the stored files; the workspace keeps both.
    expect(fileRows(r.chat).map((f) => f.name)).toEqual(['chart.webp']);
    const hidden = done[0].files!.find((f) => f.path === 'pruef.png')!;
    expect(fs.existsSync(path.join(srv.dataDir, 'ai-files', hidden.id))).toBe(false);
    expect((await owner.req('GET', `/ai/files/${hidden.id}`, undefined, true)).status).toBe(404);
    expect(srv.services.ai.workspaces.list(r.chat).map((f) => f.path)).toEqual(['chart.png', 'pruef.png']);
    const files = (await owner.get(`/ai/chats/${r.chat}/files`)).body.files;
    expect(files.made.map((f: { name: string }) => f.name)).toEqual(['chart.webp']);
    // The stored answer says the same after a reload.
    const chat = (await owner.get(`/ai/chats/${r.chat}`)).body.chat;
    expect(chat.messages.at(-1).attachments.map((a: { path?: string }) => a.path)).toEqual(['chart.png']);
  });

  it('a model that sees gets the pictures of the run back (small JPEGs); one that does not gets none', async () => {
    await ask('zeig-dateien', { modelId: visionId });
    const msgs = (await lastRequest()).messages as { role: string; content: unknown }[];
    const pictures = msgs.filter((m) => m.role === 'user' && JSON.stringify(m.content).includes('Bilder aus den Werkzeug-Ergebnissen'));
    expect(pictures).toHaveLength(1);
    const urls = (pictures[0].content as { type: string; image_url?: { url: string } }[]).flatMap((c) => (c.image_url ? [c.image_url.url] : []));
    expect(urls).toHaveLength(2);
    expect(urls.every((u) => u.startsWith('data:image/jpeg;base64,'))).toBe(true);
    const meta = await sharp(Buffer.from(urls[0].split(',')[1], 'base64')).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 40, 30]);
    const tool = msgs.find((m) => m.role === 'tool' && String(m.content).includes('Verkleinert beigefügt'));
    expect(String(tool?.content)).toContain('chart.png, pruef.png');

    await ask('zeig-dateien');
    const plain = (await lastRequest()).messages as { role: string; content: unknown }[];
    expect(JSON.stringify(plain)).not.toContain('image_url');
  });

  it('at most 3 pictures, at most 1024 px', async () => {
    const code = [
      'import struct, zlib',
      'w, h = 3000, 1500',
      "rows = zlib.compress(b''.join(b'\\x00' + b'\\xaa\\x00\\x00' * w for _ in range(h)))",
      "chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)",
      "data = b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', rows) + chunk(b'IEND', b'')",
      'for i in range(5): open(f"b{i}.png", "wb").write(data)',
    ].join('\n');
    await ask(`ruf run_code <<<${code}>>>`, { modelId: visionId });
    const msgs = (await lastRequest()).messages as { role: string; content: unknown }[];
    const urls = msgs.flatMap((m) => (Array.isArray(m.content) ? (m.content as { image_url?: { url: string } }[]).flatMap((c) => (c.image_url ? [c.image_url.url] : [])) : []));
    expect(urls).toHaveLength(3);
    const meta = await sharp(Buffer.from(urls[0].split(',')[1], 'base64')).metadata();
    expect([meta.width, meta.height]).toEqual([1024, 512]);
  });

  it('without show_files a new version of the same file replaces the earlier one', async () => {
    const r = await ask('ruf run_code <<<open("chart.txt","w").write("alt"); open("rest.txt","w").write("r")>>>; ruf run_code <<<open("chart.txt","w").write("neu")>>>');
    expect(r.message.attachments.map((a) => a.path).sort()).toEqual(['chart.txt', 'rest.txt']);
    const chart = r.message.attachments.find((a) => a.path === 'chart.txt')!;
    expect((await owner.req('GET', `/ai/files/${chart.id}`, undefined, true)).body.toString()).toBe('neu');
    // The old version is gone from the stored files and the disk.
    const rows = fileRows(r.chat);
    expect(rows.map((f) => f.name)).toEqual(['chart.txt', 'rest.txt']);
    const first = r.steps.find((s) => s.tool === 'run_code' && s.state === 'done')!;
    const old = first.files!.find((f) => f.path === 'chart.txt')!;
    expect(old.id).not.toBe(chart.id);
    expect(fs.existsSync(path.join(srv.dataDir, 'ai-files', old.id))).toBe(false);
  });

  it('a bad path changes nothing; an empty list hides all files of the runs', async () => {
    const bad = await ask('ruf run_code <<<open("a.txt","w").write("1")>>>; ruf show_files json<<<{"paths":["../a.txt","dateien/x"]}>>>');
    expect(bad.steps.filter((s) => s.tool === 'show_files' && s.state !== 'running').map((s) => [s.state, s.summary])).toEqual([['error', 'Ungültiger Pfad']]);
    expect(bad.message.attachments.map((a) => a.path)).toEqual(['a.txt']);
    const none = await ask('ruf run_code <<<open("a.txt","w").write("1")>>>; ruf show_files json<<<{"paths":[]}>>>');
    expect(none.message.attachments).toEqual([]);
    expect(fileRows(none.chat)).toEqual([]);
    expect(srv.services.ai.workspaces.list(none.chat).map((f) => f.path)).toEqual(['a.txt']);
  });
});
