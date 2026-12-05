import { describe, expect, it } from 'vitest';
import { EditorState, StateEffect, Text, type Extension } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { createLinkResolver, renderMarkdown } from '@vault/markdown';
import { isMarkdown } from '@vault/shared';
import { blockWidgets, noteEmbedLine, refreshEmbeds, type BlockWidgetOptions } from '../src/blocks';
import { buildDecorations, calloutFolds, linkDefinitions, referenceTarget, refreshLivePreview, toggleCalloutFold, MediaWidget } from '../src/live-preview';

/*
 * 2.19 (Q-36): embedded notes, PDF/audio/video, foldable callouts and %%comments%% in the live preview; Q-165
 * reference links. The block field stays incremental (Q-206): the result is always that of a full scan.
 */

const FILES = ['Notiz.md', 'Teil.md', 'Kreis A.md', 'Kreis B.md', 'Geheim.md', 'Bild.png', 'x.base', 'Docs/Handbuch.pdf', 'ton.mp3', 'clip.mp4'];
const NOTES: Record<string, string> = {
  'Notiz.md': '# Notiz\nEinleitung\n\n## Teil\nNur der Teil\n\n## Anderes\nAnderer Text\n\nAbsatz mit Block ^blk\n',
  'Kreis A.md': 'A oben\n\n![[Kreis B]]',
  'Kreis B.md': 'B oben\n\n![[Kreis A]]',
  'Geheim.md': 'streng geheimer Inhalt',
  'Teil.md': 'Eins\n\n![[Notiz#Teil]]',
};
const resolve = createLinkResolver(FILES);

function renderEmbedWith(notes: Record<string, string>, locked = new Set<string>(), count = { n: 0 }) {
  return (md: string) => {
    count.n++;
    return renderMarkdown(md, { path: 'Hier.md', resolve, readNote: (p) => (locked.has(p) ? null : (notes[p] ?? null)), isLocked: (p) => locked.has(p), assetUrl: (p) => `/raw/${p}` });
  };
}

const embedOpts = (over: Partial<BlockWidgetOptions> = {}): BlockWidgetOptions => ({
  renderEmbed: renderEmbedWith(NOTES),
  isNote: (t) => {
    const p = resolve(t, 'Hier.md');
    return !!p && isMarkdown(p);
  },
  mountBase: () => () => {},
  ...over,
});

const ext = (opts: BlockWidgetOptions = embedOpts()): Extension => [markdown({ base: markdownLanguage }), blockWidgets(opts)];

function parsed(state: EditorState): EditorState {
  ensureSyntaxTree(state, state.doc.length, 1e9);
  return state.update({}).state;
}

/** Decorations of the block field: [from, to, what]. */
function blockDecos(state: EditorState): { from: number; to: number; widget: any; text: string; cls?: string }[] {
  const out: { from: number; to: number; widget: any; text: string; cls?: string }[] = [];
  for (const d of state.facet(EditorView.decorations)) {
    if (typeof d === 'function') continue;
    (d as DecorationSet).between(0, state.doc.length, (from, to, v) => {
      out.push({ from, to, widget: v.spec.widget, text: state.doc.sliceString(from, to), cls: v.spec.class });
    });
  }
  return out;
}
const widgets = (state: EditorState) =>
  blockDecos(state).map((d) => `${d.from}-${d.to} ${d.widget ? d.widget.constructor.name + ' ' + JSON.stringify(d.widget.source ?? d.widget.spec ?? null) : 'hidden'}`);
const reference = (state: EditorState) => widgets(state.update({ effects: StateEffect.appendConfig.of([]) }).state);
const noteWidgets = (state: EditorState) => blockDecos(state).filter((d) => d.widget?.constructor.name === 'NoteEmbedWidget');

function stateOf(doc: string, cursor = doc.length, opts?: BlockWidgetOptions) {
  return parsed(EditorState.create({ doc, selection: { anchor: cursor }, extensions: ext(opts) }));
}

