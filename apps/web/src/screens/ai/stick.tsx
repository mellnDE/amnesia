import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { t } from '@vault/shared';

const NEAR = 40;
/** Share of the way left that the glide covers per frame (2.16.0: the chat no longer jumps a line at a time). */
const GLIDE = 0.22;
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Follows a growing chat while the reader stays at the bottom (2.15.0). The content is watched with a ResizeObserver,
 * so growth without a render of the chat view (status line, live steps, images, code buttons) is followed too; only
 * scrolling up lets go, reaching the bottom again sticks. `ref` goes on the scrolling element (it may mount later).
 */
export function useStickToBottom() {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const last = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const glide = useRef<number | null>(null);

  const toBottom = useCallback(() => {
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    last.current = el.scrollTop;
  }, [el]);

  useEffect(() => {
    if (!el) return;
    const gap = () => el.scrollHeight - el.scrollTop - el.clientHeight;
    const onScroll = () => {
      const up = el.scrollTop < last.current - 1;
      last.current = el.scrollTop;
      if (gap() < NEAR) stick.current = true;
      else if (up) stick.current = false;
      setAtBottom(gap() < NEAR);
    };
    // Glides to the bottom over a few frames; scrolling up (or a stop of following) ends it.
    const step = () => {
      const target = el.scrollHeight - el.clientHeight;
      const left = target - el.scrollTop;
      if (!stick.current || Math.abs(left) < 1) {
        glide.current = null;
        return;
      }
      el.scrollTop += left > 0 ? Math.max(1, left * GLIDE) : left;
      last.current = el.scrollTop;
      glide.current = requestAnimationFrame(step);
    };
    // Growth while reading glides; new content (a chat opens) or more than a screen at once is there at once.
    const follow = (instant = false) => {
      if (stick.current) {
        if (instant || reduced() || gap() > el.clientHeight) toBottom();
        else glide.current ??= requestAnimationFrame(step);
      }
      setAtBottom(stick.current || gap() < NEAR);
    };
    const resize = new ResizeObserver(() => follow());
    const watch = () => {
      resize.disconnect();
      resize.observe(el);
      for (const child of el.children) resize.observe(child);
    };
    // The content inside may be swapped (empty state, loading, thread): watch whatever is there.
    const children = new MutationObserver(() => {
      watch();
      follow(true);
    });
    watch();
    children.observe(el, { childList: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    follow(true);
    return () => {
      if (glide.current != null) cancelAnimationFrame(glide.current);
      glide.current = null;
      resize.disconnect();
      children.disconnect();
      el.removeEventListener('scroll', onScroll);
    };
  }, [el, toBottom]);

  /** Back to the bottom and following again (sending a question, opening a chat, the jump button). */
  const stickNow = useCallback(() => {
    stick.current = true;
    setAtBottom(true);
    toBottom();
    requestAnimationFrame(toBottom);
  }, [toBottom]);

  return { ref: setEl, atBottom, stickNow };
}

/** Round arrow above the input when the reader scrolled up: back to the bottom, following again. */
export function JumpDown({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="ai-jump" title={t('Nach unten springen')} aria-label={t('Nach unten springen')} onClick={onClick}>
      <ArrowDown size={16} />
    </button>
  );
}
