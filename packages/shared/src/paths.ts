/**
 * Vault-relative path helpers. Paths always use "/" and never start with "/".
 */

/** Characters no file or folder name may contain (besides control characters; "/" separates the parts of a path). */
export const FORBIDDEN_NAME_CHARS = ['\\', '<', '>', ':', '"', '|', '?', '*'] as const;
/** Matches a forbidden character (or a control character) in one part of a path. */
export const FORBIDDEN_NAME_RE = new RegExp(`[${FORBIDDEN_NAME_CHARS.map((c) => '\\' + c).join('')}\\u0000-\\u001f]`);
const FORBIDDEN = FORBIDDEN_NAME_RE;

/** Normalizes a vault-relative path and rejects traversal / invalid names. Returns null if invalid. */
export function normalizeVaultPath(input: string): string | null {
  if (typeof input !== 'string') return null;
  const parts = input.replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (parts.length === 0) return null;
  for (const part of parts) {
    if (part === '..' || FORBIDDEN.test(part) || part.length > 255) return null;
    if (part.endsWith(' ') || part.endsWith('.')) return null;
  }
  return parts.join('/');
}

/**
 * Longest name (one part of a path) the server accepts for *new* entries, in UTF-8 bytes (Q-65). File systems allow
 * 255 bytes per name (Linux counts bytes: 120 umlauts are already 240); the rest is kept for suffixes the server adds
 * later (" 1" in the trash, " (wiederhergestellt 2)", conflict copies). Existing longer names stay accessible.
 */
export const MAX_NAME_BYTES = 200;
/** Limit of the file system itself per name, in UTF-8 bytes. */
export const FS_NAME_BYTES = 255;

const utf8 = new TextEncoder();
export const utf8Length = (s: string) => utf8.encode(s).length;

/** The first part of `path` that is longer than `max` UTF-8 bytes, or null. */
export function longNamePart(path: string, max = MAX_NAME_BYTES): string | null {
  for (const part of path.split('/')) if (utf8Length(part) > max) return part;
  return null;
}

/**
 * `name` with `suffix` before its extension ("Notiz.md" + " 1" → "Notiz 1.md"; folders: at the end). The stem is
 * shortened – never inside a character – so the result fits in `maxBytes`.
 */
export function fitName(name: string, suffix: string, maxBytes = FS_NAME_BYTES, isFile = true): string {
  const dot = isFile ? name.lastIndexOf('.') : -1;
  const ext = dot > 0 ? name.slice(dot) : '';
  const chars = Array.from(dot > 0 ? name.slice(0, dot) : name);
  const room = maxBytes - utf8Length(ext) - utf8Length(suffix);
  let bytes = utf8Length(chars.join(''));
  while (chars.length > 1 && bytes > room) bytes -= utf8Length(chars.pop()!);
  return chars.join('') + suffix + ext;
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? path : path.slice(i + 1);
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i === -1 ? '' : path.slice(0, i);
}

export function extname(path: string): string {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
}

/** File name without the extension (used as note title, like Obsidian). */
export function noteTitle(path: string): string {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i <= 0 ? b : b.slice(0, i);
}

export function joinPath(...parts: string[]): string {
  return parts.filter(Boolean).join('/');
}

/** Text files that are edited collaboratively through a CRDT document. */
/**
 * Names Windows reserves for devices (2.24, V1-09): "CON", "nul.md", "Com1.txt" … – with any extension, any case.
 * Such a file makes the vault folder unusable over SMB and for Obsidian on Windows. Only *new* names are refused
 * (create, rename, upload, import); existing ones stay readable.
 */
const RESERVED_NAME_RE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(\..*)?$/i;
export const isReservedName = (name: string): boolean => RESERVED_NAME_RE.test(name.trim());
/** The first part of `path` with a name Windows reserves, or null. */
export function reservedNamePart(path: string): string | null {
  for (const part of path.split('/')) if (isReservedName(part)) return part;
  return null;
}

/**
 * Largest text file (UTF-8 bytes) the server opens as an editable note (2.24, V1-03) – the same bound as PUT /content
 * (10 million characters, ASCII). Larger text files stay plain files: download only, no realtime document, indexed
 * only by their beginning.
 */
export const MAX_TEXT_BYTES = 10_000_000;

export const TEXT_EXTENSIONS = ['md', 'txt', 'canvas', 'base', 'css', 'json', 'csv'] as const;

export function isTextFile(path: string): boolean {
  return (TEXT_EXTENSIONS as readonly string[]).includes(extname(path));
}

export function isMarkdown(path: string): boolean {
  return extname(path) === 'md';
}

/** Hidden / internal entries that are never exposed in the file tree. */
export function isIgnoredPath(path: string): boolean {
  return path.split('/').some((p) => p.startsWith('.') || p === 'node_modules');
}

/** `wanted`, or with " 1", " 2" … before the extension when the path is taken. */
export function uniquePath(existing: Set<string>, wanted: string): string {
  if (!existing.has(wanted)) return wanted;
  const ext = extname(wanted);
  const base = ext ? wanted.slice(0, -(ext.length + 1)) : wanted;
  for (let i = 1; ; i++) {
    const candidate = ext ? `${base} ${i}.${ext}` : `${base} ${i}`;
    if (!existing.has(candidate)) return candidate;
  }
}

/** Where attachments of a note go by the vault's setting (same folder, a subfolder next to it, a fixed folder). */
export function attachmentFolderFor(f: { attachmentLocation: 'same' | 'subfolder' | 'folder'; attachmentFolder: string; attachmentSubfolder: string }, notePath?: string | null): string {
  const noteDir = notePath ? dirname(notePath) : '';
  if (f.attachmentLocation === 'folder') return f.attachmentFolder.replace(/^\/+|\/+$/g, '');
  if (f.attachmentLocation === 'subfolder') return joinPath(noteDir, f.attachmentSubfolder.replace(/^\/+|\/+$/g, '') || 'Anhänge');
  return noteDir;
}

/**
 * A file or folder on disk whose name the app does not allow (made outside it: Finder, SMB, Obsidian on another
 * system). The tree leaves it out (Q-205); the vault settings list it (2.19).
 */
export interface InvalidNameEntry {
  path: string;
  type: 'file' | 'folder';
  /** `chars`: characters the app does not allow (listed in `chars`, control characters as "^"); `end`: a trailing
   * dot or space; `long`: more than 255 characters. */
  reason: 'chars' | 'end' | 'long';
  chars?: string;
}

/** Why the app does not allow this name (one part of a path), or null when it does. */
export function invalidNameReason(name: string): Pick<InvalidNameEntry, 'reason' | 'chars'> | null {
  const found = new Set<string>();
  for (const ch of name) {
    if (ch === '/' || FORBIDDEN.test(ch)) found.add(ch < ' ' ? '^' : ch);
  }
  if (found.size) return { reason: 'chars', chars: [...found].join('') };
  if (name.length > 255) return { reason: 'long' };
  if (name.endsWith(' ') || name.endsWith('.')) return { reason: 'end' };
  return null;
}
