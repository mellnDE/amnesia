import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, type AiScheduleTrigger } from '@vault/shared';
import { parseRoute, routeHref } from '../src/lib/router';
import { daysText, intervalText, isAllowed, leadText, runDuration, runTriggerText, splitInterval, toggleDay, toolKeyLabel, triggerText, whenText } from '../src/screens/ai/schedules/schedule-text';
import { cleanFolder, newTaskInput, runnerPatch, runnerValue, tomorrowAt, triggerOfKind, withRepeat } from '../src/screens/ai/schedules/schedule-logic';

/** 2.22: scheduled tasks in the web client – triggers in plain words, weekdays, times, tool keys, the route. */

afterEach(() => setLanguage('de'));

const time = (extra: Partial<Extract<AiScheduleTrigger, { kind: 'time' }>>): AiScheduleTrigger => ({ kind: 'time', repeat: 'daily', tz: 'Europe/Berlin', ...extra });

describe('trigger in words', () => {
  it('times: daily, weekdays, weekend, one day, some days, all days, once, intervals', () => {
    expect(triggerText(time({ time: '08:00' }))).toBe('täglich 8:00');
    expect(triggerText(time({ repeat: 'weekly', time: '08:00', days: [5, 1, 2, 3, 4] }))).toBe('werktags 8:00');
    expect(triggerText(time({ repeat: 'weekly', time: '10:30', days: [6, 7] }))).toBe('am Wochenende 10:30');
    expect(triggerText(time({ repeat: 'weekly', time: '17:00', days: [5] }))).toBe('freitags 17:00');
    expect(triggerText(time({ repeat: 'weekly', time: '07:05', days: [1, 3, 5] }))).toBe('Mo, Mi, Fr 7:05');
    expect(triggerText(time({ repeat: 'weekly', time: '08:00', days: [1, 2, 3, 4, 5, 6, 7] }))).toBe('täglich 8:00');
    expect(triggerText(time({ repeat: 'once', at: '2026-11-06T08:00' }))).toBe('einmalig am 6.11.2026, 8:00');
    expect(triggerText(time({ repeat: 'interval', everyMinutes: 120 }))).toBe('alle 2 Stunden');
    expect(triggerText(time({ repeat: 'interval', everyMinutes: 60 }))).toBe('stündlich');
    expect(triggerText(time({ repeat: 'interval', everyMinutes: 30 }))).toBe('alle 30 Minuten');
    expect(triggerText(time({ repeat: 'interval', everyMinutes: 90 }))).toBe('alle 90 Minuten');
  });

  it('note events: folder, vault, several events, tag', () => {
    const note = (extra: object): AiScheduleTrigger => ({ kind: 'note', vaultId: 'v1', folder: 'Inbox', tag: '', events: ['created'], quietMinutes: 2, ...extra });
    expect(triggerText(note({}))).toBe('wenn eine Notiz in /Inbox neu ist');
    expect(triggerText(note({ events: ['changed', 'created'] }))).toBe('wenn eine Notiz in /Inbox neu ist oder geändert wird');
    expect(triggerText(note({ events: ['created', 'changed', 'deleted'] }))).toBe('wenn eine Notiz in /Inbox neu ist, geändert wird oder gelöscht wird');
    expect(triggerText(note({ folder: '' }), (id) => (id === 'v1' ? 'Privat' : undefined))).toBe('wenn eine Notiz in „Privat“ neu ist');
    expect(triggerText(note({ folder: '', tag: 'beleg' }))).toBe('wenn eine Notiz neu ist · mit #beleg');
  });

  it('due tasks: lead time and time of day', () => {
    const due = (leadMinutes: number): AiScheduleTrigger => ({ kind: 'due', vaultId: 'v1', folder: '', leadMinutes, time: '07:30', tz: '' });
    expect(triggerText(due(1440))).toBe('wenn eine Aufgabe fällig wird · 1 Tag vorher, 7:30');
    expect(triggerText(due(0))).toBe('wenn eine Aufgabe fällig wird · am Fälligkeitstag, 7:30');
    expect(leadText(3 * 1440)).toBe('3 Tage vorher');
    expect(leadText(7 * 1440)).toBe('1 Woche vorher');
    expect(leadText(120)).toBe('2 Stunden vorher');
    expect(leadText(45)).toBe('45 Minuten vorher');
  });

  it('in English', () => {
    setLanguage('en');
    expect(triggerText(time({ repeat: 'weekly', time: '08:00', days: [1, 2, 3, 4, 5] }))).toBe('on weekdays 8:00 AM');
    expect(triggerText(time({ repeat: 'interval', everyMinutes: 180 }))).toBe('every 3 hours');
    expect(triggerText({ kind: 'note', vaultId: 'v', folder: 'Inbox', tag: '', events: ['created'], quietMinutes: 0 })).toBe('when a note in /Inbox is new');
  });
});

