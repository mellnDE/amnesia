import { locale, t, tn } from '@vault/shared';

/**
 * A number with its noun in singular or plural ("1 Notiz", "3 Notizen"; 2.18.2, Q-62), for sentences with
 * several counts: each count gets its own form. Where German has one form ("Ordner") the singular key is
 * "1 …", so English still gets "1 folder".
 */
const fmt = (n: number) => n.toLocaleString(locale());

export const countNotes = (n: number) => tn(n, '{n} Notiz', '{n} Notizen', { n: fmt(n) });
export const countFiles = (n: number) => tn(n, '{n} Datei', '{n} Dateien', { n: fmt(n) });
export const countFolders = (n: number) => tn(n, '1 Ordner', '{n} Ordner', { n: fmt(n) });
/** Dative ("aus 3 Ordnern"). */
export const countFoldersDative = (n: number) => tn(n, '1 Ordner', '{n} Ordnern', { n: fmt(n) });
export const countLinks = (n: number) => tn(n, '{n} Link', '{n} Links', { n: fmt(n) });
export const countEdges = (n: number) => tn(n, '{n} Verbindung', '{n} Verbindungen', { n: fmt(n) });
export const countVaults = (n: number) => tn(n, '{n} Vault', '{n} Vaults', { n: fmt(n) });
export const countOtherFiles = (n: number) => tn(n, '{n} weitere Datei', '{n} weitere Dateien', { n: fmt(n) });

/**
 * Toast after importing a vault (Q-99). The server counts every file (`files`, notes included) and the notes
 * among them: the rest are the other files ("1 Notiz, 1 weitere Datei").
 */
export function importSummary(name: string, notes: number, files: number): string {
  const others = Math.max(0, files - notes);
  return others ? t('„{name}“ importiert: {notes}, {files}', { name, notes: countNotes(notes), files: countOtherFiles(others) }) : t('„{name}“ importiert: {notes}', { name, notes: countNotes(notes) });
}

/**
 * Toast after an import that left entries out (2.24, V1-08): how many, and up to three names with the reason of the
 * first one ("Groß-/Kleinschreibung", "ungültiger Name", "Verknüpfung", "unter Windows reserviert", "doppelt").
 */
export function skippedSummary(s: { count: number; entries: { path: string; reason: string }[] }): string {
  const why: Record<string, string> = {
    case: t('gleicher Name in anderer Groß-/Kleinschreibung'),
    name: t('ungültiger Name'),
    link: t('Verknüpfung oder Sonderdatei'),
    reserved: t('unter Windows reservierter Name'),
    exists: t('doppelt'),
  };
  const names = s.entries.slice(0, 3).map((e) => `${e.path} (${why[e.reason] ?? e.reason})`).join(', ');
  const more = s.count > 3 ? ' …' : '';
  return tn(s.count, '{n} Eintrag übersprungen: {names}', '{n} Einträge übersprungen: {names}', { n: fmt(s.count), names: names + more });
}
