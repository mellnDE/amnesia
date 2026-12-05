import { describe, expect, it } from 'vitest';
import { appDataSources, parseUiSpec, uiChangeNote, uiEval, uiScope, UI_DATA_LIMITS } from '../src/index.js';

/** 2.20 extra "Daten aus dem Vault": the `data` of a view, what mini apps declare, the live note of changed values. */

describe('data of a view', () => {
  it('is optional and backward compatible', () => {
    const r = parseUiSpec('{"title":"X","body":[{"type":"text","text":"a"}]}');
    expect(r.ok && r.spec.data).toBeUndefined();
  });

  it('takes base views and searches, usable as lists in formulas', () => {
    const r = parseUiSpec(
      JSON.stringify({
        title: 'Projekte',
        data: { projekte: { base: 'Projekte.base', view: 'Offen' }, notizen: { query: 'tag:#projekt', props: ['status'], limit: 20, vault: 'Arbeit' } },
        computed: { offen: '=len(filter(projekte, p => p.status == "offen"))', summe: '=sum(map(projekte, p => p.budget))' },
        body: [{ type: 'table', columns: [{ label: 'Name', key: 'name' }], rows: '=projekte' }],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.data).toEqual({ projekte: { base: 'Projekte.base', view: 'Offen' }, notizen: { query: 'tag:#projekt', props: ['status'], limit: 20, vault: 'Arbeit' } });
    const rows = [
      { name: 'A', path: 'P/A.md', status: 'offen', budget: 100 },
      { name: 'B', path: 'P/B.md', status: 'erledigt', budget: 50 },
    ];
    const { vars, errors } = uiScope(r.spec, {}, { projekte: rows });
    expect(errors).toEqual({});
    expect(vars.offen).toBe(1);
    expect(vars.summe).toBe(150);
    expect(uiEval('=projekte[0].name', vars)).toBe('A');
  });

  it('refuses broken sources and too many of them', () => {
    const spec = (data: unknown) => parseUiSpec(JSON.stringify({ data, body: [] }));
    expect(spec({ p: { base: '' } }).ok).toBe(false);
    expect(spec({ p: { base: 'X.base', query: 'tag:#x' } }).ok).toBe(false);
    expect(spec({ p: { query: 'x', limit: UI_DATA_LIMITS.rows + 1 } }).ok).toBe(false);
    expect(spec({ p: { query: 'x', props: Array.from({ length: UI_DATA_LIMITS.props + 1 }, (_, i) => `p${i}`) } }).ok).toBe(false);
    expect(spec({ 'kein name': { query: 'x' } }).ok).toBe(false);
    expect(spec(Object.fromEntries(Array.from({ length: UI_DATA_LIMITS.sources + 1 }, (_, i) => [`q${i}`, { query: 'x' }]))).ok).toBe(false);
    expect(spec(Object.fromEntries(Array.from({ length: UI_DATA_LIMITS.sources }, (_, i) => [`q${i}`, { query: 'x' }]))).ok).toBe(true);
  });
});

describe('data a mini app declares', () => {
  it('only from <script type="application/json" id="vault-data">', () => {
    const html = (attrs: string, body: string) => `<html><head><script ${attrs}>${body}</script></head><body></body></html>`;
    expect(appDataSources(html('type="application/json" id="vault-data"', '{"p":{"base":"Projekte.base"}}'))).toEqual({ p: { base: 'Projekte.base' } });
    expect(appDataSources(html("id='vault-data' type='application/json'", '{"t":{"query":"tag:#x","props":["a"]}}'))).toEqual({ t: { query: 'tag:#x', props: ['a'] } });
    expect(appDataSources('<html><body>nothing</body></html>')).toBeNull();
    expect(appDataSources(html('id="vault-data"', '{"p":{"base":"X"}}'))).toBeNull();
    expect(appDataSources(html('type="application/json" id="vault-data"', '{"p":{"base":'))).toBeNull();
    expect(appDataSources(html('type="application/json" id="vault-data"', '{"p":{"fetch":"https://x"}}'))).toBeNull();
  });
});

describe('note of changed values for the live mode', () => {
  it('is short and readable', () => {
    expect(uiChangeNote('Sparrechner', { rate: 300, jahre: 12, __x: 1 })).toBe('„Sparrechner“: rate=300, jahre=12');
    expect(uiChangeNote('Quiz', { a: 'x'.repeat(50), b: [1, 2], c: null })).toBe(`„Quiz“: a=${'x'.repeat(40)}…, b=[1,2], c=–`);
    expect(uiChangeNote('T', Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`k${i}`, i]))).length).toBeLessThanOrEqual(300);
  });
});
