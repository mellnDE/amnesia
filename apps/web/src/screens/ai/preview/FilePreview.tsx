import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ChevronDown, ChevronUp, Copy, Download, ExternalLink, Info, Maximize2, Minimize2, WrapText, X } from 'lucide-react';
import { locale, t, tn, type AiFilePreview, type AiPreviewSheet } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';
import { download, openExternal } from '../../../lib/util';
import { copyText } from '../../../workspace/EditorMenu';
import { ResizeHandle } from '../../../components/ResizeHandle';
import { SIDEBAR_WIDTHS } from '../../../lib/sidebar-width';
import { focusables, trapTarget } from '../../../lib/a11y';
import { AiMarkdown } from '../Markdown';
import { useBlobUrl } from '../images/urls';
import { useImageUi } from '../images/ui';
import { FileIcon } from './FileIcon';
import { codeLines } from './highlight';
import { columnName, fileMeta, formatOf, looksLikeHeader, noPreviewText, safeTabType } from './kinds';
import { PdfView } from './PdfView';
import { closePreview, fetchPreview, previewBytesPath, previewKey, toggleFull, usePreview, type PreviewTarget } from './store';

const num = (n: number) => n.toLocaleString(locale());

/**
 * The file preview (2.23, Paket C): head with name, type and size and the actions (download, new tab, full screen,
 * close), a quiet bar with what the kind needs, the content. `panel` sits right of the chat (drag its edge),
 * `overlay` lies over the page; below 800 px both cover the screen with a back arrow. Esc closes.
 */
