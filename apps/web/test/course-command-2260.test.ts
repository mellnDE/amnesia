import { describe, expect, it } from 'vitest';
import { courseQuestion, parseCourseCommand } from '../src/screens/ai/course-command';

/** 2.26 (T5): `/kurs <Thema>` in the chat input. */
describe('/kurs', () => {
  it('reads the topic; anything else is no command', () => {
    expect(parseCourseCommand('/kurs Grundlagen Netzwerke')).toBe('Grundlagen Netzwerke');
    expect(parseCourseCommand('/kurs')).toBe('');
    expect(parseCourseCommand('/Kurs  Python\nfür Anfänger ')).toBe('Python\nfür Anfänger');
    expect(parseCourseCommand('/kursiv')).toBeNull();
    expect(parseCourseCommand('Bitte /kurs')).toBeNull();
    expect(courseQuestion('Subnetze')).toMatch(/„Subnetze“.*course_create/);
  });
});
