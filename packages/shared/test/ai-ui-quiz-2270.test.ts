import { describe, expect, it } from 'vitest';
import {
  parseUiSpec,
  uiCloze,
  uiQuizAnswered,
  uiQuizCheck,
  uiQuizCheckOne,
  uiQuizFold,
  uiQuizKind,
  uiQuizNext,
  uiQuizOrderStart,
  uiQuizPoints,
  uiQuizRetry,
  uiQuizScore,
  uiQuizSet,
  uiQuizState,
  uiQuizTextRight,
  type UiQuizQuestion,
} from '../src/index.js';

/** 2.27: more kinds of quiz questions – typed answers, true/false, order, match, cloze – and the "step" mode. */

describe('typed answers', () => {
  it('forgive case, umlauts, quotes, spaces and closing punctuation', () => {
    expect(uiQuizFold('  „Größe“ ist  Maß. ')).toBe('groesse ist mass');
    expect(uiQuizTextRight('docker PS', ['docker ps'])).toBe(true);
    expect(uiQuizTextRight('Muenchen', ['München'])).toBe(true);
    expect(uiQuizTextRight('', ['x'])).toBe(false);
  });

  it('forgive one typo in longer words, not in short ones or with exact', () => {
    expect(uiQuizTextRight('Dockerfle', ['Dockerfile'])).toBe(true);
    expect(uiQuizTextRight('Dokcerfile', ['Dockerfile'])).toBe(false);
    expect(uiQuizTextRight('pss', ['ps'])).toBe(false);
    expect(uiQuizTextRight('Dockerfle', ['Dockerfile'], { exact: true })).toBe(false);
  });

  it('compare numbers with a tolerance and a comma', () => {
    expect(uiQuizTextRight('62', ['62'])).toBe(true);
    expect(uiQuizTextRight('62 Geräte', ['62'])).toBe(true);
    expect(uiQuizTextRight('3,14', ['3.14159'], { tolerance: 0.01 })).toBe(true);
    expect(uiQuizTextRight('3,2', ['3.14159'], { tolerance: 0.01 })).toBe(false);
    expect(uiQuizTextRight('63', ['62'])).toBe(false);
  });
});

describe('kinds', () => {
  const input: UiQuizQuestion = { kind: 'input', question: 'Befehl?', answer: 'docker ps', accept: ['docker container ls'] };
  const tf: UiQuizQuestion = { question: 'Daten bleiben ohne Volume?', answer: false };
  const order: UiQuizQuestion = { question: 'Reihenfolge', items: ['build', 'push', 'run'] };
  const match: UiQuizQuestion = { question: 'Zuordnen', pairs: [{ left: 'Volume', right: 'Speicher' }, { left: 'Port', right: 'Netz' }] };
  const cloze: UiQuizQuestion = { question: '', text: 'Bauen mit {{docker build}}, starten mit {{docker run|docker start}}.' };

  it('are taken from the fields when not named', () => {
    expect([input, tf, order, match, cloze].map(uiQuizKind)).toEqual(['input', 'truefalse', 'order', 'match', 'cloze']);
    expect(uiQuizKind({ question: 'x', options: ['a', 'b'], answer: 0 })).toBe('choice');
  });

  it('score typed, true/false, order, match and cloze answers – with parts', () => {
    expect(uiQuizPoints(input, [], ['docker container ls'])).toBe(1);
    expect(uiQuizPoints(tf, [1], [])).toBe(1);
    expect(uiQuizPoints(tf, [0], [])).toBe(0);
    expect(uiQuizPoints(order, [0, 1, 2], [])).toBe(1);
    expect(uiQuizPoints(order, [0, 2, 1], [])).toBeCloseTo(1 / 3);
    expect(uiQuizPoints(order, [], [])).toBe(0);
    expect(uiQuizPoints(match, [0, 1], [])).toBe(1);
    expect(uiQuizPoints(match, [1, -1], [])).toBe(0);
    expect(uiQuizPoints(match, [0, -1], [])).toBe(0.5);
    expect(uiCloze(cloze.text!).filter((p) => typeof p !== 'string')).toEqual([{ accept: ['docker build'] }, { accept: ['docker run', 'docker start'] }]);
    expect(uiQuizPoints(cloze, [], ['docker build', 'docker start'])).toBe(1);
    expect(uiQuizPoints(cloze, [], ['docker build', 'x'])).toBe(0.5);
    expect(uiQuizScore([input, cloze], [[], []], [['docker ps'], ['docker build', '']])).toMatchObject({ points: [1, 0.5], score: 1.5, right: [true, false] });
  });

  it('start an order question never already right, the same way each time', () => {
    for (const seed of ['a', 'b', 'c', 'd']) {
      const start = uiQuizOrderStart(order, seed);
      expect([...start].sort()).toEqual([0, 1, 2]);
      expect(start).not.toEqual([0, 1, 2]);
      expect(uiQuizOrderStart(order, seed)).toEqual(start);
    }
  });

  it('know when a question has an answer', () => {
    expect(uiQuizAnswered(input, [], ['  '])).toBe(false);
    expect(uiQuizAnswered(input, [], ['x'])).toBe(true);
    expect(uiQuizAnswered(match, [-1, -1], [])).toBe(false);
    expect(uiQuizAnswered(order, [], [])).toBe(true);
  });
});

