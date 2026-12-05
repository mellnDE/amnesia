import { describe, expect, it } from 'vitest';
import { extractTasks, isTaskDone, locateTask, MAX_TASK_LINE, parseTaskLine, taskKind, toggledStatus } from '../src/tasks.js';

/* 2.19 (task overview): which lines are tasks, their status, due date and tags. */

describe('extractTasks', () => {
  it('finds tasks of every list kind, indented and in quotes, with the line in the whole note', () => {
    const note = [
      '---',
      'tags: [a]',
      'todo: "- [ ] im Frontmatter"',
      '---',
      '# Titel',
      '- [ ] Bindestrich',
      '* [x] Stern',
      '+ [X] Plus',
      '1. [ ] Nummer',
      '2) [/] Klammer',
      '    - [-] eingerückt',
      '\t- [>] Tab',
      '> - [ ] im Zitat',
      '> [!note] Callout',
      '> - [?] im Callout',
      '- [ ]',
      '- [ ]    ',
      '-[ ] kein Leerzeichen',
      '- [ ]kein Abstand',
      '- [xx] zwei Zeichen',
      'Text - [ ] mitten im Satz',
    ].join('\n');
    const tasks = extractTasks(note);
    expect(tasks.map((t) => [t.line, t.status, t.text])).toEqual([
      [5, ' ', 'Bindestrich'],
      [6, 'x', 'Stern'],
      [7, 'X', 'Plus'],
      [8, ' ', 'Nummer'],
      [9, '/', 'Klammer'],
      [10, '-', 'eingerückt'],
      [11, '>', 'Tab'],
      [12, ' ', 'im Zitat'],
      [14, '?', 'im Callout'],
    ]);
  });

  it('leaves out code blocks, comments and frontmatter', () => {
    const note = [
      '```md',
      '- [ ] im Code',
      '```',
      '~~~',
      '- [ ] auch Code',
      '~~~',
      '%%',
      '- [ ] im Kommentar',
      '%%',
      '<!--',
      '- [ ] im HTML-Kommentar',
      '-->',
      '- [ ] sichtbar %%versteckt%% weiter',
      '- [ ] echt',
    ].join('\n');
    expect(extractTasks(note).map((t) => [t.line, t.text])).toEqual([
      [12, 'sichtbar weiter'],
      [13, 'echt'],
    ]);
  });

  it('reads due dates of the Tasks plugin and Dataview, and tags', () => {
    expect(parseTaskLine('- [ ] Dachpappe 📅 2026-10-30 #bau #bau/dach')).toEqual({ status: ' ', text: 'Dachpappe #bau #bau/dach', due: '2026-10-30', tags: ['bau', 'bau/dach'] });
    expect(parseTaskLine('- [ ] A 📅2026-11-02')?.due).toBe('2026-11-02');
    expect(parseTaskLine('- [ ] A [due:: 2026-11-03] b')).toMatchObject({ text: 'A b', due: '2026-11-03' });
    expect(parseTaskLine('- [ ] A (due::2026-11-04)')).toMatchObject({ text: 'A', due: '2026-11-04' });
    expect(parseTaskLine('- [ ] A due:: 2026-11-05')).toMatchObject({ text: 'A', due: '2026-11-05' });
    // A date that does not exist is no due date and stays in the text; other Tasks plugin signs stay as well.
    expect(parseTaskLine('- [ ] A 📅 2026-02-30')).toMatchObject({ text: 'A 📅 2026-02-30', due: null });
    expect(parseTaskLine('- [ ] A ⏫ 🔁 every week ⏳ 2026-11-01 📅 2026-11-03 ✅ 2026-11-02')).toMatchObject({ text: 'A ⏫ 🔁 every week ⏳ 2026-11-01 ✅ 2026-11-02', due: '2026-11-03' });
    // No field ("overdue::"), block id and code are not part of the text or tags.
    expect(parseTaskLine('- [ ] A overdue:: 2026-11-05')?.due).toBeNull();
    expect(parseTaskLine('- [ ] Mit Block ^abc-1')?.text).toBe('Mit Block');
    expect(parseTaskLine('- [ ] `#kein` [x](#auch-kein) #ja')?.tags).toEqual(['ja']);
  });

  it('kinds and the status a click sets', () => {
    expect([' ', 'x', 'X', '-', '/', '>'].map(taskKind)).toEqual(['open', 'done', 'done', 'cancelled', 'progress', 'open']);
    expect([' ', 'x', '-', '/', '>'].map(isTaskDone)).toEqual([false, true, true, false, false]);
    expect([' ', '/', '>', 'x', 'X', '-'].map(toggledStatus)).toEqual(['x', 'x', 'x', ' ', ' ', ' ']);
  });

  it('H-1: white space runs cost linear time (no backtracking), lines over MAX_TASK_LINE are no task', () => {
    const run = ' \t'.repeat(4000); // 8 000 characters: within the limit, so every pattern sees it
    const lines = [
      '- [ ] x' + run + 'y', // block id, due dates, collapsing
      '- [ ] x' + run, // trailing white space
      ' '.repeat(8000) + '[x]', // indentation before no marker
      '- [ ] a %%c%%' + run, // comment in the line (masked line ends in white space)
      '- [ ] a' + run + '^' + run + 'due::' + run + '📅' + run + '[due::' + run,
      '- [ ] ' + '1'.repeat(8000),
    ];
    const note = Array.from({ length: 10 }, () => lines.join('\n')).join('\n');
    const t0 = performance.now();
    const tasks = extractTasks(note);
    const ms = performance.now() - t0;
    expect(tasks.filter((t) => t.text === 'x y')).toHaveLength(10);
    expect(tasks.filter((t) => t.text === 'x')).toHaveLength(10);
    // Before the fix: ~0.5 s per line of the first kind alone (11.7 s for 40 000 characters); generous for parallel load.
    expect(ms).toBeLessThan(1500);
    // A 100 KB line is no task at all (and costs nothing).
    const huge = '- [ ] x' + ' \t'.repeat(50_000) + 'y';
    const t1 = performance.now();
    expect(extractTasks(huge)).toEqual([]);
    expect(performance.now() - t1).toBeLessThan(500);
    expect(parseTaskLine('- [ ] ' + 'a'.repeat(MAX_TASK_LINE))).toBeNull();
    // Many unclosed comment openers within one line (an unclosed one in a note hides the rest, like in Obsidian).
    const t2 = performance.now();
    expect(parseTaskLine('- [ ] a ' + '<!--'.repeat(1000) + ' ' + '%%'.repeat(1000))?.text.startsWith('a <!--')).toBe(true);
    expect(performance.now() - t2).toBeLessThan(500);
  });

  it('an indented code block holds no task; a nested list item does', () => {
    expect(extractTasks('Absatz\n\n    - [ ] Code\n\tauch Code\n\nText').map((t) => t.text)).toEqual([]);
    expect(extractTasks('    - [ ] am Anfang Code').map((t) => t.text)).toEqual([]);
    expect(extractTasks('- Liste\n\n    - [ ] verschachtelt\n- [ ] weiter').map((t) => t.text)).toEqual(['verschachtelt', 'weiter']);
    expect(extractTasks('- [ ] a\n    - [ ] b\n        - [ ] c').map((t) => t.text)).toEqual(['a', 'b', 'c']);
    // A paragraph after a blank line ends the list: then 4 columns are code again.
    expect(extractTasks('- [ ] a\n\nAbsatz\n\n    - [ ] Code').map((t) => t.text)).toEqual(['a']);
  });

  it('is linear for long notes', () => {
    const note = Array.from({ length: 20_000 }, (_, i) => (i % 3 ? `Zeile ${i} [x] nichts` : `- [ ] Aufgabe ${i}`)).join('\n');
    const t0 = performance.now();
    expect(extractTasks(note)).toHaveLength(6667);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe('locateTask', () => {
  const text = 'a\n- [ ] Eins\n- [x] Zwei\n';
  it('finds the box on the named line', () => {
    expect(locateTask(text, { line: 1, text: 'Eins' })).toEqual({ offset: 5, status: ' ', line: 1 });
    expect(locateTask(text, { line: 2, text: 'Zwei' })).toEqual({ offset: 16, status: 'x', line: 2 });
  });
  it('at the same distance below first; never in code, frontmatter or comments', () => {
    expect(locateTask('new\n- [ ] call\nfoo\n- [ ] call', { line: 2, text: 'call' })?.line).toBe(3);
    expect(locateTask('```\n- [ ] call\n```\n%% - [ ] call %%\n- [ ] call', { line: 1, text: 'call' })?.line).toBe(4);
    expect(locateTask('---\nx: "- [ ] call"\n---\n- [ ] call', { line: 1, text: 'call' })).toEqual({ offset: 27, status: ' ', line: 3 });
  });
  it('follows the task when lines moved, and gives up when it is gone', () => {
    const moved = 'neu\nneu\n' + text;
    expect(locateTask(moved, { line: 1, text: 'Eins' })?.line).toBe(3);
    expect(locateTask(text, { line: 1, text: 'Drei' })).toBeNull();
  });
});
