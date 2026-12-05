import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { syntaxTree, ensureSyntaxTree } from '@codemirror/language';
import { markdownEditor, taskToggle } from '../src/index';

const make = (doc: string) => EditorState.create({ doc, extensions: [markdownEditor({ getFiles: () => [] })] });
const nodes = (state: EditorState) => {
  ensureSyntaxTree(state, state.doc.length, 5000);
  const out: string[] = [];
  syntaxTree(state).iterate({ enter: (n) => void out.push(n.name) });
  return out;
};

describe('Q-40: tasks with any status character in the live preview', () => {
  it('- [/] and - [-] are tasks with a checkbox marker', () => {
    expect(nodes(make('- [/] halb')).filter((n) => n === 'Task' || n === 'TaskMarker')).toEqual(['Task', 'TaskMarker']);
    expect(nodes(make('- [-] weg'))).toContain('TaskMarker');
    expect(nodes(make('- [ab] kein Task'))).not.toContain('Task');
    expect(nodes(make('[/] ohne Liste'))).not.toContain('Task');
  });

  it('a click on a done box of any kind opens the task', () => {
    expect(taskToggle(make('- [/] halb'), 2)).toEqual({ changes: { from: 3, to: 4, insert: ' ' } });
    expect(taskToggle(make('- [ ] offen'), 2)).toEqual({ changes: { from: 3, to: 4, insert: 'x' } });
  });
});