describe('2.19: embedded notes in the live preview', () => {
  it('![[Notiz]], #Teil, #^block and ![](Notiz.md) alone on a line become an embed; other files and inline embeds not', () => {
    expect(noteEmbedLine('![[Notiz]]')).toEqual({ target: 'Notiz', offset: 0 });
    expect(noteEmbedLine('  ![[Notiz#Teil|Alias]]  ')).toEqual({ target: 'Notiz', offset: 0 });
    expect(noteEmbedLine('![[#Teil]]')).toEqual({ target: '', offset: 0 });
    expect(noteEmbedLine('![](Notiz.md#Teil)')).toEqual({ target: 'Notiz.md', offset: 0 });
    expect(noteEmbedLine('![](<Kreis%20A.md>)')).toEqual({ target: 'Kreis A.md', offset: 0 });
    // In list items like Obsidian (K3): the embed after the marker.
    expect(noteEmbedLine('- ![[Notiz]]')).toEqual({ target: 'Notiz', offset: 2 });
    expect(noteEmbedLine('  12. ![](Notiz.md)')).toEqual({ target: 'Notiz.md', offset: 6 });
    for (const no of ['![[Bild.png]]', '![[x.base]]', '![[Docs/Handbuch.pdf]]', '![[ton.mp3]]', '![](Bild.png)', '![](https://x.de/a.md)', 'Text ![[Notiz]]', '![[]]', '- Text ![[Notiz]]', '- [ ] ![[Notiz]]', '> ![[Notiz]]'])
      expect(noteEmbedLine(no), no).toBeNull();

    const doc = ['![[Notiz]]', '![[Notiz#Teil]]', '![[Notiz#^blk]]', '![](Notiz.md#Anderes)', 'Text ![[Notiz]] dahinter', '![[Fehlt]]', '![[Bild.png]]', 'Ende'].join('\n');
    const state = stateOf(doc);
    const embeds = noteWidgets(state);
    expect(embeds.map((d) => d.text)).toEqual(['![[Notiz]]', '![[Notiz#Teil]]', '![[Notiz#^blk]]', '![](Notiz.md#Anderes)']);
    const html = embeds.map((d) => (d.widget.html() as string).replace(/<[^>]*>/g, ' '));
    // The whole note (its title is its first heading: not twice), only the section, only the block (Q-32).
    expect(embeds[0].widget.html()).toContain('class="embed-note"');
    expect(html[0]).toContain('Anderer Text');
    expect(html[1]).toContain('Nur der Teil');
    expect(html[1]).not.toContain('Anderer Text');
    expect(html[1]).not.toContain('Einleitung');
    expect(html[2]).toContain('Absatz mit Block');
    expect(html[2]).not.toContain('^blk');
    expect(html[2]).not.toContain('Nur der Teil');
    expect(html[3]).toContain('Anderer Text');
    expect(html[3]).not.toContain('Nur der Teil');
  });

  it('the cursor in the line shows the source; in a code block or the frontmatter nothing is embedded', () => {
    const doc = 'Oben\n![[Notiz]]\nUnten';
    expect(noteWidgets(stateOf(doc, 0))).toHaveLength(1);
    expect(noteWidgets(stateOf(doc, 7))).toHaveLength(0);
    expect(noteWidgets(stateOf(doc, 5))).toHaveLength(0);
    expect(noteWidgets(stateOf('```\n![[Notiz]]\n```\nEnde'))).toHaveLength(0);
    expect(noteWidgets(stateOf('    ![[Notiz]]\n\nEnde'))).toHaveLength(0);
    expect(noteWidgets(stateOf('---\na: 1\n![[Notiz]]\n---\nEnde', 0, embedOpts({ mountProperties: () => () => {} })))).toHaveLength(0);

    // Bases in code were drawn as widgets before (2.19 fix, same check).
    expect(blockDecos(stateOf('```\n![[x.base]]\n```\nEnde')).filter((d) => d.widget)).toHaveLength(0);
  });

  it('a read-locked note shows a notice, never its text (Q-13); cycles and depth are bounded', () => {
    const locked = new Set(['Geheim.md']);
    const state = stateOf('![[Geheim]]\n![[Kreis A]]\n![[Teil]]\nEnde', undefined, embedOpts({ renderEmbed: renderEmbedWith(NOTES, locked) }));
    const [geheim, kreis, teil] = noteWidgets(state).map((d) => d.widget.html() as string);
    expect(geheim).toContain('is-locked');
    expect(geheim).toContain('kennwortgeschützt');
    expect(geheim).not.toContain('streng geheim');
    // A → B → A: B's embed of A stays a link (no endless nesting, no third copy).
    expect(kreis.match(/A oben/g)).toHaveLength(1);
    expect(kreis.match(/B oben/g)).toHaveLength(1);
    expect(kreis).toContain('data-href="Kreis A.md"');
    // Nested embeds still work (Teil embeds a section of Notiz).
    expect(teil).toContain('Nur der Teil');
  });

  it('an embed inside an embed goes 3 levels deep, like the reading view', () => {
    const chain: Record<string, string> = {};
    const files = ['N1.md', 'N2.md', 'N3.md', 'N4.md', 'N5.md'];
    files.forEach((f, i) => (chain[f] = `Stufe ${i + 1}` + (i < 4 ? `\n\n![[N${i + 2}]]` : '')));
    const r = createLinkResolver(files);
    const html = renderMarkdown('![[N1]]', { path: 'Hier.md', resolve: r, readNote: (p) => chain[p] ?? null });
    expect(html).toContain('Stufe 3');
    expect(html).not.toContain('Stufe 4');
  });

  it('the widget is rendered again only when the embedded note changed (cache version), never for a key above it', () => {
    const notes = { ...NOTES };
    const count = { n: 0 };
    const opts = embedOpts({ renderEmbed: renderEmbedWith(notes, new Set(), count) });
    let state = stateOf('Oben\n\n![[Notiz]]\nEnde', 0, opts);
    const first = noteWidgets(state)[0].widget;
    first.html();
    count.n = 0;
    // Keys above the embed: equal widgets, nothing rendered.
    for (let i = 0; i < 5; i++) state = state.update({ changes: { from: 0, insert: 'x' }, selection: { anchor: 1 } }).state;
    const after = noteWidgets(state)[0].widget;
    expect(after.eq(first)).toBe(true);
    expect(count.n).toBe(0);
    // M1: a live-preview refresh (the tree changed, autosave) renders no embed at all.
    for (let i = 0; i < 5; i++) state = state.update({ effects: refreshLivePreview.of(null) }).state;
    expect(noteWidgets(state)[0].widget.eq(first)).toBe(true);
    expect(count.n).toBe(0);
    // An embed refresh (the cache says an embedded note changed) with the same text: rendered once to compare.
    state = state.update({ effects: refreshEmbeds.of({}) }).state;
    const refreshed = noteWidgets(state)[0].widget;
    expect(refreshed.eq(first)).toBe(true);
    expect(count.n).toBe(1);
    // The embedded note changed (cache has the new text) and a refresh came: another widget, new HTML.
    notes['Notiz.md'] = '# Notiz\nGanz neu';
    state = state.update({ effects: refreshEmbeds.of({}) }).state;
    const changed = noteWidgets(state)[0].widget;
    expect(changed.eq(refreshed)).toBe(false);
    expect(changed.html()).toContain('Ganz neu');
  });

  it('a text loaded after a cursor move still reaches the element (CodeMirror keeps the element, takes the new widget)', () => {
    const notes: Record<string, string> = {};
    let state = stateOf('Oben\n\n![[Notiz]]\nEnde', 0, embedOpts({ renderEmbed: renderEmbedWith(notes) }));
    state = state.update({ effects: refreshEmbeds.of({}) }).state;
    const shown = noteWidgets(state)[0].widget;
    // Drawn while the note is still loading: a link.
    expect(shown.html()).not.toContain('Nur der Teil');
    // A cursor move: a new, equal widget object takes the element over (never rendered itself).
    state = state.update({ selection: { anchor: 1 } }).state;
    const holder = noteWidgets(state)[0].widget;
    expect(holder.eq(shown)).toBe(true);
    // The text arrives, a refresh follows: the new widget differs from the one holding the element.
    notes['Notiz.md'] = NOTES['Notiz.md'];
    state = state.update({ effects: refreshEmbeds.of({}) }).state;
    const loaded = noteWidgets(state)[0].widget;
    expect(loaded.eq(holder)).toBe(false);
    expect(loaded.html()).toContain('Nur der Teil');
  });

  it('K2: a lock change (purge) forgets every rendered HTML and draws the embeds anew', () => {
    const locked = new Set<string>();
    const count = { n: 0 };
    let state = stateOf('Oben\n\n![[Geheim]]\nEnde', 0, embedOpts({ renderEmbed: renderEmbedWith(NOTES, locked, count) }));
    const open = noteWidgets(state)[0].widget;
    expect(open.html()).toContain('streng geheim');
    locked.add('Geheim.md');
    state = state.update({ effects: refreshEmbeds.of({ purge: true }) }).state;
    const now = noteWidgets(state)[0].widget;
    // Always another element content, never compared against kept clear text.
    expect(now.eq(open)).toBe(false);
    expect(now.html()).not.toContain('streng geheim');
    // The old version's HTML is gone from the memory: rendering it again yields the notice too.
    count.n = 0;
    expect(open.html()).not.toContain('streng geheim');
    expect(count.n).toBe(1);
  });

  it('in a list item the embed is shown after the marker (inline, the bullet stays)', () => {
    const doc = 'Liste:\n\n- Punkt\n- ![[Notiz#Teil]]\n\nEnde';
    const [w] = noteWidgets(stateOf(doc));
    expect(w.text).toBe('![[Notiz#Teil]]');
    expect(w.widget.inline).toBe(true);
    expect(w.widget.html()).toContain('Nur der Teil');
    // Cursor in that line: the source.
    expect(noteWidgets(stateOf(doc, doc.indexOf('- ![[') + 1))).toHaveLength(0);
  });

  it('isNote decides: a target that is not a note of the vault stays a link', () => {
    expect(noteWidgets(stateOf('![[Fehlt]]\n![[Notiz]]\nEnde', 0)).map((d) => d.text)).toEqual(['![[Notiz]]']);
  });
});

