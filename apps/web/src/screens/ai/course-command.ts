import { t } from '@vault/shared';
import type { SlashItem } from './SlashMenu';

/**
 * `/kurs <Thema>` (2.26, T5): asks the AI for a course on a topic – it researches with the tools it has (notes,
 * files, web) and builds it with `course_create`. Only a question in the user's name, written out so that it stays
 * readable in the chat.
 */

export const courseCommand = (): SlashItem => ({ kind: 'command', id: 'kurs', name: 'kurs', description: t('Kurs anlegen: Die KI recherchiert und baut einen Lernpfad mit Kapiteln, Lektionen und Quizzen.'), group: t('Befehle') });

/** "/kurs Thema" → the topic ('' for "/kurs" alone); null for any other text. */
export function parseCourseCommand(text: string): string | null {
  const m = /^\/kurs(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return m ? (m[1] ?? '').trim() : null;
}

/** The question sent for a topic. */
export function courseQuestion(topic: string): string {
  return t('Lege mir einen Kurs (Lernpfad) zum Thema „{topic}“ an. Recherchiere zuerst mit den Werkzeugen, die du hast (meine Notizen und Dateien, die Websuche), plane dann Kapitel und Lektionen in sinnvoller Reihenfolge und lege den Kurs mit course_create an – mit einem abwechslungsreichen Quiz am Ende jedes Kapitels, den Quellen in den Lektionen und dem Lernpfad (Vorkenntnisse mit Anleitung, weiterführende Themen).', { topic });
}
