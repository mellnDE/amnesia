import { basename, dirname, joinPath, t } from '@vault/shared';
import { foldPath } from './paste-files';
import { leavesReadProtection } from './protection-paths';

/**
 * Keyboard and drop rules of the file tree and the tab bar (2.18.2: Q-17, Q-19, Q-25, Q-27, Q-29), kept free of
 * React so they can be tested. The tree follows the WAI-ARIA tree pattern with one tab stop (roving tabindex).
 */

/** A visible row of the tree, in display order. `unlock` is the hint row of a read-locked folder (Q-29). */
export interface TreeRow {
  /** Unique per row: the path, or `unlockKey(folder)` for the hint row. */
  key: string;
  path: string;
  kind: 'folder' | 'file' | 'unlock';
  open: boolean;
  /** 1 = top level (aria-level). */
  level: number;
}

/** Key of the "locked – unlock" row below a folder (vault paths never contain ":"). */
export const unlockKey = (folder: string) => `unlock:${folder}`;

interface NodeLike {
  entry: { path: string; type: 'file' | 'folder' };
  children: NodeLike[];
}

/**
 * The rows the tree shows: children of open folders only; a read-locked folder that is open shows its hint row first.
 * `lockedHere(folder)` tells whether the folder's own protection hides its content right now.
 */
export function visibleRows(nodes: NodeLike[], expanded: ReadonlySet<string>, lockedHere: (folder: string) => boolean = () => false, level = 1): TreeRow[] {
  const out: TreeRow[] = [];
  for (const n of nodes) {
    const folder = n.entry.type === 'folder';
    const open = folder && expanded.has(n.entry.path);
    out.push({ key: n.entry.path, path: n.entry.path, kind: folder ? 'folder' : 'file', open, level });
    if (!open) continue;
    if (lockedHere(n.entry.path)) out.push({ key: unlockKey(n.entry.path), path: n.entry.path, kind: 'unlock', open: false, level: level + 1 });
    out.push(...visibleRows(n.children, expanded, lockedHere, level + 1));
  }
  return out;
}

/** Every folder of the tree, nested ones too (for "Alle aufklappen", 2.24). */
export function allTreeFolders(nodes: readonly NodeLike[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly NodeLike[]) => list.forEach((n) => n.entry.type === 'folder' && (out.push(n.entry.path), walk(n.children)));
  walk(nodes);
  return out;
}

/**
 * Whether a folder shows open: the header's button then folds all in, else it opens all (2.24). A visible open folder
 * always has an open top-level folder; an open subfolder inside a closed one is not seen and does not count.
 */
export function anyFolderOpen(nodes: readonly NodeLike[], expanded: ReadonlySet<string>): boolean {
  return nodes.some((n) => n.entry.type === 'folder' && expanded.has(n.entry.path));
}

/** The row that takes the tab stop: the focused one if still visible, else the open file's row, else the first row. */
export function tabStop(rows: TreeRow[], cursor: string | null, activePath: string | null): string | null {
  if (cursor && rows.some((r) => r.key === cursor)) return cursor;
  if (activePath && rows.some((r) => r.key === activePath)) return activePath;
  return rows[0]?.key ?? null;
}

export type TreeKeyAction =
  | { kind: 'focus'; key: string }
  | { kind: 'expand' | 'collapse' | 'toggle' | 'unlock' | 'delete'; path: string }
  | { kind: 'open'; path: string; newTab: boolean }
  | null;

interface KeyLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

/**
 * What a key on the row `current` does: ↑/↓ next/previous row, Pos1/Ende first/last, → opens a folder or goes to its
 * first child, ← closes it or goes to the parent folder, Enter/Space open a file (Mod: in a new tab) or toggle a
 * folder, Entf (Mac: also Cmd+⌫) deletes. Other keys (F2, Mod+C/V …) are left to the caller.
 */
