import { beforeEach, describe, expect, it } from 'vitest';
import { aiAppOrderSchema, aiAppPatchSchema, setLanguage, sortAiApps, type AiAppCategoryDTO, type AiAppDTO } from '@vault/shared';
import { appSections, categoryCounts, dropOrder, filterApps, keyMove, kindLabel, sortApps } from '../src/screens/ai/apps/apps-logic';
import { versionLabel } from '../src/screens/ai/ui/EditBar';

/** 2.23 (Paket E): "Meine Apps" – sort orders, filters, sections, where a dragged app lands, Alt+↑/↓, versions. */

const app = (p: Partial<AiAppDTO>): AiAppDTO => ({
  id: 'a',
  title: 'App',
  kind: 'ui',
  source: '{}',
  state: null,
  origin: null,
  chatTitle: null,
  pinned: false,
  sort: null,
  categoryId: null,
  versions: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  ...p,
});
const cats: AiAppCategoryDTO[] = [
  { id: 'L', name: 'Lernen', sort: 0 },
  { id: 'F', name: 'Finanzen', sort: 1 },
];
const ids = (list: { id: string }[]) => list.map((a) => a.id);

// Own order: L1 L2 | F1 | n1 (no category); n0 is new (unsorted) and so first.
const all = [
  app({ id: 'L1', title: 'Vokabeln', categoryId: 'L', sort: 0, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z' }),
  app({ id: 'L2', title: 'Quiz', categoryId: 'L', sort: 1, kind: 'app', createdAt: '2026-10-05T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z' }),
  app({ id: 'F1', title: 'Sparplan', categoryId: 'F', sort: 2, createdAt: '2026-10-03T00:00:00Z', updatedAt: '2026-11-04T00:00:00Z' }),
  app({ id: 'n1', title: 'Ärger-Zähler', sort: 3, createdAt: '2026-10-02T00:00:00Z', updatedAt: '2026-11-03T00:00:00Z' }),
  app({ id: 'n0', title: 'Neu', sort: null, createdAt: '2026-10-09T00:00:00Z', updatedAt: '2026-10-09T00:00:00Z' }),
];

beforeEach(() => setLanguage('de'));

describe('sorting', () => {
  it('own order: pinned first, then new (unsorted) ones, then by sort', () => {
    expect(ids(sortAiApps(all))).toEqual(['n0', 'L1', 'L2', 'F1', 'n1']);
    const pinned = all.map((a) => (a.id === 'n1' ? { ...a, pinned: true } : a));
    expect(ids(sortApps(pinned, 'custom'))).toEqual(['n1', 'n0', 'L1', 'L2', 'F1']);
  });

  it('by last change, name and creation – pinning does not count there', () => {
    expect(ids(sortApps(all, 'updated'))).toEqual(['F1', 'n1', 'L1', 'L2', 'n0']);
    expect(ids(sortApps(all, 'created'))).toEqual(['n0', 'L2', 'F1', 'n1', 'L1']);
    // Umlauts sort like their base letter.
    expect(ids(sortApps(all, 'name'))).toEqual(['n1', 'n0', 'L2', 'F1', 'L1']);
    const pinned = all.map((a) => (a.id === 'L1' ? { ...a, pinned: true } : a));
    expect(ids(sortApps(pinned, 'name'))).toEqual(['n1', 'n0', 'L2', 'F1', 'L1']);
    expect(ids(sortApps(pinned, 'updated'))).toEqual(['F1', 'n1', 'L1', 'L2', 'n0']);
    expect(ids(sortApps(pinned, 'created'))).toEqual(['n0', 'L2', 'F1', 'n1', 'L1']);
    // In the own order a pinned app leads its own section.
    const own = sortApps(pinned.map((a) => (a.id === 'L2' ? { ...a, pinned: true } : a)), 'custom');
    expect(appSections(own, cats).map((s) => ids(s.apps))).toEqual([['L1', 'L2'], ['F1'], ['n0', 'n1']]);
    const f1 = sortApps(all.map((a) => (a.id === 'n1' ? { ...a, pinned: true } : a)), 'custom');
    expect(appSections(f1, cats).map((s) => ids(s.apps))).toEqual([['L1', 'L2'], ['F1'], ['n1', 'n0']]);
  });
});

describe('filters', () => {
  it('by kind, category and search together', () => {
    expect(ids(filterApps(all, '', { kind: 'app' }))).toEqual(['L2']);
    expect(ids(filterApps(all, '', { category: 'L' }))).toEqual(['L1', 'L2']);
    expect(ids(filterApps(all, '', { category: 'none' }))).toEqual(['n0', 'n1']);
    expect(ids(filterApps(all, 'karte', { category: 'L' }))).toEqual(['L1']);
    expect(ids(filterApps(all, 'arger'))).toEqual(['n1']);
  });

  it('counts the chips; apps of a deleted category count as without', () => {
    const counts = categoryCounts([...all, app({ id: 'x', categoryId: 'weg' })], cats);
    expect(counts).toEqual({ all: 6, none: 3, L: 2, F: 1 });
  });

  it('calls views "Karte" everywhere', () => {
    expect(kindLabel('ui')).toBe('Karte');
    expect(kindLabel('app')).toBe('Mini-App');
    setLanguage('en');
    expect(kindLabel('ui')).toBe('Card');
  });
});

describe('sections and dragging', () => {
  const ordered = sortAiApps(all);
  const sections = appSections(ordered, cats);

  it('makes sections in the order of the categories, "Ohne Kategorie" last, only with apps', () => {
    expect(sections.map((s) => s.category?.id ?? null)).toEqual(['L', 'F', null]);
    expect(sections.map((s) => ids(s.apps))).toEqual([['L1', 'L2'], ['F1'], ['n0', 'n1']]);
    expect(appSections(ordered.filter((a) => a.categoryId !== 'F'), cats).map((s) => s.category?.id ?? null)).toEqual(['L', null]);
  });

  it('keeps empty categories as sections without search or filter; "Ohne Kategorie" only with apps', () => {
    const noF = ordered.filter((a) => a.categoryId !== 'F');
    expect(appSections(noF, cats, true).map((s) => [s.category?.id ?? null, s.apps.length])).toEqual([['L', 2], ['F', 0], [null, 2]]);
    const onlyL = ordered.filter((a) => a.categoryId === 'L');
    expect(appSections(onlyL, cats, true).map((s) => s.category?.id ?? null)).toEqual(['L', 'F']);
    expect(appSections([], cats, true).map((s) => s.category?.id ?? null)).toEqual(['L', 'F']);
  });

  it('Alt+↑/↓ moves into an empty neighbouring section', () => {
    // F1 without a category: "Finanzen" is empty.
    const order = sortAiApps(all.map((a) => (a.id === 'F1' ? { ...a, categoryId: null } : a)));
    const secs = appSections(order, cats, true);
    expect(secs.map((s) => s.category?.id ?? null)).toEqual(['L', 'F', null]);
    // Down from the last of "Lernen" into the empty "Finanzen".
    expect(keyMove(order, secs, 'L2', 1)).toEqual({ ids: ['n0', 'L1', 'L2', 'F1', 'n1'], categoryId: 'F' });
    // Up from the first of "Ohne Kategorie" into the empty "Finanzen".
    expect(keyMove(order, secs, 'n0', -1)).toEqual({ ids: ['n0', 'L1', 'L2', 'F1', 'n1'], categoryId: 'F' });
  });

  it('drops before or after another app, taking its category', () => {
    expect(dropOrder(ordered, 'n1', { id: 'L1', after: false })).toEqual({ ids: ['n0', 'n1', 'L1', 'L2', 'F1'], categoryId: 'L' });
    expect(dropOrder(ordered, 'L1', { id: 'L2', after: true })).toEqual({ ids: ['n0', 'L2', 'L1', 'F1', 'n1'], categoryId: 'L' });
    expect(dropOrder(ordered, 'L2', { id: 'F1', after: true })).toEqual({ ids: ['n0', 'L1', 'F1', 'L2', 'n1'], categoryId: 'F' });
  });

  it('drops onto a chip or section: behind the last app of that category (or at the end)', () => {
    expect(dropOrder(ordered, 'n1', { categoryId: 'L' })).toEqual({ ids: ['n0', 'L1', 'L2', 'n1', 'F1'], categoryId: 'L' });
    expect(dropOrder(ordered, 'L1', { categoryId: null })).toEqual({ ids: ['n0', 'L2', 'F1', 'n1', 'L1'], categoryId: null });
    // Into an empty category: same place in the order, only the category changes.
    expect(dropOrder(ordered, 'L1', { categoryId: 'leer' })).toEqual({ ids: ['n0', 'L1', 'L2', 'F1', 'n1'], categoryId: 'leer' });
  });

  it('changes nothing for a drop in place or on itself', () => {
    expect(dropOrder(ordered, 'L1', { id: 'L1', after: false })).toBeNull();
    expect(dropOrder(ordered, 'L1', { id: 'L2', after: false })).toBeNull();
    expect(dropOrder(ordered, 'F1', { categoryId: 'F' })).toBeNull();
    expect(dropOrder(ordered, 'nope', { categoryId: 'F' })).toBeNull();
  });

  it('Alt+↑/↓ moves within the section and over its edge into the next one', () => {
    expect(keyMove(ordered, sections, 'L2', -1)).toEqual({ ids: ['n0', 'L2', 'L1', 'F1', 'n1'], categoryId: 'L' });
    // Down from the last of "Lernen": first of "Finanzen".
    expect(keyMove(ordered, sections, 'L2', 1)).toEqual({ ids: ['n0', 'L1', 'L2', 'F1', 'n1'], categoryId: 'F' });
    // Up from the first of "Finanzen": last of "Lernen".
    expect(keyMove(ordered, sections, 'F1', -1)).toEqual({ ids: ['n0', 'L1', 'L2', 'F1', 'n1'], categoryId: 'L' });
    expect(keyMove(ordered, sections, 'L1', -1)).toBeNull();
    expect(keyMove(ordered, sections, 'n1', 1)).toBeNull();
  });
});

describe('input and versions', () => {
  it('checks the order and the category of a patch', () => {
    expect(aiAppOrderSchema.safeParse({ ids: ['a'], move: { id: 'a', categoryId: null } }).success).toBe(true);
    expect(aiAppOrderSchema.safeParse({ ids: [''] }).success).toBe(false);
    expect(aiAppPatchSchema.safeParse({ categoryId: null }).success).toBe(true);
  });

  it('labels versions as "Version x von y"', () => {
    expect(versionLabel(0, 3)).toBe('Version 1 von 3');
    setLanguage('en');
    expect(versionLabel(2, 3)).toBe('Version 3 of 3');
  });
});
