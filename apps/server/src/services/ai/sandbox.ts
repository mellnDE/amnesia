import http from 'node:http';

/**
 * Client of the sandbox container (2.14, `docker/sandbox/runner.py`): runs the scripts of skills without network, in a
 * fresh folder per run. The server reaches it over a Unix socket in a volume the two containers share
 * (`SANDBOX_SOCKET`); without it scripts are off.
 */

export interface SandboxStatus {
  configured: boolean;
  ok: boolean;
  python?: string;
  tools?: string[];
  /** What the runner can do beyond skill scripts (`workspace`, `inputs`: code runs of the model). */
  features?: string[];
  /** Installed Python packages (names). */
  packages?: string[];
  error?: string;
}

export interface SandboxFile {
  path: string;
  data: Buffer | Uint8Array;
}

export interface SandboxRun {
  exitCode: number | null;
  timedOut: boolean;
  ms: number;
  stdout: string;
  stderr: string;
  /** `changed`: new or different after the run (only with a workspace; else every output is new). */
  outputs: { path: string; size: number; data: Buffer; changed: boolean }[];
  /** Not every file of the folder fit into the answer (limits of the runner). */
  truncated: boolean;
}

export class SandboxError extends Error {}

/** How long a known state of the sandbox is trusted. */
const STATUS_TTL_MS = 30_000;

export class Sandbox {
  private last: { at: number; status: SandboxStatus } | null = null;

  constructor(readonly socket: string | null) {}

  private request<T>(method: string, path: string, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<{ status: number; body: T }> {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new SandboxError('Keine Sandbox eingerichtet'));
      const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
      const failed = (e: Error) => reject(e instanceof SandboxError || e.name === 'AbortError' ? e : new SandboxError(`Sandbox nicht erreichbar (${(e as NodeJS.ErrnoException).code ?? e.message})`));
      const req = http.request(
        { socketPath: this.socket, path, method, headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}, timeout: timeoutMs, signal },
        (res) => {
          const chunks: Buffer[] = [];
          // Cut off while answering (stop, timeout, runner gone): an unheard 'error' would end the whole server (X-12).
          res.on('error', failed);
          res.on('close', () => {
            if (!res.complete) failed(new SandboxError('Die Antwort der Sandbox brach ab'));
          });
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            try {
              resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as T });
            } catch {
              reject(new SandboxError('Ungültige Antwort der Sandbox'));
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new SandboxError('Die Sandbox antwortet nicht')));
      req.on('error', failed);
      if (payload) req.write(payload);
      req.end();
    });
  }

  /** Whether the sandbox answers (cached for a while; `fresh` asks again). */
  async status(fresh = false): Promise<SandboxStatus> {
    if (!this.socket) return { configured: false, ok: false };
    if (!fresh && this.last && Date.now() - this.last.at < STATUS_TTL_MS) return this.last.status;
    let status: SandboxStatus;
    try {
      const r = await this.request<{ ok: boolean; python?: string; tools?: string[]; features?: string[]; packages?: string[] }>('GET', '/health', undefined, 3000);
      status = { configured: true, ok: r.status === 200 && r.body.ok, python: r.body.python, tools: r.body.tools, features: r.body.features ?? [], packages: r.body.packages ?? [] };
    } catch (e) {
      status = { configured: true, ok: false, error: (e as Error).message };
    }
    this.last = { at: Date.now(), status };
    return status;
  }

  /** The last known state without asking (for the client config). */
  known(): boolean {
    return !!this.last?.status.ok;
  }

  /**
   * Runs `script` of the given files with arguments and input; outputs are what it wrote into its folder. With
   * `workspace` the folder starts with those files (a chat's folder) and every file comes back, marked `changed`;
   * `inputs` lie read-only under ./dateien/.
   */
  async run(
    input: { files: SandboxFile[]; script: string; args: string[]; stdin: string; timeoutMs: number; workspace?: SandboxFile[]; inputs?: SandboxFile[] },
    signal?: AbortSignal,
  ): Promise<SandboxRun> {
    const b64 = (list: SandboxFile[]) => list.map((f) => ({ path: f.path, data: (Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength)).toString('base64') }));
    const r = await this.request<Omit<SandboxRun, 'outputs' | 'truncated'> & { error?: string; truncated?: boolean; outputs?: { path: string; size: number; data: string; changed?: boolean }[] }>(
      'POST',
      '/run',
      {
        files: b64(input.files),
        script: input.script,
        args: input.args,
        stdin: input.stdin,
        timeoutMs: input.timeoutMs,
        ...(input.workspace ? { workspace: b64(input.workspace) } : {}),
        ...(input.inputs?.length ? { inputs: b64(input.inputs) } : {}),
      },
      input.timeoutMs + 15_000,
      signal,
    );
    if (r.status !== 200) throw new SandboxError(r.body.error ?? `Sandbox-Fehler (${r.status})`);
    // It answered: a known good state stays fresh; else the next status() asks (and learns the packages).
    this.last = this.last?.status.ok ? { at: Date.now(), status: this.last.status } : null;
    return { ...r.body, truncated: !!r.body.truncated, outputs: (r.body.outputs ?? []).map((o) => ({ path: o.path, size: o.size, data: Buffer.from(o.data, 'base64'), changed: o.changed ?? true })) };
  }
}