describe('2.19: %%comments%% in the live preview', () => {
  it('inline and over several lines hidden outside the cursor, shown (dimmed) with it; not in code', () => {
    const doc = 'Vor %%still%% nach\n\n%%\nZeile 1\nZeile 2\n%%\n\nText %%über\nzwei%% Ende\n\n`%%code%%`\n\nSchluss';
    const hidden = (s: EditorState) => blockDecos(s).filter((d) => !d.widget && !d.cls && d.text.includes('%%')).map((d) => d.text);
    const far = stateOf(doc, doc.length);
    expect(hidden(far)).toEqual(['%%still%%', '%%\nZeile 1\nZeile 2\n%%', '%%über\nzwei%%']);
    // The whole-line comment goes with its lines (a block), the others replace just the text.
    const block = blockDecos(far).find((d) => d.text.startsWith('%%\nZeile'))!;
    expect((block as any).widget).toBeUndefined();
    // Cursor in the first comment: it is shown, the others stay hidden.
    const inFirst = stateOf(doc, 6);
    expect(hidden(inFirst)).toEqual(['%%\nZeile 1\nZeile 2\n%%', '%%über\nzwei%%']);
    expect(blockDecos(inFirst).some((d) => d.text === '%%still%%' && d.cls === 'cm-md-comment')).toBe(true);
  });

  it('an open %% comments out the rest of the note like Obsidian (shown with the cursor in it); embeds inside are not rendered', () => {
    const doc = 'Oben\n\nNur %% offen\n\nText\n![[Notiz]]';
    const hidden = blockDecos(stateOf(doc, 0)).filter((d) => !d.widget && !d.cls);
    expect(hidden.map((d) => d.text)).toEqual(['%% offen\n\nText\n![[Notiz]]']);
    expect(noteWidgets(stateOf(doc, 0))).toHaveLength(0);
    // Typing it: the cursor is in it, everything stays visible (dimmed).
    expect(blockDecos(stateOf(doc, doc.indexOf('%%') + 2)).filter((d) => !d.widget && !d.cls)).toHaveLength(0);
    // On a line of its own: the lines go as a block.
    const own = blockDecos(stateOf('Oben\n%%\nRest\nmehr', 0)).find((d) => !d.widget && !d.cls)!;
    expect(own.text).toBe('%%\nRest\nmehr');
    const s = stateOf('%%\n![[Notiz]]\n%%\nEnde');
    expect(noteWidgets(s)).toHaveLength(0);
  });
});

