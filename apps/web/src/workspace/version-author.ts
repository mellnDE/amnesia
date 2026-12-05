import { t } from '@vault/shared';

/**
 * Authors the server writes itself into the version history (apps/server/src/services/workspace.ts): German texts that
 * are translation keys, shown in the user's language (2.18.3, Q-183). User names stay as they are.
 */
const SYSTEM_AUTHORS = new Set(['Sicherung: Speichern fehlgeschlagen', 'Externe Änderung', 'System']);

export function versionAuthor(author: string | null | undefined): string {
  if (!author) return t('Unbekannt');
  return SYSTEM_AUTHORS.has(author) ? t(author) : author;
}
