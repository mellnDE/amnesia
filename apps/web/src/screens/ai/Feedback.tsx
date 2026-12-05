import { useEffect, useId, useRef, useState } from 'react';
import { ThumbsDown, ThumbsUp } from 'lucide-react';
import { AI_FEEDBACK_COMMENT_MAX, AI_FEEDBACK_REASONS, t, type AiChatDTO, type AiFeedbackReason, type AiMessageDTO } from '@vault/shared';
import { FEEDBACK_REASON_LABELS, rateAnswer } from './feedback-compare';

/**
 * Thumbs up/down in the actions of an answer (2.19, K12, like ChatGPT and Open WebUI). A click rates at once; the
 * same thumb again takes the rating back. "Down" opens the optional reasons below the actions (`FeedbackWhy`).
 */
export function FeedbackButtons({ chat, message, onDown }: { chat: Pick<AiChatDTO, 'id'>; message: AiMessageDTO; onDown: (open: boolean) => void }) {
  const rating = message.feedback?.rating ?? 0;
  return (
    <>
      <button
        className={`icon-btn small ai-thumb ${rating > 0 ? 'active' : ''}`}
        title={t('Gute Antwort')}
        aria-label={t('Gute Antwort')}
        aria-pressed={rating > 0}
        onClick={() => {
          onDown(false);
          void rateAnswer(chat, message, rating > 0 ? null : { rating: 1, reasons: [] });
        }}
      >
        <ThumbsUp size={14} />
      </button>
      <button
        className={`icon-btn small ai-thumb is-down ${rating < 0 ? 'active' : ''}`}
        title={t('Schlechte Antwort')}
        aria-label={t('Schlechte Antwort')}
        aria-pressed={rating < 0}
        onClick={() => {
          if (rating < 0) {
            onDown(false);
            void rateAnswer(chat, message, null);
            return;
          }
          onDown(true);
          void rateAnswer(chat, message, { rating: -1, reasons: [] });
        }}
      >
        <ThumbsDown size={14} />
      </button>
    </>
  );
}

/** "Was war nicht gut?": reasons as chips and an optional text; saved with "Fertig" (the rating itself is saved already). */
export function FeedbackWhy({ chat, message, onClose }: { chat: Pick<AiChatDTO, 'id'>; message: AiMessageDTO; onClose: () => void }) {
  const [reasons, setReasons] = useState<AiFeedbackReason[]>(message.feedback?.reasons ?? []);
  const [comment, setComment] = useState(message.feedback?.comment ?? '');
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In view (it opens below the last answer, often behind the input) and ready for the keyboard.
    box.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    box.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
  }, []);
  const toggle = (r: AiFeedbackReason) => setReasons((x) => (x.includes(r) ? x.filter((y) => y !== r) : AI_FEEDBACK_REASONS.filter((y) => y === r || x.includes(y))));
  const save = async () => {
    onClose();
    if (message.feedback?.rating !== -1) return;
    const same = reasons.join() === (message.feedback.reasons ?? []).join() && comment.trim() === (message.feedback.comment ?? '');
    if (!same) await rateAnswer(chat, message, { rating: -1, reasons, comment });
  };
  return (
    <div
      ref={box}
      className="ai-feedback-why"
      role="group"
      aria-labelledby={`${id}-q`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <span id={`${id}-q`}>{t('Was war nicht gut?')}</span>
      {AI_FEEDBACK_REASONS.map((r) => (
        <button key={r} type="button" className={`ai-feedback-reason ${reasons.includes(r) ? 'is-on' : ''}`} aria-pressed={reasons.includes(r)} onClick={() => toggle(r)}>
          {FEEDBACK_REASON_LABELS[r]()}
        </button>
      ))}
      <input
        className="ai-feedback-comment"
        value={comment}
        maxLength={AI_FEEDBACK_COMMENT_MAX}
        placeholder={t('Mehr dazu (optional)')}
        aria-label={t('Mehr dazu (optional)')}
        onChange={(e) => setComment(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <button type="button" className="link-btn" onClick={() => void save()}>
        {t('Fertig')}
      </button>
    </div>
  );
}
