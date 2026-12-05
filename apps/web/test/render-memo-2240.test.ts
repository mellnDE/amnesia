import { describe, expect, it, vi } from 'vitest';
import { createLinkResolver, renderMarkdown, type RenderOptions } from '@vault/markdown';
import { setLanguage } from '@vault/shared';
import { memoRender } from '../src/workspace/render-memo';

// R2-P03: the reading view rendered a 5 MB note again (~3 s) on every change anywhere in the vault. The memo reuses
// the HTML when every answer the render asked for is the same – and only then.
const TEXT = '# Titel\n\n[[A]] [[B]] [[Fehlt]] #tag ![[bild.png]] ![[Eingebettet]]\n\n- [ ] Aufgabe\n\n[[Andere:Notiz]]\n';

function options(paths: string[], embedded: string | null = 'Text der **Einbettung**', locked = new Set<string>()): RenderOptions {
  const resolve = createLinkResolver(paths);
  return {
    path: 'Start.md',
    resolve,
    isLocked: (p) => locked.has(p),
    assetUrl: (p) => `/raw/${p}`,
    linkHref: (p, target) => (p ? `#/n/${p}` : `#/missing/${target}`),
    tagHref: (tag) => `#tag:${tag}`,
    isVaultLink: (t) => t.startsWith('Andere:'),
    readNote: (p) => (p === 'Eingebettet.md' ? embedded : null),
  };
}

const PATHS = ['Start.md', 'A.md', 'B.md', 'bild.png', 'Eingebettet.md'];

describe('memoRender', () => {
  it('gives exactly the HTML of renderMarkdown', () => {
    const memo = memoRender(null, TEXT, options(PATHS));
    expect(memo.html).toBe(renderMarkdown(TEXT, options(PATHS)));
  });

  it('reuses the render when unrelated parts of the vault change (new resolver, other notes)', () => {
    const first = memoRender(null, TEXT, options(PATHS));
    const resolve = vi.fn(createLinkResolver([...PATHS, 'Neu.md', 'Ordner/C.md']));
    const again = memoRender(first, TEXT, { ...options(PATHS), resolve });
    expect(again).toBe(first);
    // Each distinct question asked once, not once per link.
    expect(resolve.mock.calls.length).toBeLessThanOrEqual(first.calls.size);
  });

  it('renders again when an answer changes – and then equals a fresh render', () => {
    const first = memoRender(null, TEXT, options(PATHS));
    const cases: [string, RenderOptions][] = [
      ['link target appears', options([...PATHS, 'Fehlt.md'])],
      ['link target gone', options(PATHS.filter((p) => p !== 'B.md'))],
      ['embedded note changed', options(PATHS, 'anderer Text')],
      ['embedded note locked', options(PATHS, undefined, new Set(['Eingebettet.md']))],
      ['asset url', { ...options(PATHS), assetUrl: (p) => `/v2/${p}` }],
      ['other vault unknown', { ...options(PATHS), isVaultLink: () => false }],
    ];
    for (const [name, opts] of cases) {
      const next = memoRender(first, TEXT, opts);
      expect(next, name).not.toBe(first);
      expect(next.html, name).toBe(renderMarkdown(TEXT, opts));
    }
  });

  it('renders again for other text, plain options or language', () => {
    const first = memoRender(null, TEXT, options(PATHS));
    expect(memoRender(first, TEXT + 'mehr', options(PATHS)).html).toBe(renderMarkdown(TEXT + 'mehr', options(PATHS)));
    const cards = { ...options(PATHS), linkCards: true };
    expect(memoRender(first, TEXT, cards)).not.toBe(first);
    expect(memoRender(first, TEXT, { ...options(PATHS), path: 'Ordner/Start.md' })).not.toBe(first);
    const { readNote: _drop, ...noEmbeds } = options(PATHS);
    expect(memoRender(first, TEXT, noEmbeds).html).toBe(renderMarkdown(TEXT, noEmbeds));
    try {
      setLanguage('en');
      const en = memoRender(first, TEXT, options(PATHS, null));
      expect(en).not.toBe(first);
      expect(en.html).toBe(renderMarkdown(TEXT, options(PATHS, null)));
    } finally {
      setLanguage('de');
    }
  });

  it('never memoizes options it cannot compare (output arrays)', () => {
    const jobs: never[] = [];
    const a = memoRender(null, 'x $a^2$ y', { ...options(PATHS), mathJobs: jobs });
    const b = memoRender(a, 'x $a^2$ y', { ...options(PATHS), mathJobs: jobs });
    expect(b).not.toBe(a);
  });
});
