import type { UiValue } from './ai-ui-expr.js';

/**
 * Image and learning components of interactive views (2.20): pure logic shared by the app (`UiView`) and the HTML
 * export – where an image may come from, quiz evaluation, flashcard progress, timer phases and the edits of a `list`.
 */

export const UI_LEARN_LIMITS = {
  /** Characters of an image's `src` (a data: URL counts fully; the whole block has at most 64k). */
  imageSrc: 60_000,
  questions: 50,
  options: 10,
  cards: 200,
  listItems: 200,
  listColumns: 8,
  /** Longest timer (seconds). */
  timer: 24 * 3600,
} as const;

/* ---------------- image sources ---------------- */

export const UI_IMAGE_DATA = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$/i;
/**
 * An SVG written out as text (`data:image/svg+xml,<svg …>` or `;utf8,` / `;charset=utf-8,`, as models write it). Like
 * the base64 form it is only ever the `src` of an `<img>` – there an SVG runs no script and loads nothing (2.30).
 */
export const UI_IMAGE_SVG_TEXT = /^data:image\/svg\+xml(?:;charset=utf-?8|;utf-?8)?,\s*(?:<|%3C)/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

/**
 * Where an image of a view comes from. Never a foreign address (`remote`: shown as a hint, nothing is loaded – also no
 * tracking pixel); never another scheme (`invalid`). Vault files are loaded later with the viewer's rights.
 * - `data`: an inline picture (png, jpeg, webp, gif, svg; size limited)
 * - `chat`: a file of the chat by id (`/ai/files/<id>`, the server checks it is the viewer's)
 * - `vault`: `vault:Name/Pfad/Bild.png` (as the image tool names vault pictures)
 * - `file`: a plain path or name ("Bilder/Plan.png", "![[Plan.png]]"): a picture of this chat with that name, else the
 *   path in the vault open in the browser (or the only one)
 */
export type UiImageSource =
  | { kind: 'data'; src: string }
  | { kind: 'chat'; id: string }
  | { kind: 'vault'; vault: string; path: string }
  | { kind: 'file'; path: string }
  | { kind: 'remote' }
  | { kind: 'invalid'; reason: 'type' | 'size' | 'path' };

/** A vault path without tricks: no "..", no backslashes, no leading slash. */
function cleanPath(p: string): string | null {
  const path = p.trim().replace(/^\/+/, '');
  if (!path || path.length > 500 || /\\|\0/.test(path) || path.split('/').some((s) => s === '..' || s === '.' || s === '')) return null;
  return path;
}

