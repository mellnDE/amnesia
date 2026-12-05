import { describe, expect, it, vi } from 'vitest';
import { EditorSelection, EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { mathSyntax } from '@vault/markdown';
import { blockDecorations, fillMath, inlineMathDecorations, mathPreview, MathWidget } from '../src/math';
import { MermaidWidget } from '../src/mermaid';

/** 2.19 (U-M): live preview of formulas and Mermaid – rendered outside the cursor, source inside. */

function state(doc: string, cursor = doc.length) {
  const s = EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown({ base: markdownLanguage, extensions: [mathSyntax] })] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

function list(set: DecorationSet) {
  const out: { from: number; to: number; widget?: string; block?: boolean; cls?: string; tex?: string }[] = [];
  set.between(0, 1e9, (from, to, d) => {
    const w: any = (d.spec as any).widget;
    out.push({ from, to, widget: w?.constructor?.name, block: (d.spec as any).block, cls: (d.spec as any).class, tex: w?.tex ?? w?.source });
  });
  return out;
}

const inline = (s: EditorState) => list(inlineMathDecorations({ state: s, visibleRanges: [{ from: 0, to: s.doc.length }] }));

describe('live preview: inline math', () => {
  it('renders formulas outside the cursor, shows the source inside', () => {
    const doc = 'A $x^2$ und $$\\frac12$$ B';
    const away = inline(state(doc, 0));
    expect(away.map((d) => [d.from, d.to, d.widget, d.tex])).toEqual([
      [2, 7, 'MathWidget', 'x^2'],
      [12, 23, 'MathWidget', '\\frac12'],
    ]);
    const inside = inline(state(doc, 4));
    expect(inside[0]).toMatchObject({ from: 2, to: 7, cls: 'cm-math-source' });
    expect(inside[1].widget).toBe('MathWidget');
  });

  it('no formulas in money amounts, code or wikilinks', () => {
    expect(inline(state('Preis 5 $ und 10 $, `$x$`, [[Notiz $1$]]', 0))).toEqual([]);
    // %%comments%% hide their formulas (M1); "$10-$20" is no formula (Pandoc rule).
    expect(inline(state('a %% geheim $x$ %% b und $10-$20', 0))).toEqual([]);
  });

  it('TeX inside a formula is no markdown (no emphasis from underscores)', () => {
    const s = state('$a_1 + b_1$ und *kursiv*', 0);
    const names: string[] = [];
    ensureSyntaxTree(s, s.doc.length)!.iterate({ enter: (n) => void names.push(n.name) });
    expect(names.filter((n) => n === 'Emphasis')).toHaveLength(1);
    expect(names).toContain('InlineMath');
  });

  it('a formula inside a highlight carries its colour (the mark does not wrap widgets)', () => {
    const d = inlineMathDecorations({ state: state('a ==🔴$x$== b', 0), visibleRanges: [{ from: 0, to: 20 }] });
    const ws: any[] = [];
    d.between(0, 100, (_f, _t, v) => void ws.push((v.spec as any).widget));
    expect(ws[0].extra).toBe('cm-highlight hl-red');
  });

  it('widgets compare by source (no new DOM while typing elsewhere)', () => {
    expect(new MathWidget('x', false).eq(new MathWidget('x', false))).toBe(true);
    expect(new MathWidget('x', false).eq(new MathWidget('x', true))).toBe(false);
  });
});

describe('live preview: math and mermaid blocks', () => {
  const doc = 'Text\n\n$$\na = b\n\\\\ c\n$$\n\nEnde';

  it('a $$ block over several lines becomes one block widget outside the cursor', () => {
    const d = list(blockDecorations(state(doc, 0)));
    expect(d).toEqual([{ from: 6, to: 22, widget: 'MathBlockWidget', block: true, cls: undefined, tex: '\na = b\n\\\\ c\n' }]);
  });

  it('the cursor in it shows the source with the rendered formula below', () => {
    const d = list(blockDecorations(state(doc, 10)));
    expect(d.filter((x) => x.cls === 'cm-math-block-line')).toHaveLength(4);
    const preview = d.find((x) => x.widget === 'MathBlockWidget')!;
    expect(preview.from).toBe(22);
    expect(preview.block).toBe(true);
  });

  it('an open $$ block stays source; in a callout the markers are no TeX', () => {
    expect(list(blockDecorations(state('$$\na = b\n\nmehr', 14)))).toEqual([]);
    const q = list(blockDecorations(state('> [!info]\n> $$\n> x^2\n> $$\n\nEnde', 30)));
    expect(q[0]).toMatchObject({ widget: 'MathBlockWidget', tex: '\nx^2\n' });
  });

  it('a ```mermaid block becomes its diagram outside the cursor', () => {
    const src = 'Vor\n\n```mermaid\ngraph TD\n  A-->B\n```\n\nNach';
    const away = list(blockDecorations(state(src, 0)));
    expect(away).toEqual([{ from: 5, to: 36, widget: 'MermaidWidget', block: true, cls: undefined, tex: 'graph TD\n  A-->B' }]);
    expect(list(blockDecorations(state(src, 20)))).toEqual([]);
    // Other code blocks and an open fence stay code.
    expect(list(blockDecorations(state('```js\nx\n```\n\n```mermaid\ngraph TD', 0)))).toEqual([]);
    expect(new MermaidWidget('a', 1).eq(new MermaidWidget('a', 1))).toBe(true);
  });

  it('only the block level is walked: a large note with many formulas stays cheap', () => {
    const big = Array.from({ length: 3000 }, (_, i) => `Absatz ${i} mit $x_${i}$ und $y$.\n\n$$\nz_${i}\n$$\n`).join('\n');
    const s = state(big, 0);
    const t0 = Date.now();
    for (let i = 0; i < 5; i++) blockDecorations(s);
    // Generous: a full walk into every paragraph would still pass – the point is no KaTeX run per call (cache).
    expect(Date.now() - t0).toBeLessThan(5000);
    // Inline: only the visible range is looked at.
    const visible = inlineMathDecorations({ state: s, visibleRanges: [{ from: 0, to: 200 }] });
    expect(list(visible).length).toBeLessThan(20);
  });

  it('R7-N04: mathPreview StateField incrementally matches full blockDecorations across edits and cursor moves', () => {
    const src = 'Start\n\n$$\nx^2 + y^2\n$$\n\nMitte\n\n```mermaid\ngraph LR\n  A-->B\n```\n\nEnde';
    let s = EditorState.create({ doc: src, selection: EditorSelection.cursor(0), extensions: [markdown({ base: markdownLanguage, extensions: [mathSyntax] }), mathPreview()] });
    ensureSyntaxTree(s, s.doc.length, 5000);
    s = s.update({}).state;
    const decosOf = (st: EditorState) => {
      const facet = st.facet(EditorView.decorations).find((d) => typeof d !== 'function') as DecorationSet | undefined;
      return facet ? list(facet) : [];
    };
    expect(decosOf(s)).toEqual(list(blockDecorations(s)));

    // Edit above first math block -> downstream blocks remap & rescan accurately.
    s = s.update({ changes: { from: 0, to: 5, insert: 'Titelzeile erweitert' } }).state;
    ensureSyntaxTree(s, s.doc.length, 5000);
    s = s.update({}).state;
    expect(decosOf(s)).toEqual(list(blockDecorations(s)));

    // Move cursor into math block, then out -> source lines + preview match full scan without rescanning tree.
    const mathPos = s.doc.toString().indexOf('x^2');
    s = s.update({ selection: EditorSelection.cursor(mathPos) }).state;
    expect(decosOf(s)).toEqual(list(blockDecorations(s)));
    s = s.update({ selection: EditorSelection.cursor(0) }).state;
    expect(decosOf(s)).toEqual(list(blockDecorations(s)));
  });
});

describe('live preview: KaTeX budget', () => {
  it('fresh formulas over the budget show their source and fill in later', () => {
    vi.useFakeTimers();
    try {
      const els = Array.from({ length: 200 }, () => ({ innerHTML: '', isConnected: true }));
      els.forEach((el, i) => fillMath(el, 'b+'.repeat(749) + i, false));
      const pending = els.filter((e) => e.innerHTML.includes('math-pending')).length;
      // 100 000 characters per second: about 66 of these 1 500-character formulas.
      expect(pending).toBeGreaterThan(100);
      expect(els[0].innerHTML).toContain('class="katex"');
      vi.advanceTimersByTime(1100);
      expect(els.filter((e) => e.innerHTML.includes('math-pending')).length).toBeLessThan(pending);
    } finally {
      vi.useRealTimers();
    }
  });
});

