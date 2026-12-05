import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AI_EFFORTS, maskBlockTags, type AiEffort, type AiPlanLimits, type AiPlanWindow, type ClaudeCodeStatus } from '@vault/shared';
import { badRequest, conflict } from '../../errors.js';
import { ProviderError, type ProviderEvent, type ProviderModel, type StreamRequest, type ToolDef } from './providers.js';

/**
 * Claude plan through the real, unmodified Claude Code CLI (Anthropic allows a plan in the official binary,
 * for its owner). The CLI is not part of the image: it is installed from npm into the data volume on request
 * and updated the same way. Every connection has its own config folder (CLAUDE_CONFIG_DIR) with the login;
 * the server never reads the credentials, it only hands the sign-in code from the browser to `claude auth login`.
 */

export const CLAUDE_CODE_PACKAGE = '@anthropic-ai/claude-code';

/**
 * Model aliases of Claude Code: the CLI resolves them on every run to the version Anthropic recommends for the
 * provider (on a plan: the newest of each family, e.g. `opus` → claude-opus-5-5), so they move on with updates. A full
 * id (`claude-opus-5-5`, `claude-opus-4-6`) stays that model until it is retired.
 */
export const CLAUDE_CODE_MODELS: ProviderModel[] = [
  { id: 'opus', name: 'Claude Opus', vision: true, thinking: true, known: true },
  { id: 'sonnet', name: 'Claude Sonnet', vision: true, thinking: true, known: true },
  { id: 'haiku', name: 'Claude Haiku', vision: true, thinking: true, known: true },
  { id: 'fable', name: 'Claude Fable', vision: true, thinking: true, known: true },
];

/**
 * A model id an admin may add by hand to a Claude Code connection (handed to `--model`): an alias or a full id, with
 * an optional "[1m]" (1M window); never anything that could read as an option of the CLI.
 */
export const CLAUDE_MODEL_ID = /^[a-z][a-z0-9.-]{0,79}(\[1m\])?$/i;

/**
 * Concrete models Claude Code 2.1.295 knows. Only used when the CLI cannot be asked for the models of the
 * account (not signed in, or the request failed); the plan may not offer all of them.
 */
export const CLAUDE_KNOWN_MODELS = [
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-opus-4-8',
  'claude-opus-4-7',
  'claude-opus-4-6',
  'claude-opus-4-5',
  'claude-opus-4-1',
  'claude-sonnet-5-5',
  'claude-sonnet-5',
  'claude-sonnet-4-6',
  'claude-sonnet-4-5',
  'claude-haiku-5-5',
  'claude-haiku-4-5',
  'claude-fable-5-1',
  'claude-fable-5',
];

/** "claude-opus-4-8" → "Claude Opus 4.8" (a date suffix is dropped; "[1m]" → "1M"). The plan shows as a symbol (2.35). */
export function claudeModelName(id: string): string {
  const big = /\[1m\]$/i.test(id);
  const base = id.replace(/\[1m\]$/i, '');
  const alias = CLAUDE_CODE_MODELS.find((a) => a.id === base);
  if (alias) return big ? `${alias.name} 1M` : alias.name;
  const m = /^claude-([a-z]+)-(\d+(?:-\d{1,2})?)(?:-\d{8})?$/.exec(base);
  if (!m) return id;
  return `Claude ${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2].replace('-', '.')}${big ? ' 1M' : ''}`;
}

/** The fallback list: the aliases and the known concrete models. */
export function fallbackModels(): ProviderModel[] {
  return [...CLAUDE_CODE_MODELS, ...CLAUDE_KNOWN_MODELS.map((id) => ({ id, name: claudeModelName(id), vision: true, thinking: true, known: true }))];
}

/** A model of the account as `list_models` reports it. */
interface CliModel {
  value?: unknown;
  resolvedModel?: unknown;
  displayName?: unknown;
  supportsEffort?: unknown;
  supportedEffortLevels?: unknown;
  supportsAdaptiveThinking?: unknown;
  disabled?: unknown;
}

/**
 * The models of `list_models` as models of the connection: every selectable entry (without "default"), aliases
 * plus the concrete model they currently stand for, each once. Levels outside ours are left out (xhigh counts since 2.35).
 */
export function modelsFromCli(list: CliModel[]): ProviderModel[] {
  const out = new Map<string, ProviderModel>();
  const alias = new Set(CLAUDE_CODE_MODELS.map((m) => m.id));
  for (const m of list) {
    if (typeof m.value !== 'string' || !m.value || m.value === 'default' || m.disabled === true) continue;
    const levels = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e): e is AiEffort => (AI_EFFORTS as readonly string[]).includes(e)) : [];
    const thinking = m.supportsEffort === true || m.supportsAdaptiveThinking === true || levels.length > 0;
    const efforts = thinking ? (levels.length ? levels : undefined) : [];
    const shown = typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : '';
    const name = alias.has(m.value)
      ? CLAUDE_CODE_MODELS.find((a) => a.id === m.value)!.name
      : /^claude-/.test(m.value) || !shown
        ? claudeModelName(m.value)
        : /^claude/i.test(shown) ? shown : `Claude ${shown}`;
    if (!out.has(m.value)) out.set(m.value, { id: m.value, name, vision: true, thinking, known: true, efforts });
    const resolved = typeof m.resolvedModel === 'string' ? m.resolvedModel : '';
    if (resolved && resolved !== m.value && /^claude-[a-z0-9-]+$/.test(resolved) && !out.has(resolved)) {
      out.set(resolved, { id: resolved, name: claudeModelName(resolved), vision: true, thinking, known: true, efforts });
    }
  }
  return [...out.values()];
}

/** Error codes of Claude Code connections (kept apart from the ChatGPT ones). */
export const CLAUDE_REAUTH = 'claude_reauth';
export const CLAUDE_LIMIT = 'claude_limit';

/** Installs a version into the npm prefix (tests replace it by a fake CLI). */
export type ClaudeInstaller = (prefix: string, version: string, registry: string, env: NodeJS.ProcessEnv) => Promise<void>;

