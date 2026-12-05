/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { TaskDTO, TaskListDTO } from '@vault/shared';
import { overlayPending, pendingKey, PENDING_MS, type PendingTask } from '../src/workspace/tasks-view';

/**
 * 2.19.1 B-3: a tick shows at once, but the index follows seconds later – a filter changed in between loaded the old
 * state (counts back, the ticked task missing). The tick is laid over every list until the server has it.
 */

const task = (o: Partial<TaskDTO>): TaskDTO => ({ path: 'Aufgaben.md', line: 0, status: ' ', text: 'x', due: null, tags: [], ...o });
const T1 = task({ line: 2, text: 'Offene Aufgabe eins' });
const T2 = task({ line: 4, text: 'Zweite offene Aufgabe', due: '2026-10-30' });
const DONE = task({ line: 3, status: 'x', text: 'Erledigte Aufgabe' });
const T3 = task({ line: 5, text: 'Ohne Datum' });
const list = (tasks: TaskDTO[], counts: { open: number; done: number }): TaskListDTO => ({ tasks, counts, total: tasks.length });
const NOW = 1_000_000;
const ticked = (t: TaskDTO, status = 'x'): Map<string, PendingTask> => new Map([[pendingKey(t), { task: t, status, until: NOW + PENDING_MS }]]);
const q = (status: 'open' | 'done' | 'all', sort: 'note' | 'due' = 'note', text = '') => ({ status, sort, q: text });

describe('B-3: ticks the index does not have yet', () => {
  it('"Erledigt" from the old index: the ticked task is there, counts as done (the reported case)', () => {
    const stale = list([DONE], { open: 3, done: 1 });
    const o = overlayPending(stale, ticked(T2), q('done'), NOW);
    expect(o.stale).toBe(true);
    expect(o.data.tasks.map((t) => [t.text, t.status])).toEqual([
      ['Erledigte Aufgabe', 'x'],
      ['Zweite offene Aufgabe', 'x'],
    ]);
    expect(o.data.counts).toEqual({ open: 2, done: 2 });
    expect(o.data.total).toBe(2);
    expect(o.settled).toEqual([]);
  });

  it('"Offen" from the old index: the ticked task is gone; "Alle": it shows ticked', () => {
    const open = overlayPending(list([T1, T2, T3], { open: 3, done: 1 }), ticked(T2), q('open'), NOW);
    expect(open.data.tasks.map((t) => t.text)).toEqual(['Offene Aufgabe eins', 'Ohne Datum']);
    expect(open.data.counts).toEqual({ open: 2, done: 2 });
    const all = overlayPending(list([T1, DONE, T2, T3], { open: 3, done: 1 }), ticked(T2), q('all'), NOW);
    expect(all.data.tasks.find((t) => t.line === 4)?.status).toBe('x');
    expect(all.data.counts).toEqual({ open: 2, done: 2 });
  });

  it('the server has it: nothing changed, the tick is settled (no further reloads)', () => {
    const fresh = list([DONE, { ...T2, status: 'x' }], { open: 2, done: 2 });
    const o = overlayPending(fresh, ticked(T2), q('done'), NOW);
    expect(o.stale).toBe(false);
    expect(o.data).toBe(fresh);
    expect(o.settled).toEqual([pendingKey(T2)]);
  });

  it('not in this filter and not expected there: nothing to do, kept for another filter', () => {
    const fresh = list([T1, T3], { open: 2, done: 2 });
    const o = overlayPending(fresh, ticked(T2), q('open'), NOW);
    expect(o).toEqual({ data: fresh, stale: false, settled: [] });
  });

  it('expired ticks are dropped; a search that does not match leaves the list alone', () => {
    const stale = list([DONE], { open: 3, done: 1 });
    expect(overlayPending(stale, ticked(T2), q('done'), NOW + PENDING_MS).settled).toEqual([pendingKey(T2)]);
    expect(overlayPending(stale, ticked(T2), q('done', 'note', 'Einkauf'), NOW).stale).toBe(false);
    expect(overlayPending(stale, ticked(T2), q('done', 'note', 'zweite'), NOW).stale).toBe(true);
  });

  it('inserted in the server order: by note (path, line) and by date (dated first)', () => {
    const other = task({ path: 'B.md', line: 0, status: 'x', text: 'B fertig' });
    const byNote = overlayPending(list([DONE, other], { open: 3, done: 2 }), ticked(T2), q('done'), NOW);
    expect(byNote.data.tasks.map((t) => t.text)).toEqual(['Erledigte Aufgabe', 'Zweite offene Aufgabe', 'B fertig']);
    const byDue = overlayPending(list([DONE, other], { open: 3, done: 2 }), ticked(T2), q('done', 'due'), NOW);
    expect(byDue.data.tasks.map((t) => t.text)).toEqual(['Zweite offene Aufgabe', 'Erledigte Aufgabe', 'B fertig']);
  });

  it('unticked again: the old "done" list loses it, "open" gets it back', () => {
    const doneTask = { ...T2, status: 'x' };
    const p = ticked(doneTask, ' ');
    const done = overlayPending(list([DONE, doneTask], { open: 2, done: 2 }), p, q('done'), NOW);
    expect(done.data.tasks.map((t) => t.text)).toEqual(['Erledigte Aufgabe']);
    expect(done.data.counts).toEqual({ open: 3, done: 1 });
    const open = overlayPending(list([T1, T3], { open: 2, done: 2 }), p, q('open'), NOW);
    expect(open.data.tasks.map((t) => t.text)).toEqual(['Offene Aufgabe eins', 'Zweite offene Aufgabe', 'Ohne Datum']);
  });

  it('a list cut at its limit: a tick past its end is not guessed into it', () => {
    const cut: TaskListDTO = { tasks: [DONE], counts: { open: 3, done: 5 }, total: 5 };
    const late = task({ path: 'Z.md', line: 9, text: 'spät' });
    expect(overlayPending(cut, ticked(late), q('done'), NOW).stale).toBe(false);
  });

  it('the view lays the ticks over every answer and asks once more while the index lags (no endless reloads)', () => {
    const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace/TasksView.tsx'), 'utf8');
    expect(src).toContain('overlayPending(r, pending.current');
    expect(src).toMatch(/if \(o\.stale\) again\.current = setTimeout/);
  });
});
