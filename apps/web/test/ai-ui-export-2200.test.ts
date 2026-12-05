/// <reference types="node" />
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage } from '@vault/shared';
import { APP_SANDBOX_CSP } from '../../server/src/routes/app-sandbox';
import { appDocument, buildExportHtml, escapeHtml, EXPORT_APP_CSP, EXPORT_CSP, scriptJson, themeCss } from '../src/screens/ai/ui/export-build';
import { chartTree, mdBlocks, mdInline, type VNode } from '../src/screens/ai/ui/export-runtime';
import { keptState } from '../src/screens/ai/ui/kept-state';

/** 2.20 extras 4 and 6: the HTML export of views and mini apps, and kept values across versions. */

beforeAll(() => setLanguage('de'));

const theme = { light: { '--bg': '#fff', '--accent': '#7c3aed' }, dark: { '--bg': '#1e1e24', '--accent': '#a78bfa' } };
const count = (n: VNode, tag: string): number => (n.tag === tag ? 1 : 0) + (n.kids ?? []).reduce((s, k) => s + count(k, tag), 0);
const texts = (n: VNode): string[] => [...(n.text !== undefined ? [n.text] : []), ...(n.kids ?? []).flatMap(texts)];

describe('the runtime: Markdown', () => {
  it('knows bold, italic, code and lists, and keeps everything else as text', () => {
    expect(mdInline('**fett** und *schräg* mit `code`')).toEqual([
      { t: 'b', v: 'fett' },
      { t: 'text', v: ' und ' },
      { t: 'i', v: 'schräg' },
      { t: 'text', v: ' mit ' },
      { t: 'code', v: 'code' },
    ]);
    expect(mdInline('<script>alert(1)</script>')).toEqual([{ t: 'text', v: '<script>alert(1)</script>' }]);
    expect(mdInline('[Link](javascript:alert(1))')).toEqual([{ t: 'text', v: 'Link' }]);
    expect(mdInline('snake_case_name')).toEqual([{ t: 'text', v: 'snake_case_name' }]);
    const blocks = mdBlocks('# Titel\n\nErster Satz\nzweite Zeile\n\n- a\n- b\n\n1. x\n\n```\n<b>roh</b>\n```');
    expect(blocks.map((b) => b.t)).toEqual(['h', 'p', 'ul', 'ol', 'code']);
    expect(blocks[1]).toEqual({ t: 'p', v: [{ t: 'text', v: 'Erster Satz zweite Zeile' }] });
    expect(blocks[2]).toMatchObject({ items: [[{ t: 'text', v: 'a' }], [{ t: 'text', v: 'b' }]] });
    expect(blocks[4]).toEqual({ t: 'code', v: '<b>roh</b>' });
  });
});

describe('the runtime: charts', () => {
  const fmt = (v: unknown) => String(v);
  it('draws bars, lines and pies with values as tooltips', () => {
    const bar = chartTree('bar', ['a', 'b', 'c'], [{ label: 'S', values: [1, 2, 3] }], fmt);
    expect(bar.tag).toBe('svg');
    expect(count(bar, 'rect')).toBe(3);
    expect(texts(bar)).toContain('b · S: 2');
    const line = chartTree('area', undefined, [{ values: [1, 4, 2] }, { values: [0, 1, 1] }], fmt);
    expect(count(line, 'polyline')).toBe(2);
    expect(count(line, 'polygon')).toBe(2);
    const pie = chartTree('pie', ['x', 'y'], [{ values: [1, 3] }], fmt);
    expect(count(pie, 'path')).toBe(2);
    expect(texts(pie)).toContain('y: 3 (75 %)');
    const scatter = chartTree('scatter', [1, 5, 2], [{ values: [3, 2, 1] }], fmt);
    expect(count(scatter, 'circle')).toBe(3);
    // Text of the model goes into text nodes only.
    const evil = chartTree('bar', ['<img src=x onerror=alert(1)>'], [{ values: [1] }], fmt);
    expect(JSON.stringify(evil)).not.toMatch(/"onerror"/);
  });
});

