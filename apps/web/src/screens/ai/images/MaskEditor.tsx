import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Brush, Eraser, FlipHorizontal2, Redo2, Sparkles, Undo2, X } from 'lucide-react';
import { basename, dirname, joinPath, t } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { toast, toastError } from '../../../lib/store';
import { ask, loadAi, useAi } from '../store';
import { JobProgress, useImageJob } from './job';
import { forgetBlob, useAttachmentUrl, useBlobUrl } from './urls';
import { dialogAbove, imageModels, openLightbox, typingWithText, type EditSource } from './ui';
import { Segmented } from '../../../components/settings-ui';

/** Longest side of the mask while painting (the server scales it to the picture). */
const MASK_MAX = 1536;
const UNDO_MAX = 30;

/**
 * Mask editor (2.17.0): paint the part of a picture to repaint (brush, eraser, size, undo/redo, invert, clear), with
 * mouse, pen or finger. Without a mask the whole picture is edited by the instruction. From a chat the edit becomes a
 * question in that chat; otherwise (gallery, a picture of a vault) it runs on its own, and a vault picture gets the
 * result as a new file next to it.
 */
/** The accent colour of the theme (and the user's choice) as RGB: the mask is painted in it. */
function accentRgb(): { r: number; g: number; b: number; css: string } {
  const c = document.createElement('canvas').getContext('2d');
  const css = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#a78bfa';
  if (!c) return { r: 167, g: 139, b: 250, css };
  c.fillStyle = css;
  c.fillRect(0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return { r, g, b, css: `rgb(${r}, ${g}, ${b})` };
}

export function MaskEditor({ source, onClose }: { source: EditSource; onClose: () => void }) {
  const config = useAi((s) => s.config);
  const chat = useAi((s) => s.chat);
  // Opened from a vault the models may not be loaded yet.
  useEffect(() => {
    if (!config) void loadAi();
  }, [config]);
  const models = useMemo(() => imageModels(config?.models).filter((m) => m.image?.caps.edit), [config?.models]);
  const aiUrl = useAttachmentUrl(source.kind === 'ai' ? source.id : '');
  const vaultUrl = useBlobUrl(source.kind === 'vault' ? api.rawPath(source.vaultId, source.path) : '');
  const url = aiUrl ?? vaultUrl;
  const canvas = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [tool, setTool] = useState<'brush' | 'eraser'>('brush');
  const [brush, setBrush] = useState(48);
  const [painted, setPainted] = useState(false);
  const undo = useRef<ImageData[]>([]);
  const redo = useRef<ImageData[]>([]);
  const [, bump] = useState(0);
  const [prompt, setPrompt] = useState('');
  const preferred = config?.imageGen?.defaultModel;
  const [modelId, setModelId] = useState(() => (models.find((m) => m.id === preferred && m.image?.caps.mask) ?? models.find((m) => m.image?.caps.mask) ?? models[0])?.id ?? '');
  // The models may come later (opened from a vault): the default then.
  useEffect(() => {
    if (!modelId && models.length) setModelId((models.find((m) => m.id === preferred && m.image?.caps.mask) ?? models.find((m) => m.image?.caps.mask) ?? models[0]).id);
  }, [models, modelId, preferred]);
  const model = models.find((m) => m.id === modelId);
  // Same default as the image settings of the chat.
  const [strength, setStrength] = useState(0.6);
  const job = useImageJob();
  const drawing = useRef<{ x: number; y: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number; r: number } | null>(null);

  // The mask canvas in the picture's proportions (at most MASK_MAX on the long side).
  useEffect(() => {
    if (!url) return;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (!alive) return;
      const scale = Math.min(1, MASK_MAX / Math.max(img.naturalWidth, img.naturalHeight));
      setSize({ w: Math.round(img.naturalWidth * scale), h: Math.round(img.naturalHeight * scale) });
    };
    img.src = url;
    return () => {
      alive = false;
      img.onload = null;
    };
  }, [url]);

  const ctx = () => canvas.current?.getContext('2d', { willReadFrequently: true }) ?? null;
  const snapshot = () => {
    const c = ctx();
    if (!c || !size) return;
    undo.current = [...undo.current.slice(-(UNDO_MAX - 1)), c.getImageData(0, 0, size.w, size.h)];
    redo.current = [];
    bump((n) => n + 1);
  };
  const hasPaint = useCallback(() => {
    const c = ctx();
    if (!c || !size) return false;
    const d = c.getImageData(0, 0, size.w, size.h).data;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;
    return false;
  }, [size]);
  const pos = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * size!.w, y: ((e.clientY - r.top) / r.height) * size!.h, scale: size!.w / r.width };
  };
  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }, scale: number) => {
    const c = ctx();
    if (!c) return;
    c.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
    c.strokeStyle = accentRgb().css;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.lineWidth = brush * scale;
    c.beginPath();
    c.moveTo(from.x, from.y);
    c.lineTo(to.x, to.y);
    c.stroke();
  };
  const down = (e: React.PointerEvent) => {
    if (!size || job.busy) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    snapshot();
    const p = pos(e);
    drawing.current = p;
    stroke(p, p, p.scale);
  };
  const move = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    setCursor({ x: e.clientX - r.left, y: e.clientY - r.top, r: brush / 2 });
    if (!drawing.current || !size) return;
    const p = pos(e);
    stroke(drawing.current, p, p.scale);
    drawing.current = p;
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = null;
    setPainted(hasPaint());
  };
  const step = (from: React.MutableRefObject<ImageData[]>, to: React.MutableRefObject<ImageData[]>) => {
    const c = ctx();
    const last = from.current.at(-1);
    if (!c || !size || !last) return;
    to.current = [...to.current, c.getImageData(0, 0, size.w, size.h)];
    from.current = from.current.slice(0, -1);
    c.putImageData(last, 0, 0);
    setPainted(hasPaint());
    bump((n) => n + 1);
  };
  const invert = () => {
    const c = ctx();
    if (!c || !size) return;
    snapshot();
    const img = c.getImageData(0, 0, size.w, size.h);
    const { r, g, b } = accentRgb();
    for (let i = 0; i < img.data.length; i += 4) {
      img.data[i] = r;
      img.data[i + 1] = g;
      img.data[i + 2] = b;
      img.data[i + 3] = 255 - img.data[i + 3];
    }
    c.putImageData(img, 0, 0);
    setPainted(hasPaint());
  };
  const clear = () => {
    const c = ctx();
    if (!c || !size) return;
    snapshot();
    c.clearRect(0, 0, size.w, size.h);
    setPainted(false);
  };
  /** The mask as the server takes it: white where painted, black elsewhere (PNG, base64). */
  const maskData = (): string | undefined => {
    const c = ctx();
    if (!c || !size || !painted) return undefined;
    const src = c.getImageData(0, 0, size.w, size.h);
    const out = document.createElement('canvas');
    out.width = size.w;
    out.height = size.h;
    const o = out.getContext('2d')!;
    const img = o.createImageData(size.w, size.h);
    for (let i = 0; i < src.data.length; i += 4) {
      const v = src.data[i + 3] > 20 ? 255 : 0;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    o.putImageData(img, 0, 0);
    return out.toDataURL('image/png').split(',')[1];
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dialogAbove()) return;
      const mod = e.metaKey || e.ctrlKey;
      // Undo in the prompt field undoes its text; with an empty field it undoes the strokes.
      if (mod && ['z', 'y'].includes(e.key.toLowerCase()) && typingWithText(e.target)) return;
      if (e.key === 'Escape') onClose();
      else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) step(undo, redo);
      else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) step(redo, undo);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const maskOk = !painted || !!model?.image?.caps.mask;
  /** The admin can switch painting masks off: then the instruction edits the whole picture. */
  const maskOn = config?.imageGen?.maskEditor !== false;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || !model || !maskOk) return;
    const mask = maskData();
    const params = model.image?.caps.strength ? { strength } : {};
    // From a chat: the edit is a question in that chat (with this model), the answer shows it there.
    if (source.kind === 'ai' && source.chatId && chat?.id === source.chatId) {
      onClose();
      try {
        await ask(prompt.trim(), [], undefined, { modelId: model.id, image: { refs: [source.id], ...(mask ? { mask } : {}), params } });
      } catch {
        // reported by ask
      }
      return;
    }
    const r = await job.run({
      prompt: prompt.trim(),
      modelId: model.id,
      params,
      ...(source.kind === 'ai' ? { refs: [source.id] } : { vaultRef: { vaultId: source.vaultId, path: source.path } }),
      ...(mask ? { mask } : {}),
    });
    const img = r?.images[0];
    if (!img) return;
    if (source.kind === 'vault') {
      // Next to the original as a new file ("strand (KI).png"); the original stays.
      try {
        const stem = basename(source.path).replace(/\.[^.]+$/, '');
        const saved = await api.saveAiImage(img.id, { vaultId: source.vaultId, folder: dirname(source.path) || '', name: `${stem} (KI)` });
        forgetBlob(api.rawPath(source.vaultId, saved.path));
        onClose();
        toast(t('Gespeichert: {path}', { path: saved.path }), 'success');
        navigate({ name: 'vault', vaultId: source.vaultId, path: joinPath(dirname(saved.path), basename(saved.path)) });
      } catch (err) {
        toastError(err);
      }
      return;
    }
    onClose();
    window.dispatchEvent(new CustomEvent('vault:ai-image-made'));
    openLightbox(r!.images.map((i) => ({ id: i.id, name: i.name })));
  };

  return (
    <div className="ai-mask-editor" role="dialog" aria-modal="true" aria-label={t('Bild bearbeiten')}>
      <div className="ai-mask-toolbar">
        {maskOn && (
          <>
            <Segmented
              label={t('Werkzeug')}
              value={tool}
              options={[
                { value: 'brush', label: t('Pinsel'), icon: <Brush size={14} /> },
                { value: 'eraser', label: t('Radierer'), icon: <Eraser size={14} /> },
              ]}
              onChange={setTool}
            />
            <label className="ai-mask-size">
              {t('Größe')}
              <input type="range" min={6} max={160} value={brush} onChange={(e) => setBrush(Number(e.target.value))} />
            </label>
            <button type="button" className="btn small" title={t('Rückgängig')} aria-label={t('Rückgängig')} disabled={!undo.current.length} onClick={() => step(undo, redo)}>
              <Undo2 size={14} />
            </button>
            <button type="button" className="btn small" title={t('Wiederholen')} aria-label={t('Wiederholen')} disabled={!redo.current.length} onClick={() => step(redo, undo)}>
              <Redo2 size={14} />
            </button>
            <button type="button" className="btn small" title={t('Maske umkehren')} onClick={invert}>
              <FlipHorizontal2 size={14} /> {t('Umkehren')}
            </button>
            <button type="button" className="btn small" disabled={!painted} onClick={clear}>
              {t('Leeren')}
            </button>
          </>
        )}
        <button type="button" className="icon-btn ai-mask-close" aria-label={t('Schließen')} onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <div className="ai-mask-stage">
        {url && size ? (
          <div className="ai-mask-frame" style={{ aspectRatio: `${size.w} / ${size.h}`, ['--ratio' as string]: size.w / size.h }}>
            <img src={url} alt="" draggable={false} />
            <canvas
              ref={canvas}
              width={size.w}
              height={size.h}
              aria-label={t('Maske malen')}
              onPointerDown={maskOn ? down : undefined}
              onPointerMove={maskOn ? move : undefined}
              onPointerUp={maskOn ? up : undefined}
              onPointerCancel={maskOn ? up : undefined}
              onPointerLeave={() => setCursor(null)}
              style={maskOn ? undefined : { cursor: 'default' }}
            />
            {cursor && <span className="ai-mask-cursor" style={{ left: cursor.x - cursor.r, top: cursor.y - cursor.r, width: cursor.r * 2, height: cursor.r * 2 }} />}
          </div>
        ) : (
          <div className="ai-mask-loading faint">{t('Lädt das Bild …')}</div>
        )}
      </div>
      <form className="ai-mask-bottom" onSubmit={submit}>
        <input className="input" value={prompt} placeholder={painted ? t('Was soll im markierten Bereich entstehen?') : t('Was soll sich am Bild ändern?')} aria-label={t('Anweisung')} onChange={(e) => setPrompt(e.target.value)} autoFocus />
        <select className="input small" aria-label={t('Bildmodell')} value={modelId} onChange={(e) => setModelId(e.target.value)}>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.image?.caps.mask ? '' : ` (${t('ohne Maske')})`}
            </option>
          ))}
        </select>
        {model?.image?.caps.strength && (
          <label className="ai-mask-size">
            {t('Stärke')}
            <input type="range" min={0.1} max={1} step={0.05} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
            <span className="ai-mask-value">{Math.round(strength * 100)} %</span>
          </label>
        )}
        <button className="btn primary" type="submit" disabled={job.busy || !prompt.trim() || !model || !maskOk}>
          <Sparkles size={14} /> {painted ? t('Neu malen') : t('Bearbeiten')}
        </button>
        {!models.length && <span className="faint small">{t('Kein Bildmodell kann Bilder bearbeiten.')}</span>}
        {!maskOk && <span className="faint small">{t('Dieses Modell kann keine Maske – leere sie oder wähle ein anderes.')}</span>}
        <JobProgress job={job} />
      </form>
    </div>
  );
}
