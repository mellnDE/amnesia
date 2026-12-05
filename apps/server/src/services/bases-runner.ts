import { Worker } from 'node:worker_threads';
import { evaluateBaseView, type BaseViewJob, type BaseViewOutput } from './bases-view.js';

/** Time and heap of one server-side base view, and how many run at once (2.24, Q1-01/Q1-02). */
export const BASES_WORKER_LIMITS = { timeoutMs: 5_000, heapMb: 256, workers: 2 };

/** The worker script: next to the bundle (dist/bases-worker.js), or the TypeScript source in development and tests. */
function workerUrl(): { url: URL; execArgv?: string[] } {
  const ts = import.meta.url.endsWith('.ts');
  return ts ? { url: new URL('./bases-worker.ts', import.meta.url), execArgv: ['--import', 'tsx'] } : { url: new URL('./bases-worker.js', import.meta.url) };
}

/**
 * Inline like in a worker: on a copy. The job's notes are the indexer's cached, frozen data (R2-P07), shared by every
 * request – the evaluator gets its own objects, as the worker gets them through `postMessage`.
 */
const evaluateInline = (job: BaseViewJob): BaseViewOutput => evaluateBaseView(structuredClone(job));

/**
 * Evaluates base views off the event loop: at most `workers` worker threads, each with `heapMb` of memory and
 * `timeoutMs` per view. A view that runs too long or out of memory ends its worker (a fresh one starts with the next
 * view) and becomes an error for this source only – the server keeps answering everyone else. Without workers (they
 * did not start) the view runs inline, still bounded by the evaluator's step budget.
 */
export class BasesRunner {
  private idle: Worker[] = [];
  private busy = 0;
  private waiting: (() => void)[] = [];
  private inline = false;

  constructor(private limits = BASES_WORKER_LIMITS) {}

  async run(job: BaseViewJob): Promise<BaseViewOutput> {
    if (this.inline) return evaluateInline(job);
    if (this.busy >= this.limits.workers) await new Promise<void>((r) => this.waiting.push(r));
    this.busy++;
    let worker: Worker;
    try {
      worker = this.idle.pop() ?? this.spawn();
    } catch {
      this.release();
      this.inline = true;
      return evaluateInline(job);
    }
    try {
      const { out, healthy } = await this.post(worker, job);
      if (healthy) this.idle.push(worker);
      else void worker.terminate();
      return out;
    } finally {
      this.release();
    }
  }

  private release(): void {
    this.busy--;
    this.waiting.shift()?.();
  }

  private post(worker: Worker, job: BaseViewJob): Promise<{ out: BaseViewOutput; healthy: boolean }> {
    return new Promise((resolve) => {
      const finish = (out: BaseViewOutput, healthy: boolean) => {
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        resolve({ out, healthy });
      };
      const onMessage = (m: BaseViewOutput) => finish(m, true);
      // Out of memory or a crash: only this source fails.
      const onError = () => finish({ ok: false, error: 'Die Ansicht braucht zu viel Speicher und wurde abgebrochen' }, false);
      const onExit = () => finish({ ok: false, error: 'Die Ansicht wurde abgebrochen' }, false);
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      const timer = setTimeout(() => finish({ ok: false, error: `Die Ansicht braucht zu lange (mehr als ${Math.round(this.limits.timeoutMs / 1000)} s) und wurde abgebrochen` }, false), this.limits.timeoutMs);
      worker.postMessage(job);
    });
  }

  private spawn(): Worker {
    const { url, execArgv } = workerUrl();
    const w = new Worker(url, { ...(execArgv ? { execArgv } : {}), resourceLimits: { maxOldGenerationSizeMb: this.limits.heapMb, maxYoungGenerationSizeMb: 32 } });
    // An idle worker must not keep the process alive; a late error of a finished worker is not a crash.
    w.unref();
    w.on('error', () => {});
    return w;
  }

  close(): void {
    for (const w of this.idle) void w.terminate();
    this.idle = [];
  }
}

/** One runner for the whole server. */
let shared: BasesRunner | null = null;
export function basesRunner(): BasesRunner {
  return (shared ??= new BasesRunner());
}
