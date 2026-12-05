import { useEffect, useRef } from 'react';
import { t } from '@vault/shared';
// Direct import while packages/shared/src/index.ts is updated separately; identical to '@vault/shared'.
import { lookupEmoji, type EmojiEntry } from '../../../../../packages/shared/src/emoji-data.js';

const EMOJI_QUERY_RE = /(?:^|[\s([{"'„»]):([a-zA-Z0-9_+\-äöüß]{0,32})$/;
const EMOJI_AUTOREPLACE_RE = /(?:^|[\s([{"'„»]):([a-zA-Z0-9_+\-]{1,32})$/;

function isCodeOrUrlContext(textBeforeColon: string, lineBeforeColon: string): boolean {
  const fenceCount = textBeforeColon.match(/```/g)?.length ?? 0;
  if (fenceCount % 2 === 1) return true;
  const backtickCount = lineBeforeColon.match(/`/g)?.length ?? 0;
  if (backtickCount % 2 === 1) return true;
  return /(?:https?|mailto|ftp):\S*$/.test(lineBeforeColon);
}

/**
 * Detects an active `:query` emoji trigger right before `caret` when outside backtick code spans and URLs.
 */
export function emojiMention(text: string, caret: number): { from: number; query: string } | null {
  if (caret <= 0 || caret > text.length) return null;
  const before = text.slice(0, caret);
  const lineStart = before.lastIndexOf('\n') + 1;
  const lineBefore = before.slice(lineStart);
  const m = EMOJI_QUERY_RE.exec(lineBefore);
  if (!m) return null;

  const query = m[1];
  const from = caret - query.length - 1;
  const lineBeforeColon = lineBefore.slice(0, lineBefore.length - query.length - 1);
  if (isCodeOrUrlContext(text.slice(0, from), lineBeforeColon)) return null;

  return { from, query };
}

/**
 * Replaces a completed `:code:` directly with its Unicode emoji when the user types the closing `:`
 * outside backtick code spans and URLs. Returns null if no replacement applies.
 */
export function autoReplaceEmojiOnColon(
  prevText: string,
  nextText: string,
  nextCaret: number,
): { text: string; caret: number } | null {
  if (nextText.length <= prevText.length || nextCaret <= 0 || nextCaret > nextText.length) return null;
  if (nextText[nextCaret - 1] !== ':') return null;

  const beforeClose = nextText.slice(0, nextCaret - 1);
  const lineStart = beforeClose.lastIndexOf('\n') + 1;
  const lineBefore = beforeClose.slice(lineStart);
  const m = EMOJI_AUTOREPLACE_RE.exec(lineBefore);
  if (!m) return null;

  const code = m[1];
  const replaceFrom = nextCaret - 1 - code.length - 1;
  const lineBeforeColon = lineBefore.slice(0, lineBefore.length - code.length - 1);
  if (isCodeOrUrlContext(nextText.slice(0, replaceFrom), lineBeforeColon)) return null;

  const emoji = lookupEmoji(code);
  if (!emoji) return null;

  return {
    text: nextText.slice(0, replaceFrom) + emoji + nextText.slice(nextCaret),
    caret: replaceFrom + emoji.length,
  };
}

/**
 * Emoji suggestion popup for the Ask AI composer (`:query`), matching `NoteMenu` / `SlashMenu`.
 */
export function EmojiMenu({
  items,
  sel,
  query,
  onPick,
  onHover,
}: {
  items: readonly EmojiEntry[];
  sel: number;
  query: string;
  onPick: (item: EmojiEntry) => void;
  onHover: (index: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  const q = query.trim().toLowerCase();
  const mark = (code: string) => {
    const at = q ? code.toLowerCase().indexOf(q) : -1;
    return at < 0 ? (
      code
    ) : (
      <>
        {code.slice(0, at)}
        <b>{code.slice(at, at + q.length)}</b>
        {code.slice(at + q.length)}
      </>
    );
  };

  return (
    <div ref={list} className="ai-slash ai-emoji-menu" id="ai-emoji-menu" role="listbox" aria-label={t('Emojis')}>
      {items.map((item, i) => (
        <div
          key={item.code}
          id={`ai-emoji-${i}`}
          role="option"
          aria-selected={i === sel}
          className={`ai-slash-item ai-emoji-item ${i === sel ? 'is-selected' : ''}`}
          onMouseEnter={() => onHover(i)}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(item);
          }}
        >
          <span className="ai-emoji-glyph" aria-hidden>
            {item.emoji}
          </span>
          <div className="ai-slash-text">
            <div className="ai-slash-name">:{mark(item.code)}:</div>
          </div>
        </div>
      ))}
    </div>
  );
}