describe('the export file', () => {
  const spec = JSON.stringify({ title: 'Rechner </script><script>alert(1)</script>', state: { a: 1 }, body: [{ type: 'slider', var: 'a', min: 0, max: 5 }] });

  it('a view: CSP, payload, runtime and theme in one file', () => {
    const html = buildExportHtml({ kind: 'ui', title: 'Rechner <b>', source: spec, state: { a: 3, __data: { umsatz: 12 } }, runtime: 'var x = "</script>"; // <!-- x\n//# sourceMappingURL=export-runtime-x.js.map', theme, lang: 'de', date: '3.11.2026' });
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${EXPORT_CSP}">`);
    expect(EXPORT_CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:");
    expect(html).toContain('<title>Rechner &lt;b&gt;</title>');
    // Only the two scripts of the file end their elements.
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html).toContain('var x = "<\\/script>"');
    expect(html).not.toContain('sourceMappingURL');
    const payload = JSON.parse(/<script type="application\/json" id="vault-export">([\s\S]*?)<\/script>/.exec(html)![1]);
    expect(payload).toEqual({ kind: 'ui', source: spec, state: { a: 3 }, data: { umsatz: 12 }, lang: 'de' });
    expect(html).toContain('@media (prefers-color-scheme: dark){:root{color-scheme:dark;--bg:#1e1e24;--accent:#a78bfa}}');
    expect(html).not.toMatch(/https?:\/\//);
    expect(() => buildExportHtml({ kind: 'ui', title: 'x', source: spec, theme, lang: 'de', date: '' })).toThrow();
  });

  it('a mini app: sandboxed srcdoc frame with the sandbox CSP and a vault shim', () => {
    const app = '<!doctype html><html><head><title>Zähler</title></head><body><p id="n"></p><script>vault.send({n:1})</script></body></html>';
    const html = buildExportHtml({ kind: 'app', title: 'Zähler', source: app, state: { app: { n: 5 } }, theme, lang: 'de', date: 'heute' });
    expect(html).toMatch(/<iframe class="iu-frame" title="Zähler" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="/);
    expect(html).not.toContain('allow-same-origin');
    // The app's markup only inside the (escaped) attribute.
    expect(html).not.toContain('<p id="n">');
    expect(html).toContain(escapeHtml('<p id="n">'));
    const doc = appDocument(app, { state: { n: 5 }, theme });
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<title>'));
    expect(doc).toContain('var saved={"n":5}');
    expect(doc).toContain('Im Export nicht verfügbar');
    expect(doc).toContain('RTCPeerConnection');
    // A fragment gets a document of its own.
    expect(appDocument('<p>x</p>', { theme }).startsWith('<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"')).toBe(true);
  });

  it('keeps the frame CSP in step with the sandbox route (minus what a meta tag cannot carry)', () => {
    const route = APP_SANDBOX_CSP.split('; ').filter((d) => !/^(sandbox|frame-ancestors)\b/.test(d));
    expect(EXPORT_APP_CSP.split('; ')).toEqual(route);
  });

  it('escapes JSON for scripts and drops theme values that could leave their rule', () => {
    expect(scriptJson({ a: '</script>\u2028' })).toBe('{"a":"\\u003c/script>\\u2028"}');
    expect(themeCss({ '--a': 'red', '--b': 'red;} body{display:none', 'color': 'blue', '--c': '' })).toBe('--a:red');
  });
});

describe('versions keep values', () => {
  it('keeps only values whose variables the version still has', () => {
    const spec = { state: { a: 1 }, computed: {}, body: [{ type: 'card' as const, children: [{ type: 'slider' as const, var: 'b', min: 0, max: 1 }] }] };
    expect(keptState({ a: 5, b: 0.5, gone: 3 }, spec)).toEqual({ a: 5, b: 0.5 });
    expect(keptState(undefined, spec)).toBeUndefined();
  });
});

describe('wiring', () => {
  it('bundles the runtime as its own script and imports the shared modules directly', () => {
    const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/screens/ai/ui/export-html.ts'), 'utf8');
    expect(src).toContain("from './export-runtime?worker&url'");
    const rt = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/screens/ai/ui/export-runtime.ts'), 'utf8');
    expect(rt).not.toMatch(/\.(innerHTML|outerHTML|insertAdjacentHTML)\b/);
    expect(rt).not.toContain("from '@vault/shared'");
  });
});
