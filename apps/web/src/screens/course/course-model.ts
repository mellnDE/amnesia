import { courseName, isMarkdown, type CourseProgressItem, type TreeEntry } from '@vault/shared';

/**
 * The outline of a course (2.26, T5) from the vault's tree: folders are chapters (also nested), notes are lessons;
 * order from `.vault/order.json` where a folder has one, else by name with numbers counted as numbers ("2" before
 * "10"). Hidden entries (".", "_"), attachments and folders without notes are left out. Pure, for the tests.
 */

export interface CourseLesson {
  kind: 'lesson';
  path: string;
  name: string;
  /** Looks like a test of the chapter ("Quiz", "Test", "Prüfung", "Wissenscheck"). */
  quiz: boolean;
}

export interface CourseChapter {
  kind: 'chapter';
  path: string;
  name: string;
  children: CourseNode[];
}

export type CourseNode = CourseLesson | CourseChapter;

export interface CourseOutline {
  nodes: CourseNode[];
  /** All lessons in reading order. */
  lessons: CourseLesson[];
}

const QUIZ = /\b(quiz|test|prüfung|wissenscheck|abschlusstest|lernkontrolle|übungsaufgaben)\b/i;
const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

const baseName = (p: string) => p.split('/').pop() ?? p;
const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function courseOutline(entries: Iterable<Pick<TreeEntry, 'path' | 'type'>>, order: Record<string, string[]> = {}): CourseOutline {
  const kids = new Map<string, Pick<TreeEntry, 'path' | 'type'>[]>();
  for (const e of entries) {
    if (e.path.split('/').some((part) => part.startsWith('.') || part.startsWith('_'))) continue;
    if (e.type === 'file' && !isMarkdown(e.path)) continue;
    const parent = parentOf(e.path);
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent)!.push(e);
  }
  const sorted = (folder: string) => {
    const list = kids.get(folder) ?? [];
    const custom = order[folder] ?? [];
    const rank = new Map(custom.map((n, i) => [n, i]));
    return [...list].sort((a, b) => {
      const ra = rank.get(baseName(a.path));
      const rb = rank.get(baseName(b.path));
      if (ra !== undefined || rb !== undefined) return (ra ?? Infinity) - (rb ?? Infinity);
      return collator.compare(baseName(a.path), baseName(b.path));
    });
  };
  const build = (folder: string): CourseNode[] => {
    const out: CourseNode[] = [];
    for (const e of sorted(folder)) {
      if (e.type === 'file') {
        const name = courseName(baseName(e.path));
        out.push({ kind: 'lesson', path: e.path, name, quiz: QUIZ.test(name) });
      } else {
        const children = build(e.path);
        if (children.length) out.push({ kind: 'chapter', path: e.path, name: courseName(baseName(e.path)), children });
      }
    }
    return out;
  };
  const nodes = build('');
  const lessons: CourseLesson[] = [];
  const walk = (list: CourseNode[]) => list.forEach((n) => (n.kind === 'lesson' ? lessons.push(n) : walk(n.children)));
  walk(nodes);
  return { nodes, lessons };
}

/** Where a lesson is: its chapters (outermost first), its number in its chapter and how many the chapter has. */
export function lessonPlace(outline: CourseOutline, path: string): { chapters: CourseChapter[]; index: number; count: number } | null {
  const find = (list: CourseNode[], trail: CourseChapter[]): { chapters: CourseChapter[]; index: number; count: number } | null => {
    const own = list.filter((n): n is CourseLesson => n.kind === 'lesson');
    const i = own.findIndex((l) => l.path === path);
    if (i >= 0) return { chapters: trail, index: i + 1, count: own.length };
    for (const n of list) {
      if (n.kind !== 'chapter') continue;
      const hit = find(n.children, [...trail, n]);
      if (hit) return hit;
    }
    return null;
  };
  return find(outline.nodes, []);
}

/** Done lessons of the outline (progress of lessons gone from the course does not count). */
export function courseDone(outline: CourseOutline, items: CourseProgressItem[]): Set<string> {
  const done = new Set(items.filter((x) => x.doneAt).map((x) => x.path));
  return new Set(outline.lessons.filter((l) => done.has(l.path)).map((l) => l.path));
}

/** Where to continue: the first lesson not done yet (else the first). */
export function nextLesson(outline: CourseOutline, done: Set<string>): CourseLesson | null {
  return outline.lessons.find((l) => !done.has(l.path)) ?? outline.lessons[0] ?? null;
}

/** All lessons of a chapter are done. */
export function chapterDone(ch: CourseChapter, done: Set<string>): boolean {
  const all: string[] = [];
  const walk = (list: CourseNode[]) => list.forEach((n) => (n.kind === 'lesson' ? all.push(n.path) : walk(n.children)));
  walk(ch.children);
  return all.length > 0 && all.every((p) => done.has(p));
}

/**
 * The state of a view block as the course reader last left it (2.26): the block's JSON with `state` replaced (or
 * removed – the author's own test answers in the note never count). Not JSON: unchanged.
 */
export function withReaderState(source: string, state: Record<string, unknown> | undefined): string {
  try {
    const spec = JSON.parse(source) as Record<string, unknown>;
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return source;
    const { state: _author, ...rest } = spec;
    return JSON.stringify(state ? { ...rest, state } : rest);
  } catch {
    return source;
  }
}
