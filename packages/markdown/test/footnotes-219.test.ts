import { describe, expect, it } from 'vitest';
import { createLinkResolver, renderMarkdown } from '../src/index';

/*
 * 2.19 (hint of U-H): footnote targets were "user-content-user-content-fn-1" (remark-rehype and the sanitizer both
 * prefixed them), the links pointed at "#user-content-fn-1" – the jump in the reading view found nothing. Since 2.18.x.
 */

/** Every link to an anchor (`#…`) and aria-describedby point at an id of the HTML. */
function brokenAnchors(html: string): string[] {
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const refs = [...html.matchAll(/href="#(?!\/)([^"]+)"/g), ...html.matchAll(/aria-describedby="([^"]+)"/g)].map((m) => m[1]);
  return refs.filter((r) => !ids.has(r));
}

const NOTE = 'Text mit Fußnote[^1] und noch einer[^a].\n\n[^1]: Die erste.\n[^a]: Die zweite.';

describe('footnotes: links and targets match', () => {
  it('in the note: footnote, back link ↩ and label', () => {
    const html = renderMarkdown(NOTE, { path: 'A.md' });
    expect(html).toContain('id="user-content-fn-1"');
    expect(html).toContain('href="#user-content-fn-1"');
    expect(html).toContain('href="#user-content-fnref-1"');
    expect(html).not.toContain('user-content-user-content');
    expect(brokenAnchors(html)).toEqual([]);
  });

  it('in an embedded note (also twice, next to the note’s own footnotes): own ids, all links resolve', () => {
    const resolve = createLinkResolver(['A.md', 'B.md']);
    const html = renderMarkdown(`${NOTE}\n\n![[B]]\n\n![[B]]`, { path: 'A.md', resolve, readNote: () => NOTE });
    expect(html).not.toContain('user-content-user-content');
    expect(brokenAnchors(html)).toEqual([]);
    const ids = [...html.matchAll(/\sid="([^"]*fn-1)"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    // No id twice (also the label "Footnotes" of each embed).
    const all = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
    expect(all.filter((id, i) => all.indexOf(id) !== i)).toEqual([]);
  });

  it('user-written ids keep the sanitizer prefix (no DOM clobbering)', () => {
    expect(renderMarkdown('<span id="fn-1">x</span>')).toContain('id="user-content-fn-1"');
  });
});
