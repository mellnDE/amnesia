import { extname, foldText, isMarkdown, noteTitle, type TreeEntry } from '@vault/shared';

/*
 * Logic of the index view (2.21, variant "Gliederung"): the vault's folders and notes as a numbered outline in the
 * file tree's order, filtered by name and by the headings loaded so far. No DOM: the view renders `indexRows`.
 */

interface TreeLike {
  entry: Pick<TreeEntry, 'path' | 'type'>;
  name: string;
  children: TreeLike[];
}

export interface IndexNode {
  path: string;
  /** Shown name: notes without ".md", bases with their extension. */
  name: string;
  kind: 'folder' | 'note' | 'base';
  /** Place in the whole outline ("1.2.3"); stays the same while filtering. */
  number: string;
  /** Notes inside (all levels; folders only). */
  notes: number;
  children: IndexNode[];
}

export interface IndexHeading {
  level: number;
  text: string;
}

export interface IndexRow {
  key: string;
  path: string;
  kind: 'folder' | 'note' | 'base' | 'heading' | 'empty';
  name: string;
  /** Depth, 1 = top level. */
  level: number;
  number: string;
  /** Folder: open; note: its headings shown. */
  open: boolean;
  /** Has a twisty (folders, notes while headings are on). */
  expandable: boolean;
  /** Notes inside a folder. */
  notes?: number;
  /** Heading rows: the heading's text (the jump target). */
  heading?: string;
  /** Where the filter matched in `name` ([from, to)). */
  hit: [number, number] | null;
}

/** Documents the index lists: notes and bases (other files such as images and PDFs are left out). */
export const isIndexDocument = (path: string) => isMarkdown(path) || extname(path) === 'base';

/**
 * The index of a sorted tree (from buildTree): folders and documents only, folders without any document left out.
 * `notes` / `folders`: the totals for the header.
 */
export function indexTree(tree: readonly TreeLike[]): { roots: IndexNode[]; notes: number; folders: number } {
  let folders = 0;
  const walk = (list: readonly TreeLike[], prefix: string): IndexNode[] => {
    const out: IndexNode[] = [];
    for (const n of list) {
      const number = prefix + (out.length + 1);
      if (n.entry.type === 'folder') {
        const children = walk(n.children, number + '.');
        if (!children.length) continue;
        folders++;
        out.push({ path: n.entry.path, name: n.name, kind: 'folder', number, notes: children.reduce((a, c) => a + (c.kind === 'folder' ? c.notes : c.kind === 'note' ? 1 : 0), 0), children });
      } else if (isIndexDocument(n.entry.path)) {
        const note = isMarkdown(n.entry.path);
        out.push({ path: n.entry.path, name: note ? noteTitle(n.entry.path) : n.name, kind: note ? 'note' : 'base', number, notes: 0, children: [] });
      }
    }
    return out;
  };
  const roots = walk(tree, '');
  const notes = roots.reduce((a, c) => a + (c.kind === 'folder' ? c.notes : c.kind === 'note' ? 1 : 0), 0);
  return { roots, notes, folders };
}

/** Where `query` (already folded, see foldText) occurs in `text`, ignoring case and diacritics. */
export function matchAt(text: string, query: string): [number, number] | null {
  if (!query) return null;
  const i = foldText(text).indexOf(query);
  return i < 0 ? null : [i, i + query.length];
}

/** Numbers of a note's headings below the note's own number: "1", "1.1", "2" … by their levels (gaps allowed). */
export function headingNumbers(headings: readonly IndexHeading[]): string[] {
  const stack: { level: number; count: number }[] = [];
  return headings.map((h) => {
    let deeper: { level: number; count: number } | undefined;
    while (stack.length && stack[stack.length - 1]!.level > h.level) deeper = stack.pop();
    const top = stack[stack.length - 1];
    if (top && top.level === h.level) top.count++;
    // Between two levels (H1, H3, H2): the next one beside the deeper heading, not a second "1.1".
    else stack.push({ level: h.level, count: deeper ? deeper.count + 1 : 1 });
    return stack.map((s) => s.count).join('.');
  });
}

