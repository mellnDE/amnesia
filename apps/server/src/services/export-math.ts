import { Worker } from 'node:worker_threads';
import { pendingMath, renderMath, mathBudget, type MathJob } from '@vault/markdown';

/** Time for the formulas of one note and the worker's heap (2.19 review: no export can block or crash the server). */
export const EXPORT_MATH_LIMITS = { timeoutMs: 5_000, heapMb: 256 };
/** Formula workers of all exports together (2.24, Q1-10): many exports at once wait instead of n × 256 MB. */
export const EXPORT_MATH_WORKERS = 2;

/** Free places for a worker, shared by every export. */
let freeSlots = EXPORT_MATH_WORKERS;
const slotQueue: (() => void)[] = [];
async function takeSlot(): Promise<void> {
  if (freeSlots > 0) {
    freeSlots--;
    return;
  }
  await new Promise<void>((r) => slotQueue.push(r));
}
function giveSlot(): void {
  const next = slotQueue.shift();
  if (next) next();
  else freeSlots++;
}

/** The worker script: next to the bundle (dist/math-worker.js), or the TypeScript source in development and tests. */
function workerUrl(): { url: URL; execArgv?: string[] } {
  const ts = import.meta.url.endsWith('.ts');
  return ts ? { url: new URL('./math-worker.ts', import.meta.url), execArgv: ['--import', 'tsx'] } : { url: new URL('./math-worker.js', import.meta.url) };
}

/**
 * Renders the formulas of an export in a worker thread: per note at most `timeoutMs`, at most `heapMb` of memory.
 * Formulas not done in time stay source (`.math-pending`), the next note gets a fresh worker. The event loop never
 * waits for KaTeX. One instance per export; `close()` at the end.
 */
export class ExportMath {
  private worker: Worker | null = null;
  /** Without a worker (it did not start): in this thread, with the limits of `renderMath` only. */
  private inline = false;
  /** This export holds one of the EXPORT_MATH_WORKERS places. */
  private slot = false;

  constructor(private limits = EXPORT_MATH_LIMITS) {}

  /** `html` with every job's marker replaced by its formula. */
  async fill(html: string, jobs: MathJob[]): Promise<string> {
    if (!jobs.length) return html;
    const out = await this.render(jobs);
    let result = html;
    jobs.forEach((j, i) => {
      result = result.split(j.marker).join(out[i]);
    });
    return result;
  }

  private async render(jobs: MathJob[]): Promise<string[]> {
    const out = jobs.map((j) => pendingMath(j.tex, j.display).html);
    if (this.inline) {
      const budget = mathBudget();
      return jobs.map((j) => renderMath(j.tex, j.display, budget, j.prefix).html);
    }
    // At most EXPORT_MATH_WORKERS workers in all exports (Q1-10): an export keeps its place (and worker) from note to
    // note while nobody waits for one.
    if (!this.slot) {
      await takeSlot();
      this.slot = true;
    }
    let worker: Worker;
    try {
      worker = this.worker ??= this.spawn();
    } catch {
      this.release();
      this.inline = true;
      return this.render(jobs);
    }
    await new Promise<void>((resolve) => {
      let timer: NodeJS.Timeout;
      const finish = (kill: boolean) => {
        clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        if (kill) {
          void worker.terminate();
          this.worker = null;
        }
        resolve();
      };
      const onMessage = (m: { i?: number; html?: string; done?: boolean }) => {
        if (m.done) finish(false);
        else if (typeof m.i === 'number' && typeof m.html === 'string') out[m.i] = m.html;
      };
      // Out of memory or a crash: what is done stays, the rest is source.
      const onError = () => finish(true);
      const onExit = () => finish(true);
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);
      timer = setTimeout(() => finish(true), this.limits.timeoutMs);
      worker.postMessage(jobs.map(({ tex, display, prefix }) => ({ tex, display, prefix })));
    });
    if (slotQueue.length) this.release();
    return out;
  }

  /** Ends the worker and gives its place to a waiting export. */
  private release(): void {
    void this.worker?.terminate();
    this.worker = null;
    if (this.slot) {
      this.slot = false;
      giveSlot();
    }
  }

  private spawn(): Worker {
    const { url, execArgv } = workerUrl();
    return new Worker(url, { ...(execArgv ? { execArgv } : {}), resourceLimits: { maxOldGenerationSizeMb: this.limits.heapMb, maxYoungGenerationSizeMb: 32 } });
  }

  close(): void {
    this.release();
  }
}
