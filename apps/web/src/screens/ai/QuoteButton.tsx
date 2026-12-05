import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Quote } from 'lucide-react';
import { AI_QUOTE_MAX, t } from '@vault/shared';
import { QUOTE_EVENT } from './ai-keys';

/** Parts of an answer whose text is not quoted: cards, mini apps, the action row, inputs. */
const NOT_QUOTED = '.iu-card, .iu-app, .ai-msg-actions, input, textarea, button';

/** The answer a node lies in (its message id), or null when it is outside an answer or in a part not quoted. */
function answerOf(node: Node | null): string | null {
  const el = node && (node.nodeType === 1 ? (node as Element) : node.parentElement);
  if (!el || el.closest(NOT_QUOTED)) return null;
  return el.closest<HTMLElement>('.ai-msg-assistant[data-message]')?.dataset.message ?? null;
}

/**
 * "Fragen" over a passage selected in an answer (2.21, like Claude and ChatGPT): the input takes it as a quote, the
 * question then refers to it. Shown only for a selection within one answer.
 */
export function QuoteButton() {
  const [at, setAt] = useState<{ x: number; y: number; text: string; messageId: string } | null>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const sel = document.getSelection();
        const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
        const id = text && sel ? answerOf(sel.anchorNode) : null;
        if (!sel || !text || !id || answerOf(sel.focusNode) !== id) return setAt(null);
        const r = sel.getRangeAt(0).getBoundingClientRect();
        if (!r.width && !r.height) return setAt(null);
        // Above the selection, or below when there is no room at the top of the window. Touch screens show their own
        // copy menu above a selection, so the button goes below there.
        const touch = window.matchMedia('(pointer: coarse)').matches;
        const y = r.top > 48 && !touch ? r.top - 40 : Math.min(r.bottom + 8, window.innerHeight - 38);
        setAt({ x: Math.min(Math.max(8, r.left + r.width / 2 - 44), window.innerWidth - 104), y, text: text.slice(0, AI_QUOTE_MAX), messageId: id });
      });
    };
    const hide = () => setAt(null);
    document.addEventListener('selectionchange', update);
    // Scrolling moves the selection away from the button: gone until the next change.
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('selectionchange', update);
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, []);
  if (!at) return null;
  return createPortal(
    <button
      type="button"
      className="ai-quote-pop"
      style={{ left: at.x, top: at.y }}
      // Keep the selection while clicking (else it collapses before the click).
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        window.dispatchEvent(new CustomEvent(QUOTE_EVENT, { detail: { text: at.text, messageId: at.messageId } }));
        document.getSelection()?.removeAllRanges();
        setAt(null);
      }}
    >
      <Quote size={13} aria-hidden />
      {t('Fragen')}
    </button>,
    document.body,
  );
}
