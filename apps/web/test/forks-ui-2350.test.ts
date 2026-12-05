import { describe, expect, it } from 'vitest';
import type { AiChatForks } from '@vault/shared';
import { comparePaths, forkBarChips, forkBarRows, forkTree } from '../src/screens/ai/fork-bar';

/** 2.35 (P1b, preview A2): the bar shows the line of a fork of a fork, the original its direct forks, the tree all. */

const NOW = new Date('2026-11-30T12:00:00Z');
const me = { id: 'u1', name: 'Alex' };
const ada = { id: 'u2', name: 'Ada Lovelace' };
const f = (id: string | null, path: string, extra: Partial<AiChatForks['forks'][number]> = {}) => ({
  id,
  title: id ? `Reiseplan · Fork ${path}` : undefined,
  owner: me,
  createdAt: '2026-11-20T09:00:00Z',
  current: false,
  mine: true,
  whole: true,
  copied: 4,
  path,
  ...extra,
});
const data = (current: string | null): AiChatForks => ({
  original: { id: 'root', title: 'Reiseplan', owner: me, createdAt: '2026-11-12T09:00:00Z', current: current === null, mine: true },
  forks: [f('f1', '1'), f(null, '2', { owner: ada, mine: false }), f('f3', '3'), f('f11', '1.1'), f('f12', '1.2'), f('f10', '10')].map((x) => ({ ...x, current: current !== null && x.id === current })),
});

describe('fork lines in the bar (2.35)', () => {
  it('sorts paths as numbers', () => {
    expect(['10', '1.2', '2', '1', '1.10', '1.9'].sort(comparePaths)).toEqual(['1', '1.2', '1.9', '1.10', '2', '10']);
  });

  it('a fork of a fork shows its line: original › fork 1 › this fork', () => {
    const chips = forkBarChips({ id: 'f12', forkOf: { chatId: 'f1', messageId: null, atMessageId: null, whole: true, copied: 4, createdAt: '2026-11-20T09:00:00Z', title: 'x' }, forkCount: 0 }, data('f12'), NOW);
    expect(chips.map((c) => [c.kind, c.path ?? '', !!c.sep])).toEqual([
      ['original', '', false],
      ['mine', '1', true],
      ['current', '1.2', true],
    ]);
    expect(chips[0].open).toBe('root');
  });

  it('the original shows its direct forks, the deeper ones only in the tree', () => {
    const { rows, line } = forkBarRows(data(null).forks);
    expect(line).toBe(false);
    expect(rows.map((r) => r.path)).toEqual(['1', '2', '3', '10']);
  });

  it('without paths (an older server) every fork is a chip as before', () => {
    const plain = data(null).forks.map(({ path: _p, ...rest }) => rest);
    expect(forkBarRows(plain).rows).toHaveLength(6);
  });

  it('the tree: original first, forks in path order with depth; someone else’s fork without title and not clickable', () => {
    const tree = forkTree(data('f12'), NOW);
    expect(tree.map((n) => [n.path ?? '-', n.depth])).toEqual([
      ['-', 0],
      ['1', 1],
      ['1.1', 2],
      ['1.2', 2],
      ['2', 1],
      ['3', 1],
      ['10', 1],
    ]);
    expect(tree[0]).toMatchObject({ open: 'root', current: false });
    expect(tree[3]).toMatchObject({ open: null, current: true });
    const other = tree.find((n) => n.path === '2')!;
    expect(other.open).toBeNull();
    expect(other.text).toContain('Ada Lovelace');
    expect(other.text).not.toContain('Reiseplan');
  });
});
