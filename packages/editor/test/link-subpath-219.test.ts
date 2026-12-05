import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { fileLink, noteOutline, type OutlineBlock } from '@vault/markdown';
import { linkCompletion, type LinkSuggestionSources } from '../src/index';

/** 2.19 U-L (Q-37): [[Note# headings, [[Note^ blocks, [[# this note, Markdown links, aliases – like Obsidian. */

const FILES = ['Ziel.md', 'Ordner/Andere.md', 'Hier.md'];
const ZIEL = '# Anfang\n\nErster Absatz\n\n## C# und [mehr]\n\n- Punkt ^pkt\n\n### Tief\n';

interface Run {
  doc: string;
  result: CompletionResult | null;
  assigned: { path: string; block: OutlineBlock; id: string }[];
  pick(label: string): string;
  labels(): string[];
}

async function run(doc: string, o: { useWikilinks?: boolean; writable?: boolean; aliases?: { path: string; alias: string }[] } = {}): Promise<Run> {
  const linkFor = (p: string, embed: boolean) => fileLink(p, { fromPath: 'Hier.md', allPaths: FILES, linkFormat: 'shortest', useWikilinks: o.useWikilinks ?? true, embed });
  // "¦" marks the cursor where the text holds a "|" of its own.
  const mark = doc.includes('¦') ? '¦' : '|';
  const cursor = doc.indexOf(mark);
  const text = doc.replace(mark, '');
  const view = {
    state: EditorState.create({ doc: text, selection: { anchor: cursor } }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
  };
  const assigned: Run['assigned'] = [];
  const sources: LinkSuggestionSources = {
    getAliases: () => o.aliases ?? [],
    getOutline: async (target) => (target === 'Ziel' || target === 'Ziel.md' ? { path: 'Ziel.md', outline: noteOutline(ZIEL), writable: o.writable ?? true } : null),
    assignBlockId: (path, block, id) => assigned.push({ path, block, id }),
  };
  const result = await linkCompletion(() => FILES, undefined, undefined, linkFor, sources)(new CompletionContext(view.state, cursor, true));
  return {
    get doc() {
      return view.state.doc.toString();
    },
    result,
    assigned,
    labels: () => result!.options.map((c) => c.label),
    pick(label) {
      const option = result!.options.find((c) => c.label === label)!;
      expect(option, label).toBeTruthy();
      if (typeof option.apply === 'function') option.apply(view as unknown as EditorView, option as Completion, result!.from, cursor);
      else view.dispatch({ changes: { from: result!.from, to: cursor, insert: option.apply ?? option.label } });
      return view.state.doc.toString().slice(0, view.state.selection.main.head) + '|' + view.state.doc.toString().slice(view.state.selection.main.head);
    },
  };
}

describe('[[Note# – headings', () => {
  it('lists the headings in document order with their level', async () => {
    const r = await run('[[Ziel#|');
    expect(r.labels()).toEqual(['Anfang', 'C# und [mehr]', 'Tief']);
    expect(r.result!.options.map((c) => (c as Completion & { level?: number }).level)).toEqual([1, 2, 3]);
    expect(r.result!.filter).toBe(false);
  });

  it('filters by the words typed', async () => {
    expect((await run('[[Ziel#und mehr|')).labels()).toEqual(['C# und [mehr]']);
    expect((await run('[[Ziel#TIEF|')).labels()).toEqual(['Tief']);
  });

  it('writes [[Ziel#Heading]] (characters a link cannot carry as spaces), with an existing ]] too', async () => {
    expect((await run('Siehe [[Ziel#|')).pick('Anfang')).toBe('Siehe [[Ziel#Anfang]]|');
    expect((await run('[[Ziel#C|]] x')).pick('C# und [mehr]')).toBe('[[Ziel#C und mehr]]| x');
  });

  it('an unknown note: no suggestions', async () => {
    expect((await run('[[Fehlt#|')).result).toBeNull();
  });

  it('[[# – the headings of this note (from the editor text)', async () => {
    const r = await run('# Oben\n\n## Unten\n\n[[#|');
    expect(r.labels()).toEqual(['Oben', 'Unten']);
    expect(r.pick('Unten')).toBe('# Oben\n\n## Unten\n\n[[#Unten]]|');
  });

  it('a vault with Markdown links: [[Ziel# becomes [Ziel > Heading](Ziel.md#Heading)', async () => {
    expect((await run('[[Ziel#|', { useWikilinks: false })).pick('C# und [mehr]')).toBe('[Ziel > C# und \\[mehr\\]](Ziel.md#C%20und%20mehr)|');
    expect((await run('x [[#|]]', { useWikilinks: false }).then((r) => r)).result).toBeTruthy();
  });
});

describe('Markdown links [x](Note.md#', () => {
  it('suggests the headings and writes the encoded fragment', async () => {
    const r = await run('[Text](Ziel.md#|');
    expect(r.labels()).toEqual(['Anfang', 'C# und [mehr]', 'Tief']);
    expect(r.pick('C# und [mehr]')).toBe('[Text](Ziel.md#C%20und%20mehr)|');
    expect((await run('[Text](Ziel.md#|)')).pick('Tief')).toBe('[Text](Ziel.md#Tief)|');
  });

  it('[x](#  – this note; [x](Ziel.md#^ – blocks', async () => {
    expect((await run('# Eins\n[a](#|')).pick('Eins')).toBe('# Eins\n[a](#Eins)|');
    expect((await run('[a](Ziel.md#^|')).pick('Punkt')).toBe('[a](Ziel.md#^pkt)|');
  });

  it('no suggestions for URLs', async () => {
    expect((await run('[a](https://example.org/x#|')).result).toBeNull();
  });
});

describe('[[Note^ / [[Note#^ – blocks', () => {
  it('lists the blocks; one with an id links to it', async () => {
    const r = await run('[[Ziel#^|');
    expect(r.labels()).toEqual(['Erster Absatz', 'Punkt']);
    expect(r.result!.options.find((c) => c.label === 'Punkt')?.detail).toBe('^pkt');
    expect(r.pick('Punkt')).toBe('[[Ziel#^pkt]]|');
    expect(r.assigned).toEqual([]);
  });

  it('[[Ziel^ (without #) writes [[Ziel#^id]] like Obsidian', async () => {
    expect((await run('[[Ziel^pun|')).pick('Punkt')).toBe('[[Ziel#^pkt]]|');
  });

  it('a block without id in another note: the link gets a new id, the host writes it there', async () => {
    const r = await run('[[Ziel^|');
    const out = r.pick('Erster Absatz');
    const id = /\^([a-z0-9]{6})\]\]/.exec(out)![1];
    expect(out).toBe(`[[Ziel#^${id}]]|`);
    expect(r.assigned).toEqual([{ path: 'Ziel.md', block: expect.objectContaining({ line: 2, text: 'Erster Absatz' }), id }]);
  });

  it('read-only target: only blocks that have an id', async () => {
    expect((await run('[[Ziel^|', { writable: false })).labels()).toEqual(['Punkt']);
  });

  it('[[^ in this note: the id goes into the block in the same step', async () => {
    const r = await run('Absatz eins\n\nText [[^|');
    // Not the paragraph the link is typed in.
    expect(r.labels()).toEqual(['Absatz eins']);
    const out = r.pick('Absatz eins');
    const id = /\^([a-z0-9]{6})\]\]/.exec(out)![1];
    expect(out).toBe(`Absatz eins ^${id}\n\nText [[#^${id}]]|`);
    expect(r.assigned).toEqual([]);
  });
});

