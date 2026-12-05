import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AI_EFFORTS, type AiEffort, type AiPlanLimits, type AiPlanWindow, type CliPlanStatus } from '@vault/shared';
import { badRequest, conflict } from '../../errors.js';
import { sniffImageType } from '../avatars.js';
import { bridgeAnswer, bridgeTools, newerVersion, transcriptPrompt } from './claude-code.js';
import { ProviderError, type ProviderEvent, type ProviderModel, type StreamRequest } from './providers.js';

/**
 * Gemini plan through the real, unmodified Antigravity CLI (`agy`, 2.32 G). Google ended the Gemini CLI for personal
 * accounts on 2026-06-18; plans (AI Pro, Ultra) run only through `agy` since. Like Claude Code it is not part of the
 * image: the server loads the release Google publishes (manifest with version, address and SHA-512) into the data
 * volume on request. Every connection has its own home folder with the sign-in; the server never reads the
 * credentials, it only hands the code from Google's page to `agy acp --login`.
 *
 * Answers run through the CLI's Agent Client Protocol server (`agy acp`, JSON-RPC on stdin/stdout): our system prompt
 * is appended there (`_meta.antigravity.systemPrompt.append`), pictures go along, thoughts stream as text, and our tools
 * come as one MCP server – a tiny stdio script the CLI starts, which talks to this process over a private Unix socket.
 */

