import { describe, expect, it } from 'vitest';
import { droppedKind } from '../src/index';

describe('Q-100: what was dragged out of the file tree', () => {
  const files = ['Ziel.md', 'Projekte/Plan.md', 'v1.2/x.md'];
  it('takes the type the tree sends', () => {
    expect(droppedKind('Ziel.md', 'file', [])).toBe('file');
    expect(droppedKind('Projekte', 'folder', files)).toBe('folder');
  });
  it('without it: the file list, also while it is being updated', () => {
    expect(droppedKind('Ziel.md', '', files)).toBe('file');
    // Not (yet) in the list: a note/attachment is still a file.
    expect(droppedKind('Neu.md', '', files)).toBe('file');
    expect(droppedKind('Projekte', '', files)).toBe('folder');
    expect(droppedKind('v1.2', '', files)).toBe('folder');
    expect(droppedKind('Leer', '', files)).toBe('folder');
  });
});

describe('Q-100 (review): files out of another vault’s tree', () => {
  const data = (d: Record<string, string>) => (t: string) => d[t] ?? '';
  const opts = { getFiles: () => ['Ziel.md'], vaultId: 'v1' };
  it('links only with the editor’s vault id; another vault gives no (dead) link', async () => {
    const { treeDrop } = await import('../src/index');
    expect(treeDrop(data({ 'application/x-vault-id': 'v1', 'application/x-vault-type': 'file' }), 'Neu.md', opts)).toBe('file');
    expect(treeDrop(data({ 'application/x-vault-id': 'v2', 'application/x-vault-type': 'file' }), 'Ziel.md', opts)).toBe('foreign');
    // Without a vault id (older tree, other sender): only the file list decides.
    expect(treeDrop(data({ 'application/x-vault-type': 'file' }), 'Neu.md', opts)).toBe('folder');
    expect(treeDrop(data({}), 'Ziel.md', opts)).toBe('file');
    expect(treeDrop(data({ 'application/x-vault-id': 'v1', 'application/x-vault-type': 'file' }), 'Neu.md', { getFiles: () => [] })).toBe('folder');
  });
});
