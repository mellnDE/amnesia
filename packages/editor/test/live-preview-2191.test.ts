import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { buildDecorations, calloutFolds, plainCalloutTitle } from '../src/live-preview';

/** 2.19.1: links to headings and blocks read like the reading view (B-13); readable labels of callout arrows (B-11). */

function decorations(doc: string, cursor = doc.length) {
  const state = EditorState.create({ doc, selection: { anchor: cursor }, extensions: [markdown({ base: markdownLanguage }), calloutFolds] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  return { state, set: buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, { linkExists: () => true }) };
}

/** What the first line shows: hidden ranges left out, the link separator as its text. */
function shown(doc: string, cursor = doc.length): string {
  const { state, set } = decorations(doc, cursor);
  const line = state.doc.line(1);
  const cuts: { from: number; to: number; text: string }[] = [];
  set.between(line.from, line.to, (from, to, v) => {
    const spec = v.spec as { widget?: { constructor: { name: string } } };
    if ((v as { point?: boolean }).point && to <= line.to) cuts.push({ from, to, text: spec.widget?.constructor.name === 'LinkSeparatorWidget' ? ' > ' : spec.widget ? '¤' : '' });
  });
  let out = '';
  let at = line.from;
  for (const c of cuts.sort((a, b) => a.from - b.from)) {
    if (c.from < at) continue;
    out += state.doc.sliceString(at, c.from) + c.text;
    at = c.to;
  }
  return out + state.doc.sliceString(at, line.to);
}

/** The ranges marked as the link (clickable), with their data-target. */
function linkMarks(doc: string): string[] {
  const { state, set } = decorations(doc);
  const out: string[] = [];
  set.between(0, state.doc.length, (from, to, v) => {
    const spec = v.spec as { class?: string; attributes?: Record<string, string>; widget?: { cls?: string; attrs?: Record<string, string> } };
    if (spec.class?.includes('cm-wikilink')) out.push(`${state.doc.sliceString(from, to)}→${spec.attributes?.['data-target']}`);
    else if (spec.widget?.cls?.includes('cm-wikilink')) out.push(`[sep]→${spec.widget.attrs?.['data-target']}`);
  });
  return out;
}

describe('B-13: [[Ziel#Abschnitt]] in the live preview', () => {
  it('heading and block: "Ziel > Abschnitt Zwei", "Ziel > ^blk1" (like the reading view)', () => {
    expect(shown('Siehe [[Ziel#Abschnitt Zwei]] hier\n\nEnde')).toBe('Siehe Ziel > Abschnitt Zwei hier');
    expect(shown('Siehe [[Ziel#^blk1]] hier\n\nEnde')).toBe('Siehe Ziel > ^blk1 hier');
  });

  it('the parts and the separator are one link (same target, clickable)', () => {
    expect(linkMarks('Siehe [[Ziel#Abschnitt Zwei]] hier\n\nEnde')).toEqual(['Ziel→Ziel', '[sep]→Ziel', 'Abschnitt Zwei→Ziel']);
  });

  it('unchanged: an alias shows only the alias, a link in this note only the heading, the cursor in it the source', () => {
    expect(shown('Siehe [[Ziel#X|Text]] hier\n\nEnde')).toBe('Siehe Text hier');
    expect(shown('Siehe [[#Abschnitt]] hier\n\nEnde')).toBe('Siehe Abschnitt hier');
    expect(shown('Siehe [[Ziel]] hier\n\nEnde')).toBe('Siehe Ziel hier');
    expect(shown('Siehe [[Ziel#Abschnitt Zwei]] hier\n\nEnde', 10)).toBe('Siehe [[Ziel#Abschnitt Zwei]] hier');
  });
});

describe('B-11: label of a callout’s fold arrow', () => {
  it('plain words: no Markdown, links as their text, a formula as its TeX without dollars', () => {
    expect(plainCalloutTitle('Einklappbar $E=mc^2$')).toBe('Einklappbar E=mc^2');
    expect(plainCalloutTitle('**Fett** und *kursiv* mit `code` und ==markiert== $$x^2$$')).toBe('Fett und kursiv mit code und markiert x^2');
    expect(plainCalloutTitle('Siehe [[Ziel#Teil|Text]], [[Ziel#Abschnitt]] und [Web](https://x.de)')).toBe('Siehe Text, Ziel > Abschnitt und Web');
    expect(plainCalloutTitle('Kostet $5 und $10 heute')).toBe('Kostet $5 und $10 heute');
    expect(plainCalloutTitle('snake_case _betont_')).toBe('snake_case betont');
    // Linear on long input (S-65).
    const t = performance.now();
    for (const evil of ['$'.repeat(50_000), '$a '.repeat(30_000), '[['.repeat(30_000), '[a]('.repeat(20_000), '['.repeat(50_000), '<'.repeat(50_000), '_ '.repeat(30_000), '*'.repeat(50_000), ' '.repeat(50_000) + 'x'])
      plainCalloutTitle(evil + ' '.repeat(10_000));
    expect(performance.now() - t).toBeLessThan(2000);
  });

  it('the arrow of "> [!note]- Einklappbar $E=mc^2$" is labelled with the readable title', () => {
    const { state, set } = decorations('> [!note]- Einklappbar $E=mc^2$\n> Inhalt\n\nEnde');
    let title: string | null = null;
    set.between(0, state.doc.length, (_f, _t, v) => {
      const w = (v.spec as { widget?: { constructor: { name: string }; title?: string } }).widget;
      if (w?.constructor.name === 'CalloutFoldWidget') title = w.title ?? null;
    });
    expect(title).toBe('Einklappbar E=mc^2');
  });
});