/** Release server of the CLI (what Google's install.sh asks): `<base>/manifests/<platform>.json`. */
export const AGY_RELEASES = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
/** Where the release archives may come from (the manifest names the address; nothing else is downloaded). */
const AGY_DOWNLOAD_HOSTS = ['storage.googleapis.com'];
export const AGY_REAUTH = 'agy_reauth';
export const AGY_LIMIT = 'agy_limit';
export const AGY_MODEL_GONE = 'agy_model_gone';
/** A model id an admin may add by hand: a slug as `agy models` lists it, never anything that reads like an option. */
export const AGY_MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const LOGIN_URL = /https:\/\/accounts\.google\.com\/o\/oauth2\/[^\s"']+/;
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const MAX_PARALLEL = 2;
/** The archive is ~94 MB, the binary ~265 MB: anything far larger is not the CLI. */
const MAX_DOWNLOAD_BYTES = 400 * 1024 * 1024;
/** A run may wait for approval cards (the answer's stop ends it anyway). */
const RUN_TIMEOUT_MS = 24 * 3600_000;
/** Answers to the protocol's own requests (session/new, set model …). */
const RPC_TIMEOUT_MS = 60_000;
/** Instruction files of the user level the CLI would pick up (rules, skills, plugins, hooks, MCP): never ours. */
const USER_CUSTOMIZATIONS = ['GEMINI.md', 'AGENTS.md', 'rules', 'rules.json', 'skills', 'skills.json', 'plugins', 'plugins.json', 'hooks.json', 'mcp_config.json', 'workflows', 'agents'];

/**
 * Settings of every account (`~/.gemini/antigravity-cli/settings.json`, written before each run): the CLI's own tools
 * that change or reach out are refused – the answer uses our tools (bridge), which ask the user where needed.
 */
/**
 * settings.json of every run. No "agentMode": 1.5.18 knows no such value ("unrecognized value") and fell back to its
 * defaults for the file (real test 2026-11-27).
 */
export const AGY_SETTINGS = {
  disableSlashCommands: true,
  allowNonWorkspaceAccess: false,
  enableTerminalSandbox: true,
  permissions: {
    allow: ['mcp(vault/*)'],
    ask: [],
    deny: ['run_command', 'command(*)', 'write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content', 'read_url', 'search_web', 'browser_*', 'mcp(*)'],
  },
};

/**
 * Appended to every system prompt: the CLI's own tools are off here (they are refused, 1.5.18 then ends the turn), only
 * the tools of the MCP server "vault" work – files the CLI would write (pictures of its image tool too) are lost.
 */
export const AGY_TOOLS_NOTE =
  'Hinweis zur Umgebung: Du läufst als Modell hinter einem Server. Nutze für Notizen, Dateien, Code und alles andere ausschließlich die Werkzeuge des MCP-Servers „vault“ (Namen beginnen mit mcp_vault_). Deine eingebauten Werkzeuge (Shell/run_command, Dateien lesen und schreiben, Browser, Websuche, andere Unteragenten) sind hier gesperrt; was sie anlegen würden, sieht niemand. Ausnahme Bilder: Erzeuge sie mit deinem Bildgenerator (Unteragent „image-generator“). Der Server hängt jedes so erzeugte Bild nach deiner Antwort automatisch an – nicht kopieren, nicht verschieben, nicht per Code nachzeichnen; nenne nur, was du erzeugt hast. Warte mit deiner Antwort, bis alle Bilder fertig sind. Gibt es für eine Aufgabe kein passendes Werkzeug, sag das in deiner Antwort.';

/** S-221: used when image generation is disabled or disallowed for the user/request. */
export const AGY_TOOLS_NOTE_NO_IMAGES =
  'Hinweis zur Umgebung: Du läufst als Modell hinter einem Server. Nutze für Notizen, Dateien, Code und alles andere ausschließlich die Werkzeuge des MCP-Servers „vault“ (Namen beginnen mit mcp_vault_). Deine eingebauten Werkzeuge (Shell/run_command, Dateien lesen und schreiben, Browser, Websuche, alle Unteragenten einschließlich „image-generator“) sind hier gesperrt; erzeuge keine Bilder und weise darauf hin, falls der Nutzer Bilder anfordert. Gibt es für eine Aufgabe kein passendes Werkzeug, sag das in deiner Antwort.';

export const agyToolsNote = (allowImages = true) => (allowImages ? AGY_TOOLS_NOTE : AGY_TOOLS_NOTE_NO_IMAGES);

/** Follow-ups after a turn that ended without text because one of the CLI's own tools was refused. */
export const AGY_MAX_NUDGES = 2;
export const agyRefusedNote = (names: string[]) =>
  `Das Werkzeug ${names.map((n) => `„${n}“`).join(', ')} steht hier nicht zur Verfügung und wurde abgelehnt. Nutze nur die Werkzeuge des MCP-Servers „vault“ (mcp_vault_…) und beantworte die Aufgabe jetzt. Geht es damit nicht, sag kurz, was fehlt.`;

export type AgyInstaller = (target: { version: string; url: string; sha512: string }, binDir: string, env: NodeJS.ProcessEnv) => Promise<void>;

export interface AgyAuth {
  loggedIn: boolean;
  email: string;
  plan: string;
}

/** The release platform of this machine as install.sh names it. */
export function agyPlatform(): string {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  if (process.platform === 'darwin') return `darwin_${arch}`;
  const musl = ['/lib/ld-musl-x86_64.so.1', '/lib/ld-musl-aarch64.so.1', '/lib/libc.musl-x86_64.so.1', '/lib/libc.musl-aarch64.so.1'].some((f) => fs.existsSync(f));
  return `linux_${arch}${musl ? '_musl' : ''}`;
}

/** Download, check the SHA-512 the manifest names, unpack only the binary (what install.sh does, without curl/bash). */
const realInstaller: AgyInstaller = async (target, binDir, env) => {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-agy-'));
  try {
    const archive = path.join(staging, target.url.includes('.tar.gz') ? 'agy.tar.gz' : 'agy');
    const res = await fetch(target.url, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (HTTP ${res.status})`);
    const hash = crypto.createHash('sha512');
    let size = 0;
    const counted = Readable.fromWeb(res.body as never).on('data', (c: Buffer) => {
      size += c.length;
      hash.update(c);
      if (size > MAX_DOWNLOAD_BYTES) counted.destroy(new Error('Download zu groß'));
    });
    await pipeline(counted, fs.createWriteStream(archive, { mode: 0o600 }));
    if (hash.digest('hex') !== target.sha512.toLowerCase()) throw new Error('Prüfsumme stimmt nicht – Installation abgebrochen');
    let binary = archive;
    if (archive.endsWith('.tar.gz')) {
      await run('tar', ['-xzf', archive, '-C', staging, 'antigravity'], { env, timeoutMs: 5 * 60_000 });
      binary = path.join(staging, 'antigravity');
    }
    fs.mkdirSync(binDir, { recursive: true });
    const tmp = path.join(binDir, `.agy-${process.pid}`);
    fs.copyFileSync(binary, tmp);
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, path.join(binDir, 'agy'));
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
};

function run(cmd: string, args: string[], opts: { env: NodeJS.ProcessEnv; cwd?: string; timeoutMs: number; input?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: opts.env, cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), opts.timeoutMs);
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.stdin.on('error', () => {});
    p.stdin.end(opts.input ?? '');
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

const tail = (text: string, lines = 3) => text.replace(ANSI, '').trim().split('\n').filter(Boolean).slice(-lines).join(' · ').slice(0, 400);

/** Thinking levels the CLI puts at the end of a model id ("gemini-4-neon-high") and of its name ("… (High)"). */
const AGY_LEVEL = /-(low|medium|high|xhigh|max)$/i;
const AGY_LEVEL_NAME = /\s*\((low|medium|high|xhigh|extra|max)\)\s*$/i;

/**
 * `agy models`: one model per line, id and display name separated by a tab (1.5.18: "gemini-4-neon-high\tGemini 4 Neon
 * (High)"; older builds used several spaces). The CLI lists every thinking level as a model of its own, but its ACP
 * session chooses the model ("gemini-4-neon") and the level ("thought_level") apart: variants of one model become one
 * model, the level follows the chat's "Nachdenken" setting. A model with only one variant ("gpt-oss-120b-medium") keeps
 * its id, since that is the value the session knows.
 */
export function parseAgyModels(text: string): ProviderModel[] {
  const rows: [string, string][] = [];
  for (const raw of text.replace(ANSI, '').split('\n')) {
    const m = /^\s*([a-z0-9][a-z0-9._-]{1,79})(?:\t+|\s{2,})(\S.*?)\s*$/i.exec(raw);
    if (!m || /^(slug|model|id)$/i.test(m[1])) continue;
    if (!rows.some(([id]) => id === m[1])) rows.push([m[1], m[2]]);
  }
  const variants = new Map<string, number>();
  // 2.35 (P3): the levels a model is listed with become its levels in the slider (Gemini 4 Neon up to "max" …).
  const levels = new Map<string, AiEffort[]>();
  for (const [id] of rows) {
    const m = AGY_LEVEL.exec(id);
    if (!m) continue;
    const base = id.replace(AGY_LEVEL, '');
    variants.set(base, (variants.get(base) ?? 0) + 1);
    const level = m[1].toLowerCase() as AiEffort;
    if (!(levels.get(base) ?? []).includes(level)) levels.set(base, [...(levels.get(base) ?? []), level]);
  }
  const list: ProviderModel[] = [];
  for (const [id, name] of rows) {
    const base = id.replace(AGY_LEVEL, '');
    const grouped = base !== id && (variants.get(base) ?? 0) > 1;
    const modelId = grouped ? base : id;
    if (list.some((x) => x.id === modelId)) continue;
    const model = agyModel(modelId, grouped ? name.replace(AGY_LEVEL_NAME, '') : name);
    if (grouped) model.efforts = AI_EFFORTS.filter((e) => levels.get(base)!.includes(e));
    list.push(model);
  }
  return list;
}

/** A model of the plan: all of them see pictures and think (Gemini 4/3.x, Claude 5.5, GPT-OSS). */
export function agyModel(id: string, name?: string): ProviderModel {
  const shown = (name ?? '').replace(/\s*\(Abo\)\s*$/, '').trim() || id;
  // The plan shows as a symbol (2.35), not in the name.
  return { id, name: shown, vision: !/gpt-oss/i.test(id), thinking: true, known: true };
}

/** Models of the plan as the CLI 1.5.18 lists them (2026-11-27, AI Pro): only used while the CLI cannot be asked. */
export const AGY_KNOWN_MODELS: ProviderModel[] = [
  agyModel('gemini-4-neon', 'Gemini 4 Neon'),
  agyModel('gemini-4-carbon', 'Gemini 4 Carbon'),
  agyModel('gemini-4-argon', 'Gemini 4 Argon'),
  agyModel('gemini-4-hydrogen', 'Gemini 4 Hydrogen'),
  agyModel('gemini-3.8-flash', 'Gemini 3.8 Flash'),
  agyModel('claude-opus-5-5', 'Claude Opus 5.5'),
  agyModel('claude-sonnet-5-5', 'Claude Sonnet 5.5'),
  agyModel('gpt-oss-120b-medium', 'GPT-OSS 120B (Medium)'),
];

/** German text for a failed answer, from what the CLI said. */
export function agyErrorFor(text: string): ProviderError {
  const t = text.replace(ANSI, '').trim();
  if (/authentication required|not (logged|signed) in|sign in|log in|unauthenticated|invalid_grant|token (has been )?(expired|revoked)|authentication failed/i.test(t)) {
    return new ProviderError('Die Antigravity CLI ist nicht angemeldet. Das Gemini-Abo muss unter Administration → Ask AI neu angemeldet werden.', 401, AGY_REAUTH);
  }
  if (/quota|rate.?limit|resource.?exhausted|usage limit|limit reached|429|too many requests/i.test(t)) {
    return new ProviderError(`Das Nutzungslimit des Gemini-Abos ist erreicht${t ? ` (${t.slice(0, 160)})` : ''}.`, 429, AGY_LIMIT);
  }
  if (/unknown model|model .{0,60}not (found|available|supported)|invalid model|no such model/i.test(t)) {
    return new ProviderError('Dieses Modell gibt es im Gemini-Abo nicht (mehr). Ein Admin kann unter Administration → Ask AI „Modelle abrufen“.', 404, AGY_MODEL_GONE);
  }
  return new ProviderError(t ? `Antigravity CLI: ${t.slice(0, 300)}` : 'Die Antigravity CLI hat nicht geantwortet.', 502);
}

/**
 * The MCP server the CLI starts for our tools: it relays newline-delimited JSON-RPC between the CLI (stdio) and the
 * answer's private socket, after presenting the run's token. Plain Node, no packages (written next to the CLI).
 */
export const AGY_BRIDGE_SCRIPT = `// Vault Server: MCP bridge for the Antigravity CLI (written by the server, do not edit).
const net = require('net');
const sock = process.env.VAULT_BRIDGE_SOCKET;
const token = process.env.VAULT_BRIDGE_TOKEN;
if (!sock || !token) process.exit(2);
const c = net.createConnection(sock);
c.on('error', () => process.exit(1));
c.on('close', () => process.exit(0));
c.write(JSON.stringify({ token }) + '\\n');
process.stdin.pipe(c);
c.pipe(process.stdout);
process.stdin.on('end', () => c.end());
`;

/** One line of the CLI (ACP JSON-RPC) or of the bridge (MCP JSON-RPC) for the answer's loop. */
type Inbound = { src: 'acp'; msg: Record<string, any> } | { src: 'mcp'; msg: Record<string, any>; send: (o: unknown) => void } | { src: 'end' };

export class Antigravity {
  readonly dir: string;
  readonly binDir: string;
  private installer: AgyInstaller;
  private installing: Promise<void> | null = null;
  private lastError: string | null = null;
  private version: string | null | undefined;
  private latest: { version: string | null; url: string | null; sha512: string | null; at: number } | null = null;
  /** The plan's sign-in expired (`email` as it was). */
  authLost: ((connectionId: string, email: string) => void) | null = null;
  /** A newer release than the installed one is out. */
  newVersion: ((latest: string, installed: string) => void) | null = null;
  private logins = new Map<string, { proc: ChildProcessWithoutNullStreams; output: string; timer: NodeJS.Timeout }>();
  private procs = new Set<ChildProcessWithoutNullStreams>();
  private auth = new Map<string, { at: number; value: AgyAuth }>();
  private slots = new Map<string, { active: number; queue: (() => void)[] }>();
  /** Context windows the CLI reported (`usage_update.size`), per connection and model. */
  private readonly windows = new Map<string, number>();

  constructor(
    dataDir: string,
    private releases = AGY_RELEASES,
    installer?: AgyInstaller,
    /** Test mode: a connection may be shared with everyone (AI_ANTIGRAVITY_SHARE_ALL). */
    readonly shareAll = false,
    /** Hosts the archive may come from (tests add their own). */
    private downloadHosts: string[] = AGY_DOWNLOAD_HOSTS,
  ) {
    this.dir = path.join(dataDir, 'antigravity');
    this.binDir = path.join(this.dir, 'bin');
    this.installer = installer ?? realInstaller;
  }

  get bin(): string {
    return path.join(this.binDir, 'agy');
  }

  private get bridgeScript(): string {
    return path.join(this.dir, 'vault-mcp-bridge.cjs');
  }

  private accountDir(connectionId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(connectionId)) throw badRequest('Ungültige Verbindung');
    return path.join(this.dir, 'accounts', connectionId);
  }

  /**
   * Environment of the CLI: only what it needs. Nothing of the server's own environment (admin password, secret key …)
   * reaches it; its home (settings, sign-in, conversations) is the connection's folder. No self-update: the admin
   * updates on the admin page, the version stays what was checked.
   */
  env(connectionId?: string): NodeJS.ProcessEnv {
    const home = connectionId ? this.accountDir(connectionId) : this.dir;
    return {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      LANG: process.env.LANG ?? 'C.UTF-8',
      HOME: home,
      ...(connectionId ? { TMPDIR: path.join(home, 'tmp') } : {}),
      AGY_CLI_DISABLE_AUTO_UPDATE: '1',
      AGY_CLI_HIDE_ACCOUNT_INFO: '1',
      NO_COLOR: '1',
      // No browser in the container: the sign-in address goes to the admin page instead.
      BROWSER: 'true',
    };
  }

  /* ---------------- install & update ---------------- */

  private async installedVersion(): Promise<string | null> {
    if (this.version !== undefined) return this.version;
    if (!fs.existsSync(this.bin)) return (this.version = null);
    try {
      const out = await run(this.bin, ['--version'], { env: this.env(), cwd: this.dir, timeoutMs: 20_000 });
      this.version = /(\d+\.\d+\.\d+[\w.-]*)/.exec(out)?.[1] ?? null;
    } catch {
      this.version = null;
    }
    return this.version;
  }

  /** The newest release for this platform (manifest: version, address, SHA-512); cached 6 h. */
  private async latestRelease(force: boolean): Promise<{ version: string | null; url: string | null; sha512: string | null }> {
    if (!force && this.latest && Date.now() - this.latest.at < 6 * 60 * 60_000) return this.latest;
    let found: { version: string | null; url: string | null; sha512: string | null } = { version: null, url: null, sha512: null };
    try {
      const res = await fetch(`${this.releases.replace(/\/+$/, '')}/manifests/${agyPlatform()}.json`, { signal: AbortSignal.timeout(8000), headers: { accept: 'application/json' } });
      if (res.ok) {
        const m = (await res.json()) as { version?: unknown; url?: unknown; sha512?: unknown };
        const version = typeof m.version === 'string' && VERSION_RE.test(m.version) ? m.version : null;
        let url: string | null = null;
        try {
          const u = new URL(String(m.url ?? ''));
          if ((u.protocol === 'https:' || (u.protocol === 'http:' && this.downloadHosts.includes(u.host))) && this.downloadHosts.includes(u.host)) url = u.href;
        } catch {
          url = null;
        }
        const sha512 = typeof m.sha512 === 'string' && /^[0-9a-f]{128}$/i.test(m.sha512) ? m.sha512 : null;
        if (version && url && sha512) found = { version, url, sha512 };
      }
    } catch {
      // not reachable: nothing known
    }
    this.latest = { ...found, at: Date.now() };
    if (found.version && this.newVersion) {
      const installed = await this.installedVersion().catch(() => null);
      if (installed && newerVersion(found.version, installed)) {
        try {
          this.newVersion(found.version, installed);
        } catch {
          // a notice must not change the check
        }
      }
    }
    return found;
  }

  async status(check = false): Promise<CliPlanStatus> {
    const [installed, latest] = await Promise.all([this.installedVersion(), this.latestRelease(check)]);
    return {
      installed,
      latest: latest.version,
      updateAvailable: !!installed && !!latest.version && newerVersion(latest.version, installed),
      installing: !!this.installing,
      error: this.lastError,
      checkedAt: this.latest ? new Date(this.latest.at).toISOString() : null,
      shareAllAllowed: this.shareAll,
    };
  }

  /** Installs or updates to the newest release in the background; resolves with the version that is installed. */
  install(): { version: Promise<string> } {
    if (!this.installing) {
      this.lastError = null;
      this.installing = (async () => {
        const target = await this.latestRelease(true);
        if (!target.version || !target.url || !target.sha512) throw new Error('Die Release-Liste von Google ist nicht erreichbar oder unvollständig.');
        await this.installer({ version: target.version, url: target.url, sha512: target.sha512 }, this.binDir, this.env());
        fs.writeFileSync(this.bridgeScript, AGY_BRIDGE_SCRIPT, { mode: 0o644 });
        this.version = undefined;
        if (!(await this.installedVersion())) throw new Error('Die Antigravity CLI wurde installiert, startet aber nicht.');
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
    if (!(await this.installedVersion())) throw badRequest('Die Antigravity CLI ist nicht installiert. Bitte zuerst unter Administration → Ask AI installieren.');
  }

  /* ---------------- sign-in ---------------- */

  /** Starts `agy acp --login` and returns the address of Google's sign-in page. */
  async loginStart(connectionId: string): Promise<string> {
    await this.requireInstalled();
    this.cancelLogin(connectionId);
    const home = this.accountDir(connectionId);
    const work = path.join(home, 'work');
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(path.join(home, 'tmp'), { recursive: true });
    const proc = spawn(this.bin, ['acp', '--login', '--disable-telemetry'], { cwd: work, env: this.env(connectionId), stdio: ['pipe', 'pipe', 'pipe'] });
    const entry = { proc, output: '', timer: setTimeout(() => this.cancelLogin(connectionId), 10 * 60_000) };
    this.logins.set(connectionId, entry);
    return new Promise((resolve, reject) => {
      const fail = (msg: string) => {
        this.cancelLogin(connectionId);
        reject(badRequest(msg));
      };
      const timer = setTimeout(() => fail('Die Antigravity CLI hat keine Anmeldeadresse geliefert.'), 30_000);
      const onData = (d: Buffer) => {
        entry.output += d.toString();
        const url = LOGIN_URL.exec(entry.output.replace(ANSI, ''))?.[0];
        if (url) {
          clearTimeout(timer);
          resolve(url);
        }
      };
      proc.stdout.on('data', onData);
      proc.stderr.on('data', onData);
      proc.stdin.on('error', () => {});
      proc.on('error', (e) => {
        clearTimeout(timer);
        fail(`Anmeldung ließ sich nicht starten: ${e.message}`);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        if (this.logins.get(connectionId)?.proc === proc) this.logins.delete(connectionId);
        reject(badRequest(`Anmeldung beendet: ${tail(entry.output) || 'ohne Adresse'}`));
      });
    });
  }

  /** Hands the code (or the address Google's page landed on) to the waiting sign-in; checks the result. */
  async loginComplete(connectionId: string, code: string): Promise<AgyAuth> {
    // One line only (S-20): a line break would hand the CLI further input.
    if (/\s/.test(code.trim()) || code.trim().length > 4000) throw badRequest('Ungültiger Code');
    const entry = this.logins.get(connectionId);
    if (!entry) throw badRequest('Keine laufende Anmeldung – bitte neu starten.');
    const { proc } = entry;
    const before = entry.output.length;
    let timer: NodeJS.Timeout | undefined;
    const exit = new Promise<number | null | 'timeout'>((resolve) => {
      proc.once('close', (c) => resolve(c));
      timer = setTimeout(() => resolve('timeout'), 60_000);
    });
    proc.stdin.write(`${code.trim()}\n`);
    const code2 = await exit;
    clearTimeout(timer);
    const said = tail(entry.output.slice(before));
    this.cancelLogin(connectionId);
    if (code2 === 'timeout') throw badRequest('Die Anmeldung hat nicht geantwortet.');
    const auth = await this.authStatus(connectionId, true);
    if (!auth.loggedIn) throw badRequest(`Anmeldung fehlgeschlagen${said ? `: ${said}` : ''}`);
    return auth;
  }

  cancelLogin(connectionId: string) {
    const entry = this.logins.get(connectionId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.logins.delete(connectionId);
    if (entry.proc.exitCode === null) entry.proc.kill('SIGTERM');
  }

  /** Signing out: the account folder goes (sign-in, settings, conversations). */
  async logout(connectionId: string) {
    this.cancelLogin(connectionId);
    this.auth.delete(connectionId);
    fs.rmSync(this.accountDir(connectionId), { recursive: true, force: true });
  }

  async remove(connectionId: string) {
    await this.logout(connectionId);
  }

  /** Whether the account is signed in: `agy models` answers then (it needs the sign-in), cached 5 min. */
  async authStatus(connectionId: string, fresh = false): Promise<AgyAuth> {
    const known = this.auth.get(connectionId);
    if (!fresh && known && Date.now() - known.at < 5 * 60_000) return known.value;
    let value: AgyAuth = { loggedIn: false, email: '', plan: '' };
    if (await this.installedVersion()) {
      try {
        const out = await this.cli(connectionId, ['models'], 45_000);
        value = { loggedIn: parseAgyModels(out).length > 0 || !/sign in|log in/i.test(out), email: '', plan: '' };
      } catch {
        value = { loggedIn: false, email: '', plan: '' };
      }
    }
    if (known?.value.loggedIn && !value.loggedIn) this.authLost?.(connectionId, known.value.email);
    this.auth.set(connectionId, { at: Date.now(), value });
    return value;
  }

  /** The models of the account (`agy models`). */
  async models(connectionId: string): Promise<ProviderModel[]> {
    await this.requireInstalled();
    const out = await this.cli(connectionId, ['models'], 45_000);
    const list = parseAgyModels(out);
    if (!list.length) throw agyErrorFor(out);
    return list;
  }

  /**
   * The plan's limits: `agy -p /usage --output-format json` answers from the CLI itself, without a turn of the agent and
   * without using any of the plan (1.5.18). Slash commands are allowed for this one call only (`--settings`, never
   * saved); a reply that is a turn after all (num_turns > 0, an older or newer CLI) is not taken for limits.
   */
  async usage(connectionId: string): Promise<AiPlanLimits | null> {
    await this.requireInstalled();
    const out = await this.cli(connectionId, ['--settings', JSON.stringify({ disableSlashCommands: false }), '--output-format', 'json', '-p', '/usage'], 45_000);
    let data: Record<string, any>;
    try {
      data = JSON.parse(out.replace(ANSI, '').trim().split('\n').filter((l) => l.trim().startsWith('{')).pop() ?? '');
    } catch {
      throw agyErrorFor(out);
    }
    if (data.num_turns || data.command?.name !== 'usage') throw new Error('Die CLI hat /usage nicht selbst beantwortet');
    return limitsFromAgyUsage(data.command.data);
  }

  reportedWindow(connectionId: string, model: string): number | null {
    return this.windows.get(`${connectionId}\u0000${model}`) ?? null;
  }

  /** A short command of the CLI in the account's (cleaned) home, in an empty folder. */
  private async cli(connectionId: string, args: string[], timeoutMs: number): Promise<string> {
    const home = this.accountDir(connectionId);
    const work = this.prepareRun(home);
    try {
      return await run(this.bin, args, { env: this.env(connectionId), cwd: work, timeoutMs });
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }

  /**
   * Before every run: our settings (the CLI's own tools refused), no instruction files of the user level, no
   * conversations of earlier runs (the CLI keeps them; nothing of one answer stays for the next). Returns a fresh,
   * empty working folder (the CLI's workspace: nothing to read there).
   */
  private prepareRun(home: string): string {
    const gemini = path.join(home, '.gemini');
    const cliDir = path.join(gemini, 'antigravity-cli');
    fs.mkdirSync(cliDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.join(home, 'tmp'), { recursive: true });
    fs.writeFileSync(path.join(cliDir, 'settings.json'), JSON.stringify(AGY_SETTINGS, null, 2), { mode: 0o600 });
    const config = path.join(gemini, 'config');
    for (const f of USER_CUSTOMIZATIONS) fs.rmSync(path.join(config, f), { recursive: true, force: true });
    for (const f of ['GEMINI.md', 'AGENTS.md', '.agents', '.agent']) fs.rmSync(path.join(home, f), { recursive: true, force: true });
    for (const d of ['conversations', 'brain', 'implicit']) fs.rmSync(path.join(cliDir, d), { recursive: true, force: true });
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vault-agy-run-'));
  }

  /** At most MAX_PARALLEL runs per connection; a stop while waiting gives null. */
  private slot(connectionId: string, signal?: AbortSignal): Promise<(() => void) | null> {
    const s = this.slots.get(connectionId) ?? { active: 0, queue: [] };
    this.slots.set(connectionId, s);
    const release = () => {
      s.active--;
      s.queue.shift()?.();
    };
    if (s.active < MAX_PARALLEL) {
      s.active++;
      return Promise.resolve(release);
    }
    return new Promise((resolve) => {
      const go = () => {
        signal?.removeEventListener('abort', stop);
        s.active++;
        resolve(release);
      };
      const stop = () => {
        s.queue = s.queue.filter((f) => f !== go);
        resolve(null);
      };
      s.queue.push(go);
      signal?.addEventListener('abort', stop, { once: true });
    });
  }

  /* ---------------- answers ---------------- */

  async *stream(connectionId: string, req: StreamRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
    if (!(await this.installedVersion())) throw new ProviderError('Die Antigravity CLI ist nicht installiert. Ein Admin kann sie unter Administration → Ask AI installieren.', 503, AGY_REAUTH);
    const release = await this.slot(connectionId, signal);
    if (!release) return;
    const bridge = req.tools?.length ? bridgeTools(req.tools) : null;
    const home = this.accountDir(connectionId);
    const startedAt = Date.now();
    let work: string | null = null;
    let sockDir: string | null = null;
    let server: net.Server | null = null;
    let proc: ChildProcessWithoutNullStreams;
    const inbox: Inbound[] = [];
    let wake: (() => void) | null = null;
    const push = (i: Inbound) => {
      inbox.push(i);
      wake?.();
    };
    const token = crypto.randomBytes(24).toString('hex');
    let sessionParams: Record<string, unknown> = {};
    try {
      fs.mkdirSync(home, { recursive: true });
      work = this.prepareRun(home);
      const mcpServers: unknown[] = [];
      if (bridge) {
        if (!fs.existsSync(this.bridgeScript) || fs.readFileSync(this.bridgeScript, 'utf8') !== AGY_BRIDGE_SCRIPT) fs.writeFileSync(this.bridgeScript, AGY_BRIDGE_SCRIPT, { mode: 0o644 });
        // A private folder for the socket (short path: sockets allow ~100 bytes), only this process may enter.
        sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vagy-'));
        fs.chmodSync(sockDir, 0o700);
        const sock = path.join(sockDir, 's');
        server = net.createServer((c) => this.bridgeConnection(c, token, push));
        await new Promise<void>((resolve, reject) => {
          server!.once('error', reject);
          server!.listen(sock, () => resolve());
        });
        mcpServers.push({
          name: 'vault',
          command: process.execPath,
          args: [this.bridgeScript],
          env: [
            { name: 'VAULT_BRIDGE_SOCKET', value: sock },
            { name: 'VAULT_BRIDGE_TOKEN', value: token },
          ],
        });
      }
      const allowImages = req.allowProviderImages !== false;
      proc = spawn(this.bin, ['acp', '--disable-telemetry', '--include-default-customizations=false'], { cwd: work, env: this.env(connectionId), stdio: ['pipe', 'pipe', 'pipe'] });
      sessionParams = { cwd: work, mcpServers, _meta: { antigravity: { systemPrompt: { append: [req.system, agyToolsNote(allowImages)].filter(Boolean).join('\n\n') } } } };
    } catch (e) {
      server?.close();
      if (sockDir) fs.rmSync(sockDir, { recursive: true, force: true });
      if (work) fs.rmSync(work, { recursive: true, force: true });
      release();
      throw e;
    }
    this.procs.add(proc);
    let closed = false;
    let exitCode: number | null = null;
    let stderr = '';
    let buf = '';
    proc.stdout.on('data', (d: Buffer) => {
      buf += d.toString();
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const l of parts) {
        if (!l.trim()) continue;
        try {
          push({ src: 'acp', msg: JSON.parse(l) });
        } catch {
          stderr += `${l}\n`;
        }
      }
    });
    proc.stderr.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-20_000)));
    proc.stdin.on('error', () => {});
    proc.on('error', (e) => {
      stderr += e.message;
      closed = true;
      push({ src: 'end' });
    });
    proc.on('close', (code) => {
      exitCode = code;
      closed = true;
      push({ src: 'end' });
    });
    const write = (o: unknown) => {
      if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(o)}\n`);
    };
    let sessionId = '';
    const kill = () => {
      if (sessionId) write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
      setTimeout(() => proc.exitCode === null && proc.kill('SIGTERM'), 300).unref();
      setTimeout(() => proc.exitCode === null && proc.kill('SIGKILL'), 2500).unref();
    };
    signal.addEventListener('abort', kill, { once: true });
    if (signal.aborted) kill();

    // Requests of ours wait for their answers; everything else goes through the loop below.
    let nextId = 1;
    const pending = new Map<number, (m: Record<string, any>) => void>();
    const call = (method: string, params: unknown) => {
      const id = nextId++;
      write({ jsonrpc: '2.0', id, method, params });
      return id;
    };
    const timer = setTimeout(kill, RUN_TIMEOUT_MS);
    timer.unref();

    let streamed = false;
    /** The CLI's own tool calls of this run (G-25): id → name and title. */
    const nativeCalls = new Map<string, { name: string; title: string }>();
    /** Text came since the last `session/prompt`; the CLI's own tools refused meanwhile; follow-ups sent. */
    let answered = false;
    const refused: string[] = [];
    let nudges = 0;
    let fallbackText = '';
    let tokensIn = 0;
    let tokensOut = 0;
    let context = 0;
    let failure: string | null = null;
    /** Turns of the model with tool calls: a call after text, thoughts or a completed tool batch starts a new one (S-223). */
    let turn = -1;
    let index = 0;
    let lastWasCall = false;
    let activeCalls = 0;
    let stage: 'init' | 'session' | 'model' | 'prompt' | 'done' = 'init';
    const initId = call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    let waitingFor = initId;
    let rpcStarted = Date.now();
    try {
      while (true) {
        if (!inbox.length) {
          if (closed && stage !== 'done') break;
          if (stage === 'done') break;
          if (stage !== 'prompt' && Date.now() - rpcStarted > RPC_TIMEOUT_MS) {
            failure = 'Die Antigravity CLI antwortet nicht.';
            break;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
            if (stage !== 'prompt') setTimeout(resolve, 1000).unref();
          });
          wake = null;
          continue;
        }
        const item = inbox.shift()!;
        if (item.src === 'end') continue;
        if (item.src === 'mcp') {
          const m = item.msg;
          const reply = bridge ? bridgeAnswer(m, bridge.list) : { jsonrpc: '2.0', id: m.id ?? null, error: { code: -32601, message: 'Keine Werkzeuge' } };
          if (reply) {
            if (m.id !== undefined) item.send(reply);
            continue;
          }
          let replied = false;
          const done = (text: string, isError = false, images: { mime: string; base64: string }[] = []) => {
            if (!replied) {
              replied = true;
              activeCalls = Math.max(0, activeCalls - 1);
              if (activeCalls === 0) lastWasCall = false;
            }
            item.send({ jsonrpc: '2.0', id: m.id ?? null, result: { content: [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', data: i.base64, mimeType: i.mime }))], ...(isError ? { isError: true } : {}) } });
          };
          const name = bridge!.names.get(String(m.params?.name ?? ''));
          if (!name) {
            item.send({ jsonrpc: '2.0', id: m.id ?? null, result: { content: [{ type: 'text', text: `Unbekanntes Werkzeug „${String(m.params?.name ?? '')}“.` }], isError: true } });
            continue;
          }
          if (!lastWasCall) {
            turn++;
            index = 0;
          }
          lastWasCall = true;
          activeCalls++;
          const args = m.params?.arguments && typeof m.params.arguments === 'object' && !Array.isArray(m.params.arguments) ? (m.params.arguments as Record<string, unknown>) : {};
          yield { type: 'tool_call', call: { id: `agy-${crypto.randomUUID().slice(0, 12)}`, name, args }, turn: Math.max(0, turn), index: index++, reply: done };
          continue;
        }
        const msg = item.msg;
        // Answers to our requests.
        if (msg.id !== undefined && !msg.method) {
          if (msg.id !== waitingFor) {
            pending.get(msg.id)?.(msg);
            continue;
          }
          if (msg.error) {
            failure = String(msg.error.message ?? 'Fehler') + (msg.error.data ? ` ${JSON.stringify(msg.error.data).slice(0, 200)}` : '');
            break;
          }
          const result = (msg.result ?? {}) as Record<string, any>;
          rpcStarted = Date.now();
          if (stage === 'init') {
            stage = 'session';
            waitingFor = call('session/new', sessionParams);
          } else if (stage === 'session') {
            sessionId = String(result.sessionId ?? '');
            const pick = modelChoice(result, req.model);
            if (pick === 'missing') throw agyErrorFor(`unknown model ${req.model}`);
            stage = 'model';
            if (pick) waitingFor = call(pick.method, { sessionId, ...pick.params });
            else {
              // No way to choose (the CLI's default model): go on.
              stage = 'prompt';
              waitingFor = call('session/prompt', { sessionId, prompt: promptBlocks(req) });
            }
          } else if (stage === 'model') {
            const effort = effortChoice(result, req);
            stage = 'prompt';
            if (effort) call('session/set_config_option', { sessionId, ...effort });
            waitingFor = call('session/prompt', { sessionId, prompt: promptBlocks(req) });
          } else if (stage === 'prompt') {
            const u = (result.usage ?? result._meta?.usage ?? {}) as Record<string, number>;
            tokensIn = (u.inputTokens ?? u.input_tokens ?? 0) + (nudges ? tokensIn : 0);
            tokensOut = (u.outputTokens ?? u.output_tokens ?? 0) + (nudges ? tokensOut : 0);
            if (result.stopReason === 'refusal') failure = 'Das Modell hat die Antwort verweigert.';
            // 1.5.18 ends the turn without a word when one of its own tools was refused (real test 2026-11-27): it is
            // told so in the same session and goes on with our tools (at most twice).
            else if (!answered && refused.length && nudges < AGY_MAX_NUDGES && result.stopReason !== 'cancelled' && !signal.aborted) {
              nudges++;
              const names = [...new Set(refused.splice(0))];
              waitingFor = call('session/prompt', { sessionId, prompt: [{ type: 'text', text: agyRefusedNote(names) }] });
              continue;
            }
            stage = 'done';
          }
          continue;
        }
        // Requests of the CLI: permissions (only ours: its own tools are refused), files and terminal (not offered).
        if (msg.method === 'session/request_permission' && msg.id !== undefined) {
          const p = msg.params ?? {};
          const options = Array.isArray(p.options) ? (p.options as { optionId?: string; kind?: string }[]) : [];
          const ours = isBridgeCall(p.toolCall);
          if (!ours) refused.push(String((p.toolCall as Record<string, unknown> | undefined)?.name ?? 'unbekannt').replace(/[^\w.-]/g, '').slice(0, 60) || 'unbekannt');
          const opt = ours ? options.find((o) => o.kind === 'allow_once') : options.find((o) => o.kind === 'reject_once') ?? options.find((o) => String(o.kind).startsWith('reject'));
          write({ jsonrpc: '2.0', id: msg.id, result: { outcome: opt?.optionId ? { outcome: 'selected', optionId: opt.optionId } : { outcome: 'cancelled' } } });
          continue;
        }
        if (msg.method && msg.id !== undefined) {
          write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Nicht unterstützt' } });
          continue;
        }
        if (msg.method === 'session/update') {
          const u = (msg.params?.update ?? {}) as Record<string, any>;
          const kind = u.sessionUpdate;
          const text = u.content?.type === 'text' ? String(u.content.text ?? '') : '';
          if (kind === 'agent_message_chunk' && text) {
            streamed = true;
            answered = true;
            lastWasCall = false;
            yield { type: 'delta', text };
          } else if (kind === 'agent_thought_chunk' && text) {
            lastWasCall = false;
            yield { type: 'reasoning', text };
          } else if ((kind === 'tool_call' || kind === 'tool_call_update') && typeof u.toolCallId === 'string') {
            // Its own tools (the image-generator sub-agent; refused ones too) become steps (G-25); ours show anyway.
            const known = nativeCalls.get(u.toolCallId);
            if (kind === 'tool_call' && !known && !isBridgeCall(u)) nativeCalls.set(u.toolCallId, { name: nativeName(u), title: String(u.title ?? '').slice(0, 160) });
            const call = nativeCalls.get(u.toolCallId);
            if (call) {
              if (typeof u.title === 'string' && u.title) call.title = u.title.slice(0, 160);
              const state = u.status === 'failed' ? 'error' : u.status === 'completed' ? 'done' : 'running';
              yield { type: 'native_tool', id: u.toolCallId.slice(0, 80), name: call.name, title: call.title, state };
            }
          } else if (kind === 'usage_update') {
            if (typeof u.size === 'number' && u.size > 0) this.windows.set(`${connectionId}\u0000${req.model}`, u.size);
            if (typeof u.used === 'number' && u.used > 0) context = u.used;
          }
        }
      }
      if (signal.aborted) return;
      if (failure || (stage !== 'done' && exitCode !== 0)) throw agyErrorFor(failure || tail(stderr) || 'Die Antigravity CLI hat sich beendet.');
      if (!streamed && fallbackText) yield { type: 'delta', text: fallbackText };
      // Pictures of the CLI's image tool (sub-agent "image-generator", saved under brain/<session>/): attached only when allowed (S-221).
      if (req.allowProviderImages !== false) {
        const pictures = collectAgyImages([/^[A-Za-z0-9-]{8,64}$/.test(sessionId) ? path.join(home, '.gemini', 'antigravity-cli', 'brain', sessionId) : null, work], startedAt);
        if (pictures.length) yield { type: 'files', files: pictures };
      }
      yield { type: 'usage', tokensIn: tokensIn || undefined, tokensOut: tokensOut || undefined, ...(context ? { context } : {}) };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
      proc.stdin.end();
      if (!closed) setTimeout(() => proc.exitCode === null && proc.kill('SIGTERM'), 1500).unref();
      this.procs.delete(proc);
      server?.close();
      if (sockDir) fs.rmSync(sockDir, { recursive: true, force: true });
      if (work) fs.rmSync(work, { recursive: true, force: true });
      release();
    }
  }

  /** One connection of the bridge script: the token first, then MCP JSON-RPC lines both ways. */
  private bridgeConnection(c: net.Socket, token: string, push: (i: Inbound) => void) {
    let buf = '';
    let trusted = false;
    const send = (o: unknown) => {
      if (!c.destroyed) c.write(`${JSON.stringify(o)}\n`);
    };
    c.on('error', () => {});
    c.on('data', (d: Buffer) => {
      buf += d.toString();
      if (buf.length > 20 * 1024 * 1024) return c.destroy();
      const parts = buf.split('\n');
      buf = parts.pop() ?? '';
      for (const l of parts) {
        if (!l.trim()) continue;
        let msg: Record<string, any>;
        try {
          msg = JSON.parse(l);
        } catch {
          continue;
        }
        if (!trusted) {
          // Only the script this answer started knows the token (a timing-safe compare of equal lengths).
          const given = Buffer.from(String(msg.token ?? ''));
          const want = Buffer.from(token);
          if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return c.destroy();
          trusted = true;
          continue;
        }
        push({ src: 'mcp', msg, send });
      }
    });
  }

  close() {
    for (const id of [...this.logins.keys()]) this.cancelLogin(id);
    for (const p of this.procs) p.kill('SIGTERM');
  }

  /** Removes the CLI from the server: running answers and sign-ins stop, then the whole folder (program, accounts). */
  async uninstall(connectionIds: string[]) {
    if (this.installing) throw conflict('Die Antigravity CLI wird gerade installiert. Bitte warten, bis das abgeschlossen ist.');
    this.close();
    for (const id of connectionIds) await this.logout(id).catch(() => undefined);
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.version = undefined;
    this.lastError = null;
    this.auth.clear();
  }
}

/** At most this many pictures of one run, each at most this big (the file store re-encodes them as WebP). */
export const AGY_IMAGES_MAX = 8;
export const AGY_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * Pictures the CLI made in this run: files in the session's artifact folder and the working folder (not below
 * ".system_generated", two levels deep at most), written since the run began, that really are PNG, JPEG or WebP. Links
 * are not followed. Oldest first, at most `AGY_IMAGES_MAX`.
 */
export function collectAgyImages(dirs: (string | null)[], since: number): { name: string; data: Buffer; from: string }[] {
  const found: { name: string; file: string; at: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      const file = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 2) walk(file, depth + 1);
        continue;
      }
      if (!e.isFile() || !/\.(png|jpe?g|webp)$/i.test(e.name)) continue;
      const st = fs.statSync(file);
      if (st.mtimeMs + 1000 < since || st.size === 0 || st.size > AGY_IMAGE_BYTES) continue;
      found.push({ name: e.name, file, at: st.mtimeMs });
    }
  };
  for (const d of dirs) if (d) walk(d, 0);
  const out: { name: string; data: Buffer; from: string }[] = [];
  for (const f of found.sort((a, b) => a.at - b.at)) {
    if (out.length >= AGY_IMAGES_MAX) break;
    const data = fs.readFileSync(f.file);
    if (!sniffImageType(data) || out.some((o) => o.data.equals(data))) continue;
    // The image tool appends a timestamp ("wal_1795798598928.jpg", G-23): the name the model chose, unique in the run.
    const ext = path.extname(f.name);
    const stem = f.name.slice(0, -ext.length).replace(/_\d{10,}$/, '') || 'bild';
    let name = `${stem}${ext}`;
    for (let n = 2; out.some((o) => o.name.toLowerCase() === name.toLowerCase()); n++) name = `${stem}-${n}${ext}`;
    out.push({ name, data, from: f.name });
  }
  return out;
}

