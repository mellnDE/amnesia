import { describe, expect, it } from 'vitest';
import { evalUiExpr, formatUiValue, parseUiSpec, setLanguage, splitUiBlocks, uiEval, uiExprNames, uiLabel, uiScope, uiTableColumns, uiTableRows, UiExprError } from '../src/index';

/**
 * 2.20: views forgive what models write out of JavaScript habit (found in an evaluation of 52 real answers):
 * "=" in text fields, {{}} inside formulas, methods like x.toFixed(2), Math./state., constants in computed, rows with
 * visibility, a closing fence on the last JSON line.
 */

setLanguage('de');

describe('formulas: JavaScript habits', () => {
  const v = { x: 3.14159, a: [1, 5, 9], s: 'Abc', done: 3, total: 10, rows: [{ n: 'a', k: 2 }, { n: 'b', k: 7 }] };

  it('maps method calls onto the built-in functions', () => {
    expect(evalUiExpr('x.toFixed(2)', v)).toBe('3.14');
    expect(evalUiExpr('x.toFixed()', v)).toBe('3');
    expect(evalUiExpr('(x * 2).toFixed(1)', v)).toBe('6.3');
    expect(evalUiExpr('a.map(z => z * 2)', v)).toEqual([2, 10, 18]);
    expect(evalUiExpr('a.filter(z => z > 2).length', v)).toBe(2);
    expect(evalUiExpr('a.reduce((s, z) => s + z, 0)', v)).toBe(15);
    expect(evalUiExpr('a.find(z => z > 2)', v)).toBe(5);
    expect(evalUiExpr('a.find(z => z > 20)', v)).toBeNull();
    expect(evalUiExpr('a.findIndex(z => z > 2)', v)).toBe(1);
    expect(evalUiExpr('a.includes(9) && !a.includes(2)', v)).toBe(true);
    expect(evalUiExpr('a.indexOf(9)', v)).toBe(2);
    expect(evalUiExpr('a.some(z => z > 8)', v)).toBe(true);
    expect(evalUiExpr('a.every(z => z > 8)', v)).toBe(false);
    expect(evalUiExpr('a.slice(1).join("-")', v)).toBe('5-9');
    expect(evalUiExpr('s.toUpperCase() + s.toLowerCase()', v)).toBe('ABCabc');
    expect(evalUiExpr('s.includes("b") && !s.includes("B")', v)).toBe(true);
    expect(evalUiExpr('rows.find(r => r.n == "b").k', v)).toBe(7);
    // As plain functions, too.
    expect(evalUiExpr('find(a, z => z > 2) + findindex(a, z => z > 2)', v)).toBe(6);
  });

  it('names the allowed functions for an unknown method', () => {
    expect(() => evalUiExpr('a.frobnicate()', v)).toThrow(UiExprError);
    expect(() => evalUiExpr('a.frobnicate()', v)).toThrow(/frobnicate.*fixed\(x, 2\)/);
    // A method never reaches JavaScript's own members.
    expect(() => evalUiExpr('a.constructor()', v)).toThrow(/constructor/);
    expect(() => evalUiExpr('s.__proto__()', v)).toThrow(UiExprError);
  });

  it('knows Math.* and state.* as aliases', () => {
    expect(evalUiExpr('Math.floor(x) + Math.ceil(0.2) + Math.round(1.6)', v)).toBe(6);
    expect(evalUiExpr('Math.max(1, 4, 2) + Math.min(a) + Math.abs(-1) + Math.sqrt(9) + Math.pow(2, 3)', v)).toBe(4 + 1 + 1 + 3 + 8);
    expect(evalUiExpr('Math.PI', v)).toBe(Math.PI);
    expect(evalUiExpr('Math.E', v)).toBe(Math.E);
    expect(() => evalUiExpr('Math.random()', v)).toThrow(/Math\.random/);
    expect(evalUiExpr('state.done + state["total"]', v)).toBe(13);
    expect(evalUiExpr('len(state.a)', v)).toBe(3);
    expect(() => evalUiExpr('state.nope', v)).toThrow(/nope/);
    // A real variable of that name wins.
    expect(evalUiExpr('state.x', { state: { x: 1 } })).toBe(1);
    expect(uiExprNames('len(state.kleidung) + Math.floor(x)').sort()).toEqual(['kleidung', 'x']);
  });

  it('formats with format(v, fmt) like the view does', () => {
    expect(evalUiExpr('format(12.5, "currency")', v)).toBe(formatUiValue(12.5, 'currency'));
    expect(evalUiExpr('format(0.25, "ratio")', v)).toBe('25 %');
    expect(evalUiExpr('format(x, "number", 1)', v)).toBe('3,1');
    expect(evalUiExpr('format(1234)', v)).toBe('1.234');
  });
});

