import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { ChatWorkspaces } from '../src/services/ai/code-tools.js';
import { Sandbox } from '../src/services/ai/sandbox.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.14.0 follow-up: running code of the model (`run_code`) with the chat's files and a workspace per chat. */

const python = (() => {
  try {
    return execFileSync('python3', ['--version']).toString().startsWith('Python 3');
  } catch {
    return false;
  }
})();

describe('workspaces of chats', () => {
  it('replaces, keeps what a partial answer left out, drops unsafe paths, copies and sweeps', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const ws = new ChatWorkspaces(dir);
    ws.replace('c1', [
      { path: 'a.txt', data: Buffer.from('A') },
      { path: 'sub/b.csv', data: Buffer.from('1,2') },
      { path: '../raus.txt', data: Buffer.from('x') },
      { path: 'dateien/x.csv', data: Buffer.from('x') },
    ]);
    expect(ws.list('c1')).toEqual([
      { path: 'a.txt', size: 1 },
      { path: 'sub/b.csv', size: 3 },
    ]);
    expect(fs.existsSync(path.join(dir, 'raus.txt'))).toBe(false);
    // The runner could not send everything: the rest stays.
    ws.replace('c1', [{ path: 'a.txt', data: Buffer.from('AA') }], true);
    expect(ws.read('c1').map((f) => [f.path, f.data.toString()])).toEqual([
      ['a.txt', 'AA'],
      ['sub/b.csv', '1,2'],
    ]);
    // A full answer: files the code deleted are gone.
    ws.replace('c1', [{ path: 'a.txt', data: Buffer.from('A3') }]);
    expect(ws.list('c1').map((f) => f.path)).toEqual(['a.txt']);
    ws.copy('c1', 'c2');
    expect(ws.read('c2')[0].data.toString()).toBe('A3');
    ws.replace('c3', []);
    expect(fs.existsSync(path.join(dir, 'c3'))).toBe(false);
    ws.sweep((id) => id === 'c2');
    expect(fs.readdirSync(dir)).toEqual(['c2']);
    expect(() => ws.read('../etc')).toThrow('Ungültige Chat-Id');
  });
});

