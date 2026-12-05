import { describe, expect, it } from 'vitest';
import { sanitize } from 'hast-util-sanitize';
import { toHtml } from 'hast-util-to-html';
import { findMath, inlineMathAt, KATEX_SCHEMA, katexStyle, macroCheck, MATH_LIMITS, mathRenderCount, mathScanSteps, mathWork, renderMarkdown, renderMath, texDepth } from '../src/index';

/** 2.19 (U-M): math like Obsidian – $…$ inline, $$…$$ display, KaTeX, sanitized output. */

const texs = (src: string) => findMath(src).map((m) => [m.tex, m.display]);
/** The rendered HTML without KaTeX's MathML copy (shorter assertions). */
const html = (src: string) => renderMarkdown(src);

describe('math detection (Obsidian rules)', () => {
  it('finds inline and display formulas', () => {
    expect(texs('Formel $a_1 + b_1$ und $$\\frac{1}{2}$$ Ende')).toEqual([
      ['a_1 + b_1', false],
      ['\\frac{1}{2}', true],
    ]);
    expect(texs('$x$')).toEqual([['x', false]]);
    expect(texs('a$x$b')).toEqual([['x', false]]);
  });

  it('leaves amounts of money alone', () => {
    for (const s of ['Preis 5 $ und 10 $', 'Kosten $5 und $10', 'Das kostet $ 5 bis $ 10.', 'nur $', '$ $', '$5, $6 und $7 sind Preise', 'Es kostet 5$ und 10 $ zusammen'])
      expect(texs(s), s).toEqual([]);
    // No space after the opening / before the closing dollar: math (like Obsidian).
    expect(texs('von $5 bis 10$')).toEqual([['5 bis 10', false]]);
  });

  it('skips escaped dollars, code and wikilinks', () => {
    expect(texs('\\$x\\$ und \\$5')).toEqual([]);
    expect(texs('$a \\$ b$')).toEqual([['a \\$ b', false]]);
    expect(texs('`$x$` und\n\n```\n$y$\n$$\nz\n$$\n```\n\n    $code$')).toEqual([]);
    expect(texs('[[Preis $1$ Notiz]] und [[A|$b$]] aber $c$')).toEqual([['c', false]]);
    expect(texs('<div>\n$html$\n</div>')).toEqual([]);
    // A code span or wikilink after a lone dollar does not close it.
    expect(texs('Preis 10 $, `$x$` und [[Notiz $1$]]')).toEqual([]);
    expect(texs('Preis 10 $, [[Notiz $1]] und $y$')).toEqual([['y', false]]);
    expect(texs('$$$$ und $$ $$')).toEqual([]);
  });

  it('reads $$ blocks over several lines, also in callouts and lists', () => {
    expect(findMath('$$\na = b\n\\\\ c\n$$')).toEqual([{ from: 0, to: 16, tex: '\na = b\n\\\\ c\n', display: true, block: true }]);
    expect(texs('> [!note] Titel\n> $$\n> x^2\n> $$')).toEqual([['\nx^2\n', true]]);
    expect(texs('- Punkt\n  $$\n  y\n  $$')).toEqual([['\n  y\n  ', true]]);
    // A $$ line ends a paragraph (no blank line needed), lines inside are no markdown (`- x` is no list).
    expect(texs('Text davor\n$$\n- x\n# y\n$$\nText danach $z$')).toEqual([
      ['\n- x\n# y\n', true],
      ['z', false],
    ]);
    // Blank lines inside a block are part of it.
    expect(texs('$$\na\n\nb\n$$')).toEqual([['\na\n\nb\n', true]]);
  });

  it('an open $$ block is text; formulas after it still count', () => {
    expect(texs('$$ offen\n\n$a$ danach\n\nund $b$')).toEqual([
      ['a', false],
      ['b', false],
    ]);
  });

  it('stays linear with many lone dollars (no quadratic search)', () => {
    // 60 000 openings without a closing dollar: each search would run to the end (quadratic: ~10^10 steps).
    const src = '$a '.repeat(60_000) + '\n\n$$x ' + '$y '.repeat(30_000);
    const before = mathScanSteps();
    expect(findMath(src)).toEqual([]);
    // Counted, not timed: each character is looked at a few times at most.
    expect(mathScanSteps() - before).toBeLessThan(3 * src.length);
  });

  it('follows the Pandoc rule: a closing dollar before a digit does not close', () => {
    for (const s of ['$10-$20', 'US$5 und US$6', 'von $3 bis $4 Euro', '$x$5']) expect(texs(s), s).toEqual([]);
    expect(texs('$x$ 5 und $y$.')).toEqual([
      ['x', false],
      ['y', false],
    ]);
  });

  it('formulas in %%comments%% stay hidden with the comment (M1)', () => {
    expect(html('a %% geheim $x$ %% b')).toBe('<p data-line="0">a  b</p>');
    expect(html('a %% geheim\nmehr $x$ und $$y$$ %% b')).not.toMatch(/katex|geheim|mehr/);
    expect(texs('%%\n$x$\n\n$$\ny\n$$\n%%\nDanach $z$')).toEqual([['z', false]]);
    // %% in code is no comment.
    expect(texs('`%%` und $x$ und `%%`')).toEqual([['x', false]]);
  });

  it('a pipe in a table line ends the cell before any formula (like GFM, Obsidian)', () => {
    expect(html('| $a|b$ | c |\n|---|---|\n| 1 | 2 |')).not.toContain('katex');
    const ok = html('| $a\\|b$ | c |\n|---|---|\n| $x$ | 2 |');
    expect(ok.match(/class="katex"/g)?.length).toBe(2);
    expect(texs('Text $a|b$')).toEqual([['a|b', false]]);
    // `\|` in a table line is a pipe for the formula too (like the cell text in GFM).
    expect(texs('| $c\\|d$ | 2 |\n|---|---|')).toEqual([['c|d', false]]);
    expect(texs('Text $c\\|d$')).toEqual([['c\\|d', false]]);
  });

  it('inlineMathAt follows the rules directly', () => {
    expect(inlineMathAt('$x$', 0)).toEqual({ to: 3, display: false });
    expect(inlineMathAt('$ x$', 0)).toBeNull();
    expect(inlineMathAt('$x $', 0)).toBeNull();
    expect(inlineMathAt('$$x$$', 0)).toEqual({ to: 5, display: true });
    expect(inlineMathAt('$$ x $$', 0)).toEqual({ to: 7, display: true });
    expect(inlineMathAt('$$ $$', 0)).toEqual({ to: 5, display: true, empty: true });
  });
});

