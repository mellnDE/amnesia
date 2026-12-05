import { beforeAll, describe, expect, it } from 'vitest';
import {
  parseUiSpec,
  setLanguage,
  uiCardsDeck,
  uiCardsMark,
  uiCardsRestart,
  uiCardsState,
  uiClock,
  uiImageProtected,
  uiImageSource,
  uiListAdd,
  uiListBlank,
  uiListItems,
  uiListMove,
  uiListRemove,
  uiListSet,
  uiQuizCheck,
  uiQuizKey,
  uiQuizPick,
  uiQuizScore,
  uiQuizState,
  uiScope,
  uiShuffled,
  uiTimerElapsed,
  uiTimerPause,
  uiTimerReset,
  uiTimerStart,
  uiTimerState,
  uiTimerTick,
  uiEval,
  type UiLeaf,
  type UiSpec,
} from '../src/index';

/** 2.20: image and learning components of views – schema, image sources, quiz, flashcards, timer, editable list. */

beforeAll(() => setLanguage('de'));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const spec = (body: unknown[], extra: Record<string, unknown> = {}): UiSpec => {
  const r = parseUiSpec(JSON.stringify({ title: 'T', ...extra, body }));
  if (!r.ok) throw new Error(r.error);
  return r.spec;
};
const fail = (body: unknown[]) => {
  const r = parseUiSpec(JSON.stringify({ body }));
  return r.ok ? null : r.error;
};

describe('schema', () => {
  it('reads all new components', () => {
    const s = spec([
      { type: 'image', src: PNG, alt: 'Punkt', caption: 'Ein Punkt', width: 120 },
      { type: 'quiz', var: 'q', questions: [{ question: 'Eins?', options: ['a', 'b'], answer: 'a', explain: 'weil' }], shuffle: true },
      { type: 'flashcard', cards: [{ front: 'A', back: 'B' }] },
      { type: 'timer', mode: 'pomodoro', seconds: 1500, pause: 300, sound: false },
      { type: 'list', var: 'pack', items: ['Zelt'] },
      { type: 'carousel', label: 'Seiten', children: [{ type: 'text', text: 'eins' }, { type: 'text', text: 'zwei' }] },
    ]);
    expect(s.body.map((n) => n.type)).toEqual(['image', 'quiz', 'flashcard', 'timer', 'list', 'carousel']);
    // Learning components without a variable get their own, numbered by kind (their progress is kept).
    expect((s.body[2] as Extract<UiLeaf, { type: 'flashcard' }>).var).toBe('__flashcard1');
    expect((s.body[3] as Extract<UiLeaf, { type: 'timer' }>).var).toBe('__timer1');
    // A list's own entries are its starting value.
    expect(s.state.pack).toEqual(['Zelt']);
  });

  it('keeps the state over a list’s own entries', () => {
    expect(spec([{ type: 'list', var: 'pack', items: ['Zelt'] }], { state: { pack: ['Kocher'] } }).state.pack).toEqual(['Kocher']);
  });

  it('takes the names models use for quiz fields', () => {
    const s = spec([{ type: 'quiz', questions: [{ q: 'Eins?', choices: ['a', 'b', 3], correct: 2, explanation: 'drei' }] }]);
    const q = (s.body[0] as Extract<UiLeaf, { type: 'quiz' }>).questions[0];
    expect(q).toMatchObject({ question: 'Eins?', options: ['a', 'b', '3'], answer: 2, explain: 'drei' });
    expect((s.body[0] as Extract<UiLeaf, { type: 'quiz' }>).var).toBe('__quiz1');
  });

  it('refuses what does not fit, with readable errors', () => {
    expect(fail([{ type: 'image', src: PNG }])).toMatch(/alt/);
    expect(fail([{ type: 'image', src: PNG, alt: '  ' }])).toMatch(/alt/);
    expect(fail([{ type: 'quiz', questions: [{ question: 'x', options: ['nur eine'], answer: 0 }] }])).toMatch(/options/);
    expect(fail([{ type: 'quiz', questions: [] }])).toMatch(/questions/);
    expect(fail([{ type: 'flashcard', cards: [{ front: '', back: 'b' }] }])).toMatch(/front/);
    expect(fail([{ type: 'list', items: [] }])).toMatch(/var/);
    expect(fail([{ type: 'list', var: 'x', columns: Array.from({ length: 9 }, (_, i) => ({ key: `k${i}` })) }])).toMatch(/columns/);
    expect(fail([{ type: 'timer', seconds: 0 }])).toMatch(/seconds/);
    expect(fail([{ type: 'carousel', children: [] }])).toMatch(/carousel/);
    expect(fail([{ type: 'image', src: 'x'.repeat(60_001), alt: 'a' }])).toMatch(/src/);
  });

  it('forgives an unknown timer mode or column type', () => {
    const s = spec([{ type: 'timer', mode: 'eieruhr' }, { type: 'list', var: 'l', columns: [{ key: 'a', type: 'datum' }] }]);
    expect((s.body[0] as Extract<UiLeaf, { type: 'timer' }>).mode).toBeUndefined();
    expect((s.body[1] as Extract<UiLeaf, { type: 'list' }>).columns![0].type).toBe('text');
  });

  it('suggests the new names for typos', () => {
    expect(fail([{ type: 'flashcards', cards: [] }])).toContain('flashcard');
    expect(fail([{ type: 'quizz' }])).toContain('quiz');
  });

  it('makes quiz results readable in formulas', () => {
    const s = spec([{ type: 'quiz', var: 'q', questions: [{ question: 'x', options: ['a', 'b'], answer: 0 }] }]);
    const { vars } = uiScope(s, { q: { answers: [[0]], checked: true, score: 1, total: 1 } });
    expect(uiEval('=q.score / q.total', vars)).toBe(1);
  });
});