/** The ACP prompt: the conversation as text (like Claude Code), the new question's pictures as image blocks. */
export function promptBlocks(req: StreamRequest): unknown[] {
  const blocks: unknown[] = [{ type: 'text', text: transcriptPrompt(req) }];
  for (const img of req.messages[req.messages.length - 1]?.images ?? []) blocks.push({ type: 'image', mimeType: img.mime, data: img.base64 });
  return blocks;
}

/**
 * A tool call the CLI asks about: one of the bridge's (MCP server "vault"). Only the tool's name counts, never the title
 * or the arguments: with 1.5.18 the title of `run_command` is the command line itself (the model's text, real test
 * 2026-11-27), so "mcp_vault_x; rm -rf /" must not pass. 1.5.18 names MCP tools "mcp_<server>_<tool>".
 */
const BRIDGE_TOOL = /^(?:mcp_vault_|mcp__vault__)[a-z0-9_.-]{1,64}$/i;
/** The name of one of the CLI's own tools: a sub-agent by its own name ("image-generator"), else the tool's. */
export function nativeName(u: Record<string, any>): string {
  const input = (u.rawInput ?? {}) as Record<string, unknown>;
  const sub = [input.subagent, input.subagentName, input.agent, input.name, input.subagent_type].find((v) => typeof v === 'string' && v);
  const tool = [u.name, u.toolName, u._meta?.toolName, u.kind].find((v) => typeof v === 'string' && v);
  return String(sub ?? tool ?? 'werkzeug').replace(/[^\w.-]/g, '').slice(0, 60) || 'werkzeug';
}

