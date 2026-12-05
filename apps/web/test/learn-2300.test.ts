import { describe, expect, it } from 'vitest';
import type { CourseTargetDTO, CourseTrackStep, VaultUniverse } from '@vault/shared';
import { legacyRedirect, parseRoute, routeHref, screenOf, transitionKind } from '../src/lib/router';
import { withoutCourses } from '../src/components/vault-galaxy';

/**
 * 2.30 (B, C): the area "Lernen" – its addresses (old ones lead into their tab, the tabs are one screen), the vault
 * graph without courses, and what the end of a course offers as the next step of the track.
 */

describe('routes of "Lernen"', () => {
  it('#/learn, its tabs and the track page; legacy #/lernen*, #/kurse, #/ueben and #/lernpfad/:id stay valid', () => {
    expect(parseRoute('#/learn')).toEqual({ name: 'learn' });
    expect(parseRoute('#/lernen')).toEqual({ name: 'learn' });
    expect(parseRoute('#/learn/track')).toEqual({ name: 'learn', view: 'track' });
    expect(parseRoute('#/learn/pfad')).toEqual({ name: 'learn', view: 'track' });
    expect(parseRoute('#/lernen/pfad')).toEqual({ name: 'learn', view: 'track' });
    expect(parseRoute('#/lernen/track')).toEqual({ name: 'learn', view: 'track' });
    expect(parseRoute('#/learn/map')).toEqual({ name: 'courses' });
    expect(parseRoute('#/learn/karte')).toEqual({ name: 'courses' });
    expect(parseRoute('#/lernen/karte')).toEqual({ name: 'courses' });
    expect(parseRoute('#/lernen/map')).toEqual({ name: 'courses' });
    expect(parseRoute('#/learn/practice')).toEqual({ name: 'practice' });
    expect(parseRoute('#/learn/ueben')).toEqual({ name: 'practice' });
    expect(parseRoute('#/lernen/ueben')).toEqual({ name: 'practice' });
    expect(parseRoute('#/lernen/practice')).toEqual({ name: 'practice' });
    expect(parseRoute('#/kurse')).toEqual({ name: 'courses' });
    expect(parseRoute('#/ueben')).toEqual({ name: 'practice' });
    expect(parseRoute('#/lernen/karte?x=1')).toEqual({ name: 'courses' });
    expect(parseRoute('#/LERNEN/UEBEN')).toEqual({ name: 'practice' });
    expect(parseRoute('#/learn/map/?x=1')).toEqual({ name: 'courses' });
    expect(parseRoute('#/lernpfad/v1')).toEqual({ name: 'course', vaultId: 'v1', path: null, view: 'path' });
    expect(routeHref({ name: 'learn' })).toBe('#/learn');
    expect(routeHref({ name: 'learn', view: 'track' })).toBe('#/learn/track');
    for (const h of ['#/learn', '#/learn/track', '#/learn/map', '#/learn/practice']) expect(routeHref(parseRoute(h))).toBe(h);
  });

  it('canonical #/learn* routes and legacy redirects from #/lernen*, #/kurse, #/ueben', () => {
    expect(routeHref({ name: 'courses' })).toBe('#/learn/map');
    expect(routeHref({ name: 'practice' })).toBe('#/learn/practice');
    expect(legacyRedirect('#/lernen')).toBe('#/learn');
    expect(legacyRedirect('#/lernen/karte')).toBe('#/learn/map');
    expect(legacyRedirect('#/lernen/ueben')).toBe('#/learn/practice');
    expect(legacyRedirect('#/lernen/pfad')).toBe('#/learn/track');
    expect(legacyRedirect('#/lernen/map')).toBe('#/learn/map');
    expect(legacyRedirect('#/lernen/practice')).toBe('#/learn/practice');
    expect(legacyRedirect('#/lernen/track')).toBe('#/learn/track');
    expect(legacyRedirect('#/learn/karte')).toBe('#/learn/map');
    expect(legacyRedirect('#/learn/ueben')).toBe('#/learn/practice');
    expect(legacyRedirect('#/learn/pfad')).toBe('#/learn/track');
    expect(legacyRedirect('#/kurse')).toBe('#/learn/map');
    expect(legacyRedirect('#/ueben')).toBe('#/learn/practice');
    expect(legacyRedirect('#/Lernen?x=1')).toBe('#/learn?x=1');
    expect(legacyRedirect('#/lernen/karte/?tab=1')).toBe('#/learn/map?tab=1');
    for (const h of ['#/learn', '#/learn/map', '#/learn/practice', '#/learn/track', '#/', '#/kurs/v1', '#/kurse/x', '#/lernen/other']) expect(legacyRedirect(h)).toBeNull();
  });

  it('the tabs are one screen; to and from the start page only a cross-fade', () => {
    expect(screenOf({ name: 'courses' })).toBe('learn');
    expect(screenOf({ name: 'practice' })).toBe('learn');
    expect(screenOf({ name: 'learn' })).toBe('learn');
    expect(transitionKind({ name: 'home' }, { name: 'learn' })).toBe('sibling');
    expect(transitionKind({ name: 'courses' }, { name: 'home' })).toBe('sibling');
    expect(transitionKind({ name: 'learn' }, { name: 'course', vaultId: 'v', path: null })).toBe('screen');
  });
});

describe('vault graph without courses', () => {
  const u: VaultUniverse = {
    serverName: 'S',
    vaults: [
      { id: 'n', name: 'Notizen', icon: null, entries: [], truncated: false },
      { id: 'k', name: 'Kurs', icon: null, course: true, entries: [{ path: 'L.md', type: 'file' }], truncated: false },
    ],
    links: [
      { fromVault: 'n', fromPath: 'a.md', toVault: 'k', toPath: 'L.md' },
      { fromVault: 'k', fromPath: 'L.md', toVault: 'n', toPath: null },
      { fromVault: 'n', fromPath: 'a.md', toVault: 'n', toPath: 'b.md' },
    ],
  };
  it('leaves out courses and every link touching them; nothing to do without courses', () => {
    const r = withoutCourses(u);
    expect(r.vaults.map((v) => v.id)).toEqual(['n']);
    expect(r.links).toEqual([{ fromVault: 'n', fromPath: 'a.md', toVault: 'n', toPath: 'b.md' }]);
    const plain = { ...u, vaults: [u.vaults[0]] };
    expect(withoutCourses(plain)).toBe(plain);
  });
});

describe('course target helpers', async () => {
  const { currentStep } = await import('../src/screens/course/course-target');
  const step = (key: string, status: CourseTrackStep['status'], extra: Partial<CourseTrackStep> = {}): CourseTrackStep => ({
    key,
    kind: status === 'missing' ? 'missing' : 'course',
    status,
    skipped: false,
    vaultId: status === 'missing' ? null : key.slice(2),
    title: key,
    lessons: 2,
    done: status === 'done' ? 2 : 0,
    ...extra,
  });
  const track: CourseTargetDTO = {
    target: { key: 'v:d', vaultId: 'd', title: 'D' },
    steps: [step('v:a', 'done'), step('t:b', 'missing', { skipped: true }), step('v:c', 'open'), step('v:d', 'open')],
    current: 2,
    passed: 2,
    finished: false,
    createdAt: 'x',
  };
  it('the current step (skipped and done ones passed over)', () => {
    expect(currentStep(track)?.key).toBe('v:c');
    expect(currentStep({ ...track, current: 4, finished: true })).toBeNull();
    expect(currentStep(null)).toBeNull();
  });
});
