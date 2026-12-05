// Text of a PDF (unpdf, pure JavaScript). Runs in the preview worker (preview-worker.ts, F1-01): a crafted PDF ties
// up a worker thread, never the server.

const PDF_MAX_PAGES = 500;
const PDF_MAX_CHARS = 2_000_000;
const PDF_TEXT_MS = 30_000;

/** The text of a PDF page by page with limits; '' when it has no text layer (scans, pictures). Throws when unreadable. */
export async function pdfPlainText(data: Uint8Array, ms = PDF_TEXT_MS): Promise<string> {
  const deadline = Date.now() + ms;
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(data));
  try {
    const parts: string[] = [];
    let length = 0;
    for (let i = 1; i <= Math.min(pdf.numPages, PDF_MAX_PAGES) && length < PDF_MAX_CHARS; i++) {
      if (Date.now() > deadline) break;
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = content.items.map((it) => ('str' in it ? it.str : '')).join(' ');
      parts.push(text);
      length += text.length;
    }
    return parts.join('\n').trim().slice(0, PDF_MAX_CHARS);
  } finally {
    void pdf.cleanup().catch?.(() => undefined);
  }
}
