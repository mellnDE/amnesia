import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { markdownKeymap } from '@codemirror/lang-markdown';
import { foldGutter, foldKeymap, indentUnit } from '@codemirror/language';
import { Compartment, EditorSelection, EditorState, Facet, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { continueNumberedTask, formattingKeymapFor } from './commands.js';

/** Personal editor options (settings → Editor); switchable at runtime through `editorPrefs`. */
export interface EditorPrefs {
  lineNumbers: boolean;
  folding: boolean;
  spellcheck: boolean;
  closeBrackets: boolean;
  pairMarkdown: boolean;
  smartLists: boolean;
  indentWithTabs: boolean;
  tabSize: number;
  /** "Eingefügtes HTML in Markdown umwandeln" (2.18.3, Q-169, Obsidian's "Convert pasted HTML to Markdown"). */
  pasteHtmlToMarkdown: boolean;
  /** Shortcut overrides of the editor commands (command id → spec, null = none). */
  hotkeys: Record<string, string | null>;
}

export const DEFAULT_EDITOR_PREFS: EditorPrefs = {
  lineNumbers: false,
  folding: false,
  spellcheck: true,
  closeBrackets: true,
  pairMarkdown: true,
  smartLists: true,
  indentWithTabs: false,
  tabSize: 4,
  pasteHtmlToMarkdown: true,
  hotkeys: {},
};

/**
 * Whether a paste turns the clipboard's HTML into Markdown (Q-169). Off: the HTML is ignored and `text/plain` pasted;
 * files and pictures on the clipboard are still uploaded. Without the prefs extension: on.
 */
export const pasteHtmlToMarkdown = Facet.define<boolean, boolean>({ combine: (v) => v[0] ?? true });

/** Compartment holding the prefs extension of each editor (reconfigure with `prefsExtension`). */
export const editorPrefs = new Compartment();

/** Characters that wrap a selection instead of replacing it ("Markdown-Zeichen paaren"). */
const PAIRS: Record<string, string> = { '*': '*', _: '_', '~': '~~', '=': '==', '`': '`' };

const pairMarkdown = EditorView.inputHandler.of((view, _from, _to, text) => {
  const wrap = PAIRS[text];
  if (!wrap || view.state.readOnly || view.state.selection.ranges.every((r) => r.empty)) return false;
  view.dispatch(
    view.state.changeByRange((r) =>
      r.empty
        ? { changes: { from: r.from, insert: text }, range: EditorSelection.cursor(r.from + text.length) }
        : {
            changes: [
              { from: r.from, insert: wrap },
              { from: r.to, insert: wrap },
            ],
            range: EditorSelection.range(r.from + wrap.length, r.to + wrap.length),
          },
    ),
    { userEvent: 'input.format' },
  );
  return true;
});

export function prefsExtension(p: EditorPrefs): Extension {
  return [
    keymap.of(formattingKeymapFor(p.hotkeys)),
    p.smartLists ? [Prec.highest(keymap.of([{ key: 'Enter', run: continueNumberedTask }])), Prec.high(keymap.of(markdownKeymap))] : [],
    p.closeBrackets ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
    p.pairMarkdown ? pairMarkdown : [],
    p.lineNumbers ? lineNumbers() : [],
    p.folding ? [foldGutter({ openText: '⌄', closedText: '›' }), keymap.of(foldKeymap)] : [],
    indentUnit.of(p.indentWithTabs ? '\t' : ' '.repeat(p.tabSize)),
    EditorState.tabSize.of(p.tabSize),
    pasteHtmlToMarkdown.of(p.pasteHtmlToMarkdown),
    EditorView.contentAttributes.of({ spellcheck: p.spellcheck ? 'true' : 'false', autocorrect: p.spellcheck ? 'on' : 'off' }),
  ];
}
