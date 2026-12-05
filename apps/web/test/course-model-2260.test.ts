import { describe, expect, it } from 'vitest';
import { chapterDone, courseDone, courseOutline, lessonPlace, nextLesson, withReaderState, type CourseChapter } from '../src/screens/course/course-model';

/** 2.26 (T5): the outline of a course from the vault's tree, where to continue, and the reader's state in a block. */

const tree = [
  { path: '00 Überblick.md', type: 'file' as const },
  { path: '10 Abschluss', type: 'folder' as const },
  { path: '10 Abschluss/01 Abschlusstest.md', type: 'file' as const },
  { path: '2 Routing', type: 'folder' as const },
  { path: '2 Routing/01 Grundlagen.md', type: 'file' as const },
  { path: '01 IP-Adressen', type: 'folder' as const },
  { path: '01 IP-Adressen/02 Subnetze.md', type: 'file' as const },
  { path: '01 IP-Adressen/01 IPv4.md', type: 'file' as const },
  { path: '01 IP-Adressen/03 Quiz.md', type: 'file' as const },
  { path: '01 IP-Adressen/bild.png', type: 'file' as const },
  { path: '01 IP-Adressen/Vertiefung', type: 'folder' as const },
  { path: '01 IP-Adressen/Vertiefung/IPv6.md', type: 'file' as const },
  { path: 'Leer', type: 'folder' as const },
  { path: '_Vorlagen/Lektion.md', type: 'file' as const },
  { path: '.vault/x.md', type: 'file' as const },
];

describe('course outline', () => {
  it('chapters and lessons by number (2 before 10), names without numbers, no pictures, hidden or empty folders', () => {
    const o = courseOutline(tree);
    expect(o.lessons.map((l) => l.path)).toEqual(['00 Überblick.md', '01 IP-Adressen/01 IPv4.md', '01 IP-Adressen/02 Subnetze.md', '01 IP-Adressen/03 Quiz.md', '01 IP-Adressen/Vertiefung/IPv6.md', '2 Routing/01 Grundlagen.md', '10 Abschluss/01 Abschlusstest.md']);
    expect(o.nodes.map((n) => n.name)).toEqual(['Überblick', 'IP-Adressen', 'Routing', 'Abschluss']);
    expect(o.lessons.filter((l) => l.quiz).map((l) => l.name)).toEqual(['Quiz', 'Abschlusstest']);
  });

  it('a custom order of a folder wins', () => {
    const o = courseOutline(tree, { '01 IP-Adressen': ['03 Quiz.md', '01 IPv4.md'] });
    expect(o.lessons.slice(1, 4).map((l) => l.name)).toEqual(['Quiz', 'IPv4', 'Subnetze']);
  });

  it('where a lesson is, where to continue, chapters done', () => {
    const o = courseOutline(tree);
    expect(lessonPlace(o, '01 IP-Adressen/02 Subnetze.md')).toMatchObject({ index: 2, count: 3 });
    expect(lessonPlace(o, '01 IP-Adressen/02 Subnetze.md')!.chapters.map((c) => c.name)).toEqual(['IP-Adressen']);
    expect(lessonPlace(o, '01 IP-Adressen/Vertiefung/IPv6.md')!.chapters.map((c) => c.name)).toEqual(['IP-Adressen', 'Vertiefung']);
    const done = courseDone(o, [
      { path: '00 Überblick.md', doneAt: 'x', state: {}, updatedAt: '' },
      { path: '01 IP-Adressen/01 IPv4.md', doneAt: 'x', state: {}, updatedAt: '' },
      { path: 'Gelöscht.md', doneAt: 'x', state: {}, updatedAt: '' },
      { path: '2 Routing/01 Grundlagen.md', doneAt: null, state: {}, updatedAt: '' },
    ]);
    expect([...done]).toEqual(['00 Überblick.md', '01 IP-Adressen/01 IPv4.md']);
    expect(nextLesson(o, done)?.name).toBe('Subnetze');
    expect(chapterDone(o.nodes[1] as CourseChapter, done)).toBe(false);
    expect(chapterDone(o.nodes[2] as CourseChapter, new Set(['2 Routing/01 Grundlagen.md']))).toBe(true);
    expect(nextLesson(o, new Set(o.lessons.map((l) => l.path)))?.name).toBe('Überblick');
  });
});

describe('the reader’s state in a view block', () => {
  it('replaces the author’s state, or removes it; anything else stays', () => {
    const src = '{"title":"Quiz","state":{"q":{"answers":[0]}},"body":[{"type":"quiz"}]}';
    expect(JSON.parse(withReaderState(src, { q: { answers: [2] } }))).toEqual({ title: 'Quiz', body: [{ type: 'quiz' }], state: { q: { answers: [2] } } });
    expect(JSON.parse(withReaderState(src, undefined))).toEqual({ title: 'Quiz', body: [{ type: 'quiz' }] });
    expect(withReaderState('kein json', { a: 1 })).toBe('kein json');
  });
});
