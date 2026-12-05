import { describe, expect, it } from 'vitest';
import type { EditorView } from '@codemirror/view';
import { getCommands } from '../src/workspace/commands';
import { editorViews } from '../src/workspace/editors';
import type { WorkspaceStore } from '../src/workspace/store';

/** Q-12 (2.18.2): commands that change the open note are not offered while its password protection is locked. */
describe('writing commands respect the lock of the open note (Q-12)', () => {
  const store = (path: string, locked: boolean) =>
    ({
      getState: () => ({
        activePath: () => path,
        perms: { write: true },
        vault: { id: 'v' },
        lockOf: () => ({ applying: [], write: locked, read: false, next: null }),
        closedTabs: [],
        canGo: () => false,
        isReadMode: () => false,
      }),
    }) as unknown as WorkspaceStore;
  const ids = (s: WorkspaceStore) => getCommands(s).map((c) => c.id);

  it('hides editing, highlights, table of contents and base edits of a locked note', () => {
    editorViews.set('Notiz.md', {} as EditorView);
    try {
      const open = ids(store('Notiz.md', false));
      expect(open).toEqual(expect.arrayContaining(['toc.insert', 'highlight.remove', 'base.insert']));
      const locked = ids(store('Notiz.md', true));
      for (const id of ['toc.insert', 'highlight.remove', 'base.insert']) expect(locked).not.toContain(id);
      expect(locked.some((id) => id.startsWith('editor.') || id.startsWith('format.'))).toBe(false);
      // Reading and navigating stay.
      expect(locked).toEqual(expect.arrayContaining(['history', 'export.page', 'search']));
      expect(ids(store('Tabelle.base', true))).not.toContain('base.item.add');
      expect(ids(store('Tabelle.base', false))).toContain('base.item.add');
    } finally {
      editorViews.delete('Notiz.md');
    }
  });
});

/** Q-107 (2.18.2): opened from the ribbon, the palette gave the focus back to the button – editor commands now focus the editor. */
describe('editor commands from the palette focus the editor (Q-107)', () => {
  it('runs the command on the view and focuses it afterwards', async () => {
    const { EditorState } = await import('@codemirror/state');
    let focused = 0;
    const view = {
      state: EditorState.create({ doc: 'Zeile eins\nZeile zwei' }),
      dispatch(this: { state: any }, ...specs: any[]) {
        const tr = specs[0]?.state ? specs[0] : this.state.update(...specs);
        this.state = tr.state;
      },
      dom: { isConnected: true },
      focus: () => void focused++,
    } as unknown as EditorView;
    editorViews.set('Notiz.md', view);
    try {
      const store = {
        getState: () => ({
          activePath: () => 'Notiz.md',
          perms: { write: true },
          vault: { id: 'v' },
          lockOf: () => ({ applying: [], write: false, read: false, next: null }),
          closedTabs: [],
          canGo: () => false,
          isReadMode: () => false,
        }),
      } as unknown as WorkspaceStore;
      const cmds = getCommands(store);
      const editor = cmds.filter((c) => c.editor);
      expect(editor.length).toBeGreaterThan(10);
      for (const c of editor) {
        (view as any).state = EditorState.create({ doc: 'Zeile eins\nZeile zwei' });
        const before = focused;
        try {
          c.run();
        } catch {
          // The stand-in view lacks DOM measuring – the focus still has to follow.
        }
        expect(focused, c.id).toBeGreaterThan(before);
      }
    } finally {
      editorViews.delete('Notiz.md');
    }
  });
});

/** S-67 (2.18.2): "Bild erzeugen …" takes the selection of the note – not offered for a read-protected note, also unlocked. */
describe('picture from a read-protected note (S-67)', () => {
  it('hides ai.image for a note under a read protection', async () => {
    const { useApp } = await import('../src/lib/store');
    const prev = useApp.getState();
    useApp.setState({ user: { isAdmin: true, capabilities: [], disabled: false } as any, info: { ...(prev.info as any), aiEnabled: true } });
    editorViews.set('Notiz.md', {} as EditorView);
    try {
      const store = (lockRead: boolean) =>
        ({
          getState: () => ({
            activePath: () => 'Notiz.md',
            perms: { write: true },
            vault: { id: 'v' },
            protectionsLoaded: true,
            lockOf: () => ({ applying: lockRead ? [{ lockRead: true }] : [], write: false, read: false, next: null }),
            closedTabs: [],
            canGo: () => false,
            isReadMode: () => false,
          }),
        }) as unknown as WorkspaceStore;
      expect(getCommands(store(false)).map((c) => c.id)).toContain('ai.image');
      expect(getCommands(store(true)).map((c) => c.id)).not.toContain('ai.image');
    } finally {
      editorViews.delete('Notiz.md');
      useApp.setState({ user: prev.user, info: prev.info });
    }
  });
});

/** Tester W4-A (Q-121/Q-115): F2 / "Aktuelle Datei umbenennen" on a locked file gives the hint, no dialog. */
describe('renaming the current file while it is locked', () => {
  it('does not open the rename dialog', () => {
    let renamed = 0;
    const store = (locked: boolean) =>
      ({
        getState: () => ({
          activePath: () => 'Notiz.md',
          perms: { write: true },
          vault: { id: 'v' },
          lockOf: () => ({ applying: [], write: locked, read: false, next: null }),
          closedTabs: [],
          canGo: () => false,
          isReadMode: () => false,
          rename: () => void renamed++,
        }),
      }) as unknown as WorkspaceStore;
    getCommands(store(true)).find((c) => c.id === 'file.rename')!.run();
    expect(renamed).toBe(0);
    getCommands(store(false)).find((c) => c.id === 'file.rename')!.run();
    expect(renamed).toBe(1);
  });
});