describe('2.19: foldable callouts in the live preview', () => {
  const doc = '> [!note]- Zu\n> versteckt\n> auch\n\n> [!tip]+ Offen\n> sichtbar\n\n> [!info] Fest\n> immer\n\nEnde';
  const folded = (s: EditorState) => blockDecos(s).filter((d) => !d.widget && d.text.startsWith('\n>')).map((d) => d.text);

  it('`-` starts folded, `+` open, without the marker nothing folds', () => {
    expect(folded(stateOf(doc))).toEqual(['\n> versteckt\n> auch']);
  });

  it('a click (toggle effect) folds and unfolds without changing the text; the cursor in the body unfolds it', () => {
    let s = stateOf(doc);
    const text = s.doc.toString();
    const tip = s.doc.line(5).from;
    s = s.update({ effects: toggleCalloutFold.of(tip) }).state;
    expect(folded(s)).toEqual(['\n> versteckt\n> auch', '\n> sichtbar']);
    s = s.update({ effects: toggleCalloutFold.of(0) }).state;
    expect(folded(s)).toEqual(['\n> sichtbar']);
    expect(s.doc.toString()).toBe(text);
    // The fold state follows edits above the callout.
    s = s.update({ changes: { from: 0, insert: 'Neu\n\n' } }).state;
    s = parsed(s);
    expect([...s.field(calloutFolds)].sort((a, b) => a - b)).toEqual([5, tip + 5]);
    expect(folded(s)).toEqual(['\n> sichtbar']);
    // Cursor into the folded body: shown.
    s = s.update({ selection: { anchor: s.doc.line(8).from + 3 } }).state;
    expect(folded(s)).toEqual([]);
  });

  it('K4: the arrow is focusable, Enter/Space fold, the element stays (focus kept)', () => {
    const g = globalThis as any;
    const listeners: Record<string, (e: any) => void> = {};
    g.document = { createElement: () => ({ dataset: {}, attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; }, addEventListener: (t: string, fn: any) => (listeners[t] = fn) }) };
    try {
      let state = parsed(EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), calloutFolds] }));
      const view = { dispatch: (spec: any) => (state = state.update(spec).state) } as any;
      const decos = buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, {});
      let arrow: any = null;
      decos.between(0, 1e9, (_f, _t, v) => void (v.spec.widget?.constructor.name === 'CalloutFoldWidget' && !arrow && (arrow = v.spec.widget)));
      const dom = arrow.toDOM(view);
      expect(dom.tabIndex).toBe(0);
      expect(dom.attrs.role).toBe('button');
      expect(dom.attrs['aria-expanded']).toBe('false');
      let prevented = false;
      listeners.keydown({ key: 'Enter', preventDefault: () => (prevented = true) });
      expect(prevented).toBe(true);
      expect(state.field(calloutFolds)).toEqual([0]);
      // Keys are the arrow's own, clicks go to the live preview.
      expect(arrow.ignoreEvent({ type: 'keydown' })).toBe(true);
      expect(arrow.ignoreEvent({ type: 'mousedown' })).toBe(false);
      // Unfolded now: the same element, updated.
      const next = buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, {});
      let open: any = null;
      next.between(0, 1e9, (_f, _t, v) => void (v.spec.widget?.constructor.name === 'CalloutFoldWidget' && !open && (open = v.spec.widget)));
      expect(open.eq(arrow)).toBe(false);
      expect(open.updateDOM(dom)).toBe(true);
      expect(dom.attrs['aria-expanded']).toBe('true');
    } finally {
      delete g.document;
    }
  });

  it('the live preview draws the arrow and marks the title clickable (cursor elsewhere)', () => {
    const state = parsed(EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage }), calloutFolds] }));
    const decos = buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, {});
    const arrows: { from: number; folded: boolean }[] = [];
    const titles: string[] = [];
    decos.between(0, state.doc.length, (_f, _t, v) => {
      const w = v.spec.widget as any;
      if (w?.constructor.name === 'CalloutFoldWidget') arrows.push({ from: w.from, folded: w.folded });
      if (v.spec.attributes?.['data-fold-from']) titles.push(v.spec.attributes['data-fold-from']);
    });
    expect(arrows).toEqual([
      { from: 0, folded: true },
      { from: state.doc.line(5).from, folded: false },
    ]);
    expect(titles).toEqual(['0', String(state.doc.line(5).from)]);

    // A folded callout splits the visible ranges (its body is replaced): still one arrow per callout.
    const split = buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.line(1).to }, { from: state.doc.line(3).to, to: state.doc.length }] }, {});
    let n = 0;
    split.between(0, state.doc.length, (_f, _t, v) => void (v.spec.widget?.constructor.name === 'CalloutFoldWidget' && n++));
    expect(n).toBe(2);
  });
});

