import { describe, expect, it } from 'vitest';
import { blockIdInsertion, extractSection, findOutlineBlock, findSubpathLine, newBlockId, noteOutline, OUTLINE_MAX_BLOCKS } from '../src/index';

/** 2.19 U-L: headings and blocks of a note for `[[Note#` / `[[Note#^` suggestions (Q-37). */

const NOTE = [
  '---',
  'title: x',
  '# kein Titel',
  '---',
  '# Eins',
  '',
  'Erster Absatz',
  'zweite Zeile ^abs1',
  '',
  '## Zwei',
  '- Punkt a',
  '  weiter a',
  '- [ ] Aufgabe b ^task-b',
  '  - Kind c',
  '',
  '> Zitat',
  '> mehr',
  '',
  '^zitat',
  '',
  '| a | b |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  '```js',
  '# kein Titel',
  'x ^nein',
  '```',
  '',
  '$$',
  'a^2',
  '$$',
  '',
  'Setext',
  '======',
  '',
  '%% Kommentar',
  'mit Text %%',
  '',
  '***',
  '',
  'Letzter',
].join('\n');

describe('noteOutline', () => {
  const o = noteOutline(NOTE);

  it('lists headings like findSubpathLine sees them (ATX and setext, not in frontmatter or code)', () => {
    expect(o.headings).toEqual([
      { level: 1, text: 'Eins', line: 4 },
      { level: 2, text: 'Zwei', line: 9 },
      { level: 1, text: 'Setext', line: 33 },
    ]);
    for (const h of o.headings) expect(findSubpathLine(NOTE, h.text)).toBe(h.line);
  });

  it('lists blocks with kind, lines, text and id', () => {
    expect(o.blocks.map((b) => [b.kind, b.line, b.end, b.text, b.id])).toEqual([
      ['paragraph', 6, 7, 'Erster Absatz zweite Zeile', 'abs1'],
      ['list', 10, 11, 'Punkt a weiter a', undefined],
      ['list', 12, 12, 'Aufgabe b', 'task-b'],
      ['list', 13, 13, 'Kind c', undefined],
      ['quote', 15, 16, 'Zitat mehr', 'zitat'],
      ['table', 20, 22, '| a | b |', undefined],
      ['code', 24, 27, '# kein Titel x ^nein', undefined],
      ['math', 29, 31, 'a^2', undefined],
      ['paragraph', 41, 41, 'Letzter', undefined],
    ]);
  });

  it('every listed id is found by findSubpathLine / extractSection', () => {
    for (const b of o.blocks.filter((x) => x.id)) {
      expect(findSubpathLine(NOTE, '^' + b.id)).not.toBeNull();
      expect(extractSection(NOTE, '^' + b.id)).toBeTruthy();
    }
  });

  it('CRLF: same lines, no "\\r" in the texts', () => {
    const crlf = noteOutline(NOTE.replace(/\n/g, '\r\n'));
    expect(crlf).toEqual(o);
  });

  it('caps blocks without id, keeps the ones with id', () => {
    const many = Array.from({ length: OUTLINE_MAX_BLOCKS + 10 }, (_, i) => `p${i}`).join('\n\n') + '\n\nend ^last';
    const out = noteOutline(many);
    expect(out.blocks.filter((b) => !b.id)).toHaveLength(OUTLINE_MAX_BLOCKS);
    expect(out.blocks.at(-1)?.id).toBe('last');
  });

  it('a callout shows its type', () => {
    expect(noteOutline('> [!note] Titel\n> Text').blocks[0].text).toBe('note: Titel Text');
  });
});