export function isBridgeCall(toolCall: unknown): boolean {
  if (!toolCall || typeof toolCall !== 'object') return false;
  const t = toolCall as Record<string, any>;
  if (t.kind === 'execute' || t.kind === 'edit' || t.kind === 'delete' || t.kind === 'move' || t.kind === 'fetch') return false;
  const name = [t.name, t.toolName, t._meta?.toolName].find((v) => typeof v === 'string' && v);
  return typeof name === 'string' && BRIDGE_TOOL.test(name);
}

/**
 * The limits of `/usage` (1.5.18): groups of models ("Gemini Models", "Claude and GPT models"), each with a weekly and a
 * 5-hour bucket ("remaining_fraction", "reset_time"; 1970 = not started). The Gemini group gives the main windows, the
 * others come below as further windows.
 */
export function limitsFromAgyUsage(data: unknown, at = new Date()): AiPlanLimits | null {
  const groups = (data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).groups) ? (data as { groups: unknown[] }).groups : []) as {
    name?: string;
    buckets?: { window?: string; remaining_fraction?: number; reset_time?: string }[];
  }[];
  const win = (b?: { remaining_fraction?: number; reset_time?: string }): AiPlanWindow | null => {
    if (!b || typeof b.remaining_fraction !== 'number') return null;
    const used = Math.round(Math.min(100, Math.max(0, (1 - b.remaining_fraction) * 100)) * 10) / 10;
    const reset = typeof b.reset_time === 'string' && Date.parse(b.reset_time) > 86_400_000 ? new Date(b.reset_time).toISOString() : null;
    return { utilization: used, resetsAt: reset, status: used >= 100 ? 'rejected' : used >= 80 ? 'allowed_warning' : 'allowed' };
  };
  const bucket = (g: (typeof groups)[number], w: string) => (g.buckets ?? []).find((b) => b.window === w);
  const main = groups.find((g) => /gemini/i.test(g.name ?? '')) ?? groups[0];
  if (!main) return null;
  const extra: NonNullable<AiPlanLimits['extra']> = [];
  for (const g of groups) {
    if (g === main) continue;
    const label = /claude|gpt/i.test(g.name ?? '') ? 'Claude/GPT' : (g.name ?? '').slice(0, 40);
    const five = win(bucket(g, '5h'));
    const week = win(bucket(g, 'weekly'));
    if (five) extra.push({ label: `${label}: 5 Stunden`, window: five });
    if (week) extra.push({ label: `${label}: Woche`, window: week });
  }
  return { fiveHour: win(bucket(main, '5h')), sevenDay: win(bucket(main, 'weekly')), ...(extra.length ? { extra } : {}), updatedAt: at.toISOString() };
}

