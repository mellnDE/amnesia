// A small pool of worker threads for CPU-heavy work on untrusted input (2.24, F1-01: Office/CSV previews, text of
// uploads, PDF thumbnails). The event loop never waits for the work: every job has a hard time limit (the worker is
// terminated, a late result is dropped), every worker a heap limit, and only a few run at once with a bounded queue.
import { Worker } from 'node:worker_threads';

export interface WorkerPoolOptions {
  /** The worker script and, for TypeScript sources (dev, tests), the loader. */
  script: () => { url: URL; execArgv?: string[] };
  /** Workers running at once. */
  size: number;
  /** Heap of one worker (resourceLimits.maxOldGenerationSizeMb). */
  heapMb: number;
  /** Jobs waiting for a worker at most; more are refused as `busy`. */
  queueMax: number;
  /** An idle worker ends after this long. */
  idleMs?: number;
}

export type WorkerFailure = 'timeout' | 'busy' | 'crash' | 'unavailable';
export type WorkerResult<T> = { ok: true; value: T } | { ok: false; reason: WorkerFailure };

interface Slot {
  worker: Worker;
  busy: boolean;
  /** The script started (an error before that: it cannot run here, `unavailable` – not the input's fault). */
  online: boolean;
  idle?: NodeJS.Timeout;
}

interface Waiting {
  start: (slot: Slot) => void;
  give: (r: WorkerResult<never>) => void;
  timer: NodeJS.Timeout;
}

/**
 * Runs jobs in worker threads. The script answers each message `{ id, input }` with `{ id, value }` (or
 * `{ id, error }`). A job that runs longer than its time ends its worker; one that crashes it (out of memory) gives
 * `crash`; a full queue gives `busy`; a script that cannot start gives `unavailable`.
 */
export class WorkerPool<In, Out> {
  private slots: Slot[] = [];
  private queue: Waiting[] = [];
  private seq = 0;

  constructor(private o: WorkerPoolOptions) {}

  /** Jobs running and waiting (tests, diagnostics). */
  stats() {
    return { running: this.slots.filter((s) => s.busy).length, workers: this.slots.length, waiting: this.queue.length };
  }

  run(input: In, timeoutMs: number): Promise<WorkerResult<Out>> {
    if (timeoutMs <= 0) return Promise.resolve({ ok: false, reason: 'timeout' });
    return new Promise<WorkerResult<Out>>((resolve) => {
      const go = (slot: Slot) => this.exec(slot, input, timeoutMs, resolve);
      const free = this.slots.find((s) => !s.busy);
      if (free) return go(free);
      if (this.slots.length < this.o.size) {
        const slot = this.spawn();
        if (!slot) return resolve({ ok: false, reason: 'unavailable' });
        return go(slot);
      }
      if (this.queue.length >= this.o.queueMax) return resolve({ ok: false, reason: 'busy' });
      // A request never waits longer than its job may run; then it is `busy` (not the input's fault).
      const w: Waiting = {
        start: go,
        give: resolve,
        timer: setTimeout(() => {
          this.queue = this.queue.filter((x) => x !== w);
          resolve({ ok: false, reason: 'busy' });
        }, timeoutMs),
      };
      this.queue.push(w);
    });
  }

  /** Ends every worker (tests, shutdown); waiting jobs get `unavailable`. */
  async close() {
    for (const w of this.queue.splice(0)) {
      clearTimeout(w.timer);
      w.give({ ok: false, reason: 'unavailable' });
    }
    await Promise.all(this.slots.splice(0).map((s) => s.worker.terminate().catch(() => 0)));
  }

  private spawn(): Slot | null {
    let worker: Worker;
    try {
      const { url, execArgv } = this.o.script();
      worker = new Worker(url, { ...(execArgv ? { execArgv } : {}), resourceLimits: { maxOldGenerationSizeMb: this.o.heapMb, maxYoungGenerationSizeMb: 32 } });
    } catch {
      return null;
    }
    worker.unref();
    const slot: Slot = { worker, busy: false, online: false };
    worker.once('online', () => (slot.online = true));
    // A worker that dies on its own (idle end, crash outside a job) leaves the pool.
    worker.on('exit', () => this.drop(slot));
    worker.on('error', () => this.drop(slot));
    this.slots.push(slot);
    return slot;
  }

  private drop(slot: Slot) {
    clearTimeout(slot.idle);
    this.slots = this.slots.filter((s) => s !== slot);
  }

  private exec(slot: Slot, input: In, timeoutMs: number, resolve: (r: WorkerResult<Out>) => void) {
    const { worker } = slot;
    const id = ++this.seq;
    slot.busy = true;
    clearTimeout(slot.idle);
    let done = false;
    const finish = (r: WorkerResult<Out>, kill: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
      if (kill) {
        this.drop(slot);
        void worker.terminate().catch(() => 0);
      } else this.release(slot);
      resolve(r);
    };
    const onMessage = (m: { id?: number; value?: Out; error?: string }) => {
      if (m?.id !== id) return;
      if (m.error !== undefined) finish({ ok: false, reason: 'crash' }, false);
      else finish({ ok: true, value: m.value as Out }, false);
    };
    // Out of memory or an exception outside the handler: the worker is gone.
    const onError = () => finish({ ok: false, reason: slot.online ? 'crash' : 'unavailable' }, true);
    const onExit = () => finish({ ok: false, reason: slot.online ? 'crash' : 'unavailable' }, true);
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }, true), timeoutMs);
    try {
      worker.postMessage({ id, input });
    } catch {
      finish({ ok: false, reason: 'crash' }, true);
    }
  }

  private release(slot: Slot) {
    slot.busy = false;
    const next = this.queue.shift();
    if (next) {
      clearTimeout(next.timer);
      next.start(slot);
      return;
    }
    const idleMs = this.o.idleMs ?? 30_000;
    slot.idle = setTimeout(() => {
      if (!slot.busy) {
        this.drop(slot);
        void slot.worker.terminate().catch(() => 0);
      }
    }, idleMs);
    slot.idle.unref();
  }
}

/**
 * Location of a worker script built next to the server bundle (`dist/<name>.js`, see build.mjs), or its TypeScript
 * source in development and tests. `base` is `import.meta.url` of a module in the same folder as the source.
 */
export function workerScript(base: string, name: string): { url: URL; execArgv?: string[] } {
  return base.endsWith('.ts') ? { url: new URL(`./${name}.ts`, base), execArgv: ['--import', 'tsx'] } : { url: new URL(`./${name}.js`, base) };
}
