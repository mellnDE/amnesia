import { describe, expect, it } from 'vitest';
import type { NoteAliasDTO, NoteOutlineDTO } from '@vault/shared';
import { createLinkMeta } from '../src/workspace/link-meta';

/** 2.19 U-L (Q-37): aliases and outlines for the [[ suggestions are cached – the suggestions ask on every key. */

function setup() {
  const calls = { aliases: 0, outline: [] as string[] };
  let aliasList: NoteAliasDTO[] = [{ path: 'A.md', alias: 'Eins' }];
  let fail = false;
  let clock = 0;
  const meta = createLinkMeta(
    {
      aliases: async () => {
        calls.aliases++;
        if (fail) throw new Error('offline');
        return aliasList;
      },
      outline: async (_v, path) => {
        calls.outline.push(path);
        if (fail) throw new Error('offline');
        return { path, headings: [{ level: 1, text: path, line: 0 }], blocks: [] } satisfies NoteOutlineDTO;
      },
    },
    { aliasTtl: 1000, now: () => clock },
  );
  return {
    meta,
    calls,
    setAliases: (l: NoteAliasDTO[]) => (aliasList = l),
    setFail: (f: boolean) => (fail = f),
    tick: (ms: number) => (clock += ms),
  };
}

describe('aliases cache', () => {
  it('loads once, answers from the cache, refreshes in the background when old', async () => {
    const s = setup();
    expect(await s.meta.aliases('v')).toEqual([{ path: 'A.md', alias: 'Eins' }]);
    expect(s.meta.aliases('v')).toEqual([{ path: 'A.md', alias: 'Eins' }]);
    expect(s.calls.aliases).toBe(1);
    s.setAliases([{ path: 'B.md', alias: 'Zwei' }]);
    s.tick(1000);
    // Old: the old list at once, a new one is loaded meanwhile.
    expect(s.meta.aliases('v')).toEqual([{ path: 'A.md', alias: 'Eins' }]);
    expect(s.meta.aliases('v')).toEqual([{ path: 'A.md', alias: 'Eins' }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(s.calls.aliases).toBe(2);
    expect(s.meta.aliases('v')).toEqual([{ path: 'B.md', alias: 'Zwei' }]);
  });

  it('per vault; a failed load keeps the old list (or none) and asks again', async () => {
    const s = setup();
    s.setFail(true);
    expect(await s.meta.aliases('v')).toEqual([]);
    s.setFail(false);
    expect(await s.meta.aliases('v')).toEqual([{ path: 'A.md', alias: 'Eins' }]);
    expect(await s.meta.aliases('w')).toEqual([{ path: 'A.md', alias: 'Eins' }]);
    expect(s.calls.aliases).toBe(3);
  });
});

describe('outline cache', () => {
  it('per note version: the same stamp asks once, a new stamp or forget() asks again', async () => {
    const s = setup();
    await s.meta.outline('v', 'N.md', '1|10');
    await s.meta.outline('v', 'N.md', '1|10');
    await s.meta.outline('v', 'M.md', '1|10');
    expect(s.calls.outline).toEqual(['N.md', 'M.md']);
    await s.meta.outline('v', 'N.md', '2|12');
    expect(s.calls.outline).toEqual(['N.md', 'M.md', 'N.md']);
    s.meta.forget('v', 'N.md');
    await s.meta.outline('v', 'N.md', '2|12');
    expect(s.calls.outline).toHaveLength(4);
  });

  it('a failed request is not kept', async () => {
    const s = setup();
    s.setFail(true);
    await expect(s.meta.outline('v', 'N.md', 'x')).rejects.toThrow('offline');
    await Promise.resolve();
    s.setFail(false);
    expect((await s.meta.outline('v', 'N.md', 'x')).headings).toHaveLength(1);
    expect(s.calls.outline).toEqual(['N.md', 'N.md']);
  });

  it('holds at most 200 notes', async () => {
    const s = setup();
    for (let i = 0; i < 201; i++) await s.meta.outline('v', `${i}.md`, 's');
    await s.meta.outline('v', '200.md', 's');
    expect(s.calls.outline).toHaveLength(201);
    await s.meta.outline('v', '0.md', 's');
    expect(s.calls.outline).toHaveLength(202);
  });
});