describe('weekdays and intervals', () => {
  it('toggles a day, keeps them sorted and at least one', () => {
    expect(toggleDay([1, 2, 3], 2)).toEqual([1, 3]);
    expect(toggleDay([3, 1], 7)).toEqual([1, 3, 7]);
    expect(toggleDay([4], 4)).toEqual([4]);
  });
  it('names the days', () => {
    expect(daysText([1, 2, 3, 4, 5])).toBe('werktags');
    expect(daysText([2])).toBe('dienstags');
    expect(daysText([7, 6])).toBe('am Wochenende');
    expect(daysText([1, 2, 3, 4, 5, 6, 7])).toBeNull();
  });
  it('splits minutes into hours when they are whole', () => {
    expect(splitInterval(120)).toEqual({ n: 2, unit: 'h' });
    expect(splitInterval(90)).toEqual({ n: 90, unit: 'min' });
    expect(splitInterval(30)).toEqual({ n: 30, unit: 'min' });
    expect(intervalText(1)).toBe('jede Minute');
  });
});

describe('points in time', () => {
  const now = new Date('2026-11-05T10:00:00Z'); // Thursday, 11:00 in Berlin
  const tz = 'Europe/Berlin';
  it('today, tomorrow, yesterday, this week, later', () => {
    expect(whenText('2026-11-05T15:00:00Z', now, { tz })).toBe('heute, 16:00');
    expect(whenText('2026-11-06T07:00:00Z', now, { tz })).toBe('morgen, 8:00');
    expect(whenText('2026-11-04T07:00:00Z', now, { tz, capital: true })).toBe('Gestern, 8:00');
    expect(whenText('2026-11-05T07:00:00Z', now, { tz, capital: true })).toBe('Heute, 8:00');
    expect(whenText('2026-11-08T07:00:00Z', now, { tz })).toMatch(/^So\.?, 8:00$/);
    expect(whenText('2026-11-20T07:00:00Z', now, { tz })).toMatch(/^Fr\.?, 20\.11\.?, 8:00$/);
  });
  it('a day boundary in the zone, not in UTC', () => {
    // 23:30 UTC on the 5th is already the 6th in Berlin.
    expect(whenText('2026-11-05T23:30:00Z', now, { tz })).toBe('morgen, 0:30');
  });
  it('tomorrow at a time, in the zone', () => {
    expect(tomorrowAt('08:00', tz, new Date('2026-11-05T23:30:00Z'))).toBe('2026-11-07T08:00');
  });
});

describe('runs', () => {
  it('what started a run', () => {
    expect(runTriggerText({ kind: 'manual' })).toBe('Von Hand („Jetzt ausführen“)');
    expect(runTriggerText({ kind: 'time' })).toBe('Zeitplan');
    expect(runTriggerText({ kind: 'note', path: 'Inbox/a.md', event: 'created' })).toBe('Notiz: Inbox/a.md');
    expect(runTriggerText({ kind: 'note', items: ['neu: a', 'neu: b'] })).toBe('2 Notizen geändert');
    expect(runTriggerText({ kind: 'due', task: 'Steuer', due: '2026-11-06' })).toBe('Fällig: Steuer');
  });
  it('how long it took', () => {
    expect(runDuration({ startedAt: '2026-11-05T08:00:00Z', finishedAt: '2026-11-05T08:00:41Z' })).toBe('41 s');
    expect(runDuration({ startedAt: '2026-11-05T08:00:00Z', finishedAt: '2026-11-05T08:02:10Z' })).toBe('2 Min.');
    expect(runDuration({ startedAt: '2026-11-05T08:00:00Z', finishedAt: null })).toBeNull();
  });
});

