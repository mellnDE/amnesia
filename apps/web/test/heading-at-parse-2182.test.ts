import { describe, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';

vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
const { headingAt } = await import('../src/workspace/copy-link');

/** E2E Q-81 under load: "Link zur Überschrift kopieren" was missing while the editor's parser had not reached the line. */
describe('headingAt parses up to the line itself', () => {
  it('finds a heading in a state whose tree is not parsed yet', () => {
    const doc = 'Text\n'.repeat(2000) + '## Abschnitt Eins\nmehr\n';
    const state = EditorState.create({ doc, extensions: markdown() });
    expect(headingAt(state, doc.indexOf('Abschnitt'))).toBe('Abschnitt Eins');
  });
});

/** E2E Q-81: the menu asked the cursor, not the line under the pointer – with the cursor elsewhere the item was missing. */
describe('the editor menu reads the clicked line', () => {
  it('menuPos takes the position of the target inside the text, nothing outside', async () => {
    const { menuPos } = await import('../src/workspace/EditorMenu');
    const inside = {} as Node;
    const view = { contentDOM: { contains: (n: Node) => n === inside }, posAtDOM: () => 42 } as any;
    expect(menuPos(view, inside)).toBe(42);
    expect(menuPos(view, {} as Node)).toBeNull();
    const broken = { contentDOM: { contains: () => true }, posAtDOM: () => { throw new Error('x'); } } as any;
    expect(menuPos(broken, inside)).toBeNull();
  });
});
