import { basename, dirname, isMarkdown, noteTitle, t, tn, type FileVersionDTO } from '@vault/shared';
import type { TrashItemDTO } from '@vault/api-client';

/** "Gelöschte Dateien" (2.18.2, Q-24): the vault trash together with notes that only their history keeps. */

export type DeletedVersions = FileVersionDTO & { versions: number };

/** A row of the dialog: an entry of the vault trash, or a note known only from its history. */
export type DeletedRow = { kind: 'trash'; key: string; at: string; item: TrashItemDTO } | { kind: 'history'; key: string; at: string; file: DeletedVersions };

/** Newest first; a note that is in the trash is listed once – as trash entry (it comes back with its history). */
export function deletedRows(trash: TrashItemDTO[], history: DeletedVersions[]): DeletedRow[] {
  const inTrash = new Set(trash.flatMap((i) => i.versionIds));
  return [
    ...trash.map((item): DeletedRow => ({ kind: 'trash', key: `t:${item.name}`, at: item.deletedAt, item })),
    ...history.filter((f) => !inTrash.has(f.id)).map((file): DeletedRow => ({ kind: 'history', key: `h:${file.id}`, at: file.createdAt, file })),
  ].sort((a, b) => b.at.localeCompare(a.at));
}

/** Name of a deleted entry as the tree shows it (notes without ".md"). */
export const deletedName = (path: string, type: 'file' | 'folder') => (type === 'file' && isMarkdown(path) ? noteTitle(path) : basename(path));

/**
 * The row chosen once the list has loaded (2.18.2, Q-87): the one chosen before when it is still there, else the newest –
 * so the detail column shows a preview and "Wiederherstellen" right away instead of an empty space.
 */
export function initialRow(rows: DeletedRow[], current: DeletedRow | null): DeletedRow | null {
  return (current && rows.find((r) => r.key === current.key)) || rows[0] || null;
}

/**
 * Second line of a row (2.18.3, Q-187): the folder it was in, not the whole path – the name stands above it once (a
 * long name showed twice). The vault root shows no folder.
 */
export function deletedHint(r: DeletedRow, ago: (iso: string) => string): string {
  if (r.kind === 'trash') return [dirname(r.item.path), r.item.type === 'folder' ? tn(r.item.files, '{n} Datei', '{n} Dateien') : null, t('Papierkorb'), ago(r.item.deletedAt)].filter(Boolean).join(' · ');
  return [dirname(r.file.path), `${r.file.versions} ${r.file.versions === 1 ? t('Version') : t('Versionen')}`, ago(r.file.createdAt)].filter(Boolean).join(' · ');
}
