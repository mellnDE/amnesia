/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 2.19, Q-209 rest: in the version history at 320 px (German) the switch "Vorschau | Quelltext | Änderungen" wrapped
 * inside itself. Up to 360 px the dialog has less inner space and the switch's buttons less padding, and the switch
 * does not wrap (measured in Chrome: 222 px switch in a 275 px toolbar with the 36 px restore button; before 242 px
 * in 258 px, two lines). Desktop and wider phones unchanged.
 */

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'src/styles.css'), 'utf8');
const flat = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');

/** Body of the last `@media <query> { … }` (nested rules included). */
function media(query: string): string {
  const at = CSS.lastIndexOf(`@media ${query} {`);
  expect(at, query).toBeGreaterThanOrEqual(0);
  let depth = 0;
  for (let i = CSS.indexOf('{', at); i < CSS.length; i++) {
    if (CSS[i] === '{') depth++;
    else if (CSS[i] === '}' && --depth === 0) return flat(CSS.slice(CSS.indexOf('{', at) + 1, i));
  }
  throw new Error('unclosed @media');
}

describe('Q-209 rest: the history switch stays one line at 320 px', () => {
  it('up to 360 px: less inner space, no wrap inside the switch', () => {
    const narrow = media('(max-width: 360px)');
    expect(narrow).toContain('.history-modal > .modal-body { padding-left: 12px; padding-right: 12px; }');
    expect(narrow).toContain('.history-modal .split-toolbar > .segmented { flex: none; flex-wrap: nowrap; }');
    expect(narrow).toContain('.history-modal .split-toolbar > .segmented button { padding-left: 6px; padding-right: 6px; }');
  });

  it('only there: the switch and the dialog elsewhere as before', () => {
    expect(flat(CSS)).toContain('.segmented button { display: inline-flex; align-items: center; gap: 5px; border: 0; background: transparent; color: var(--text-muted); font: inherit; font-size: 12.5px; line-height: 1.4; padding: 4px 10px;');
    expect(flat(CSS)).toContain('.modal-body { padding: 18px; }');
    const outside = flat(CSS.replace(/@media \(max-width: 360px\) \{[\s\S]*?\n\}/g, ''));
    expect(outside).not.toContain('.history-modal .split-toolbar > .segmented');
  });
});
