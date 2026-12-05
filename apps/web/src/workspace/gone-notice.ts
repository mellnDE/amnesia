import type { TrashItemDTO } from '@vault/api-client';
import { basename, isMarkdown, noteTitle, t, tn } from '@vault/shared';
import type { ToastAction } from '../lib/store';

/**
 * An open note deleted elsewhere (another user, another device, the AI, outside the app) closes its tab – with a
 * notice instead of silently (Q-71 e): "„X“ wurde gelöscht" and, when the vault trash holds it, "Wiederherstellen";
 * otherwise the text last seen here can be copied (the edits since the last store would be lost).
 */

/** Paths deleted through this window (store.remove): their tabs close with the own "gelöscht" notice. */
const deletingHere = new Map<string, number>();

/** Marks `path` (and everything below it) as deleted here for a few seconds – the tree update may come first. */
export function markDeletedHere(path: string): () => void {
  deletingHere.set(path, Date.now() + 10_000);
  return () => deletingHere.delete(path);
}

function deletedHere(path: string): boolean {
  const now = Date.now();
  for (const [p, until] of deletingHere) {
    if (until < now) deletingHere.delete(p);
    else if (path === p || path.startsWith(p + '/')) return true;
  }
  return false;
}

export interface GoneTab {
  path: string;
  id?: string;
}

/** The tabs of `before` whose files are gone (not in `kept`) and were not deleted here, one per path. */
export function goneElsewhere(before: GoneTab[], kept: GoneTab[]): GoneTab[] {
  const still = new Set(kept.map((t) => t.path));
  const keptIds = new Set(kept.map((t) => t.id).filter(Boolean));
  const out = new Map<string, GoneTab>();
  for (const t of before) if (!still.has(t.path) && !(t.id && keptIds.has(t.id)) && !deletedHere(t.path)) out.set(t.path, t);
  return [...out.values()];
}

/** The newest trash entry holding `path` (the note itself or a deleted folder around it). */
export function trashEntryFor(items: TrashItemDTO[], path: string): TrashItemDTO | null {
  const hits = items.filter((i) => i.path === path || (i.type === 'folder' && path.startsWith(i.path + '/')));
  return hits.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))[0] ?? null;
}

export interface GoneDeps {
  canWrite: boolean;
  /** Live text of the note here (null when not loaded). */
  text: (tab: GoneTab) => string | null;
  trash: () => Promise<TrashItemDTO[]>;
  restore: (name: string) => Promise<unknown>;
  copy: (text: string) => Promise<void>;
  toast: (message: string, kind: 'info' | 'error' | 'success', timeout?: number, action?: ToastAction) => void;
  toastError: (e: unknown) => void;
}

const label = (path: string) => (isMarkdown(path) ? noteTitle(path) : basename(path));

/** Tells about tabs closed because their files were deleted elsewhere. */
export async function tellGone(tabs: GoneTab[], d: GoneDeps): Promise<void> {
  if (!tabs.length) return;
  if (tabs.length > 1) return d.toast(tn(tabs.length, '{n} geöffnete Datei wurde gelöscht', '{n} geöffnete Dateien wurden gelöscht'), 'info', 8000);
  const { path } = tabs[0];
  const name = label(path);
  // Captured now: the document goes away with the tab.
  const text = d.text(tabs[0]);
  const entry = d.canWrite ? trashEntryFor(await d.trash().catch(() => []), path) : null;
  const message = t('„{name}“ wurde gelöscht', { name });
  if (entry) {
    const run = () =>
      void d.restore(entry.name).then(
        () => d.toast(t('„{name}“ wiederhergestellt', { name }), 'success'),
        (e) => d.toastError(e),
      );
    return d.toast(message, 'info', 15_000, { label: t('Wiederherstellen'), run });
  }
  if (text) {
    const run = () =>
      void d.copy(text).then(
        () => d.toast(t('Text kopiert'), 'success'),
        (e) => d.toastError(e),
      );
    return d.toast(message, 'info', 15_000, { label: t('Text kopieren'), run });
  }
  d.toast(message, 'info', 8000);
}
