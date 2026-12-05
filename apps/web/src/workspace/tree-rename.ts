import { basename, dirname, FORBIDDEN_NAME_CHARS, FORBIDDEN_NAME_RE, isMarkdown, isReservedName, joinPath, noteTitle, t } from '@vault/shared';

/**
 * Renaming right in the file tree (2.18.2, A-3) and the rules shared with the other inline renames
 * (tab title, inline title): what a click/double click on a row does, what gets selected,
 * which names are refused before asking the server, and the commit/cancel flow of the field.
 */

export type EntryKind = 'note' | 'file' | 'folder';

export const entryKind = (path: string, type: 'file' | 'folder' | undefined): EntryKind => (type === 'folder' ? 'folder' : isMarkdown(path) ? 'note' : 'file');

/** Extension of a file as written ("PNG" stays "PNG"), '' for none. */
const fileExtension = (path: string): string => {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1);
};

/**
 * The name shown in the field. Like Obsidian the extension is protected: notes without ".md", other files (attachments,
 * bases) without their extension, which a rename keeps (see renameTarget). Folders with their full name.
 */
export const editableName = (path: string, kind: EntryKind): string => (kind === 'folder' ? basename(path) : noteTitle(path));

/** The name as shown outside the field (tab, view header): notes without ".md", everything else in full. */
export const displayName = (path: string, kind: EntryKind): string => (kind === 'note' ? noteTitle(path) : basename(path));

/**
 * A single click on a tree row: folders toggle, files open – right away, without waiting for a possible double click.
 * The second click of a double click (`detail >= 2`) does nothing, so a double click toggles a folder only once and
 * does not open a file twice. On touch every tap counts on its own (a quick second tap must close the folder again).
 */
export function treeRowClick(o: { isFolder: boolean; detail: number; touch: boolean }): 'toggle' | 'open' | null {
  if (!o.touch && o.detail >= 2) return null;
  return o.isFolder ? 'toggle' : 'open';
}

/** Why an entry cannot be renamed in the tree (F2, double click; Q-115): the hint when it is locked, else null (also without write access – nothing to say). */
export function renameRefusal(o: { canWrite: boolean; locked: boolean }): string | null {
  return o.canWrite && o.locked ? t('Gesperrt – bitte zuerst entsperren.') : null;
}

/** A double click on a row renames it – not on touch (a double tap must not collide with tapping/zooming), never without write access. */
export function treeRowRename(o: { canWrite: boolean; locked: boolean; touch: boolean }): boolean {
  return o.canWrite && !o.locked && !o.touch;
}

/**
 * Characters no name may contain: those of the server (shared list) and "/" (a rename never moves into another folder).
 * Joined with no-break spaces so the list never wraps in the middle of a notice (2.18.2, Q-95).
 */
export const FORBIDDEN_LIST = [...FORBIDDEN_NAME_CHARS, '/'].join('\u00a0');
const forbidden = (name: string) => FORBIDDEN_NAME_RE.test(name) || name.includes('/');

/** Compares names like the server does on case-insensitive file systems (vault-fs `onDisk`). */
export const foldName = (s: string) => s.normalize('NFC').toLowerCase();

/** The path after renaming `path` to `name`: notes get ".md" back, other files always keep their extension. */
export function renameTarget(path: string, name: string, kind: EntryKind): string {
  const n = name.trim();
  const ext = fileExtension(path);
  // A typed or pasted extension that matches (any case) is not added a second time – like ".md" for notes.
  const has = (e: string) => n.toLowerCase().endsWith(`.${e.toLowerCase()}`);
  const full = kind === 'note' ? (has('md') ? n : `${n}.md`) : kind === 'file' && ext && !has(ext) ? `${n}.${ext}` : n;
  return joinPath(dirname(path), full);
}

/**
 * Why `name` cannot be used for `path` (a message for the hint), or null when it can.
 * Empty and unchanged names are no problem: they simply end the edit.
 */
export function renameProblem(path: string, name: string, kind: EntryKind, existing: Iterable<string>): string | null {
  const n = name.trim();
  if (!n || n === editableName(path, kind)) return null;
  if (forbidden(n)) return t('Der Name darf keines dieser Zeichen enthalten: {chars}.', { chars: FORBIDDEN_LIST });
  if (n.startsWith('.')) return t('Der Name darf nicht mit einem Punkt beginnen.');
  const to = renameTarget(path, n, kind);
  if (basename(to).endsWith('.')) return t('Der Name darf nicht mit einem Punkt enden.');
  // Like the server (V1-09): names Windows reserves break the vault over SMB and in Obsidian on Windows.
  if (isReservedName(basename(to))) return t('Dieser Name ist unter Windows reserviert (CON, PRN, AUX, NUL, COM1–9, LPT1–9) – bitte einen anderen wählen');
  // Case-insensitive (and Unicode-form-insensitive) like the file systems of macOS/Windows; only another spelling
  // of the same entry is fine. The hint names the entry that is there (notes without ".md").
  const folded = foldName(to);
  for (const p of existing) {
    if (p === path || foldName(p) !== folded) continue;
    return t('„{name}“ gibt es in diesem Ordner schon.', { name: isMarkdown(p) ? noteTitle(p) : basename(p) });
  }
  return null;
}

