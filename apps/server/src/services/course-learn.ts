import {
  courseBlockKey,
  LEARN,
  LEARN_BADGES,
  learnLevel,
  learnStreak,
  parseUiSpec,
  splitUiBlocks,
  uiCardsState,
  uiHash,
  uiQuizPoints,
  uiQuizScore,
  uiQuizState,
  type LearnBadgeId,
  type LearnItemKind,
  type LearnCourseStats,
  type LearnStatsDTO,
  type PracticeAnswerDTO,
  type PracticeAnswerInput,
  type PracticeItemDTO,
  type UiLeaf,
  type UiNode,
  type UiQuizQuestion,
  type UiValue,
} from '@vault/shared';
import { now, type Database } from '../db.js';
import { badRequest, notFound } from '../errors.js';

/**
 * 2.29 (L-1, L-3): what a reader learns across courses. Every saved quiz answer and flash card becomes an item to
 * practise (Leitner boxes: wrong → box 0, right → one box up, due after `LEARN.reviewDays`); lessons, quizzes,
 * exercises, practice and finished courses give XP once each (`course_xp`, the key keeps them single). The streak and
 * the badges are read from the XP events. All of it is worked out here, from the lesson's text and the saved state –
 * the browser only says what was answered.
 */

type Leaves = Map<string, UiLeaf>;
type Block = { kind: 'ui' | 'app'; leaves: Leaves };
type State = Record<string, unknown>;

/**
 * The local day "YYYY-MM-DD" – in the user's time zone when given (2.32, N-3: streak and its reminder agree), else
 * the server's. An unknown zone falls back to the server's.
 */
export function localDay(t = new Date(), timeZone?: string): string {
  if (timeZone) {
    try {
      // en-CA writes YYYY-MM-DD.
      return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
    } catch {
      // unknown zone: the server's below
    }
  }
  const p = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

/** The hour (0–23) in a time zone (the server's without one). */
export function localHour(t = new Date(), timeZone?: string): number {
  if (timeZone) {
    try {
      return Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(t)) % 24;
    } catch {
      // unknown zone
    }
  }
  return t.getHours();
}

/** What a new XP event brought (2.32, E): a finished course, badges earned just now. */
export interface LearnAwarded {
  userId: string;
  vaultId: string;
  kind: string;
  badges: LearnBadgeId[];
}

/** When each badge was earned (null: not yet), read from the XP events in order. */
function badgesAt(events: { kind: string; xp: number; day: string; at: string }[], today: string): Record<LearnBadgeId, string | null> {
  const streak = learnStreak(
    events.map((e) => e.day),
    today,
  );
  const first = (kind: string, n = 1) => events.filter((e) => e.kind === kind)[n - 1]?.at ?? null;
  // When the running total first reached `n` XP.
  const reached = (n: number) => {
    let s = 0;
    for (const e of events) if ((s += e.xp) >= n) return e.at;
    return null;
  };
  return {
    'first-lesson': first('lesson'),
    'first-quiz': first('quiz'),
    'quiz-perfect': first('perfect'),
    'first-exercise': first('exercise'),
    'first-course': first('course'),
    'streak-3': streak.best >= 3 ? (events.at(-1)?.at ?? null) : null,
    'streak-7': streak.best >= 7 ? (events.at(-1)?.at ?? null) : null,
    'streak-30': streak.best >= 30 ? (events.at(-1)?.at ?? null) : null,
    'xp-100': reached(100),
    'xp-1000': reached(1000),
    'review-50': first('review', 50),
  };
}

const isObj = (v: unknown): v is State => !!v && typeof v === 'object' && !Array.isArray(v);

/** The leaves of a view (containers walked through). */
function leavesOf(nodes: UiNode[], out: Leaves = new Map()): Leaves {
  for (const n of nodes) {
    const c = n as { children?: UiNode[]; tabs?: { children: UiNode[] }[]; var?: string };
    if (Array.isArray(c.children)) leavesOf(c.children, out);
    else if (Array.isArray(c.tabs)) for (const t of c.tabs) leavesOf(t.children, out);
    else if (c.var) out.set(c.var, n as UiLeaf);
  }
  return out;
}

