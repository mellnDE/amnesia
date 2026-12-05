import { parentPort } from 'node:worker_threads';
import { evaluateBaseView, type BaseViewJob } from './bases-view.js';

/**
 * Worker of the server-side base views (2.24, Q1-01/Q1-02, see bases-runner.ts): evaluates one view per message
 * and answers with plain rows. Runs with a memory limit; the main thread ends it when a view takes too long.
 */
parentPort?.on('message', (job: BaseViewJob) => {
  let out;
  try {
    out = evaluateBaseView(job);
  } catch (e) {
    out = { ok: false as const, error: (e as Error)?.message || 'Die Ansicht konnte nicht ausgewertet werden' };
  }
  parentPort!.postMessage(out);
});
