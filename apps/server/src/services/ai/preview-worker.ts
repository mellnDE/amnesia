import { parentPort } from 'node:worker_threads';
import { previewInline, type PreviewJob } from './file-preview.js';
import { pdfSvg } from './file-thumb.js';
import { pdfPlainText } from './pdf-text.js';

/**
 * Worker of the file conversions (2.24, F1-01; see runPreviewJob in file-preview.ts): Office/csv previews, the text
 * of PDFs and the first page of a PDF for thumbnails. Runs with a heap limit; the main thread terminates it when a
 * job takes too long, so a crafted file never blocks the server.
 */
parentPort?.on('message', async (m: { id: number; input: PreviewJob }) => {
  const job = m.input;
  const data = Buffer.from(job.data.buffer, job.data.byteOffset, job.data.byteLength);
  const deadline = Date.now() + job.ms;
  try {
    let value: unknown;
    if (job.op === 'preview') value = await previewInline({ data, name: job.name, mime: job.mime, kind: job.kind }, deadline);
    else if (job.op === 'pdfText') value = await pdfPlainText(data, job.ms);
    else value = await pdfSvg(data, deadline);
    parentPort!.postMessage({ id: m.id, value });
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: e instanceof Error ? e.message : 'error' });
  }
});