export default function FilePreview({ target, variant }: { target: PreviewTarget; variant: 'panel' | 'overlay' }) {
  const full = usePreview((s) => s.full);
  const overlay = variant === 'overlay' || full;
  const [preview, setPreview] = useState<AiFilePreview | null>(null);
  const key = previewKey(target);
  const root = useRef<HTMLElement>(null);
  const image = formatOf(target) === 'image';

  useEffect(() => {
    let alive = true;
    setPreview(image ? { kind: 'image' } : null);
    if (image) return;
    fetchPreview(target)
      .then((p) => alive && setPreview(p))
      .catch((e) => {
        if (!alive) return;
        toastError(e);
        setPreview({ kind: 'none', reason: 'error' });
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Esc closes – not while a dialog, a menu or the lightbox lies above. Tab stays inside while the preview covers the
  // page (overlay, full screen, or a phone where the panel fills the screen).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.modal-backdrop, .context-menu, .spotlight') || useImageUi.getState().lightbox) return;
      if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const box = root.current;
        if (!box || !(box.classList.contains('is-overlay') || window.matchMedia('(max-width: 800px)').matches)) return;
        const list = focusables(box);
        const target = trapTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
        if (target === null) return;
        e.preventDefault();
        list[target].focus();
        return;
      }
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closePreview();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The focus moves into the preview when it opens (another file: it stays where it is).
  useEffect(() => {
    root.current?.focus({ preventScroll: true });
  }, [overlay]);

  const path = previewBytesPath(target);
  const save = () => void download(path, target.name).catch(toastError);
  const tabType = safeTabType(target);
  const openTab = async () => {
    try {
      const { blob } = await api.blob(path);
      // Only types that cannot run script in this origin (PDF, raster pictures, plain text).
      const url = URL.createObjectURL(new Blob([blob], { type: tabType ?? 'application/octet-stream' }));
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      toastError(e);
    }
  };

  const label = t('Vorschau: {name}', { name: target.name });
  const content = (
    <>
      {variant === 'panel' && !full && <ResizeHandle spec={SIDEBAR_WIDTHS.aiPreview} side="left" onCollapse={closePreview} label={t('Breite der Vorschau ändern')} />}
      <header className="ai-preview-head">
        <button type="button" className="icon-btn ai-preview-back" title={t('Zurück zum Chat')} aria-label={t('Zurück zum Chat')} onClick={closePreview}>
          <ArrowLeft size={18} />
        </button>
        <FileIcon file={target} />
        <div className="ai-preview-title">
          <strong title={target.name}>{target.name}</strong>
          <span>{fileMeta(target)}</span>
        </div>
        <div className="ai-preview-actions">
          <button type="button" className="icon-btn" title={t('Herunterladen')} aria-label={t('Herunterladen')} onClick={save}>
            <Download size={16} />
          </button>
          {tabType && (
            <button type="button" className="icon-btn hide-narrow" title={t('In neuem Tab öffnen')} aria-label={t('In neuem Tab öffnen')} onClick={() => void openTab()}>
              <ExternalLink size={16} />
            </button>
          )}
          {variant === 'panel' && (
            <button type="button" className="icon-btn hide-narrow" title={full ? t('Vollbild beenden') : t('Vollbild')} aria-label={full ? t('Vollbild beenden') : t('Vollbild')} aria-pressed={full} onClick={toggleFull}>
              {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          )}
          <button type="button" className="icon-btn ai-preview-close" title={t('Schließen (Esc)')} aria-label={t('Vorschau schließen')} onClick={closePreview}>
            <X size={16} />
          </button>
        </div>
      </header>
      <PreviewBody target={target} preview={preview} path={path} onSave={save} onBroken={() => setPreview({ kind: 'none', reason: 'error' })} />
    </>
  );

  if (!overlay)
    return (
      <aside ref={root} className="ai-preview" aria-label={label} tabIndex={-1}>
        {content}
      </aside>
    );
  return createPortal(
    <>
      <div className="ai-preview-scrim" onClick={closePreview} />
      <section ref={root} className="ai-preview is-overlay" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        {content}
      </section>
    </>,
    document.body,
  );
}

function PreviewBody({ target, preview, path, onSave, onBroken }: { target: PreviewTarget; preview: AiFilePreview | null; path: string; onSave: () => void; onBroken: () => void }) {
  if (!preview)
    return (
      <div className="ai-preview-body is-loading" role="status">
        {t('Lädt …')}
      </div>
    );
  switch (preview.kind) {
    case 'image':
      return <ImageView path={path} name={target.name} />;
    case 'pdf':
      return <PdfView path={path} onError={onBroken} />;
    case 'table':
      return <TableView preview={preview} onSave={onSave} />;
    case 'html':
      return <DocView preview={preview} />;
    case 'slides':
      return <SlidesView preview={preview} />;
    case 'text':
      return <TextView preview={preview} onSave={onSave} />;
    default:
      return <Empty target={target} reason={preview.reason} onSave={onSave} />;
  }
}

function Note({ children, onSave }: { children: React.ReactNode; onSave?: () => void }) {
  return (
    <div className="ai-preview-note" role="status">
      <Info size={14} />
      <span>{children}</span>
      {onSave && (
        <button type="button" className="link-btn" onClick={onSave}>
          {t('Herunterladen')}
        </button>
      )}
    </div>
  );
}

function ImageView({ path, name }: { path: string; name: string }) {
  const url = useBlobUrl(path);
  return <div className="ai-preview-body ai-fp-image">{url ? <img src={url} alt={name} /> : <span className="faint">{t('Lädt …')}</span>}</div>;
}

/* ---------------- tables ---------------- */

function cutText(s: AiPreviewSheet): string {
  const rows = s.rows.length < s.totalRows;
  const cols = (s.rows[0]?.length ?? 0) < s.cols;
  if (rows && cols) return t('Gekürzt: {rows} von {total} Zeilen und {cols} von {allCols} Spalten. Die ganze Tabelle steht in der Datei.', { rows: num(s.rows.length), total: num(s.totalRows), cols: num(s.rows[0]?.length ?? 0), allCols: num(s.cols) });
  if (cols) return t('Gekürzt: {cols} von {allCols} Spalten. Die ganze Tabelle steht in der Datei.', { cols: num(s.rows[0]?.length ?? 0), allCols: num(s.cols) });
  if (rows) return t('Gekürzt: {rows} von {total} Zeilen. Die ganze Tabelle steht in der Datei.', { rows: num(s.rows.length), total: num(s.totalRows) });
  return t('Gekürzt: Die Datei ist zu groß, die Vorschau zeigt ihren Anfang.');
}

function TableView({ preview, onSave }: { preview: Extract<AiFilePreview, { kind: 'table' }>; onSave: () => void }) {
  const [index, setIndex] = useState(0);
  const sheet = preview.sheets[Math.min(index, preview.sheets.length - 1)];
  const csv = preview.delimiter !== undefined;
  const guess = useMemo(() => looksLikeHeader(sheet.rows, sheet.numeric), [sheet]);
  const [header, setHeader] = useState<boolean | null>(null);
  const named = csv && (header ?? guess);
  const width = sheet.rows[0]?.length ?? 0;
  const body = named ? sheet.rows.slice(1) : sheet.rows;
  const nums = named ? sheet.numeric.slice(1) : sheet.numeric;
  const delimiterName = preview.delimiter === '\t' ? t('Tab') : `„${preview.delimiter}“`;
  return (
    <>
      {csv && (
        <div className="ai-preview-bar">
          <span>
            {tn(sheet.totalRows, '{n} Zeile', '{n} Zeilen', { n: num(sheet.totalRows) })} · {tn(sheet.cols, '{n} Spalte', '{n} Spalten', { n: num(sheet.cols) })} · {t('Trennzeichen {d}', { d: delimiterName })}
          </span>
          <span className="spacer" />
          <label className="ai-fp-check">
            <input type="checkbox" checked={named} onChange={(e) => setHeader(e.target.checked)} /> {t('Erste Zeile als Überschrift')}
          </label>
        </div>
      )}
      {sheet.truncated && <Note onSave={onSave}>{cutText(sheet)}</Note>}
      <div className="ai-preview-body ai-fp-sheet" tabIndex={0} aria-label={sheet.name}>
        {!sheet.rows.length ? (
          <p className="faint" style={{ padding: 16 }}>
            {t('Dieses Blatt ist leer.')}
          </p>
        ) : (
          <table className={`ai-fp-grid ${named ? 'is-named' : ''}`}>
            <thead>
              <tr>
                <th className="ai-fp-corner" />
                {Array.from({ length: width }, (_, c) => (
                  <th key={c} scope="col">
                    {named ? sheet.rows[0][c] : columnName(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((row, r) => {
                const right = new Set(nums[r]);
                return (
                  <tr key={r} className={!csv && r === 0 && guess ? 'is-head' : undefined}>
                    <th scope="row">{r + 1}</th>
                    {row.map((cell, c) => (
                      <td key={c} className={right.has(c) ? 'num' : undefined} title={cell.length > 30 ? cell : undefined}>
                        {cell}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {!csv && (
        <div className="ai-fp-sheets" role="tablist" aria-label={t('Blätter')}>
          {preview.sheets.map((s, i) => (
            <button key={i} type="button" role="tab" aria-selected={i === index} className={i === index ? 'active' : undefined} onClick={() => setIndex(i)}>
              {s.name || t('Blatt {n}', { n: i + 1 })}
            </button>
          ))}
          <span className="ai-fp-sheets-info faint">{tn(sheet.cols, '{n} Spalte', '{n} Spalten', { n: num(sheet.cols) })}</span>
        </div>
      )}
    </>
  );
}

/* ---------------- documents ---------------- */

function DocView({ preview }: { preview: Extract<AiFilePreview, { kind: 'html' }> }) {
  const parts = [preview.pages ? tn(preview.pages, '{n} Seite', '{n} Seiten', { n: num(preview.pages) }) : null, tn(preview.words, '{n} Wort', '{n} Wörter', { n: num(preview.words) })].filter(Boolean);
  return (
    <>
      <div className="ai-preview-bar">
        <span>{parts.join(' · ')}</span>
        <span className="spacer" />
        <span className="faint ai-fp-hint">{t('Vereinfachte Darstellung')}</span>
      </div>
      {preview.truncated && <Note>{t('Gekürzt: Die Vorschau zeigt den Anfang des Dokuments.')}</Note>}
      {!!preview.droppedImages && <Note>{tn(preview.droppedImages, '{n} Bild wird nicht gezeigt (zu groß oder unbekanntes Format).', '{n} Bilder werden nicht gezeigt (zu groß, zu viele oder unbekanntes Format).', { n: preview.droppedImages })}</Note>}
      <div className="ai-preview-body ai-fp-desk">
        {/* The server rebuilt this HTML from an allowlist (S-89); links open outside the app. */}
        <article
          className="ai-fp-page ai-fp-doc"
          dangerouslySetInnerHTML={{ __html: preview.html }}
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest('a');
            if (!a) return;
            e.preventDefault();
            const href = a.getAttribute('href');
            if (href && /^(https?:|mailto:)/i.test(href)) openExternal(href);
          }}
        />
      </div>
    </>
  );
}

/* ---------------- slides ---------------- */

function SlidesView({ preview }: { preview: Extract<AiFilePreview, { kind: 'slides' }> }) {
  const [current, setCurrent] = useState(0);
  const body = useRef<HTMLDivElement>(null);
  const go = (i: number) => {
    const n = Math.min(preview.slides.length - 1, Math.max(0, i));
    setCurrent(n);
    body.current?.querySelectorAll<HTMLElement>('.ai-fp-slide')[n]?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  };
  const onScroll = () => {
    const el = body.current;
    if (!el) return;
    const items = [...el.querySelectorAll<HTMLElement>('.ai-fp-slide')];
    const top = el.getBoundingClientRect().top + 60;
    let i = 0;
    while (i + 1 < items.length && items[i + 1].getBoundingClientRect().top <= top) i++;
    if (i !== current) setCurrent(i);
  };
  return (
    <>
      <div className="ai-preview-bar">
        <span aria-live="polite">{t('Folie {n} von {total}', { n: preview.slides[current]?.n ?? 1, total: preview.total })}</span>
        <button type="button" className="icon-btn small" title={t('Vorherige Folie')} aria-label={t('Vorherige Folie')} disabled={current <= 0} onClick={() => go(current - 1)}>
          <ChevronUp size={15} />
        </button>
        <button type="button" className="icon-btn small" title={t('Nächste Folie')} aria-label={t('Nächste Folie')} disabled={current >= preview.slides.length - 1} onClick={() => go(current + 1)}>
          <ChevronDown size={15} />
        </button>
        <span className="spacer" />
        <span className="faint ai-fp-hint">{t('Vereinfachte Darstellung')}</span>
      </div>
      {preview.total > preview.slides.length && <Note>{t('Gezeigt werden die ersten {n} von {total} Folien.', { n: preview.slides.length, total: preview.total })}</Note>}
      <div ref={body} className="ai-preview-body ai-fp-slides" onScroll={onScroll}>
        {preview.slides.map((s, i) => (
          <div key={s.n} className={`ai-fp-slide ${i === current ? 'is-current' : ''}`}>
            <div className="ai-fp-slide-n">{s.n}</div>
            <div className={`ai-fp-slide-card ${s.layout === 'title' ? 'is-title' : ''}`} role="img" aria-label={t('Folie {n}: {title}', { n: s.n, title: s.title || t('ohne Titel') })}>
              <div className="ai-fp-slide-in">
                {s.layout === 'title' ? (
                  <div className="ai-fp-slide-title">
                    <h3>{s.title}</h3>
                    {s.texts.length > 0 && <p>{s.texts.join('\n')}</p>}
                  </div>
                ) : (
                  <>
                    {s.title && <h3>{s.title}</h3>}
                    {s.images.length === 1 && s.texts.length ? (
                      <div className="ai-fp-slide-cols">
                        <SlideTexts texts={s.texts} />
                        <img src={s.images[0]} alt={t('Bild aus Folie {n}', { n: s.n })} />
                      </div>
                    ) : (
                      <>
                        <SlideTexts texts={s.texts} />
                        {s.images.length > 0 && (
                          <div className="ai-fp-slide-pics">
                            {s.images.map((src, k) => (
                              <img key={k} src={src} alt={t('Bild aus Folie {n}', { n: s.n })} />
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function SlideTexts({ texts }: { texts: string[] }) {
  if (!texts.length) return null;
  return (
    <ul>
      {texts.map((x, i) => (
        <li key={i}>{x}</li>
      ))}
    </ul>
  );
}

/* ---------------- text and code ---------------- */

function TextView({ preview, onSave }: { preview: Extract<AiFilePreview, { kind: 'text' }>; onSave: () => void }) {
  const [wrap, setWrap] = useState(!preview.lang);
  const [source, setSource] = useState(false);
  const lines = useMemo(() => (preview.markdown && !source ? [] : codeLines(preview.text, preview.markdown ? 'markdown' : preview.lang)), [preview, source]);
  const count = useMemo(() => preview.text.replace(/\r?\n$/, '').split('\n').length, [preview]);
  const copy = async () => {
    if (await copyText(preview.text)) toast(t('Kopiert'), 'success');
  };
  return (
    <>
      <div className="ai-preview-bar">
        <span>{tn(count, '{n} Zeile', '{n} Zeilen', { n: num(count) })}</span>
        <span className="spacer" />
        {preview.markdown && (
          <button type="button" className={`btn small ghost ${source ? 'is-on' : ''}`} aria-pressed={source} onClick={() => setSource((x) => !x)}>
            {t('Quelltext')}
          </button>
        )}
        {(!preview.markdown || source) && (
          <button type="button" className={`btn small ghost ${wrap ? 'is-on' : ''}`} aria-pressed={wrap} onClick={() => setWrap((x) => !x)}>
            <WrapText size={14} /> {t('Umbrechen')}
          </button>
        )}
        <button type="button" className="btn small" onClick={() => void copy()}>
          <Copy size={14} /> {t('Kopieren')}
        </button>
      </div>
      {preview.truncated && <Note onSave={onSave}>{t('Gekürzt: Die Vorschau zeigt die ersten 500 KB.')}</Note>}
      {preview.markdown && !source ? (
        <div className="ai-preview-body">
          <div className="ai-fp-markdown">
            <AiMarkdown text={preview.text} />
          </div>
        </div>
      ) : (
        <div className="ai-preview-body" tabIndex={0}>
          <pre className={`ai-fp-code ${wrap ? 'is-wrap' : ''}`}>
            <code>
              {lines.map((html, i) => (
                // Highlighted by lowlight: only escaped text and hljs-* classes (highlight.ts).
                <span key={i} className="ai-fp-ln">
                  <span dangerouslySetInnerHTML={{ __html: html || '​' }} />
                </span>
              ))}
            </code>
          </pre>
        </div>
      )}
    </>
  );
}

/* ---------------- no preview ---------------- */

function Empty({ target, reason, onSave }: { target: PreviewTarget; reason: Extract<AiFilePreview, { kind: 'none' }>['reason']; onSave: () => void }) {
  const msg = noPreviewText(reason, target);
  return (
    <div className="ai-preview-body ai-fp-empty">
      <FileIcon file={target} big none />
      <h3>{msg.title}</h3>
      <p>{msg.text}</p>
      <button type="button" className="btn primary" onClick={onSave}>
        <Download size={15} /> {t('Herunterladen')}
      </button>
      {msg.tip && <p className="faint ai-fp-empty-tip">{msg.tip}</p>}
    </div>
  );
}
