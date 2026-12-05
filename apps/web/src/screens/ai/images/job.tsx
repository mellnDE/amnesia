import { useEffect, useRef, useState } from 'react';
import { t, type AiGeneratedImage, type AiImageEvent } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toastError } from '../../../lib/store';

/** Runs one picture without a chat: progress, the picture as it forms, then the stored pictures. */
export function useImageJob() {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [phase, setPhase] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const run = async (input: Parameters<typeof api.aiImage>[0]): Promise<{ images: AiGeneratedImage[]; revisedPrompt?: string } | null> => {
    ctrl.current?.abort();
    const c = new AbortController();
    ctrl.current = c;
    setBusy(true);
    setProgress(null);
    setPreview(null);
    setPhase(null);
    try {
      for await (const ev of api.aiImage(input, c.signal) as AsyncGenerator<AiImageEvent>) {
        if (ev.type === 'status') {
          setPhase(ev.phase);
          if (ev.progress !== undefined) setProgress(ev.progress);
        } else if (ev.type === 'preview') setPreview(`data:${ev.mime};base64,${ev.data}`);
        else if (ev.type === 'error') throw new Error(ev.message);
        else if (ev.type === 'done') return ev;
      }
      return null;
    } catch (e) {
      if ((e as Error).name !== 'AbortError') toastError(e);
      return null;
    } finally {
      if (ctrl.current === c) {
        setBusy(false);
        ctrl.current = null;
      }
    }
  };
  const stop = () => ctrl.current?.abort();
  const label = phase === 'enhance' ? t('Formuliert den Prompt aus') : phase === 'queue' ? t('Wartet in der Warteschlange') : phase === 'download' ? t('Lädt das Bild') : t('Malt das Bild');
  return { busy, progress, preview, label, run, stop };
}

export function JobProgress({ job }: { job: ReturnType<typeof useImageJob> }) {
  if (!job.busy) return null;
  return (
    <div className="ai-image-job" role="status">
      {job.preview ? <img src={job.preview} alt="" /> : <div className="ai-image-job-placeholder" />}
      <span className="ai-shimmer-text">
        {job.label} …{job.progress !== null ? ` ${Math.round(job.progress * 100)} %` : ''}
      </span>
      <button type="button" className="btn small" onClick={job.stop}>
        {t('Stoppen')}
      </button>
    </div>
  );
}