/** The view blocks of a lesson by their course key (the key the reader's state is kept under). */
export function lessonBlocks(text: string): Map<string, Block> {
  const out = new Map<string, Block>();
  for (const seg of splitUiBlocks(text)) {
    if (seg.kind === 'md' || !seg.complete) continue;
    const key = courseBlockKey(seg.kind, seg.source);
    if (seg.kind === 'app') {
      out.set(key, { kind: 'app', leaves: new Map() });
      continue;
    }
    const r = parseUiSpec(seg.source);
    if (r.ok) out.set(key, { kind: 'ui', leaves: leavesOf(r.spec.body) });
  }
  return out;
}

/** A question's key: its place and a hash of its text (a changed question is a new item). */
export const questionItem = (i: number, q: UiQuizQuestion) => `q${i}-${uiHash(`${q.question ?? ''}|${q.text ?? ''}`).toString(36)}`;
export const cardItem = (i: number, c: { front: string }) => `c${i}-${uiHash(c.front).toString(36)}`;
const itemKey = (v: string, item: string) => `${v}:${item}`.slice(0, 80);

const lessonTitle = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/i, '').replace(/^\d+[\s._-]+/, '');

export class CourseLearn {
  /** The user's time zone (2.32, N-3); undefined: the server's. */
  tzOf: (userId: string) => string | undefined = () => undefined;
  /** 2.32 (E): told after every new XP event (a finished course, new badges → notifications). */
  awarded: ((e: LearnAwarded) => void) | null = null;

  constructor(private db: Database) {}

  /** The user's day today. */
  today(userId: string, t = new Date()): string {
    return localDay(t, this.tzOf(userId));
  }

  /** Gives XP once per (kind, ref); true when it was new. */
  award(userId: string, vaultId: string, kind: string, ref: string, xp: number): boolean {
    const before = this.awarded ? this.earned(userId) : null;
    const r = this.db.run('INSERT OR IGNORE INTO course_xp (user_id, vault_id, kind, ref, xp, day, at) VALUES (?, ?, ?, ?, ?, ?, ?)', userId, vaultId, kind, ref.slice(0, 400), xp, this.today(userId), now());
    const fresh = Number(r.changes) > 0;
    if (fresh && before && this.awarded) {
      try {
        const after = this.earned(userId);
        this.awarded({ userId, vaultId, kind, badges: LEARN_BADGES.filter((b) => after.has(b) && !before.has(b)) });
      } catch {
        // a notice must not break the progress
      }
    }
    return fresh;
  }

  /** The badges the user has earned. */
  earned(userId: string): Set<LearnBadgeId> {
    const events = this.db.all<{ kind: string; xp: number; day: string; at: string }>('SELECT kind, xp, day, at FROM course_xp WHERE user_id = ? ORDER BY at', userId);
    const at = badgesAt(events, this.today(userId));
    return new Set(LEARN_BADGES.filter((b) => at[b] !== null));
  }

  /**
   * 2.32 (E): whose streak runs out today – active yesterday (or bridged), not yet today, a streak running. The caller
   * picks the hour and asks only users with the game on.
   */
  streakAtRisk(userId: string, t = new Date()): number {
    const today = this.today(userId, t);
    const days = this.db.all<{ day: string }>('SELECT DISTINCT day FROM course_xp WHERE user_id = ? ORDER BY day DESC LIMIT 400', userId).map((r) => r.day);
    const st = learnStreak(days, today);
    return !st.today && st.days > 0 ? st.days : 0;
  }

  /** Users with XP in the last days (candidates for the streak reminder). */
  recentLearners(sinceDays = 3): string[] {
    const since = new Date(Date.now() - sinceDays * 86_400_000).toISOString();
    return this.db.all<{ user_id: string }>('SELECT DISTINCT user_id FROM course_xp WHERE at >= ?', since).map((r) => r.user_id);
  }

  /** One answer to an item: its box and when it is due again. */
  review(userId: string, vaultId: string, path: string, block: string, item: string, kind: LearnItemKind, right: boolean): { box: number; dueAt: string } {
    const row = this.db.get<{ box: number }>('SELECT box FROM course_review WHERE user_id = ? AND vault_id = ? AND path = ? AND block = ? AND item = ?', userId, vaultId, path, block, item);
    const box = right ? Math.min(LEARN.reviewDays.length - 1, (row?.box ?? 0) + 1) : 0;
    const dueAt = new Date(Date.now() + LEARN.reviewDays[box] * 86_400_000).toISOString();
    this.db.run(
      `INSERT INTO course_review (user_id, vault_id, path, block, item, kind, box, due_at, right_n, wrong_n, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, vault_id, path, block, item) DO UPDATE SET box = excluded.box, due_at = excluded.due_at, right_n = right_n + excluded.right_n, wrong_n = wrong_n + excluded.wrong_n, updated_at = excluded.updated_at`,
      userId,
      vaultId,
      path,
      block,
      item,
      kind,
      box,
      dueAt,
      right ? 1 : 0,
      right ? 0 : 1,
      now(),
    );
    return { box, dueAt };
  }