describe('math rendering', () => {
  it('renders KaTeX in reading view, inline and display', () => {
    const out = html('Formel $a_1$ hier\n\n$$\n\\sum_{i=1}^n i\n$$');
    expect(out).toContain('<span class="math math-inline"><span class="katex">');
    expect(out).toContain('<span class="math math-display"><span class="katex-display">');
    // TeX stays TeX: no emphasis from the underscores, MathML keeps the source as annotation.
    expect(out).not.toContain('<em>');
    expect(out).toContain('<annotation encoding="application/x-tex">a_1</annotation>');
  });

  it('keeps source lines (data-line, tasks) after a formula over several lines', () => {
    const out = html('$$\na\nb\nc\n$$\n\nAbsatz\n\n- [ ] Aufgabe $x$');
    expect(out).toContain('<p data-line="6">Absatz</p>');
    expect(out).toMatch(/<li class="task-list-item" data-line="8">/);
    const fm = renderMarkdown('---\na: 1\n---\n$$\nx\ny\n$$\nText');
    expect(fm).toContain('data-line="3"');
  });

  it('shows an error as red source instead of failing', () => {
    const out = html('Kaputt: $\\frac{1}{$ und weiter');
    expect(out).toContain('<span class="math-error" title="');
    expect(out).toContain('>$\\frac{1}{$</span>');
    expect(out).toContain('und weiter');
    expect(renderMath('\\undefinedmacro', true).error).toBeTruthy();
  });

  it('formulas in embedded notes render once, in the note around them', () => {
    const out = renderMarkdown('![[B]]', { resolve: (t) => (t === 'B' ? 'B.md' : null), readNote: () => 'In B: $x^2$', path: 'A.md' });
    expect(out).toContain('class="embed-note"');
    expect(out.match(/class="katex"/g)?.length).toBe(1);
  });

  it('caches formulas: rendering a note again runs KaTeX for nothing new', () => {
    const src = Array.from({ length: 50 }, (_, i) => `Zeile ${i}: $x_{${i}} + \\alpha$`).join('\n\n');
    renderMarkdown(src);
    const before = mathRenderCount();
    renderMarkdown(src + '\n\nneu');
    expect(mathRenderCount()).toBe(before);
    renderMarkdown(src + '\n\n$y_{neu}$');
    expect(mathRenderCount()).toBe(before + 1);
  });

  it('ignores math-like text in table cells only where Obsidian does', () => {
    const out = html('| a | b |\n|---|---|\n| $x$ | 5 $ |');
    expect(out).toContain('class="katex"');
    expect(out).toContain('5 $');
  });
});