describe('2.19: PDF, audio and video in the live preview', () => {
  const opts = { resolveImage: (t: string) => (resolve(t, 'Hier.md') ? `/raw/${t}` : null), resolvePath: (t: string) => resolve(t, 'Hier.md') };
  function media(doc: string, cursor = doc.length + 1) {
    const state = parsed(EditorState.create({ doc: doc + '\nEnde', selection: { anchor: Math.min(cursor, doc.length + 5) }, extensions: [markdown({ base: markdownLanguage })] }));
    const out: { src: string; media: any; replaces: boolean }[] = [];
    buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, opts).between(0, state.doc.length, (f, t, v) => {
      if (v.spec.widget instanceof MediaWidget) out.push({ src: v.spec.widget.src, media: v.spec.widget.media, replaces: t > f });
    });
    return out;
  }

  it('![[x.pdf#page=3]], ![[ton.mp3]], ![[clip.mp4|400]] and the Markdown forms', () => {
    expect(media('![[Handbuch.pdf#page=3]]')).toEqual([{ src: '/raw/Handbuch.pdf', media: { kind: 'pdf', page: 3 }, replaces: true }]);
    expect(media('![[Handbuch.pdf#height=300]]')[0].media).toEqual({ kind: 'pdf', height: 300 });
    expect(media('![[ton.mp3]]')[0].media).toEqual({ kind: 'audio' });
    expect(media('![[clip.mp4|400]]')[0].media).toEqual({ kind: 'video', width: 400 });
    expect(media('![[clip.mp4|400x200]]')[0].media).toEqual({ kind: 'video', width: 400, height: 200 });
    expect(media('![](Docs/Handbuch.pdf#page=2)')[0]).toEqual({ src: '/raw/Docs/Handbuch.pdf', media: { kind: 'pdf', page: 2 }, replaces: true });
    expect(media('![Alt|320](clip.mp4)')[0].media).toEqual({ kind: 'video', width: 320 });
    // Cursor in the link: the source, the player behind it.
    expect(media('![[ton.mp3]]', 3)[0].replaces).toBe(false);
    // Not a vault file / not embedded / in code: nothing.
    expect(media('![[fehlt.mp3]]')).toEqual([]);
    expect(media('[[ton.mp3]]')).toEqual([]);
    expect(media('`![[ton.mp3]]`')).toEqual([]);
  });

  it('N1: ![[x.pdf]] resolving to the note x.pdf.md is no frame (its download would start on opening the note)', () => {
    const r = createLinkResolver(['x.pdf.md', 'ton.mp3.md']);
    const o = { resolveImage: (t: string) => (r(t, 'Hier.md') ? `/raw/${r(t, 'Hier.md')}` : null), resolvePath: (t: string) => r(t, 'Hier.md') };
    expect(r('x.pdf', 'Hier.md')).toBe('x.pdf.md');
    for (const doc of ['![[x.pdf]]', '![](x.pdf)', '![[ton.mp3]]']) {
      const state = parsed(EditorState.create({ doc: doc + '\nEnde', selection: { anchor: doc.length + 5 }, extensions: [markdown({ base: markdownLanguage })] }));
      let n = 0;
      buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, o).between(0, state.doc.length, (_f, _t, v) => void (v.spec.widget instanceof MediaWidget && n++));
      expect(n, doc).toBe(0);
    }
    // Without a way to check the resolved file: no player or frame at all.
    let without = 0;
    buildDecorations({ state: parsed(EditorState.create({ doc: '![[ton.mp3]]\nEnde', extensions: [markdown({ base: markdownLanguage })] })), visibleRanges: [{ from: 0, to: 17 }] }, { resolveImage: () => '/raw/ton.mp3' }).between(0, 17, (_f, _t, v) => void (v.spec.widget instanceof MediaWidget && without++));
    expect(without).toBe(0);
  });

  it('H1: the PDF frame has no sandbox attribute (the server answer isolates it); a blob: PDF (native apps) is a link, never a frame', () => {
    const made: any[] = [];
    const g = globalThis as any;
    g.document = {
      createElement: (tag: string) => {
        const el: any = { tag, attrs: {} as Record<string, string>, style: {}, dataset: {}, children: [] as any[], setAttribute: (k: string, v: string) => (el.attrs[k] = v), append: (c: any) => el.children.push(c), addEventListener: () => {} };
        made.push(el);
        return el;
      },
    };
    try {
      const pdf = new MediaWidget('/raw/x.pdf', { kind: 'pdf', page: 4, width: 300 }, 'x.pdf').toDOM() as any;
      const frame = pdf.children[0];
      expect(frame.tag).toBe('iframe');
      // The sandbox attribute always blocks Chromium's PDF viewer (a plugin): not set.
      expect(frame.attrs.sandbox).toBeUndefined();
      expect('sandbox' in frame).toBe(false);
      expect(frame.src).toBe('/raw/x.pdf#page=4');
      expect(frame.style.width).toBe('300px');
      for (const url of ['blob:app://x/123', 'data:application/pdf;base64,AA', ' javascript:x']) {
        const blob = new MediaWidget(url, { kind: 'pdf' }, 'x.pdf', 'Docs/x.pdf').toDOM() as any;
        expect(blob.children.map((c: any) => c.tag), url).toEqual(['span']);
        expect(blob.children[0].className).toContain('cm-wikilink-rendered');
        expect(blob.children[0].dataset.target).toBe('Docs/x.pdf');
      }
      // Its link takes the editor's click handler (opens the file's tab).
      const w = new MediaWidget('blob:x', { kind: 'pdf' }, 'x.pdf', 'x.pdf');
      expect(w.ignoreEvent({ target: { closest: (sel: string) => (sel === '.cm-media-link' ? {} : null) } } as any)).toBe(false);
      expect(w.ignoreEvent({ target: { closest: () => null } } as any)).toBe(true);
      const audio = (new MediaWidget('/raw/t.mp3', { kind: 'audio' }, 't.mp3').toDOM() as any).children[0];
      expect(audio.tag).toBe('audio');
      expect(audio.attrs.controls).toBe('');
      expect(audio.attrs.autoplay).toBeUndefined();
    } finally {
      delete g.document;
    }
  });
});

