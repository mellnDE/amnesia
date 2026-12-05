import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { replaceBlockRef } from '../src/workspace/block-ref';

/** 2.19 U-L, review findings: a block id that could not be written; links in properties for keyboard and middle click. */

function fakeView(doc: string) {
  const view = {
    state: EditorState.create({ doc }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
  };
  return view;
}

describe('replaceBlockRef', () => {
  it('another id: the inserted links follow it (wikilink and Markdown link with its label)', () => {
    const v = fakeView('a [[Ziel#^abc123]] b [Ziel > ^abc123](Ziel.md#^abc123) c [[X#^abc1234]]');
    expect(replaceBlockRef(v as never, 'abc123', 'pkt')).toBe(2);
    expect(v.state.doc.toString()).toBe('a [[Ziel#^pkt]] b [Ziel > ^pkt](Ziel.md#^pkt) c [[X#^abc1234]]');
  });

  it('not written: the links point to the note instead of a missing block', () => {
    const v = fakeView('a [[Ziel#^abc123]] b [Ziel > ^abc123](Ziel.md#^abc123)');
    expect(replaceBlockRef(v as never, 'abc123', null)).toBe(2);
    expect(v.state.doc.toString()).toBe('a [[Ziel]] b [Ziel](Ziel.md)');
  });

  it('the link is gone meanwhile: nothing changed, 0 (the toast then says the link leads nowhere)', () => {
    const v = fakeView('anders');
    expect(replaceBlockRef(v as never, 'abc123', null)).toBe(0);
    expect(v.state.doc.toString()).toBe('anders');
  });
});

describe('PropertyLinks', () => {
  it('a group with real app addresses (middle click) and an edit button for keyboard and screen readers', async () => {
    vi.doMock('../src/lib/connection', () => ({ api: { baseUrl: '', syncToken: '' }, IS_NATIVE: false, isRemoteMode: () => false }));
    const state = { vault: { id: 'v1' }, resolver: (t: string) => (t === 'Ziel' ? 'Ordner/Ziel.md' : null), activePath: () => 'Hier.md' };
    vi.doMock('../src/workspace/store', async (orig) => ({
      ...(await orig<object>()),
      useWorkspace: (sel: (s: typeof state) => unknown) => sel(state),
      useWorkspaceStore: () => ({ getState: () => state }),
    }));
    const { PropertyLinks } = await import('../src/workspace/Properties');
    const { propertyParts } = await import('../src/workspace/property-links');
    const parts = propertyParts('siehe [[Ziel]] und [[Fehlt]]')!;
    const html = renderToStaticMarkup(createElement(PropertyLinks, { name: 'notiz', parts, readOnly: false, onEdit: () => {} }));
    expect(html).toContain('role="group" aria-label="notiz"');
    expect(html).toContain('<a href="#/vault/v1/Ordner%2FZiel.md" class="internal-link">Ziel</a>');
    expect(html).toContain('class="internal-link is-unresolved">Fehlt</a>');
    const { t } = await import('@vault/shared');
    expect(html).toContain(`<button type="button" class="icon-btn small property-links-edit" aria-label="${t('{name} bearbeiten', { name: 'notiz' })}"`);
    expect(html).not.toContain('tabindex');
    // Read-only: links, no edit button.
    expect(renderToStaticMarkup(createElement(PropertyLinks, { name: 'notiz', parts, readOnly: true, onEdit: () => {} }))).not.toContain('property-links-edit');
    vi.doUnmock('../src/workspace/store');
    vi.doUnmock('../src/lib/connection');
  });
});
