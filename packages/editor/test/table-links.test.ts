import { describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { createLinkResolver, renderMarkdown } from '@vault/markdown';
import { blockWidgets, tableLinkClick, type BlockWidgetOptions } from '../src/blocks';

/** A fake click on an <a> (the tests run without a DOM). */
function click(a: { classes: string[]; data?: Record<string, string>; href?: string }, mod = false) {
  const anchor = {
    classList: { contains: (c: string) => a.classes.includes(c) },
    dataset: a.data ?? {},
    getAttribute: (n: string) => (n === 'href' ? (a.href ?? null) : null),
    href: a.href ? new URL(a.href, 'https://vault.example/app').href : '',
  };
  const e = { target: { closest: (sel: string) => (sel === 'a' ? anchor : null) }, button: 0, metaKey: mod, ctrlKey: false, preventDefault: vi.fn() };
  return e as unknown as MouseEvent & { preventDefault: ReturnType<typeof vi.fn> };
}

describe('Q-14: links in rendered tables (live preview)', () => {
  it('internal links and tags take the app’s way; web links open outside; never the anchor default', () => {
    const opts = { onOpenLink: vi.fn(), onOpenUrl: vi.fn(), onTagClick: vi.fn() };
    const e1 = click({ classes: ['internal-link'], data: { href: 'Ordner/Ziel.md', heading: 'Teil' }, href: '#/note/Ordner%2FZiel.md' }, true);
    expect(tableLinkClick(e1, opts)).toBe(true);
    expect(e1.preventDefault).toHaveBeenCalled();
    expect(opts.onOpenLink).toHaveBeenCalledWith('Ordner/Ziel.md', { newTab: true, heading: 'Teil' });
    tableLinkClick(click({ classes: ['tag'], data: { tag: 'projekt' }, href: '#/tag/projekt' }), opts);
    expect(opts.onTagClick).toHaveBeenCalledWith('projekt');
    const e3 = click({ classes: [], href: 'https://example.org/' });
    tableLinkClick(e3, opts);
    expect(e3.preventDefault).toHaveBeenCalled();
    expect(opts.onOpenUrl).toHaveBeenCalledWith('https://example.org/');
  });

  it('the table widget renders with the given renderer and keeps the link handlers', () => {
    const renderTable = vi.fn((md: string) => `<table>${md.length}</table>`);
    const onOpenLink = vi.fn();
    const doc = '| a |\n|---|\n| [[Ziel]] |\n\nEnde';
    const state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ renderTable, onOpenLink })] });
    const widgets: { render: unknown; opts: BlockWidgetOptions }[] = [];
    for (const d of state.facet(EditorView.decorations)) {
      if (typeof d === 'function') continue;
      (d as DecorationSet).between(0, state.doc.length, (_f, _t, v) => void (v.spec.widget && widgets.push(v.spec.widget)));
    }
    expect(widgets).toHaveLength(1);
    expect(widgets[0].render).toBe(renderTable);
    expect(widgets[0].opts.onOpenLink).toBe(onOpenLink);
  });

  it('with the vault’s render options images in tables are images (|60), links resolve', () => {
    const resolve = createLinkResolver(['Bilder/bild.png', 'Ordner/Ziel.md']);
    const html = renderMarkdown('| a | b |\n|---|---|\n| ![[bild.png\\|60]] | [[Ziel\\|Alias]] |', { path: 'N.md', resolve, assetUrl: (p) => `/raw/${p}`, linkHref: (p) => `#/vault/v/${p}` });
    expect(html).toContain('<img src="/raw/Bilder/bild.png" alt="bild" class="embed-image" width="60">');
    expect(html).toContain('data-href="Ordner/Ziel.md">Alias</a>');
  });
});

describe('Q-14: tables render anew after a live-preview refresh (files created, images loaded)', () => {
  it('a refresh re-renders the table only when it looks different (no flicker on every tree update)', async () => {
    const { refreshLivePreview } = await import('../src/live-preview');
    const doc = '| a |\n|---|\n| ![[x.png]] |\n\nEnde';
    let html = '<table>alt</table>';
    const renderTable = vi.fn(() => html);
    let state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ renderTable })] });
    const widget = () => {
      let w: any = null;
      for (const d of state.facet(EditorView.decorations)) if (typeof d !== 'function') (d as DecorationSet).between(0, state.doc.length, (_f, _t, v) => void (w = v.spec.widget));
      return w;
    };
    const before = widget();
    state = state.update({ effects: refreshLivePreview.of(null) }).state;
    // Same HTML (e.g. only an mtime changed): the DOM stays.
    expect(widget().eq(before)).toBe(true);
    html = '<table><img src="blob:x"></table>';
    state = state.update({ effects: refreshLivePreview.of(null) }).state;
    expect(widget().eq(before)).toBe(false);
    const after = widget();
    state = state.update({ selection: { anchor: doc.length - 1 } }).state;
    expect(widget().eq(after)).toBe(true);
  });
});
