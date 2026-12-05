import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '@vault/shared';
import { columnName, fileMeta, formatSize, looksLikeHeader, noPreviewText, safeTabType, toneOf, typeLabel } from '../src/screens/ai/preview/kinds';
import { codeLines } from '../src/screens/ai/preview/highlight';
import { clampZoom, pageAt } from '../src/screens/ai/preview/pdf-logic';

/** 2.23, Paket C: the logic of the file preview (chips, tables, code lines, PDF zoom). */

afterEach(() => setLanguage('de'));

describe('file kinds', () => {
  it('names types and colours like the chips', () => {
    expect(typeLabel({ name: 'Umsatz.xlsx' })).toBe('Excel-Tabelle');
    expect(typeLabel({ name: 'Bericht.docx' })).toBe('Word-Dokument');
    expect(typeLabel({ name: 'analyse.py' })).toBe('Python');
    expect(typeLabel({ name: 'index.html' })).toBe('HTML');
    expect(typeLabel({ name: 'Angebot_2019.doc' })).toBe('Word 97–2003');
    expect(typeLabel({ name: 'x.tsv' })).toBe('TSV');
    expect(typeLabel({ name: 'Seite – example.org', mime: 'text/html', kind: 'text' })).toBe('Webseite');
    expect(typeLabel({ name: 'paket.zip' })).toBe('Archiv');
    expect(typeLabel({ name: 'x.bin' })).toBe('BIN-Datei');
    expect(toneOf({ name: 'a.csv' })).toBe('csv');
    expect(toneOf({ name: 'a.md' })).toBe('code');
    expect(toneOf({ name: 'a.ppt' })).toBe('pptx');
    expect(toneOf({ name: 'a.zip' })).toBe('other');
    expect(toneOf({ name: 'Handbuch.pdf', mime: 'application/pdf', kind: 'text' })).toBe('pdf');
  });

  it('formats sizes and the second line', () => {
    expect(formatSize(112)).toBe('112 B');
    expect(formatSize(253_952)).toBe('248 KB');
    expect(formatSize(1_258_291)).toBe('1,2 MB');
    expect(fileMeta({ name: 'daten.csv', size: 88_064 })).toBe('CSV · 86 KB');
    expect(fileMeta({ name: 'daten.csv', size: 0 })).toBe('CSV');
    setLanguage('en');
    expect(typeLabel({ name: 'Umsatz.xlsx' })).toBe('Excel spreadsheet');
  });

  it('explains a missing preview', () => {
    expect(noPreviewText('legacy', { name: 'Angebot.doc' }).text).toContain('alten Word-Format (.doc)');
    expect(noPreviewText('legacy', { name: 'Angebot.doc' }).tip).toContain('als .docx speichern');
    expect(noPreviewText('too-large', { name: 'x.xlsx' }).text).toContain('zu groß');
  });

  it('opens only harmless types in a new tab (no HTML or SVG from a blob in our origin)', () => {
    expect(safeTabType({ name: 'a.pdf' })).toBe('application/pdf');
    expect(safeTabType({ name: 'a.html' })).toBe('text/plain;charset=utf-8');
    expect(safeTabType({ name: 'a.svg' })).toBe('text/plain;charset=utf-8');
    expect(safeTabType({ name: 'a.png' })).toBe('image/png');
    expect(safeTabType({ name: 'a.docx' })).toBeNull();
  });

  it('names columns like a spreadsheet and finds a header row', () => {
    expect([0, 25, 26, 51, 52, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'BA', 'ZZ', 'AAA']);
    expect(looksLikeHeader([['Monat', 'Umsatz'], ['Januar', '5']], [[], [1]])).toBe(true);
    expect(looksLikeHeader([['1', '2'], ['3', '4']], [[0, 1], [0, 1]])).toBe(false);
    expect(looksLikeHeader([['a', 'a'], ['b', '1']], [[], [1]])).toBe(false);
  });
});

describe('code lines', () => {
  it('keeps spans across line breaks and escapes the text', () => {
    const lines = codeLines('x = """a\n<b>"""\nprint(x)', 'python');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^x = <span class="hljs-string">"""a<\/span>$/);
    expect(lines[1]).toBe('<span class="hljs-string">&lt;b&gt;"""</span>');
    expect(lines[2]).toContain('print');
    for (const l of lines) expect((l.match(/<span/g) ?? []).length).toBe((l.match(/<\/span>/g) ?? []).length);
  });

  it('shows unknown languages as escaped plain text', () => {
    expect(codeLines('<script>\r\n&', '')).toEqual(['&lt;script&gt;', '&amp;']);
    expect(codeLines('a', 'gibtsnicht')).toEqual(['a']);
  });
});

describe('pdf zoom and pages', () => {
  it('steps the zoom and finds the page at a scroll position', () => {
    expect(clampZoom(1, 1)).toBe(1.25);
    expect(clampZoom(1, -1)).toBe(0.75);
    expect(clampZoom(3, 1)).toBe(3);
    expect(clampZoom(0.5, -1)).toBe(0.5);
    expect(pageAt([0, 800, 1600], 0)).toBe(0);
    expect(pageAt([0, 800, 1600], 900)).toBe(1);
    expect(pageAt([0, 800, 1600], 99_999)).toBe(2);
  });
});

describe('preview slots', () => {
  it('closes the preview when the last slot goes (another page): it must not come back with the next slot', async () => {
    const { registerSlot, usePreview } = await import('../src/screens/ai/preview/store');
    const target = { source: 'file' as const, id: 'f1', name: 'Bericht.docx', size: 10 };
    const dropA = registerSlot('a');
    const dropB = registerSlot('b');
    usePreview.setState({ target });
    dropB();
    expect(usePreview.getState().target).toEqual(target);
    dropA();
    expect(usePreview.getState().target).toBeNull();
    registerSlot('c')();
  });
});