export interface ClaudeAuth {
  loggedIn: boolean;
  email: string;
  plan: string;
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
/** Sign-in page printed by `claude auth login`: only Anthropic's own hosts are passed on to the admin. */
const LOGIN_URL = /https:\/\/(?:[a-z0-9-]+\.)*(?:claude\.com|claude\.ai|anthropic\.com)\/\S*oauth\/authorize\?\S+/;
const MAX_PARALLEL = 2;
/** Instruction files and folders of the user level; the server never creates them, so they are removed before a run. */
const USER_INSTRUCTIONS = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'commands', 'skills', 'agents', 'output-styles'];
const HARDENING_FLAGS = ['--safe-mode', '--restricted', '--system-prompt-file'];
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
/** One argv entry may hold at most 128 KiB on Linux (MAX_ARG_STRLEN); stay well below it. */
const MAX_SYSTEM_BYTES = 100_000;
/** First version with the (hidden) option `--thinking-display`; before it an unknown option would end the run. */
const THINKING_DISPLAY_SINCE = '2.1.300';
/** Pictures of earlier turns that go along with a question (the API takes 100 per request). */
const MAX_EARLIER_IMAGES = 20;
/**
 * How long the CLI waits for one of our tools (2.16.0): the server enforces its own limits (approval, tool timeout,
 * stop), so this is only a backstop that has to be longer than all of them.
 */
const TOOL_WAIT_MS = 24 * 3600_000;

/** Cuts a string to at most `max` UTF-8 bytes without splitting a character. */
export function truncateBytes(text: string, max: number): string {
  if (Buffer.byteLength(text) <= max) return text;
  let cut = Buffer.from(text).subarray(0, max).toString('utf8');
  if (cut.endsWith('\uFFFD')) cut = cut.slice(0, -1);
  return cut;
}

/**
 * Claude Code puts the signed-in account's e-mail address into the model's context ("userEmail", read from
 * `oauthAccount.emailAddress` in `.claude.json` of its config folder) – next to the system prompt, so
 * `--system-prompt-file` does not remove it. The server keeps the address from the sign-in itself (oauth_json),
 * so it is taken out of the CLI's file before every run. Credentials live elsewhere and stay untouched.
 */
export function hideAccountEmail(home: string) {
  const file = path.join(home, '.claude.json');
  try {
    const config = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>;
    const account = config?.oauthAccount;
    if (!account || typeof account !== 'object' || !('emailAddress' in account)) return;
    delete account.emailAddress;
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch {
    // no config yet or not readable: nothing to hide
  }
}

const tail = (text: string, lines = 3) => text.replace(ANSI, '').trim().split('\n').filter(Boolean).slice(-lines).join(' · ').slice(0, 400);

/** Newer than: compares dotted version numbers ("2.1.295" > "2.1.29"). */
export function newerVersion(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  }
  return false;
}

/** npm install into the prefix, with its own cache folder (removed afterwards, it would double the size). */
const npmInstaller: ClaudeInstaller = async (prefix, version, registry, env) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-claude-npm-'));
  try {
    await run('npm', ['install', '--prefix', prefix, '--no-audit', '--no-fund', '--omit=dev', '--no-save', '--cache', cache, '--registry', registry, `${CLAUDE_CODE_PACKAGE}@${version}`], { env, timeoutMs: 10 * 60_000 });
  } finally {
    // Async: the npm cache holds thousands of files; a sync rm stalled the event loop (and the health check) for long.
    await fs.promises.rm(cache, { recursive: true, force: true }).catch(() => {});
  }
};

/** Runs a command and returns stdout; throws with the last lines of the output on failure. */
function run(cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: opts.env, cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs);
    p.stdout.on('data', (d: Buffer) => (out = (out + d.toString()).slice(-200_000)));
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-20_000)));
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(tail(err || out) || `Exit ${code}`));
    });
  });
}

/** Point in time from seconds, milliseconds or an ISO string. */
function isoTime(v: unknown): string | null {
  const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Status from the share alone (for windows the CLI reports without one). */
const statusOf = (pct: number | null) => (pct === null ? 'allowed' : pct >= 100 ? 'rejected' : 'allowed');

/**
 * A window of `rate_limit_info`: utilization is a fraction there ("usually 0-1", above 1 when over the limit),
 * resetsAt in unix seconds.
 */
function eventWindow(w: Record<string, unknown>, status?: unknown): AiPlanWindow {
  const pct = typeof w.utilization === 'number' ? Math.round(w.utilization * 1000) / 10 : null;
  return { utilization: pct, resetsAt: isoTime(w.resetsAt), status: typeof status === 'string' ? status : statusOf(pct) };
}

/** Weekly windows of single model families, shown below the two main ones. */
const EXTRA_WINDOWS: Record<string, string> = { seven_day_opus: 'Woche (Opus)', seven_day_sonnet: 'Woche (Sonnet)' };

function withExtra(list: AiPlanLimits['extra'], label: string, window: AiPlanWindow): NonNullable<AiPlanLimits['extra']> {
  return [...(list ?? []).filter((e) => e.label !== label), { label, window }];
}

/**
 * Merges a `rate_limit_info` of Claude Code into the known limits. Every event carries both main windows in
 * `unifiedWindows` (share and reset); the fields at the top only describe the window that limits right now
 * (its status, and its share only near the limit).
 */
export function mergeLimits(prev: AiPlanLimits | null, info: Record<string, unknown>, at = new Date()): AiPlanLimits | null {
  const next: AiPlanLimits = { fiveHour: prev?.fiveHour ?? null, sevenDay: prev?.sevenDay ?? null, extra: prev?.extra, updatedAt: at.toISOString() };
  let changed = false;
  const type = typeof info.rateLimitType === 'string' ? info.rateLimitType : '';
  const unified = info.unifiedWindows && typeof info.unifiedWindows === 'object' ? (info.unifiedWindows as Record<string, unknown>) : {};
  for (const [key, field] of [['five_hour', 'fiveHour'], ['seven_day', 'sevenDay']] as const) {
    const w = unified[key];
    if (w && typeof w === 'object') {
      next[field] = eventWindow(w as Record<string, unknown>, type === key ? info.status : undefined);
      changed = true;
    } else if (type === key) {
      // Only the top fields: keep a known share when this event has none.
      const win = eventWindow(info, info.status);
      next[field] = { ...win, utilization: win.utilization ?? (prev?.[field]?.resetsAt === win.resetsAt ? (prev?.[field]?.utilization ?? null) : null) };
      changed = true;
    }
  }
  if (EXTRA_WINDOWS[type]) {
    next.extra = withExtra(next.extra, EXTRA_WINDOWS[type], eventWindow(info, info.status));
    changed = true;
  }
  return changed ? next : prev;
}

/**
 * The answer of the `get_usage` control request (claude.ai's usage page): shares in percent (0…100) and ISO
 * reset times, every window of the plan. Null when the plan reports none.
 */
export function limitsFromUsage(usage: Record<string, unknown>, at = new Date()): AiPlanLimits | null {
  const rl = usage.rate_limits && typeof usage.rate_limits === 'object' ? (usage.rate_limits as Record<string, unknown>) : null;
  if (!rl) return null;
  const win = (w: unknown): AiPlanWindow | null => {
    if (!w || typeof w !== 'object') return null;
    const o = w as Record<string, unknown>;
    const pct = typeof o.utilization === 'number' ? Math.round(o.utilization * 10) / 10 : null;
    return { utilization: pct, resetsAt: isoTime(o.resets_at ?? o.resetsAt), status: statusOf(pct) };
  };
  let extra: NonNullable<AiPlanLimits['extra']> = [];
  for (const [key, label] of Object.entries(EXTRA_WINDOWS)) {
    const w = win(rl[key]);
    if (w) extra = withExtra(extra, label, w);
  }
  for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) {
    const w = win(m);
    const name = m && typeof m === 'object' && typeof (m as Record<string, unknown>).display_name === 'string' ? String((m as Record<string, unknown>).display_name) : '';
    if (w && name) extra = withExtra(extra, `Woche (${name})`, w);
  }
  return { fiveHour: win(rl.five_hour), sevenDay: win(rl.seven_day), ...(extra.length ? { extra } : {}), updatedAt: at.toISOString() };
}

