// The jump from a search hit to its message in the chat (2.18.2, Q-47).
import { messagePath, newestLeaf, type AiChatDTO } from '@vault/shared';

/** How long a found message stays marked. */
export const JUMP_MARK_MS = 2400;

/** The leaf to show so that `messageId` is on the visible path; null when it already is or is not in the chat. */
export function leafShowing(chat: Pick<AiChatDTO, 'messages' | 'currentLeafId'>, messageId: string): string | null {
  if (!chat.messages.some((m) => m.id === messageId)) return null;
  if (messagePath(chat.messages, chat.currentLeafId).some((m) => m.id === messageId)) return null;
  return newestLeaf(chat.messages, messageId);
}

/**
 * Scrolls a message of the open chat into the middle of the view and marks it briefly (`data-jump`, styles.css).
 * Waits up to `wait` ms for it to render and scrolls again shortly after: the chat view sticks to its bottom while
 * a freshly opened chat fills (stick.tsx), the first scroll up lets it go.
 */
export function revealMessage(messageId: string, root: Pick<ParentNode, 'querySelector'> = document, wait = 4000): Promise<boolean> {
  // Ids are base64url: anything else is no message of ours (and would break the selector).
  if (!/^[\w-]+$/.test(messageId)) return Promise.resolve(false);
  const until = Date.now() + wait;
  return new Promise((resolve) => {
    const look = () => {
      const el = root.querySelector<HTMLElement>(`[data-message="${messageId}"]`);
      if (!el) {
        if (Date.now() > until) return resolve(false);
        return void setTimeout(look, 50);
      }
      const show = () => el.isConnected !== false && el.scrollIntoView({ block: 'center' });
      show();
      setTimeout(show, 150);
      setTimeout(show, 450);
      el.setAttribute('data-jump', '');
      setTimeout(() => el.removeAttribute('data-jump'), JUMP_MARK_MS);
      resolve(true);
    };
    look();
  });
}
