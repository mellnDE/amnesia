/**
 * Is a connection's server there at all? (2.24, R2-01)
 *
 * Short requests (task model: titles, sorting and learning memories, follow-ups, search queries, goal checks; text
 * actions) used to wait for the operating system's connect timeout when the host was gone – about 10 s each with a
 * local Ollama switched off – and then failed silently. Before such a request a plain TCP connect with a short limit
 * says whether anyone listens; the answer is remembered (reachable: 60 s, not reachable: 15 s), so a run of tasks
 * fails at once instead of 10 s each. The answer's own timeout (45 s and more) stays as it was: a slow model that
 * accepts the connection is not cut off. Nothing switches to another model (data stays local, user decision).
 *
 * The admin sees the last result for the task model (`GET /admin/ai/task-model-status`).
 */
import net from 'node:net';
import { ProviderError } from './providers.js';

export interface ReachState {
  reachable: boolean;
  /** When it was checked (ms). */
  at: number;
  /** Error code or message of a failed check. */
  error?: string;
}

export type Connector = (host: string, port: number, timeoutMs: number) => Promise<void>;

/** A TCP connect to host:port within `timeoutMs` (rejects with the error code, or `ETIMEDOUT`). */
export const tcpConnect: Connector = (host, port, timeoutMs) =>
  new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const done = (err?: Error) => {
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on('error', () => undefined);
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };
    const timer = setTimeout(() => done(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' })), timeoutMs);
    socket.once('connect', () => done());
    socket.once('error', (e) => done(e));
  });

/** Host and port of an http(s) base URL, or null (no URL, other scheme). */
export function hostPort(baseUrl: string | null | undefined): { host: string; port: number } | null {
  if (!baseUrl) return null;
  try {
    const u = new URL(baseUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return { host, port: u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80 };
  } catch {
    return null;
  }
}

export class Reachability {
  private states = new Map<string, ReachState>();
  private pending = new Map<string, Promise<ReachState>>();

  constructor(
    private o: { connectMs?: number; okMs?: number; failMs?: number; connect?: Connector; now?: () => number } = {},
  ) {}

  private get now() {
    return this.o.now ?? Date.now;
  }

  /** The last result for a connection (null: never checked). */
  state(key: string): ReachState | null {
    return this.states.get(key) ?? null;
  }

  /** Checks (or takes the remembered result); never throws. */
  async check(key: string, baseUrl: string | null | undefined, fresh = false): Promise<ReachState | null> {
    const hp = hostPort(baseUrl);
    if (!hp) return null;
    const known = this.states.get(key);
    const age = known ? this.now() - known.at : Infinity;
    if (!fresh && known && age < (known.reachable ? (this.o.okMs ?? 60_000) : (this.o.failMs ?? 15_000))) return known;
    let p = this.pending.get(key);
    if (!p) {
      p = (this.o.connect ?? tcpConnect)(hp.host, hp.port, this.o.connectMs ?? 2500)
        .then((): ReachState => ({ reachable: true, at: this.now() }))
        .catch((e: { code?: string; message?: string }): ReachState => ({ reachable: false, at: this.now(), error: e?.code ?? e?.message ?? 'error' }))
        .then((s) => {
          this.states.set(key, s);
          this.pending.delete(key);
          return s;
        });
      this.pending.set(key, p);
    }
    return p;
  }

  /** Throws a `ProviderError` right away when the connection's server does not accept connections. */
  async ensure(key: string, baseUrl: string | null | undefined): Promise<void> {
    const s = await this.check(key, baseUrl);
    if (s && !s.reachable) throw new ProviderError(`Verbindung fehlgeschlagen: ${s.error ?? 'nicht erreichbar'}`);
  }

  /** A request over the connection went through: reachable (keeps the next check away). */
  noteOk(key: string) {
    this.states.set(key, { reachable: true, at: this.now() });
  }

  forget(key: string) {
    this.states.delete(key);
  }
}
