import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGY_LIMIT, AGY_MODEL_GONE, AGY_REAUTH, AGY_SETTINGS, AGY_TOOLS_NOTE, Antigravity, agyErrorFor, collectAgyImages, effortChoice, isBridgeCall, limitsFromAgyUsage, modelChoice, parseAgyModels, promptBlocks } from '../src/services/ai/antigravity.js';
import { fakeAgyInstaller } from '../src/routes/ai-mock-agy.js';
import { agyKnownWindow } from '../src/services/ai/context-usage.js';
import type { ProviderEvent, StreamRequest } from '../src/services/ai/providers.js';

/** 2.32 G: the Gemini plan through the Antigravity CLI – install, sign-in, models, answers over ACP with our tools. */

const req = (text: string, extra: Partial<StreamRequest> = {}): StreamRequest => ({
  model: 'gemini-4-carbon',
  system: 'SYSTEM-VAULT',
  messages: [{ role: 'user', text, images: [] }],
  temperature: null,
  topP: null,
  maxTokens: null,
  contextLength: null,
  think: true,
  ...extra,
});

async function collect(gen: AsyncGenerator<ProviderEvent>, onTool?: (e: Extract<ProviderEvent, { type: 'tool_call' }>) => void): Promise<ProviderEvent[]> {
  const all: ProviderEvent[] = [];
  for await (const e of gen) {
    all.push(e);
    if (e.type === 'tool_call') onTool?.(e);
  }
  return all;
}
const text = (ev: ProviderEvent[]) => ev.filter((e) => e.type === 'delta').map((e) => (e as { text: string }).text).join('');

