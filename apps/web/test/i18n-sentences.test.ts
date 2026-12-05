/// <reference types="node" />
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, t } from '@vault/shared';
import { fillNodes } from '../src/components/fill-nodes';

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e: fs.Dirent) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const html = (nodes: ReturnType<typeof fillNodes>) => renderToStaticMarkup(createElement('p', null, ...nodes));

afterEach(() => setLanguage('de'));

describe('whole sentences in the UI (2.18.1, U-7)', () => {
  it('fills placeholders with React nodes and keeps unknown ones', () => {
    expect(html(fillNodes('Du bist als {name} angemeldet.', { name: createElement('strong', null, 'Ada') }))).toBe('<p>Du bist als <strong>Ada</strong> angemeldet.</p>');
    expect(html(fillNodes('{a} und {b}', { a: 'x', b: createElement('code', null, 'y') }))).toBe('<p>x und <code>y</code></p>');
    expect(html(fillNodes('Bleibt {offen}.', {}))).toBe('<p>Bleibt {offen}.</p>');
  });

  it('translates the whole sentence before the nodes are filled in', () => {
    setLanguage('en');
    const key = 'Du bist als {name} angemeldet. Um mit dieser Einladung ein neues Konto anzulegen, melde dich zuerst ab.';
    expect(html(fillNodes(t(key), { name: createElement('strong', null, 'Ada') }))).toBe('<p>You are signed in as <strong>Ada</strong>. To create a new account with this invitation, sign out first.</p>');
  });

  it('has no sentence fragments as translation keys', () => {
    // A key ending in „ or ( or starting with “ or ) is half a sentence glued to a value in JSX.
    const fragments: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/\bt[rn]?\('((?:[^'\\]|\\.)*)'/g)) if (/(„|\()$/.test(m[1]) || /^(“|\))/.test(m[1])) fragments.push(`${path.relative(SRC, file)}: ${m[1]}`);
    }
    expect(fragments).toEqual([]);
  });

  it('formats dates and numbers with the current language, not a fixed de-DE', () => {
    const fixed = sourceFiles(SRC).filter((f) => /toLocale\w*String\('de-DE'/.test(fs.readFileSync(f, 'utf8'))).map((f) => path.relative(SRC, f));
    expect(fixed).toEqual([]);
  });
});
