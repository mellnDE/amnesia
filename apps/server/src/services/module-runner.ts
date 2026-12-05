import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { HttpError } from '../errors.js';
import type { ModuleProxy } from './module-proxy.js';

/**
 * 2.37: Client of the isolated module backend runner (`docker/module-runner/runner.mjs`).
 * Speaks over a Unix socket (`MODULE_RUNNER_SOCKET`), passes module files + invocation context,
 * and issues ephemeral `ModuleProxy` grants when the module has `net:<host>` permissions.
 */

export interface ModuleRunnerStatus {
  configured: boolean;
  ok: boolean;
  node?: string;
  isolation?: 'uid' | 'none';
  error?: string;
}

export interface ModuleInvokeOptions {
  moduleId: string;
  revision: string;
  entry: string;
  moduleDir: string;
  method: string;
  payload: unknown;
  userId: string;
  allowedHosts: string[];
  timeoutMs?: number;
}

export class ModuleRunnerError extends HttpError {}

const STATUS_TTL_MS = 30_000;
const MAX_MODULE_BYTES = 20 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

function isExcludedFile(name: string): boolean {
  if (name.startsWith('.')) return true;
  const lower = name.toLowerCase();
  return lower === 'module.json' || lower === 'module.sig' || lower.endsWith('.map');
}

async function readModuleFiles(moduleDir: string): Promise<{ path: string; data: string }[]> {
  const files: { path: string; data: string }[] = [];
  let totalBytes = 0;

  async function walk(absDir: string, relPrefix: string) {
    const entries = await fsp.readdir(absDir, { withFileTypes: true });
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (isExcludedFile(entry.name)) continue;
      const abs = path.join(absDir, entry.name);
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        await walk(abs, rel);
      } else if (entry.isFile()) {
        const buf = await fsp.readFile(abs);
        totalBytes += buf.length;
        if (totalBytes > MAX_MODULE_BYTES) {
          throw new ModuleRunnerError(413, 'too_large', 'Das Modul ist zu groß für die Ausführung (höchstens 20 MB)');
        }
        files.push({ path: rel, data: buf.toString('base64') });
      }
    }
  }

  await walk(moduleDir, '');
  return files;
}

export class ModuleRunnerService {
  private last: { at: number; status: ModuleRunnerStatus } | null = null;

  constructor(
    readonly socket: string | null,
    private readonly proxy: ModuleProxy | null = null,
  ) {}

  async start(): Promise<void> {
    if (this.proxy) await this.proxy.start();
  }

  private request<T>(method: string, reqPath: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<{ status: number; body: T }> {
    return new Promise((resolve, reject) => {
      if (!this.socket) {
        return reject(new ModuleRunnerError(503, 'runner_unavailable', 'Kein Modul-Runner eingerichtet'));
      }
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const failed = (e: Error) => {
        if (e instanceof ModuleRunnerError || e.name === 'AbortError') return reject(e);
        const code = (e as NodeJS.ErrnoException).code ?? e.message;
        reject(new ModuleRunnerError(503, 'runner_unavailable', `Modul-Runner nicht erreichbar (${code})`));
      };
      const req = http.request(
        {
          socketPath: this.socket,
          path: reqPath,
          method,
          headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {},
          timeout: timeoutMs,
          signal,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('error', failed);
          res.on('close', () => {
            if (!res.complete) failed(new ModuleRunnerError(503, 'runner_unavailable', 'Die Antwort des Modul-Runners brach ab'));
          });
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as T });
            } catch {
              reject(new ModuleRunnerError(502, 'runner_error', 'Ungültige Antwort des Modul-Runners'));
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new ModuleRunnerError(504, 'timeout', 'Der Modul-Runner antwortet nicht')));
      req.on('error', failed);
      if (payload) req.write(payload);
      req.end();
    });
  }

  /** Whether the module runner answers (cached for 30 s when healthy, 2 s when down; `fresh` asks again). */
  async status(fresh = false): Promise<ModuleRunnerStatus> {
    if (!this.socket) return { configured: false, ok: false };
    const ttl = this.last?.status.ok ? STATUS_TTL_MS : 2_000;
    if (!fresh && this.last && Date.now() - this.last.at < ttl) return this.last.status;
    let status: ModuleRunnerStatus;
    try {
      const r = await this.request<{ ok: boolean; node?: string; isolation?: 'uid' | 'none' }>('GET', '/health', undefined, 3000);
      status = {
        configured: true,
        ok: r.status === 200 && !!r.body.ok,
        node: r.body.node,
        isolation: r.body.isolation,
      };
    } catch (e) {
      status = { configured: true, ok: false, error: (e as Error).message };
    }
    this.last = { at: Date.now(), status };
    return status;
  }

  /** Last known runner availability without asking. */
  known(): boolean {
    return !!this.last?.status.ok;
  }

  /** Invokes a module's backend entry point in the isolated runner container and returns its result. */
  async invoke(opts: ModuleInvokeOptions, signal?: AbortSignal): Promise<unknown> {
    if (!this.socket) {
      throw new ModuleRunnerError(503, 'runner_unavailable', 'Kein Modul-Runner eingerichtet');
    }
    const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, 500), 30_000);
    const files = await readModuleFiles(opts.moduleDir);

    const grant = opts.allowedHosts.length > 0 && this.proxy?.listening && this.proxy.socketPath
      ? this.proxy.issue(opts.moduleId, opts.allowedHosts, timeoutMs + 5000)
      : null;

    try {
      const r = await this.request<{ ok: boolean; result?: unknown; ms?: number; error?: string; code?: string; status?: number }>(
        'POST',
        '/invoke',
        {
          moduleId: opts.moduleId,
          revision: opts.revision,
          entry: opts.entry,
          files,
          method: opts.method,
          payload: opts.payload,
          user: { opaqueId: opts.userId },
          timeoutMs,
          ...(grant && this.proxy?.socketPath ? { proxySocket: this.proxy.socketPath, proxyToken: grant.token } : {}),
        },
        timeoutMs + 10_000,
        signal,
      );

      if (r.status !== 200 || !r.body.ok) {
        const status = r.body.status ?? (r.status >= 400 ? r.status : 502);
        const code = r.body.code ?? 'module_error';
        const message = r.body.error ?? `Modul-Runner-Fehler (${r.status})`;
        throw new ModuleRunnerError(status, code, message);
      }

      this.last = this.last?.status.ok ? { at: Date.now(), status: this.last.status } : null;
      return r.body.result ?? null;
    } finally {
      grant?.revoke();
    }
  }

  /** Best-effort eviction of any active runs for `moduleId` (on update, disable, uninstall). */
  async evict(moduleId: string): Promise<void> {
    if (!this.socket) return;
    try {
      await this.request('POST', '/evict', { moduleId }, 3000);
    } catch {
      // best effort
    }
  }

  async close(): Promise<void> {
    await this.proxy?.close();
  }
}