describe('pure helpers', () => {
  it('reads `agy models` as 1.5.18 prints it (tab) and folds the thinking levels into one model', () => {
    // Real output of 2026-11-27 (shortened).
    const real = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-xhigh\tGemini 4 Neon (XHigh)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-pro-orchestrator\tOrchestrator (Carbon)\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)\nclaude-opus-5-5-medium\tClaude Opus 5.5 (Medium)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\ngpt-oss-120b-medium\tGPT-OSS 120B (Medium)\n';
    const list = parseAgyModels(real);
    expect(list.map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-pro-orchestrator', 'gemini-3.8-flash', 'claude-opus-5-5', 'gpt-oss-120b-medium']);
    expect(list.map((m) => m.name)).toEqual(['Gemini 4 Neon', 'Orchestrator (Carbon)', 'Gemini 3.8 Flash', 'Claude Opus 5.5', 'GPT-OSS 120B (Medium)']);
    expect(list[0]).toMatchObject({ vision: true, thinking: true });
    expect(list[4].vision).toBe(false);
    // 2.35 (P3): the listed levels become the model's levels (Neon offers "xhigh" – "Sehr hoch").
    expect(list[0].efforts).toEqual(['low', 'high', 'xhigh']);
    expect(list[2].efforts).toEqual(['low', 'high']);
    expect(list[3].efforts).toEqual(['medium', 'high']);
    expect(list[1].efforts).toBeUndefined();
    expect(list[4].efforts).toBeUndefined();
    // Older builds: several spaces.
    expect(parseAgyModels('gemini-4-neon   Gemini 4 Neon\n').map((m) => m.id)).toEqual(['gemini-4-neon']);
  });

  it('reads the limits of `/usage` (Gemini as the main windows, Claude/GPT below; 1970 = not started)', () => {
    const at = new Date('2026-11-27T15:40:00Z');
    const limits = limitsFromAgyUsage(
      {
        groups: [
          { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0.9893, reset_time: '2026-12-04T15:34:02Z' }, { window: '5h', remaining_fraction: 0.15, reset_time: '2026-11-27T20:34:02Z' }] },
          { name: 'Claude and GPT models', buckets: [{ window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }, { window: '5h', remaining_fraction: 0, reset_time: '2026-11-27T18:00:00Z' }] },
        ],
      },
      at,
    );
    expect(limits).toEqual({
      fiveHour: { utilization: 85, resetsAt: '2026-11-27T20:34:02.000Z', status: 'allowed_warning' },
      sevenDay: { utilization: 1.1, resetsAt: '2026-12-04T15:34:02.000Z', status: 'allowed' },
      extra: [
        { label: 'Claude/GPT: 5 Stunden', window: { utilization: 100, resetsAt: '2026-11-27T18:00:00.000Z', status: 'rejected' } },
        { label: 'Claude/GPT: Woche', window: { utilization: 0, resetsAt: null, status: 'allowed' } },
      ],
      updatedAt: at.toISOString(),
    });
    expect(limitsFromAgyUsage({})).toBeNull();
  });

  it('turns what the CLI said into the plan codes', () => {
    expect(agyErrorFor('Authentication required').code).toBe(AGY_REAUTH);
    expect(agyErrorFor('RESOURCE_EXHAUSTED: quota').code).toBe(AGY_LIMIT);
    expect(agyErrorFor('unknown model gemini-9').code).toBe(AGY_MODEL_GONE);
    expect(agyErrorFor('boom').message).toContain('Antigravity CLI: boom');
  });

  it('chooses the model and level through the session config options (as 1.5.18 offers them)', () => {
    const result = {
      models: { availableModels: [{ modelId: 'gemini-4-neon-high' }, { modelId: 'gemini-3.8-flash-low' }] },
      configOptions: [
        { id: 'model', category: 'model', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }] },
        { id: 'thought_level', category: 'thought_level', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }] },
      ],
    };
    expect(modelChoice(result, 'gemini-4-neon')).toEqual({ method: 'session/set_config_option', params: { configId: 'model', value: 'gemini-4-neon' } });
    expect(modelChoice(result, 'Gemini 4 Neon')).toMatchObject({ params: { value: 'gemini-4-neon' } });
    // A model with its level in the id (added by hand): the full list of the session.
    expect(modelChoice(result, 'gemini-3.8-flash-low')).toEqual({ method: 'session/set_model', params: { modelId: 'gemini-3.8-flash-low' } });
    expect(modelChoice(result, 'gemini-9')).toBe('missing');
    expect(modelChoice({ configOptions: result.configOptions }, 'gemini-9')).toBe('missing');
    expect(modelChoice({ models: { availableModels: [{ modelId: 'a' }] } }, 'a')).toEqual({ method: 'session/set_model', params: { modelId: 'a' } });
    expect(modelChoice({}, 'a')).toBeNull();
    expect(effortChoice(result, req('x', { think: true, effort: 'max' }))).toEqual({ configId: 'thought_level', value: 'xhigh' });
    expect(effortChoice(result, req('x', { think: true, effort: 'medium' }))).toEqual({ configId: 'thought_level', value: 'medium' });
    expect(effortChoice(result, req('x', { think: false }))).toEqual({ configId: 'thought_level', value: 'low' });
    expect(effortChoice(result, req('x', { think: null }))).toBeNull();
    // Gemini 3.8 Flash has no "xhigh": the next lower level.
    const flash = { configOptions: [{ id: 'thought_level', category: 'thought_level', options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] }] };
    expect(effortChoice(flash, req('x', { think: true, effort: 'max' }))).toEqual({ configId: 'thought_level', value: 'high' });
  });

  it('allows only calls of the bridge; the prompt carries the new pictures', () => {
    // As 1.5.18 asks (real test 2026-11-27).
    expect(isBridgeCall({ name: 'mcp_vault_vaults_list', title: 'Run mcp_vault_vaults_list', kind: 'other', rawInput: { toolSummary: 'Vaults list' } })).toBe(true);
    expect(isBridgeCall({ toolName: 'mcp__vault__note_read' })).toBe(true);
    // The title of run_command is the command line: never trusted, nor are the arguments.
    expect(isBridgeCall({ name: 'run_command', title: 'mcp_vault_note_read; rm -rf /', kind: 'execute', rawInput: { CommandLine: 'mcp_vault_note_read; rm -rf /', ServerName: 'vault' } })).toBe(false);
    expect(isBridgeCall({ title: 'mcp_vault_note_read' })).toBe(false);
    expect(isBridgeCall({ title: 'call_mcp_tool', rawInput: { ServerName: 'vault' } })).toBe(false);
    expect(isBridgeCall({ name: 'mcp_vault_x; rm -rf /' })).toBe(false);
    expect(isBridgeCall({ name: 'mcp_evil_note_read' })).toBe(false);
    expect(isBridgeCall({ name: 'mcp_vault_note_write', kind: 'execute' })).toBe(false);
    const blocks = promptBlocks(req('Bild?', { messages: [{ role: 'user', text: 'Bild?', images: [{ mime: 'image/png', base64: 'AAA' }] }] }));
    expect(blocks).toEqual([{ type: 'text', text: 'Bild?' }, { type: 'image', mimeType: 'image/png', data: 'AAA' }]);
  });

  it('knows a start value of the windows (Gemini 1M as the CLI reports it)', () => {
    expect(agyKnownWindow('gemini-4-neon')).toBe(1_048_576);
    expect(agyKnownWindow('gemini-3.8-flash')).toBe(1_048_576);
    expect(agyKnownWindow('claude-opus-5-5')).toBe(1_000_000);
    expect(agyKnownWindow('gpt-oss-120b-medium')).toBe(128_000);
    expect(agyKnownWindow('something')).toBeNull();
  });

  it('refuses the CLI its own tools that change or reach out; our MCP server is allowed', () => {
    expect(AGY_SETTINGS.permissions.allow).toEqual(['mcp(vault/*)']);
    expect(AGY_SETTINGS.permissions.deny).toEqual(expect.arrayContaining(['run_command', 'write_file', 'read_url', 'search_web', 'mcp(*)']));
    // 1.5.18 knows no agentMode "default" and then ignored the file (real test 2026-11-27).
    expect(AGY_SETTINGS).not.toHaveProperty('agentMode');
    expect(AGY_SETTINGS.disableSlashCommands).toBe(true);
  });
});

