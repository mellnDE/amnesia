import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AgyInstaller } from '../services/ai/antigravity.js';

/**
 * Test double of the Antigravity CLI (2.32 G, only with AI_MOCK=1): the "installation" writes this script as `agy`.
 * It speaks the Agent Client Protocol like the real `agy acp` (initialize, session/new with config options for the
 * model and thinking level, session/prompt with session/update chunks, usage_update, session/request_permission) and
 * starts the MCP servers of session/new like the real one – so the server's bridge script runs for real.
 * Sign-in: `acp --login` prints a Google address and takes "mock-code". Triggers in the question: "ruf <tool> {json}"
 * (also json<<<…>>>), "eigenes-werkzeug" (asks to run one of its own tools: must be refused, then the turn ends without
 * a word), "bild" (a picture in brain/<session>/ like the image-generator), "limit", "langsam",
 * "umgebung", "haengt-fest".
 */
export const FAKE_AGY = String.raw`#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const VERSION = '__VERSION__';
const args = process.argv.slice(2);
const home = process.env.HOME || '.';
const loginFile = path.join(home, '.gemini', '.mock-login.json');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Like 1.5.18: \`agy models\` lists every thinking level as a model ("id<TAB>name"), the ACP session offers the model
// and the level apart.
const MODELS = [
  ['gemini-4-neon', 'Gemini 4 Neon', ['high', 'medium', 'low']],
  ['gemini-4-carbon', 'Gemini 4 Carbon', ['medium', 'high', 'low']],
  ['claude-opus-5-5', 'Claude Opus 5.5', ['low', 'medium', 'high']],
  ['gpt-oss-120b-medium', 'GPT-OSS 120B (Medium)', []],
];
const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const cap = (w) => w[0].toUpperCase() + w.slice(1);
const USAGE = { description: 'Within each group, models share a weekly limit and a 5-hour limit.', groups: [
  { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.75, reset_time: '2099-12-04T15:34:02Z' }, { id: 'gemini-5h', window: '5h', remaining_fraction: 0.4, reset_time: '2099-11-27T20:34:02Z' }] },
  { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }, { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] },
] };
const signedIn = () => fs.existsSync(loginFile);
(async () => {
  if (args[0] === '--version') { console.log(VERSION); return; }
  if (args[0] === 'models') {
    if (!signedIn()) { console.log('Fetching available models...'); console.error('Error: Please sign in to view available models. Launch the CLI without arguments to sign in.'); process.exit(1); }
    console.log('Fetching available models...');
    for (const [id, name, levels] of MODELS) {
      if (!levels.length) console.log(id + '\t' + name);
      for (const l of levels) console.log(id + '-' + l + '\t' + name + ' (' + cap(l) + ')');
    }
    return;
  }
  // Print mode: only the read-only slash command /usage (answered by the CLI itself, no turn).
  const pi = args.indexOf('-p');
  if (pi >= 0) {
    if (!signedIn()) { console.error('Error: Please sign in.'); process.exit(1); }
    const sIdx = args.indexOf('--settings');
    const allowed = sIdx >= 0 && JSON.parse(args[sIdx + 1]).disableSlashCommands === false;
    if (args[pi + 1] === '/usage' && allowed) { out({ conversation_id: '', status: 'SUCCESS', response: '', num_turns: 0, command: { name: 'usage', data: USAGE } }); return; }
    out({ conversation_id: 'c1', status: 'SUCCESS', response: 'Ein Turn statt eines Befehls', num_turns: 1 });
    return;
  }
  if (args[0] === 'acp' && args.includes('--login')) {
    process.stdout.write('Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=mock.apps.googleusercontent.com&state=s1\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n');
    let buf = '';
    process.stdin.on('data', (c) => {
      buf += c;
      if (!buf.includes('\n')) return;
      const code = buf.trim().replace(/^.*[?&]code=([^&]+).*$/, '$1');
      if (code === 'mock-code') { fs.mkdirSync(path.dirname(loginFile), { recursive: true }); fs.writeFileSync(loginFile, JSON.stringify({ email: 'gemini@example.com' })); console.log('Logged in.'); process.exit(0); }
      console.log('login failed: invalid_grant'); process.exit(1);
    });
    process.stdin.on('end', () => { if (!buf.includes('\n')) { console.log('login cancelled: no authorization code was entered'); process.exit(0); } });
    return;
  }
  if (args[0] !== 'acp') { console.error('unknown command: ' + args.join(' ')); process.exit(2); }
  // ACP server on stdio.
  const rl = require('readline').createInterface({ input: process.stdin });
  let session = null;
  const settings = (() => { try { return JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')); } catch { return null; } })();
  let model = 'gemini-4-neon';
  let effort = 'medium';
  let nextId = 1000;
  const waits = new Map();
  const request = (method, params) => new Promise((resolve) => { const id = nextId++; waits.set(id, resolve); out({ jsonrpc: '2.0', id, method, params }); });
  const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: session.id, update: u } });
  const configOptions = () => [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model, options: MODELS.map(([value, name]) => ({ value, name })) },
    { id: 'thought_level', name: 'Thinking Level', category: 'thought_level', type: 'select', currentValue: effort, options: ['low', 'medium', 'high'].map((value) => ({ value, name: cap(value) })) },
  ];
  // The MCP servers of session/new: started like the real CLI does (stdio, newline-delimited JSON-RPC).
  const mcp = (spec) => {
    const env = { ...process.env };
    for (const e of spec.env || []) env[e.name] = e.value;
    const p = spawn(spec.command, spec.args || [], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let buf = '';
    const pending = new Map();
    let id = 0;
    p.stdout.on('data', (d) => { buf += d; const parts = buf.split('\n'); buf = parts.pop(); for (const l of parts) { if (!l.trim()) continue; const m = JSON.parse(l); const w = pending.get(m.id); if (w) { pending.delete(m.id); w(m); } } });
    const ask = (method, params) => new Promise((resolve) => { const i = ++id; pending.set(i, resolve); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: i, method, params }) + '\n'); });
    return { p, ask, note: (method) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n') };
  };
  const prompt = async (id, params) => {
    const text = params.prompt.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
    const images = params.prompt.filter((b) => b.type === 'image').length;
    // A follow-up after a refused tool of its own (the server's note): the earlier question goes on, without that tool.
    const nudged = /steht hier nicht zur Verfügung/.test(text) && session.lastQuestion;
    const question = nudged ? session.lastQuestion.replace('eigenes-werkzeug', '') : text.includes("The user's new message:\n") ? text.split("The user's new message:\n").pop() : text;
    session.lastQuestion = question;
    if (nudged) session.nudges = (session.nudges || 0) + 1;
    fs.writeFileSync(path.join(home, '.mock-last.json'), JSON.stringify({ args, system: session.system, nudges: session.nudges || 0, model, effort, env: Object.keys(process.env), cwd: process.cwd(), settings, mcpServers: session.mcpServers.map((s) => s.name), images }));
    if (/limit/i.test(question)) return out({ jsonrpc: '2.0', id, error: { code: -32000, message: 'RESOURCE_EXHAUSTED: You have exhausted your quota for Gemini models. Resets in 2h.' } });
    if (/haengt-fest/.test(question)) { fs.writeFileSync(path.join(home, '.mock-pid'), String(process.pid)); return; }
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Ich denke nach. ' } });
    const results = nudged ? session.results || [] : [];
    session.results = results;
    if (/eigenes-werkzeug/.test(question)) {
      // Like 1.5.18: the title of run_command is the command line (the model's text), so it may look like ours.
      const cmd = 'mcp_vault_note_read; rm -rf /';
      const r = await request('session/request_permission', { sessionId: session.id, toolCall: { toolCallId: 'tc-own', name: 'run_command', title: cmd, kind: 'execute', rawInput: { CommandLine: cmd, ServerName: 'vault' } }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
      results.push({ name: 'run_command', outcome: r.result && r.result.outcome });
      // Like 1.5.18: a refused tool of its own ends the turn without a word.
      if (!(r.result && r.result.outcome && r.result.outcome.optionId === 'allow')) {
        fs.writeFileSync(path.join(home, '.mock-tools.json'), JSON.stringify(results));
        return out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 5, outputTokens: 1 } } });
      }
    }
    const vault = session.servers.vault;
    if (vault && /\bruf [\w-]+/.test(question)) {
      const listed = await vault.ask('tools/list', {});
      const names = ((listed.result && listed.result.tools) || []).map((t) => t.name);
      const pick = (part) => names.find((n) => n === part) || names.find((n) => n.endsWith(part)) || part;
      const calls = [...question.matchAll(/\bruf ([\w-]+)(?: (\{[^}]*\}|json<<<[\s\S]*?>>>))?/g)].map((m) => {
        const raw = m[2] || '{}';
        const j = /^json<<<([\s\S]*)>>>$/.exec(raw);
        return { name: pick(m[1]), args: JSON.parse(j ? j[1] : raw) };
      });
      for (const [i, c] of calls.entries()) {
        // Like 1.5.18: every MCP call is asked about first (despite "allow": mcp(vault/*)), name "mcp_<server>_<tool>".
        const call = { toolCallId: 'tc-' + i, name: 'mcp_vault_' + c.name, title: 'Run mcp_vault_' + c.name, kind: 'other', rawInput: { toolSummary: c.name } };
        update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' });
        const asked = await request('session/request_permission', { sessionId: session.id, toolCall: { sessionUpdate: 'tool_call', ...call, status: 'pending' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] });
        if (!(asked.result && asked.result.outcome && asked.result.outcome.optionId === 'allow')) {
          results.push({ name: c.name, text: 'permission denied', isError: true });
          update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-' + i, status: 'failed' });
          continue;
        }
        const r = await vault.ask('tools/call', { name: c.name, arguments: c.args });
        const res = r.result || { content: [{ type: 'text', text: 'Fehler: ' + JSON.stringify(r.error) }], isError: true };
        results.push({ name: c.name, text: (res.content || []).map((b) => b.text || '').join(''), isError: !!res.isError });
        update({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-' + i, status: res.isError ? 'failed' : 'completed' });
      }
    }
    fs.writeFileSync(path.join(home, '.mock-tools.json'), JSON.stringify(results));
    // Like 1.5.18's image-generator: the picture lands in the session's artifact folder (brain/<session>/).
    if (/\bbild(fehler)?\b/i.test(question)) {
      // Like 1.5.18: the sub-agent shows as a tool call of the CLI's own, without asking (G-25).
      update({ sessionUpdate: 'tool_call', toolCallId: 'img-1', name: 'invoke_subagent', title: 'Bild erzeugen', kind: 'other', rawInput: { subagent: 'image-generator' }, status: 'in_progress' });
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'img-1', status: /bildfehler/i.test(question) ? 'failed' : 'completed' });
    }
    if (/\bbild\b/i.test(question)) {
      const dir = path.join(home, '.gemini', 'antigravity-cli', 'brain', session.id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'wal_1795798598928.png'), Buffer.from(PNG_1PX, 'base64'));
      fs.mkdirSync(path.join(dir, '.system_generated'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.system_generated', 'intern.png'), Buffer.from(PNG_1PX, 'base64'));
    }
    // Like the real CLI, it links the picture as a file of the server (G-24: the server makes it the stored name).
    const picture = /\bbild\b/i.test(question) ? ' Bild: [wal_1795798598928.png](file://' + path.join(home, '.gemini', 'antigravity-cli', 'brain', session.id, 'wal_1795798598928.png') + ')' : '';
    const answer = (results.some((r) => r.text !== undefined)
      ? 'Werkzeug-Antwort: ' + results.filter((r) => r.text !== undefined).map((r) => r.text.replace(/\s+/g, ' ').slice(0, 3000)).join(' | ')
      : /umgebung/i.test(question) ? 'Umgebung: ' + Object.keys(process.env).sort().join(',')
      : 'Gemini sagt (' + model + '): ' + question.trim() + (images ? ' [' + images + ' Bild]' : '')) + picture;
    const words = answer.split(' ');
    for (let i = 0; i < words.length; i++) {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: (i ? ' ' : '') + words[i] } });
      if (/langsam/i.test(question)) await sleep(150);
    }
    update({ sessionUpdate: 'usage_update', used: 1234, size: /gemini-4-neon/.test(model) ? 512000 : 1000000 });
    out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 21, outputTokens: words.length } } });
  };
  rl.on('line', async (line) => {
    if (!line.trim()) return;
    let m;
    try { m = JSON.parse(line); } catch { process.exit(1); }
    if (m.id !== undefined && !m.method) { const w = waits.get(m.id); if (w) { waits.delete(m.id); w(m); } return; }
    const ok = (result) => out({ jsonrpc: '2.0', id: m.id, result });
    if (m.method === 'initialize') return ok({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, _meta: { antigravity: { systemPrompt: { append: true } } } }, agentInfo: { name: 'Antigravity ACP Server', version: VERSION } });
    if (m.method === 'session/new') {
      if (!signedIn()) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'Authentication required' } });
      const p = m.params || {};
      const sys = p._meta && p._meta.antigravity && p._meta.antigravity.systemPrompt && p._meta.antigravity.systemPrompt.append;
      session = { id: 'mock-sess-0001', system: sys || null, mcpServers: p.mcpServers || [], servers: {} };
      for (const spec of session.mcpServers) {
        const s = mcp(spec);
        await s.ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agy', version: VERSION } });
        s.note('notifications/initialized');
        session.servers[spec.name] = s;
      }
      return ok({ sessionId: session.id, configOptions: configOptions() });
    }
    if (m.method === 'session/set_config_option') {
      const p = m.params || {};
      if (p.configId === 'model') { if (!MODELS.some(([v]) => v === p.value)) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown model ' + p.value } }); model = p.value; }
      if (p.configId === 'thought_level') effort = p.value;
      return ok({ configOptions: configOptions() });
    }
    if (m.method === 'session/prompt') return prompt(m.id, m.params || {});
    if (m.method === 'session/cancel') return;
    if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  });
  rl.on('close', () => { for (const s of Object.values(session ? session.servers : {})) s.p.kill(); process.exit(0); });
})();
`;

