/**
 * Notes embedded in the reading view and the live preview (![[Note]]): read once and kept until the source changes (Q-13).
 * One cache per workspace (= per vault and sign-in, the store is made anew for both), keyed by path and the file's
 * modification stamp from the tree; read-locked notes are never shown and are dropped from the cache.
 */
export interface EmbedSource {
  /** Text of a note from the server. */
  readText(path: string): Promise<string>;
  /** Changes whenever the file changes (mtime and size in the tree); null when the file is unknown. */
  stamp(path: string): string | null;
  /** Read lock in force for this session (protected and not unlocked). */
  locked(path: string): boolean;
}

interface Entry {
  stamp: string | null;
  text: string | null;
  /** Readers that asked while the text was loading: all of them re-render once it is there (reading view and editor). */
  waiting: Set<() => void> | null;
}

/**
 * Bounds of a workspace's cache (2.19): the least recently read notes go first, never one still loading. A widget on
 * screen keeps its text anyway (its reader holds what it showed) and the note loads anew on its next render.
 */
export const embedCacheLimits = { chars: 4_000_000, entries: 100 };

const caches = new WeakMap<object, Map<string, Entry>>();
/** The texts the readers of a workspace last showed (forgetLockedEmbeds clears them too). */
const readerCopies = new WeakMap<object, Set<WeakRef<Map<string, string>>>>();

/**
 * Drops the least recently read loaded entries until the cache is within its bounds – never `keep` (the note just
 * loaded: dropped at once, its readers would load it again and again).
 */
function trim(map: Map<string, Entry>, keep: string): void {
  let chars = 0;
  for (const e of map.values()) chars += e.text?.length ?? 0;
  // A Map iterates in insertion order: every read re-inserts its entry, so the oldest come first.
  for (const [path, e] of map) {
    if (map.size <= embedCacheLimits.entries && chars <= embedCacheLimits.chars) break;
    if (e.waiting || path === keep) continue;
    map.delete(path);
    chars -= e.text?.length ?? 0;
  }
}

/** `readNote` for renderMarkdown, and whether what it read has changed since. */
export interface EmbedReader {
  (path: string): string | null;
  /**
   * True once after a note this reader read (also an embed in an embed) got another version or lock state – the
   * embeds need rendering anew then; any other change of the tree does not concern them (2.19, M1).
   */
  stale(): boolean;
}

/** `readNote` for renderMarkdown: the cached text, or null while it loads (`onLoad` re-renders once it is there). */
export function embedNoteReader(owner: object, src: EmbedSource, onLoad: () => void): EmbedReader {
  let cache = caches.get(owner);
  if (!cache) caches.set(owner, (cache = new Map()));
  const map = cache;
  /** What this reader saw of each note it read: version and lock. */
  const seen = new Map<string, string>();
  /** The text this reader last showed per note (most recent last, bounded like the cache): kept while a dropped entry reloads. */
  const shown = new Map<string, string>();
  let copies = readerCopies.get(owner);
  if (!copies) readerCopies.set(owner, (copies = new Set()));
  for (const ref of copies) if (!ref.deref()) copies.delete(ref);
  copies.add(new WeakRef(shown));
  const show = (path: string, text: string | null) => {
    shown.delete(path);
    if (text === null) return null;
    shown.set(path, text);
    // Bounded like the cache, by number and by characters (the newest – just shown – always stays). Counted anew: also
    // forgetLockedEmbeds takes texts out (at most 100 entries).
    let chars = 0;
    for (const t of shown.values()) chars += t.length;
    for (const [p, t] of shown) {
      if ((shown.size <= embedCacheLimits.entries && chars <= embedCacheLimits.chars) || p === path) break;
      shown.delete(p);
      chars -= t.length;
    }
    return text;
  };
  const state = (path: string) => `${src.locked(path) ? 'L' : 'U'}${src.stamp(path) ?? ''}`;
  const read = (path: string): string | null => {
    seen.set(path, state(path));
    if (src.locked(path)) {
      map.delete(path);
      return show(path, null);
    }
    const stamp = src.stamp(path);
    const hit = map.get(path);
    if (hit && hit.stamp === stamp) {
      hit.waiting?.add(onLoad);
      // Most recently read: last to be dropped.
      map.delete(path);
      map.set(path, hit);
      return show(path, hit.text ?? shown.get(path) ?? null);
    }
    // Keep showing the previous text while the new one loads (no flicker on every change, nor after being dropped).
    const entry: Entry = { stamp, text: hit?.text ?? null, waiting: new Set([onLoad]) };
    map.delete(path);
    map.set(path, entry);
    src.readText(path).then(
      (text) => {
        if (map.get(path) !== entry) return;
        entry.text = src.locked(path) ? null : text;
        const waiting = entry.waiting;
        entry.waiting = null;
        trim(map, path);
        for (const fn of waiting ?? []) fn();
      },
      () => {
        if (map.get(path) === entry) map.delete(path);
      },
    );
    return show(path, entry.text ?? shown.get(path) ?? null);
  };
  return Object.assign(read, {
    stale() {
      let changed = false;
      for (const path of [...shown.keys()]) if (src.locked(path)) show(path, null);
      for (const [path, was] of seen) {
        const now = state(path);
        if (now === was) continue;
        seen.set(path, now);
        changed = true;
      }
      return changed;
    },
  });
}

/** Drops the text of notes read-locked now (locked again after an unlock): no clear text stays in memory (2.19, K2). */
export function forgetLockedEmbeds(owner: object, locked: (path: string) => boolean): void {
  const map = caches.get(owner);
  if (map) for (const path of [...map.keys()]) if (locked(path)) map.delete(path);
  for (const ref of readerCopies.get(owner) ?? []) {
    const shown = ref.deref();
    if (shown) for (const path of [...shown.keys()]) if (locked(path)) shown.delete(path);
  }
}

/** Forgets all embedded notes of a workspace (tests, sign-out). */
export function clearEmbedCache(owner: object): void {
  caches.delete(owner);
  for (const ref of readerCopies.get(owner) ?? []) ref.deref()?.clear();
  readerCopies.delete(owner);
}
