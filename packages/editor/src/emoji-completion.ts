import { type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { type EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
// Direct import while packages/shared/src/index.ts is updated separately; identical to '@vault/shared'.
import { lookupEmoji, searchEmojis } from '../../shared/src/emoji-data.js';

export interface EmojiCompletion extends Completion {
  emoji?: string;
}

const EMOJI_QUERY_RE = /(?:^|[\s([{"'„»]):([a-zA-Z0-9_+\-äöüß]{0,32})$/;
const EMOJI_AUTOREPLACE_RE = /(?:^|[\s([{"'„»]):([a-zA-Z0-9_+\-]{1,32})$/;

const NON_PROSE_NODES = new Set([
  'CodeText',
  'CodeMark',
  'CodeBlock',
  'URL',
  'Autolink',
  'Frontmatter',
  'FrontMatter',
  'YAML',
  'HTMLBlock',
  'HTMLTag',
  'Comment',
  'CommentBlock',
  'InlineMath',
  'MathBlock',
]);

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;

function inFrontmatterLines(state: EditorState, pos: number): boolean {
  const first = state.doc.line(1);
  if (first.text.trimEnd() !== '---' || pos <= first.from) return false;
  for (let i = 2; i <= Math.min(state.doc.lines, 2000); i++) {
    const line = state.doc.line(i);
    if (/^(---|\.\.\.)\s*$/.test(line.text)) return pos <= line.to;
  }
  return false;
}

function hasNonProseAncestor(node: SyntaxNode | null, pos: number): boolean {
  for (let n = node; n; n = n.parent) {
    if (n.name === 'InlineCode') {
      if (n.from < pos && pos < n.to) return true;
      continue;
    }
    if (n.name === 'FencedCode') {
      if (n.from < pos && (pos < n.to || n.getChildren('CodeMark').length < 2)) return true;
      continue;
    }
    if (n.name === 'CodeMark') {
      if (n.from < pos && pos < n.to) return true;
      continue;
    }
    if (NON_PROSE_NODES.has(n.name) && n.from <= pos && pos <= n.to) return true;
  }
  return false;
}

/**
 * Returns true when `pos` is inside code, URLs, math, HTML, comments, or YAML frontmatter
 * where emoji autocomplete and `:code:` auto-replacement should be suppressed.
 */
export function isNonProsePosition(state: EditorState, pos: number): boolean {
  if (inFrontmatterLines(state, pos)) return true;
  const tree = syntaxTree(state);
  return hasNonProseAncestor(tree.resolveInner(pos, -1), pos);
}

function inUnclosedBackticksOnLine(lineBeforeColon: string): boolean {
  return ((lineBeforeColon.match(/`/g)?.length ?? 0) % 2) === 1;
}

function hasUrlSchemeOnLine(lineBeforeColon: string): boolean {
  return /(?:https?|mailto|ftp):\S*$/.test(lineBeforeColon);
}

/**
 * Discord/Teams/Slack-style `:query` autocomplete source for Markdown prose.
 */
export function emojiCompletion(ctx: CompletionContext): CompletionResult | null {
  if (isNonProsePosition(ctx.state, ctx.pos)) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  const before = line.text.slice(0, ctx.pos - line.from);
  const m = EMOJI_QUERY_RE.exec(before);
  if (!m) return null;

  const query = m[1];
  const colonPos = ctx.pos - query.length - 1;
  const lineBeforeColon = before.slice(0, colonPos - line.from);
  if (inUnclosedBackticksOnLine(lineBeforeColon) || hasUrlSchemeOnLine(lineBeforeColon)) return null;
  if (isNonProsePosition(ctx.state, colonPos)) return null;

  const entries = searchEmojis(query, 15);
  if (!entries.length) return null;

  return {
    from: colonPos,
    filter: false,
    options: entries.map(
      (entry): EmojiCompletion => ({
        label: `:${entry.code}:`,
        type: 'emoji',
        emoji: entry.emoji,
        apply: entry.emoji,
      }),
    ),
  };
}

/**
 * Replaces a completed `:shortcode:` directly with its Unicode emoji when the user types the closing `:`.
 */
export const emojiAutoReplace = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== ':' || from !== to || view.state.readOnly) return false;
  if (isNonProsePosition(view.state, from)) return false;

  const line = view.state.doc.lineAt(from);
  const before = line.text.slice(0, from - line.from);
  const m = EMOJI_AUTOREPLACE_RE.exec(before);
  if (!m) return false;

  const code = m[1];
  const replaceFrom = from - code.length - 1;
  const lineBeforeColon = before.slice(0, replaceFrom - line.from);
  if (inUnclosedBackticksOnLine(lineBeforeColon) || hasUrlSchemeOnLine(lineBeforeColon)) return false;
  if (isNonProsePosition(view.state, replaceFrom)) return false;

  const emoji = lookupEmoji(code);
  if (!emoji) return false;

  view.dispatch({
    changes: { from: replaceFrom, to, insert: emoji },
    selection: { anchor: replaceFrom + emoji.length },
    userEvent: 'input.complete',
  });
  return true;
});