describe('Q-165: reference links in the live preview', () => {
  function links(doc: string, cursor = doc.length) {
    const state = parsed(EditorState.create({ doc, selection: { anchor: cursor }, extensions: [markdown({ base: markdownLanguage })] }));
    const out: { text: string; url: string }[] = [];
    let hidden = 0;
    buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, {}).between(0, state.doc.length, (f, t, v) => {
      // (Addresses of the definitions themselves are links as before.)
      if (v.spec.class === 'cm-md-link' && state.doc.sliceString(f, t) !== v.spec.attributes['data-url']) out.push({ text: state.doc.sliceString(f, t), url: v.spec.attributes['data-url'] });
      else if (!v.spec.widget && t > f && !v.spec.class && !v.spec.attributes) hidden += t - f;
    });
    return { out, hidden };
  }

  it('[text][ref], [text][], [ref] link to their definition (case and spaces ignored), clickable like other links', () => {
    const doc = 'Siehe [Handbuch][hb], [Ziel][] und [ziel] oder [Web Seite].\n\n[HB]: Docs/Handbuch.pdf\n[ziel]: <Ziel neu.md#Teil>\n[web  seite]: https://example.org "Titel"\n\nEnde';
    const { out, hidden } = links(doc, doc.length);
    expect(out).toEqual([
      { text: 'Handbuch', url: 'Docs/Handbuch.pdf' },
      { text: 'Ziel', url: 'Ziel neu.md#Teil' },
      { text: 'ziel', url: 'Ziel neu.md#Teil' },
      { text: 'Web Seite', url: 'https://example.org' },
    ]);
    // The brackets and labels are hidden: "[", "][hb]", "[", "][]", "[", "]", "[", "]".
    expect(hidden).toBe(1 + 5 + 1 + 3 + 1 + 1 + 1 + 1);
  });

  it('without a definition, a callout marker or a footnote: plain text', () => {
    expect(links('Nur [Text][fehlt] und [klammern].\n\nEnde').out).toEqual([]);
    expect(links('> [!note] Titel\n> x\n\n[!note]: x.md').out).toEqual([]);
    expect(links('Fußnote [^1].\n\n[^1]: Text').out).toEqual([]);
    expect(links('Siehe [x][c].\n\n```\n[c]: in-code.md\n```\nEnde').out).toEqual([]);
  });

  it('K1: definitions are kept line by line – also past the parse, the same as a full scan after edits, a key reads only its lines', () => {
    const lines = ['Siehe [Handbuch][hb] und [x].'];
    for (let i = 0; i < 30_000; i++) lines.push(i % 3 === 0 ? `- Punkt ${i} mit Text` : `Zeile ${i} lorem ipsum`);
    lines.push('', '[hb]: Ziel.md');
    // Not parsed to the end (as in the app): the definition at the end is found anyway.
    let state = EditorState.create({ doc: lines.join('\n'), extensions: [markdown({ base: markdownLanguage }), linkDefinitions] });
    expect(syntaxTree(state).length).toBeLessThan(state.doc.length);
    expect(referenceTarget(state, 'HB')).toBe('Ziel.md');
    // Random edits: the kept definitions are those of a fresh scan.
    let seed = 5;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const P = Text.prototype as unknown as { line(n: number): unknown };
    const line = P.line;
    let calls = 0;
    P.line = function (this: Text, n: number) {
      calls++;
      return line.call(this, n);
    };
    try {
      for (let i = 0; i < 60; i++) {
        const len = state.doc.length;
        const from = Math.floor(rnd() * (len + 1));
        const to = Math.min(len, from + Math.floor(rnd() * 20));
        const insert = ['\n[neu]: x.md\n', '[', ']:', 'x', '\n', ''][Math.floor(rnd() * 6)];
        state = state.update({ changes: { from, to, insert } }).state;
      }
    } finally {
      P.line = line;
    }
    expect(calls).toBeLessThan(200);
    const fresh = EditorState.create({ doc: state.doc, extensions: [linkDefinitions] });
    expect(state.field(linkDefinitions)).toEqual(fresh.field(linkDefinitions));
    // A key with the reference link on screen: the lines read are the changed ones, not the note (before: every block
    // node of the tree per key).
    const I = Text.prototype as unknown as { iterLines(a?: number, b?: number): unknown };
    const iter = I.iterLines;
    let read = 0;
    I.iterLines = function (this: Text, a = 1, b = this.lines + 1) {
      read += b - a;
      return iter.call(this, a, b);
    };
    try {
      state = state.update({ changes: { from: 2, insert: 'x' } }).state;
      buildDecorations({ state, visibleRanges: [{ from: 0, to: 2000 }] }, {});
    } finally {
      I.iterLines = iter;
    }
    expect(read).toBeLessThan(50);
  });
});