type ConfigOption = { id?: string; category?: string; type?: string; currentValue?: unknown; options?: { value?: string; name?: string }[] | { options?: { value?: string }[] }[] };
const flatOptions = (o: ConfigOption): { value?: string; name?: string }[] =>
  (o.options ?? []).flatMap((x: any) => (Array.isArray(x?.options) ? x.options : [x]));

/**
 * How to choose the model in a new session: a config option of the category "model" (ACP `session/set_config_option`)
 * or the older model list (`session/set_model`). 'missing' when the session lists models but not this one; null when
 * it offers no choice.
 */
export function modelChoice(result: Record<string, any>, model: string): { method: string; params: Record<string, unknown> } | 'missing' | null {
  const opts = (Array.isArray(result.configOptions) ? result.configOptions : []) as ConfigOption[];
  const opt = opts.find((o) => o.category === 'model' || o.id === 'model');
  if (opt) {
    const values = flatOptions(opt);
    const hit = values.find((v) => v.value === model) ?? values.find((v) => v.name?.toLowerCase() === model.toLowerCase());
    if (hit?.value) return { method: 'session/set_config_option', params: { configId: opt.id, value: hit.value } };
  }
  // A model with its level in the id ("gemini-4-neon-high", added by hand or listed so by an older CLI): the full list.
  const models = result.models as { availableModels?: { modelId?: string; name?: string }[] } | undefined;
  if (Array.isArray(models?.availableModels) && models.availableModels.length) {
    const hit = models.availableModels.find((m) => m.modelId === model) ?? models.availableModels.find((m) => m.name?.toLowerCase() === model.toLowerCase());
    if (!hit?.modelId) return 'missing';
    return { method: 'session/set_model', params: { modelId: hit.modelId } };
  }
  return opt ? 'missing' : null;
}

/** The thinking level, when the session offers one (category "thought_level"): off → the lowest, else the chosen. */
export function effortChoice(result: Record<string, any>, req: StreamRequest): { configId: string; value: string } | null {
  if (req.think === null) return null;
  const opts = (Array.isArray(result.configOptions) ? result.configOptions : []) as ConfigOption[];
  const opt = opts.find((o) => o.category === 'thought_level' || o.id === 'effort' || o.id === 'thought_level');
  if (!opt?.id) return null;
  const values = flatOptions(opt).map((v) => v.value).filter((v): v is string => !!v);
  const want = req.think ? (req.effort === 'max' ? 'max' : (req.effort ?? 'high')) : 'low';
  // Not every model has every level (Gemini 3.8 Flash: no "xhigh"): the next lower one it has.
  const order = ['low', 'medium', 'high', 'xhigh', 'max'];
  const value = order.slice(0, order.indexOf(want) + 1).reverse().map((w) => values.find((v) => v === w)).find(Boolean) ?? values.find((v) => v === want);
  return value ? { configId: opt.id, value } : null;
}
