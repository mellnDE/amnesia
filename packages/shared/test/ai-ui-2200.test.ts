import { describe, expect, it } from 'vitest';
import { countUiBlocks, evalUiExpr, fenced, formatUiValue, parseUiSpec, replaceUiBlock, setLanguage, splitUiBlocks, uiExprNames, uiScope, uiTemplate, UI_EXPR_LIMITS } from '../src/index';

setLanguage('de');

describe('splitUiBlocks (2.20)', () => {
  it('splits text and view blocks and numbers them', () => {
    const text = 'Vorher\n\n```vault-ui\n{"body":[]}\n```\nDazwischen\n~~~vault-app\n<p>x</p>\n~~~\nEnde';
    const segs = splitUiBlocks(text);
    expect(segs.map((s) => s.kind)).toEqual(['md', 'ui', 'md', 'app', 'md']);
    expect(segs[1]).toMatchObject({ kind: 'ui', source: '{"body":[]}', index: 0, complete: true });
    expect(segs[3]).toMatchObject({ kind: 'app', source: '<p>x</p>', index: 1, complete: true });
    expect(countUiBlocks(text)).toBe(2);
  });

  it('leaves fences inside other code blocks alone', () => {
    const text = '````md\n```vault-ui\n{}\n```\n````\nText';
    expect(splitUiBlocks(text).every((s) => s.kind === 'md')).toBe(true);
  });

  it('marks a block that is still being written', () => {
    const segs = splitUiBlocks('Hier:\n```vault-ui\n{"title":"A",');
    expect(segs.at(-1)).toMatchObject({ kind: 'ui', complete: false });
  });

  it('replaces one block (new version)', () => {
    const text = 'A\n```vault-ui\n{"body":[]}\n```\nB\n```vault-ui\n{"title":"2","body":[]}\n```';
    const out = replaceUiBlock(text, 1, '{"title":"neu","body":[]}')!;
    expect(splitUiBlocks(out).filter((s) => s.kind === 'ui').map((s) => (s.kind === 'ui' ? s.source : ''))).toEqual(['{"body":[]}', '{"title":"neu","body":[]}']);
    expect(replaceUiBlock(text, 5, 'x')).toBeNull();
    expect(fenced('app', '<b>x</b>\n\n')).toBe('```vault-app\n<b>x</b>\n```');
  });
});