describe('reopening inside a link', () => {
  it('counts the heading part as part of the link target', async () => {
    const { inLinkTarget } = await import('../src/index');
    const at = (doc: string) => inLinkTarget(EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: doc.indexOf('|') } }));
    expect(at('[[Ziel#Te|il]] x')).toBe(true);
    expect(at('[[Ziel#^ab|')).toBe(true);
    // In the alias: no file suggestions.
    expect(inLinkTarget(EditorState.create({ doc: '[[Ziel|Alias]]', selection: { anchor: 9 } }))).toBe(false);
  });
});

describe('aliases in [[', () => {
  const aliases = [
    { path: 'Ordner/Andere.md', alias: 'Zweitname' },
    { path: 'Weg.md', alias: 'Unbekannt' },
    { path: 'Ziel.md', alias: 'Mit|Strich' },
  ];

  it('suggested with the note as detail; picking writes [[Note|Alias]]', async () => {
    const r = await run('[[Zwei|', { aliases });
    const opt = r.result!.options.find((c) => c.label === 'Zweitname')!;
    expect(opt.detail).toBe('Andere');
    // Notes that are not in the vault (any more) and aliases a link cannot carry are left out.
    expect(r.labels()).not.toContain('Unbekannt');
    expect(r.labels()).not.toContain('Mit|Strich');
    expect(r.pick('Zweitname')).toBe('[[Andere|Zweitname]]|');
    expect((await run('[[Zwei|]]', { aliases })).pick('Zweitname')).toBe('[[Andere|Zweitname]]|'); // 2.30: after a closing ]] like Obsidian
  });

  it('a vault with Markdown links: [Alias](Note.md)', async () => {
    expect((await run('[[Zwei|', { aliases, useWikilinks: false })).pick('Zweitname')).toBe('[Zweitname](Andere.md)|');
  });

  it('not for embeds', async () => {
    expect((await run('![[Zwei|', { aliases })).labels()).not.toContain('Zweitname');
  });
});