describe.skipIf(!python)('runner: workspace and inputs', () => {
  let runner: ChildProcess;
  let sb: Sandbox;
  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsc-'));
    const sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.resolve(__dirname, '../../../docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
    sb = new Sandbox(sock);
  });
  afterAll(() => runner?.kill());

  it('reports its features', async () => {
    expect(await sb.status(true)).toMatchObject({ ok: true, features: ['workspace', 'inputs'], packages: expect.any(Array) });
  });

  it('starts in the workspace, marks new and changed files, reads inputs under dateien/ without returning them', async () => {
    const code = [
      'import os',
      'print(open("dateien/umsatz.csv").read().strip())',
      'print(open("alt.txt").read())',
      'open("neu.txt", "w").write("neu")',
      'open("geaendert.txt", "w").write("zwei")',
      'try:\n    open("dateien/umsatz.csv", "w").write("x")\nexcept OSError as e:\n    print("schreibgeschützt")',
    ].join('\n');
    const r = await sb.run({
      files: [{ path: 'main.py', data: Buffer.from(code) }],
      script: 'main.py',
      args: [],
      stdin: '',
      timeoutMs: 10_000,
      workspace: [
        { path: 'alt.txt', data: Buffer.from('alt') },
        { path: 'geaendert.txt', data: Buffer.from('eins') },
      ],
      inputs: [{ path: 'umsatz.csv', data: Buffer.from('monat,summe\nJan,10') }],
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe('monat,summe\nJan,10\nalt\nschreibgeschützt\n');
    expect(r.outputs.map((o) => [o.path, o.changed])).toEqual([
      ['geaendert.txt', true],
      ['neu.txt', true],
      ['alt.txt', false],
    ]);
    expect(r.truncated).toBe(false);
  });

  it('skill scripts without a workspace work as before (all outputs are new)', async () => {
    const r = await sb.run({ files: [{ path: 'scripts/x.sh', data: Buffer.from('echo hi > a.txt') }], script: 'scripts/x.sh', args: [], stdin: '', timeoutMs: 5000 });
    expect(r.outputs.map((o) => [o.path, o.changed])).toEqual([['a.txt', true]]);
  });
});

describe.skipIf(!python)('run_code in a chat', () => {
  let srv: TestServer;
  let owner: Client;
  let runner: ChildProcess;
  let dataDir = '';

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsr-'));
    const sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.resolve(__dirname, '../../../docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
    srv = await startServer({ ai: { secretKey: null, mockProvider: true, sandboxSocket: sock } });
    dataDir = srv.dataDir;
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}), ...(m.modelId === 'mock-vision' ? { vision: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
  });
  afterAll(async () => {
    runner?.kill();
    await srv?.close();
  });

  const upload = async (name: string, data: Buffer) => {
    const res = await fetch(`${srv.url}/api/v1/ai/files?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/octet-stream' }, body: new Uint8Array(data) });
    return { status: res.status, body: await res.json() };
  };
  /** Sends a question in a chat (new one when none given) and answers approval cards with `decision`. */
  const ask = async (content: string, opts: { chat?: string; parentId?: string | null; attachments?: string[]; decision?: 'allow' | 'deny' | 'always'; tools?: Record<string, boolean>; modelId?: string } = {}) => {
    const chat = opts.chat ?? ((await owner.post('/ai/chats', {})).body.chat.id as string);
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: opts.parentId ?? null, content, attachments: opts.attachments ?? [], ...(opts.tools ? { tools: opts.tools } : {}), ...(opts.modelId ? { modelId: opts.modelId } : {}) }),
    });
    const events: AiStreamEvent[] = [];
    const queue: Promise<unknown>[] = [];
    let messageId = '';
    const p = createSseParser((_e, d) => {
      const ev = JSON.parse(d) as AiStreamEvent;
      if (ev.type === 'meta') messageId = ev.message.id;
      if (ev.type === 'approval' && ev.approval) queue.push(owner.post(`/ai/messages/${messageId}/tool-approval`, { callId: ev.approval.id, decision: opts.decision ?? 'allow' }));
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
    return { chat, events, message: done.message, steps: events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool').map((e) => e.step) };
  };
  const lastRequest = async () => (await new Client(srv.url).get('/_test/llm/last')).body.last;

  it('offers run_code while the sandbox answers; the config says so (also right after the start)', async () => {
    const cfg = (await owner.get('/ai/config')).body;
    expect(cfg.tools).toEqual({ code: true, codeOff: null, vault: true, ui: true, apps: true, appsAi: true, routing: false });
  });

  it('runs code after the OK with the chat files; the files it makes stay in the chat', async () => {
    const csv = await upload('umsatz.csv', Buffer.from('monat,summe\nJan,10\nFeb,32\n'));
    expect(csv.body.file).toMatchObject({ kind: 'text' });
    // Files code only can read (here: an Excel-like zip) are accepted now that code can run.
    const xlsx = await upload('tabelle.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0xff, 0xfe, 0, 1, 2, 3]));
    expect(xlsx.status).toBe(200);
    expect(xlsx.body.file).toMatchObject({ kind: 'file', name: 'tabelle.xlsx' });
    const png = (await sharp({ create: { width: 3, height: 3, channels: 3, background: '#0a0' } }).png().toBuffer()).toString('base64');
    const code = [
      'import csv, base64, os',
      'rows = list(csv.DictReader(open("dateien/umsatz.csv")))',
      'total = sum(int(r["summe"]) for r in rows)',
      'print("Summe:", total)',
      'print("xlsx:", os.path.getsize("dateien/tabelle.xlsx"))',
      'open("summe.txt", "w").write(str(total))',
      `open("diagramm.png", "wb").write(base64.b64decode("${png}"))`,
    ].join('\n');
    const first = await ask(`ruf run_code <<<${code}>>>`, { attachments: [csv.body.file.id, xlsx.body.file.id] });
    const approval = first.events.find((e) => e.type === 'approval' && e.approval) as Extract<AiStreamEvent, { type: 'approval' }>;
    expect(approval.approval).toMatchObject({ tool: 'run_code', source: 'code', sourceName: 'Sandbox', run: true, code: { language: 'python', text: code } });
    expect(first.events.some((e) => e.type === 'status' && e.phase === 'run' && e.tool === 'run_code')).toBe(true);
    const step = first.steps.at(-1)!;
    expect(step).toMatchObject({ state: 'done', run: true, code: { language: 'python' }, summary: 'Exit 0 · 2 Dateien' });
    expect(step.output).toBe('Summe: 42\nxlsx: 14');
    expect(first.message.attachments.map((a) => [a.name, a.kind])).toEqual([
      ['diagramm.webp', 'image'],
      ['summe.txt', 'file'],
    ]);
    expect(first.message.content).toContain('Summe: 42');
    // The prompt told the model about the files and the folder.
    const sys = JSON.stringify((await lastRequest()).messages[0]);
    expect(sys).toContain('dateien/umsatz.csv');
    expect(sys).toContain('dateien/tabelle.xlsx');
    expect(srv.services.ai.workspaces.list(first.chat).map((f) => f.path)).toEqual(['diagramm.png', 'summe.txt']);

    // Next question in the chat: the folder is there; unchanged files are not attached again.
    const second = await ask('ruf run_code <<<print(open("summe.txt").read()); open("mehr.txt","w").write("x")>>>', { chat: first.chat, parentId: first.message.id });
    expect(second.steps.at(-1)).toMatchObject({ state: 'done', output: '42', summary: 'Exit 0 · mehr.txt' });
    expect(second.message.attachments.map((a) => a.name)).toEqual(['mehr.txt']);
    const sys2 = JSON.stringify((await lastRequest()).messages[0]);
    expect(sys2).toContain('Im Arbeitsordner liegen schon: diagramm.png, summe.txt');
    // Files of earlier answers go to the model as names, never as pictures of the assistant.
    const msgs = (await lastRequest()).messages as { role: string; content: unknown }[];
    const earlier = msgs.find((m) => m.role === 'assistant' && JSON.stringify(m.content).includes('Erzeugte Datei: diagramm.webp (im Arbeitsordner: diagramm.png)'));
    expect(earlier).toBeTruthy();
    expect(msgs.filter((m) => m.role === 'assistant').some((m) => JSON.stringify(m.content).includes('image_url'))).toBe(false);

    // Deleting the chat removes its folder.
    await owner.del(`/ai/chats/${first.chat}`);
    expect(fs.existsSync(path.join(dataDir, 'ai-work', first.chat))).toBe(false);
  });

  it('a vision model gets the user pictures but never pictures in answers', async () => {
    const img = await upload('foto.png', await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00f' } }).png().toBuffer());
    const png = (await sharp({ create: { width: 3, height: 3, channels: 3, background: '#0a0' } }).png().toBuffer()).toString('base64');
    const models = (await owner.get('/ai/config')).body.models as { id: string; modelId?: string; name: string; vision?: boolean }[];
    const vision = models.find((m) => m.vision)!;
    expect(vision).toBeTruthy();
    const first = await ask(`ruf run_code <<<import base64; open("b.png","wb").write(base64.b64decode("${png}"))>>>`, { attachments: [img.body.file.id], modelId: vision.id });
    expect(first.message.attachments.map((a) => a.kind)).toEqual(['image']);
    await ask('und weiter', { chat: first.chat, parentId: first.message.id, modelId: vision.id });
    const msgs = (await lastRequest()).messages as { role: string; content: unknown }[];
    expect(msgs.filter((m) => m.role === 'user').some((m) => JSON.stringify(m.content).includes('image_url'))).toBe(true);
    expect(msgs.filter((m) => m.role === 'assistant').some((m) => JSON.stringify(m.content).includes('image_url'))).toBe(false);
  });

  it('the files of a chat: listed by origin, downloaded, deleted (also from the messages)', async () => {
    const csv = await upload('daten.csv', Buffer.from('a,b\n1,2\n'));
    const r = await ask('ruf run_code <<<open("ergebnis.txt","w").write("42"); open("notiz.json","w").write("{}")>>>', { attachments: [csv.body.file.id] });
    const files = (await owner.get(`/ai/chats/${r.chat}/files`)).body.files;
    expect(files.uploaded.map((f: { name: string }) => f.name)).toEqual(['daten.csv']);
    expect(files.made.map((f: { name: string }) => f.name).sort()).toEqual(['ergebnis.txt', 'notiz.json']);
    expect(files.workspace.map((f: { path: string }) => f.path)).toEqual(['ergebnis.txt', 'notiz.json']);
    // The original upload (text) can be downloaded now.
    const dl = await owner.req('GET', `/ai/files/${csv.body.file.id}`, undefined, true);
    expect(dl.headers.get('content-disposition')).toContain('attachment');
    expect((dl.body as Buffer).toString()).toBe('a,b\n1,2\n');
    const ws = await owner.req('GET', `/ai/chats/${r.chat}/workspace/file?path=ergebnis.txt`, undefined, true);
    expect((ws.body as Buffer).toString()).toBe('42');
    expect(ws.headers.get('content-disposition')).toContain('attachment');
    // Removing a made file takes it off the answer; it stays in the library "Dateien" (2.23) until deleted there.
    const made = files.made.find((f: { name: string }) => f.name === 'ergebnis.txt');
    expect((await owner.del(`/ai/chats/${r.chat}/files/${made.id}`)).status).toBe(200);
    const chat = (await owner.get(`/ai/chats/${r.chat}`)).body.chat;
    expect(chat.messages.flatMap((m: { attachments: { name: string }[] }) => m.attachments.map((a) => a.name))).not.toContain('ergebnis.txt');
    expect((await owner.req('GET', `/ai/files/${made.id}`, undefined, true)).status).toBe(200);
    await owner.req('DELETE', '/ai/library', { ids: [made.id] });
    expect((await owner.req('GET', `/ai/files/${made.id}`, undefined, true)).status).toBe(404);
    await owner.del(`/ai/chats/${r.chat}/workspace?path=notiz.json`);
    expect(srv.services.ai.workspaces.list(r.chat).map((f) => f.path)).toEqual(['ergebnis.txt']);
    await owner.del(`/ai/chats/${r.chat}/workspace`);
    expect(srv.services.ai.workspaces.list(r.chat)).toEqual([]);
    // Someone else's chat: 404.
    expect((await owner.del(`/ai/chats/${r.chat}/files/gibt-es-nicht`)).status).toBe(404);
  });

  it('errors, turned down and bash', async () => {
    const bad = await ask('ruf run_code <<<raise SystemExit("kaputt")>>>');
    expect(bad.steps.at(-1)).toMatchObject({ state: 'error', summary: 'Exit 1' });
    expect(bad.message.content).toContain('kaputt');
    const no = await ask('ruf run_code <<<print(1)>>>', { decision: 'deny' });
    expect(no.steps.at(-1)).toMatchObject({ state: 'denied' });
    expect(srv.services.ai.workspaces.list(no.chat)).toEqual([]);
    const sh = await ask('ruf run_code bash<<<echo $((6*7))>>>', { decision: 'always' });
    expect(sh.steps.at(-1)).toMatchObject({ state: 'done', output: '42', code: { language: 'bash' } });
    // "Always allow" holds for running code in general.
    expect((await owner.get('/ai/tool-grants')).body.grants.map((g: { tool: string; sourceName: string }) => [g.tool, g.sourceName])).toContainEqual(['run_code', 'Sandbox']);
    const again = await ask('ruf run_code <<<print(2)>>>');
    expect(again.events.some((e) => e.type === 'approval')).toBe(false);
    await owner.del('/ai/tool-grants');
  });

  it('switched off per question, by the user, by the admin; "auto" runs without asking', async () => {
    const offered = async () => ((await lastRequest()).tools ?? []).map((t: { function: { name: string } }) => t.function.name);
    await ask('ruf run_code <<<print(1)>>>', { tools: { code: false } });
    expect(await offered()).not.toContain('run_code');
    await owner.patch('/auth/me/settings', { ai: { toolsCode: false } });
    await ask('ruf run_code <<<print(1)>>>');
    expect(await offered()).not.toContain('run_code');
    // The switch of the question wins over the default.
    await ask('ruf run_code <<<print(1)>>>', { tools: { code: true } });
    expect(await offered()).toContain('run_code');
    await owner.patch('/auth/me/settings', { ai: { toolsCode: true } });
    await owner.put('/admin/ai/settings', { tools: { codeApproval: 'auto' } });
    const auto = await ask('ruf run_code <<<print(3)>>>');
    expect(auto.events.some((e) => e.type === 'approval')).toBe(false);
    expect(auto.steps.at(-1)).toMatchObject({ state: 'done', output: '3' });
    await owner.put('/admin/ai/settings', { tools: { codeEnabled: false, codeApproval: 'ask' } });
    expect((await owner.get('/ai/config')).body.tools).toMatchObject({ code: false, codeOff: 'Vom Admin abgeschaltet' });
    await ask('ruf run_code <<<print(1)>>>');
    expect(await offered()).not.toContain('run_code');
    // Without code, files only code could read are refused again.
    expect((await upload('x.xlsx', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0xff, 0xfe]))).status).toBe(400);
    await owner.put('/admin/ai/settings', { tools: { codeEnabled: true } });
  });

  it('the cleanup removes folders of chats that are gone', async () => {
    fs.mkdirSync(path.join(dataDir, 'ai-work', 'weg-chat'), { recursive: true });
    srv.services.ai.cleanup();
    expect(fs.existsSync(path.join(dataDir, 'ai-work', 'weg-chat'))).toBe(false);
  });
});

describe('vault tools (read only, with the rights of the user)', () => {
  let srv: TestServer;
  let owner: Client;
  let bob: Client;
  let notes = '';
  let archive = '';

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const { createUser } = await import('./helpers.js');
    bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    notes = (await owner.post('/vaults', { name: 'Wissen' })).body.vault.id;
    await owner.post(`/vaults/${notes}/files`, { path: 'Projekte/Garten.md', type: 'file', content: '# Garten\nTomaten im Mai pflanzen, Gurken im Juni.' });
    await owner.post(`/vaults/${notes}/files`, { path: 'Tagebuch.md', type: 'file', content: 'Geheime Tomaten-Notiz' });
    await owner.post(`/vaults/${notes}/files`, { path: '.obsidian/app.md', type: 'file', content: 'Tomaten intern' });
    await owner.post(`/vaults/${notes}/files`, { path: 'Kalender.md', type: 'file', content: 'Mai: auspflanzen. Siehe [[Garten]], [[Tagebuch]] und [[Gibt es nicht]].' });
    expect((await owner.post(`/vaults/${notes}/protections`, { path: 'Tagebuch.md', password: 'pw-1234', lockRead: true })).status).toBe(200);
    archive = (await owner.post('/vaults', { name: 'Altes' })).body.vault.id;
    await owner.post(`/vaults/${archive}/files`, { path: 'Tomaten-Archiv.md', type: 'file', content: 'Tomaten von früher' });
    await owner.put(`/vaults/${archive}/state`, { archived: true });
  });
  afterAll(() => srv?.close());

  const ask = async (c: Client, content: string, tools?: Record<string, boolean>) => {
    const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content, ...(tools ? { tools } : {}) }),
    });
    const events: AiStreamEvent[] = [];
    const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      p.push(dec.decode(value, { stream: true }));
    }
    p.end();
    const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>;
    return { message: done.message, steps: events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool').map((e) => e.step) };
  };
  const offered = async () => ((await new Client(srv.url).get('/_test/llm/last')).body.last.tools ?? []).map((t: { function: { name: string } }) => t.function.name);

  it('searches the notes: no protected, hidden or archived ones; steps name the notes', async () => {
    const r = await ask(owner, 'ruf vault_search {"query":"Tomaten"}');
    const step = r.steps.at(-1)!;
    expect(step).toMatchObject({ state: 'done', source: 'vault', sourceName: 'Notizen', summary: '1 Treffer' });
    expect(step.notes).toEqual([{ vaultId: notes, vaultName: 'Wissen', path: 'Projekte/Garten.md', title: 'Garten' }]);
    expect(r.message.content).toContain('[Wissen] Projekte/Garten.md');
    expect(r.message.content).not.toContain('Geheime');
    expect(r.message.content).not.toContain('Archiv');
    expect(r.message.content).not.toContain('intern');
    // No OK needed (read only); the prompt lists the vaults.
    const sys = JSON.stringify((await new Client(srv.url).get('/_test/llm/last')).body.last.messages[0]);
    expect(sys).toContain('Vaults: Wissen');
    expect(sys).not.toContain('Altes');
  });

  it('reads and lists; refuses protected notes, unknown vaults and paths outside', async () => {
    const read = await ask(owner, 'ruf vault_read {"vault":"wissen","path":"Projekte/Garten"}');
    expect(read.steps.at(-1)).toMatchObject({ state: 'done', summary: 'Garten gelesen' });
    expect(read.message.content).toContain('Tomaten im Mai pflanzen');
    const locked = await ask(owner, 'ruf vault_read {"vault":"Wissen","path":"Tagebuch.md"}');
    expect(locked.steps.at(-1)).toMatchObject({ state: 'error' });
    expect(locked.message.content).toContain('mit einem Kennwort geschützt');
    expect(locked.message.content).not.toContain('Geheime');
    const outside = await ask(owner, 'ruf vault_read {"vault":"Wissen","path":"../../etc/passwd"}');
    expect(outside.steps.at(-1)).toMatchObject({ state: 'error' });
    const archived = await ask(owner, 'ruf vault_read {"vault":"Altes","path":"Tomaten-Archiv.md"}');
    expect(archived.message.content).toContain('Diesen Vault gibt es nicht');
    // A bare name like a wikilink; the linked notes are named for the model (not the protected one).
    const byName = await ask(owner, 'ruf vault_read {"vault":"Wissen","path":"kalender"}');
    expect(byName.steps.at(-1)).toMatchObject({ state: 'done', summary: 'Kalender gelesen' });
    expect(byName.message.content).toContain('Verlinkte Notizen (mit vault_read lesbar): Projekte/Garten.md');
    expect(byName.message.content).not.toContain('Tagebuch.md');
    const nested = await ask(owner, 'ruf vault_read {"vault":"Wissen","path":"Unterordner/Garten"}');
    expect(nested.steps.at(-1)).toMatchObject({ state: 'done', summary: 'Garten gelesen' });
    const list = await ask(owner, 'ruf vault_list {"vault":"Wissen"}');
    expect(list.message.content).toContain('Projekte/');
    expect(list.message.content).toContain('Projekte/Garten.md');
    expect(list.message.content).not.toContain('Tagebuch');
    expect(list.message.content).not.toContain('.obsidian');
  });

  it('without a sandbox: no run_code, the reason in the config, files only code reads are refused', async () => {
    expect((await owner.get('/ai/config')).body.tools).toEqual({ code: false, codeOff: 'Keine Sandbox eingerichtet', vault: true, ui: true, apps: true, appsAi: true, routing: false });
    await ask(owner, 'hallo');
    expect(await offered()).not.toContain('run_code');
    const res = await fetch(`${srv.url}/api/v1/ai/files?name=x.xlsx`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/octet-stream' }, body: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0xff, 0xfe]) });
    expect(res.status).toBe(400);
  });

  it('a stop while a tool runs ends the answer at once; the step does not stay "running"', async () => {
    await owner.post('/admin/ai/mcp', { name: 'Lang', transport: 'http', url: `${srv.url}/api/v1/_test/mcp` });
    const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
    const started = Date.now();
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'ruf mcp_lang_fortschritt {"schritte":40}' }) });
    const events: AiStreamEvent[] = [];
    let id = '';
    const p = createSseParser((_e, d) => {
      const ev = JSON.parse(d) as AiStreamEvent;
      events.push(ev);
      if (ev.type === 'meta') id = ev.message.id;
      if (ev.type === 'status' && ev.phase === 'tool') void owner.post(`/ai/messages/${id}/stop`, {});
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      p.push(dec.decode(value, { stream: true }));
    }
    p.end();
    expect(Date.now() - started).toBeLessThan(4000);
    const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>;
    expect(done.message.status).toBe('stopped');
    const steps = (done.message.extra.steps ?? []).filter((s) => s.kind === 'tool');
    expect(steps.map((s) => (s as { state: string }).state)).toEqual(['denied']);
    const stored = (await owner.get(`/ai/chats/${chat}`)).body.chat.messages.find((m: { id: string }) => m.id === id);
    expect(stored.extra.steps.filter((s: { kind: string }) => s.kind === 'tool').map((s: { state: string; summary?: string }) => [s.state, s.summary])).toEqual([['denied', 'Abgebrochen']]);
    for (const m of (await owner.get('/admin/ai/mcp')).body.servers) await owner.del(`/admin/ai/mcp/${m.id}`);
  });

  it('a server that adds tools while connected (list_changed): the next question offers them', async () => {
    const lokal = (await owner.post('/admin/ai/mcp', { name: 'Lokal', transport: 'stdio', command: process.execPath, args: [path.resolve(__dirname, 'fixtures/mcp-stdio.mjs')] })).body.server;
    await ask(owner, 'hallo');
    expect(await offered()).not.toContain('mcp_lokal_neu');
    const r = await ask(owner, 'ruf mcp_lokal_freischalten {}');
    expect(r.message.content).toContain('Freigeschaltet.');
    await new Promise((res) => setTimeout(res, 200));
    const again = await ask(owner, 'ruf mcp_lokal_neu {}');
    expect(again.message.content).toContain('Ich bin neu.');
    await owner.del(`/admin/ai/mcp/${lokal.id}`);
  });

  /** Asks in a chat, answering approval cards with `decision` (and noting them). */
  const askOk = async (c: Client, content: string, decision: 'allow' | 'chat' | 'always' | 'deny', chat?: string, parentId: string | null = null) => {
    const id = chat ?? ((await c.post('/ai/chats', {})).body.chat.id as string);
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${id}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId, content }) });
    const events: AiStreamEvent[] = [];
    const queue: Promise<unknown>[] = [];
    let mid = '';
    const p = createSseParser((_e, d) => {
      const ev = JSON.parse(d) as AiStreamEvent;
      if (ev.type === 'meta') mid = ev.message.id;
      if (ev.type === 'approval' && ev.approval) queue.push(c.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision }));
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
    return { chat: id, message: done.message, approvals: events.filter((e): e is Extract<AiStreamEvent, { type: 'approval' }> => e.type === 'approval' && !!e.approval).map((e) => e.approval!), steps: events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool').map((e) => e.step) };
  };

  it('writes notes after the OK: create, append, replace; the card shows the content; "in this chat" only there', async () => {
    const first = await askOk(owner, 'ruf note_write {"vault":"Wissen","path":"Ideen/Neu","content":"# Neu\\nErste Zeile"}', 'chat');
    expect(first.approvals[0]).toMatchObject({ tool: 'note_write', note: { vault: 'Wissen', path: 'Ideen/Neu.md', mode: 'create' }, code: { language: 'markdown', text: '# Neu\nErste Zeile' } });
    expect(first.steps.at(-1)).toMatchObject({ state: 'done', summary: 'Neu angelegt', notes: [expect.objectContaining({ path: 'Ideen/Neu.md' })] });
    expect((await owner.get(`/vaults/${notes}/content?path=Ideen/Neu.md`)).body.content ?? (await srv.services.workspace.readText(notes, 'Ideen/Neu.md'))).toContain('Erste Zeile');
    // Allowed in this chat: the next write there runs without asking …
    const again = await askOk(owner, 'ruf note_write {"vault":"Wissen","path":"Ideen/Neu.md","content":"Zweite Zeile","mode":"append"}', 'deny', first.chat, first.message.id);
    expect(again.approvals).toEqual([]);
    expect(await srv.services.workspace.readText(notes, 'Ideen/Neu.md')).toBe('# Neu\nErste Zeile\n\nZweite Zeile');
    expect((await owner.get(`/ai/chats/${first.chat}/tool-grants`)).body.grants).toEqual([expect.objectContaining({ source: 'vault', sourceName: 'Notizen', tool: `note_write:${notes}` })]);
    // … but not in another chat, and not globally.
    const other = await askOk(owner, 'ruf note_write {"vault":"Wissen","path":"Ideen/Neu.md","content":"Ersetzt","mode":"replace"}', 'allow');
    expect(other.approvals).toHaveLength(1);
    expect(await srv.services.workspace.readText(notes, 'Ideen/Neu.md')).toBe('Ersetzt');
    expect((await owner.get('/ai/tool-grants')).body.grants).toEqual([]);
    // "create" on an existing note, a protected note, a path with a dot folder: refused.
    const exists = await askOk(owner, 'ruf note_write {"vault":"Wissen","path":"Ideen/Neu.md","content":"x"}', 'allow');
    expect(exists.message.content).toContain('gibt es schon');
    const locked = await askOk(owner, 'ruf note_write {"vault":"Wissen","path":"Tagebuch.md","content":"x","mode":"replace"}', 'allow');
    expect(locked.message.content).toContain('mit einem Kennwort geschützt');
    const dot = await askOk(owner, 'ruf note_write {"vault":"Wissen","path":".obsidian/x.md","content":"x"}', 'allow');
    expect(dot.message.content).toContain('Ungültiger Pfad');
    // Withdrawing the chat's grant asks again.
    await owner.del(`/ai/chats/${first.chat}/tool-grants`);
    expect((await owner.get(`/ai/chats/${first.chat}/tool-grants`)).body.grants).toEqual([]);
  });

  it('creates a vault with notes after the OK; others may only write where they may', async () => {
    const r = await askOk(owner, 'ruf vault_create {"name":"Reise 2027"}; ruf note_write {"vault":"Reise 2027","path":"Packliste.md","content":"- Pass"}', 'allow');
    expect(r.approvals.map((a) => [a.tool, a.newVault ?? a.note?.path])).toEqual([
      ['vault_create', 'Reise 2027'],
      ['note_write', 'Packliste.md'],
    ]);
    const v = (await owner.get('/vaults')).body.vaults.find((x: { name: string }) => x.name === 'Reise 2027');
    expect(v).toBeTruthy();
    expect(await srv.services.workspace.readText(v.id, 'Packliste.md')).toBe('- Pass');
    // Bob: may not create vaults (right "vault.create" missing) and only reads where he is a viewer.
    await ask(bob, 'hallo');
    expect(await offered()).not.toContain('vault_create');
    expect(await offered()).not.toContain('note_write');
    await owner.put(`/vaults/${v.id}/members/${(await bob.get('/auth/me')).body.user.id}`, { role: 'viewer' });
    const viewer = await askOk(bob, 'ruf vault_read {"vault":"Reise 2027","path":"Packliste"}', 'allow');
    expect(viewer.message.content).toContain('- Pass');
    expect(await offered()).not.toContain('note_write');
    // Switched off by the admin: reading stays.
    await owner.put('/admin/ai/settings', { tools: { vaultWriteEnabled: false } });
    await ask(owner, 'hallo');
    expect(await offered()).toContain('vault_read');
    expect(await offered()).not.toContain('note_write');
    await owner.put('/admin/ai/settings', { tools: { vaultWriteEnabled: true } });
  });

  it('own rules of a user for the tools of a shared MCP server', async () => {
    const shared = (await owner.post('/admin/ai/mcp', { name: 'Geteilt', transport: 'http', url: `${srv.url}/api/v1/_test/mcp` })).body.server;
    // Admin: notiz_schreiben never; the user cannot relax that.
    await owner.patch(`/admin/ai/mcp/${shared.id}`, { policy: { notiz_schreiben: { approval: 'never' } } });
    const tools = (await bob.get(`/ai/mcp/${shared.id}/tools`)).body.tools as { name: string; approval: string; off: boolean }[];
    expect(tools.find((t) => t.name === 'echo')).toMatchObject({ approval: 'auto', off: false });
    expect((await bob.put(`/ai/mcp/${shared.id}/prefs`, { policy: { echo: { approval: 'ask' }, fehler: { off: true }, notiz_schreiben: { approval: 'auto' } } })).status).toBe(200);
    expect((await bob.get(`/ai/mcp/${shared.id}/tools`)).body.tools.find((t: { name: string }) => t.name === 'echo').pref).toEqual({ approval: 'ask' });
    const r = await askOk(bob, 'ruf mcp_geteilt_echo {"text":"hi"}', 'allow');
    expect(r.approvals.map((a) => a.tool)).toEqual(['echo']);
    expect(await offered()).not.toContain('mcp_geteilt_fehler');
    const never = await askOk(bob, 'ruf mcp_geteilt_notiz_schreiben {"pfad":"x"}', 'allow');
    expect(never.steps.at(-1)).toMatchObject({ state: 'denied', summary: 'Vom Admin gesperrt' });
    // The admin's own view is untouched by Bob's rules.
    const r2 = await askOk(owner, 'ruf mcp_geteilt_echo {"text":"hi"}', 'allow');
    expect(r2.approvals).toEqual([]);
    expect((await bob.put(`/ai/mcp/${shared.id}/prefs`, { policy: {} })).status).toBe(200);
    expect(srv.services.db.get('SELECT 1 FROM ai_mcp_user_prefs')).toBeUndefined();
    await owner.del(`/admin/ai/mcp/${shared.id}`);
  });

  it('others do not see the vaults; switched off by question, user and admin', async () => {
    // Bob sees only the vault shared with him, never the owner's own ones.
    const theirs = await ask(bob, 'ruf vault_search {"query":"Tomaten"}');
    expect(theirs.message.content).toContain('Keine Notizen');
    const sys = JSON.stringify((await new Client(srv.url).get('/_test/llm/last')).body.last.messages[0]);
    expect(sys).toContain('Vaults: Reise 2027.');
    await ask(owner, 'hallo', { vault: false });
    expect(await offered()).not.toContain('vault_search');
    await owner.patch('/auth/me/settings', { ai: { toolsVault: false } });
    await ask(owner, 'hallo');
    expect(await offered()).not.toContain('vault_read');
    await owner.patch('/auth/me/settings', { ai: { toolsVault: true } });
    await owner.put('/admin/ai/settings', { tools: { vaultEnabled: false } });
    await ask(owner, 'hallo');
    expect(await offered()).not.toContain('vault_list');
    expect((await owner.get('/ai/config')).body.tools.vault).toBe(false);
    await owner.put('/admin/ai/settings', { tools: { vaultEnabled: true } });
    await ask(owner, 'hallo');
    expect(await offered()).toEqual(expect.arrayContaining(['vault_search', 'vault_read', 'vault_list']));
  });
});

describe('a network hiccup in the middle of an answer', () => {
  it('tries the turn again instead of losing the answer (also after a tool call)', async () => {
    const http = await import('node:http');
    const srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    try {
      const owner = await setupAdmin(srv);
      // Between server and model: drops the connection of the second chat request (the turn after the tool call).
      let chats = 0;
      const proxy = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', async () => {
          if (req.url?.includes('chat/completions') && ++chats === 2) return req.socket.destroy();
          const r = await fetch(`${srv.url}/api/v1/_test/llm${req.url}`, { method: req.method, headers: { 'Content-Type': 'application/json' }, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
          res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'application/json' });
          res.end(Buffer.from(await r.arrayBuffer()));
        });
      });
      await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
      const port = (proxy.address() as { port: number }).port;
      const conn = (await owner.post('/admin/ai/connections', { name: 'Wackelig', type: 'openai', baseUrl: `http://127.0.0.1:${port}` })).body.connection;
      const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
      for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
      await owner.post('/admin/ai/mcp', { name: 'Echo', transport: 'http', url: `${srv.url}/api/v1/_test/mcp` });
      const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
      const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'ruf mcp_echo_echo {"text":"wackel"}' }) });
      const text = await res.text();
      const done = text.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).find((e) => e.type === 'done');
      expect(done?.message).toMatchObject({ status: 'done' });
      expect(done.message.content).toContain('Echo: wackel');
      expect(chats).toBeGreaterThanOrEqual(3);
      proxy.close();
    } finally {
      await srv.close();
    }
  });
});