export function uiImageSource(raw: string): UiImageSource {
  const src = raw.trim();
  if (/^data:/i.test(src)) {
    if (src.length > UI_LEARN_LIMITS.imageSrc) return { kind: 'invalid', reason: 'size' };
    if (UI_IMAGE_DATA.test(src)) return { kind: 'data', src: src.replace(/\s+/g, '') };
    // Text form: "#" would end the address (colors like #fff), so it is encoded; the rest stays as written.
    if (UI_IMAGE_SVG_TEXT.test(src)) return { kind: 'data', src: src.replace(/#/g, '%23').replace(/[\r\n\t]+/g, ' ') };
    return { kind: 'invalid', reason: 'type' };
  }
  if (/^(https?:)?\/\//i.test(src) || /^www\./i.test(src)) return { kind: 'remote' };
  const chat = /^\/(?:api\/(?:v1\/)?)?ai\/files\/([\w-]{1,64})$/.exec(src);
  if (chat) return { kind: 'chat', id: chat[1] };
  // Any other scheme (javascript:, blob:, file:, note: …) – except the two of ours.
  const scheme = /^([a-z][\w+.-]*):/i.exec(src);
  let rest = src;
  if (scheme && !/^(vault|note)$/i.test(scheme[1])) return { kind: 'invalid', reason: 'type' };
  // Wiki embeds as models copy them from notes: ![[Bild.png|300]].
  const wiki = /^!?\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]$/.exec(rest);
  if (wiki) rest = wiki[1];
  if (/^vault:/i.test(rest)) {
    const m = /^vault:([^/]+)\/(.+)$/i.exec(rest);
    const path = m && cleanPath(m[2]);
    return m && path && IMAGE_EXT.test(path) ? { kind: 'vault', vault: m[1].trim(), path } : { kind: 'invalid', reason: 'path' };
  }
  rest = rest.replace(/^note:/i, '');
  const path = cleanPath(rest);
  return path && IMAGE_EXT.test(path) ? { kind: 'file', path } : { kind: 'invalid', reason: 'path' };
}

/** Whether a vault path lies in a read-protected area (protections: their path, folder or not). */
export function uiImageProtected(path: string, protections: { path: string; isFolder: boolean; lockRead: boolean }[]): boolean {
  const p = path.normalize('NFC').toLowerCase();
  return protections.some((x) => {
    if (!x.lockRead) return false;
    const q = x.path.normalize('NFC').toLowerCase().replace(/\/+$/, '');
    return p === q || (x.isFolder && p.startsWith(`${q}/`)) || q === '';
  });
}

/* ---------------- stable shuffling ---------------- */

/** A number from a text (FNV-1a), for an order that stays the same on every render and reload. */
export function uiHash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The numbers 0…n-1 in an order fixed by `seed` (the same seed, the same order). */
export function uiShuffled(n: number, seed: string): number[] {
  const out = Array.from({ length: n }, (_, i) => i);
  let s = uiHash(seed) || 1;
  for (let i = n - 1; i > 0; i--) {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    const j = (s >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ---------------- quiz ---------------- */

/**
 * Kinds of quiz questions (2.27): pick options (`choice`), true or false, type the answer (`input`), bring items into
 * order, match pairs, fill the gaps of a text (`cloze`). One score for the whole quiz; parts count for order, match
 * and cloze.
 */
export type UiQuizKind = 'choice' | 'truefalse' | 'input' | 'order' | 'match' | 'cloze';

export const UI_QUIZ_LIMITS = { items: 12, pairs: 12, gaps: 30, accept: 20, text: 300 } as const;

export interface UiQuizQuestion {
  kind?: UiQuizKind;
  question: string;
  /** choice: the options. */
  options?: string[];
  /** choice: right option(s) (index from 0 or the text); truefalse: true/false; input: accepted answer(s). */
  answer?: number | string | boolean | (number | string)[];
  /** input: further accepted answers. */
  accept?: string[];
  /** input: a number counts within ± this. */
  tolerance?: number;
  /** input/cloze: no typo is forgiven. */
  exact?: boolean;
  hint?: string;
  /** order: the items in the right order. */
  items?: string[];
  /** match: the right pairs. */
  pairs?: { left: string; right: string }[];
  /** cloze: the text with gaps {{answer}} or {{answer|other answer}}. */
  text?: string;
  explain?: string;
  multiple?: boolean;
}

/** The kind of a question: as named, else from its fields (models leave it out). */
export function uiQuizKind(q: UiQuizQuestion): UiQuizKind {
  if (q.kind) return q.kind;
  if (q.pairs?.length) return 'match';
  if (q.text && /\{\{[^}]+\}\}/.test(q.text)) return 'cloze';
  if (q.items?.length && !q.options?.length) return 'order';
  if (typeof q.answer === 'boolean') return 'truefalse';
  if (!q.options?.length) return 'input';
  return 'choice';
}

/** The options a reader picks from (true/false: the two answers). */
export function uiQuizOptions(q: UiQuizQuestion, yes = 'Wahr', no = 'Falsch'): string[] {
  return uiQuizKind(q) === 'truefalse' ? [yes, no] : (q.options ?? []);
}

/** The right options of a question as indexes (texts matched loosely; unknown ones dropped) and whether more may be picked. */
export function uiQuizKey(q: UiQuizQuestion): { correct: number[]; multiple: boolean } {
  if (uiQuizKind(q) === 'truefalse') {
    const a = q.answer;
    const yes = a === true || (typeof a === 'string' && /^(wahr|richtig|true|ja|yes|stimmt)$/i.test(a.trim())) || a === 0;
    return { correct: [yes ? 0 : 1], multiple: false };
  }
  const options = q.options ?? [];
  const norm = (s: string) => s.normalize('NFC').trim().toLowerCase();
  const list = Array.isArray(q.answer) ? q.answer : q.answer === undefined || typeof q.answer === 'boolean' ? [] : [q.answer];
  const correct = new Set<number>();
  for (const a of list) {
    if (typeof a === 'number' && Number.isInteger(a) && a >= 0 && a < options.length) correct.add(a);
    else if (typeof a === 'string') {
      const i = options.findIndex((o) => norm(o) === norm(a));
      if (i >= 0) correct.add(i);
      // "B" or "2" for the second option.
      else if (/^[A-J]$/i.test(a.trim()) && a.trim().toUpperCase().charCodeAt(0) - 65 < options.length) correct.add(a.trim().toUpperCase().charCodeAt(0) - 65);
    }
  }
  const sorted = [...correct].sort((a, b) => a - b);
  return { correct: sorted, multiple: q.multiple ?? sorted.length > 1 };
}

/** A typed answer as compared: case, umlauts/ß, quotes, spaces and closing punctuation do not count. */
export function uiQuizFold(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[„“”"'`´‚‘’«»]/g, '')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, '')
    .trim();
}

function editDistanceAtMostOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const NUM = /^[-+]?\d+(?:[.,]\d+)?/;
const asNumber = (s: string) => {
  const m = s.replace(/\s/g, '').match(NUM);
  return m ? Number(m[0].replace(',', '.')) : null;
};

/** Whether a typed text is one of the accepted answers (numbers within the tolerance; one typo forgiven in longer words). */
export function uiQuizTextRight(typed: string, accepted: string[], opts: { tolerance?: number; exact?: boolean } = {}): boolean {
  const got = uiQuizFold(typed);
  if (!got) return false;
  for (const a of accepted) {
    const want = uiQuizFold(a);
    if (!want) continue;
    if (got === want) return true;
    const wantNum = /^[-+]?\d+(?:[.,]\d+)?$/.test(want.replace(/\s/g, '')) ? asNumber(want) : null;
    if (wantNum !== null) {
      const n = asNumber(got);
      if (n !== null && Math.abs(n - wantNum) <= Math.abs(opts.tolerance ?? 0) + 1e-9) return true;
      continue;
    }
    if (!opts.exact && want.length >= 6 && editDistanceAtMostOne(got, want)) return true;
  }
  return false;
}

/** The accepted answers of an `input` question. */
export function uiQuizAccepted(q: UiQuizQuestion): string[] {
  const a = q.answer;
  const list = Array.isArray(a) ? a : a === undefined || typeof a === 'boolean' ? [] : [a];
  return [...list.map(String), ...(q.accept ?? [])].filter((s) => s.trim()).slice(0, UI_QUIZ_LIMITS.accept);
}

/** A cloze text in parts: plain text and gaps with their accepted answers. */
export function uiCloze(text: string): (string | { accept: string[] })[] {
  const out: (string | { accept: string[] })[] = [];
  let last = 0;
  let gaps = 0;
  for (const m of text.matchAll(/\{\{([^{}]{1,300})\}\}/g)) {
    if (gaps >= UI_QUIZ_LIMITS.gaps) break;
    if (m.index! > last) out.push(text.slice(last, m.index));
    out.push({ accept: m[1].split('|').map((s) => s.trim()).filter(Boolean) });
    gaps++;
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** How many answer slots a question has (gaps, pairs, items). */
export function uiQuizSlots(q: UiQuizQuestion): number {
  switch (uiQuizKind(q)) {
    case 'cloze':
      return uiCloze(q.text ?? '').filter((p) => typeof p !== 'string').length;
    case 'match':
      return q.pairs?.length ?? 0;
    case 'order':
      return q.items?.length ?? 0;
    default:
      return 1;
  }
}

/** The order the items of an `order` question start in: fixed by the seed, never already right. */
export function uiQuizOrderStart(q: UiQuizQuestion, seed: string): number[] {
  const n = q.items?.length ?? 0;
  const order = uiShuffled(n, seed);
  if (n > 1 && order.every((x, i) => x === i)) order.push(order.shift()!);
  return order;
}

/** The right sides of a `match` question in the order offered (fixed by the seed). */
export function uiQuizMatchChoices(q: UiQuizQuestion, seed: string): number[] {
  return uiShuffled(q.pairs?.length ?? 0, seed);
}

/** What a quiz keeps in its variable. */
export interface UiQuizState {
  /** Per question: picked options (choice, true/false), the arrangement (order: item indexes), the pick per left side (match: pair index or -1). */
  answers: number[][];
  /** Per question: typed answers (input: one, cloze: one per gap). */
  texts: string[][];
  /** Per question: already checked (one at a time, or all at once). */
  seen: boolean[];
  /** The question shown in "step" mode. */
  at: number;
  checked: boolean;
  score: number;
  total: number;
}

/** Points of one question from 0 to 1 (parts for order, match and cloze). */
export function uiQuizPoints(q: UiQuizQuestion, picked: number[] | undefined, typed: string[] | undefined): number {
  const kind = uiQuizKind(q);
  if (kind === 'choice' || kind === 'truefalse') {
    const { correct } = uiQuizKey(q);
    const p = [...new Set(picked ?? [])].sort((a, b) => a - b);
    return correct.length > 0 && p.length === correct.length && p.every((x, i) => x === correct[i]) ? 1 : 0;
  }
  if (kind === 'input') return uiQuizTextRight(typed?.[0] ?? '', uiQuizAccepted(q), q) ? 1 : 0;
  if (kind === 'cloze') {
    const gaps = uiCloze(q.text ?? '').filter((p): p is { accept: string[] } => typeof p !== 'string');
    if (!gaps.length) return 0;
    return gaps.filter((g, i) => uiQuizTextRight(typed?.[i] ?? '', g.accept, { exact: q.exact })).length / gaps.length;
  }
  if (kind === 'order') {
    const n = q.items?.length ?? 0;
    if (!n || picked?.length !== n) return 0;
    return picked.filter((x, i) => x === i).length / n;
  }
  const n = q.pairs?.length ?? 0;
  if (!n || !picked) return 0;
  // Pairs with the same right side are interchangeable.
  return q.pairs!.filter((p, i) => picked[i] !== undefined && picked[i] >= 0 && q.pairs![picked[i]]?.right === p.right).length / n;
}

/** Whether the picked options / typed answers of a question are fully right. */
export function uiQuizRight(q: UiQuizQuestion, picked: number[] | undefined, typed?: string[]): boolean {
  return uiQuizPoints(q, picked, typed) === 1;
}

/** Whether a question has an answer to check. */
export function uiQuizAnswered(q: UiQuizQuestion, picked: number[] | undefined, typed: string[] | undefined): boolean {
  switch (uiQuizKind(q)) {
    case 'input':
    case 'cloze':
      return (typed ?? []).some((s) => s.trim());
    case 'match':
      return (picked ?? []).some((x) => x >= 0);
    case 'order':
      return true;
    default:
      return (picked ?? []).length > 0;
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Evaluates the answers: points and right ones per question, the score. */
export function uiQuizScore(questions: UiQuizQuestion[], answers: number[][], texts: string[][] = []): { right: boolean[]; points: number[]; score: number; total: number } {
  const points = questions.map((q, i) => uiQuizPoints(q, answers[i], texts[i]));
  return { right: points.map((p) => p === 1), points, score: round2(points.reduce((a, b) => a + b, 0)), total: questions.length };
}

/** The kept state of a quiz read leniently (missing or broken: a fresh one). */
export function uiQuizState(v: UiValue | undefined, total: number): UiQuizState {
  const o = v && typeof v === 'object' && !Array.isArray(v) && !('fn' in v) ? (v as Record<string, UiValue>) : {};
  const raw = Array.isArray(o.answers) ? o.answers : [];
  const rawTexts = Array.isArray(o.texts) ? o.texts : [];
  const rawSeen = Array.isArray(o.seen) ? o.seen : [];
  const answers = Array.from({ length: total }, (_, i) => (Array.isArray(raw[i]) ? (raw[i] as UiValue[]).filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= -1 && x < 50) : []));
  const texts = Array.from({ length: total }, (_, i) =>
    Array.isArray(rawTexts[i]) ? (rawTexts[i] as UiValue[]).slice(0, UI_QUIZ_LIMITS.gaps).map((x) => (typeof x === 'string' ? x.slice(0, UI_QUIZ_LIMITS.text) : '')) : [],
  );
  const checked = o.checked === true;
  const seen = Array.from({ length: total }, (_, i) => checked || rawSeen[i] === true);
  const at = typeof o.at === 'number' && Number.isInteger(o.at) ? Math.max(0, Math.min(total, o.at)) : 0;
  return { answers, texts, seen, at, checked, score: typeof o.score === 'number' ? o.score : 0, total };
}

/** Picks an option (single choice: replaces; multiple: toggles); a checked question stays as it is. */
export function uiQuizPick(st: UiQuizState, question: number, option: number, multiple: boolean): UiQuizState {
  if (st.checked || st.seen[question]) return st;
  const answers = st.answers.map((a, i) => {
    if (i !== question) return a;
    if (!multiple) return [option];
    return a.includes(option) ? a.filter((x) => x !== option) : [...a, option].sort((x, y) => x - y);
  });
  return { ...st, answers };
}

/** Sets the whole answer of a question (arrangement, pairs, typed texts); a checked question stays as it is. */
export function uiQuizSet(st: UiQuizState, question: number, value: { answers?: number[]; texts?: string[] }): UiQuizState {
  if (st.checked || st.seen[question]) return st;
  return {
    ...st,
    answers: value.answers ? st.answers.map((a, i) => (i === question ? value.answers! : a)) : st.answers,
    texts: value.texts ? st.texts.map((a, i) => (i === question ? value.texts!.map((s) => s.slice(0, UI_QUIZ_LIMITS.text)) : a)) : st.texts,
  };
}

const finish = (questions: UiQuizQuestion[], st: UiQuizState): UiQuizState => {
  const r = uiQuizScore(questions, st.answers, st.texts);
  return { ...st, seen: st.seen.map(() => true), checked: true, score: r.score, total: r.total, at: questions.length };
};

/** Checks the quiz: score fixed, answers locked until "Nochmal". */
export function uiQuizCheck(questions: UiQuizQuestion[], st: UiQuizState): UiQuizState {
  return finish(questions, st);
}

/** Checks one question ("step" mode); with the last one the quiz is done. */
export function uiQuizCheckOne(questions: UiQuizQuestion[], st: UiQuizState, question: number): UiQuizState {
  if (st.checked) return st;
  const seen = st.seen.map((s, i) => s || i === question);
  const next = { ...st, seen };
  if (seen.every(Boolean)) return { ...finish(questions, next), at: question };
  return next;
}

/** The next question in "step" mode (after the last: the result). */
export function uiQuizNext(questions: UiQuizQuestion[], st: UiQuizState): UiQuizState {
  const open = st.seen.findIndex((s, i) => !s && i > st.at);
  const first = st.seen.findIndex((s) => !s);
  return { ...st, at: open >= 0 ? open : first >= 0 ? first : questions.length };
}

/** Back to the start, or only the wrong questions again (the right ones keep their answers and points). */
export function uiQuizRetry(questions: UiQuizQuestion[], st: UiQuizState, onlyWrong: boolean): UiQuizState {
  if (!onlyWrong) return uiQuizState(undefined, questions.length);
  const { right } = uiQuizScore(questions, st.answers, st.texts);
  const at = right.findIndex((r) => !r);
  return {
    answers: st.answers.map((a, i) => (right[i] ? a : [])),
    texts: st.texts.map((a, i) => (right[i] ? a : [])),
    seen: right.slice(),
    at: at >= 0 ? at : 0,
    checked: false,
    score: st.score,
    total: questions.length,
  };
}

/* ---------------- flashcards ---------------- */

export interface UiCardsState {
  /** Card shown (index into the deck's order). */
  index: number;
  /** Cards marked as known / not yet known (indexes into `cards`). */
  known: number[];
  unknown: number[];
  score: number;
  total: number;
  /** Practising only these cards ("Nur offene üben"), else null: the whole deck. */
  only: number[] | null;
}

export function uiCardsState(v: UiValue | undefined, total: number): UiCardsState {
  const o = v && typeof v === 'object' && !Array.isArray(v) && !('fn' in v) ? (v as Record<string, UiValue>) : {};
  const ids = (x: UiValue | undefined) => [...new Set(Array.isArray(x) ? x.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < total) : [])];
  const known = ids(o.known);
  const unknown = ids(o.unknown).filter((n) => !known.includes(n));
  const only = Array.isArray(o.only) ? ids(o.only) : null;
  const index = typeof o.index === 'number' && Number.isInteger(o.index) ? Math.max(0, Math.min(only?.length ?? total, o.index)) : 0;
  return { index, known, unknown, score: known.length, total, only: only?.length ? only : null };
}

/** The deck in play: every card in order (or a fixed shuffle), only some after "Nur offene üben". */
export function uiCardsDeck(st: UiCardsState, shuffle: boolean, seed: string): number[] {
  const order = shuffle ? uiShuffled(st.total, seed) : Array.from({ length: st.total }, (_, i) => i);
  return st.only ? order.filter((i) => st.only!.includes(i)) : order;
}

/** Marks a card known or not and goes on to the next one (index = deck length: the deck is through). */
export function uiCardsMark(st: UiCardsState, card: number, known: boolean, deckLength: number): UiCardsState {
  const k = st.known.filter((x) => x !== card);
  const u = st.unknown.filter((x) => x !== card);
  (known ? k : u).push(card);
  return { ...st, index: Math.min(deckLength, st.index + 1), known: k, unknown: u, score: k.length };
}

/** Starts again: all cards (progress cleared), or only those not known yet (progress kept). */
export function uiCardsRestart(st: UiCardsState, onlyUnknown: boolean): UiCardsState {
  if (onlyUnknown && st.unknown.length) return { ...st, index: 0, only: [...st.unknown] };
  return { index: 0, known: [], unknown: [], score: 0, total: st.total, only: null };
}

/* ---------------- timer ---------------- */

export type UiTimerMode = 'countdown' | 'stopwatch' | 'pomodoro';

/** What a timer keeps in its variable; while it runs, `startedAt` (ms) counts on, so a reload goes on where it was. */
export interface UiTimerState {
  /** Seconds that had passed in this phase when it was last paused. */
  elapsed: number;
  running: boolean;
  startedAt: number | null;
  phase: 'work' | 'break';
  /** Work phases finished (pomodoro), or 1 when a countdown ran out. */
  rounds: number;
  done: boolean;
}

export function uiTimerState(v: UiValue | undefined): UiTimerState {
  const o = v && typeof v === 'object' && !Array.isArray(v) && !('fn' in v) ? (v as Record<string, UiValue>) : {};
  const num = (x: UiValue | undefined) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
  const running = o.running === true && typeof o.startedAt === 'number';
  return { elapsed: num(o.elapsed), running, startedAt: running ? (o.startedAt as number) : null, phase: o.phase === 'break' ? 'break' : 'work', rounds: Math.floor(num(o.rounds)), done: o.done === true };
}

/** Seconds passed in the current phase at `now`. */
export const uiTimerElapsed = (st: UiTimerState, now: number) => st.elapsed + (st.running && st.startedAt !== null ? Math.max(0, (now - st.startedAt) / 1000) : 0);

/** Length of the current phase (null: a stopwatch has none). */
export function uiTimerLength(mode: UiTimerMode, st: UiTimerState, seconds: number, pause: number): number | null {
  if (mode === 'stopwatch') return null;
  if (mode === 'pomodoro' && st.phase === 'break') return pause;
  return seconds;
}

/**
 * The timer at `now`: a countdown that ran out stops (done); a pomodoro phase that ran out switches to the next phase
 * (and keeps running). `ended`: a phase ended in this step (for the announcement and the optional sound).
 */
export function uiTimerTick(mode: UiTimerMode, st: UiTimerState, now: number, seconds: number, pause: number): { state: UiTimerState; ended: boolean } {
  const len = uiTimerLength(mode, st, seconds, pause);
  const el = uiTimerElapsed(st, now);
  if (!st.running || len === null || el < len) return { state: st, ended: false };
  if (mode === 'countdown') return { state: { ...st, elapsed: len, running: false, startedAt: null, done: true, rounds: st.rounds + 1 }, ended: true };
  const over = el - len;
  const work = st.phase === 'work';
  return { state: { elapsed: 0, running: true, startedAt: now - Math.min(over, 1) * 1000, phase: work ? 'break' : 'work', rounds: st.rounds + (work ? 1 : 0), done: false }, ended: true };
}

export const uiTimerStart = (st: UiTimerState, now: number): UiTimerState => (st.running ? st : { ...st, running: true, startedAt: now, done: false, elapsed: st.done ? 0 : st.elapsed });
export const uiTimerPause = (st: UiTimerState, now: number): UiTimerState => (st.running ? { ...st, running: false, startedAt: null, elapsed: uiTimerElapsed(st, now) } : st);
export const uiTimerReset = (): UiTimerState => ({ elapsed: 0, running: false, startedAt: null, phase: 'work', rounds: 0, done: false });

/** 90 → "1:30", 3700 → "1:01:40". */
export function uiClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/* ---------------- editable list ---------------- */

export type UiListColumnType = 'text' | 'number' | 'check' | 'rating';
export interface UiListColumn {
  key: string;
  label?: string;
  type?: UiListColumnType;
  /** Rating: number of stars (default 5). */
  max?: number;
}

export type UiListItem = string | Record<string, UiValue>;

/** The entries of a list variable: a plain list keeps strings; with columns every entry becomes an object. */
export function uiListItems(v: UiValue | undefined, columns: UiListColumn[] | undefined): UiListItem[] {
  const list = Array.isArray(v) ? v.slice(0, UI_LEARN_LIMITS.listItems) : [];
  if (!columns?.length) return list.map((x) => (x && typeof x === 'object' && !Array.isArray(x) ? String(Object.values(x)[0] ?? '') : x === null || x === undefined ? '' : String(x)));
  return list.map((x) => {
    if (x && typeof x === 'object' && !Array.isArray(x) && !('fn' in x)) return x as Record<string, UiValue>;
    // A plain value goes into the first column ("Zelt" → {name: "Zelt"}); a list fills the columns in order.
    if (Array.isArray(x)) return Object.fromEntries(columns.map((c, i) => [c.key, (x[i] ?? null) as UiValue]));
    return { [columns[0].key]: (x ?? '') as UiValue };
  });
}

/** An empty entry: '' for a plain list, else each column's empty value (text '', number null, check false, rating 0). */
export function uiListBlank(columns: UiListColumn[] | undefined, first = ''): UiListItem {
  if (!columns?.length) return first;
  return Object.fromEntries(columns.map((c, i) => [c.key, i === 0 && (c.type ?? 'text') === 'text' ? first : c.type === 'number' ? null : c.type === 'check' ? false : c.type === 'rating' ? 0 : '']));
}

export function uiListAdd(items: UiListItem[], item: UiListItem, max: number = UI_LEARN_LIMITS.listItems): UiListItem[] {
  return items.length >= Math.min(max, UI_LEARN_LIMITS.listItems) ? items : [...items, item];
}

export const uiListRemove = (items: UiListItem[], i: number): UiListItem[] => items.filter((_, j) => j !== i);

/** Moves entry `i` by `by` places (clamped at the ends). */
export function uiListMove(items: UiListItem[], i: number, by: number): UiListItem[] {
  const to = Math.max(0, Math.min(items.length - 1, i + by));
  if (i < 0 || i >= items.length || to === i) return items;
  const out = items.slice();
  const [x] = out.splice(i, 1);
  out.splice(to, 0, x);
  return out;
}

/** Sets a cell (`key`) or – for a plain list – the entry itself, with the column's type. */
export function uiListSet(items: UiListItem[], i: number, key: string | null, value: UiValue, type: UiListColumnType = 'text'): UiListItem[] {
  if (i < 0 || i >= items.length) return items;
  const v: UiValue =
    type === 'number'
      ? value === '' || value === null
        ? null
        : Number.isFinite(Number(value))
          ? Number(value)
          : null
      : type === 'check'
        ? value === true
        : type === 'rating'
          ? Math.max(0, Math.min(10, Math.round(Number(value) || 0)))
          : String(value ?? '').slice(0, 1000);
  return items.map((x, j) => (j !== i ? x : key === null || typeof x === 'string' ? (key === null ? String(v ?? '') : { [key]: v }) : { ...x, [key]: v }));
}