describe('pictures of the CLI', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  it('takes new real pictures of the artifact and working folder, nothing else', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-img-'));
    const brain = path.join(root, 'brain');
    const work = path.join(root, 'work');
    fs.mkdirSync(path.join(brain, '.system_generated'), { recursive: true });
    fs.mkdirSync(path.join(work, 'a', 'b', 'c'), { recursive: true });
    const since = Date.now();
    fs.writeFileSync(path.join(brain, 'wal.png'), PNG);
    fs.writeFileSync(path.join(brain, 'kopie.jpg'), PNG); // same picture twice: once
    fs.writeFileSync(path.join(brain, 'fake.png'), 'kein Bild');
    fs.writeFileSync(path.join(brain, 'notiz.txt'), 'x');
    fs.writeFileSync(path.join(brain, '.system_generated', 'intern.png'), PNG);
    fs.writeFileSync(path.join(work, 'a', 'b', 'c', 'zu-tief.png'), PNG);
    const old = path.join(work, 'alt.png');
    fs.writeFileSync(old, Buffer.concat([PNG, Buffer.from([0])]));
    fs.utimesSync(old, new Date(since - 60_000), new Date(since - 60_000));
    // A link to a file outside is not followed.
    fs.writeFileSync(path.join(root, 'draussen.png'), Buffer.concat([PNG, Buffer.from([1])]));
    fs.symlinkSync(path.join(root, 'draussen.png'), path.join(work, 'link.png'));
    const got = collectAgyImages([brain, work, null, path.join(root, 'fehlt')], since);
    expect(got.map((g) => g.name)).toEqual(['wal.png']);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('Antigravity with the fake CLI', () => {
  let dir: string;
  let releases: http.Server;
  let base = '';
  let version = '1.5.18';
  let agy: Antigravity;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
    releases = http.createServer((r, res) => {
      if (r.url?.startsWith('/manifests/')) return void res.end(JSON.stringify({ version, url: `http://${r.headers.host}/agy.tar.gz`, sha512: crypto.createHash('sha512').update(version).digest('hex') }));
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((r) => releases.listen(0, '127.0.0.1', r));
    base = `127.0.0.1:${(releases.address() as { port: number }).port}`;
    agy = new Antigravity(dir, `http://${base}`, fakeAgyInstaller, false, [base]);
  });
  afterAll(() => {
    agy.close();
    releases.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('installs from the release list, reports an update and uninstalls', async () => {
    expect((await agy.status()).installed).toBeNull();
    await expect(agy.stream('c1', req('hallo'), new AbortController().signal).next()).rejects.toMatchObject({ code: AGY_REAUTH });
    expect(await agy.install().version).toBe('1.5.18');
    expect(fs.existsSync(path.join(dir, 'antigravity', 'vault-mcp-bridge.cjs'))).toBe(true);
    version = '1.6.0';
    const st = await agy.status(true);
    expect(st).toMatchObject({ installed: '1.5.18', latest: '1.6.0', updateAvailable: true, installing: false, error: null });
    expect(await agy.install().version).toBe('1.6.0');
  });

  it('refuses a release from another host', async () => {
    const other = new Antigravity(fs.mkdtempSync(path.join(os.tmpdir(), 'agy-x-')), `http://${base}`, fakeAgyInstaller, false, ['storage.googleapis.com']);
    await expect(other.install().version).rejects.toThrow(/Release-Liste/);
    expect((await other.status()).error).toMatch(/Release-Liste/);
  });

  it('signs in with the code from Google’s page; models need the sign-in', async () => {
    expect((await agy.authStatus('c1', true)).loggedIn).toBe(false);
    const url = await agy.loginStart('c1');
    expect(url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?/);
    await expect(agy.loginComplete('c1', 'mock-code\nzweite-zeile')).rejects.toThrow(/Ungültiger Code/);
    await expect(agy.loginComplete('c1', 'falsch')).rejects.toThrow(/Anmeldung fehlgeschlagen/);
    await agy.loginStart('c1');
    expect((await agy.loginComplete('c1', 'mock-code')).loggedIn).toBe(true);
    expect((await agy.models('c1')).map((m) => m.id)).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-5', 'gpt-oss-120b-medium']);
  });

  it('fetches the limits with /usage (slash commands allowed for that call only)', async () => {
    const limits = await agy.usage('c1');
    expect(limits).toMatchObject({ fiveHour: { utilization: 60, status: 'allowed' }, sevenDay: { utilization: 25 } });
    expect(limits?.extra?.map((e) => e.label)).toEqual(['Claude/GPT: 5 Stunden', 'Claude/GPT: Woche']);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity', 'accounts', 'c1', '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
    expect(saved.disableSlashCommands).toBe(true);
  });

  it('answers over ACP: system prompt appended, model and level set, thoughts and text streamed, window reported', async () => {
    const ev = await collect(agy.stream('c1', req('Wie geht es?', { effort: 'high' }), new AbortController().signal));
    expect(text(ev)).toBe('Gemini sagt (gemini-4-carbon): Wie geht es?');
    expect(ev.some((e) => e.type === 'reasoning')).toBe(true);
    expect(ev.at(-1)).toMatchObject({ type: 'usage', tokensIn: 21, context: 1234 });
    const last = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity', 'accounts', 'c1', '.mock-last.json'), 'utf8'));
    expect(last).toMatchObject({ model: 'gemini-4-carbon', effort: 'high', mcpServers: [], nudges: 0 });
    // Our system prompt, then the note that only the tools of "vault" work here.
    expect(last.system).toBe(`SYSTEM-VAULT\n\n${AGY_TOOLS_NOTE}`);
    expect(last.args).toEqual(['acp', '--disable-telemetry', '--include-default-customizations=false']);
    expect(last.settings.permissions.allow).toEqual(['mcp(vault/*)']);
    expect(agy.reportedWindow('c1', 'gemini-4-carbon')).toBe(1_000_000);
  });

  it('hands the pictures of its image tool to the answer', async () => {
    const ev = await collect(agy.stream('c1', req('Mach ein bild vom Wal'), new AbortController().signal));
    const files = ev.filter((e) => e.type === 'files') as { type: 'files'; files: { name: string; data: Buffer; from?: string }[] }[];
    expect(files.flatMap((f) => f.files.map((x) => [x.name, x.from]))).toEqual([['wal.png', 'wal_1795798598928.png']]);
    expect(ev.at(-1)?.type).toBe('usage');
  });

  it('keeps the server environment out of the CLI', async () => {
    process.env.VAULT_SECRET_TEST = 'geheim';
    const ev = await collect(agy.stream('c1', req('umgebung'), new AbortController().signal));
    delete process.env.VAULT_SECRET_TEST;
    expect(text(ev)).not.toContain('VAULT_SECRET_TEST');
    expect(text(ev)).toContain('AGY_CLI_DISABLE_AUTO_UPDATE');
  });

  it('runs our tools through the bridge (real script, private socket) and refuses the CLI its own', async () => {
    const tools = [{ name: 'echo', description: 'Echo', parameters: { type: 'object', properties: { x: { type: 'string' } } } }];
    const seen: { name: string; args: Record<string, unknown>; turn: number }[] = [];
    const ev = await collect(agy.stream('c1', req('eigenes-werkzeug ruf echo {"x":"hallo"}', { tools }), new AbortController().signal), (e) => {
      seen.push({ name: e.call.name, args: e.call.args, turn: e.turn });
      e.reply(`Echo: ${String(e.call.args.x)}`);
    });
    expect(seen).toEqual([{ name: 'echo', args: { x: 'hallo' }, turn: 0 }]);
    // 1.5.18 ends the turn without a word after the refusal: the server tells it so, and it goes on with our tool.
    expect(text(ev)).toBe('Werkzeug-Antwort: Echo: hallo');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'antigravity', 'accounts', 'c1', '.mock-last.json'), 'utf8')).nudges).toBe(1);
    const results = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity', 'accounts', 'c1', '.mock-tools.json'), 'utf8'));
    // Its title looks like ours ("mcp_vault_note_read; rm -rf /"): refused all the same.
    expect(results[0]).toEqual({ name: 'run_command', outcome: { outcome: 'selected', optionId: 'deny' } });
    const last = JSON.parse(fs.readFileSync(path.join(dir, 'antigravity', 'accounts', 'c1', '.mock-last.json'), 'utf8'));
    expect(last.mcpServers).toEqual(['vault']);
    // The socket folder is gone after the answer.
    expect(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('vagy-'))).toEqual([]);
  });

  it('a model that is not in the plan, the limit and a missing sign-in are plan errors', async () => {
    await expect(collect(agy.stream('c1', req('x', { model: 'gemini-9' }), new AbortController().signal))).rejects.toMatchObject({ code: AGY_MODEL_GONE });
    await expect(collect(agy.stream('c1', req('limit bitte'), new AbortController().signal))).rejects.toMatchObject({ code: AGY_LIMIT });
    await expect(collect(agy.stream('c2', req('hallo'), new AbortController().signal))).rejects.toMatchObject({ code: AGY_REAUTH });
  });

  it('a stop ends a run that hangs', async () => {
    const ac = new AbortController();
    const run = collect(agy.stream('c1', req('haengt-fest'), ac.signal));
    await new Promise((r) => setTimeout(r, 1500));
    ac.abort();
    await expect(run).resolves.toBeDefined();
  });

  it('signing out removes the account folder', async () => {
    await agy.logout('c1');
    expect(fs.existsSync(path.join(dir, 'antigravity', 'accounts', 'c1'))).toBe(false);
    expect((await agy.authStatus('c1', true)).loggedIn).toBe(false);
  });
});
