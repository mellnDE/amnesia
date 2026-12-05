import { describe, expect, it } from 'vitest';
import { parseFragment } from 'parse5';
import { fileLink } from '@vault/markdown';
import { htmlToMarkdown, type HNode } from '../src/paste';

/* 2.18.3 W5-L (Q-172): a link copied from the reading view and pasted as a Markdown link keeps "&", "," and "+" in
   the heading readable – Obsidian decodes like decodeURI and finds no heading by "%26". */

type P5 = { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: P5[] };
function toH(nodes: P5[]): HNode[] {
  const out: HNode[] = [];
  for (const n of nodes) {
    if (n.nodeName === '#text') out.push({ type: 'text', value: n.value ?? '' });
    else if (n.tagName) out.push({ type: 'element', tag: n.tagName, attrs: Object.fromEntries((n.attrs ?? []).map((a) => [a.name, a.value])), children: toH(n.childNodes ?? []) });
  }
  return out;
}
const parse = (html: string) => toH((parseFragment(html) as unknown as P5).childNodes ?? []);

describe('Q-172: pasted Markdown links to a heading', () => {
  it('encode the heading like Obsidian', () => {
    const linkFor = (p: string, embed: boolean) => fileLink(p, { fromPath: 'Q.md', allPaths: ['Q.md', 'Q&A, Teil 1.md'], linkFormat: 'shortest', useWikilinks: false, embed });
    const out = htmlToMarkdown('<p><a class="internal-link" data-href="Q&amp;A, Teil 1.md" data-heading="Fragen &amp; Antworten, C++">Q&amp;A, Teil 1</a></p>', parse, linkFor).markdown;
    expect(out).toBe('[Q&A, Teil 1](Q&A,%20Teil%201.md#Fragen%20&%20Antworten,%20C++)');
    // Obsidian reads the target with decodeURI.
    expect(decodeURI(/#(.*)\)$/.exec(out)![1])).toBe('Fragen & Antworten, C++');
  });
});