describe('math and XSS', () => {
  const dangerous = [
    '$\\href{javascript:alert(1)}{klick}$',
    '$\\url{javascript:alert(1)}$',
    '$\\includegraphics{https://evil.example/x.png}$',
    '$\\htmlClass{evil}{x}$',
    '$\\htmlStyle{position:fixed;top:0;left:0;width:100vw;height:100vh}{x}$',
    '$\\htmlData{onclick=alert(1)}{x}$',
    '$\\htmlId{x}{y}$',
    '$\\text{<img src=x onerror=alert(1)>}$',
    '$\\text{</span><script>alert(1)</script>}$',
    '$\\color{red;background:url(https://evil.example)}{x}$',
    '$\\def\\a{\\a\\a}\\a$',
  ];

  /** The HTML without the TeX source KaTeX keeps as text (MathML annotation, error tooltip and text). */
  const markup = (out: string) => out.replace(/<annotation[^>]*>[^<]*<\/annotation>/g, '').replace(/>[^<]*</g, '><').replace(/title="[^"]*"/g, '');

  it('never produces links, scripts, handlers, images or external URLs', () => {
    for (const src of dangerous) {
      const out = markup(html(src));
      expect(out, src).not.toMatch(/<a\b|<script|<img|<iframe|<image|\s(?:on[a-z]+|href|src|xlink:href)=|javascript:|url\(|evil\.example|position:\s*fixed|100vw/i);
    }
  });

  // Each value is capped; several still add up (a formula can cover text around it, never link or run anything).
  it('caps each size (\\rule, \\kern) at 10em', () => {
    const out = html('$\\rule{500em}{500em}\\kern{900em}$');
    const sizes = [...out.matchAll(/(?:width|height|margin-right):(-?[\d.]+)em/g)].map((m) => Math.abs(Number(m[1])));
    expect(Math.max(...sizes)).toBeLessThanOrEqual(10);
  });

  it('raw HTML with math classes is rendered as math, never as HTML', () => {
    const out = html('<span class="math math-inline">\\href{javascript:alert(1)}{x}</span><span class="math math-display" onclick="alert(1)"><img src=x onerror=alert(1)></span>');
    expect(markup(out)).not.toMatch(/javascript:|onclick|onerror|<img|\shref=/);
  });

  it('raw HTML of a note stays sanitized although formulas are written as raw HTML', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(1)><iframe src="https://evil.example"></iframe><!-- <script>x</script> -->\n\nFormel $x$';
    const out = renderMarkdown('![[B]]\n\n' + evil, { resolve: (t) => (t === 'B' ? 'B.md' : null), readNote: () => evil, path: 'A.md' });
    expect(out).toContain('class="katex"');
    expect(out).not.toMatch(/<script|onerror|<iframe|<!--/);
  });

  it('a U+E002 in the text is no formula for highlights (no doubled text)', () => {
    const out = html('==a\uE002b== $x$ und ==c== $y$');
    expect(out).toContain('<mark>a\uE002b</mark>');
    expect(out.match(/a\uE002b/g)?.length).toBe(1);
  });

  it('highlights around a formula stay highlights', () => {
    expect(html('==$x$==')).toMatch(/^<p data-line="0"><mark><span class="math math-inline"><span class="katex">/);
    const out = html('a ==🔴rot $x$ und $y$== b ==normal==');
    expect(out).toMatch(/<mark class="hl-red">rot <span class="math math-inline">.*<\/mark> b <mark>normal<\/mark>/s);
  });

  it('a formula in a callout title stays in the title', () => {
    const out = html('> [!note] Titel $x^2$\n> Inhalt $y$');
    expect(out).toMatch(/<div class="callout-title">Titel <span class="math math-inline">.*?<\/div>\s*<div class="callout-content"><p>Inhalt <span class="math/s);
    expect(html('> [!tip]\n> Inhalt')).toContain('<div class="callout-title">Tip</div>');
  });

  it('the KaTeX schema drops what KaTeX would never write', () => {
    const tree: any = {
      type: 'root',
      children: [
        { type: 'element', tagName: 'span', properties: { className: ['katex'], onClick: 'alert(1)', style: 'color:red' }, children: [] },
        { type: 'element', tagName: 'a', properties: { href: 'javascript:alert(1)' }, children: [{ type: 'text', value: 'x' }] },
        { type: 'element', tagName: 'svg', properties: { viewBox: '0 0 1 1', onLoad: 'alert(1)' }, children: [{ type: 'element', tagName: 'foreignObject', properties: {}, children: [] }, { type: 'element', tagName: 'image', properties: { href: 'https://evil.example/x.png' }, children: [] }] },
        { type: 'element', tagName: 'math', properties: { xmlns: 'http://www.w3.org/1998/Math/MathML' }, children: [{ type: 'element', tagName: 'maction', properties: { actiontype: 'statusline' }, children: [] }] },
        { type: 'element', tagName: 'style', properties: {}, children: [{ type: 'text', value: '*{display:none}' }] },
      ],
    };
    const out = toHtml(sanitize(tree, KATEX_SCHEMA) as any);
    expect(out).not.toMatch(/onclick|onload|<a\b|foreignObject|<image|maction|<style|display:none|javascript:/i);
    expect(out).toContain('<span class="katex"');
  });

  it('katexStyle keeps sizes and colours only', () => {
    expect(katexStyle('height:1.2em;vertical-align:-0.25em;color:#cc0000')).toBe('height:1.2em;vertical-align:-0.25em;color:#cc0000');
    expect(katexStyle('position:fixed;top:0')).toBe('top:0');
    expect(katexStyle('background-color:url(https://x)')).toBe('');
    expect(katexStyle('background-image:url(https://x);width:expression(alert(1))')).toBe('');
    expect(katexStyle('color:red\\;background:blue')).toBe('');
  });
});

describe('math and DoS (M2)', () => {
  it('a formula too long or nested too deep is red source, without running KaTeX', () => {
    const before = mathRenderCount();
    const long = renderMath('x+'.repeat(MATH_LIMITS.tex), false);
    const deep = renderMath('\\frac{'.repeat(150) + 'x' + '}{y}'.repeat(150), true);
    const lefts = renderMath('\\left('.repeat(120) + 'x' + '\\right)'.repeat(120), true);
    expect([long.error, deep.error, lefts.error]).toEqual(['Formel zu groß', 'Formel zu groß', 'Formel zu groß']);
    expect(mathRenderCount()).toBe(before);
    expect(deep.html).toContain('class="math-error"');
    expect(texDepth('\\{ \\} {a{b}}')).toBe(2);
  });

  it('a formula whose output would be huge is red source', () => {
    // 8 000 characters (within the length limit), but more than 1 MB of KaTeX HTML.
    const r = renderMath('x+'.repeat(4000), false);
    expect(r.error).toBe('Formel zu groß');
  });

  it('one render of a note does a bounded amount of fresh work; the rest stays source', () => {
    // 300 different formulas of 1 500 characters (450 000 characters of TeX).
    const src = Array.from({ length: 300 }, (_, i) => `$${'a+'.repeat(749)}${i}$`).join('\n\n');
    const before = mathWork().tex;
    const out = renderMarkdown(src);
    expect(mathWork().tex - before).toBeLessThanOrEqual(MATH_LIMITS.renderTex + 1500);
    expect(out).toContain('class="math-pending"');
    // The cache holds bytes, not entries.
    expect(mathWork().cacheBytes).toBeLessThanOrEqual(MATH_LIMITS.cacheBytes);
  });
});

describe('math macros and DoS (2.19 review, round 3)', () => {
  const reviewer = (n: number) => '\\def\\a{' + 'x+'.repeat(n) + '}' + '\\a'.repeat(490);

  it('the reviewer’s macro formulas are "too big" at once, without running KaTeX', () => {
    const before = mathRenderCount();
    for (const tex of [reviewer(500), reviewer(4400)]) {
      expect(tex.length).toBeLessThanOrEqual(MATH_LIMITS.tex);
      expect(renderMath(tex, true).error).toBe('Formel zu groß');
    }
    expect(mathRenderCount()).toBe(before);
  });

  const verdict = (tex: string) => {
    const v = macroCheck(tex);
    return v.ok ? 'ok' : v.error;
  };

  it('bounds macro growth: long bodies, \\edef, \\expandafter, a default argument', () => {
    for (const tex of [
      reviewer(150),
      '\\newcommand{\\a}{' + 'y'.repeat(201) + '}\\a',
      '\\def\\a{\\def\\b{' + 'z'.repeat(300) + '}}\\a\\b',
      '\\newcommand\\a[1][' + 'x+'.repeat(2000) + ']{#1#1}' + '\\a'.repeat(40),
    ])
      expect(verdict(tex), tex.slice(0, 40)).toBe('Formel zu groß');
    for (const tex of ['\\edef\\a{x}\\edef\\a{\\a\\a}\\a', '\\def\\a{x}\\expandafter\\a\\a']) expect(verdict(tex)).toBe('Makro nicht unterstützt');
  });

  it('round 4: a macro named by an active character or a letter (\\def~, \\def a) is unsupported – before KaTeX', () => {
    const X = (n: number) => 'x+'.repeat(n / 2);
    const before = mathRenderCount();
    for (const tex of [
      '\\def~#1{' + '#1'.repeat(9) + '}~{~{~{' + X(60) + '}}}',
      '\\def~{' + X(4000) + '}' + '~'.repeat(90),
      '\\def a#1{' + '#1'.repeat(9) + '}a{a{a{x}}}',
      '\\let~=\\frac ~12',
    ]) {
      expect(verdict(tex), tex.slice(0, 30)).toBe('Makro nicht unterstützt');
      expect(renderMath(tex, true).error).toBe('Makro nicht unterstützt');
    }
    expect(mathRenderCount()).toBe(before);
    // Everyday definitions still work.
    expect(verdict('\\def\\N{\\mathbb{N}}\\N')).toBe('ok');
    expect(verdict('\\global\\def\\e{\\mathrm{e}}\\e')).toBe('ok');
  });

  it('the reviewer’s round-3 cases: delimited parameters unsupported, copied parameters bounded – before KaTeX', () => {
    const X = (n: number) => 'x+'.repeat(n);
    const cases: [string, string][] = [
      ['\\def\\a.{' + X(400) + '}' + '\\a.'.repeat(90), 'Makro nicht unterstützt'],
      ['\\def\\a x{' + X(400) + '}' + '\\a x'.repeat(90), 'Makro nicht unterstützt'],
      ['\\def\\a#1.{#1}\\a x.', 'Makro nicht unterstützt'],
      ['\\def\\a#1{#1#1}' + '\\a{'.repeat(6) + X(600) + '}'.repeat(6), 'Formel zu groß'],
      ['\\def\\a#1{#1#1#1#1#1#1#1#1#1}' + '\\a{'.repeat(3) + X(50) + '}'.repeat(3), 'Formel zu groß'],
      ['\\def\\a#1{#1#1#1#1}' + '\\a{'.repeat(4) + X(150) + '}'.repeat(4), 'Formel zu groß'],
      // Twice is allowed, but at most 6 calls and 500 characters.
      ['\\def\\a#1{#1#1}' + '\\a{x}'.repeat(7), 'Formel zu groß'],
    ];
    const before = mathRenderCount();
    for (const [tex, error] of cases) expect(renderMath(tex, true).error, tex.slice(0, 30)).toBe(error);
    expect(mathRenderCount()).toBe(before);
    // Everyday macros stay fine.
    for (const tex of ['\\newcommand{\\abs}[1]{\\left|#1\\right|}\\abs{x}+\\abs{y}', '\\newcommand{\\pair}[1]{(#1,#1)}\\pair{a}+\\pair{b}', '\\def\\N{\\mathbb{N}} n \\in \\N', '\\def\\f#1#2{#1^{#2}}\\f{x}{2}'])
      expect(renderMath(tex, false).error, tex).toBeUndefined();
  });

  it('MathJax forms like Obsidian: \\newcommand may redefine, \\DeclareMathOperator', () => {
    for (const tex of ['\\newcommand{\\R}{\\mathbb{R}} f:\\R\\to\\R', '\\newcommand{\\set}[1]{\\left\\{#1\\right\\}} \\set{1,2}', '\\DeclareMathOperator{\\Tr}{Tr} \\Tr(A)', '\\DeclareMathOperator*{\\argmax}{arg\\,max} \\argmax_x f'])
      expect(renderMath(tex, true).error, tex).toBeUndefined();
    expect(renderMath('\\DeclareMathOperator{\\Tr}{Tr} \\Tr(A)', false).html).toContain('operatorname');
  });

  it('macros hold for the rest of the note (like Obsidian)', () => {
    const out = renderMarkdown('$\\newcommand{\\vv}[1]{\\mathbf{#1}}$ Definition\n\nSpäter: $\\vv{x}$');
    expect(out).not.toContain('math-error');
    expect(out).toContain('mathbf');
    // Not across notes.
    expect(renderMarkdown('$\\vv{x}$')).toContain('math-error');
  });

  it('a body of 200 characters called often stays within maxExpand (KaTeX stops it, no growth)', () => {
    const before = mathWork().tex;
    const r = renderMath('\\def\\a{' + 'x'.repeat(199) + '}' + '\\a '.repeat(600), true);
    expect(r.error).toMatch(/expansions/i);
    expect(mathWork().tex - before).toBeLessThan(3000);
  });
});

