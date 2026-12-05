import { locale, t } from '@vault/shared';
import { chatTitle, useAi } from '../store';
import type { BlockRef } from './block-actions';
import { blockNoteMarkdown, blockNoteName } from './note-markdown';
import { openBlockNoteDialog } from './note-save';

/**
 * Saves a view as a note (2.20 extra 1, "Blöcke in Notizen"): `KI/<Titel>.md` in a vault the user picks, with a heading,
 * where it came from and the block – a ```vault-ui block with its current state, so the note continues where the card
 * left off.
 */
export async function saveBlockAsNote(ref: BlockRef): Promise<void> {
  const chat = useAi.getState().chat;
  const own = chat && chat.messages.some((m) => m.id === ref.message.id) ? chat : null;
  const markdown = blockNoteMarkdown({
    kind: ref.kind,
    source: ref.source,
    title: ref.title,
    // Mini apps keep theirs as { app } – not part of the HTML; they start fresh in a note.
    state: ref.kind === 'ui' ? ref.state : undefined,
    chat: own ? chatTitle(own) : '',
    date: new Date().toLocaleDateString(locale()),
  });
  const name = blockNoteName(ref.title, ref.kind === 'ui' ? t('Ansicht') : t('Mini-App'));
  openBlockNoteDialog({ title: ref.title, path: `${t('KI')}/${name}.md`, markdown });
}
