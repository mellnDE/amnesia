import { basename, extname, isTextFile, joinPath, t, uniquePath } from '@vault/shared';
import { extensionForMime, planPaste, type ClipboardLike } from '@vault/editor';
import { zonedParts } from '../lib/time';

/**
 * Names and copy targets for pasting into the vault (2.18.2, A-4).
 *
 * Pasted images usually have no real name ("image.png" in Chrome and WKWebView, "" for images from
 * HTML). Obsidian calls them "Pasted image 20261020140312.png"; here they become
 * "Eingefügtes Bild 2026-10-20 14.03.12.png" – wall time of the interface time zone, a fixed,
 * sortable format (locale formats contain "/" and ":", which are not allowed in file names).
 */

/** Bidi controls and zero-width characters: invisible, and able to disguise an extension ("gpj.exe"). */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]/g;
/** Device names Windows does not allow as file names (also with an extension). */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i;
/** Longest file name in UTF-8 bytes (most file systems allow 255). */
export const MAX_NAME_BYTES = 200;
/** Largest upload the server takes (octet-stream body limit in apps/server/src/app.ts). */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
/** Largest text file copied as text: `createEntry` takes at most 10,000,000 characters (packages/shared/src/api.ts), and bytes ≥ characters. */
export const MAX_TEXT_COPY_BYTES = 10_000_000;

const utf8 = new TextEncoder();
const bytes = (s: string) => utf8.encode(s).length;

/** Cuts `s` to `max` UTF-8 bytes without splitting a character (surrogate pairs stay whole). */
function clampBytes(s: string, max: number): string {
  let out = '';
  let n = 0;
  for (const ch of s) {
    const b = bytes(ch);
    if (n + b > max) break;
    out += ch;
    n += b;
  }
  return out;
}

/**
 * A file name that works on every system: no `\/:*?"<>|`, control, bidi or zero-width characters,
 * no leading dots (hidden), no dots/spaces at the end, no Windows device names, at most 200 UTF-8 bytes
 * with the extension kept. Empty when nothing is left (or only an extension: ".png").
 */
