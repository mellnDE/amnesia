import { describe, expect, it, vi } from 'vitest';
import { clearEmbedCache, embedCacheLimits, embedNoteReader, forgetLockedEmbeds, type EmbedSource } from '../src/workspace/embed-cache';

/** A vault with files (text and stamp) and read locks. */
function vault(files: Record<string, string>) {
  const stamps: Record<string, number> = Object.fromEntries(Object.keys(files).map((p) => [p, 1]));
  const locks = new Set<string>();
  const src: EmbedSource = {
    readText: vi.fn(async (p: string) => {
      if (locks.has(p)) throw new Error('locked');
      return files[p];
    }),
    stamp: (p) => (p in stamps ? String(stamps[p]) : null),
    locked: (p) => locks.has(p),
  };
  return {
    src,
    write(p: string, text: string) {
      files[p] = text;
      stamps[p]++;
    },
    locks,
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('Q-13: embedded notes in the reading view', () => {
  it('loads once, then re-renders (onLoad) with the text', async () => {
    const v = vault({ 'Ziel.md': 'Eins' });
    const onLoad = vi.fn();
    const read = embedNoteReader({}, v.src, onLoad);
    expect(read('Ziel.md')).toBeNull();
    await flush();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(read('Ziel.md')).toBe('Eins');
    expect(v.src.readText).toHaveBeenCalledTimes(1);
  });

  it('keeps one cache per workspace: the same path in another vault is another note', async () => {
    const a = vault({ 'Ziel.md': 'aus Vault 1' });
    const b = vault({ 'Ziel.md': 'aus Vault 2' });
    const readA = embedNoteReader({}, a.src, () => {});
    readA('Ziel.md');
    await flush();
    const readB = embedNoteReader({}, b.src, () => {});
    readB('Ziel.md');
    await flush();
    expect(readA('Ziel.md')).toBe('aus Vault 1');
    expect(readB('Ziel.md')).toBe('aus Vault 2');
  });

  it('shows changes of the embedded note (new stamp), keeping the old text while loading', async () => {
    const v = vault({ 'Ziel.md': 'alt' });
    const owner = {};
    const read = embedNoteReader(owner, v.src, () => {});
    read('Ziel.md');
    await flush();
    v.write('Ziel.md', 'neu');
    expect(read('Ziel.md')).toBe('alt');
    await flush();
    expect(read('Ziel.md')).toBe('neu');
  });

  it('never shows a read-locked note, also not from the cache after locking again', async () => {
    const v = vault({ 'Geheim.md': 'geheim' });
    const read = embedNoteReader({}, v.src, () => {});
    read('Geheim.md');
    await flush();
    expect(read('Geheim.md')).toBe('geheim');
    v.locks.add('Geheim.md');
    expect(read('Geheim.md')).toBeNull();
    v.locks.delete('Geheim.md');
    // Unlocked again: read anew.
    expect(read('Geheim.md')).toBeNull();
    await flush();
    expect(read('Geheim.md')).toBe('geheim');
  });

  it('forgets everything with the workspace (sign-out)', async () => {
    const v = vault({ 'Ziel.md': 'Text' });
    const owner = {};
    embedNoteReader(owner, v.src, () => {})('Ziel.md');
    await flush();
    clearEmbedCache(owner);
    expect(embedNoteReader(owner, v.src, () => {})('Ziel.md')).toBeNull();
  });
});

describe('2.19: embedded notes in the live preview too', () => {
  it('every reader that asked while the text was loading re-renders once it is there (reading view and editor)', async () => {
    const v = vault({ 'Ziel.md': 'Eins' });
    const owner = {};
    const reading = vi.fn();
    const editor = vi.fn();
    expect(embedNoteReader(owner, v.src, reading)('Ziel.md')).toBeNull();
    expect(embedNoteReader(owner, v.src, editor)('Ziel.md')).toBeNull();
    await flush();
    expect(reading).toHaveBeenCalledTimes(1);
    expect(editor).toHaveBeenCalledTimes(1);
    expect(v.src.readText).toHaveBeenCalledTimes(1);
    // Loaded: a later read neither loads nor re-renders again.
    expect(embedNoteReader(owner, v.src, editor)('Ziel.md')).toBe('Eins');
    await flush();
    expect(editor).toHaveBeenCalledTimes(1);
  });
});

describe('2.19 (M1, K2): what concerns the embeds', () => {
  it('stale() is true once after a note the reader read changed or was locked – never for other notes', async () => {
    const v = vault({ 'Ziel.md': 'Eins', 'Anderes.md': 'x' });
    const read = embedNoteReader({}, v.src, () => {});
    read('Ziel.md');
    await flush();
    expect(read.stale()).toBe(false);
    v.write('Anderes.md', 'y');
    expect(read.stale()).toBe(false);
    v.write('Ziel.md', 'Zwei');
    expect(read.stale()).toBe(true);
    expect(read.stale()).toBe(false);
    v.locks.add('Ziel.md');
    expect(read.stale()).toBe(true);
    expect(read.stale()).toBe(false);
  });

  it('forgetLockedEmbeds drops the clear text of notes locked again', async () => {
    const v = vault({ 'Geheim.md': 'geheim', 'Offen.md': 'offen' });
    const owner = {};
    const read = embedNoteReader(owner, v.src, () => {});
    read('Geheim.md');
    read('Offen.md');
    await flush();
    v.locks.add('Geheim.md');
    forgetLockedEmbeds(owner, (p) => v.locks.has(p));
    v.locks.delete('Geheim.md');
    // Unlocked again: nothing cached any more – read anew from the server.
    expect(read('Geheim.md')).toBeNull();
    expect(read('Offen.md')).toBe('offen');
  });
});

describe('2.19: the cache is bounded (LRU)', () => {
  it('drops the least recently read notes beyond the bounds, never one still loading; a reader keeps showing its text and the note loads anew', async () => {
    const before = { ...embedCacheLimits };
    embedCacheLimits.entries = 3;
    embedCacheLimits.chars = 1_000;
    try {
      const files: Record<string, string> = {};
      for (let i = 0; i < 6; i++) files[`N${i}.md`] = `Text ${i}`;
      const v = vault(files);
      const owner = {};
      const onLoad = vi.fn();
      const read = embedNoteReader(owner, v.src, onLoad);
      for (let i = 0; i < 3; i++) read(`N${i}.md`);
      await flush();
      // The re-render after loading shows the texts.
      for (let i = 1; i < 3; i++) expect(read(`N${i}.md`)).toBe(`Text ${i}`);
      // N0 read again: the most recent one.
      expect(read('N0.md')).toBe('Text 0');
      read('N3.md');
      read('N4.md');
      await flush();
      expect(v.src.readText).toHaveBeenCalledTimes(5);
      // N1 and N2 went (least recently read); another reader of the workspace has to load them anew.
      const other = embedNoteReader(owner, v.src, () => {});
      expect(other('N0.md')).toBe('Text 0');
      expect(other('N1.md')).toBeNull();
      await flush();
      expect(other('N1.md')).toBe('Text 1');
      expect(v.src.readText).toHaveBeenCalledTimes(6);
      // The reader that showed N2 still shows it while it loads again (no embed turns into a link).
      expect(read('N2.md')).toBe('Text 2');
      await flush();
      expect(v.src.readText).toHaveBeenCalledTimes(7);
      // Characters count too: one big note pushes out the others.
      v.write('N5.md', 'x'.repeat(900));
      files['N5.md'] = 'x'.repeat(900);
      read('N5.md');
      await flush();
      const third = embedNoteReader(owner, v.src, () => {});
      expect(third('N5.md')).toBe('x'.repeat(900));
      expect(third('N0.md')).toBeNull();
    } finally {
      Object.assign(embedCacheLimits, before);
    }
  });

  it('a note still loading is never dropped (its readers get their text)', async () => {
    const before = { ...embedCacheLimits };
    embedCacheLimits.entries = 1;
    try {
      let release!: () => void;
      const slow = new Promise<void>((r) => (release = r));
      const v = vault({ 'Langsam.md': 'L', 'A.md': 'a', 'B.md': 'b' });
      const plain = v.src.readText;
      v.src.readText = vi.fn(async (p: string) => (p === 'Langsam.md' ? (await slow, 'L') : plain(p)));
      const onLoad = vi.fn();
      const read = embedNoteReader({}, v.src, onLoad);
      read('Langsam.md');
      read('A.md');
      read('B.md');
      await flush();
      release();
      await flush();
      expect(read('Langsam.md')).toBe('L');
    } finally {
      Object.assign(embedCacheLimits, before);
    }
  });
});

describe('2.19: what a reader keeps showing is bounded too', () => {
  it('by characters: older texts go, the one just shown stays; a note bigger than the bound is not reloaded again and again', async () => {
    const before = { ...embedCacheLimits };
    embedCacheLimits.chars = 100;
    try {
      const v = vault({ 'A.md': 'a'.repeat(60), 'B.md': 'b'.repeat(60), 'C.md': 'c'.repeat(200) });
      const read = embedNoteReader({}, v.src, () => {});
      read('A.md');
      await flush();
      expect(read('A.md')).toBe('a'.repeat(60));
      read('B.md');
      await flush();
      expect(read('B.md')).toBe('b'.repeat(60));
      // A left the cache (120 > 100) and the reader's copies too: it loads anew instead of staying in memory.
      expect(read('A.md')).toBeNull();
      // A note bigger than the bound stays once loaded (dropped at once, every render would load it again).
      read('C.md');
      await flush();
      const calls = (v.src.readText as any).mock.calls.length;
      expect(read('C.md')).toBe('c'.repeat(200));
      expect(read('C.md')).toBe('c'.repeat(200));
      expect((v.src.readText as any).mock.calls.length).toBe(calls);
    } finally {
      Object.assign(embedCacheLimits, before);
    }
  });
});