  /**
   * S-224: recomputes quiz `score` and `total` server-side from the lesson's questions and the reader's answers,
   * so client-forged scores never reach `course_progress` or `/courses/learn`.
   */
  normalizeState(text: string | null, state: State): State {
    if (!text) return state;
    const blocks = lessonBlocks(text);
    let changed = false;
    const next: State = { ...state };
    for (const [key, raw] of Object.entries(state)) {
      if (!isObj(raw)) continue;
      const block = blocks.get(key);
      if (!block || block.kind !== 'ui') continue;
      let blockChanged = false;
      const copy: State = { ...raw };
      for (const [v, leaf] of block.leaves) {
        if (leaf.type !== 'quiz' || !isObj(raw[v])) continue;
        const qs = leaf.questions as UiQuizQuestion[];
        const st = uiQuizState(raw[v] as UiValue, qs.length);
        const scored = uiQuizScore(qs, st.answers, st.texts);
        if (raw[v].score !== scored.score || raw[v].total !== scored.total) {
          copy[v] = { ...raw[v], score: scored.score, total: scored.total };
          blockChanged = true;
        }
      }
      if (blockChanged) {
        next[key] = copy;
        changed = true;
      }
    }
    return changed ? next : state;
  }

  /**
   * After a reader saved a lesson: new answers become practice items, XP for the lesson, passed quizzes and mini apps,
   * a finished course. `lessons`: the course's lesson paths (to tell when all are done).
   */
  onProgress(userId: string, vaultId: string, path: string, text: string | null, before: { done: boolean; state: State }, after: { done: boolean; state: State }, lessons: string[], isCourse = true) {
    // S-224: XP and badges only for real lessons inside real course vaults.
    const set = new Set(lessons);
    if (!isCourse || !set.has(path)) return;
    if (after.done && !before.done) {
      this.award(userId, vaultId, 'lesson', path, LEARN.xp.lesson);
      const done = this.db.all<{ path: string }>('SELECT path FROM course_progress WHERE user_id = ? AND vault_id = ? AND done_at IS NOT NULL', userId, vaultId).filter((r) => set.has(r.path)).length;
      if (set.size && done >= set.size) this.award(userId, vaultId, 'course', '', LEARN.xp.course);
    }
    if (!text) return;
    const blocks = lessonBlocks(text);
    for (const [key, now] of Object.entries(after.state)) {
      if (!isObj(now) || JSON.stringify(now) === JSON.stringify(before.state[key])) continue;
      const block = blocks.get(key);
      if (!block) continue;
      const was = isObj(before.state[key]) ? (before.state[key] as State) : {};
      if (block.kind === 'app') {
        const app = isObj(now.app) ? now.app : null;
        if (app && Number(app.total) > 0 && Number(app.score) / Number(app.total) >= 0.6) this.award(userId, vaultId, 'app', `${path}|${key}`, LEARN.xp.app);
        continue;
      }
      for (const [v, leaf] of block.leaves) {
        if (leaf.type === 'quiz') this.quiz(userId, vaultId, path, key, v, leaf, now[v] as UiValue, was[v] as UiValue);
        else if (leaf.type === 'flashcard') this.cards(userId, vaultId, path, key, v, leaf, now[v] as UiValue, was[v] as UiValue);
      }
    }
  }