export function safeFileName(name: string): string {
  const clean = name.normalize('NFC').replace(INVISIBLE, '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '-').trim();
  // Only an extension (".png"): no name at all.
  if (/^\.+[^.]*$/.test(clean)) return '';
  const dot = clean.lastIndexOf('.');
  const hasExt = dot > 0 && /^[\p{L}\p{N}]{1,16}$/u.test(clean.slice(dot + 1));
  const ext = hasExt ? clean.slice(dot + 1) : '';
  const trimBase = (b: string) => b.replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  let base = trimBase(hasExt ? clean.slice(0, dot) : clean);
  if (!base) return '';
  const first = base.split('.')[0];
  if (RESERVED.test(first)) base = `${first}_${base.slice(first.length)}`;
  base = trimBase(clampBytes(base, MAX_NAME_BYTES - (ext ? bytes(ext) + 1 : 0)));
  return ext ? `${base}.${ext}` : base;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "2026-10-20 14.03.12" – wall time in `tz` (the interface time zone), safe in file names. */
export function pasteStamp(now: Date, tz: string | undefined): string {
  const p = zonedParts(now, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}.${pad(p.minute)}.${pad(p.second)}`;
}

/**
 * The vault file name for an uploaded file: its own (cleaned) name, or "Eingefügtes Bild <time>.png" when it has none.
 * Pasted files with a generic name ("image.png", "Pasted Graphic 2", "blob") already come nameless from planPaste,
 * so a dropped "image.png" keeps its name.
 */
export function pastedFileName(file: { name: string; type: string }, now: Date, tz: string | undefined): string {
  const own = safeFileName(file.name ?? '');
  if (own) {
    // A real name without extension ("Foto" from some apps): add the one of its type.
    return extname(own) || !file.type ? own : safeFileName(`${own}.${extensionForMime(file.type)}`);
  }
  const fromName = /\.([a-z0-9]{1,16})$/i.exec(file.name ?? '')?.[1]?.toLowerCase();
  const ext = file.type ? extensionForMime(file.type) : fromName || 'bin';
  const label = file.type.startsWith('image/') ? t('Eingefügtes Bild {time}', { time: pasteStamp(now, tz) }) : t('Eingefügt {time}', { time: pasteStamp(now, tz) });
  return safeFileName(`${label}.${ext}`);
}

/**
 * `wanted`, or "Name 1.ext", "Name 2.ext" … (folders: "Name 1" even with a dot) when a path of the same name is taken in
 * any spelling the server takes for the same file (case, Unicode form; Q-114, Q-134) – like Obsidian, which finds
 * "Notiz.md" taken by "notiz.md" on macOS and Windows. `taken` may grow (several uploads in a row).
 */
export function freePath(taken: Iterable<string>, wanted: string, type: 'file' | 'folder' = 'file'): string {
  const folded = new Set([...taken].map(foldPath));
  const has = { has: (p: string) => folded.has(foldPath(p)) } as Set<string>;
  if (type === 'file') return uniquePath(has, wanted);
  let target = wanted;
  for (let i = 1; has.has(target); i++) target = `${wanted} ${i}`;
  return target;
}

export interface CopyStep {
  /** Source path (null: a folder to create). */
  from: string | null;
  to: string;
  type: 'file' | 'folder';
}

/**
 * Steps to paste a copied vault entry into `folder` (file tree: Mod+C, then Mod+V on a folder):
 * a free name like "Bild 1.png" when taken, folders with everything inside. Empty when a folder would go into itself.
 */
export function copySteps(entries: ReadonlyMap<string, { type: 'file' | 'folder' }>, source: string, folder: string): CopyStep[] {
  const entry = entries.get(source);
  if (!entry) return [];
  if (entry.type === 'folder' && (folder === source || folder.startsWith(source + '/'))) return [];
  const wanted = joinPath(folder, basename(source));
  // Taken in another spelling counts too (Q-114); folders: "Name 1", even when the name has a dot ("v1.2" is no extension).
  const target = freePath(entries.keys(), wanted, entry.type);
  if (entry.type === 'file') return [{ from: source, to: target, type: 'file' }];
  const steps: CopyStep[] = [{ from: null, to: target, type: 'folder' }];
  const inside = [...entries.entries()].filter(([p]) => p.startsWith(source + '/')).sort(([a], [b]) => a.split('/').length - b.split('/').length || a.localeCompare(b));
  for (const [p, e] of inside) steps.push({ from: e.type === 'file' ? p : null, to: target + p.slice(source.length), type: e.type });
  return steps;
}

type Protection = { path: string; isFolder: boolean; unlocked?: boolean; lockRead?: boolean };

/**
 * Why copying `source` into `folder` is refused, checked before the first step (no half copies); null = fine.
 * Read-protected content may only be copied within its protection: a copy elsewhere – or of a protected file
 * or folder itself, whose protection is bound to its path – would be readable without the password.
 * Write protections do not count (everyone can read them). Sizes are checked here too.
 * `locked(path)`: still locked for reading (`lockOf(path).read`), `lockedWrite(folder)` for writing.
 */
export function copyProblem(
  entries: ReadonlyMap<string, { type: 'file' | 'folder'; size?: number }>,
  protections: readonly Protection[],
  source: string,
  folder: string,
  locked: { read: (path: string) => boolean; write: (path: string) => boolean },
): string | null {
  const entry = entries.get(source);
  if (!entry) return t('Die kopierte Datei gibt es nicht mehr.');
  // Paths compared like the server does (apps/server/src/services/protections.ts: NFC, case-insensitive).
  const src = foldPath(source);
  const dst = foldPath(folder);
  const within = (path: string, base: string) => path === base || path.startsWith(base + '/');
  if (entry.type === 'folder' && within(dst, src)) return t('Ein Ordner kann nicht in sich selbst kopiert werden.');
  // Only read protections can leak: a write protection is readable for everyone (templates may be copied).
  for (const p of protections) {
    if (!p.lockRead) continue;
    const pp = foldPath(p.path);
    const covers = (path: string) => (p.isFolder ? within(path, pp) : path === pp);
    if (pp === src || pp.startsWith(src + '/') || (covers(src) && !covers(dst))) return t('Geschützte Notizen lassen sich nur innerhalb ihres Schutzes kopieren.');
  }
  if (folder && locked.write(folder)) return t('Der Zielordner ist gesperrt – bitte zuerst entsperren.');
  const sources = [source, ...(entry.type === 'folder' ? [...entries.keys()].filter((p) => foldPath(p).startsWith(src + '/')) : [])];
  if (sources.some((p) => locked.read(p))) return t('Enthält gesperrte Inhalte – bitte zuerst entsperren.');
  // Sizes up front, so a copy does not stop half-way: text goes as JSON (10 million characters), the rest as upload (200 MB).
  for (const p of sources) {
    const e = entries.get(p);
    if (e?.type !== 'file' || e.size === undefined) continue;
    const text = isTextFile(p);
    const max = text ? MAX_TEXT_COPY_BYTES : MAX_UPLOAD_BYTES;
    if (e.size > max) return t('„{name}“ ist zu groß (höchstens {max} MB).', { name: basename(p), max: text ? 10 : max / 1024 / 1024 });
  }
  return null;
}

/** Path as the server compares it: separators, "." and empty parts, NFC, lower case. */
export const foldPath = (path: string) =>
  path
    .replace(/\\/g, '/')
    .split('/')
    .filter((p) => p !== '' && p !== '.')
    .join('/')
    .normalize('NFC')
    .toLowerCase();

/* ------------------------------------------------------------------ file tree: Mod+C / Mod+V */

/**
 * Entries copied in the file tree (Mod+C or "Kopieren"; several with a multiple selection, 2.19); `onClipboard`: their
 * paths (one per line) also went to the system clipboard.
 */
let copied: { paths: string[]; onClipboard: boolean } | null = null;

export function rememberCopied(path: string | readonly string[] | null, onClipboard = true): void {
  const paths = path === null ? [] : typeof path === 'string' ? [path] : [...path];
  copied = paths.length ? { paths, onClipboard } : null;
}

/** What goes to the system clipboard as text for copied tree entries: their paths, one per line. */
export const copiedText = (paths: readonly string[]) => paths.join('\n');

/**
 * Mod+C / "Kopieren" on a tree row (Q-115): null when the entry may be copied, else the hint to show ('' = nothing to
 * say, the entry is gone). A refused copy forgets the one before – Mod+V must not paste an older entry instead.
 */
export function copyRefusal(o: { exists: boolean; lockedRead: boolean }): string | null {
  if (o.exists && !o.lockedRead) return null;
  rememberCopied(null);
  return o.exists ? t('Gesperrt – bitte zuerst entsperren.') : '';
}

/** Mod+V on a folder of the tree that is locked for writing (Q-115): the hint instead of silence. */
export const lockedFolderHint = () => t('Der Zielordner ist gesperrt – bitte zuerst entsperren.');

export type TreePaste = { path: string } | { paths: string[] } | { files: File[] } | { srcs: string[] };

const getData = (data: ClipboardLike, type: string) => {
  try {
    return data.getData(type) ?? '';
  } catch {
    return '';
  }
};

/**
 * What Mod+V / "Einfügen" on a folder of the file tree pastes: files from the clipboard (screenshots,
 * Finder, "Copy image") are uploaded; otherwise the entry copied in the tree is duplicated – as long as
 * the clipboard was not overwritten with other text since. `canCopy` checks that the entry still exists and may be read.
 */
export function treePasteSource(data: ClipboardLike | null, canCopy: (path: string) => boolean): TreePaste | null {
  if (data) {
    const plan = planPaste(data, { markdown: false });
    if (plan?.kind === 'files') return { files: plan.files };
    if (plan?.kind === 'image-sources') return { srcs: plan.srcs };
  }
  if (!copied) return null;
  const paths = copied.paths.filter(canCopy);
  if (!paths.length) return null;
  const text = data ? getData(data, 'text/plain').trim() : '';
  if (text && text !== copiedText(copied.paths) && copied.onClipboard) return null;
  return copied.paths.length === 1 ? { path: paths[0]! } : { paths };
}