describe('tool keys', () => {
  const names = (id: string) => ({ v1: 'Privat', v2: 'Arbeit' })[id];
  it('in words, vaults by name', () => {
    expect(toolKeyLabel('vault:note_write')).toBe('Notiz schreiben');
    expect(toolKeyLabel('vault:note_write:v1', names)).toBe('Notizen schreiben in „Privat“');
    expect(toolKeyLabel('vault:note_transfer:v1>v2', names)).toBe('Notizen verschieben von „Privat“ nach „Arbeit“');
    expect(toolKeyLabel('vault:note_write:gone', names)).toBe('Notiz schreiben');
    expect(toolKeyLabel('code:run_code')).toBe('Code ausführen');
    expect(toolKeyLabel('mcp:abc:create_issue', names, 'GitHub')).toBe('GitHub · create_issue');
    expect(toolKeyLabel('mcp:abc:note_write', names, 'Fremd')).toBe('Fremd · note_write');
  });
  it('a key for all vaults covers one for a single vault', () => {
    expect(isAllowed(['vault:note_write'], 'vault:note_write:v1')).toBe(true);
    expect(isAllowed(['vault:note_write:v2'], 'vault:note_write:v1')).toBe(false);
    expect(isAllowed(['vault:note_write:v1'], 'vault:note_write:v1')).toBe(true);
  });
});

describe('editor logic', () => {
  it('changes the kind of trigger keeping time, vault and folder', () => {
    const t1 = triggerOfKind('due', time({ time: '07:15' }), 'v1', 'Europe/Berlin');
    expect(t1).toEqual({ kind: 'due', vaultId: 'v1', folder: '', leadMinutes: 0, time: '07:15', tz: 'Europe/Berlin' });
    const t2 = triggerOfKind('note', { ...t1, folder: 'Projekte' } as AiScheduleTrigger, 'v9', 'UTC');
    expect(t2).toMatchObject({ kind: 'note', vaultId: 'v1', folder: 'Projekte', events: ['created'] });
    expect(triggerOfKind('time', t2, 'v1', 'UTC')).toEqual({ kind: 'time', repeat: 'weekly', time: '08:00', days: [1, 2, 3, 4, 5], tz: 'UTC' });
  });
  it('another repetition fills in what it needs', () => {
    const daily = { kind: 'time', repeat: 'daily', time: '06:45', tz: 'UTC' } as const;
    expect(withRepeat(daily, 'interval')).toEqual({ kind: 'time', repeat: 'interval', everyMinutes: 120, tz: 'UTC' });
    expect(withRepeat(daily, 'weekly')).toEqual({ kind: 'time', repeat: 'weekly', time: '06:45', days: [1, 2, 3, 4, 5], tz: 'UTC' });
    expect(withRepeat(daily, 'once', new Date('2026-11-05T10:00:00Z'))).toEqual({ kind: 'time', repeat: 'once', at: '2026-11-06T06:45', tz: 'UTC' });
  });
  it('a new task picks the reading tools only', () => {
    const input = newTaskInput(
      {
        tools: [
          { key: 'mcp:a:get', source: 'mcp:a', sourceName: 'A', tool: 'get', description: '', kind: 'read' },
          { key: 'vault:note_write', source: 'vault', sourceName: 'Notizen', tool: 'note_write', description: '', kind: 'write' },
        ],
        always: [],
      },
      'Europe/Berlin',
    );
    expect(input.allowedTools).toEqual(['mcp:a:get']);
    expect(input.trigger).toEqual({ kind: 'time', repeat: 'weekly', time: '08:00', days: [1, 2, 3, 4, 5], tz: 'Europe/Berlin' });
  });
  it('model or preset in one select', () => {
    expect(runnerValue({ modelId: 'm1', presetId: null })).toBe('m:m1');
    expect(runnerValue({ modelId: 'm1', presetId: 'p1' })).toBe('p:p1');
    expect(runnerPatch('p:p1')).toEqual({ presetId: 'p1', modelId: null });
    expect(runnerPatch('')).toEqual({ presetId: null, modelId: null });
  });
  it('folders without slashes', () => {
    expect(cleanFolder(' /Inbox/ ')).toBe('Inbox');
    expect(cleanFolder('a\\b')).toBe('a/b');
  });
});

describe('route', () => {
  it('#/ai/aufgaben and #/ai/aufgaben/<id>', () => {
    expect(parseRoute('#/ai/aufgaben')).toEqual({ name: 'ai', chatId: null, tasks: true, taskId: null });
    expect(parseRoute('#/ai/aufgaben/abc')).toEqual({ name: 'ai', chatId: null, tasks: true, taskId: 'abc' });
    expect(routeHref({ name: 'ai', chatId: null, tasks: true })).toBe('#/ai/aufgaben');
    expect(routeHref({ name: 'ai', chatId: null, tasks: true, taskId: 'abc' })).toBe('#/ai/aufgaben/abc');
    // Other pages of Ask AI stay as they were.
    expect(parseRoute('#/ai/apps')).toMatchObject({ apps: true });
    expect(parseRoute('#/ai/xyz')).toEqual({ name: 'ai', chatId: 'xyz' });
  });
});
