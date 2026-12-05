import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Duration of the fold (ms); the CSS transition of `.ai-reveal` uses the same. */
export const REVEAL_MS = 280;

const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Shows its content with a soft fold of height and opacity (2.16.0, variant "Weich" chosen by the user): parts of an
 * answer that come and go (approval card, status line, steps, follow-ups) no longer make the chat jump. Hiding keeps
 * the last content until the fold is done; while it moves the content is clipped, afterwards not (menus, shadows).
 */
export function Reveal({ show, children, className = '' }: { show: boolean; children: ReactNode; className?: string }) {
  const last = useRef(children);
  if (show) last.current = children;
  const [mounted, setMounted] = useState(show);
  const [open, setOpen] = useState(false);
  const [settled, setSettled] = useState(false);

  useEffect(() => {
    setSettled(false);
    if (show) {
      setMounted(true);
      if (reduced()) {
        setOpen(true);
        setSettled(true);
        return;
      }
      // One frame closed, then open: the browser animates from nothing.
      const frame = requestAnimationFrame(() => requestAnimationFrame(() => setOpen(true)));
      const done = setTimeout(() => setSettled(true), REVEAL_MS + 40);
      return () => {
        cancelAnimationFrame(frame);
        clearTimeout(done);
      };
    }
    setOpen(false);
    const gone = setTimeout(() => setMounted(false), reduced() ? 0 : REVEAL_MS);
    return () => clearTimeout(gone);
  }, [show]);

  if (!mounted && !show) return null;
  return (
    <div className={`ai-reveal ${open && show ? 'is-open' : ''} ${settled && show ? 'is-settled' : ''} ${className}`} inert={show ? undefined : true}>
      <div>{show ? children : last.current}</div>
    </div>
  );
}