/** The conversation as one prompt: Claude Code takes one user turn, earlier turns go in as text. */
/**
 * An earlier turn's text inside `<conversation>` (2.24, K1-03): it cannot close the block, and a line that looks like a
 * role mark ("User:", "The user's new message:") is quoted, so earlier content cannot fake a turn or a new message.
 */
const CONVERSATION_TAG = /^\/?conversation(?![\p{L}\p{N}_])/iu;
export function transcriptText(text: string): string {
  return maskBlockTags(text, CONVERSATION_TAG).replace(/^(?=[ \t]*(?:user|assistant|human|system|the user's new message)[ \t]*:)/gim, '› ');
}

export function transcriptPrompt(req: StreamRequest): string {
  const msgs = req.messages;
  const last = msgs[msgs.length - 1];
  const earlier = msgs.slice(0, -1);
  if (!earlier.length) return last?.text ?? '';
  const lines = earlier.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${transcriptText(m.text)}`);
  return `Earlier turns of this conversation:\n<conversation>\n${lines.join('\n\n')}\n</conversation>\n\nThe user's new message:\n${last?.text ?? ''}`;
}

/** Images of the conversation for the one user turn: the new question's own, before them those of earlier ones. */
export function transcriptContent(req: StreamRequest): unknown[] {
  const image = (img: { mime: string; base64: string }) => ({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.base64 } });
  const content: unknown[] = [{ type: 'text', text: transcriptPrompt(req) }];
  const earlier = req.messages.slice(0, -1).filter((m) => m.images.length);
  const shown = earlier.reduce((n, m) => n + m.images.length, 0);
  // Pictures of earlier turns too (2.16.0; before only the new question's), the newest within the limit.
  let room = MAX_EARLIER_IMAGES;
  const keep = new Map<number, number>();
  for (let i = earlier.length - 1; i >= 0 && room > 0; i--) {
    const n = Math.min(room, earlier[i].images.length);
    keep.set(i, n);
    room -= n;
  }
  if (shown) {
    earlier.forEach((m, i) => {
      const n = keep.get(i) ?? 0;
      if (!n) return;
      content.push({ type: 'text', text: `Bild(er) zu einer früheren Nachricht (${m.role === 'user' ? 'User' : 'Assistant'}: „${m.text.slice(0, 80).replace(/\s+/g, ' ')}“):` });
      for (const img of m.images.slice(-n)) content.push(image(img));
    });
    content.push({ type: 'text', text: 'Bilder der neuen Nachricht folgen (falls vorhanden).' });
  }
  for (const img of req.messages[req.messages.length - 1]?.images ?? []) content.push(image(img));
  return content;
}

/** Name of the one MCP server Claude Code gets (2.16.0): in this process, over the control protocol – our tools. */
export const BRIDGE = 'vault';
const BRIDGE_PREFIX = `mcp__${BRIDGE}__`;
/** Claude's tool names have at most 64 characters, the prefix included. */
const TOOL_NAME_MAX = 64;

/** Our tools as the bridge lists them: names short enough with the prefix, and the way back to ours. */
export function bridgeTools(tools: ToolDef[]): { list: { name: string; description: string; inputSchema: Record<string, unknown> }[]; names: Map<string, string> } {
  const room = TOOL_NAME_MAX - BRIDGE_PREFIX.length;
  const names = new Map<string, string>();
  const list = tools.map((t) => {
    let name = t.name;
    if (name.length > room || names.has(name)) name = `${t.name.slice(0, room - 7)}_${crypto.createHash('sha256').update(t.name).digest('hex').slice(0, 6)}`;
    names.set(name, t.name);
    return { name, description: t.description, inputSchema: t.parameters };
  });
  return { list, names };
}

/** Answer of the bridge to a JSON-RPC message of the CLI, except `tools/call` (null: the caller runs the tool). */
export function bridgeAnswer(message: Record<string, any>, list: ReturnType<typeof bridgeTools>['list']): Record<string, unknown> | null {
  const id = message.id ?? null;
  if (message.method === 'tools/call') return null;
  if (message.method === 'initialize') {
    const version = typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : '2025-06-18';
    return { jsonrpc: '2.0', id, result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'vault-server', version: '1' } } };
  }
  if (message.method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: list } };
  if (message.method === 'ping' || String(message.method ?? '').startsWith('notifications/')) return { jsonrpc: '2.0', id, result: {} };
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Unbekannte Methode ${String(message.method)}` } };
}

/**
 * The context window the CLI reports in `modelUsage` of a result (2.1.309 has `contextWindow` in its result schema): of
 * the model asked for, else of the one that wrote the most (a run can use a helper model). Null when none is usable.
 */
export function reportedContextWindow(modelUsage: unknown, model: string): number | null {
  if (!modelUsage || typeof modelUsage !== 'object') return null;
  const valid = (u: { contextWindow?: unknown }) => typeof u?.contextWindow === 'number' && Number.isInteger(u.contextWindow) && u.contextWindow > 0;
  const all = Object.entries(modelUsage as Record<string, { contextWindow?: unknown; outputTokens?: unknown }>).filter(([, u]) => valid(u));
  if (!all.length) return null;
  const hit = all.find(([id]) => id === model) ?? all.reduce((a, b) => (Number(b[1].outputTokens) > Number(a[1].outputTokens) ? b : a));
  return hit[1].contextWindow as number;
}

/** German text for a failed answer, from the CLI's message. */
function errorFor(text: string): ProviderError {
  const t = text.replace(ANSI, '').trim();
  if (/not logged in|please run \/login|\/login|invalid api key|oauth token|authentication|unauthori[sz]ed|credentials/i.test(t)) {
    return new ProviderError('Claude Code ist nicht angemeldet. Ein Admin muss das Claude-Abo unter Administration → Ask AI neu anmelden.', 401, CLAUDE_REAUTH);
  }
  if (/usage limit|limit reached|hit your limit|rate limit|resets? (at|in)|out of (extra )?usage/i.test(t)) {
    return new ProviderError(`Das Nutzungslimit des Claude-Abos ist erreicht${t ? ` (${t.slice(0, 160)})` : ''}.`, 429, CLAUDE_LIMIT);
  }
  return new ProviderError(t ? `Claude Code: ${t.slice(0, 300)}` : 'Claude Code hat nicht geantwortet.', 502);
}

export class ClaudeCode {
  /** Last reported context windows (connection and model), see `reportedWindow`. */
  private readonly windows = new Map<string, number>();
  readonly dir: string;
  private prefix: string;
  private installer: ClaudeInstaller;
  private installing: Promise<void> | null = null;
  private lastError: string | null = null;
  private version: string | null | undefined;
  private latest: { version: string | null; at: number } | null = null;
  /** 2.32 (E): a Claude plan's sign-in expired (`email` as it was). */
  authLost: ((connectionId: string, email: string) => void) | null = null;
  /** 2.32 (E): a newer Claude Code than the installed one is out. */
  newVersion: ((latest: string, installed: string) => void) | null = null;
  private logins = new Map<string, { proc: ChildProcessWithoutNullStreams; output: string; timer: NodeJS.Timeout }>();
  private procs = new Set<ChildProcessWithoutNullStreams>();
  private auth = new Map<string, { at: number; value: ClaudeAuth }>();
  private slots = new Map<string, { active: number; queue: (() => void)[] }>();
  /** Hardening options the installed CLI knows (from its --help), per version. */
  private hardening: { version: string; flags: Set<string> } | null = null;
  private hardeningPending: Promise<Set<string>> | null = null;

  constructor(
    dataDir: string,
    private registry = 'https://registry.npmjs.org',
    installer?: ClaudeInstaller,
    /** Test mode: a connection may be shared with everyone (AI_CLAUDE_SHARE_ALL). */
    readonly shareAll = false,
  ) {
    this.dir = path.join(dataDir, 'claude-code');
    this.prefix = path.join(this.dir, 'npm');
    this.installer = installer ?? npmInstaller;
  }

  get bin(): string {
    return path.join(this.prefix, 'node_modules', '.bin', 'claude');
  }

  private accountDir(connectionId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(connectionId)) throw badRequest('Ungültige Verbindung');
    return path.join(this.dir, 'accounts', connectionId);
  }

  /**
   * Environment of the CLI: only what it needs. Nothing of the server's own environment (admin password,
   * secret key …) reaches it; its home and config live in the connection's folder.
   */
  env(connectionId?: string): NodeJS.ProcessEnv {
    const home = connectionId ? this.accountDir(connectionId) : this.dir;
    return {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      LANG: process.env.LANG ?? 'C.UTF-8',
      HOME: home,
      ...(connectionId ? { CLAUDE_CONFIG_DIR: home, TMPDIR: path.join(home, 'tmp') } : {}),
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      // No browser in the container: the sign-in address goes to the admin page instead.
      BROWSER: 'true',
    };
  }

  /* ---------------- install & update ---------------- */

  private async installedVersion(): Promise<string | null> {
    if (this.version !== undefined) return this.version;
    if (!fs.existsSync(this.bin)) return (this.version = null);
    try {
      const out = await run(this.bin, ['--version'], { env: this.env(), timeoutMs: 20_000 });
      this.version = /(\d+\.\d+\.\d+[\w.-]*)/.exec(out)?.[1] ?? null;
    } catch {
      this.version = null;
    }
    return this.version;
  }

  private async latestVersion(force: boolean): Promise<string | null> {
    if (!force && this.latest && Date.now() - this.latest.at < 6 * 60 * 60_000) return this.latest.version;
    let version: string | null = null;
    try {
      const pkg = CLAUDE_CODE_PACKAGE.replace('/', '%2F');
      const res = await fetch(`${this.registry.replace(/\/+$/, '')}/${pkg}/latest`, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
      if (res.ok) version = ((await res.json()) as { version?: string }).version ?? null;
      // Goes into `npm install pkg@<version>`: only a plain version, never a tag, URL, path or alias.
      if (version !== null && !VERSION_RE.test(String(version))) version = null;
    } catch {
      version = null;
    }
    this.latest = { version, at: Date.now() };
    // 2.32 (E): a newer version than the installed one – the admin hint (once per version).
    if (version && this.newVersion) {
      const installed = await this.installedVersion().catch(() => null);
      if (installed && newerVersion(version, installed)) {
        try {
          this.newVersion(version, installed);
        } catch {
          // a notice must not change the check
        }
      }
    }
    return version;
  }

  async status(check = false): Promise<ClaudeCodeStatus> {
    const [installed, latest] = await Promise.all([this.installedVersion(), this.latestVersion(check)]);
    return {
      installed,
      latest,
      updateAvailable: !!installed && !!latest && newerVersion(latest, installed),
      installing: !!this.installing,
      error: this.lastError,
      checkedAt: this.latest ? new Date(this.latest.at).toISOString() : null,
      shareAllAllowed: this.shareAll,
    };
  }

  /** Installs or updates to the newest version in the background; resolves with the version that is installed. */
  install(): { version: Promise<string> } {
    if (!this.installing) {
      this.lastError = null;
      this.installing = (async () => {
        const target = (await this.latestVersion(true)) ?? 'latest';
        fs.mkdirSync(this.prefix, { recursive: true });
        await this.installer(this.prefix, target, this.registry, this.env());
        this.version = undefined;
        if (!(await this.installedVersion())) throw new Error('Claude Code wurde installiert, startet aber nicht.');
      })()
        .catch((e: Error) => {
          this.lastError = e.message || 'Installation fehlgeschlagen';
          throw e;
        })
        .finally(() => {
          this.installing = null;
        });
      this.installing.catch(() => {});
    }
    const p = this.installing;
    return { version: p.then(async () => (await this.installedVersion()) ?? '') };
  }

  private async requireInstalled() {
    if (!(await this.installedVersion())) throw badRequest('Claude Code ist nicht installiert. Bitte zuerst unter Administration → Ask AI installieren.');
  }

  /* ---------------- sign-in ---------------- */

  /** Starts `claude auth login` and returns the address of Anthropic's sign-in page. */
  async loginStart(connectionId: string): Promise<string> {
    await this.requireInstalled();
    this.cancelLogin(connectionId);
    const home = this.accountDir(connectionId);
    fs.mkdirSync(path.join(home, 'work'), { recursive: true });
    const proc = spawn(this.bin, ['auth', 'login', '--claudeai'], { cwd: path.join(home, 'work'), env: this.env(connectionId), stdio: ['pipe', 'pipe', 'pipe'] });
    const entry = { proc, output: '', timer: setTimeout(() => this.cancelLogin(connectionId), 10 * 60_000) };
    this.logins.set(connectionId, entry);
    return new Promise((resolve, reject) => {
      const fail = (msg: string) => {
        this.cancelLogin(connectionId);
        reject(badRequest(msg));
      };
      const timeout = setTimeout(() => fail('Claude Code hat keine Anmeldeadresse geliefert.'), 20_000);
      const onData = (d: Buffer) => {
        entry.output = (entry.output + d.toString()).slice(-20_000);
        const url = LOGIN_URL.exec(entry.output.replace(ANSI, ''))?.[0];
        if (url) {
          clearTimeout(timeout);
          resolve(url);
        }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.on('error', (e) => {
        clearTimeout(timeout);
        fail(`Claude Code ließ sich nicht starten: ${e.message}`);
      });
      proc.on('close', () => {
        clearTimeout(timeout);
        if (this.logins.get(connectionId) === entry) this.logins.delete(connectionId);
        clearTimeout(entry.timer);
        reject(badRequest(`Die Anmeldung wurde beendet: ${tail(entry.output) || 'ohne Meldung'}`));
      });
    });
  }

  /** Hands the code from Anthropic's page to the waiting `claude auth login` (the code is not kept). */
  async loginComplete(connectionId: string, code: string): Promise<ClaudeAuth> {
    const entry = this.logins.get(connectionId);
    if (!entry) throw badRequest('Die Anmeldung ist abgelaufen. Bitte „Anmeldeseite öffnen“ erneut wählen.');
    // One line only: the code must not smuggle further input into the waiting CLI.
    if (/\s/.test(code.trim())) throw badRequest('Ungültiger Code');
    const before = entry.output.length;
    // Listener and timer go with the answer (X-23): a waiting login would otherwise keep both for 30 s or longer.
    let timer: NodeJS.Timeout | undefined;
    let onClose: ((c: number | null) => void) | undefined;
    const exited = new Promise<number | null>((resolve) => {
      onClose = (c) => resolve(c);
      entry.proc.once('close', onClose);
      timer = setTimeout(() => resolve(null), 30_000);
    });
    entry.proc.stdin.write(`${code.trim()}\n`);
    const exit = await exited;
    clearTimeout(timer);
    if (onClose) entry.proc.off('close', onClose);
    const said = tail(entry.output.slice(before).split(code.trim()).join('…'));
    this.cancelLogin(connectionId);
    const auth = await this.authStatus(connectionId, true);
    if (!auth.loggedIn) throw badRequest(`Die Anmeldung hat nicht geklappt${said ? `: ${said}` : exit !== 0 && exit !== null ? ` (Exit ${exit})` : ''}.`);
    return auth;
  }

  cancelLogin(connectionId: string) {
    const entry = this.logins.get(connectionId);
    if (!entry) return;
    this.logins.delete(connectionId);
    clearTimeout(entry.timer);
    entry.proc.kill('SIGTERM');
  }

  async logout(connectionId: string) {
    this.cancelLogin(connectionId);
    this.auth.delete(connectionId);
    if (await this.installedVersion()) {
      try {
        await run(this.bin, ['auth', 'logout'], { env: this.env(connectionId), cwd: this.accountDir(connectionId), timeoutMs: 20_000 });
      } catch {
        // the folder goes anyway
      }
    }
    fs.rmSync(this.accountDir(connectionId), { recursive: true, force: true });
  }

  /** Removes everything of a deleted connection. */
  async remove(connectionId: string) {
    await this.logout(connectionId);
  }

  /** `claude auth status --json` (cached for a minute). */
  async authStatus(connectionId: string, fresh = false): Promise<ClaudeAuth> {
    const cached = this.auth.get(connectionId);
    if (!fresh && cached && Date.now() - cached.at < 60_000) return cached.value;
    let value: ClaudeAuth = { loggedIn: false, email: '', plan: '' };
    const home = this.accountDir(connectionId);
    if ((await this.installedVersion()) && fs.existsSync(home)) {
      try {
        const out = await run(this.bin, ['auth', 'status', '--json'], { env: this.env(connectionId), cwd: home, timeoutMs: 20_000 }).catch((e: Error) => {
          // Exit code 1 means "not logged in"; the JSON is printed all the same.
          return /\{[\s\S]*\}/.exec(e.message)?.[0] ?? '{}';
        });
        const j = JSON.parse(/\{[\s\S]*\}/.exec(out)?.[0] ?? '{}') as Record<string, any>;
        value = {
          loggedIn: j.loggedIn === true,
          email: String(j.email ?? j.emailAddress ?? j.account?.email ?? j.account?.emailAddress ?? ''),
          plan: String(j.subscriptionType ?? j.plan ?? j.account?.subscriptionType ?? ''),
        };
      } catch {
        // not logged in
      }
    }
    // 2.32 (E): signed in before, not any more – the admins hear of it (once a day, see the notice's dedupe).
    if (cached?.value.loggedIn && !value.loggedIn) {
      try {
        this.authLost?.(connectionId, cached.value.email);
      } catch {
        // a notice must not change the status
      }
    }
    this.auth.set(connectionId, { at: Date.now(), value });
    return value;
  }

  /* ---------------- answers ---------------- */

  /**
   * Defence in depth on top of `--tools ""` and empty setting sources: newer Claude Code versions can switch off
   * all customizations (CLAUDE.md, skills, hooks, MCP, custom commands: --safe-mode) and confine themselves
   * (no code-running tools, file tools only in the working directory: --restricted). Used when the installed
   * version lists them; older versions would stop at an unknown option.
   */
  private hardeningFlags(): Promise<Set<string>> {
    // Concurrent runs share one --help call.
    this.hardeningPending ??= this.detectHardening().finally(() => (this.hardeningPending = null));
    return this.hardeningPending;
  }

  private async detectHardening(): Promise<Set<string>> {
    const version = await this.installedVersion();
    if (!version) return new Set();
    if (this.hardening?.version === version) return this.hardening.flags;
    let help: string;
    try {
      help = await run(this.bin, ['--help'], { env: this.env(), timeoutMs: 20_000 });
    } catch (e) {
      // Not cached: one slow or failed --help must not switch the hardening off until the next restart.
      console.warn(`Claude Code: --help fehlgeschlagen, Schutzoptionen für diesen Lauf nicht erkannt (${(e as Error).message})`);
      return new Set();
    }
    // "--system-prompt-file" is only mentioned as "--system-prompt[-file]" in the help of 2.1.296.
    const listed = help.replace(/--system-prompt\[-file\]/g, '--system-prompt-file');
    const flags = new Set(HARDENING_FLAGS.filter((f) => new RegExp(`(^|\\s)${f}(\\s|,|$)`, 'm').test(listed)));
    // Hidden in the help: known from the version on (2.16.0, found in the live test of 2.1.300).
    if (!newerVersion(THINKING_DISPLAY_SINCE, version)) flags.add('--thinking-display');
    this.hardening = { version, flags };
    return flags;
  }

  /**
   * Working directory of one run: fresh, empty and outside the data volume. Claude Code looks for project
   * instructions in the working directory and its parents – here those are only the system temp folder and /.
   * User-level instruction files in the account folder are removed first (independent of the CLI's own flags).
   */
  private prepareRun(home: string): string {
    for (const name of USER_INSTRUCTIONS) fs.rmSync(path.join(home, name), { recursive: true, force: true });
    hideAccountEmail(home);
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-claude-'));
  }

  /** Arguments shared by answers and control sessions: no tools, no sessions, no local configuration. */
  private async baseArgs(known?: Set<string>): Promise<string[]> {
    const flags = known ?? (await this.hardeningFlags());
    return [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--tools', '', '--no-session-persistence', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands',
      ...(flags.has('--safe-mode') ? ['--safe-mode'] : []),
      ...(flags.has('--restricted') ? ['--restricted'] : []),
    ];
  }

  /** A run slot of the connection; waiting ends early (without a slot: `null`) when the run is stopped. */
  private async slot(connectionId: string, signal?: AbortSignal): Promise<(() => void) | null> {
    let s = this.slots.get(connectionId);
    if (!s) this.slots.set(connectionId, (s = { active: 0, queue: [] }));
    const st = s;
    if (signal?.aborted) return null;
    if (st.active >= MAX_PARALLEL) {
      const got = await new Promise<boolean>((resolve) => {
        const take = () => {
          signal?.removeEventListener('abort', leave);
          resolve(true);
        };
        const leave = () => {
          const i = st.queue.indexOf(take);
          if (i >= 0) st.queue.splice(i, 1);
          resolve(false);
        };
        st.queue.push(take);
        signal?.addEventListener('abort', leave, { once: true });
      });
      if (!got) return null;
    }
    st.active++;
    return () => {
      st.active--;
      st.queue.shift()?.();
    };
  }

  /**
   * Asks the CLI through control requests on stdin (stream-json, as the Agent SDK does), without a question
   * and without spending any of the plan: first `initialize`, then the given requests one after the other.
   * Returns the answers by subtype; throws when the CLI does not answer in time or reports an error.
   * Nonessential traffic stays allowed here (the usage page counts as such), telemetry and error reports not.
   */
  async control(connectionId: string, subtypes: string[], timeoutMs = 20_000): Promise<Record<string, Record<string, unknown>>> {
    if (!(await this.installedVersion())) throw new ProviderError('Claude Code ist nicht installiert.', 503, CLAUDE_REAUTH);
    const home = this.accountDir(connectionId);
    const args = await this.baseArgs();
    fs.mkdirSync(path.join(home, 'tmp'), { recursive: true });
    const { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: _, ...base } = this.env(connectionId);
    const env = { ...base, DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1' };
    const work = this.prepareRun(home);
    let proc: ChildProcessWithoutNullStreams;
    try {
      proc = spawn(this.bin, args, { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      fs.rmSync(work, { recursive: true, force: true });
      throw e;
    }
    this.procs.add(proc);
    const queue = ['initialize', ...subtypes];
    const answers: Record<string, Record<string, unknown>> = {};
    let stderr = '';
    try {
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new ProviderError('Claude Code hat nicht rechtzeitig geantwortet.', 504)), timeoutMs);
        const finish = (e?: Error) => {
          clearTimeout(timer);
          if (e) reject(e);
          else resolve(answers);
        };
        const ask = () => {
          const subtype = queue[0];
          if (!subtype) return finish();
          proc.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: `vault-${subtype}`, request: subtype === 'get_usage' ? { subtype, skip_behaviors: true } : { subtype } })}\n`);
        };
        let buf = '';
        proc.stdout.on('data', (d: Buffer) => {
          buf += d.toString();
          const parts = buf.split('\n');
          buf = parts.pop() ?? '';
          for (const line of parts) {
            let msg: Record<string, any>;
            try {
              msg = JSON.parse(line);
            } catch {
              continue;
            }
            const res = msg.type === 'control_response' ? msg.response : null;
            if (!res || res.request_id !== `vault-${queue[0]}`) continue;
            if (res.subtype === 'error') return finish(errorFor(String(res.error ?? 'Fehler')));
            answers[queue.shift()!] = (res.response ?? {}) as Record<string, unknown>;
            ask();
          }
        });
        proc.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-5000)));
        proc.stdin.on('error', () => {});
        proc.on('error', (e) => finish(e));
        proc.on('close', () => finish(queue.length ? errorFor(tail(stderr) || 'Claude Code hat die Anfrage beendet.') : undefined));
        ask();
      });
    } finally {
      proc.stdin.end();
      if (proc.exitCode === null) proc.kill('SIGTERM');
      this.procs.delete(proc);
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /** The models the account can choose (`list_models`, else the list sent with `initialize`). */
  async models(connectionId: string): Promise<ProviderModel[]> {
    const a = await this.control(connectionId, ['list_models']);
    const list = (a.list_models?.models ?? a.initialize?.models) as CliModel[] | undefined;
    const models = Array.isArray(list) ? modelsFromCli(list) : [];
    if (!models.length) throw new ProviderError('Claude Code hat keine Modelle gemeldet.', 502);
    return models;
  }

  /** The last window the CLI reported for this model of this connection, for the display only (B-22). Lost at a restart. */
  reportedWindow(connectionId: string, model: string): number | null {
    return this.windows.get(`${connectionId}\u0000${model}`) ?? null;
  }

  /** The plan's limits as claude.ai shows them (`get_usage`). */
  async usage(connectionId: string): Promise<AiPlanLimits | null> {
    const a = await this.control(connectionId, ['get_usage']);
    return limitsFromUsage(a.get_usage ?? {});
  }

  /**
   * One answer: `claude -p` without tools, sessions or local settings, the conversation as one user turn on
   * stdin, the answer streamed back as JSON lines. Reports the plan's limits through `onLimits`.
   */
  async *stream(connectionId: string, req: StreamRequest, signal: AbortSignal, onLimits?: (info: Record<string, unknown>) => void): AsyncGenerator<ProviderEvent> {
    if (!(await this.installedVersion())) throw new ProviderError('Claude Code ist nicht installiert. Ein Admin kann es unter Administration → Ask AI installieren.', 503, CLAUDE_REAUTH);
    const flags = await this.hardeningFlags();
    const base = await this.baseArgs(flags);
    const slot = await this.slot(connectionId, signal);
    // Stopped while waiting for a slot: the CLI never starts (no turn of the plan, no tools).
    if (!slot) return;
    const release = slot;
    const bridge = req.tools?.length ? bridgeTools(req.tools) : null;
    let proc: ChildProcessWithoutNullStreams;
    /** System prompt handed over as a private file (not visible in the process list, no argv size limit). */
    let promptFile: string | null = null;
    let work: string | null = null;
    try {
      const home = this.accountDir(connectionId);
      fs.mkdirSync(home, { recursive: true });
      work = this.prepareRun(home);
      fs.mkdirSync(path.join(home, 'tmp'), { recursive: true });
      const args = [...base, '--include-partial-messages', '--model', req.model];
      if (req.system && flags.has('--system-prompt-file')) {
        const dir = path.join(home, 'prompts');
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        promptFile = path.join(dir, `${crypto.randomUUID()}.txt`);
        fs.writeFileSync(promptFile, req.system, { mode: 0o600 });
        args.push('--system-prompt-file', promptFile);
      } else if (req.system) args.push('--system-prompt', truncateBytes(req.system, MAX_SYSTEM_BYTES));
      if (req.think !== null) args.push('--effort', req.think ? (req.effort ?? 'high') : 'low');
      // Newer models leave their thoughts out unless summaries are requested; `-p` with stream-json never asks for
      // them on its own, and our empty setting sources drop the user setting – so it comes as a flag setting.
      if (req.think !== false) args.push('--settings', JSON.stringify({ showThinkingSummaries: true }));
      // The setting alone no longer brings the summaries (2.1.300: empty thinking blocks); the option does.
      if (req.think !== false && flags.has('--thinking-display')) args.push('--thinking-display', 'summarized');
      // Our tools (2.16.0): one MCP server in this process, over the control protocol. The CLI keeps no tools of its
      // own (--tools ""), lists only this server (--strict-mcp-config) and may call its tools without asking – the
      // server asks the user where a tool needs it, as with every other model.
      if (bridge) {
        args.push('--mcp-config', JSON.stringify({ mcpServers: { [BRIDGE]: { type: 'sdk', name: BRIDGE } } }), '--allowedTools', `mcp__${BRIDGE}`);
        args.push('--max-turns', String(Math.max(1, (req.toolTurns ?? 8) + 2)));
      }
      const env = this.env(connectionId);
      if (bridge) env.MCP_TOOL_TIMEOUT = String(TOOL_WAIT_MS);
      if (req.maxTokens) env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(req.maxTokens);
      proc = spawn(this.bin, args, { cwd: work, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      // spawn can throw synchronously (e.g. E2BIG): without this the slot would stay taken until a restart.
      if (promptFile) fs.rmSync(promptFile, { force: true });
      if (work) fs.rmSync(work, { recursive: true, force: true });
      release();
      throw e;
    }
    this.procs.add(proc);
    const kill = () => {
      proc.kill('SIGTERM');
      setTimeout(() => proc.exitCode === null && proc.kill('SIGKILL'), 2000).unref();
    };
    signal.addEventListener('abort', kill, { once: true });
    if (signal.aborted) kill();

    const write = (o: unknown) => {
      if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(o)}\n`);
    };
    proc.stdin.on('error', () => {});
    // With tools stdin stays open: the CLI asks the bridge through control requests until the result.
    if (bridge) write({ type: 'control_request', request_id: 'vault-initialize', request: { subtype: 'initialize', sdkMcpServers: [BRIDGE] } });
    write({ type: 'user', message: { role: 'user', content: transcriptContent(req) } });
    if (!bridge) proc.stdin.end();
    const answer = (requestId: string, response: Record<string, unknown>) => write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } });

    // Lines of stdout as a queue the generator pulls from.
    const lines: string[] = [];
    let wake: (() => void) | null = null;
    let closed = false;
    let exitCode: number | null = null;
    let stderr = '';
    let buf = '';
    proc.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      lines.push(...parts.filter((l) => l.trim()));
      wake?.();
    });
    proc.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
    proc.on('error', (e) => {
      stderr += e.message;
      closed = true;
      wake?.();
    });
    proc.on('close', (code) => {
      if (buf.trim()) lines.push(buf);
      exitCode = code;
      closed = true;
      wake?.();
    });

    let streamed = false;
    let thought = false;
    let fallbackText = '';
    let fallbackThinking = '';
    /** Text the CLI made up itself ("API Error …", also with `is_error` false): an error, never an answer (B-19). */
    let syntheticText = '';
    /** Output tokens of the API messages, in case the result carries none. */
    let messageTokens = 0;
    /** Input of the CLI's newest API call (its whole context then) and the cached part (2.21, context ring). */
    let lastContext = 0;
    let lastCached = 0;
    const noteContext = (u: Record<string, number> | undefined) => {
      if (!u) return;
      const all = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      if (all > 0) {
        lastContext = all;
        lastCached = u.cache_read_input_tokens ?? 0;
      }
    };
    let result: Record<string, any> | null = null;
    /** Turns of the model with tool calls (ids of its messages) and calls in the current one. */
    const toolTurns = new Set<string>();
    let callsInTurn = 0;
    /** A message with tool calls begins a turn; its calls are counted from 0. */
    const toolTurn = (mid: string) => {
      if (!mid || toolTurns.has(mid)) return;
      toolTurns.add(mid);
      callsInTurn = 0;
    };
    /** The API message being streamed (its tool blocks announce a turn before the complete message arrives). */
    let streamId = '';
    try {
      while (true) {
        if (!lines.length) {
          if (closed) break;
          await new Promise<void>((resolve) => (wake = resolve));
          wake = null;
          continue;
        }
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(lines.shift()!);
        } catch {
          continue;
        }
        if (msg.type === 'stream_event') {
          const ev = msg.event ?? {};
          if (ev.type === 'message_start') {
            streamId = String(ev.message?.id ?? '');
            noteContext(ev.message?.usage);
          }
          // The first sign of a tool call: nothing guarantees that the complete message comes before its calls (B-21).
          else if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') toolTurn(streamId);
          if (ev.type === 'content_block_delta') {
            if (ev.delta?.type === 'text_delta' && ev.delta.text) {
              streamed = true;
              yield { type: 'delta', text: String(ev.delta.text) };
            } else if (ev.delta?.type === 'thinking_delta' && ev.delta.thinking) {
              thought = true;
              yield { type: 'reasoning', text: String(ev.delta.thinking) };
            }
          } else if (ev.type === 'message_delta' && typeof ev.usage?.output_tokens === 'number') {
            messageTokens += ev.usage.output_tokens;
          }
        } else if (msg.type === 'control_request' && bridge) {
          const r = msg.request ?? {};
          const id = String(msg.request_id ?? '');
          if (r.subtype === 'mcp_message' && r.server_name === BRIDGE && r.message && typeof r.message === 'object') {
            const m = r.message as Record<string, any>;
            const reply = bridgeAnswer(m, bridge.list);
            if (reply) {
              answer(id, { mcp_response: reply });
              continue;
            }
            // Pictures a tool made go back as MCP image content (2.17.0: the model can look at them).
            const done = (text: string, isError = false, images: { mime: string; base64: string }[] = []) =>
              answer(id, {
                mcp_response: { jsonrpc: '2.0', id: m.id ?? null, result: { content: [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', data: i.base64, mimeType: i.mime }))], ...(isError ? { isError: true } : {}) } },
              });
            const name = bridge.names.get(String(m.params?.name ?? ''));
            if (!name) {
              done(`Unbekanntes Werkzeug „${String(m.params?.name ?? '')}“.`, true);
              continue;
            }
            const args = m.params?.arguments && typeof m.params.arguments === 'object' && !Array.isArray(m.params.arguments) ? (m.params.arguments as Record<string, unknown>) : {};
            const turn = Math.max(0, toolTurns.size - 1);
            yield { type: 'tool_call', call: { id: `cc-${id.slice(0, 40)}`, name, args }, turn, index: callsInTurn++, reply: done };
          } else if (r.subtype === 'can_use_tool') {
            // Nothing should ask (our tools are allowed, the CLI has no others) – if it does: only ours.
            const ours = typeof r.tool_name === 'string' && r.tool_name.startsWith(`mcp__${BRIDGE}__`);
            answer(id, ours ? { behavior: 'allow', updatedInput: r.input ?? {} } : { behavior: 'deny', message: 'Nur die Werkzeuge von Vault Server sind erlaubt.' });
          } else {
            write({ type: 'control_response', response: { subtype: 'error', request_id: id, error: `Nicht unterstützt: ${String(r.subtype)}` } });
          }
        } else if (msg.type === 'assistant') {
          // A new turn of the model that calls tools: its calls are counted from 0.
          const mid = String(msg.message?.id ?? '');
          noteContext(msg.message?.usage);
          if ((msg.message?.content ?? []).some((b: { type?: string }) => b?.type === 'tool_use')) toolTurn(mid);
          // Complete message (also the synthetic one of an error): only used when nothing was streamed.
          for (const b of msg.message?.content ?? []) {
            if (b?.type === 'text' && b.text && msg.message?.model === '<synthetic>') syntheticText += String(b.text);
            else if (b?.type === 'text' && b.text) fallbackText += String(b.text);
            else if (b?.type === 'thinking' && b.thinking) fallbackThinking += String(b.thinking);
          }
          // Thoughts that came without partial messages: passed on before the answer that follows.
          if (fallbackThinking && !thought) {
            thought = true;
            yield { type: 'reasoning', text: fallbackThinking };
          }
        } else if (msg.type === 'rate_limit_event' && msg.rate_limit_info && typeof msg.rate_limit_info === 'object') {
          onLimits?.(msg.rate_limit_info as Record<string, unknown>);
        } else if (msg.type === 'result') {
          result = msg;
          const window = reportedContextWindow(msg.modelUsage, req.model);
          if (window) this.windows.set(`${connectionId}\u0000${req.model}`, window);
          // The answer is complete: the CLI ends once stdin closes (it stays open for the bridge).
          if (bridge) proc.stdin.end();
        }
      }
      if (signal.aborted) return;
      // Out of turns (our limit plus two, as a backstop): what was written stays, like at our own limit.
      const outOfTurns = result?.subtype === 'error_max_turns' && streamed;
      if ((result?.is_error && !outOfTurns) || (!result && exitCode !== 0)) {
        throw errorFor(String(result?.result ?? '') || fallbackText || syntheticText || tail(stderr));
      }
      if (!streamed && !fallbackText && syntheticText) throw errorFor(syntheticText);
      if (!streamed && (fallbackText || result?.result)) yield { type: 'delta', text: fallbackText || String(result?.result) };
      const u = result?.usage ?? {};
      const tokensIn = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
      // Output tokens: from the result, else its per-model usage, else the API messages counted on the way.
      const perModel = Object.values((result?.modelUsage ?? {}) as Record<string, { outputTokens?: number }>).reduce((n, m) => n + (m?.outputTokens ?? 0), 0);
      const tokensOut = u.output_tokens || perModel || messageTokens || undefined;
      yield { type: 'usage', tokensIn: tokensIn || undefined, tokensOut, ...(lastContext ? { context: lastContext, cached: lastCached } : {}), ...(u.cache_read_input_tokens ? { cachedIn: u.cache_read_input_tokens } : {}) };
    } finally {
      signal.removeEventListener('abort', kill);
      if (!closed) kill();
      this.procs.delete(proc);
      if (promptFile) fs.rmSync(promptFile, { force: true });
      if (work) fs.rmSync(work, { recursive: true, force: true });
      release();
    }
  }

  close() {
    for (const id of [...this.logins.keys()]) this.cancelLogin(id);
    for (const p of this.procs) p.kill('SIGTERM');
  }

  /**
   * Removes Claude Code from the server: running answers and sign-ins stop, every given connection signs out (best
   * effort), then the whole folder goes – the program, every account and its settings. Not while it installs.
   */
  async uninstall(connectionIds: string[]) {
    if (this.installing) throw conflict('Claude Code wird gerade installiert. Bitte warten, bis das abgeschlossen ist.');
    this.close();
    for (const id of connectionIds) {
      try {
        await this.logout(id);
      } catch {
        // the folder goes anyway
      }
    }
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.version = undefined;
    this.lastError = null;
    this.auth.clear();
    this.hardening = null;
    this.hardeningPending = null;
  }
}