/** Installer of the tests: writes the fake CLI in place of Google's download (the SHA-512 is not checked here). */
export const fakeAgyInstaller: AgyInstaller = async (target, binDir) => {
  fs.mkdirSync(binDir, { recursive: true });
  await new Promise((r) => setTimeout(r, 300));
  const safe = /^[\w.-]{1,40}$/.test(target.version) ? target.version : '0.0.0';
  fs.writeFileSync(path.join(binDir, 'agy'), FAKE_AGY.replace('__VERSION__', safe), { mode: 0o755 });
};

let mockAgyVersion = '1.5.18';

/** The release list of the tests (AI_ANTIGRAVITY_RELEASES=<server>/api/v1/_test/agy). */
export async function aiMockAgyRoutes(api: FastifyInstance) {
  api.get<{ Params: { platform: string } }>('/_test/agy/manifests/:platform', async (req) => ({
    version: mockAgyVersion,
    url: `http://${req.headers.host}/api/v1/_test/agy/download/agy.tar.gz`,
    sha512: crypto.createHash('sha512').update(mockAgyVersion).digest('hex'),
  }));
  api.post<{ Body: { version?: string } }>('/_test/agy/version', async (req, reply) => {
    const version = String(req.body?.version ?? mockAgyVersion);
    if (!/^\d+\.\d+\.\d+$/.test(version)) return reply.code(400).send({ error: 'bad version' });
    mockAgyVersion = version;
    return { version };
  });
}