  private quiz(userId: string, vaultId: string, path: string, block: string, v: string, leaf: Extract<UiLeaf, { type: 'quiz' }>, nowV: UiValue, wasV: UiValue) {
    if (nowV === undefined) return;
    const qs = leaf.questions as UiQuizQuestion[];
    const st = uiQuizState(nowV, qs.length);
    const old = uiQuizState(wasV, qs.length);
    qs.forEach((q, i) => {
      // A question counts once it is checked; again only when it was answered anew (after "Nochmal").
      if (!st.seen[i]) return;
      if (old.seen[i] && JSON.stringify([old.answers[i], old.texts[i]]) === JSON.stringify([st.answers[i], st.texts[i]])) return;
      this.review(userId, vaultId, path, block, itemKey(v, questionItem(i, q)), 'quiz', uiQuizPoints(q, st.answers[i], st.texts[i]) === 1);
    });
    // S-224: always recompute score server-side instead of trusting client-sent `st.score`/`st.total`.
    const scored = uiQuizScore(qs, st.answers, st.texts);
    if (st.checked && scored.total > 0) {
      const pass = leaf.pass ?? 0.6;
      if (scored.score / scored.total >= pass) this.award(userId, vaultId, 'quiz', `${path}|${block}|${v}`, LEARN.xp.quiz);
      if (scored.score >= scored.total) this.award(userId, vaultId, 'perfect', `${path}|${block}|${v}`, LEARN.xp.perfect);
    }
  }

  private cards(userId: string, vaultId: string, path: string, block: string, v: string, leaf: Extract<UiLeaf, { type: 'flashcard' }>, nowV: UiValue, wasV: UiValue) {
    const st = uiCardsState(nowV, leaf.cards.length);
    const old = uiCardsState(wasV, leaf.cards.length);
    for (const i of st.known) if (!old.known.includes(i)) this.review(userId, vaultId, path, block, itemKey(v, cardItem(i, leaf.cards[i])), 'card', true);
    for (const i of st.unknown) if (!old.unknown.includes(i)) this.review(userId, vaultId, path, block, itemKey(v, cardItem(i, leaf.cards[i])), 'card', false);
  }

  /** The items due now in the given courses, the longest due first; items whose question went away are dropped. */
  async practice(userId: string, courses: { id: string; name: string }[], read: (vaultId: string, path: string) => Promise<string | null>, limit: number = LEARN.batch): Promise<PracticeItemDTO[]> {
    const names = new Map(courses.map((c) => [c.id, c.name]));
    if (!names.size) return [];
    const rows = this.db.all<{ vault_id: string; path: string; block: string; item: string; kind: LearnItemKind; box: number }>(
      `SELECT vault_id, path, block, item, kind, box FROM course_review WHERE user_id = ? AND due_at <= ? AND vault_id IN (${[...names.keys()].map(() => '?').join(',')}) ORDER BY due_at LIMIT 200`,
      userId,
      new Date().toISOString(),
      ...names.keys(),
    );
    const out: PracticeItemDTO[] = [];
    const texts = new Map<string, Map<string, Block> | null>();
    for (const r of rows) {
      if (out.length >= limit) break;
      const k = `${r.vault_id}|${r.path}`;
      if (!texts.has(k)) {
        const text = await read(r.vault_id, r.path);
        texts.set(k, text === null ? null : lessonBlocks(text));
      }
      const found = this.find(texts.get(k) ?? null, r.block, r.item);
      if (!found) {
        this.db.run('DELETE FROM course_review WHERE user_id = ? AND vault_id = ? AND path = ? AND block = ? AND item = ?', userId, r.vault_id, r.path, r.block, r.item);
        continue;
      }
      out.push({ vaultId: r.vault_id, course: names.get(r.vault_id)!, path: r.path, lesson: lessonTitle(r.path), block: r.block, item: r.item, kind: r.kind, box: r.box, ...found });
    }
    return out;
  }

  /** The question or card an item stands for, or null when the lesson changed. */
  private find(blocks: Map<string, Block> | null, block: string, item: string): { question: UiQuizQuestion } | { card: { front: string; back: string } } | null {
    const leaves = blocks?.get(block)?.leaves;
    const sep = item.lastIndexOf(':');
    const leaf = leaves?.get(item.slice(0, sep));
    const id = item.slice(sep + 1);
    if (leaf?.type === 'quiz') {
      const i = (leaf.questions as UiQuizQuestion[]).findIndex((q, n) => questionItem(n, q) === id);
      return i >= 0 ? { question: leaf.questions[i] as UiQuizQuestion } : null;
    }
    if (leaf?.type === 'flashcard') {
      const i = leaf.cards.findIndex((c, n) => cardItem(n, c) === id);
      return i >= 0 ? { card: leaf.cards[i] } : null;
    }
    return null;
  }

