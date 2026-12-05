import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { t } from '@vault/shared';
import { useLive, type LiveLine } from './live-client';

/**
 * Reading along (beta.5, L-30: the caption was cut after four lines): what was said in the conversation, the piece
 * being spoken marked, the next ones faint and the ones not heard after an interruption crossed out. It follows
 * the voice; scrolled back by hand it stays there until "Mitlesen" brings it back.
 */
export function LiveTranscript({ className = '' }: { className?: string }) {
  const lines = useLive((s) => s.lines);
  const playing = useLive((s) => s.playing);
  const box = useRef<HTMLDivElement>(null);
  const [paused, setPaused] = useState(false);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || paused) return;
    const now = el.querySelector<HTMLElement>('.is-now');
    // The piece being spoken sits low in the window (what comes next below it); else the end.
    el.scrollTop = now ? Math.max(0, now.offsetTop + now.offsetHeight - el.clientHeight * 0.8) : el.scrollHeight;
  }, [lines, playing, paused]);

  if (!lines.length) return null;
  const blocks: { key: string; who: LiveLine['who']; lines: LiveLine[] }[] = [];
  for (const l of lines) {
    const last = blocks.at(-1);
    if (last && last.who === 'ai' && l.who === 'ai') last.lines.push(l);
    else blocks.push({ key: l.key, who: l.who, lines: [l] });
  }
  const state = (l: LiveLine) => (l.cut ? 'is-cut live-cut' : l.seq === playing ? 'is-now' : playing !== null && l.seq !== undefined && l.seq > playing ? 'is-next' : 'is-past');
  const hold = () => setPaused(true);
  return (
    <div className={`live-transcript ${className}`}>
      <div ref={box} className="live-transcript-scroll" onWheel={hold} onTouchMove={hold}>
        {blocks.map((b) => (
          <p key={b.key} className={`live-line is-${b.who}`}>
            <span className="live-who">{b.who === 'user' ? t('Du') : t('KI')}</span>
            {b.lines.map((l) => (
              <span key={l.key} className={b.who === 'ai' ? `live-piece ${state(l)}` : undefined}>
                {l.text}{' '}
              </span>
            ))}
          </p>
        ))}
      </div>
      {paused && (
        <button type="button" className="live-follow" onClick={() => setPaused(false)}>
          <ArrowDown size={13} />
          {t('Mitlesen')}
        </button>
      )}
    </div>
  );
}