describe('review U-L: picked in the middle of a link, escapes, fragment filter', () => {
  it('a heading picked in the middle replaces the whole heading part', async () => {
    expect((await run('[[Ziel#An|fang]] x')).pick('Anfang')).toBe('[[Ziel#Anfang]]| x');
    // (The first "|" of the result marks the cursor.)
    expect((await run('[[Ziel#An¦fang|Text]] x')).pick('Anfang')).toBe('[[Ziel#Anfang||Text]] x');
    expect((await run('[Text](Ziel.md#Ti|ef) x')).pick('Tief')).toBe('[Text](Ziel.md#Tief)| x');
    expect((await run('[[Ziel#^Pu|nkt]]')).pick('Punkt')).toBe('[[Ziel#^pkt]]|');
  });

  it('a note picked in the middle replaces the whole target, heading part and alias stay', async () => {
    expect((await run('[[Zi|el]] x')).pick('Ziel')).toBe('[[Ziel]]| x');
    expect((await run('[[Zi¦el#Teil]]')).pick('Ziel')).toBe('[[Ziel|#Teil]]');
    expect((await run('[[Zi¦el|Alias]]')).pick('Ziel')).toBe('[[Ziel||Alias]]');
    expect((await run('[[Pla|n]] x', { useWikilinks: false })).pick('Andere')).toBe('[Andere](Andere.md)| x');
  });

  it('an alias picked in the middle: target and an old alias replaced, a heading part kept', async () => {
    const aliases = [{ path: 'Ordner/Andere.md', alias: 'Zweitname' }];
    expect((await run('[[Zw¦ei]] x', { aliases })).pick('Zweitname')).toBe('[[Andere|Zweitname]]| x');
    expect((await run('[[Zw¦ei|alt]] x', { aliases })).pick('Zweitname')).toBe('[[Andere|Zweitname]]| x');
    expect((await run('[[Zw¦ei#Teil]]', { aliases })).pick('Zweitname')).toBe('[[Andere|#Teil|Zweitname]]');
  });

  it('a backslash in an alias or heading is escaped in Markdown links', async () => {
    const aliases = [{ path: 'Ordner/Andere.md', alias: 'Zweit\\' }];
    expect((await run('[[Zwei|', { aliases, useWikilinks: false })).pick('Zweit\\')).toBe('[Zweit\\\\](Andere.md)|');
  });

  it('the fragment of a Markdown link filters across %20 and typed spaces', async () => {
    expect((await run('[a](Ziel.md#Teil%20und|')).labels()).toEqual([]);
    expect((await run('[a](Ziel.md#C%23%20und|')).labels()).toEqual(['C# und [mehr]']);
    expect((await run('[a](Ziel.md#und mehr|')).labels()).toEqual(['C# und [mehr]']);
    expect((await run('[a](Ziel.md#und%20mehr|')).pick('C# und [mehr]')).toBe('[a](Ziel.md#C%20und%20mehr)|');
  });
});

describe('ownOutline (review U-L: [[Hier# in a large note)', () => {
  it('once per document version, new after a change', async () => {
    const { ownOutline } = await import('../src/index');
    const s1 = EditorState.create({ doc: '# A\n\ntext' });
    const o1 = ownOutline(s1);
    // Another state with the same document (selection moved): the same outline, not computed again.
    expect(ownOutline(s1.update({ selection: { anchor: 2 } }).state)).toBe(o1);
    const s2 = s1.update({ changes: { from: 0, insert: '# B\n' } }).state;
    expect(ownOutline(s2)).not.toBe(o1);
    expect(ownOutline(s2).headings.map((h) => h.text)).toEqual(['B', 'A']);
  });
});
