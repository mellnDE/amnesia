import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Bot } from 'lucide-react';
import type { AiHelperColor } from '@vault/shared';
import { useIconComponent } from '../../components/VaultIcon';
import type { HelperMention } from './helpers';

/** A helper's tone as a class (2.32, F-17): sets `--helper`; none – the default teal. */
export const helperTone = (color: AiHelperColor | null | undefined) => (color ? `tone-${color}` : '');

/** A helper's own icon (a lucide name like the vaults'); the robot when it has none or the name is unknown. */
export function HelperIcon({ icon, size = 15, className }: { icon?: string | null; size?: number; className?: string }) {
  // While the full icon set loads: the robot (no jump in size).
  const Icon = useIconComponent(icon ?? null, Bot) ?? Bot;
  return <Icon size={size} className={className} aria-hidden />;
}

/**
 * The highlight of "@Name" mentions behind the input (2.32, F-16): a copy of the text in the same box, transparent but
 * for the mentions' background in their helper's tone. The textarea stays as it is (caret, selection, IME).
 */
export function MentionHighlight({ text, mentions, area }: { text: string; mentions: HelperMention[]; area: RefObject<HTMLTextAreaElement | null> }) {
  const mirror = useRef<HTMLDivElement>(null);
  const [gutter, setGutter] = useState(0);
  useLayoutEffect(() => {
    const el = area.current;
    const m = mirror.current;
    if (!el || !m) return;
    const sync = () => {
      m.scrollTop = el.scrollTop;
      // A scrollbar of the textarea narrows its text: the copy wraps the same way.
      setGutter(el.offsetWidth - el.clientWidth);
    };
    sync();
    el.addEventListener('scroll', sync);
    return () => el.removeEventListener('scroll', sync);
  });
  if (!mentions.length) return null;
  const parts: React.ReactNode[] = [];
  let pos = 0;
  for (const [i, m] of mentions.entries()) {
    parts.push(text.slice(pos, m.from));
    parts.push(
      <mark key={i} className={`ai-input-mention ${helperTone(m.helper.color)}`}>
        {text.slice(m.from, m.to)}
      </mark>,
    );
    pos = m.to;
  }
  // A last line break needs a character after it to take its height.
  parts.push(`${text.slice(pos)}​`);
  return (
    <div ref={mirror} className="ai-input-mirror" aria-hidden style={gutter ? { paddingRight: gutter } : undefined}>
      {parts}
    </div>
  );
}
