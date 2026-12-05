import { describe, expect, it } from 'vitest';
import { resolveUserSettings, WIDGET_CONFIG_DEFAULTS, type CourseSummaryDTO } from '@vault/shared';
import { addableWidgetTypes, newWidget, pickCourse, WIDGET_LABELS } from '../src/screens/overview/widget-logic';

/** 2.32 Paket B: the start page widget "Kurs" (path or one course). */

const course = (vaultId: string, done: number, lessons = 10): CourseSummaryDTO => ({ vaultId, name: vaultId, topic: null, aliases: [], level: null, lessons, done, hasPath: false });

describe('course widget', () => {
  it('is a widget type with defaults, a label, medium size, offered only with courses', () => {
    expect(WIDGET_CONFIG_DEFAULTS.course).toEqual({ mode: 'path', courseId: '' });
    expect(WIDGET_LABELS.course).toBe('Kurs');
    expect(newWidget('course', []).size).toBe('medium');
    expect(addableWidgetTypes(false, true)).toContain('course');
    expect(addableWidgetTypes(false, false)).not.toContain('course');
  });
  it('survives storing: unknown modes fall back, the config is completed', () => {
    const s = resolveUserSettings({ home: { widgets: [{ id: 'k', type: 'course', enabled: true, size: 'small', config: { mode: 'course', courseId: 'v1' } }, { id: 'k2', type: 'course', enabled: true, size: 'large', config: {} }] } });
    expect(s.home.widgets.map((w) => w.config)).toEqual([{ mode: 'course', courseId: 'v1' }, { mode: 'path', courseId: '' }]);
  });
  it('picks the chosen course, else the begun one opened last, else any begun, else the first', () => {
    const cs = [course('a', 0), course('b', 3), course('c', 5), course('d', 10)];
    const vaults = [{ id: 'b', lastOpenedAt: '2026-11-20T10:00:00Z' }, { id: 'c', lastOpenedAt: '2026-11-25T10:00:00Z' }, { id: 'd', lastOpenedAt: '2026-11-26T10:00:00Z' }];
    expect(pickCourse(cs, vaults, 'a')?.vaultId).toBe('a');
    expect(pickCourse(cs, vaults, 'weg')).toBeNull();
    // d is finished: of the begun and unfinished ones, c was opened last.
    expect(pickCourse(cs, vaults, '')?.vaultId).toBe('c');
    expect(pickCourse([course('a', 0), course('d', 10)], vaults, '')?.vaultId).toBe('d');
    expect(pickCourse([course('a', 0), course('e', 0)], [], '')?.vaultId).toBe('a');
    expect(pickCourse([], [], '')).toBeNull();
  });
});