describe('percent and ratio', () => {
  it('percent takes percent values, ratio shares from 0 to 1', () => {
    expect(formatUiValue(6.5, 'percent')).toBe('6,5 %');
    expect(formatUiValue(0.25, 'ratio')).toBe('25 %');
    expect(formatUiValue(1 / 3, 'ratio')).toBe('33,3 %');
    expect(formatUiValue(1 / 3, 'ratio', 0)).toBe('33 %');
    expect(parseUiSpec('{"body":[{"type":"metric","value":0.5,"format":"ratio"}]}').ok).toBe(true);
  });
});

describe('"=" and {{}} in text fields', () => {
  const vars = { nach: 'Kilometer', lv: 2, done: 3, total: 10, kategorie: 'Normalgewicht', x: 12.5 };

  it('a text starting with "=" is a formula', () => {
    expect(uiLabel('=nach', vars)).toBe('Kilometer');
    expect(uiLabel('=x', vars)).toBe('12,5');
    expect(uiLabel('=x * 2', vars, (v) => `#${String(v)}`)).toBe('#25');
    expect(uiLabel('Wert {{x}}', vars)).toBe('Wert 12,5');
    expect(uiLabel('ohne Formel', vars)).toBe('ohne Formel');
    expect(uiLabel(undefined, vars)).toBe('');
  });

  it('keeps a text that only starts with "=" when the formula fails', () => {
    expect(uiLabel('=== Ergebnisse ===', vars)).toBe('=== Ergebnisse ===');
    expect(uiLabel('=unbekannt', vars)).toBe('=unbekannt');
  });

  it('tolerates {{}} inside a formula', () => {
    expect(uiEval('={{lv}}', vars)).toBe(2);
    expect(uiEval('={{done}} / {{total}}', vars)).toBe('3 / 10');
    expect(uiLabel('={{lv}}', vars)).toBe('2');
    const spec = parseUiSpec('{"state":{"a":2},"computed":{"b":"={{a * 3}}"},"body":[]}');
    expect(spec.ok && uiScope(spec.spec, {}).vars.b).toBe(6);
  });
});

describe('a more forgiving schema', () => {
  it('takes numbers and booleans in computed as constants', () => {
    const r = parseUiSpec('{"computed":{"total":45,"an":true,"leer":null,"doppelt":"=total*2"},"body":[]}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(uiScope(r.spec, {}).vars).toMatchObject({ total: 45, an: true, leer: null, doppelt: 90 });
  });

  it('table rows {cells, visible} are shown only when visible', () => {
    const r = parseUiSpec('{"state":{"rueck":false},"body":[{"type":"table","columns":["Etappe","km"],"rows":[["1",120],{"visible":"=rueck","cells":["2","=100+20"]},{"visible":false,"cells":["3",1]},{"cells":["4",4]}]}]}');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const node = r.spec.body[0];
    if (node.type !== 'table' || typeof node.rows === 'string') throw new Error('table');
    const cols = uiTableColumns(node.columns);
    const rows = node.rows as never;
    expect(uiTableRows(rows, cols, { rueck: false })).toEqual([
      ['1', 120],
      ['4', 4],
    ]);
    expect(uiTableRows(rows, cols, { rueck: true })).toEqual([
      ['1', 120],
      ['2', 120],
      ['4', 4],
    ]);
  });

  it('table rows as objects still work, and a column named "visible" is a column', () => {
    const cols = uiTableColumns([{ label: 'Name', key: 'name' }, 'visible']);
    expect(uiTableRows([{ name: 'a', visible: false }, { name: 'b', visible: 'ja' }], cols, {})).toEqual([
      ['a', false],
      ['b', 'ja'],
    ]);
    // Only own keys: a column "constructor" gives nothing of JavaScript.
    expect(uiTableRows([{ name: 'a' }], uiTableColumns(['constructor']), {})).toEqual([[null]]);
  });

  it('a map can be a route', () => {
    const r = parseUiSpec('{"body":[{"type":"map","route":true,"markers":[{"lat":48.1,"lng":11.6,"label":"München"},{"lat":47.6,"lng":10.7,"label":"Füssen"}]}]}');
    expect(r.ok && r.spec.body[0]).toMatchObject({ type: 'map', route: true });
    expect(parseUiSpec('{"body":[{"type":"map","route":"ja","markers":[]}]}').ok).toBe(false);
  });

  it('a closing fence on the last JSON line ends the block', () => {
    const segs = splitUiBlocks('Vorher\n```vault-ui\n{"body":[\n{"type":"divider"}]}```\nDanach\n```js\nx\n```');
    expect(segs.map((s) => s.kind)).toEqual(['md', 'ui', 'md']);
    expect(segs[1]).toMatchObject({ source: '{"body":[\n{"type":"divider"}]}', complete: true });
    expect(segs[2]).toMatchObject({ text: 'Danach\n```js\nx\n```' });
    const app = splitUiBlocks('```vault-app\n<html><body>x</body></html>```\nText');
    expect(app[0]).toMatchObject({ kind: 'app', source: '<html><body>x</body></html>', complete: true });
    // Still streaming: no fence yet.
    expect(splitUiBlocks('```vault-ui\n{"body":[')[0]).toMatchObject({ complete: false });
  });
});