describe('blockIdInsertion', () => {
  const apply = (src: string, e: { at: number; insert: string }) => src.slice(0, e.at) + e.insert + src.slice(e.at);
  const o = noteOutline(NOTE);
  const by = (text: string) => o.blocks.find((b) => b.text === text)!;

  it('paragraphs and list items carry it at their end (like Obsidian)', () => {
    const out = apply(NOTE, blockIdInsertion(NOTE, by('Punkt a weiter a'), 'abc123'));
    expect(out.split('\n')[11]).toBe('  weiter a ^abc123');
    expect(noteOutline(out).blocks.find((b) => b.id === 'abc123')).toMatchObject({ kind: 'list', line: 10, end: 11 });
    expect(findSubpathLine(out, '^abc123')).toBe(11);
  });

  it('trailing spaces are replaced, not kept before the id', () => {
    const src = 'Text   \n\nmehr';
    const b = noteOutline(src).blocks[0];
    expect(apply(src, blockIdInsertion(src, b, 'x1'))).toBe('Text ^x1   \n\nmehr');
  });

  it('tables, quotes, code and math get a line of their own after a blank line', () => {
    const out = apply(NOTE, blockIdInsertion(NOTE, by('| a | b |'), 'tab1'));
    expect(out.split('\n').slice(20, 26)).toEqual(['| a | b |', '|---|---|', '| 1 | 2 |', '', '^tab1', '']);
    expect(noteOutline(out).blocks.find((b) => b.kind === 'table')?.id).toBe('tab1');
    expect(findSubpathLine(out, '^tab1')).toBe(24);
  });

  it('a block followed directly by text gets a blank line after the id too', () => {
    const src = '> q\nlazy?\n';
    const b = { kind: 'quote' as const, end: 0 };
    expect(apply(src, blockIdInsertion(src, b, 'q1'))).toBe('> q\n\n^q1\n\nlazy?\n');
  });

  it('keeps CRLF line endings', () => {
    const src = '| a |\r\n|---|\r\n| 1 |\r\n';
    const b = noteOutline(src).blocks[0];
    expect(apply(src, blockIdInsertion(src, b, 't'))).toBe('| a |\r\n|---|\r\n| 1 |\r\n\r\n^t\r\n');
  });

  it('the last line of the note', () => {
    const b = by('Letzter');
    expect(apply(NOTE, blockIdInsertion(NOTE, b, 'end')).endsWith('Letzter ^end')).toBe(true);
  });
});

describe('findOutlineBlock / newBlockId', () => {
  it('finds by line and text, else by a unique text', () => {
    const o = noteOutline('a\n\nb\n\nb');
    expect(findOutlineBlock(o, { line: 2, text: 'b' })?.line).toBe(2);
    expect(findOutlineBlock(o, { line: 0, text: 'a' })?.line).toBe(0);
    // Moved down by two lines: still found by its (unique) text.
    expect(findOutlineBlock(o, { line: 5, text: 'a' })?.line).toBe(0);
    // Ambiguous and moved: not guessed.
    expect(findOutlineBlock(o, { line: 9, text: 'b' })).toBeNull();
  });

  it('six lowercase letters and digits, never one in use', () => {
    let n = 0;
    const seq = [0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const id = newBlockId(['AAAAAA'], () => seq[n++ % seq.length]);
    expect(id).toBe('ssssss');
    expect(newBlockId([])).toMatch(/^[a-z0-9]{6}$/);
  });
});

describe('no block id into code (review U-L)', () => {
  it('a fenced block without its closing fence is not offered (an id would land in the code)', () => {
    const o = noteOutline('Absatz\n\n```js\nlet a = 1;\nlet b = 2;\n');
    expect(o.blocks.map((b) => b.kind)).toEqual(['paragraph']);
    expect(noteOutline('```\nx\n~~~\n').blocks).toEqual([]);
    // Closed: offered, the id after it on a line of its own.
    expect(noteOutline('```\nx\n```\n').blocks.map((b) => b.kind)).toEqual(['code']);
  });

  it('an open $$ block is not offered', () => {
    expect(noteOutline('a\n\n$$\nx^2\n').blocks.map((b) => b.kind)).toEqual(['paragraph']);
    expect(noteOutline('$$\nx^2\n$$\n').blocks.map((b) => b.kind)).toEqual(['math']);
  });

  it('indented code is code: the id goes after it, not into it', () => {
    const src = 'Text\n\n    let a = 1;\n    let b = 2;\n\nmehr';
    const o = noteOutline(src);
    expect(o.blocks.map((b) => [b.kind, b.line, b.end])).toEqual([
      ['paragraph', 0, 0],
      ['code', 2, 3],
      ['paragraph', 5, 5],
    ]);
    const e = blockIdInsertion(src, o.blocks[1], 'c1');
    const out = src.slice(0, e.at) + e.insert + src.slice(e.at);
    expect(out).toBe('Text\n\n    let a = 1;\n    let b = 2;\n\n^c1\n\nmehr');
    expect(noteOutline(out).blocks[1]).toMatchObject({ kind: 'code', id: 'c1' });
  });

  it('indented lines after a list item stay part of the list', () => {
    expect(noteOutline('- Punkt\n\n    weiter\n').blocks.map((b) => b.kind)).toEqual(['list', 'paragraph']);
  });

  it('very long headings (setext over a long paragraph) are not suggested', () => {
    const long = Array.from({ length: 300 }, (_, i) => `Zeile ${i}`).join('\n') + '\n===\n\n# Kurz';
    expect(noteOutline(long).headings.map((h) => h.text)).toEqual(['Kurz']);
  });
});
