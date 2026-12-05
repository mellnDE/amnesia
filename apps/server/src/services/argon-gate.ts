import { hash, verify } from '@node-rs/argon2';
import { HttpError } from '../errors.js';

/**
 * argon2 runs in the libuv thread pool, which every file access shares. Without a bound, a flood of logins (A1-02)
 * occupies all threads and the whole server stalls. Every argon2 call of the server goes through this gate: at most
 * `concurrency` at a time, a bounded queue, and a wait limit; beyond that the request is refused with 429.
 */
export class ArgonGate {
  private active = 0;
  private queue: { start: () => void; timer: NodeJS.Timeout }[] = [];

  constructor(
    readonly concurrency = 2,
    readonly maxQueue = 32,
    readonly maxWaitMs = 10_000,
  ) {}

  /** Number of running plus waiting calls (tests, measurements). */
  get load(): number {
    return this.active + this.queue.length;
  }

  private busy(): HttpError {
    return new HttpError(429, 'rate_limited', 'Der Server ist gerade ausgelastet. Bitte gleich noch einmal versuchen.');
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      if (this.queue.length >= this.maxQueue) throw this.busy();
      await new Promise<void>((resolve, reject) => {
        const entry = {
          start: () => {
            clearTimeout(entry.timer);
            resolve();
          },
          timer: setTimeout(() => {
            const i = this.queue.indexOf(entry);
            if (i >= 0) this.queue.splice(i, 1);
            reject(this.busy());
          }, this.maxWaitMs),
        };
        this.queue.push(entry);
      });
    } else this.active++;
    try {
      return await fn();
    } finally {
      // Hand the slot straight to the next waiter (the count stays), else free it.
      const next = this.queue.shift();
      if (next) next.start();
      else this.active--;
    }
  }

  verify(hashed: string, password: string): Promise<boolean> {
    return this.run(() => verify(hashed, password).catch(() => false));
  }

  hash(password: string): Promise<string> {
    return this.run(() => hash(password));
  }
}

/** The process-wide gate (one thread pool per process). */
export const argon = new ArgonGate(Math.max(1, Number(process.env.ARGON_CONCURRENCY ?? 2) || 2));
