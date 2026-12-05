import { describe, expect, it } from 'vitest';
import { headingOfLine, internalLink } from '../src/workspace/copy-link';
import { applyEdits, planTemplateInsert } from '../src/workspace/template-insert';
import { findMatch } from '../src/lib/search-jump';

/** 2.18.2 Welle 4 (W4-L): "Interner Link kopieren" with such names (Q-132), templates and frontmatter (Q-141). */

describe('Q-132: copying the internal link of a name a wikilink cannot carry', () => {
  const allPaths = ['Notiz.md', 'C# Grundlagen.md', 'Foto [1].png', 'Plan.md'];
  const o = { from: 'Notiz.md', allPaths, linkFormat: 'shortest' as const, useWikilinks: true };

  it('a Markdown link with an encoded target, also to a heading', () => {
    expect(internalLink('C# Grundlagen.md', o)).toBe('[C# Grundlagen](C%23%20Grundlagen.md)');
    expect(internalLink('C# Grundlagen.md', { ...o, heading: 'Teil A' })).toBe('[C# Grundlagen > Teil A](C%23%20Grundlagen.md#Teil%20A)');
    expect(internalLink('Foto [1].png', o)).toBe('![](Foto%20%5B1%5D.png)');
    // Other names keep wikilinks.
    expect(internalLink('Plan.md', { ...o, heading: 'Teil A' })).toBe('[[Plan#Teil A]]');
  });
});

describe('Q-141: insert template', () => {
  const insertAt = (note: string, tpl: string, at: number) => applyEdits(note, planTemplateInsert(note, tpl, { from: at, to: at }));

  it('empty frontmatter ---\\n---: the properties go into it, no second block', () => {
    expect(insertAt('---\n---\nText', '---\ntags: a\n---\nB', 12)).toBe('---\ntags: a\n---\nTextB');
  });

  it('a CRLF note keeps its line endings (frontmatter and text)', () => {
    const note = '---\r\ntags: b\r\n---\r\nText\r\n';
    expect(insertAt(note, '---\ntags: [a]\nneu: 1\n---\nZeile 1\nZeile 2\n', note.length)).toBe('---\r\ntags:\r\n  - b\r\n  - a\r\nneu: 1\r\n---\r\nText\r\nZeile 1\r\nZeile 2\r\n');
    expect(insertAt('Text\r\n', '---\ntags: a\n---\nB\n', 6)).toBe('---\r\ntags: a\r\n---\r\nText\r\nB\r\n');
    // An LF note with a CRLF template.
    expect(insertAt('Text\n', '---\r\ntags: a\r\n---\r\nB\r\n', 5)).toBe('---\ntags: a\n---\nText\nB\n');
  });
});

describe('Q-148 / S-68: "Link zur Überschrift kopieren" reads the heading without backtracking', () => {
  it('50 000 spaces stay fast; closing #s only after white space', () => {
    headingOfLine('# warm');
    const t0 = performance.now();
    expect(headingOfLine('# a' + ' '.repeat(50_000) + 'b')).toBe('a b');
    expect(performance.now() - t0).toBeLessThan(100);
    expect(headingOfLine('## Teil ##')).toBe('Teil');
    expect(headingOfLine('# C#')).toBe('C');
  });
});

describe('Q-141: empty frontmatter when jumping to a search hit', () => {
  it('the body starts after ---\n---, not after a later rule', () => {
    expect(findMatch('---\n---\nTitel\n---\nTitel', { term: 'Titel', before: '', after: '' })).toEqual({ from: 8, to: 13 });
  });
});