describe('image sources', () => {
  it('allows data pictures (raster and, since 2.30, svg – only ever shown as <img>), nothing else inline', () => {
    expect(uiImageSource(PNG)).toEqual({ kind: 'data', src: PNG });
    expect(uiImageSource('data:image/jpeg;base64,AAAA').kind).toBe('data');
    expect(uiImageSource('data:image/webp;base64,AAAA').kind).toBe('data');
    expect(uiImageSource('data:image/gif;base64,AAAA').kind).toBe('data');
    expect(uiImageSource('data:image/svg+xml;base64,PHN2Zz4=')).toEqual({ kind: 'data', src: 'data:image/svg+xml;base64,PHN2Zz4=' });
    // The text form models write: "#" is encoded, or the address would end at the first color.
    expect(uiImageSource('data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#fff"/></svg>')).toEqual({ kind: 'data', src: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"><rect fill="%23fff"/></svg>' });
    expect(uiImageSource('data:image/svg+xml,%3Csvg%3E%3C/svg%3E').kind).toBe('data');
    expect(uiImageSource('data:image/svg+xml;charset=utf-8,<svg/>').kind).toBe('data');
    expect(uiImageSource('data:image/svg+xml,<html>').kind).toBe('data'); // still only an <img>: no script context
    expect(uiImageSource('data:image/svg+xml;base64,<svg>')).toEqual({ kind: 'invalid', reason: 'type' });
    expect(uiImageSource('data:image/svg+xml;foo=bar,<svg/>')).toEqual({ kind: 'invalid', reason: 'type' });
    expect(uiImageSource('data:text/html;base64,PGI+')).toEqual({ kind: 'invalid', reason: 'type' });
    expect(uiImageSource('data:image/png,<svg onload=alert(1)>')).toEqual({ kind: 'invalid', reason: 'type' });
    expect(uiImageSource(`data:image/png;base64,${'A'.repeat(60_000)}`)).toEqual({ kind: 'invalid', reason: 'size' });
  });

  it('never loads foreign addresses or other schemes', () => {
    for (const src of ['https://example.com/a.png', 'http://tracker.test/p.gif', '//evil.test/x.png', 'HTTPS://X.Y/z.png', 'www.example.com/a.png']) expect(uiImageSource(src)).toEqual({ kind: 'remote' });
    for (const src of ['javascript:alert(1)', 'blob:https://x/1', 'file:///etc/passwd', 'ftp://x/y.png']) expect(uiImageSource(src).kind).toBe('invalid');
  });

  it('knows vault paths, chat files and wiki embeds', () => {
    expect(uiImageSource('vault:Privat/Bilder/Plan.png')).toEqual({ kind: 'vault', vault: 'Privat', path: 'Bilder/Plan.png' });
    expect(uiImageSource('Bilder/Plan.png')).toEqual({ kind: 'file', path: 'Bilder/Plan.png' });
    expect(uiImageSource('note:Bilder/Plan.png')).toEqual({ kind: 'file', path: 'Bilder/Plan.png' });
    expect(uiImageSource('![[Plan.JPG|300]]')).toEqual({ kind: 'file', path: 'Plan.JPG' });
    expect(uiImageSource('/ai/files/abc-123')).toEqual({ kind: 'chat', id: 'abc-123' });
    expect(uiImageSource('/api/ai/files/abc')).toEqual({ kind: 'chat', id: 'abc' });
  });

  it('refuses paths with tricks and files that are no pictures', () => {
    for (const src of ['../geheim.png', 'Bilder/../../x.png', 'vault:V/../x.png', 'a\\b.png', 'Notiz.md', 'vault:V/Notiz.md', 'vault:nurname.png', 'Bilder//x.png']) expect(uiImageSource(src)).toMatchObject({ kind: 'invalid', reason: 'path' });
  });

  it('knows read-protected areas', () => {
    const prot = [
      { path: 'Privat', isFolder: true, lockRead: true },
      { path: 'Offen/bild.png', isFolder: false, lockRead: true },
      { path: 'Nur-Schreibschutz', isFolder: true, lockRead: false },
    ];
    expect(uiImageProtected('Privat/a.png', prot)).toBe(true);
    expect(uiImageProtected('privat/Unter/a.png', prot)).toBe(true);
    expect(uiImageProtected('Offen/bild.png', prot)).toBe(true);
    expect(uiImageProtected('Offen/anders.png', prot)).toBe(false);
    expect(uiImageProtected('Privatsache/a.png', prot)).toBe(false);
    expect(uiImageProtected('Nur-Schreibschutz/a.png', prot)).toBe(false);
  });
});

describe('quiz', () => {
  const qs = [
    { question: 'Wo?', options: ['Kern', 'Wand', 'Saft'], answer: 'kern ' },
    { question: 'Welche?', options: ['A', 'B', 'C'], answer: [0, 'C'] },
    { question: 'Buchstabe', options: ['x', 'y'], answer: 'B' },
  ];

  it('reads right answers as index, text or letter', () => {
    expect(uiQuizKey(qs[0])).toEqual({ correct: [0], multiple: false });
    expect(uiQuizKey(qs[1])).toEqual({ correct: [0, 2], multiple: true });
    expect(uiQuizKey(qs[2])).toEqual({ correct: [1], multiple: false });
    expect(uiQuizKey({ question: 'x', options: ['a', 'b'], answer: 7 }).correct).toEqual([]);
  });

  it('picks, checks and scores', () => {
    let st = uiQuizState(undefined, 3);
    expect(st).toEqual({ answers: [[], [], []], texts: [[], [], []], seen: [false, false, false], at: 0, checked: false, score: 0, total: 3 });
    st = uiQuizPick(st, 0, 1, false);
    st = uiQuizPick(st, 0, 0, false);
    st = uiQuizPick(st, 1, 0, true);
    st = uiQuizPick(st, 1, 2, true);
    st = uiQuizPick(st, 1, 1, true);
    st = uiQuizPick(st, 1, 1, true);
    st = uiQuizPick(st, 2, 0, false);
    expect(st.answers).toEqual([[0], [0, 2], [0]]);
    expect(uiQuizScore(qs, st.answers)).toEqual({ right: [true, true, false], points: [1, 1, 0], score: 2, total: 3 });
    const done = uiQuizCheck(qs, st);
    expect(done).toMatchObject({ checked: true, score: 2, total: 3 });
    // Checked: the answers stay.
    expect(uiQuizPick(done, 2, 1, false)).toBe(done);
  });

  it('does not count a question without a right answer, nor half of a multiple one', () => {
    expect(uiQuizScore([{ question: 'x', options: ['a', 'b'], answer: 9 }], [[0]]).score).toBe(0);
    expect(uiQuizScore([qs[1]], [[0]]).score).toBe(0);
  });

  it('reads a broken kept state as a fresh one', () => {
    expect(uiQuizState({ answers: 'x', checked: 'ja' } as never, 2)).toEqual({ answers: [[], []], texts: [[], []], seen: [false, false], at: 0, checked: false, score: 0, total: 2 });
    // -1 stays (a match row without a pick).
    expect(uiQuizState({ answers: [[1, 'a', -1, -2, 99]] } as never, 1).answers).toEqual([[1, -1]]);
  });

  it('shuffles the same way every time', () => {
    expect(uiShuffled(6, 'q:0')).toEqual(uiShuffled(6, 'q:0'));
    expect([...uiShuffled(6, 'q:0')].sort()).toEqual([0, 1, 2, 3, 4, 5]);
    expect(Array.from({ length: 10 }, (_, i) => uiShuffled(5, `s${i}`).join()).some((x) => x !== '0,1,2,3,4')).toBe(true);
  });
});

describe('flashcards', () => {
  it('marks cards, counts and starts again with the open ones', () => {
    let st = uiCardsState(undefined, 3);
    expect(st).toEqual({ index: 0, known: [], unknown: [], score: 0, total: 3, only: null });
    const deck = uiCardsDeck(st, false, 'k');
    expect(deck).toEqual([0, 1, 2]);
    st = uiCardsMark(st, 0, true, 3);
    st = uiCardsMark(st, 1, false, 3);
    st = uiCardsMark(st, 2, false, 3);
    expect(st).toMatchObject({ index: 3, known: [0], unknown: [1, 2], score: 1 });
    st = uiCardsRestart(st, true);
    expect(uiCardsDeck(st, false, 'k')).toEqual([1, 2]);
    st = uiCardsMark(st, 1, true, 2);
    expect(st).toMatchObject({ index: 1, known: [0, 1], unknown: [2], score: 2 });
    // Kept and read back.
    expect(uiCardsState(JSON.parse(JSON.stringify(st)), 3)).toEqual(st);
    expect(uiCardsRestart(st, false)).toEqual({ index: 0, known: [], unknown: [], score: 0, total: 3, only: null });
  });

  it('cleans a kept state', () => {
    expect(uiCardsState({ index: 99, known: [0, 0, 7], unknown: [0, 1] } as never, 3)).toMatchObject({ index: 3, known: [0], unknown: [1] });
  });
});

describe('timer', () => {
  it('counts down, pauses, resumes and ends', () => {
    let st = uiTimerState(undefined);
    st = uiTimerStart(st, 1000);
    expect(uiTimerElapsed(st, 3500)).toBe(2.5);
    st = uiTimerPause(st, 3500);
    expect(st).toMatchObject({ running: false, elapsed: 2.5 });
    st = uiTimerStart(st, 10_000);
    expect(uiTimerTick('countdown', st, 11_000, 5, 1).ended).toBe(false);
    const end = uiTimerTick('countdown', st, 13_000, 5, 1);
    expect(end).toMatchObject({ ended: true, state: { running: false, done: true, elapsed: 5 } });
    // Start after the end: from the beginning.
    expect(uiTimerStart(end.state, 20_000)).toMatchObject({ elapsed: 0, running: true, done: false });
    expect(uiTimerReset()).toEqual({ elapsed: 0, running: false, startedAt: null, phase: 'work', rounds: 0, done: false });
  });

  it('switches pomodoro phases and counts rounds', () => {
    const st = uiTimerStart(uiTimerReset(), 0);
    const a = uiTimerTick('pomodoro', st, 10_000, 10, 3);
    expect(a).toMatchObject({ ended: true, state: { phase: 'break', rounds: 1, running: true } });
    const b = uiTimerTick('pomodoro', a.state, 13_500, 10, 3);
    expect(b).toMatchObject({ ended: true, state: { phase: 'work', rounds: 1 } });
  });

  it('never ends a stopwatch', () => {
    expect(uiTimerTick('stopwatch', uiTimerStart(uiTimerReset(), 0), 1e9, 5, 5).ended).toBe(false);
  });

  it('reads the kept state leniently', () => {
    expect(uiTimerState({ running: true } as never)).toMatchObject({ running: false, startedAt: null });
    expect(uiTimerState({ elapsed: -5, phase: 'x' } as never)).toMatchObject({ elapsed: 0, phase: 'work' });
  });

  it('shows minutes and hours', () => {
    expect(uiClock(90)).toBe('1:30');
    expect(uiClock(3700)).toBe('1:01:40');
    expect(uiClock(-3)).toBe('0:00');
  });
});

describe('editable list', () => {
  const cols = [{ key: 'name' }, { key: 'preis', type: 'number' as const }, { key: 'ok', type: 'check' as const }, { key: 'note', type: 'rating' as const }];

  it('reads plain values and objects', () => {
    expect(uiListItems(['Zelt', 3, null], undefined)).toEqual(['Zelt', '3', '']);
    expect(uiListItems([{ name: 'Zelt' }], undefined)).toEqual(['Zelt']);
    expect(uiListItems(['Zelt', ['Kocher', 20], { name: 'Topf', ok: true }], cols)).toEqual([{ name: 'Zelt' }, { name: 'Kocher', preis: 20, ok: null, note: null }, { name: 'Topf', ok: true }]);
    expect(uiListItems('kaputt' as never, cols)).toEqual([]);
  });

  it('adds, removes, moves and sets with the column type', () => {
    let items = uiListItems([], cols);
    items = uiListAdd(items, uiListBlank(cols, 'A'));
    items = uiListAdd(items, uiListBlank(cols, 'B'));
    expect(items).toEqual([
      { name: 'A', preis: null, ok: false, note: 0 },
      { name: 'B', preis: null, ok: false, note: 0 },
    ]);
    items = uiListSet(items, 0, 'preis', '12.5', 'number');
    items = uiListSet(items, 0, 'ok', true, 'check');
    items = uiListSet(items, 0, 'note', 99, 'rating');
    items = uiListSet(items, 1, 'preis', 'abc', 'number');
    expect(items[0]).toEqual({ name: 'A', preis: 12.5, ok: true, note: 10 });
    expect(items[1]).toMatchObject({ preis: null });
    items = uiListMove(items, 1, -1);
    expect(items.map((x) => (x as { name: string }).name)).toEqual(['B', 'A']);
    expect(uiListMove(items, 0, -1)).toBe(items);
    items = uiListRemove(items, 0);
    expect(items).toHaveLength(1);
    expect(uiListSet(items, 5, 'name', 'x')).toBe(items);
  });

  it('keeps a plain list plain and respects the maximum', () => {
    let items = uiListItems(['a'], undefined);
    items = uiListSet(items, 0, null, 'b');
    expect(items).toEqual(['b']);
    expect(uiListAdd(['a', 'b'], 'c', 2)).toEqual(['a', 'b']);
    expect(uiListBlank(undefined, 'x')).toBe('x');
  });
});

describe('list: items as a formula (Haiku, 2.20 real-model check)', () => {
  it('ignores "=var" as starting entries and keeps the state', async () => {
    const { parseUiSpec } = await import('../src/index');
    const res = parseUiSpec(JSON.stringify({ title: 'P', state: { liste: [{ sache: 'Pass', erledigt: false }] }, body: [{ type: 'list', var: 'liste', columns: [{ key: 'sache' }, { key: 'erledigt', type: 'check' }], items: '=liste' }] }));
    expect(res.ok).toBe(true);
    if (res.ok) expect((res.spec.state as any).liste).toHaveLength(1);
  });
});
