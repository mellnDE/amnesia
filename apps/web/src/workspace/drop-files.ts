import { joinPath, t } from '@vault/shared';

/**
 * Files and folders dropped from the Finder/Explorer onto the file tree (2.18.2, Q-17). A dropped folder only shows
 * up as a nameless File in `dataTransfer.files`; its content comes from the entry API (`webkitGetAsEntry`), read
 * recursively. Hidden entries (".DS_Store", ".git" …) are left out – the server refuses dot names anyway.
 */

export interface DroppedFile {
  file: File;
  /** Path relative to the drop target, with the dropped folders ("Fotos/2024/a.jpg"; a single file: its name). */
  rel: string;
}

export interface Dropped {
  files: DroppedFile[];
  /** Folders relative to the drop target, parents before their children. */
  folders: string[];
}

/** The parts of FileSystemEntry used here (also implemented by test doubles). */
export interface EntryLike {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file?(ok: (f: File) => void, fail?: (e: unknown) => void): void;
  createReader?(): { readEntries(ok: (entries: EntryLike[]) => void, fail?: (e: unknown) => void): void };
}

interface TransferLike {
  items?: ArrayLike<{ kind: string; webkitGetAsEntry?: () => EntryLike | null }> | null;
  files: ArrayLike<File>;
}

/**
 * What was dropped. Must be called right in the drop handler: the browser empties the DataTransfer afterwards, so
 * the entries are taken synchronously and only read later.
 */
export function takeDropped(dt: TransferLike): Promise<Dropped> {
  const entries: EntryLike[] = [];
  for (const it of Array.from(dt.items ?? [])) {
    if (it.kind !== 'file') continue;
    const entry = it.webkitGetAsEntry?.();
    if (entry) entries.push(entry);
  }
  const files = Array.from(dt.files);
  // No folder among them: the plain file list (also where the entry API is missing).
  if (!entries.some((e) => e.isDirectory)) return Promise.resolve({ files: files.map((file) => ({ file, rel: file.name })), folders: [] });
  return readEntries(entries);
}

/** Limits of a folder drop (B-5): nesting depth and entries in all. */
export const MAX_DROP_DEPTH = 32;
export const MAX_DROP_ENTRIES = 5000;

/** Thrown when a dropped folder tree is too big; its message is the hint for the user. */
export class DropTooLarge extends Error {}

export async function readEntries(entries: EntryLike[]): Promise<Dropped> {
  const out: Dropped = { files: [], folders: [] };
  let count = 0;
  const walk = async (entry: EntryLike, rel: string, depth: number) => {
    if (entry.name.startsWith('.')) return;
    if (depth > MAX_DROP_DEPTH) throw new DropTooLarge(t('Die Ordner sind zu tief verschachtelt (höchstens {max} Ebenen).', { max: MAX_DROP_DEPTH }));
    if (++count > MAX_DROP_ENTRIES) throw new DropTooLarge(t('Zu viele Dateien und Ordner (höchstens {max}). Bitte in kleineren Teilen hochladen.', { max: MAX_DROP_ENTRIES }));
    if (entry.isFile && entry.file) {
      const file = await new Promise<File>((ok, fail) => entry.file!(ok, fail));
      out.files.push({ file, rel });
    } else if (entry.isDirectory && entry.createReader) {
      out.folders.push(rel);
      const reader = entry.createReader();
      // readEntries hands out the entries in batches (Chrome: 100 at a time) until an empty one.
      for (;;) {
        const batch = await new Promise<EntryLike[]>((ok, fail) => reader.readEntries(ok, fail));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${rel}/${child.name}`, depth + 1);
      }
    }
  };
  for (const e of entries) await walk(e, e.name, 1);
  return out;
}

/**
 * Where everything goes in `folder`: a dropped folder whose name is taken there gets a free one ("Fotos 1") – it is
 * never merged into the existing folder. Returns the folders to create and each file's target folder.
 */
export function placeDropped(d: Dropped, folder: string, existing: Iterable<string>): { folders: string[]; files: { file: File; folder: string }[] } {
  // Compared like the server (NFC, any case): "fotos" is taken by "Fotos" on macOS/Windows (B-5).
  const fold = (p: string) => p.normalize('NFC').toLowerCase();
  const taken = new Set([...existing].map(fold));
  const top = new Map<string, string>();
  for (const f of d.folders) {
    const head = f.split('/')[0]!;
    if (top.has(head)) continue;
    const wanted = joinPath(folder, head);
    let free = wanted;
    for (let i = 1; taken.has(fold(free)); i++) free = `${wanted} ${i}`;
    taken.add(fold(free));
    top.set(head, free);
  }
  const place = (rel: string) => {
    const [head, ...rest] = rel.split('/');
    const base = top.get(head!);
    return base ? (rest.length ? `${base}/${rest.join('/')}` : base) : joinPath(folder, rel);
  };
  return {
    folders: d.folders.map(place),
    files: d.files.map(({ file, rel }) => {
      const p = place(rel);
      const i = p.lastIndexOf('/');
      return { file, folder: i < 0 ? '' : p.slice(0, i) };
    }),
  };
}