export function treeKeyAction(e: KeyLike, rows: TreeRow[], current: string | null, mac = false): TreeKeyAction {
  const mod = mac ? !!e.metaKey : !!e.ctrlKey;
  const plain = !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
  const i = rows.findIndex((r) => r.key === current);
  const row = i >= 0 ? rows[i] : null;
  const focus = (r: TreeRow | undefined): TreeKeyAction => (r ? { kind: 'focus', key: r.key } : null);
  if (!rows.length) return null;
  if (plain && e.key === 'ArrowDown') return row ? focus(rows[i + 1]) : focus(rows[0]);
  if (plain && e.key === 'ArrowUp') return row ? focus(rows[i - 1]) : focus(rows[rows.length - 1]);
  if (plain && e.key === 'Home') return focus(rows[0]);
  if (plain && e.key === 'End') return focus(rows[rows.length - 1]);
  if (!row) return null;
  if (plain && e.key === 'ArrowRight') {
    if (row.kind !== 'folder') return null;
    if (!row.open) return { kind: 'expand', path: row.path };
    const next = rows[i + 1];
    return next && next.level > row.level ? focus(next) : null;
  }
  if (plain && e.key === 'ArrowLeft') {
    if (row.kind === 'folder' && row.open) return { kind: 'collapse', path: row.path };
    for (let j = i - 1; j >= 0; j--) if (rows[j]!.level === row.level - 1) return focus(rows[j]);
    return null;
  }
  if ((e.key === 'Enter' && !e.altKey && !e.shiftKey) || (plain && e.key === ' ')) {
    if (row.kind === 'unlock') return { kind: 'unlock', path: row.path };
    if (row.kind === 'folder') return e.key === 'Enter' && mod ? null : { kind: 'toggle', path: row.path };
    return { kind: 'open', path: row.path, newTab: e.key === 'Enter' && mod };
  }
  if (row.kind !== 'unlock' && ((plain && e.key === 'Delete') || (mac && e.key === 'Backspace' && !!e.metaKey && !e.altKey && !e.ctrlKey && !e.shiftKey))) return { kind: 'delete', path: row.path };
  return null;
}

/** The row that takes the focus after `path` was deleted (B-6): the next one outside it, else the one before, else none. */
export function focusAfterDelete(rows: TreeRow[], path: string): string | null {
  const i = rows.findIndex((r) => r.key === path);
  if (i < 0) return null;
  const outside = (r: TreeRow) => r.path !== path && !r.path.startsWith(path + '/');
  return rows.slice(i + 1).find(outside)?.key ?? rows.slice(0, i).reverse().find(outside)?.key ?? null;
}

/** The top-level row above a row (B-6): it keeps the focus when everything is collapsed. */
export function topLevelKey(key: string): string {
  const path = key.startsWith('unlock:') ? key.slice('unlock:'.length) : key;
  return path.split('/')[0]!;
}

/** ←/→ (Pos1/Ende) between tabs: the tab to focus, null for other keys. */
export function tabKeyTarget(key: string, index: number, count: number): number | null {
  if (count < 1) return null;
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The folder a drop on a row goes into (Q-17): a folder itself, the folder of a file ('' = the vault root). */
export const dropFolderFor = (path: string, isFolder: boolean): string => (isFolder ? path : dirname(path));

/**
 * Whether moving `path` into `folder` makes sense: 'self' – a folder into itself or one of its subfolders (refused
 * with a hint), 'same' – it is there already (nothing to do), null – fine.
 */
export function moveProblem(path: string, folder: string): 'self' | 'same' | null {
  if (folder === path || folder.startsWith(path + '/')) return 'self';
  if (dirname(path) === folder) return 'same';
  return null;
}

/**
 * Why moving `path` into `folder` is refused because of a locked password protection (Q-120) – checked before asking
 * the server, which refuses it as well (423) but with a message about editing. `lockOf(p).write`: still locked for
 * writing; `protections`: to find locked ones below a folder (compared like the server does).
 */
export function moveLockProblem(
  lockOf: (path: string) => { write: boolean },
  protections: readonly { path: string; unlocked?: boolean }[],
  path: string,
  folder: string,
): string | null {
  if (lockOf(path).write) return t('Gesperrt – bitte zuerst entsperren.');
  const f = foldPath(path);
  if (protections.some((p) => !p.unlocked && foldPath(p.path).startsWith(f + '/'))) return t('Enthält gesperrte Inhalte – bitte zuerst entsperren.');
  if (folder && lockOf(folder).write) return t('Der Zielordner ist gesperrt – bitte zuerst entsperren.');
  return null;
}

/**
 * Every refusal of moving `path` into `folder` that does not need the server: read-protected content leaving its
 * protection (S-61, Q-11) and locked protections (Q-120). Shared by "Verschieben", dragging and the organize mode (K-3).
 */
export function moveRefusal(
  lockOf: (path: string) => { write: boolean },
  protections: readonly { path: string; isFolder: boolean; lockRead?: boolean; unlocked?: boolean }[],
  path: string,
  folder: string,
): string | null {
  if (leavesReadProtection(protections, path, joinPath(folder, basename(path)))) return t('Lesegeschützte Inhalte lassen sich nur innerhalb ihres Schutzes verschieben');
  return moveLockProblem(lockOf, protections, path, folder);
}

/** The folders to open so that `path` is visible (its parents, outermost first). */
export function ancestorsOf(path: string): string[] {
  const parts = path.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Files inside a folder (all levels), for the delete confirmation (Q-24). */
export function filesInside(paths: Iterable<{ path: string; type: 'file' | 'folder' }>, folder: string): number {
  let n = 0;
  for (const e of paths) if (e.type === 'file' && e.path.startsWith(folder + '/')) n++;
  return n;
}
