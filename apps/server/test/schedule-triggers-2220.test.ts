import { describe, expect, it } from 'vitest';
import type { AiTimeTrigger } from '@vault/shared';
import { dueAt, inFolder, localTime, nextRun, noteEventFits, resolveTz, tagFits, timeTriggerError, zonedTime } from '../src/services/ai/schedule-triggers.js';

/** 2.22: times of scheduled tasks – zones, daylight saving, weekly, intervals, once in the past. */

const BER = 'Europe/Berlin';
const t = (s: string) => Date.parse(s);
const time = (x: Partial<AiTimeTrigger>): AiTimeTrigger => ({ kind: 'time', repeat: 'daily', tz: BER, ...x }) as AiTimeTrigger;

describe('zonedTime', () => {
  it('turns a wall clock time into the instant, winter and summer', () => {
    expect(new Date(zonedTime(2026, 1, 15, 8, 0, BER)).toISOString()).toBe('2026-01-15T07:00:00.000Z');
    expect(new Date(zonedTime(2026, 7, 15, 8, 0, BER)).toISOString()).toBe('2026-07-15T06:00:00.000Z');
    expect(new Date(zonedTime(2026, 7, 15, 8, 0, 'America/New_York')).toISOString()).toBe('2026-07-15T12:00:00.000Z');
    expect(new Date(zonedTime(2026, 7, 15, 8, 0, 'UTC')).toISOString()).toBe('2026-07-15T08:00:00.000Z');
  });

  it('a time skipped in March counts after the change (02:30 → 03:30); a time twice in October is the first', () => {
    expect(new Date(zonedTime(2026, 3, 29, 2, 30, BER)).toISOString()).toBe('2026-03-29T01:30:00.000Z');
    expect(localTime(zonedTime(2026, 3, 29, 2, 30, BER), BER)).toMatchObject({ h: 3, min: 30 });
    expect(new Date(zonedTime(2026, 10, 25, 2, 30, BER)).toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });
});

describe('nextRun', () => {
  it('daily keeps 08:00 local across the March change', () => {
    const before = nextRun(time({ time: '08:00' }), t('2026-03-28T08:00:00Z'), BER)!; // 09:00 local on the 28th: tomorrow
    expect(before.toISOString()).toBe('2026-03-29T06:00:00.000Z'); // 08:00 CEST
    expect(nextRun(time({ time: '08:00' }), t('2026-03-28T06:30:00Z'), BER)!.toISOString()).toBe('2026-03-28T07:00:00.000Z'); // 08:00 CET today
  });

  it('daily keeps 08:00 local across the October change', () => {
    expect(nextRun(time({ time: '08:00' }), t('2026-10-24T07:00:00Z'), BER)!.toISOString()).toBe('2026-10-25T07:00:00.000Z');
    expect(nextRun(time({ time: '08:00' }), t('2026-10-24T05:00:00Z'), BER)!.toISOString()).toBe('2026-10-24T06:00:00.000Z');
  });

  it('a daily time inside the skipped hour runs at 03:30 that day', () => {
    expect(nextRun(time({ time: '02:30' }), t('2026-03-28T12:00:00Z'), BER)!.toISOString()).toBe('2026-03-29T01:30:00.000Z');
  });

  it('weekly on the chosen weekdays (1 = Monday)', () => {
    // Thursday 2026-11-05, 12:00 Berlin; Monday and Wednesday at 07:30 → Monday the 9th.
    const from = t('2026-11-05T11:00:00Z');
    expect(nextRun(time({ repeat: 'weekly', time: '07:30', days: [1, 3] }), from, BER)!.toISOString()).toBe('2026-11-09T06:30:00.000Z');
    // Thursday itself, later the same day.
    expect(nextRun(time({ repeat: 'weekly', time: '18:00', days: [4] }), from, BER)!.toISOString()).toBe('2026-11-05T17:00:00.000Z');
    // Thursday, but the time is past: a week later.
    expect(nextRun(time({ repeat: 'weekly', time: '07:00', days: [4] }), from, BER)!.toISOString()).toBe('2026-11-12T06:00:00.000Z');
    expect(nextRun(time({ repeat: 'weekly', time: '07:00', days: [] }), from, BER)).toBeNull();
  });

  it('interval counts real minutes from now (on the minute)', () => {
    expect(nextRun(time({ repeat: 'interval', everyMinutes: 15 }), t('2026-11-05T10:00:30Z'), BER)!.toISOString()).toBe('2026-11-05T10:15:00.000Z');
    // Over the change: 60 real minutes, whatever the clock says.
    expect(nextRun(time({ repeat: 'interval', everyMinutes: 60 }), t('2026-10-25T00:30:00Z'), BER)!.toISOString()).toBe('2026-10-25T01:30:00.000Z');
  });

  it('once: the time in the zone; in the past nothing', () => {
    expect(nextRun(time({ repeat: 'once', at: '2026-12-24T18:00' }), t('2026-11-05T00:00:00Z'), BER)!.toISOString()).toBe('2026-12-24T17:00:00.000Z');
    expect(nextRun(time({ repeat: 'once', at: '2026-01-01T00:00' }), t('2026-11-05T00:00:00Z'), BER)).toBeNull();
    expect(nextRun(time({ repeat: 'once', at: 'kaputt' }), t('2026-11-05T00:00:00Z'), BER)).toBeNull();
  });

  it('says what a trigger lacks', () => {
    expect(timeTriggerError(time({ repeat: 'once' }))).toMatch(/Zeitpunkt/);
    expect(timeTriggerError(time({ repeat: 'daily' }))).toMatch(/Uhrzeit/);
    expect(timeTriggerError(time({ repeat: 'weekly', time: '08:00' }))).toMatch(/Wochentag/);
    expect(timeTriggerError(time({ repeat: 'interval' }))).toMatch(/Minuten/);
    expect(timeTriggerError(time({ time: '08:00', tz: 'Mars/Olympus' }))).toMatch(/Zeitzone/);
    expect(timeTriggerError(time({ time: '08:00' }))).toBeNull();
  });
});

describe('zones, due dates and note filters', () => {
  it('the zone: own, else the user’s, else the server’s', () => {
    expect(resolveTz('Asia/Tokyo', BER)).toBe('Asia/Tokyo');
    expect(resolveTz('', BER)).toBe(BER);
    expect(resolveTz('Mars/Olympus', 'auto')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('a due date without time counts from the trigger’s time, minus the lead', () => {
    expect(new Date(dueAt('2026-11-10', { time: '08:00', leadMinutes: 0 }, BER)!).toISOString()).toBe('2026-11-10T07:00:00.000Z');
    expect(new Date(dueAt('2026-11-10', { time: '08:00', leadMinutes: 24 * 60 }, BER)!).toISOString()).toBe('2026-11-09T07:00:00.000Z');
    expect(dueAt('10.11.2026', { time: '08:00', leadMinutes: 0 }, BER)).toBeNull();
  });

  it('folders, tags and kinds of note events', () => {
    expect(inFolder('Inbox/a.md', 'Inbox')).toBe(true);
    expect(inFolder('inbox/a.md', '/Inbox/')).toBe(true);
    expect(inFolder('Inboxen/a.md', 'Inbox')).toBe(false);
    expect(inFolder('a.md', '')).toBe(true);
    expect(tagFits(['projekt/garten', 'x'], '#Projekt')).toBe(true);
    expect(tagFits(['projekte'], 'projekt')).toBe(false);
    expect(tagFits([], '')).toBe(true);
    const trig = { kind: 'note', vaultId: 'v', folder: 'Inbox', tag: '', events: ['created'], quietMinutes: 2 } as const;
    expect(noteEventFits({ ...trig, events: ['created'] }, { vaultId: 'v', path: 'Inbox/a.md', kind: 'created' })).toBe(true);
    expect(noteEventFits({ ...trig, events: ['created'] }, { vaultId: 'v', path: 'Inbox/a.md', kind: 'changed' })).toBe(false);
    expect(noteEventFits({ ...trig, events: ['created'] }, { vaultId: 'w', path: 'Inbox/a.md', kind: 'created' })).toBe(false);
  });
});
