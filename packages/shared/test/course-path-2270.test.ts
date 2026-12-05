import { describe, expect, it } from 'vitest';
import { courseBlockKey, courseBlockPassed, courseFor, courseTopicSame, parseCoursePath, resolveCoursePath, type CourseSummaryDTO } from '../src/index.js';

/** 2.27: the learning path of a course – read leniently, matched with the reader's courses – and the course's block keys. */

const course = (name: string, lessons: number, done: number, extra: Partial<CourseSummaryDTO> = {}): CourseSummaryDTO => ({ vaultId: name, name, topic: null, aliases: [], level: null, lessons, done, hasPath: false, ...extra });

describe('parseCoursePath', () => {
  it('reads strings, other names and English levels', () => {
    const r = parseCoursePath({ level: 'Intermediate', before: ['Linux'], after: [{ title: 'Kubernetes', requires: ['Netzwerk'] }] });
    expect(r).toEqual({ ok: true, path: { level: 'fortgeschritten', prerequisites: [{ title: 'Linux' }], next: [{ title: 'Kubernetes', needs: ['Netzwerk'] }] } });
  });

  it('names what is wrong', () => {
    const r = parseCoursePath({ next: [{ title: '' }] });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('next.0.title');
    expect(parseCoursePath('Docker').ok).toBe(false);
    expect(parseCoursePath({ prerequisites: Array.from({ length: 11 }, (_, i) => `T${i}`) }).ok).toBe(false);
  });
});

describe('matching topics', () => {
  it('ignores case, umlauts and filler words; a word more is another topic', () => {
    expect(courseTopicSame('Linux-Grundlagen', 'linux')).toBe(true);
    expect(courseTopicSame('Einführung in Docker', 'Docker Kurs')).toBe(true);
    expect(courseTopicSame('Netzwerk-Basics', 'Netzwerk Grundlagen')).toBe(true);
    // A word more is another topic.
    expect(courseTopicSame('Netzwerk-Sicherheit', 'Netzwerk Grundlagen')).toBe(false);
    expect(courseTopicSame('Größen', 'groessen')).toBe(true);
    expect(courseTopicSame('Kurs', 'Grundlagen')).toBe(false);
    expect(courseTopicSame('C#', 'C')).toBe(false);
  });

  it('finds the course by name, topic or alias – not the course itself', () => {
    const list = [course('Linux-Grundlagen', 4, 4), course('Mein Netz', 3, 1, { aliases: ['Netzwerk-Basics'] }), course('Docker', 5, 0)];
    expect(courseFor('Linux', list)?.name).toBe('Linux-Grundlagen');
    expect(courseFor('Netzwerk-Basics', list)?.name).toBe('Mein Netz');
    expect(courseFor('Docker', list, 'Docker')).toBeNull();
  });
});

describe('resolveCoursePath', () => {
  const list = [course('Linux-Grundlagen', 4, 4), course('Netzwerk', 3, 1), course('Docker Grundlagen', 8, 0)];
  const path = {
    topic: 'Docker',
    prerequisites: [{ title: 'Linux' }, { title: 'Netzwerk' }, { title: 'Git' }],
    next: [{ title: 'Compose' }, { title: 'Kubernetes', needs: ['Linux', 'Netzwerk', 'Docker'] }],
  };

  it('gives each topic its course and status', () => {
    const r = resolveCoursePath(path, { vaultId: 'Docker Grundlagen', name: 'Docker Grundlagen', done: false }, list);
    expect(r.prerequisites.map((p) => [p.title, p.status])).toEqual([['Linux', 'done'], ['Netzwerk', 'started'], ['Git', 'missing']]);
  });

  it('a next topic lists this course first, then its further needs (this course named again is left out)', () => {
    const r = resolveCoursePath(path, { vaultId: 'Docker Grundlagen', name: 'Docker Grundlagen', done: false }, list);
    expect(r.next[0].needs).toEqual([{ title: 'Docker Grundlagen', course: null, met: false, self: true }]);
    expect(r.next[1].needs.map((n) => [n.title, n.met])).toEqual([['Docker Grundlagen', false], ['Linux', true], ['Netzwerk', false]]);
    expect(r.next[1].met).toBe(1);
    const done = resolveCoursePath(path, { vaultId: 'Docker Grundlagen', name: 'Docker Grundlagen', done: true }, list);
    expect(done.next[1].met).toBe(2);
    expect(done.next[0].met).toBe(1);
  });
});

describe('course blocks', () => {
  const quiz = '{"title":"Q","body":[{"type":"quiz","var":"q","questions":[{"question":"?","options":["a","b"],"answer":"a"}]}]}';

  it('keys a block by its content without the state', () => {
    const k = courseBlockKey('ui', quiz);
    expect(k).toMatch(/^h[0-9a-z]+$/);
    expect(courseBlockKey('ui', quiz.replace('"title":"Q"', '"state":{"q":{"checked":true}},"title":"Q"'))).toBe(k);
    expect(courseBlockKey('ui', quiz.replace('"?"', '"Neu?"'))).not.toBe(k);
    expect(courseBlockKey('app', '<html></html>')).not.toBe(courseBlockKey('ui', '<html></html>'));
  });

  it('a checked quiz with its pass mark, or a mini app score, counts as passed', () => {
    expect(courseBlockPassed({ q: { checked: true, score: 3, total: 5 } })).toBe(true);
    expect(courseBlockPassed({ q: { checked: true, score: 2, total: 5 } })).toBe(false);
    expect(courseBlockPassed({ q: { checked: true, score: 2, total: 5, pass: 0.4 } })).toBe(true);
    expect(courseBlockPassed({ q: { checked: false, score: 5, total: 5 } })).toBe(false);
    expect(courseBlockPassed({ k: { score: 5, total: 5 } })).toBe(false);
    expect(courseBlockPassed({ app: { score: 7, total: 10 } })).toBe(true);
    expect(courseBlockPassed({ app: { score: 1, total: 0 } })).toBe(false);
    expect(courseBlockPassed(null)).toBe(false);
  });
});
