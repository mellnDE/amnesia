import { parentPort } from 'node:worker_threads';
import { mathBudget, renderMath, type MathJob } from '@vault/markdown';

/**
 * Worker of the export's formulas (2.19, see export-math.ts): renders the formulas of one note and answers each one
 * right away, so whatever is done when the time runs out is kept. Runs with a memory limit; the main thread ends it
 * when a note takes too long.
 */
parentPort?.on('message', (jobs: Pick<MathJob, 'tex' | 'display' | 'prefix'>[]) => {
  const budget = mathBudget();
  jobs.forEach((j, i) => parentPort!.postMessage({ i, html: renderMath(j.tex, j.display, budget, j.prefix).html }));
  parentPort!.postMessage({ done: true });
});
