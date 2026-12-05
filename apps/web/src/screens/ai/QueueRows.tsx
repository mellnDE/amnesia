import { useEffect, useRef, useState } from 'react';
import { ArrowUp, CirclePause, GripVertical, ListOrdered, Pencil, Play, X, Zap } from 'lucide-react';
import { t, type AiChatQueueState, type AiQueuedMessageDTO } from '@vault/shared';
import { isMac } from '../../lib/util';
import { editQueued, editSentMeanwhile, removeQueued, reorderQueue, resumeQueue, sendQueuedNow } from './store';
import { moveBy, queuedText, queueHeading } from './queue-goal';
import { moveIndex, useReorder } from '../../lib/reorder';

/**
 * The queue of a chat (2.22, variant A chosen by the user): rows inside the input box, each with "Jetzt senden"
 * (interrupts the running answer), edit, remove and a grip to reorder (drag, or Alt+↑/↓ on the grip). Held after a
 * stop or an error: "Fortsetzen" sends the next one.
 */
export function QueueRows({ queue, busy, interruptKeys }: { queue: AiChatQueueState; busy: boolean; interruptKeys: string[] | null }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const ids = queue.items.map((q) => q.id);
  // Dragged like the vault cards (2.25.1, Paket A): the whole row, not on its buttons or while one is edited.
  const reorder = useReorder({
    axis: 'y',
    enabled: editing === null,
    ignore: 'input, textarea, .ai-queue-now, .icon-btn',
    onReorder: (from, to) => void reorderQueue(moveIndex(ids, from, to)),
  });
  const held = queue.held;
  // The question being edited was sent meanwhile (its row is gone): a changed text is not lost but goes into the input.
  const edited = useRef<{ id: string; content: string; draft: string } | null>(null);
  edited.current = editing ? { id: editing, content: edited.current?.id === editing ? edited.current.content : (queue.items.find((q) => q.id === editing)?.content ?? ''), draft } : null;
  useEffect(() => {
    const e = edited.current;
    if (!e || ids.includes(e.id)) return;
    setEditing(null);
    if (e.draft.trim() && e.draft.trim() !== e.content) editSentMeanwhile(e.draft.trim());
  });

  const startEdit = (q: AiQueuedMessageDTO) => {
    setEditing(q.id);
    setDraft(q.content);
  };
  const saveEdit = (q: AiQueuedMessageDTO) => {
    setEditing(null);
    const text = draft.trim();
    if (text && text !== q.content) void editQueued(q.id, text);
  };

  if (!queue.items.length) return null;
  return (
    <div className={`ai-queue ${held ? 'is-held' : ''}`} role="group" aria-label={t('Eingereihte Nachrichten')} ref={reorder.ref}>
      <div className="ai-queue-head">
        {held ? <CirclePause size={13} aria-hidden /> : <ListOrdered size={13} aria-hidden />}
        <span className="ai-queue-title">{queueHeading(queue.items.length, held, busy)}</span>
        {held ? (
          <button type="button" className="btn small primary ai-queue-resume" onClick={() => void resumeQueue()}>
            <Play size={12} /> {t('Fortsetzen')}
          </button>
        ) : (
          busy &&
          interruptKeys && (
            <span className="ai-queue-key" aria-hidden>
              {interruptKeys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}{' '}
              {t('sofort')}
            </span>
          )
        )}
      </div>
      {queue.items.map((q, i) => {
        const text = queuedText(q);
        return (
          <div key={q.id} className="ai-queue-item" data-queue-item={q.id} data-reorder-key={q.id}>
            <button
              type="button"
              className="ai-queue-grip"
              title={t('Ziehen zum Sortieren · Alt+↑/↓')}
              aria-label={t('„{text}“ verschieben (Alt+↑/↓)', { text: text.slice(0, 60) })}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                e.preventDefault();
                e.stopPropagation();
                const next = moveBy(ids, q.id, e.key === 'ArrowUp' ? -1 : 1);
                if (next !== ids) reorder.animate(() => void reorderQueue(next));
              }}
            >
              <GripVertical size={13} />
            </button>
            <span className="ai-queue-n" aria-hidden>
              {i + 1}
            </span>
            {editing === q.id ? (
              <input
                className="input small ai-queue-edit"
                value={draft}
                autoFocus
                aria-label={t('Eingereihte Nachricht bearbeiten')}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => saveEdit(q)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    saveEdit(q);
                  } else if (e.key === 'Escape') {
                    // Not "stop the answer": only the edit ends.
                    e.preventDefault();
                    e.stopPropagation();
                    e.nativeEvent.stopImmediatePropagation();
                    setEditing(null);
                  }
                }}
              />
            ) : (
              <span className="ai-queue-text" title={q.content || undefined}>
                {text}
              </span>
            )}
            <button
              type="button"
              className="btn small ghost ai-queue-now"
              title={busy ? t('Jetzt senden: unterbricht die Antwort') : t('Jetzt senden')}
              aria-label={busy ? t('„{text}“ jetzt senden und die Antwort unterbrechen', { text: text.slice(0, 60) }) : t('„{text}“ jetzt senden', { text: text.slice(0, 60) })}
              onClick={() => void sendQueuedNow(q)}
            >
              {busy ? <Zap size={13} /> : <ArrowUp size={13} />}
              <span>{busy ? t('Jetzt senden') : t('Senden')}</span>
            </button>
            {q.content.trim() && (
              <button type="button" className="icon-btn small" title={t('Bearbeiten')} aria-label={t('„{text}“ bearbeiten', { text: text.slice(0, 60) })} onClick={() => startEdit(q)}>
                <Pencil size={13} />
              </button>
            )}
            <button type="button" className="icon-btn small" title={t('Entfernen')} aria-label={t('„{text}“ entfernen', { text: text.slice(0, 60) })} onClick={() => void removeQueued(q.id)}>
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The keys that interrupt while an answer runs (shown in the queue's heading), or null when Enter itself does. */
export function interruptKeysFor(enterSends: boolean, whileBusy: 'queue' | 'interrupt'): string[] {
  const mod = isMac() ? '⌘' : t('Strg');
  if (whileBusy === 'interrupt') return enterSends ? ['Enter'] : [mod, 'Enter'];
  return enterSends ? [mod, 'Enter'] : [mod, '⇧', 'Enter'];
}