  /** An answer on the practice page: checked here against the lesson's question. */
  async answer(userId: string, input: PracticeAnswerInput, read: (vaultId: string, path: string) => Promise<string | null>): Promise<PracticeAnswerDTO> {
    const row = this.db.get<{ kind: LearnItemKind }>('SELECT kind FROM course_review WHERE user_id = ? AND vault_id = ? AND path = ? AND block = ? AND item = ?', userId, input.vaultId, input.path, input.block, input.item);
    if (!row) throw notFound('Diese Aufgabe gibt es nicht mehr');
    const text = await read(input.vaultId, input.path);
    const found = this.find(text === null ? null : lessonBlocks(text), input.block, input.item);
    if (!found) throw notFound('Diese Aufgabe gibt es nicht mehr');
    let points: number;
    if ('question' in found) points = uiQuizPoints(found.question, input.picked, input.typed);
    else if (typeof input.known === 'boolean') points = input.known ? 1 : 0;
    else throw badRequest('Antwort fehlt');
    const right = points === 1;
    const r = this.review(userId, input.vaultId, input.path, input.block, input.item, row.kind, right);
    const xp = right && this.award(userId, input.vaultId, 'review', `${input.path}|${input.block}|${input.item}|${this.today(userId)}`, LEARN.xp.review) ? LEARN.xp.review : 0;
    return { right, points, ...r, xp };
  }

  /**
   * XP, level, streak, badges and what is due; with `vaultId` also that course's XP and quiz share; `shares` (the
   * checked quizzes per course) adds the list per course (2.31, D) – only the given, readable courses.
   */
  stats(userId: string, courses: string[], vaultId?: string, quizShare?: { quizzes: number; share: number | null }, shares?: Map<string, { quizzes: number; share: number | null }>): LearnStatsDTO {
    const today = this.today(userId);
    const events = this.db.all<{ kind: string; xp: number; day: string; at: string; vault_id: string }>('SELECT kind, xp, day, at, vault_id FROM course_xp WHERE user_id = ? ORDER BY at', userId);
    const xp = events.reduce((s, e) => s + e.xp, 0);
    const { level, from, to } = learnLevel(xp);
    const streak = learnStreak(
      events.map((e) => e.day),
      today,
    );
    const at = badgesAt(events, today);
    const inCourses = courses.length ? `AND vault_id IN (${courses.map(() => '?').join(',')})` : 'AND 0';
    const due = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM course_review WHERE user_id = ? AND due_at <= ? ${inCourses}`, userId, new Date().toISOString(), ...courses)?.n ?? 0;
    const items = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM course_review WHERE user_id = ? ${inCourses}`, userId, ...courses)?.n ?? 0;
    let perCourse: LearnCourseStats[] | undefined;
    if (shares) {
      const xpOf = new Map<string, number>();
      for (const e of events) xpOf.set(e.vault_id, (xpOf.get(e.vault_id) ?? 0) + e.xp);
      const dueOf = new Map(this.db.all<{ vault_id: string; n: number }>(`SELECT vault_id, COUNT(*) AS n FROM course_review WHERE user_id = ? AND due_at <= ? ${inCourses} GROUP BY vault_id`, userId, new Date().toISOString(), ...courses).map((r) => [r.vault_id, r.n]));
      const itemsOf = new Set(this.db.all<{ vault_id: string }>(`SELECT DISTINCT vault_id FROM course_review WHERE user_id = ? ${inCourses}`, userId, ...courses).map((r) => r.vault_id));
      perCourse = courses
        .map((id) => ({ vaultId: id, xp: xpOf.get(id) ?? 0, quizzes: shares.get(id)?.quizzes ?? 0, quizShare: shares.get(id)?.share ?? null, due: dueOf.get(id) ?? 0 }))
        .filter((c) => c.xp > 0 || c.quizzes > 0 || itemsOf.has(c.vaultId));
    }
    return {
      xp,
      today: events.filter((e) => e.day === today).reduce((s, e) => s + e.xp, 0),
      level,
      levelFrom: from,
      levelTo: to,
      streak,
      badges: LEARN_BADGES.map((id) => ({ id, earned: at[id] !== null, at: at[id] })),
      due,
      items,
      ...(perCourse ? { courses: perCourse } : {}),
      ...(vaultId ? { course: { xp: events.filter((e) => e.vault_id === vaultId).reduce((s, e) => s + e.xp, 0), quizzes: quizShare?.quizzes ?? 0, quizShare: quizShare?.share ?? null } } : {}),
    };
  }
}
