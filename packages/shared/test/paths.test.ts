import { describe, expect, it } from 'vitest';
import { applyTextOps, normalizeVaultPath, noteTitle, textDiffOps, isIgnoredPath } from '../src/index.js';

describe('normalizeVaultPath', () => {
  it('normalizes separators and dots', () => {
    expect(normalizeVaultPath('/a//b/./c.md')).toBe('a/b/c.md');
    expect(normalizeVaultPath('a\\b.md')).toBe('a/b.md');
  });
  it('rejects traversal and invalid names', () => {
    expect(normalizeVaultPath('../etc/passwd')).toBeNull();
    expect(normalizeVaultPath('a/../../b')).toBeNull();
    expect(normalizeVaultPath('')).toBeNull();
    expect(normalizeVaultPath('a/b?.md')).toBeNull();
    expect(normalizeVaultPath('trailing. ')).toBeNull();
  });
  it('derives titles and ignores dot folders', () => {
    expect(noteTitle('Folder/My Note.md')).toBe('My Note');
    expect(isIgnoredPath('.obsidian/app.json')).toBe(true);
    expect(isIgnoredPath('a/.trash/x.md')).toBe(true);
    expect(isIgnoredPath('a/b.md')).toBe(false);
  });
});

describe('text diff', () => {
  function apply(from: string, to: string) {
    let s = from;
    applyTextOps(
      {
        insert: (i, t) => (s = s.slice(0, i) + t + s.slice(i)),
        delete: (i, l) => (s = s.slice(0, i) + s.slice(i + l)),
      },
      textDiffOps(from, to),
    );
    return s;
  }
  it('transforms one string into another', () => {
    const cases: [string, string][] = [
      ['', 'hello'],
      ['hello', ''],
      ['hello world', 'hello brave new world'],
      ['line1\nline2\nline3', 'line1\nline3\nline4'],
      ['äöü 😀 test', 'äü 😀😀 tests'],
    ];
    for (const [a, b] of cases) expect(apply(a, b)).toBe(b);
  });
  it('produces no ops for equal strings', () => {
    expect(textDiffOps('same', 'same')).toEqual([]);
  });
});