/**
 * Why a new entry named `name` cannot be created in `folder` ("Neuer Ordner", new note from the quick switcher;
 * Q-28) – the same rules as renameProblem, checked before asking the server – or null when it can. Notes are
 * given without ".md" (it is added like renameTarget does). An empty name is a problem here.
 */
export function newNameProblem(folder: string, name: string, kind: EntryKind, existing: Iterable<string>): string | null {
  const n = name.trim();
  if (!n) return t('Bitte einen Namen eingeben.');
  if (forbidden(n)) return t('Der Name darf keines dieser Zeichen enthalten: {chars}.', { chars: FORBIDDEN_LIST });
  if (n.startsWith('.')) return t('Der Name darf nicht mit einem Punkt beginnen.');
  const to = kind === 'note' ? joinPath(folder, n.toLowerCase().endsWith('.md') ? n : `${n}.md`) : joinPath(folder, n);
  if (basename(to).endsWith('.')) return t('Der Name darf nicht mit einem Punkt enden.');
  // Like the server (V1-09): names Windows reserves break the vault over SMB and in Obsidian on Windows.
  if (isReservedName(basename(to))) return t('Dieser Name ist unter Windows reserviert (CON, PRN, AUX, NUL, COM1–9, LPT1–9) – bitte einen anderen wählen');
  const folded = foldName(to);
  for (const p of existing) {
    if (foldName(p) === folded) return t('„{name}“ gibt es in diesem Ordner schon.', { name: isMarkdown(p) ? noteTitle(p) : basename(p) });
  }
  return null;
}

/** Characters a name may have but a wikilink cannot carry (heading, block, link brackets) – Obsidian warns about them. */
const LINK_BREAKING = ['#', '^', '[', ']'] as const;

/**
 * A warning (not a refusal) for a new or renamed name, like Obsidian's notice: with `#`, `^`, `[` or `]` in the name
 * `[[…]]` links to it do not work (`[[Ziel#1]]` is a heading link). The rename still happens (Q-69); null when fine.
 */
export function linkWarning(name: string): string | null {
  const n = name.trim();
  if (!LINK_BREAKING.some((c) => n.includes(c))) return null;
  return t('Links funktionieren nicht mit Namen, die eines dieser Zeichen enthalten: {chars}', { chars: LINK_BREAKING.join(' ') });
}

export type RenameKey = 'commit' | 'cancel' | 'to-body' | null;

/** Keys in the rename field. In a note's inline title Enter and Tab go on into the text. */
export function renameKey(e: { key: string; shiftKey?: boolean; isComposing?: boolean }, inEditor: boolean): RenameKey {
  if (e.isComposing) return null;
  if (inEditor && ((e.key === 'Tab' && !e.shiftKey) || e.key === 'Enter')) return 'to-body';
  if (e.key === 'Enter') return 'commit';
  if (e.key === 'Escape') return 'cancel';
  return null;
}

export type CommitResult = { state: 'closed'; to: string } | { state: 'open' } | { state: 'reverted' } | { state: 'skipped' };

/**
 * Commit/cancel flow of one rename field: Enter and leaving the field rename (once), Escape cancels (a blur that
 * follows does nothing). When the rename fails (name taken, invalid) – like Obsidian – after Enter the field stays
 * open (and can be committed again), after leaving it the old name comes back and the field closes.
 */
export class RenameFlow {
  private settled = false;

  constructor(private readonly rename: (name: string) => Promise<string | null>) {}

  /** The field opened (again). */
  start() {
    this.settled = false;
  }

  /**
   * `closed`: renamed to `to` (the same path when nothing changed); `open`: failed after Enter, keep editing;
   * `reverted`: failed after leaving the field, show the old name and close; `skipped`: already settled.
   * `stillFocused` is asked after the rename: an Enter whose field lost the focus meanwhile counts as leaving it.
   */
  async commit(name: string, how: 'enter' | 'blur', stillFocused: () => boolean = () => how === 'enter'): Promise<CommitResult> {
    if (this.settled) return { state: 'skipped' };
    this.settled = true;
    const to = await this.rename(name);
    if (to !== null) return { state: 'closed', to };
    if (how === 'enter' && stillFocused()) {
      this.settled = false;
      return { state: 'open' };
    }
    return { state: 'reverted' };
  }

  cancel() {
    this.settled = true;
  }
}

/**
 * After the field closed by Enter or Escape the tree row (new or old path) takes the focus back – only while the
 * focus is nowhere: not when it went elsewhere meanwhile (the editor of the open note takes it anyway, or the user
 * focused another row of the tree). Leaving the field keeps the new focus.
 */
export function refocusRow(how: 'enter' | 'escape' | 'blur', active: 'none' | 'tree' | 'elsewhere'): boolean {
  return how !== 'blur' && active === 'none';
}

/** The hint a failed rename leaves on its field (for screen readers; the toast says the same). */
export function renameFailedHint(path: string, name: string, kind: EntryKind, existing: Iterable<string>): string {
  return renameProblem(path, name, kind, existing) ?? t('Der Name konnte nicht übernommen werden.');
}

/** Paths after `from` was renamed to `to`: `from` itself and everything below it move along (expanded folders). */
export function movePrefix(paths: Iterable<string>, from: string, to: string): Set<string> {
  const out = new Set<string>();
  for (const p of paths) out.add(p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
  return out;
}
