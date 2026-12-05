import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { parseUiSpec } from '@vault/shared';
import { applyTextEdit, fencedBodyAt, viewStateEdit } from '../src/view-blocks';
import { blockWidgets, type ViewBlock } from '../src/blocks';

const note = (body: string, before = '# Titel\n\n') => `${before}\`\`\`vault-ui\n${body}\n\`\`\`\n\nDanach.\n`;
const write = (text: string, line: number, state: Record<string, unknown>) => {
  const e = viewStateEdit(text, line, state);
  return e ? applyTextEdit(text, e) : null;
};

describe('viewStateEdit (2.20, views in notes)', () => {
  it('replaces only the value of "state", the rest keeps its formatting', () => {
    const body = '{\n  "title": "Sparen",\n  "state": { "rate": 100 },\n  "body": [\n    { "type": "slider", "var": "rate", "min": 0, "max": 500 }\n  ]\n}';
    const text = note(body);
    const out = write(text, 2, { rate: 250 })!;
    expect(out).toBe(note(body.replace('{ "rate": 100 }', '{"rate":250}')));
    const spec = parseUiSpec(fencedBody(out, 2));
    expect(spec.ok && spec.spec.state).toEqual({ rate: 250 });
  });

  it('adds "state" as first member with the indentation of the others', () => {
    const body = '{\n  "title": "X",\n  "body": []\n}';
    expect(write(note(body), 2, { a: 1 })).toBe(note('{\n  "state": {"a":1},\n  "title": "X",\n  "body": []\n}'));
  });

  it('adds "state" to a one-line object and to an empty object', () => {
    expect(write(note('{"body": []}'), 2, { a: true })).toBe(note('{"state": {"a":true}, "body": []}'));
    expect(write(note('{}'), 2, { a: 'x' })).toBe(note('{"state": {"a":"x"}}'));
  });

  it('is null when nothing changes or it cannot be done safely', () => {
    const text = note('{"state": {"a":1}, "body": []}');
    expect(viewStateEdit(text, 2, { a: 1 })).toBeNull();
    // Wrong line, not a view block, broken JSON, an array of components, a block that is not closed.
    expect(viewStateEdit(text, 1, { a: 2 })).toBeNull();
    expect(viewStateEdit('```js\n{}\n```\n', 0, { a: 2 })).toBeNull();
    expect(viewStateEdit(note('{"state": {"a":1}, "body": [}'), 2, { a: 2 })).toBeNull();
    expect(viewStateEdit(note('[{"type":"text","text":"x"}]'), 2, { a: 2 })).toBeNull();
    expect(viewStateEdit('```vault-ui\n{"body":[]}\n', 0, { a: 2 })).toBeNull();
    // Too large for the limit of kept state.
    expect(viewStateEdit(text, 2, { a: 'x'.repeat(70_000) })).toBeNull();
  });

  it('ignores "state" inside nested values and strings', () => {
    const body = '{"body": [{"type": "text", "text": "\\"state\\": no", "state": 1}], "state": {"n": 1}}';
    const out = write(note(body), 2, { n: 2 })!;
    expect(out).toContain('"state": 1}], "state": {"n":2}}');
  });

  it('finds the block by its line among several blocks, keeps CRLF and list indentation', () => {
    const text = '```vault-ui\n{"state":{"a":1},"body":[]}\n```\n\n- Punkt\n  ```vault-ui\n  {"state":{"a":1},"body":[]}\n  ```\n';
    const out = write(text, 5, { a: 9 })!;
    expect(out).toBe(text.replace('  {"state":{"a":1}', '  {"state":{"a":9}'));
    const crlf = '# T\r\n```vault-ui\r\n{\r\n  "body": []\r\n}\r\n```\r\n';
    expect(write(crlf, 1, { b: 2 })).toBe('# T\r\n```vault-ui\r\n{\r\n  "state": {"b":2},\r\n  "body": []\r\n}\r\n```\r\n');
  });

  it('respects the fence length (a longer fence holds ``` lines)', () => {
    const text = '````vault-ui\n{"body":[],"description":"x"}\n```\n{"state":{}}\n````\n';
    expect(fencedBodyAt(text, 0)).toEqual({ from: 13, to: text.length - 6 });
    expect(viewStateEdit(text, 0, { a: 1 })).toBeNull();
  });
});

describe('view blocks in the live preview (2.20)', () => {
  const widgets = (doc: string, anchor = doc.length) => {
    const state = EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ mountView: () => ({ update: () => {}, destroy: () => {} }) })] });
    const out: (ViewBlock & { from: number; to: number })[] = [];
    for (const d of state.facet(EditorView.decorations)) {
      if (typeof d === 'function') continue;
      (d as DecorationSet).between(0, state.doc.length, (from, to, v) => {
        const b = (v.spec.widget as { block?: ViewBlock } | undefined)?.block;
        if (b) out.push({ ...b, from, to });
      });
    }
    return out;
  };
  const doc = '# T\n\n```vault-ui\n{"body":[]}\n```\n\n```vault-app\n<h1>Spiel</h1>\n```\n\n```vault-ui\n{"body":[\n\nEnde';

  it('closed ```vault-ui / ```vault-app blocks become cards with their source and line; an open fence stays code', () => {
    expect(widgets(doc).map(({ kind, source, line }) => ({ kind, source, line }))).toEqual([
      { kind: 'ui', source: '{"body":[]}', line: 2 },
      { kind: 'app', source: '<h1>Spiel</h1>', line: 6 },
    ]);
  });

  it('the cursor in a block shows its source', () => {
    expect(widgets(doc, doc.indexOf('body') + 1).map((w) => w.kind)).toEqual(['app']);
  });

  it('other fences stay code', () => {
    expect(widgets('```json\n{}\n```\n\nx')).toEqual([]);
  });
});

function fencedBody(text: string, line: number): string {
  const b = fencedBodyAt(text, line)!;
  return text.slice(b.from, b.to);
}
