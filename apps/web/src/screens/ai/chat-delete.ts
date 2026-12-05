import { t, tn, type AiChatSummary } from '@vault/shared';
import { api } from '../../lib/connection';
import { choose, confirm } from '../../components/ui';
import { chatTitle, deleteChat } from './store';

/**
 * Deleting a chat (2.24, "Chat löschen fragt"): when the chat has files of the library that no other chat uses, the
 * dialog offers "Dateien behalten" (the default, as before) or "Dateien mit löschen" – the latter deletes them like the
 * page "Dateien" does (out of every message, from the disk). Files other chats use always stay. Temporary chats leave
 * nothing behind anyway: they ask as before.
 */

/** What the dialog offers for a chat with `own` files only it uses (none: the plain confirmation). */
export function deleteChatDialog(title: string, own: number): { kind: 'confirm'; message: string } | { kind: 'choice'; message: string; choices: { id: 'keep' | 'files'; label: string; primary?: boolean; danger?: boolean }[] } {
  if (own <= 0) return { kind: 'confirm', message: t('„{title}“ wird endgültig gelöscht.', { title }) };
  return {
    kind: 'choice',
    message: tn(own, '„{title}“ wird endgültig gelöscht. 1 Datei in „Dateien“ gehört nur zu diesem Chat – behalten oder mit löschen?', '„{title}“ wird endgültig gelöscht. {n} Dateien in „Dateien“ gehören nur zu diesem Chat – behalten oder mit löschen?', { title }),
    choices: [
      { id: 'files', label: t('Dateien mit löschen'), danger: true },
      { id: 'keep', label: t('Dateien behalten'), primary: true },
    ],
  };
}

/** Asks and deletes the chat (with its own files when chosen). */
export async function askDeleteChat(c: AiChatSummary) {
  let own = 0;
  if (!c.temporary) {
    try {
      own = (await api.aiChatFilesCount(c.id)).own;
    } catch {
      // Unknown: ask as before (the files stay).
    }
  }
  const d = deleteChatDialog(chatTitle(c), own);
  if (d.kind === 'confirm') {
    if (await confirm({ title: t('Chat löschen?'), message: d.message, okLabel: t('Löschen'), danger: true })) await deleteChat(c.id);
    return;
  }
  const choice = await choose({ title: t('Chat löschen?'), message: d.message, choices: d.choices });
  if (choice) await deleteChat(c.id, { files: choice === 'files' });
}