export interface IndexRowOptions {
  /** Open folders. */
  expanded: ReadonlySet<string>;
  /** Notes whose headings are shown. */
  openNotes: ReadonlySet<string>;
  showHeadings: boolean;
  /** The filter as typed (folded here). */
  query: string;
  /** A note's headings if loaded (only loaded ones count for the filter). */
  headings: (path: string) => readonly IndexHeading[] | undefined;
  /** Read-locked notes: no headings (they are not loaded). */
  locked?: (path: string) => boolean;
}

/**
 * The visible rows: only open folders' contents (so 1,500 notes stay cheap). With a filter, the entries whose name
 * (or a loaded heading) matches and the folders leading to them, opened; a folder matching by name keeps its own
 * open state for its contents.
 */
export function indexRows(roots: readonly IndexNode[], o: IndexRowOptions): IndexRow[] {
  const q = foldText(o.query.trim());
  const rows: IndexRow[] = [];
  const headingRows = (n: IndexNode, level: number, only: ((h: IndexHeading) => boolean) | null) => {
    const list = o.headings(n.path);
    if (!list) return;
    if (!list.length) {
      rows.push({ key: n.path + '\0empty', path: n.path, kind: 'empty', name: '', level, number: '', open: false, expandable: false, hit: null });
      return;
    }
    const numbers = headingNumbers(list);
    const top = Math.min(...list.map((h) => h.level));
    list.forEach((h, i) => {
      if (only && !only(h)) return;
      rows.push({ key: `${n.path}\0${i}`, path: n.path, kind: 'heading', name: h.text, heading: h.text, level: level + h.level - top, number: `${n.number}.${numbers[i]}`, open: false, expandable: false, hit: matchAt(h.text, q) });
    });
  };
  const add = (n: IndexNode, level: number, hit: [number, number] | null, open: boolean) => {
    const expandable = n.kind === 'folder' || (n.kind === 'note' && o.showHeadings && !o.locked?.(n.path));
    rows.push({ key: n.path, path: n.path, kind: n.kind, name: n.name, level, number: n.number, open: expandable && open, expandable, ...(n.kind === 'folder' ? { notes: n.notes } : {}), hit });
  };
  // Without a filter: the open state decides.
  const plain = (list: readonly IndexNode[], level: number) => {
    for (const n of list) {
      const open = n.kind === 'folder' ? o.expanded.has(n.path) : o.openNotes.has(n.path);
      add(n, level, null, open);
      if (!rows[rows.length - 1]!.open) continue;
      if (n.kind === 'folder') plain(n.children, level + 1);
      else headingRows(n, level + 1, null);
    }
  };
  if (!q) {
    plain(roots, 1);
    return rows;
  }
  const headingHit = (h: IndexHeading) => matchAt(h.text, q) !== null;
  const hasHeadingHit = (n: IndexNode) => n.kind === 'note' && o.showHeadings && !o.locked?.(n.path) && !!o.headings(n.path)?.some(headingHit);
  const memo = new Map<string, boolean>();
  const matches = (n: IndexNode): boolean => {
    let m = memo.get(n.path);
    if (m === undefined) {
      m = matchAt(n.name, q) !== null || hasHeadingHit(n) || n.children.some(matches);
      memo.set(n.path, m);
    }
    return m;
  };
  const filtered = (list: readonly IndexNode[], level: number) => {
    for (const n of list) {
      if (!matches(n)) continue;
      const hit = matchAt(n.name, q);
      if (n.kind === 'folder') {
        const inside = n.children.some(matches);
        // A folder found by its name: its contents as usual; else opened down to what matched.
        if (hit && !inside) {
          const open = o.expanded.has(n.path);
          add(n, level, hit, open);
          if (open) plain(n.children, level + 1);
        } else {
          add(n, level, hit, true);
          filtered(n.children, level + 1);
        }
      } else if (hasHeadingHit(n)) {
        add(n, level, hit, true);
        headingRows(n, level + 1, headingHit);
      } else {
        add(n, level, hit, o.openNotes.has(n.path));
        if (rows[rows.length - 1]!.open) headingRows(n, level + 1, null);
      }
    }
  };
  filtered(roots, 1);
  return rows;
}

/** Every folder of the index (for "Alle aufklappen"). */
export function allFolders(roots: readonly IndexNode[]): string[] {
  const out: string[] = [];
  const walk = (list: readonly IndexNode[]) => list.forEach((n) => n.kind === 'folder' && (out.push(n.path), walk(n.children)));
  walk(roots);
  return out;
}