describe('2.19: the block field stays incremental (Q-206) with embeds, comments and callouts', () => {
  const PIECES = ['Text', '', '![[Notiz]]', '- ![[Notiz]]', '![[Notiz#Teil]]', '![](Notiz.md)', '%%', 'a %%b%% c', 'x %% y', '> [!note]- Titel', '> body', '> [!tip]+', '| a | b |', '|---|---|', '```', '![[x.base]]', '# Kopf', '- punkt', 'Text ![[Notiz]]'];

  it('after random edits, cursor moves and fold clicks the decorations are those of a full scan', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
    for (let round = 0; round < 10; round++) {
      const lines: string[] = round % 3 === 0 ? ['---', 'a: 1', '---'] : [];
      const n = round % 5 === 4 ? 6000 : 50;
      for (let i = 0; i < n; i++) lines.push(n > 1000 && rnd() < 0.85 ? `Zeile ${i} mit etwas Text.` : pick(PIECES));
      let state = EditorState.create({ doc: lines.join('\n'), extensions: ext(embedOpts({ mountProperties: () => () => {} })) });
      if (n < 1000) state = parsed(state);
      for (let step = 0; step < 40; step++) {
        const len = state.doc.length;
        const r = rnd();
        if (rnd() < 0.2) ensureSyntaxTree(state, Math.floor(rnd() * (len + 1)), 1e9);
        if (r < 0.2) state = state.update({ selection: { anchor: Math.floor(rnd() * (len + 1)) } }).state;
        else if (r < 0.3) {
          const line = state.doc.lineAt(Math.floor(rnd() * (len + 1)));
          state = state.update({ effects: toggleCalloutFold.of(line.from) }).state;
        } else {
          const from = Math.floor(rnd() * (len + 1));
          const to = r < 0.55 ? Math.min(len, from + Math.floor(rnd() * 30)) : from;
          const insert = r < 0.9 ? pick(['x', '\n', '%%', '%', '![[Notiz]]\n', '\n> [!note]-\n> a\n', '>', '-', '+', '```', '\n\n', ' ', '![']) : '';
          state = state.update({ changes: { from, to, insert }, selection: { anchor: Math.min(from + insert.length, len - (to - from) + insert.length) } }).state;
        }
        const strip = (l: string[]) => l.filter((w) => !w.startsWith('0-'));
        if (syntaxTree(state).length === state.doc.length) {
          for (const s of [state, state.update({ selection: { anchor: 0 } }).state]) expect(strip(widgets(s)), `round ${round} step ${step}`).toEqual(strip(reference(s)));
        }
        if (rnd() < 0.5) {
          state = parsed(state);
          expect(strip(widgets(state)), `round ${round} step ${step} parsed`).toEqual(strip(reference(state)));
        }
      }
    }
  });

  it('a key or a cursor move reads neither the whole text nor every line, and renders no embed', () => {
    const count = { n: 0 };
    const lines = ['# Gross'];
    for (let i = 1; i <= 20_000; i++)
      lines.push(i % 400 === 0 ? '![[Notiz#Teil]]' : i % 333 === 0 ? 'a %%still%% b' : i % 999 === 0 ? '> [!note]-\n> zu' : `Zeile ${i} lorem ipsum Text mit etwas Inhalt.`);
    let state = parsed(EditorState.create({ doc: lines.join('\n'), extensions: ext(embedOpts({ renderEmbed: renderEmbedWith(NOTES, new Set(), count) })) }));
    const before = widgets(state);
    expect(before.filter((w) => w.includes('NoteEmbedWidget')).length).toBe(50);
    const P = Text.prototype as unknown as { line(n: number): unknown; toString(): string };
    const line = P.line;
    const toString = P.toString;
    let lineCalls = 0;
    let texts = 0;
    P.line = function (this: Text, n: number) {
      lineCalls++;
      return line.call(this, n);
    };
    P.toString = function (this: Text) {
      texts++;
      return toString.call(this);
    };
    try {
      let at = state.doc.line(12).to;
      for (let i = 0; i < 10; i++) {
        state = state.update({ changes: { from: at, insert: 'x' }, selection: { anchor: ++at } }).state;
        state = state.update({ selection: { anchor: state.doc.line(30 + i).from } }).state;
      }
    } finally {
      P.line = line;
      P.toString = toString;
    }
    expect(texts).toBe(0);
    expect(lineCalls).toBeLessThan(200);
    expect(count.n).toBe(0);
    state = parsed(state);
    expect(widgets(state)).toEqual(reference(state));
  });
});
