import { parentPort } from 'node:worker_threads';
import { runExportRenderJob, type ExportRenderJob } from './export-render.js';

/**
 * Worker of the export's Markdown rendering (2.24, R2-P02; see export-render.ts): one render pass of a large note per
 * message. Runs with a heap limit; the main thread terminates it when a pass takes too long, so a large note never
 * blocks the server.
 */
parentPort?.on('message', (m: { id: number; input: ExportRenderJob }) => {
  try {
    parentPort!.postMessage({ id: m.id, value: runExportRenderJob(m.input) });
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : 'error' });
  }
});
