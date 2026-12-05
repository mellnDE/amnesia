import { locale, t, tn, type AiAttachment, type AiLibraryFile, type AiLibrarySort, type AiLibraryType } from '@vault/shared';

/** Pure helpers of the page "Dateien" (2.23): labels, sizes, dates, selections. */

/** The type chips in their order, with their name. */
export const LIBRARY_CHIPS: { type: AiLibraryType | ''; label: () => string }[] = [
  { type: '', label: () => t('Alle') },
  { type: 'image', label: () => t('Bilder') },
  { type: 'document', label: () => t('Dokumente') },
  { type: 'table', label: () => t('Tabellen') },
  { type: 'presentation', label: () => t('Präsentationen') },
  { type: 'code', label: () => t('Code & Text') },
  { type: 'other', label: () => t('Sonstige') },
];

export const SORT_LABELS: Record<AiLibrarySort, () => string> = {
  new: () => t('Neueste zuerst'),
  old: () => t('Älteste zuerst'),
  name: () => t('Name'),
  size: () => t('Größe'),
};

/** Bytes as people read them, up to GB: "248 KB", "1,2 GB". */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  const mb = n / 1024 / 1024;
  if (mb < 1024) return `${mb.toLocaleString(locale(), { maximumFractionDigits: 1 })} MB`;
  return `${(mb / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 })} GB`;
}

/** "1,2 GB belegt · 248 Dateien". */
export function usageText(bytes: number, count: number): string {
  return `${t('{size} belegt', { size: formatBytes(bytes) })} · ${tn(count, '{n} Datei', '{n} Dateien')}`;
}

/** "1,2 GB von 2 GB" (2.23, the admin's space per user). */
export function limitText(bytes: number, limit: number): string {
  return t('{used} von {limit}', { used: formatBytes(bytes), limit: formatBytes(limit) });
}

/** When a file came: "heute, 15:21", "gestern, 14:01", "3. Nov.", older years with the year. */
export function libraryDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  const time = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return t('heute, {time}', { time });
  if (diff === 1) return t('gestern, {time}', { time });
  return d.toLocaleDateString(locale(), d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A chat's name (an untitled one says so). */
export const chatName = (title: string) => title.trim() || t('Neuer Chat');

/** The attachment a library file becomes in the input. */
export const asAttachment = (f: AiLibraryFile): AiAttachment => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, kind: f.kind });

/** Toggles one id in a selection (a new set). */
export function toggled(sel: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(sel);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** How many of `add` still fit next to `have` attachments (at most `max` per message). */
export function roomFor(have: number, add: number, max: number): { take: number; dropped: number } {
  const take = Math.max(0, Math.min(add, max - have));
  return { take, dropped: add - take };
}

/** The warning when attachments did not fit (null: all did). */
export function droppedText(dropped: number, max: number): string | null {
  return dropped > 0 ? tn(dropped, 'Höchstens {max} Anhänge pro Nachricht – {n} Datei wurde nicht angehängt.', 'Höchstens {max} Anhänge pro Nachricht – {n} Dateien wurden nicht angehängt.', { max }) : null;
}