describe('parseUiSpec (2.20)', () => {
  it('reads a view with state, computed values and nested components', () => {
    const r = parseUiSpec(
      JSON.stringify({
        title: 'Rechner',
        icon: 'calculator',
        state: { a: 2 },
        computed: { q: '=a*a' },
        body: [{ type: 'row', children: [{ type: 'slider', var: 'a', min: 0, max: 10 }, { type: 'metric', label: 'Q', value: '=q' }] }, { type: 'tabs', tabs: [{ label: 'X', children: [{ type: 'text', text: 'hi' }] }] }],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.title).toBe('Rechner');
    expect(r.spec.body[0].type).toBe('row');
    expect(uiScope(r.spec, { a: 3 }).vars.q).toBe(9);
  });

  it('accepts a bare list and trailing commas', () => {
    const r = parseUiSpec('[{"type":"text","text":"a",},]');
    expect(r.ok).toBe(true);
  });

  it('explains mistakes in plain words', () => {
    const typo = parseUiSpec('{"body":[{"type":"sliderr","var":"a"}]}');
    expect(typo).toEqual({ ok: false, error: expect.stringContaining('Gemeint war vermutlich „slider“') });
    const missing = parseUiSpec('{"body":[{"type":"slider","var":"a","min":0}]}');
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain('max');
    const json = parseUiSpec('{"body": [\n{"type": }\n]}');
    expect(json.ok).toBe(false);
    if (!json.ok) expect(json.error).toMatch(/JSON/);
    expect(parseUiSpec('{"body":[{"type":"slider","var":"1x","min":0,"max":1}]}').ok).toBe(false);
  });

  it('limits size, number and depth of components', () => {
    expect(parseUiSpec(' '.repeat(70_000)).ok).toBe(false);
    const many = { body: Array.from({ length: 401 }, () => ({ type: 'divider' })) };
    expect(parseUiSpec(JSON.stringify(many)).ok).toBe(false);
    let deep: unknown = { type: 'text', text: 'x' };
    for (let i = 0; i < 12; i++) deep = { type: 'stack', children: [deep] };
    const r = parseUiSpec(JSON.stringify({ body: [deep] }));
    expect(r).toEqual({ ok: false, error: expect.stringContaining('verschachtelt') });
  });
});

describe('formulas (2.20)', () => {
  const v = (src: string, vars: Record<string, unknown> = {}) => evalUiExpr(src, vars as never);
  it('computes like JavaScript', () => {
    expect(v('1 + 2 * 3 ** 2')).toBe(19);
    expect(v('2 ^ 10')).toBe(1024);
    expect(v('-2 ** 2')).toBe(-4);
    expect(v('a > 3 ? "groß" : "klein"', { a: 5 })).toBe('groß');
    expect(v('round(10 / 3, 2)')).toBe(3.33);
    expect(v('[1, 2, 3][1] + len("abc")')).toBe(5);
    expect(v('"a" + 1')).toBe('a1');
    expect(v('!0 && 2 || 3')).toBe(2);
  });

  it('knows lists and lambdas', () => {
    expect(v('map(range(0, 4), x => x * x)')).toEqual([0, 1, 4, 9]);
    expect(v('sum(filter(range(10), (x) => x % 2 == 0))')).toBe(20);
    expect(v('reduce([1,2,3], (acc, x) => acc + x, 10)')).toBe(16);
    expect(v('join(sort(["b","a"]), "-")')).toBe('a-b');
    expect(v('range(0, 1, 0.25)')).toEqual([0, 0.25, 0.5, 0.75]);
  });

  it('has money helpers', () => {
    expect(Math.round(v('fv(0.05/12, 15*12, 200, 10000)') as number)).toBe(74_595);
    expect(Math.round(v('pmt(0.04/12, 240, 200000)') as number)).toBe(1212);
    expect(v('days("2026-01-01", "2026-03-01")')).toBe(59);
  });

  it('reaches nothing outside the view', () => {
    expect(() => v('constructor')).toThrow(/Unbekannter Name/);
    expect(v('x.constructor', { x: {} })).toBeNull();
    expect(v('x["__proto__"]', { x: {} })).toBeNull();
    expect(() => v('window.alert(1)')).toThrow();
    expect(() => v('eval("1")')).toThrow();
    expect(uiExprNames('a + map(b, x => x * c)').sort()).toEqual(['a', 'b', 'c']);
  });

  it('stops endless work and huge values', () => {
    expect(() => v('range(0, 1e9)')).toThrow(/Liste zu lang/);
    expect(() => v('map(range(9000), x => map(range(9000), y => y))')).toThrow(/aufwendig/);
    expect(() => v('repeat("ab", 1e9)')).toThrow(/Text zu lang/);
    expect(() => v('('.repeat(UI_EXPR_LIMITS.depth + 5) + '1' + ')'.repeat(UI_EXPR_LIMITS.depth + 5))).toThrow(/verschachtelt/);
    expect(() => v('1'.repeat(UI_EXPR_LIMITS.source + 1))).toThrow(/zu lang/);
  });

  it('fills templates and formats values', () => {
    expect(uiTemplate('Summe: {{a + b}} / {{kaputt(}}', { a: 1, b: 2 })).toBe('Summe: 3 / ⚠');
    expect(formatUiValue(1234.5, 'currency')).toMatch(/1\.235\s?€/);
    expect(formatUiValue(12.345, 'percent')).toBe('12,3 %');
    expect(formatUiValue(7, 'number', 0, 'kg')).toBe('7 kg');
    expect(formatUiValue('2026-11-03', 'date')).toBe('3.11.2026');
  });

  it('reports a broken computed value without breaking the others', () => {
    const r = parseUiSpec('{"state":{"a":1},"computed":{"x":"=a +","y":"=a * 2"},"body":[]}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const s = uiScope(r.spec, {});
    expect(s.vars.y).toBe(2);
    expect(s.errors.x).toBeTruthy();
  });
});