describe('step mode', () => {
  const qs: UiQuizQuestion[] = [
    { question: 'a', answer: 'eins' },
    { question: 'b', answer: true },
    { question: 'c', answer: 'drei' },
  ];

  it('checks one at a time, then the result; wrong ones again keep the right ones', () => {
    let st = uiQuizState(undefined, 3);
    st = uiQuizSet(st, 0, { texts: ['eins'] });
    st = uiQuizCheckOne(qs, st, 0);
    expect(st.seen).toEqual([true, false, false]);
    // A checked question keeps its answer.
    expect(uiQuizSet(st, 0, { texts: ['x'] })).toBe(st);
    st = uiQuizNext(qs, st);
    expect(st.at).toBe(1);
    st = uiQuizCheckOne(qs, { ...st, answers: [[], [1], []] }, 1);
    st = uiQuizNext(qs, st);
    st = uiQuizCheckOne(qs, uiQuizSet(st, 2, { texts: ['drei'] }), 2);
    expect(st).toMatchObject({ checked: true, score: 2, total: 3 });
    expect(uiQuizNext(qs, st).at).toBe(3);
    const again = uiQuizRetry(qs, st, true);
    expect(again).toMatchObject({ checked: false, at: 1, seen: [true, false, true] });
    expect(again.texts[0]).toEqual(['eins']);
    expect(again.answers[1]).toEqual([]);
    expect(uiQuizRetry(qs, st, false)).toEqual(uiQuizState(undefined, 3));
  });

  it('"check all" marks every question as seen', () => {
    expect(uiQuizCheck(qs, uiQuizState(undefined, 3)).seen).toEqual([true, true, true]);
  });
});

describe('lenient reading of the questions models write', () => {
  const quiz = (questions: unknown[]) => parseUiSpec(JSON.stringify({ body: [{ type: 'quiz', var: 'q', mode: 'step', questions }] }));

  it('reads kinds by other names and fields', () => {
    const r = quiz([
      { type: 'text', q: 'Befehl?', correct: 'docker ps' },
      { type: 'true_false', question: 'Stimmt das?', answer: 'falsch' },
      { type: 'sort', question: 'Ordne', steps: ['a', 'b'] },
      { type: 'matching', question: 'Paare', pairs: [['Volume', 'Speicher'], { term: 'Port', definition: 'Netz' }] },
      { type: 'lückentext', text: 'Mit {{docker run}} starten.' },
      { question: 'Klassisch', options: ['a', 'b'], answer: 'a' },
    ]);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const qs = (r.spec.body[0] as { questions: UiQuizQuestion[] }).questions;
    expect(qs.map((q) => q.kind)).toEqual(['input', 'truefalse', 'order', 'match', 'cloze', 'choice']);
    expect(qs[0]).toMatchObject({ question: 'Befehl?', answer: 'docker ps' });
    expect(qs[3].pairs).toEqual([{ left: 'Volume', right: 'Speicher' }, { left: 'Port', right: 'Netz' }]);
    expect(qs[4]).toMatchObject({ question: '', text: 'Mit {{docker run}} starten.' });
    expect(uiQuizPoints(qs[1], [1], [])).toBe(1);
  });

  it('lifts flashcards a model put among the questions into their own block after the quiz (live test, Claude)', () => {
    const r = parseUiSpec(JSON.stringify({ body: [{ type: 'card', children: [{ type: 'quiz', var: 'q', questions: [{ type: 'truefalse', question: 'Stimmt?', answer: true }, { type: 'flashcard', cards: [{ front: 'Commit', back: 'Schnappschuss' }] }] }] }] }));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const kids = (r.spec.body[0] as { children: { type: string; questions?: unknown[]; cards?: unknown[] }[] }).children;
    expect(kids.map((k) => k.type)).toEqual(['quiz', 'flashcard']);
    expect(kids[0].questions).toHaveLength(1);
    expect(kids[1].cards).toEqual([{ front: 'Commit', back: 'Schnappschuss' }]);
  });

  it('names what is missing', () => {
    const r = quiz([{ type: 'match', question: 'Paare' }]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('pairs');
    expect(quiz([{ type: 'cloze', text: 'ohne Lücken' }]).ok).toBe(false);
  });
});
