import { describe, expect, it } from 'vitest';
import { parseColorLine, recolorText } from '../src/color-model';

const A = '#FFB8EBA6';
const B = '#ADCCFFA6';
const R = '#E5484D';

/** Applies a recolouring to the text between "«" and "»" (markers removed first). */
function apply(withSel: string, kind: 'mark' | 'color', color: string | null) {
  const from = withSel.indexOf('«');
  const to = withSel.indexOf('»') - 1;
  const doc = withSel.replace('«', '').replace('»', '');
  const res = recolorText(doc, [{ from, to }], kind, color);
  let out = doc;
  for (const c of [...res.changes].sort((x, y) => y.from - x.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return { out, sel: res.selection[0] ? out.slice(res.selection[0][0], res.selection[0][1]) : null };
}

describe('colour model', () => {
  it('colours plain text', () => {
    expect(apply('Ein «Wort» hier', 'mark', A).out).toBe(`Ein <mark style="background: ${A};">Wort</mark> hier`);
    expect(apply('Ein «Wort» hier', 'color', R).out).toBe(`Ein <span style="color: ${R};">Wort</span> hier`);
  });

  it('recolours part of a coloured run without nesting or visible CSS', () => {
    const doc = `<mark style="background: ${A};">Hallo «Welt»</mark>`;
    expect(apply(doc, 'mark', B).out).toBe(`<mark style="background: ${A};">Hallo </mark><mark style="background: ${B};">Welt</mark>`);
    const mid = apply(`<mark style="background: ${A};">ab«cd»ef</mark>`, 'mark', B);
    expect(mid.out).toBe(`<mark style="background: ${A};">ab</mark><mark style="background: ${B};">cd</mark><mark style="background: ${A};">ef</mark>`);
    expect(mid.sel).toBe(`cd`);
    expect(apply(`<mark style="background: ${A};">«ab»cd</mark>`, 'mark', B).out).toBe(`<mark style="background: ${B};">ab</mark><mark style="background: ${A};">cd</mark>`);
  });

  it('removes the colour from a position on', () => {
    const r = apply(`<span style="color: ${R};">Hallo «Welt»</span>!`, 'color', null);
    expect(r.out).toBe(`<span style="color: ${R};">Hallo </span>Welt!`);
  });

  it('recolouring the whole run replaces it and merges neighbours of the same colour', () => {
    expect(apply(`«<mark style="background: ${A};">Wort</mark>»`, 'mark', B).out).toBe(`<mark style="background: ${B};">Wort</mark>`);
    expect(apply(`<mark style="background: ${A};">ab</mark>«cd»`, 'mark', A).out).toBe(`<mark style="background: ${A};">abcd</mark>`);
  });

  it('combines marker and text colour as well-nested tags', () => {
    const r = apply(`<mark style="background: ${A};">ab«cd»</mark>`, 'color', R);
    expect(r.out).toBe(`<mark style="background: ${A};">ab<span style="color: ${R};">cd</span></mark>`);
    // Span outside a mark (other order) is normalized.
    const r2 = apply(`<span style="color: ${R};">a<mark style="background: ${A};">«b»</mark>c</span>`, 'mark', null);
    expect(r2.out).toBe(`<span style="color: ${R};">abc</span>`);
  });

  it('colours multi-line selections per line and keeps block prefixes outside', () => {
    const doc = '# Ti«tel\n- [ ] Aufgabe\n\n> Zitat\n1. Eins» zwei';
    const r = apply(doc, 'mark', A);
    expect(r.out).toBe(
      [
        `# Ti<mark style="background: ${A};">tel</mark>`,
        `- [ ] <mark style="background: ${A};">Aufgabe</mark>`,
        '',
        `> <mark style="background: ${A};">Zitat</mark>`,
        `1. <mark style="background: ${A};">Eins</mark> zwei`,
      ].join('\n'),
    );
  });

  it('never colours frontmatter or code blocks', () => {
    const doc = '---\na: [1\n---\nText\n```\nco]de\n```';
    const from = doc.indexOf('a:');
    const to = doc.indexOf(']');
    const res = recolorText(doc, [{ from, to }], 'color', R);
    expect(res.changes).toHaveLength(1);
    expect(res.changes[0].insert).toBe(`<span style="color: ${R};">Text</span>`);
  });

  it('understands <mark> without style and <font color>', () => {
    expect(apply('<mark>ab«cd»</mark>', 'mark', null).out).toBe('<mark>ab</mark>cd');
    expect(apply('<font color="red">ab«cd»</font>', 'color', R).out).toBe(`<span style="color: red;">ab</span><span style="color: ${R};">cd</span>`);
  });

  it('keeps unrelated tags and rejects unsafe colour values', () => {
    expect(apply('<span class="x">a«b»</span>', 'color', R).out).toBe(`<span class="x">a<span style="color: ${R};">b</span></span>`);
    const { pairs, units } = parseColorLine('<span style="color: url(x)">a</span>');
    expect(pairs).toHaveLength(0);
    expect(units.map((u) => u.text).join('')).toBe('<span style="color: url(x)">a</span>');
  });

  it('parses nested pairs for the live preview', () => {
    const line = `<mark style="background: ${A};">a<span style="color: ${R};">b</span></mark>`;
    const { pairs } = parseColorLine(line);
    expect(pairs.map((p) => p.kind).sort()).toEqual(['color', 'mark']);
    const span = pairs.find((p) => p.kind === 'color')!;
    expect(line.slice(span.openTo, span.closeFrom)).toBe('b');
  });
});
