import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut } from 'lucide-react';
import { t } from '@vault/shared';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { api } from '../../../lib/connection';
import { clampZoom, pageAt, ZOOM_STEPS } from './pdf-logic';

/** pdf.js with its worker (bundled by Vite, served from the app's origin: CSP worker-src 'self'). */
async function loadPdfJs() {
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

/** Pages kept as placeholders at most (a huge PDF still scrolls; beyond this only the download). */
const MAX_PAGES = 1000;

/**
 * A PDF drawn page by page with pdf.js (2.23): the bytes come through the API (cookie or bearer token, so the native
 * apps work too), a page is drawn when it scrolls near, white like paper in both themes. Page counter, zoom.
 */
export function PdfView({ path, onError }: { path: string; onError: () => void }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(1);
  const [input, setInput] = useState('1');
  const [width, setWidth] = useState(0);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    let task: { destroy: () => Promise<void> } | null = null;
    void (async () => {
      try {
        const [pdfjs, { blob }] = await Promise.all([loadPdfJs(), api.blob(path)]);
        const data = new Uint8Array(await blob.arrayBuffer());
        // No scripts, no XFA forms, nothing fetched by the worker: the file is only drawn.
        const loading = pdfjs.getDocument({ data, enableXfa: false, useWorkerFetch: false, stopAtErrors: false });
        task = loading;
        if (!alive) return void loading.destroy();
        const d = await loading.promise;
        const first = (await d.getPage(1)).getViewport({ scale: 1 });
        if (!alive) return;
        setSize({ w: first.width, h: first.height });
        setDoc(d);
      } catch {
        if (alive) onError();
      }
    })();
    return () => {
      alive = false;
      void task?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  // The width of the panel: a page at 100 % fills it (minus the desk's margin).
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const count = Math.min(doc?.numPages ?? 0, MAX_PAGES);
  const fit = size && width ? Math.max(0.2, (width - 48) / size.w) : 1;
  const scale = fit * zoom;

  const onScroll = () => {
    const el = body.current;
    if (!el || !count) return;
    const tops = [...el.querySelectorAll<HTMLElement>('.ai-fp-pdf-page')].map((p) => p.offsetTop - el.offsetTop);
    const n = pageAt(tops, el.scrollTop + 40) + 1;
    if (n !== page) {
      setPage(n);
      setInput(String(n));
    }
  };
  const go = (n: number) => {
    const target = Math.min(count, Math.max(1, n));
    setPage(target);
    setInput(String(target));
    body.current?.querySelectorAll<HTMLElement>('.ai-fp-pdf-page')[target - 1]?.scrollIntoView({ block: 'start' });
  };
  const step = (dir: 1 | -1) => setZoom((z) => clampZoom(z, dir));

  return (
    <>
      <div className="ai-preview-bar ai-fp-pdfbar">
        <button type="button" className="icon-btn small" title={t('Vorherige Seite')} aria-label={t('Vorherige Seite')} disabled={page <= 1} onClick={() => go(page - 1)}>
          <ChevronLeft size={15} />
        </button>
        <span className="ai-fp-pagenum">
          <input
            className="input"
            value={input}
            inputMode="numeric"
            aria-label={t('Seite')}
            onChange={(e) => setInput(e.target.value.replace(/\D/g, ''))}
            onKeyDown={(e) => {
              if (e.key === 'Enter') go(Number(input) || 1);
            }}
            onBlur={() => setInput(String(page))}
          />
          / {count || '…'}
        </span>
        <button type="button" className="icon-btn small" title={t('Nächste Seite')} aria-label={t('Nächste Seite')} disabled={page >= count} onClick={() => go(page + 1)}>
          <ChevronRight size={15} />
        </button>
        <span className="spacer" />
        <button type="button" className="icon-btn small" title={t('Verkleinern')} aria-label={t('Verkleinern')} disabled={zoom <= ZOOM_STEPS[0]} onClick={() => step(-1)}>
          <ZoomOut size={15} />
        </button>
        <button type="button" className="btn small ghost ai-fp-zoom" title={t('Auf Breite zurücksetzen')} onClick={() => setZoom(1)}>
          {Math.round(zoom * 100)} %
        </button>
        <button type="button" className="icon-btn small" title={t('Vergrößern')} aria-label={t('Vergrößern')} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => step(1)}>
          <ZoomIn size={15} />
        </button>
      </div>
      <div ref={body} className={`ai-preview-body ai-fp-desk ai-fp-pdf ${doc ? '' : 'is-loading'}`} onScroll={onScroll} tabIndex={0} aria-label={t('PDF-Seiten')}>
        {!doc || !size ? (
          <span>{t('Lädt …')}</span>
        ) : (
          Array.from({ length: count }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} scale={scale} guess={size} root={body} />)
        )}
      </div>
    </>
  );
}

/** One page: a placeholder of its size, drawn once it comes near the visible area (and again after zooming). */
function PdfPage({ doc, n, scale, guess, root }: { doc: PDFDocumentProxy; n: number; scale: number; guess: { w: number; h: number }; root: React.RefObject<HTMLDivElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(n <= 2);
  const [dims, setDims] = useState(guess);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { root: root.current, rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [root]);

  useEffect(() => {
    if (!near) return;
    let task: RenderTask | null = null;
    let alive = true;
    void (async () => {
      try {
        const p = await doc.getPage(n);
        if (!alive || !canvas.current) return;
        const base = p.getViewport({ scale: 1 });
        setDims({ w: base.width, h: base.height });
        const vp = p.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const c = canvas.current;
        c.width = Math.floor(vp.width * dpr);
        c.height = Math.floor(vp.height * dpr);
        task = p.render({ canvas: c, viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
        await task.promise;
      } catch {
        // Cancelled (zoomed again, closed) or a broken page: it stays white.
      }
    })();
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [near, doc, n, scale]);

  return (
    <div ref={box} className="ai-fp-pdf-page" style={{ width: Math.round(dims.w * scale), height: Math.round(dims.h * scale) }} aria-label={t('Seite {n}', { n })} role="img">
      <canvas ref={canvas} />
    </div>
  );
}
