import { describe, expect, it, vi } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { routeVimHistory, type VimAdapter } from '../src/vim-history';

describe('Q-34: Vim u / Ctrl-R undo with Yjs', () => {
  it('routes undo/redo to the editor’s own undo manager, others keep the default', () => {
    const defaults = { undo: vi.fn(), redo: vi.fn() };
    const adapter: VimAdapter = { commands: { ...defaults, other: vi.fn() } };
    const yjsView = {} as EditorView;
    const plainView = {} as EditorView;
    const um = { undo: vi.fn(), redo: vi.fn() };
    routeVimHistory(adapter, (v) => (v === yjsView ? um : null));
    routeVimHistory(adapter, () => null); // idempotent: the first routing stays
    adapter.commands.undo({ cm6: yjsView });
    adapter.commands.redo({ cm6: yjsView });
    expect(um.undo).toHaveBeenCalledTimes(1);
    expect(um.redo).toHaveBeenCalledTimes(1);
    expect(defaults.undo).not.toHaveBeenCalled();
    adapter.commands.undo({ cm6: plainView });
    expect(defaults.undo).toHaveBeenCalledTimes(1);
  });

  it(':undo / :u and :redo / :red go the same way', () => {
    const ex = new Map<string, (cm: { cm6: EditorView }) => void>();
    const adapter: VimAdapter = { commands: { undo: vi.fn(), redo: vi.fn() } };
    const view = {} as EditorView;
    const um = { undo: vi.fn(), redo: vi.fn() };
    routeVimHistory(adapter, () => um, { defineEx: (name, prefix, fn) => void ex.set(`${name}/${prefix}`, fn) });
    ex.get('undo/u')!({ cm6: view });
    ex.get('redo/red')!({ cm6: view });
    expect(um.undo).toHaveBeenCalledTimes(1);
    expect(um.redo).toHaveBeenCalledTimes(1);
  });

  it('works with the real codemirror-vim adapter (its u calls commands.undo)', async () => {
    const m = await import('@replit/codemirror-vim').catch(() => null);
    if (!m) return;
    const adapter = m.CodeMirror as unknown as VimAdapter;
    expect(typeof adapter.commands.undo).toBe('function');
    const um = { undo: vi.fn(), redo: vi.fn() };
    const view = {} as EditorView;
    routeVimHistory(adapter, (v) => (v === view ? um : null));
    adapter.commands.undo({ cm6: view });
    expect(um.undo).toHaveBeenCalled();
  });
});
