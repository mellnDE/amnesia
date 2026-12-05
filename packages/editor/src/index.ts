import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, completionStatus, startCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { bracketMatching, indentOnInput, syntaxHighlighting, syntaxTree, HighlightStyle } from '@codemirror/language';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorState, Facet, Prec, StateField, Transaction, type Extension } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, highlightActiveLine, keymap, placeholder as placeholderExt, rectangularSelection, runScopeHandlers } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { basename, noteTitle, t as tr } from '@vault/shared';
import { indentList } from './list-indent.js';
import { listHang, listHangTheme } from './list-hang.js';
import { HIGHLIGHT_COLORS, blockIdInsertion, encodeHref, findOutlineBlock, newBlockId, noteOutline, type NoteOutline, type OutlineBlock } from '@vault/markdown';
import { anyTaskList, livePreview, type LivePreviewOptions } from './live-preview.js';
import { spaceRuns } from './space-runs.js';
import { ghostTextExtension, type GhostTextOptions } from './ghost-text.js';
import { readOnlyGuard } from './read-only.js';
import { tableUndoGroups } from './table-widget.js';
import { defaultFileLink, isEmbeddable, linkInsertText } from './file-links.js';
import { armPlainPaste, imageSourcesToFiles, planPaste, takePlainPaste, type ClipboardLike } from './paste.js';
import { emojiAutoReplace, emojiCompletion, type EmojiCompletion } from './emoji-completion.js';

export { emojiAutoReplace, emojiCompletion, isNonProsePosition, type EmojiCompletion } from './emoji-completion.js';

export { defaultFileLink, encodeHref, fileLink, isEmbeddable, isImagePath, linkInsertText, type FileLinkOptions } from './file-links.js';

export { anyTaskList, livePreview, refreshLivePreview, taskToggle } from './live-preview.js';
export { mathPreview } from './math.js';
export { mountMermaid, renderMermaid, renderMermaidIn } from './mermaid.js';
import { mathSyntax } from '@vault/markdown';
export { readOnlyBypass, readOnlyGuard } from './read-only.js';
export { resizeUndoBoundary, RESIZE_EVENT } from './image-resize.js';
export { blockWidgets, refreshEmbeds, setFrontmatterSource, topWidget, type BlockWidgetOptions, type ViewBlock, type ViewBlockControl, type ViewMount } from './blocks.js';
export { editTableSource, focusTableCell, tableEdit, tableUndoGroups, type TableMenuEntry, type UndoGroupHooks } from './table-widget.js';
export { linkCards, type LinkCardControl, type LinkCardMount, type LinkCardOptions } from './link-cards.js';
export { applyTextEdit, fencedBodyAt, viewStateEdit, type TextEdit } from './view-blocks.js';
export { selectionToolbar } from './selection-toolbar.js';
export { blocksHistoryInput, readOnlyHistoryInputGuard, readOnlySafeHistoryKeymap, routeVimHistory, type VimAdapter, type VimApi } from './vim-history.js';
export { indentList, renumberLists } from './list-indent.js';

export { clipboardFiles, extensionForMime, htmlToMarkdown, imageSourcesToFiles, MAX_DATA_URL, planPaste, readClipboard, type ClipboardLike, type PastePlan } from './paste.js';
export { aiResult, aiResultField, aiResultStale, acceptAiResult, clearAiResult, insertAiResultBelow, patchAiResult, setAiResult, type AiResult, type AiResultRender } from './ai-result.js';
export { changeCount, wordDiff, type DiffPart } from './word-diff.js';
export { acceptGhost, dismissGhost, ghostField, ghostPosition, GhostRequests, setGhost, type GhostSuggestion, type GhostTextOptions, type GhostView } from './ghost-text.js';
export { openSearchPanel } from '@codemirror/search';
export * as commands from './commands.js';
export type { HighlightChoice } from './highlight-model.js';
export { EDITOR_COMMANDS, setDateInsertFormat, specToCodeMirror } from './commands.js';
import { DEFAULT_EDITOR_PREFS, editorPrefs, pasteHtmlToMarkdown, prefsExtension, type EditorPrefs } from './prefs.js';

export { DEFAULT_EDITOR_PREFS, editorPrefs, prefsExtension, type EditorPrefs } from './prefs.js';

export interface MarkdownEditorOptions extends LivePreviewOptions {
  /** All vault file paths (for [[ autocompletion). */
  getFiles: () => string[];
  /** The note's vault: files dragged out of another vault's tree are not linked (they would be dead links). */
  vaultId?: string;
  /** Names of the user's other vaults (suggested in [[ as `Vault:`). */
  getVaults?: () => string[];
  /** File paths of another vault (for [[Vault: completion). */
  getVaultFiles?: (vault: string) => Promise<string[]>;
  /** Known tags (for # autocompletion). */
  getTags?: () => string[];
  /** Follow a wikilink. */
  onOpenLink?: (target: string, opts: { newTab: boolean; heading?: string }) => void;
  onOpenUrl?: (url: string) => void;
  onTagClick?: (tag: string) => void;
  /** Upload pasted/dropped files; returns the vault paths to link. */
  onFiles?: (files: File[]) => Promise<string[]>;
  /**
   * An upload starts at the selection `from`…`to` (Q-135). The returned function runs once when it ended, with the
   * links that could not go into this editor because it was closed meanwhile (note switched; else empty): the host
   * puts them into the note at the remembered place (through its live document) or offers them otherwise.
   */
  onUploadStart?: (view: EditorView, from: number, to: number) => (orphaned: string[]) => void;
  /**
   * Complete link markup for a vault file in the vault's link format (`![[…]]`, `[[…]]`, `![](…)` or `[…](…)`).
   * `embed` asks for an embed. Without it: `![[name]]` / `[[name]]` (see fileLink).
   */
  linkFor?: (path: string, embed: boolean) => string;
  /** Aliases of the vault's notes (frontmatter `aliases`), suggested in [[ like Obsidian (2.19). */
  getAliases?: LinkSuggestionSources['getAliases'];
  /** Headings and blocks of the note a link target names, for `[[Note#` / `[[Note#^` (2.19). */
  getOutline?: LinkSuggestionSources['getOutline'];
  /** Writes a new block id into another note (the link to it is inserted already). */
  assignBlockId?: LinkSuggestionSources['assignBlockId'];
  placeholder?: string;
  /** Local undo history. Disable when a collaborative undo manager (Yjs) is used. */
  history?: boolean;
  /** Personal editor options (switch later with editorPrefs.reconfigure(prefsExtension(p))). */
  prefs?: EditorPrefs;
}

/** Groups of the [[ suggestions, in this order. */
const SECTIONS = {
  get notes() {
    return { name: tr('Notizen'), rank: 0 };
  },
  get attachments() {
    return { name: tr('Anhänge'), rank: 1 };
  },
  get vaults() {
    return { name: tr('Vaults'), rank: 2 };
  },
};

/** Lucide icons (stroke paths) for the kinds of suggestions. */
const ICONS: Record<string, string> = {
  text: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  variable: '<path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>',
  namespace: '<path d="m16 6 4 14"/><path d="M12 6v14"/><path d="M8 8v12"/><path d="M4 4v16"/>',
  // Lucide "forward" (an alias leads to its note) and "pilcrow" (a block).
  alias: '<polyline points="15 17 20 12 15 7"/><path d="M4 18v-2a4 4 0 0 1 4-4h12"/>',
  block: '<path d="M13 4v16"/><path d="M17 4v16"/><path d="M19 4H9.5a4.5 4.5 0 0 0 0 9H13"/>',
  keyword: '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
};

/** The icon in front of a suggestion (like the app's menus). */
function completionIcon(c: Completion): Node | null {
  const emoji = (c as EmojiCompletion).emoji;
  if (emoji) {
    const span = document.createElement('span');
    span.className = 'cm-vault-completion-icon cm-vault-emoji';
    span.textContent = emoji;
    return span;
  }
  // A heading: its level ("H2") instead of an icon; the row is indented by the level (optionClass).
  const level = (c as HeadingCompletion).level;
  if (level) {
    const span = document.createElement('span');
    span.className = 'cm-vault-completion-icon cm-vault-completion-level';
    span.textContent = `H${level}`;
    return span;
  }
  const paths = c.type ? ICONS[c.type] : undefined;
  if (!paths) return null;
  const span = document.createElement('span');
  span.className = 'cm-vault-completion-icon';
  span.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  return span;
}

/**
 * The rest of a link part after the cursor (`[[Zi¦el]]`, `[[Ziel#An¦fang|x]]`, `[x](a.md#Te¦il)`): where it ends and
 * what follows it. A suggestion picked in the middle replaces the whole part, not only what is before the cursor.
 */
function linkTail(state: EditorState, pos: number, part: RegExp): { end: number; closer: string } {
  const line = state.doc.lineAt(pos);
  const after = state.sliceDoc(pos, Math.min(line.to, pos + 250));
  const rest = part.exec(after)?.[0].length ?? 0;
  const next = after.slice(rest, rest + 2);
  return { end: pos + rest, closer: next === ']]' ? ']]' : /^[|#^)]/.test(next) ? next[0] : '' };
}
/** The target part of a wikilink: up to `]]`, `|`, `#` or `^`. */
const TARGET_PART = /^[^[\]\n|#^]*/;

/** Writes `text` as a wikilink target from `from` over the rest of the target; closes the link when it is open. */
function applyWikiTarget(view: EditorView, from: number, to: number, text: string, cursorAtText = false, embed = false) {
  const tail = linkTail(view.state, to, TARGET_PART);
  const insert = tail.closer ? text : `${text}]]`;
  // 2.30: an image (GIF, video …) picked after a plain `[[` is embedded – the `!` goes in front of the link.
  const bang = embed && view.state.sliceDoc(from - 3, from - 2) !== '!' && view.state.sliceDoc(from - 2, from) === '[[';
  const changes = view.state.changes([...(bang ? [{ from: from - 2, insert: '!' }] : []), { from, to: tail.end, insert }]);
  // The cursor after the link like in Obsidian – also after a `]]` that was there already (auto-closed brackets);
  // before it, the next words went into the link (2.30). A link going on (`|`, `#`) keeps it at the target's end.
  const end = (bang ? 1 : 0) + from + (cursorAtText ? text : insert).length + (!cursorAtText && tail.closer === ']]' ? 2 : 0);
  view.dispatch({ changes, selection: { anchor: end }, userEvent: 'input.complete' });
}

/** Completion options for files: notes by title, attachments by name; `prefix` names another vault (`Vault:`). */
function fileOptions(files: string[], prefix = '', linkFor?: (path: string, embed: boolean) => string): Completion[] {
  const nameCount = new Map<string, number>();
  for (const f of files) nameCount.set(noteTitle(f).toLowerCase(), (nameCount.get(noteTitle(f).toLowerCase()) ?? 0) + 1);
  return files.map((f) => {
    const isNote = f.toLowerCase().endsWith('.md');
    const short = isNote ? noteTitle(f) : basename(f);
    // Use the full path only when the name is ambiguous (like Obsidian's "shortest path when possible").
    const linkText = nameCount.get(noteTitle(f).toLowerCase())! > 1 ? (isNote ? f.slice(0, -3) : f) : short;
    const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
    // The vault's link format (linkFor): the wikilink text it writes, or – with Markdown links – the whole link.
    const own = linkFor?.(f, false);
    const wikiText = own === undefined ? linkText : /^\[\[(.*)\]\]$/s.exec(own)?.[1];
    const embed = !prefix && !isNote && isEmbeddable(f);
    return {
      label: short,
      detail: prefix ? `${prefix}${dir ? ` · ${dir}` : ''}` : dir || undefined,
      type: isNote ? 'text' : 'variable',
      section: isNote ? SECTIONS.notes : SECTIONS.attachments,
      // 2.30 (user's choice): pictures, GIFs, videos, audio and PDFs of this vault are embedded, like a drop from the tree.
      apply: (view: EditorView, _c: Completion, from: number, to: number) => (wikiText !== undefined ? applyWikiTarget(view, from, to, wikiText, false, embed) : applyMarkdownLink(view, f, from, to, linkFor!, embed)),
      boost: isNote ? 1 : 0,
    };
  });
}

/**
 * `[[` completion in a vault with Markdown links (like Obsidian): the typed `[[query` (or `![[query]]`) becomes
 * `[Note](Note.md)` / `![](x.png)`.
 */
function applyMarkdownLink(view: EditorView, path: string, from: number, to: number, linkFor: (path: string, embed: boolean) => string, forceEmbed = false) {
  const typed = view.state.sliceDoc(from - 3, from) === '![[';
  const embed = forceEmbed || typed;
  const start = from - (typed ? 3 : 2);
  const tail = linkTail(view.state, to, TARGET_PART);
  const end = tail.closer === ']]' ? tail.end + 2 : tail.end;
  const insert = linkFor(path, embed);
  view.dispatch({ changes: { from: start, to: end, insert }, selection: { anchor: start + insert.length }, userEvent: 'input.complete' });
}

/** The cursor sits inside an open or closed `[[…` (before `]]` or a `|`). */
export function inLinkTarget(state: EditorState): boolean {
  const sel = state.selection.main;
  if (!sel.empty) return false;
  const line = state.doc.lineAt(sel.head);
  // The last 250 characters, like the completion's matchBefore (the pattern was quadratic on a long line of "[[").
  const before = line.text.slice(Math.max(0, sel.head - line.from - 250), sel.head - line.from);
  const after = line.text.slice(sel.head - line.from);
  // Also in a heading or block part (`[[Note#Te|il]]`, 2.19).
  return /!?\[\[[^\]\n|]*$/.test(before) && (after === '' || /^[^\[\]]*\]\]/.test(after) || !after.includes(']]'));
}

/**
 * Typing starts the [[ suggestions; clicking back into a link (or the editor getting the focus there again) does
 * too – otherwise a click elsewhere loses them for good. Arrow keys leave them alone.
 */
const reopenLinkCompletion = EditorView.updateListener.of((u) => {
  const clicked = u.transactions.some((x) => x.isUserEvent('select.pointer'));
  const focused = u.focusChanged && u.view.hasFocus;
  if ((!clicked && !focused) || u.docChanged || completionStatus(u.state) !== null || !inLinkTarget(u.state)) return;
  setTimeout(() => {
    if (u.view.hasFocus && completionStatus(u.view.state) === null && inLinkTarget(u.view.state)) startCompletion(u.view);
  });
});

type CompletionSourceFn = (ctx: CompletionContext) => CompletionResult | null | Promise<CompletionResult | null>;

/**
 * All suggestions (links, highlight colours, tags) as one source: the first that has something (2.19.1, B-10). With
 * a source each, every typed key set those without a result pending for the typing delay (100 ms), and a pending
 * source disables the list on screen – Enter right after typing "[[Alias" made a line break (1 in 10 times).
 */
export function firstCompletion(...sources: CompletionSourceFn[]): (ctx: CompletionContext) => Promise<CompletionResult | null> {
  return async (ctx) => {
    for (const source of sources) {
      const result = await source(ctx);
      if (result) return result;
    }
    return null;
  };
}

/**
 * Enter while suggestions are on screen takes the selected one (2.19.1, B-10), before any other Enter key (lists).
 * In a link target (`[[Alia|`), a line break only breaks the link: while the suggestions are being refreshed (a key
 * just typed, a "#", the aliases still loading – the list shows disabled or not yet) Enter is held back until they
 * are in (at most `waitMs`) and then takes the selected one. Elsewhere (tags, `==`) a list being refreshed lets Enter
 * through as it was (line break, list continuation).
 * A held-back Enter is never lost: the next key, input, click or paste, an edit from elsewhere (Yjs) or the end of the
 * wait settles it first – the suggestion when the list is ready, else the Enter it would have been.
 */
let passingEnter = false;
const heldEnters = new WeakMap<EditorView, () => void>();
/** What settles a held-back Enter before it happens (capture phase on the editor, ahead of CodeMirror's handlers). */
const SETTLE_EVENTS = ['keydown', 'beforeinput', 'mousedown', 'paste', 'drop', 'compositionstart'] as const;

export function enterTakesSuggestion(view: EditorView, waitMs = 600): boolean {
  if (passingEnter) return false;
  // A second Enter while one is held back: the first one goes first (the keydown listener settled it already).
  heldEnters.get(view)?.();
  const status = completionStatus(view.state);
  if (status === 'active') return acceptCompletion(view);
  if (status !== 'pending' || !inLinkTarget(view.state)) return false;
  const doc = view.state.doc;
  const until = Date.now() + waitMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const settle = () => {
    if (heldEnters.get(view) !== settle) return;
    heldEnters.delete(view);
    clearTimeout(timer);
    for (const type of SETTLE_EVENTS) view.dom.removeEventListener(type, settle, true);
    // The editor is gone (note closed): nothing to type into.
    if (!view.dom.isConnected) return;
    if (completionStatus(view.state) === 'active' && acceptCompletion(view)) return;
    // No suggestion (yet): the Enter as without a list – this handler lets it pass to the next one.
    passingEnter = true;
    try {
      runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Enter' }), 'editor');
    } finally {
      passingEnter = false;
    }
  };
  const poll = () => {
    if (heldEnters.get(view) !== settle) return;
    // Ready, out of time, or the text changed from elsewhere (own keys are caught before they change it).
    if (completionStatus(view.state) === 'pending' && Date.now() < until && view.state.doc === doc) timer = setTimeout(poll, 16);
    else settle();
  };
  heldEnters.set(view, settle);
  for (const type of SETTLE_EVENTS) view.dom.addEventListener(type, settle, true);
  timer = setTimeout(poll, 16);
  return true;
}

/** A note's alias for the [[ suggestions. */
export interface NoteAlias {
  path: string;
  alias: string;
}

/** Headings and blocks of the note a link target names; `writable`: a new block id may be written into it. */
export interface LinkOutline {
  path: string;
  outline: NoteOutline;
  writable: boolean;
}

/** Where the [[ suggestions get aliases, headings and blocks from (2.19, Q-37). */
export interface LinkSuggestionSources {
  getAliases?: () => readonly NoteAlias[] | Promise<readonly NoteAlias[]>;
  /** The note `target` (as written in the link) resolves to, with its outline; null when there is none. */
  getOutline?: (target: string) => Promise<LinkOutline | null>;
  /** Gives `block` of the note at `path` the id `id` (the link to it is inserted already). */
  assignBlockId?: (path: string, block: OutlineBlock, id: string) => void;
}

type HeadingCompletion = Completion & { level?: number };

/** Characters a wikilink's heading part cannot carry (Obsidian reads them as spaces when it compares, Q-177). */
const headingLinkText = (text: string) => text.replace(/[[\]|#^]/g, ' ').replace(/\s+/g, ' ').trim();

/** Whether `linkFor` writes wikilinks (else Markdown links). */
function writesWikilinks(linkFor?: (path: string, embed: boolean) => string): boolean {
  return !linkFor || linkFor('Notiz.md', false).startsWith('[[');
}

/** Words of the query all in the text (any case), in document order of the suggestions (Obsidian keeps it). */
function matchesQuery(text: string, query: string): boolean {
  const hay = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((w) => !w || hay.includes(w));
}

/** The outline of the edited note itself, once per document state (the suggestions ask on every key). */
const ownOutlines = new WeakMap<object, NoteOutline>();
/** Headings and blocks of the editor's text, computed once per document version (the suggestions ask on every key). */
export function ownOutline(state: EditorState): NoteOutline {
  let o = ownOutlines.get(state.doc);
  if (!o) ownOutlines.set(state.doc, (o = noteOutline(state.doc.toString())));
  return o;
}

/** Display text of a Markdown link to a heading or block (Obsidian: "Note > Heading"). */
const mdLabel = (note: string, sub: string) => escapeLabel(note ? `${note} > ${sub}` : sub);
/** Text of a Markdown link: brackets and backslashes escaped (`Zweit\` must not escape the closing bracket). */
const escapeLabel = (text: string) => text.replace(/([[\]\\])/g, '\\$1');

/**
 * `[[Note#` (headings), `[[Note#^` / `[[Note^` (blocks), `[[#` / `[[^` (this note) and – in Markdown links –
 * `[x](Note.md#` / `[x](#`: the headings (with their level, indented) or blocks of that note, like Obsidian. A block
 * without an id gets one when it is picked (in this note right away, in another one through `assignBlockId`).
 */
async function subpathCompletion(ctx: CompletionContext, sources: LinkSuggestionSources, linkFor?: (path: string, embed: boolean) => string): Promise<CompletionResult | null | undefined> {
  const wiki = ctx.matchBefore(/!?\[\[[^[\]\n|#^]*(?:#\^?|\^)[^[\]\n|#^]*$/);
  // The fragment may hold typed spaces too (filtered like %20).
  const md = wiki ? null : ctx.matchBefore(/\[[^\]\n]*\]\([^()\s#<>]*#\^?[^()\n#]*$/);
  if (!wiki && !md) return undefined;
  const text = (wiki ?? md)!.text;
  const startAt = (wiki ?? md)!.from;
  let target: string;
  let sepFrom: number;
  let blocks: boolean;
  let queryFrom: number;
  if (wiki) {
    const open = text.indexOf('[[') + 2;
    const rest = text.slice(open);
    const sep = rest.search(/[#^]/);
    target = rest.slice(0, sep).trim();
    blocks = rest.slice(sep, sep + 2).includes('^');
    sepFrom = startAt + open + sep;
    queryFrom = sepFrom + (rest.slice(sep, sep + 2) === '#^' ? 2 : 1);
  } else {
    const paren = text.indexOf('](') + 2;
    const rest = text.slice(paren);
    const hash = rest.indexOf('#');
    try {
      target = decodeURIComponent(rest.slice(0, hash));
    } catch {
      target = rest.slice(0, hash);
    }
    // A URL (https://…#x) is no link into the vault.
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null;
    blocks = rest[hash + 1] === '^';
    sepFrom = startAt + paren + hash;
    queryFrom = sepFrom + (blocks ? 2 : 1);
  }
  let query = ctx.state.sliceDoc(queryFrom, ctx.pos);
  if (md) {
    try {
      query = decodeURIComponent(query);
    } catch {
      /* as typed */
    }
  }
  let found: LinkOutline | null;
  if (!target) found = { path: '', outline: ownOutline(ctx.state), writable: true };
  else found = (await sources.getOutline?.(target).catch(() => null)) ?? null;
  if (!found) return null;
  const { path, outline, writable } = found;
  const own = !path;
  const note = own ? '' : noteTitle(path);
  // Wikilinks keep the target as typed; a vault with Markdown links gets a Markdown link for [[ (like Obsidian).
  const asWiki = !!wiki && writesWikilinks(linkFor);
  const mdHref = (fragment: string) => {
    if (own) return `#${fragment}`;
    const link = linkFor?.(path, false);
    const href = link ? /\]\((.*)\)$/s.exec(link)?.[1] ?? encodeHref(path) : encodeHref(path);
    return `${href}#${fragment}`;
  };
  /** Writes the link for the picked subpath (`sub` as written after "#" in a wikilink, `fragment` in a Markdown link). */
  const insertLink = (view: EditorView, at: number, to: number, sub: string, fragment: string, display: string, extra?: { at: number; insert: string }) => {
    // Positions of this result moved by changes since (a collaborator typing above): CodeMirror maps `at`.
    const d = at - queryFrom;
    let from: number;
    let insert: string;
    let end: number;
    let closing = 0;
    // The rest of the heading/block part after the cursor goes too (picked in the middle of `[[Ziel#An¦fang]]`).
    const tail = linkTail(view.state, to, wiki ? /^[^[\]\n|]*/ : /^[^()\s]*/);
    if (asWiki) {
      from = sepFrom + d;
      end = tail.end;
      insert = `#${sub}${tail.closer ? '' : ']]'}`;
      if (tail.closer === ']]') closing = 2;
    } else if (wiki) {
      // [[Note#… in a vault with Markdown links: the whole link becomes [Note > Heading](Note.md#Heading).
      const bang = ctx.state.sliceDoc(startAt, startAt + 1) === '!' ? '!' : '';
      from = startAt + d;
      end = tail.end;
      if (tail.closer === ']]') end += 2;
      else if (tail.closer === '|') {
        // An alias up to the closing "]]" goes as well.
        const close = view.state.sliceDoc(end, view.state.doc.lineAt(end).to).indexOf(']]');
        if (close >= 0) end += close + 2;
      }
      insert = `${bang}[${bang ? '' : mdLabel(note, display)}](${mdHref(fragment)})`;
    } else {
      from = sepFrom + d + 1;
      end = tail.end;
      insert = `${fragment}${tail.closer === ')' ? '' : ')'}`;
      if (tail.closer === ')') closing = 1;
    }
    const changes = [{ from, to: end, insert }, ...(extra ? [{ from: extra.at, insert: extra.insert }] : [])];
    // The cursor after the link (with a closing "]]" / ")" that was there already); the block id may come before it.
    const set = view.state.changes(changes);
    view.dispatch({ changes: set, selection: { anchor: set.mapPos(end + closing, 1) }, userEvent: 'input.complete' });
  };

  if (!blocks) {
    const options: HeadingCompletion[] = outline.headings
      .filter((h) => matchesQuery(h.text, query))
      .map((h) => ({
        label: h.text,
        level: h.level,
        type: 'heading',
        apply: (view: EditorView, _c: Completion, at: number, to: number) => {
          const sub = headingLinkText(h.text);
          insertLink(view, at, to, sub, encodeHref(sub), h.text);
        },
      }));
    return { from: queryFrom, filter: false, options };
  }
  const taken = outline.blocks.filter((b) => b.id).map((b) => b.id!);
  // Not the block being typed in (this note).
  const typing = own ? ctx.state.doc.lineAt(ctx.pos).number - 1 : -1;
  const options: Completion[] = outline.blocks
    // Without an id only where one can be written (Obsidian adds it to the note).
    .filter((b) => (b.id || writable) && !(typing >= b.line && typing <= b.end) && (matchesQuery(b.text, query) || (!!b.id && matchesQuery(b.id, query))))
    .map((b) => ({
      label: b.text || `^${b.id ?? ''}`,
      detail: b.id ? `^${b.id}` : undefined,
      type: 'block',
      apply: (view: EditorView, _c: Completion, at: number, to: number) => {
        // In this note: the id goes in with the link (one step) – into the block as it is now (a collaborator may have
        // moved it); in another one through the host.
        const doc = own && !b.id ? view.state.doc.toString() : '';
        const now = doc ? findOutlineBlock(ownOutline(view.state), b) : b;
        const id = now?.id ?? newBlockId(taken);
        const extra = doc && now && !now.id ? blockIdInsertion(doc, now, id) : undefined;
        insertLink(view, at, to, `^${id}`, `^${id}`, `^${id}`, extra);
        if (!b.id && !own) sources.assignBlockId?.(path, b, id);
      },
    }));
  return { from: queryFrom, filter: false, options };
}

/** [[ suggestions for the aliases of the vault's notes: `[[Note|Alias]]` (or `[Alias](Note.md)`), like Obsidian. */
/** Writes `[[target|alias]]` over the target part (and an alias written there already); a heading part stays. */
function applyAlias(view: EditorView, from: number, to: number, target: string, alias: string) {
  const tail = linkTail(view.state, to, TARGET_PART);
  const rest = view.state.sliceDoc(tail.end, view.state.doc.lineAt(tail.end).to);
  const close = rest.indexOf(']]');
  if (tail.closer === '|' && close >= 0) {
    // [[Zi¦el|old]] → [[Ziel|Alias]]
    const insert = `${target}|${alias}`;
    // The cursor after the link, like a picked note (2.30).
    return view.dispatch({ changes: { from, to: tail.end + close, insert }, selection: { anchor: from + insert.length + 2 }, userEvent: 'input.complete' });
  }
  if ((tail.closer === '#' || tail.closer === '^') && close >= 0 && !rest.slice(0, close).includes('|')) {
    // [[Zi¦el#Teil]] → [[Ziel#Teil|Alias]]
    return view.dispatch({
      changes: [
        { from, to: tail.end, insert: target },
        { from: tail.end + close, insert: `|${alias}` },
      ],
      selection: { anchor: from + target.length },
      userEvent: 'input.complete',
    });
  }
  applyWikiTarget(view, from, to, `${target}|${alias}`);
}

function aliasOptions(aliases: readonly NoteAlias[], files: readonly string[], linkFor?: (path: string, embed: boolean) => string): Completion[] {
  const known = new Set(files);
  const nameCount = new Map<string, number>();
  for (const f of files) nameCount.set(noteTitle(f).toLowerCase(), (nameCount.get(noteTitle(f).toLowerCase()) ?? 0) + 1);
  const out: Completion[] = [];
  for (const { path, alias } of aliases) {
    // A "|" or bracket would end the link; a newline cannot be in one.
    if (!known.has(path) || /[[\]|\n]/.test(alias)) continue;
    const own = linkFor?.(path, false);
    const wikiText = own === undefined ? (nameCount.get(noteTitle(path).toLowerCase())! > 1 ? path.slice(0, -3) : noteTitle(path)) : /^\[\[(.*)\]\]$/s.exec(own)?.[1];
    out.push({
      label: alias,
      detail: noteTitle(path),
      type: 'alias',
      section: SECTIONS.notes,
      apply: (view: EditorView, _c: Completion, from: number, to: number) =>
        wikiText !== undefined
          ? applyAlias(view, from, to, wikiText, alias)
          : applyMarkdownLink(view, path, from, to, (p, embed) => linkFor!(p, embed).replace(/^(!?)\[(?:\\.|[^\]\\])*\]/, (_m, bang: string) => `${bang}[${escapeLabel(alias)}]`)),
    });
  }
  return out;
}

/**
 * [[ completion: suggests notes (by title), their aliases and attachments of this vault, and the user's other vaults.
 * A vault inserts `Vault:` and goes on with the notes of that vault (`[[Vault:]]` alone links the vault itself).
 * `[[Note#` / `[[Note^` suggest the note's headings / blocks (see subpathCompletion).
 */
export function linkCompletion(getFiles: () => string[], getVaults?: () => string[], getVaultFiles?: (vault: string) => Promise<string[]>, linkFor?: (path: string, embed: boolean) => string, sources: LinkSuggestionSources = {}) {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const sub = await subpathCompletion(ctx, sources, linkFor);
    if (sub !== undefined) return sub;
    const m = ctx.matchBefore(/!?\[\[[^\]\n|#^]*$/);
    if (!m) return null;
    const start = m.from + m.text.indexOf('[[') + 2;
    const query = ctx.state.sliceDoc(start, ctx.pos);
    const vaults = getVaults?.() ?? [];
    const colon = query.indexOf(':');
    if (colon > 0 && getVaultFiles) {
      const vault = vaults.find((v) => v.toLowerCase() === query.slice(0, colon).toLowerCase());
      if (vault) {
        const files = await getVaultFiles(vault).catch(() => [] as string[]);
        return { from: start + colon + 1, validFor: /^[^\]\n|#^]*$/, options: fileOptions(files, vault) };
      }
    }
    const vaultOptions: Completion[] = vaults.map((v) => ({
      label: `${v}:`,
      detail: tr('Vault'),
      type: 'namespace',
      section: SECTIONS.vaults,
      boost: -1,
      apply: (view: EditorView, _c: Completion, from: number, to: number) => {
        applyWikiTarget(view, from, to, `${v}:`, true);
        // Goes on with the notes of that vault.
        setTimeout(() => startCompletion(view));
      },
    }));
    const files = getFiles();
    // An embed (![[) shows a note, not an alias of it.
    const embed = m.text.startsWith('!');
    const aliases = !embed && sources.getAliases ? await Promise.resolve(sources.getAliases()).catch(() => [] as NoteAlias[]) : [];
    return {
      from: start,
      // A colon may name a vault, "#" and "^" start a heading or block: ask again.
      validFor: /^[^\]\n|#^:]*$/,
      options: [...fileOptions(files, '', linkFor), ...aliasOptions(aliases, files, linkFor), ...vaultOptions],
    };
  };
}

function tagCompletion(getTags: () => string[]) {
  return (ctx: CompletionContext): CompletionResult | null => {
    const m = ctx.matchBefore(/(?:^|\s)#[\p{L}\p{N}_\-/]*$/u);
    if (!m) return null;
    const hash = m.from + m.text.indexOf('#');
    if (hash === ctx.state.doc.lineAt(ctx.pos).from && /^#+\s?$/.test(m.text.trim()) && !ctx.explicit) return null;
    return { from: hash + 1, validFor: /^[\p{L}\p{N}_\-/]*$/u, options: getTags().map((tag) => ({ label: tag, type: 'keyword' })) };
  };
}

/** After an opening `==`: suggests the highlight colours of Obsidian 1.14 (inserts the colour emoji). */
export function highlightColorCompletion(ctx: CompletionContext): CompletionResult | null {
  const m = ctx.matchBefore(/==$/);
  if (!m) return null;
  const line = ctx.state.doc.lineAt(ctx.pos);
  // Odd number of `==` before → this one closes a highlight.
  const before = line.text.slice(0, m.from - line.from);
  if ((before.match(/==/g) ?? []).length % 2 === 1) return null;
  if (ctx.state.sliceDoc(ctx.pos, ctx.pos + 1) === '=') return null;
  return {
    from: ctx.pos,
    filter: false,
    validFor: /^$/,
    options: [
      { label: tr('Standard'), detail: tr('Hervorhebung'), apply: '', boost: 1 },
      ...HIGHLIGHT_COLORS.map((c) => ({ label: `${c.emoji} ${c.label}`, detail: tr('Hervorhebung'), apply: c.emoji })),
    ],
  };
}

const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--accent-text)' },
  { tag: t.url, color: 'var(--text-muted)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)' },
  { tag: t.quote, color: 'var(--text-muted)' },
  { tag: t.keyword, color: 'var(--syntax-keyword)' },
  { tag: t.string, color: 'var(--syntax-string)' },
  { tag: t.comment, color: 'var(--text-faint)', fontStyle: 'italic' },
  { tag: t.number, color: 'var(--syntax-number)' },
  { tag: t.processingInstruction, color: 'var(--text-faint)' },
  { tag: t.meta, color: 'var(--text-faint)' },
]);

export const editorTheme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--editor-font-size, 16px)', backgroundColor: 'transparent', color: 'var(--text)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-text)', lineHeight: '1.7', overflow: 'auto' },
  '.cm-content': { maxWidth: 'var(--line-width, 760px)', margin: '0 auto', padding: '24px 28px 40vh', caretColor: 'var(--accent)' },
  '.cm-line': { padding: '0' },
  // Firefox measures the cursor on an empty line (only a <br>) as the full line box, i.e. 1.7em tall.
  // Empty lines use a glyph-sized line-height plus padding instead: same line height, normal cursor.
  '.cm-line:has(> br:only-child)': { lineHeight: '1.25', paddingTop: '.225em !important', paddingBottom: '.225em !important' },
  '.cm-activeLine': { backgroundColor: 'transparent' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: 'var(--selection) !important' },
  '.cm-h': { fontWeight: '700', lineHeight: '1.3' },
  '.cm-h1': { fontSize: '1.9em', paddingTop: '0.5em !important' },
  '.cm-h2': { fontSize: '1.55em', paddingTop: '0.4em !important' },
  '.cm-h3': { fontSize: '1.3em', paddingTop: '0.3em !important' },
  '.cm-h4': { fontSize: '1.15em' },
  '.cm-h5, .cm-h6': { fontSize: '1.05em', color: 'var(--text-muted)' },
  '.cm-em': { fontStyle: 'italic' },
  '.cm-strong': { fontWeight: '700' },
  '.cm-strike': { textDecoration: 'line-through', color: 'var(--text-muted)' },
  '.cm-inline-code': { fontFamily: 'var(--font-mono)', fontSize: '0.88em', backgroundColor: 'var(--code-bg)', borderRadius: 'calc(4px * var(--rs, 1))', padding: '1px 4px' },
  '.cm-codeblock': { fontFamily: 'var(--font-mono)', fontSize: '0.88em', backgroundColor: 'var(--code-bg)', padding: '0 14px !important' },
  '.cm-codeblock-first': { borderTopLeftRadius: 'calc(8px * var(--rs, 1))', borderTopRightRadius: 'calc(8px * var(--rs, 1))', paddingTop: '6px !important' },
  '.cm-codeblock-last': { borderBottomLeftRadius: 'calc(8px * var(--rs, 1))', borderBottomRightRadius: 'calc(8px * var(--rs, 1))', paddingBottom: '6px !important' },
  '.cm-quote': { borderLeft: '3px solid var(--accent)', paddingLeft: '14px !important', color: 'var(--text-muted)' },
  '.cm-list-mark': { color: 'var(--text-faint)' },
  '.cm-bullet': { display: 'inline-block', width: '0.6em', textAlign: 'center', position: 'relative' },
  '.cm-bullet::after': { content: '""', display: 'inline-block', width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--text-muted)', verticalAlign: 'middle', transform: 'translateY(-1px)' },
  '.cm-list-l2 .cm-bullet::after, .cm-list-l4 .cm-bullet::after, .cm-list-l6 .cm-bullet::after': { backgroundColor: 'transparent', border: '1.5px solid var(--text-muted)', width: '5px', height: '5px' },
  // Callouts: tinted box per type (colors from the app theme, see styles.css --callout-*).
  '.cm-callout': { backgroundColor: 'color-mix(in srgb, var(--callout, var(--accent)) 10%, transparent)', borderLeft: '3px solid var(--callout, var(--accent))', paddingLeft: '14px !important', paddingRight: '10px !important' },
  '.cm-callout-first': { borderTopRightRadius: 'calc(6px * var(--rs, 1))', paddingTop: '4px !important' },
  '.cm-callout-last': { borderBottomRightRadius: 'calc(6px * var(--rs, 1))', paddingBottom: '4px !important' },
  '.cm-callout-title': { fontWeight: '600', color: 'var(--callout, var(--accent-text))' },
  '.cm-callout-default-title': { fontWeight: '600' },
  // Foldable callouts (> [!note]- / +): the title folds on click, the arrow shows the state (2.19).
  '.cm-callout-foldable': { cursor: 'pointer' },
  // A 24 px target (touch, K4) with the arrow drawn inside; focusable (Tab, Enter/Space).
  '.cm-callout-fold': { display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: '24px', height: '24px', marginLeft: '2px', verticalAlign: 'middle', borderRadius: 'calc(4px * var(--rs, 1))', cursor: 'pointer', outline: 'none' },
  '.cm-callout-fold::before': { content: '""', display: 'block', width: '0.42em', height: '0.42em', borderRight: '2px solid currentColor', borderBottom: '2px solid currentColor', transform: 'translateY(-0.15em) rotate(45deg)', transition: 'transform .15s', opacity: '0.8' },
  '.cm-callout-fold.is-folded::before': { transform: 'translateX(-0.1em) rotate(-45deg)' },
  '.cm-callout-fold:hover': { backgroundColor: 'color-mix(in srgb, currentColor 12%, transparent)' },
  '.cm-callout-fold:focus-visible': { outline: '2px solid var(--accent)', outlineOffset: '1px' },
  // An embed in a list item sits after the marker.
  '.cm-note-embed.is-inline': { display: 'inline-block', width: 'calc(100% - 2em)', verticalAlign: 'top' },
  // %%comments%% shown while the cursor is in them.
  '.cm-md-comment': { color: 'var(--text-faint)' },
  // Embedded notes (![[Notiz]]) in the reading view's look (.embed-note from styles.css), without its page padding.
  '.cm-note-embed': { whiteSpace: 'normal', cursor: 'text', padding: '0', margin: '0', maxWidth: 'none', fontSize: 'inherit', lineHeight: '1.6' },
  '.cm-note-embed > .embed-note': { margin: '4px 0' },
  '.cm-note-embed > p': { margin: '4px 0' },
  // Embedded PDF, audio and video (![[x.pdf]], ![[ton.mp3]], ![[clip.mp4]]).
  '.cm-media-embed': { display: 'block', maxWidth: '100%', margin: '6px 0' },
  '.cm-embed-pdf': { display: 'block', width: '100%', maxWidth: '100%', height: '480px', border: '1px solid var(--border)', borderRadius: 'calc(6px * var(--rs, 1))', background: 'var(--bg-secondary)' },
  '.cm-embed-video': { display: 'block', maxWidth: '100%', borderRadius: 'calc(6px * var(--rs, 1))' },
  '.cm-embed-audio': { display: 'block', width: '100%', maxWidth: '480px' },
  // Textmarker / Colorful
  '.cm-mark-colored': { borderRadius: '2px', padding: '0 1px' },
  '.cm-html-tag': { color: 'var(--text-faint)', fontSize: '0.85em' },
  // Widgets live inside the editor's pre-wrap content: reset white-space for their HTML.
  '.cm-table-widget, .cm-base-widget, .cm-properties-widget': { whiteSpace: 'normal' },
  // Tables with cells edited in place (2.24): "+" strips right and below, row/column handles, the active cell.
  '.cm-table-widget': { cursor: 'text', margin: '4px 0' },
  '.cm-table-wrap': { position: 'relative', display: 'inline-block', maxWidth: '100%', boxSizing: 'border-box', padding: '0 18px 18px 0', verticalAlign: 'top' },
  '.cm-table-scroll': { overflowX: 'auto', maxWidth: '100%' },
  // CodeMirror's line wrapping (word-break: break-word) would let a narrow table split words letter by letter.
  // 2.32 (N-1): the table takes the width its cells want (`max-content`) and scrolls when wider than the line – the
  // browser no longer squeezes it to the line and splits short-titled columns onto two lines. A cell wraps only beyond
  // ~28em (narrower on a phone); a column with a stored width (dragged) is fixed and wraps inside.
  '.cm-table-widget table': { borderCollapse: 'collapse', margin: '0', lineHeight: '1.5', wordBreak: 'normal', overflowWrap: 'normal', width: 'max-content' },
  '.cm-table-widget th, .cm-table-widget td': { position: 'relative', border: '1px solid var(--border)', padding: '6px 12px', textAlign: 'left', minWidth: '3em', maxWidth: 'min(28em, 80vw)', boxSizing: 'border-box' },
  // Column width grip (2.32): right edge of each header cell; a wider strip on touch.
  '.cm-table-col-resize': { position: 'absolute', top: '0', right: '-5px', width: '9px', height: '100%', cursor: 'col-resize', zIndex: '2', touchAction: 'none', userSelect: 'none' },
  '.cm-table-col-resize::after': { content: '""', position: 'absolute', left: '3px', top: '3px', bottom: '3px', width: '3px', borderRadius: '2px', background: 'transparent', transition: 'background .12s' },
  'th:hover > .cm-table-col-resize::after, .cm-table-col-resize:hover::after, .cm-table-widget.is-resizing .cm-table-col-resize:active::after': { background: 'var(--accent)' },
  '.cm-table-widget.is-resizing, .cm-table-widget.is-resizing *': { cursor: 'col-resize', userSelect: 'none' },
  '.cm-table-widget th': { backgroundColor: 'var(--bg-secondary)', fontWeight: '600' },
  // `break-word`, not `anywhere`: words keep their width (a narrow table scrolls) instead of "Pflanz|e" on a phone (R2-U).
  '.cm-table-cell': { minHeight: '1.5em', outline: 'none', overflowWrap: 'break-word' },
  '.cm-table-cell[contenteditable]': { whiteSpace: 'pre-wrap', cursor: 'text' },
  '.cm-table-widget td.is-active, .cm-table-widget th.is-active': { boxShadow: 'inset 0 0 0 2px var(--accent)' },
  '.cm-table-add-row, .cm-table-add-col': { position: 'absolute', border: 'none', borderRadius: 'calc(4px * var(--rs, 1))', background: 'var(--bg-hover)', color: 'var(--text-muted)', fontSize: '12px', lineHeight: '1', padding: '0', cursor: 'pointer', opacity: '0', transition: 'opacity .15s' },
  '.cm-table-add-col': { top: '0', right: '2px', bottom: '18px', width: '14px' },
  '.cm-table-add-row': { left: '0', right: '18px', bottom: '2px', height: '14px' },
  '.cm-table-add-row:hover, .cm-table-add-col:hover': { background: 'var(--accent-strong)', color: 'var(--accent-contrast)' },
  '.cm-table-wrap:hover .cm-table-add-row, .cm-table-wrap:hover .cm-table-add-col, .cm-table-widget.has-active .cm-table-add-row, .cm-table-widget.has-active .cm-table-add-col': { opacity: '1' },
  '.cm-table-row-handle, .cm-table-col-handle': { position: 'absolute', border: 'none', padding: '0', borderRadius: '3px', background: 'var(--text-faint)', cursor: 'pointer', opacity: '0', transition: 'opacity .15s' },
  '.cm-table-row-handle': { left: '1px', top: '50%', width: '5px', height: '18px', marginTop: '-9px' },
  '.cm-table-col-handle': { top: '1px', left: '50%', width: '18px', height: '5px', marginLeft: '-9px' },
  '.cm-table-row-handle:hover, .cm-table-col-handle:hover': { background: 'var(--accent)' },
  'tr:hover > td > .cm-table-row-handle, tr:hover > th > .cm-table-row-handle, th:hover > .cm-table-col-handle, tr.is-active-row > * > .cm-table-row-handle, th.is-active-col > .cm-table-col-handle': { opacity: '1' },
  // Read-only: no editing, no handles.
  '.cm-content[contenteditable="false"] .cm-table-add-row, .cm-content[contenteditable="false"] .cm-table-add-col, .cm-content[contenteditable="false"] .cm-table-row-handle, .cm-content[contenteditable="false"] .cm-table-col-handle': { display: 'none' },
  '.cm-content[contenteditable="false"] .cm-table-wrap': { padding: '0' },
  // Hint line below the table being edited (R2-U08): keys on a desktop, the long press on touch.
  '.cm-table-hint': { display: 'none', marginTop: '2px', fontFamily: 'var(--font-ui)', fontSize: '12px', lineHeight: '1.5', color: 'var(--text-faint)', cursor: 'default', userSelect: 'none' },
  '.cm-table-widget.has-active > .cm-table-hint': { display: 'block' },
  '.cm-table-hint kbd': { fontFamily: 'var(--font-mono)', fontSize: '11px', padding: '1px 5px', borderRadius: 'calc(4px * var(--rs, 1))', border: '1px solid var(--border)', background: 'var(--bg-secondary)', color: 'var(--text-muted)' },
  '.cm-table-hint-touch': { display: 'none' },
  '.cm-table-widget a': { color: 'var(--accent-text)' },
  '.cm-table-widget code': { fontFamily: 'var(--font-mono)', fontSize: '0.88em', backgroundColor: 'var(--code-bg)', padding: '1px 4px', borderRadius: 'calc(4px * var(--rs, 1))' },
  '.cm-base-widget': { position: 'relative', margin: '6px 0', fontFamily: 'var(--font-ui)', fontSize: '14px', lineHeight: '1.5' },
  '.cm-base-edit': { position: 'absolute', top: '6px', right: '6px', fontSize: '11px', padding: '2px 8px', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elevated)', color: 'var(--text-muted)', cursor: 'pointer', opacity: '0', transition: 'opacity .15s' },
  '.cm-base-widget:hover .cm-base-edit': { opacity: '1' },
  '.cm-tooltip.cm-selection-toolbar': { border: '1px solid var(--border)', borderRadius: 'calc(8px * var(--rs, 1))', background: 'var(--bg-elevated)', boxShadow: 'var(--shadow)', padding: '3px', fontFamily: 'var(--font-ui)' },
  '.cm-properties-widget': { fontFamily: 'var(--font-ui)', fontSize: '14px', lineHeight: '1.5', paddingBottom: '8px' },
  '.cm-wikilink': { color: 'var(--accent-text)', cursor: 'pointer' },
  '.cm-wikilink-rendered': { textDecoration: 'none' },
  '.cm-wikilink-rendered:hover': { textDecoration: 'underline' },
  '.cm-wikilink-unresolved': { opacity: '0.65' },
  '.cm-md-link': { color: 'var(--accent-text)', textDecoration: 'underline', textDecorationColor: 'color-mix(in srgb, var(--accent) 40%, transparent)', cursor: 'pointer' },
  '.cm-tag': { color: 'var(--accent-text)', backgroundColor: 'color-mix(in srgb, var(--accent) 12%, transparent)', borderRadius: '999px', padding: '0 6px', cursor: 'pointer', fontSize: '0.9em' },
  '.cm-highlight': { backgroundColor: 'var(--highlight)', borderRadius: '2px' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)', fontSize: '0.75em' },
  '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer', padding: '0 4px', fontSize: '1.2em', color: 'var(--text-faint)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--bg-hover)', border: 'none', color: 'var(--text-muted)', padding: '0 6px', borderRadius: 'calc(4px * var(--rs, 1))' },
  '.cm-highlight.hl-red': { backgroundColor: 'var(--hl-red)' },
  '.cm-highlight.hl-orange': { backgroundColor: 'var(--hl-orange)' },
  '.cm-highlight.hl-yellow': { backgroundColor: 'var(--hl-yellow)' },
  '.cm-highlight.hl-green': { backgroundColor: 'var(--hl-green)' },
  '.cm-highlight.hl-blue': { backgroundColor: 'var(--hl-blue)' },
  '.cm-highlight.hl-purple': { backgroundColor: 'var(--hl-purple)' },
  '.cm-hl-swatch': { display: 'inline-block', width: '0.8em', height: '0.8em', borderRadius: '50%', margin: '0 2px', verticalAlign: 'middle', cursor: 'pointer', border: '1.5px solid color-mix(in srgb, var(--text) 35%, transparent)', backgroundColor: 'var(--highlight)' },
  '.cm-hl-swatch.hl-red': { backgroundColor: 'var(--hl-red-solid)' },
  '.cm-hl-swatch.hl-orange': { backgroundColor: 'var(--hl-orange-solid)' },
  '.cm-hl-swatch.hl-yellow': { backgroundColor: 'var(--hl-yellow-solid)' },
  '.cm-hl-swatch.hl-green': { backgroundColor: 'var(--hl-green-solid)' },
  '.cm-hl-swatch.hl-blue': { backgroundColor: 'var(--hl-blue-solid)' },
  '.cm-hl-swatch.hl-purple': { backgroundColor: 'var(--hl-purple-solid)' },
  '.cm-task-checkbox': { margin: '0 6px 0 0', verticalAlign: 'middle', width: '1em', height: '1em', accentColor: 'var(--accent)', cursor: 'pointer' },
  '.cm-task-done': { color: 'var(--text-muted)', textDecoration: 'line-through' },
  '.cm-embed-image': { display: 'block', maxWidth: '100%', borderRadius: 'calc(6px * var(--rs, 1))', margin: '6px 0' },
  // Resizable images: a handle at the bottom right (on hover/focus; always shown on touch screens).
  '.cm-image-embed': { position: 'relative', display: 'block', width: 'fit-content', maxWidth: '100%', borderRadius: 'calc(6px * var(--rs, 1))', outline: 'none' },
  '.cm-image-embed:focus-visible .cm-embed-image': { outline: '2px solid var(--accent)', outlineOffset: '2px' },
  '.cm-image-resize': {
    position: 'absolute',
    right: '4px',
    bottom: '10px',
    width: '14px',
    height: '14px',
    borderRadius: 'calc(4px * var(--rs, 1))',
    background: 'color-mix(in srgb, var(--bg-elevated) 85%, transparent)',
    border: '1px solid var(--border)',
    boxShadow: 'var(--shadow)',
    cursor: 'nwse-resize',
    touchAction: 'none',
    opacity: '0',
    transition: 'opacity .15s',
  },
  // Two short diagonal strokes as the grip; a larger invisible hit area for fingers.
  '.cm-image-resize::before': { content: '""', position: 'absolute', inset: '3px', background: 'linear-gradient(135deg, transparent 45%, var(--text-muted) 45% 55%, transparent 55% 70%, var(--text-muted) 70% 80%, transparent 80%)' },
  '.cm-image-resize::after': { content: '""', position: 'absolute', inset: '-8px' },
  '.cm-image-embed:hover .cm-image-resize, .cm-image-embed:focus .cm-image-resize, .cm-image-resizing .cm-image-resize': { opacity: '1' },
  '.cm-image-resize:hover, .cm-image-resizing .cm-image-resize': { borderColor: 'var(--accent)', background: 'var(--bg-hover)' },
  '.cm-content[contenteditable=false] .cm-image-resize': { display: 'none' },
  '.cm-image-size': { position: 'absolute', right: '24px', bottom: '10px', padding: '1px 6px', borderRadius: 'calc(4px * var(--rs, 1))', fontFamily: 'var(--font-ui)', fontSize: '11px', lineHeight: '16px', color: 'var(--text)', background: 'var(--bg-elevated)', border: '1px solid var(--border)', pointerEvents: 'none', display: 'none' },
  '.cm-image-resizing .cm-image-size': { display: 'block' },
  '.cm-image-resizing .cm-embed-image': { outline: '2px solid color-mix(in srgb, var(--accent) 60%, transparent)', outlineOffset: '1px' },
  // Touch (one block for the whole theme – a second '@media (hover: none)' key would replace this one): the image grip;
  // the table's "+" strips stay visible, the handles of the active row and column show and are bigger to hit (2.24).
  '@media (hover: none)': {
    '.cm-image-resize': { opacity: '0.8', width: '20px', height: '20px' },
    '.cm-table-add-row, .cm-table-add-col': { opacity: '1' },
    // Only the active row's and column's handles: Chrome's touch adjustment would send a tap near a hidden handle
    // to the handle instead of the cell.
    '.cm-table-row-handle': { display: 'none', width: '8px', height: '24px', marginTop: '-12px' },
    '.cm-table-col-handle': { display: 'none', width: '24px', height: '8px', marginLeft: '-12px' },
    'tr.is-active-row > * > .cm-table-row-handle, th.is-active-col > .cm-table-col-handle': { display: 'block' },
    '.cm-table-hint-desk': { display: 'none' },
    '.cm-table-hint-touch': { display: 'inline' },
    // Column width grip (2.32): only at the active column (a hidden grip would catch taps meant for the cells), wider.
    '.cm-table-col-resize': { display: 'none', right: '-9px', width: '17px' },
    '.cm-table-col-resize::after': { left: '7px', background: 'var(--border)' },
    'th.is-active-col > .cm-table-col-resize': { display: 'block' },
  },
  '.cm-hr-widget': { display: 'inline-block', width: '100%', borderTop: '1px solid var(--border)', verticalAlign: 'middle' },
  '.cm-ySelectionInfo': { fontFamily: 'var(--font-ui)', fontSize: '11px', padding: '1px 4px', borderRadius: 'calc(4px * var(--rs, 1))', opacity: '1', top: '-1.4em' },
  // zIndex: CodeMirror's default (500) would put tooltips (selection toolbar, autocomplete) above Spotlight, dialogs and menus.
  '.cm-tooltip': { border: '1px solid var(--border)', backgroundColor: 'var(--bg-elevated)', borderRadius: 'calc(8px * var(--rs, 1))', overflow: 'hidden', boxShadow: 'var(--shadow)', zIndex: '30' },
  // Suggestions like the app's menus: rounded rows with an icon, the folder below the name, a soft selection.
  '.cm-tooltip.cm-tooltip-autocomplete': { padding: '0', animation: 'fade .08s' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { padding: '4px', minWidth: '260px', maxWidth: 'min(420px, 92vw)', maxHeight: '320px', fontFamily: 'var(--font-ui)', fontSize: '13px' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li': {
    display: 'grid',
    gridTemplateColumns: 'auto 1fr',
    alignItems: 'center',
    columnGap: '10px',
    padding: '6px 10px !important',
    borderRadius: 'calc(5px * var(--rs, 1))',
    lineHeight: '1.3',
    color: 'var(--text)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li > *': { gridColumn: '2', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li > .cm-vault-completion-icon': { gridColumn: '1', gridRow: '1 / span 2', display: 'inline-flex', color: 'var(--text-muted)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li > .cm-vault-emoji': { fontSize: '16px', lineHeight: '1', width: '18px', justifyContent: 'center', color: 'var(--text)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--bg-hover) !important', color: 'var(--text) !important' },
  // Heading suggestions: the level as a small badge, the row indented per level (2.19).
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li > .cm-vault-completion-level': { fontSize: '10.5px', fontWeight: '600', minWidth: '20px', justifyContent: 'center', color: 'var(--text-faint)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-vault-level-2': { paddingLeft: '22px !important' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-vault-level-3': { paddingLeft: '34px !important' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-vault-level-4': { paddingLeft: '46px !important' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-vault-level-5': { paddingLeft: '58px !important' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li.cm-vault-level-6': { paddingLeft: '70px !important' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected] > .cm-vault-completion-icon': { color: 'var(--accent-text)' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section': {
    display: 'block',
    border: '0',
    padding: '8px 10px 3px !important',
    opacity: '1',
    fontSize: '11px',
    fontWeight: '600',
    letterSpacing: '0.04em',
    textTransform: 'uppercase',
    color: 'var(--text-faint)',
  },
  '.cm-tooltip.cm-tooltip-autocomplete > ul > completion-section:first-child': { paddingTop: '4px !important' },
  '.cm-completionMatchedText': { textDecoration: 'none', color: 'var(--accent-text)', fontWeight: '600' },
  '.cm-completionDetail': { display: 'block', color: 'var(--text-faint)', marginLeft: '0', fontStyle: 'normal', fontSize: '11.5px', whiteSpace: 'nowrap' },
  '.cm-panels': { backgroundColor: 'var(--bg-elevated) !important', color: 'var(--text) !important', borderColor: 'var(--border) !important' },
  // Search & replace panel (Ctrl+F): match the app's inputs/buttons. The CodeMirror base theme is
  // light-only (white fields, grey gradients) and unreadable in dark mode, hence the !important.
  '.cm-panel.cm-search': { fontFamily: 'var(--font-ui)', fontSize: '13px', padding: '6px 40px 4px 12px' },
  '.cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label': { margin: '3px 8px 3px 0 !important', verticalAlign: 'middle' },
  '.cm-search .cm-textfield': {
    fontSize: '13px',
    height: '28px',
    minWidth: '180px',
    padding: '0 8px',
    color: 'var(--text) !important',
    backgroundColor: 'var(--bg-secondary) !important',
    border: '1px solid var(--border) !important',
    borderRadius: 'var(--radius-sm)',
    outline: 'none',
  },
  '.cm-search .cm-textfield:focus': { borderColor: 'var(--accent) !important' },
  '.cm-search .cm-textfield::placeholder': { color: 'var(--text-faint)' },
  '.cm-search .cm-button': {
    fontSize: '12px',
    height: '28px',
    padding: '0 10px',
    color: 'var(--text) !important',
    backgroundColor: 'var(--bg-elevated) !important',
    backgroundImage: 'none !important',
    border: '1px solid var(--border) !important',
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
  },
  '.cm-search .cm-button:hover': { backgroundColor: 'var(--bg-hover) !important' },
  '.cm-search .cm-button:active': { backgroundImage: 'none !important', borderColor: 'var(--accent) !important' },
  '.cm-search label': { fontSize: '12px !important', color: 'var(--text-muted)', display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer' },
  '.cm-search input[type=checkbox]': { accentColor: 'var(--accent)', margin: '0 !important' },
  '.cm-search [name=close]': {
    margin: '0 !important',
    top: '6px !important',
    right: '8px !important',
    width: '26px',
    height: '26px',
    borderRadius: 'var(--radius-sm)',
    color: 'var(--text-muted) !important',
    fontSize: '18px !important',
    lineHeight: '1',
    cursor: 'pointer',
  },
  '.cm-search [name=close]:hover': { backgroundColor: 'var(--bg-hover) !important', color: 'var(--text) !important' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in srgb, var(--accent) 35%, transparent) !important', borderRadius: '2px' },
  // Text in a match in one readable colour – links (accent text) on the accent tint fall below 4.5:1 (2.18.2).
  '.cm-searchMatch, .cm-searchMatch *': { color: 'var(--text) !important' },
  // The current match: on the 60 % accent --text falls below 4.5:1 in dark mode (2.18.2), --highlight-text reads.
  '.cm-searchMatch-selected, .cm-searchMatch-selected *': { backgroundColor: 'color-mix(in srgb, var(--accent) 60%, transparent) !important', color: 'var(--find-current-text, var(--text)) !important' },
  '.cm-placeholder': { color: 'var(--text-faint)' },
});

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>['resolveInner']>;

/**
 * Whether `pos` is inside code. Inline code and closed fences strictly (right after the closing backtick or
 * fence is outside); an unclosed fence and indented code also at their end (typing there continues the code).
 */
export function inCode(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name === 'InlineCode' && n.from < pos && pos < n.to) return true;
      if (n.name === 'FencedCode' && n.from < pos && (pos < n.to || n.getChildren('CodeMark').length < 2)) return true;
      if (n.name === 'CodeBlock' && n.from <= pos && pos <= n.to) return true;
    }
  }
  return false;
}

/** Whether `pos` is inside the YAML frontmatter (between the opening `---` and the start of the closing line). */
export function inFrontmatter(state: EditorState, pos: number): boolean {
  const first = state.doc.line(1);
  if (first.text.trimEnd() !== '---' || pos <= first.from) return false;
  for (let i = 2; i <= Math.min(state.doc.lines, 2000); i++) {
    const l = state.doc.line(i);
    if (/^(---|\.\.\.)\s*$/.test(l.text)) return pos <= l.from;
  }
  return false;
}

/** The options the editor was made with (for pasting from a menu, outside the paste event). */
const editorOptionsFacet = Facet.define<MarkdownEditorOptions, MarkdownEditorOptions | null>({ combine: (v) => v[0] ?? null });

/**
 * The clipboard rules (paste.ts) applied to `data`: true when handled – files are uploaded and linked,
 * Markdown/link text inserted. False: the default paste (`text/plain`) applies.
 */
function applyPaste(view: EditorView, data: ClipboardLike | null, opts: MarkdownEditorOptions, plain: boolean): boolean {
  if (view.state.readOnly) return false;
  const ranges = view.state.selection.ranges;
  // Inside code or frontmatter: text stays as it is (no HTML → Markdown, no link), files are still uploaded.
  const raw = inCode(view.state, ranges[0].from) || inFrontmatter(view.state, ranges[0].from);
  const selection = ranges.length === 1 && !raw ? view.state.sliceDoc(ranges[0].from, ranges[0].to) : '';
  // "Eingefügtes HTML in Markdown umwandeln" off (Q-169): the HTML is ignored like inside code, files stay.
  const plan = planPaste(data, { plain, selection, markdown: !raw && view.state.facet(pasteHtmlToMarkdown), linkFor: opts.linkFor ?? defaultFileLink });
  if (!plan) return false;
  if (plan.kind === 'text') {
    view.dispatch(view.state.replaceSelection(plan.text), { userEvent: 'input.paste', scrollIntoView: true });
    return true;
  }
  if (!opts.onFiles) return false;
  const files = plan.kind === 'files' ? Promise.resolve(plan.files) : imageSourcesToFiles(plan.srcs);
  void files.then((f) => (f.length ? insertFiles(view, f, opts) : undefined));
  return true;
}

/** Pastes clipboard content read without a paste event (context menu "Einfügen", readClipboard()) like Mod+V would. */
export function pasteClipboard(view: EditorView, data: ClipboardLike): void {
  const opts = view.state.facet(editorOptionsFacet);
  if (view.state.readOnly) return;
  if (opts && applyPaste(view, data, opts, false)) return;
  const text = data.getData('text/plain');
  if (text) view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
}

/**
 * Mod-Shift-V pastes plain text (no HTML → Markdown, no files). The key is not swallowed: browsers that
 * paste on it fire `paste`, which then sees the flag. Where nothing happens, the clipboard text is read.
 */
const plainPasteKeymap = keymap.of([
  {
    key: 'Mod-Shift-v',
    run(view) {
      if (view.state.readOnly) return false;
      armPlainPaste(view);
      setTimeout(() => {
        // No paste event came; meanwhile the focus may have moved or the note became read-only.
        if (!takePlainPaste(view) || !view.hasFocus || view.state.readOnly) return;
        void navigator.clipboard
          ?.readText()
          .then((text) => text && view.hasFocus && !view.state.readOnly && view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true }))
          .catch(() => {});
      }, 120);
      return false;
    },
  },
]);

/** Click handling for links and tags in the editor. */
function linkHandlers(opts: MarkdownEditorOptions): Extension {
  return EditorView.domEventHandlers({
    mousedown(e, view) {
      // Only the primary button follows links; right-click opens the context menu.
      if (e.button !== 0) return false;
      const el = e.target as HTMLElement;
      const wiki = el.closest('.cm-wikilink') as HTMLElement | null;
      const mod = e.metaKey || e.ctrlKey;
      if (wiki && opts.onOpenLink && (wiki.classList.contains('cm-wikilink-rendered') || mod)) {
        e.preventDefault();
        opts.onOpenLink(wiki.dataset.target ?? '', { newTab: mod, heading: wiki.dataset.heading });
        return true;
      }
      const url = el.closest('.cm-md-link') as HTMLElement | null;
      if (url?.dataset.url && opts.onOpenUrl && (mod || !view.hasFocus)) {
        e.preventDefault();
        opts.onOpenUrl(url.dataset.url);
        return true;
      }
      const tag = el.closest('.cm-tag') as HTMLElement | null;
      if (tag?.dataset.tag && opts.onTagClick && mod) {
        e.preventDefault();
        opts.onTagClick(tag.dataset.tag);
        return true;
      }
      return false;
    },
    paste(e, view) {
      // Clipboard rules live in paste.ts: files from `items` and `files` (WKWebView leaves `files` empty),
      // images that only come as HTML, a URL over a selection, HTML → Markdown; Mod-Shift-V = plain text.
      if (!applyPaste(view, e.clipboardData, opts, takePlainPaste(view))) return false;
      e.preventDefault();
      return true;
    },
    drop: (e, view) => handleDrop(e, view, opts),
  });
}

/**
 * What was dragged out of the file tree: the tree says it (`application/x-vault-type`); without that the file list
 * decides – and while it is being updated (Q-100: a tree update right after other changes), a path with files below
 * it is a folder, any other path with an extension a file.
 */
export function droppedKind(path: string, type: string, files: readonly string[]): 'file' | 'folder' {
  if (type === 'file' || type === 'folder') return type;
  if (files.includes(path)) return 'file';
  if (files.some((f) => f.startsWith(path + '/'))) return 'folder';
  return /\.[^./]+$/.test(path) ? 'file' : 'folder';
}

/**
 * A drop out of a file tree: 'foreign' when it comes from another vault's tree (another window); the type the tree
 * sends counts only with the vault id of this editor – without one, only the file list decides.
 */
export function treeDrop(getData: (type: string) => string, path: string, opts: Pick<MarkdownEditorOptions, 'getFiles' | 'vaultId'>): 'file' | 'folder' | 'foreign' {
  const from = getData('application/x-vault-id');
  if (!from || !opts.vaultId) return opts.getFiles().includes(path) ? 'file' : 'folder';
  if (from !== opts.vaultId) return 'foreign';
  return droppedKind(path, getData('application/x-vault-type'), opts.getFiles());
}

/**
 * Drop into the editor: a file dragged out of the file tree is linked where it is dropped (image → embed,
 * note → [[Note]], in the vault's link format); files from outside are uploaded and linked.
 */
export function handleDrop(e: DragEvent, view: EditorView, opts: MarkdownEditorOptions): boolean {
  const vaultPath = e.dataTransfer?.getData('application/x-vault-path') ?? '';
  const files = [...(e.dataTransfer?.files ?? [])];
  if (!vaultPath && (!files.length || !opts.onFiles)) return false;
  // Never let the browser open a dropped file instead; read-only notes take nothing.
  e.preventDefault();
  if (view.state.readOnly) return true;
  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
  if (vaultPath) {
    // Folders and files of another vault are not linked.
    if (treeDrop((t) => e.dataTransfer?.getData(t) ?? '', vaultPath, opts) !== 'file') return true;
    // Embeddable files (images, PDF, audio, video) as ![[…]] like Obsidian, notes and the rest as [[…]].
    insertFileLinks(view, [(opts.linkFor ?? defaultFileLink)(vaultPath, isEmbeddable(vaultPath))], { at: pos ?? undefined, userEvent: 'input.drop' });
    view.focus();
    return true;
  }
  if (pos !== null) view.dispatch({ selection: { anchor: pos } });
  void insertFiles(view, files, opts, 'input.drop');
  return true;
}

/**
 * Uploads pasted/dropped files (opts.onFiles) and links them at the selection in the vault's link format
 * (opts.linkFor): images, PDFs, audio and video as embeds like Obsidian, other files as links.
 */
export async function insertFiles(view: EditorView, files: File[], opts: MarkdownEditorOptions, userEvent = 'input.paste'): Promise<void> {
  if (!opts.onFiles || view.state.readOnly) return;
  const sel = view.state.selection.main;
  const done = opts.onUploadStart?.(view, sel.from, sel.to);
  let orphaned: string[] = [];
  try {
    const paths = await opts.onFiles(files);
    if (!paths.length) return;
    const linkFor = opts.linkFor ?? defaultFileLink;
    const links = paths.map((p) => linkFor(p, isEmbeddable(p)));
    // The note was switched during the upload (Q-135): this view is gone, the host links the files in the note. Read-only
    // meanwhile: readOnlyGuard would drop the links without a word – the host offers them instead.
    if (isDestroyed(view) || view.state.readOnly) orphaned = links;
    else insertFileLinks(view, links, { userEvent });
  } finally {
    done?.(orphaned);
  }
}

/** The view was destroyed (its note closed); CodeMirror keeps that in a private field (else: its DOM is gone). */
function isDestroyed(view: EditorView): boolean {
  const destroyed = (view as unknown as { destroyed?: unknown }).destroyed;
  return typeof destroyed === 'boolean' ? destroyed : view.dom?.isConnected === false;
}

/** The editor's link builder (MarkdownEditorOptions.linkFor), for code outside the editor that inserts links. */
const linkForFacet = Facet.define<(path: string, embed: boolean) => string, ((path: string, embed: boolean) => string) | null>({ combine: (v) => v[0] ?? null });

/** Link markup for `path` in the format of the editor's vault (fallback `![[name]]` / `[[Note]]`). */
export function fileLinkIn(state: EditorState, path: string, embed: boolean): string {
  return (state.facet(linkForFacet) ?? defaultFileLink)(path, embed);
}

/** Writing suggestions (2.19, K9): never in code or the frontmatter. */
export function ghostText(opts: GhostTextOptions): Extension {
  return ghostTextExtension({ skip: (state, pos) => inCode(state, pos) || inFrontmatter(state, pos), ...opts });
}

/** Inserts link markup at `at` (or over the selection); the cursor goes behind it. */
export function insertFileLinks(view: EditorView, links: string[], o: { at?: number; userEvent?: string } = {}) {
  if (!links.length) return;
  const sel = view.state.selection.main;
  const from = o.at ?? sel.from;
  const to = o.at ?? sel.to;
  const insert = linkInsertText(links, view.state.sliceDoc(Math.max(0, from - 1), from), view.state.sliceDoc(to, to + 1));
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: o.userEvent ?? 'input.paste' });
}

/** The user event of a link appended at the note's end (no place of the user's: it does not count as one). */
const APPEND_EVENT = 'input.paste.append';

/**
 * Whether the user put the cursor somewhere since the editor was made (2.19.1, B-9): a click, arrow keys, typing –
 * not the autofocus at the start of a freshly opened note, a restored place or a remote change.
 */
const userCursorField = StateField.define<boolean>({
  create: () => false,
  update(placed, tr) {
    if (placed) return true;
    const event = tr.annotation(Transaction.userEvent);
    if (!event || event === APPEND_EVENT) return false;
    return ['select', 'input', 'delete', 'move', 'undo', 'redo'].some((e) => tr.isUserEvent(e));
  },
});

/**
 * Where a link from outside the text (the similar notes' "Verlinken") goes: at the cursor when the user put it there –
 * else, or in the frontmatter, or at the start of a heading (from "# Ziele" "[[Team]] # Ziele" broke the heading) – as
 * a line of its own at the end of the note (B-9).
 */
export function linkPlace(state: EditorState): 'cursor' | 'end' {
  return linkTarget(state).place;
}

/** `linkPlace` and the position at the cursor it means. */
export function linkTarget(state: EditorState): { place: 'cursor' | 'end'; pos: number } {
  const end = { place: 'end' as const, pos: state.doc.length };
  if (!state.field(userCursorField, false)) return end;
  // A selection is never replaced: the link goes behind its end (also one made by the search); a whole line taken
  // with its line break (triple click) ends on that line, not at the start of the next one.
  const sel = state.selection.main;
  let pos = sel.to > sel.from && state.doc.lineAt(sel.to).from === sel.to ? sel.to - 1 : sel.to;
  if (inFrontmatterBlock(state, pos)) return end;
  const line = state.doc.lineAt(pos);
  // In the middle of a word or tag: behind it ("Dr [[Team]] ei", "# [[Team]] tag" made a tag a heading).
  const at = pos - line.from;
  if (at > 0 && /\S/.test(line.text[at - 1]) && /\S/.test(line.text[at] ?? '')) {
    const gap = line.text.slice(at).search(/\s/);
    pos = line.from + (gap < 0 ? line.text.length : at + gap);
  }
  // In the Markdown prefix of a line ("## ", "- [ ] ", "> ", also nested): "# [[Team]] # Ziele" broke it (B-9 M2);
  // before a "#" at the start of a line (a heading or a tag) too.
  if (pos - line.from < markdownPrefix(line.text) || (pos === line.from && line.text.startsWith('#'))) return end;
  return { place: 'cursor', pos };
}

/** The frontmatter with its fences: from the start of the note up to the end of the closing `---` line. */
function inFrontmatterBlock(state: EditorState, pos: number): boolean {
  const first = state.doc.line(1);
  if (first.text.trimEnd() !== '---') return false;
  for (let i = 2; i <= Math.min(state.doc.lines, 2000); i++) {
    const l = state.doc.line(i);
    if (/^(---|\.\.\.)\s*$/.test(l.text)) return pos <= l.to;
  }
  return false;
}

/**
 * Length of a line's Markdown prefix: quotes, list marks and task boxes (nested) and a heading's #s with their
 * blank; a heading of #s only counts whole. Inside it a link breaks the structure.
 */
export function markdownPrefix(text: string): number {
  const m = /^(?:[ \t]*(?:>[ \t]?|[-*+][ \t]+(?:\[.\][ \t]+)?|\d{1,9}[.)][ \t]+(?:\[.\][ \t]+)?))*(?:[ \t]*#{1,6}(?:[ \t]+|$))?/.exec(text);
  const len = m ? m[0].length : 0;
  // A task box at the end of the line without a blank after it ("- [ ]") is still the prefix.
  const box = /^(?:[ \t]*(?:>[ \t]?|[-*+][ \t]+|\d{1,9}[.)][ \t]+))*\[.\]$/.exec(text);
  return box ? text.length : len;
}

/** The text that appends links after `doc` (or its end) as lines of their own, after a blank line where needed. */
export function linkAppendText(doc: string, links: string[]): string {
  const text = links.join('\n');
  if (!doc || doc.endsWith('\n\n')) return text;
  return (doc.endsWith('\n') ? '\n' : '\n\n') + text;
}

/**
 * Puts links where `linkPlace` says: at the cursor (`insertFileLinks`) or at the end of the note – one change of the
 * editor (and so of the shared document), undone with Mod+Z; the cursor stays, the view scrolls to the links.
 */
export function placeFileLinks(view: EditorView, links: string[]) {
  if (!links.length) return;
  // Behind the selection's end, a blank between where needed: a button of the side panel replaces no text.
  const target = linkTarget(view.state);
  if (target.place === 'cursor') return insertFileLinks(view, links, { at: target.pos, userEvent: 'input.paste' });
  const end = view.state.doc.length;
  // The last two characters decide (a large note is not copied).
  const insert = linkAppendText(view.state.sliceDoc(Math.max(0, end - 2), end), links);
  view.dispatch({ changes: { from: end, insert }, effects: EditorView.scrollIntoView(end + insert.length, { y: 'nearest' }), userEvent: APPEND_EVENT });
}

/** German UI strings for CodeMirror's built-in panels (search & replace). */
const germanPhrases = EditorState.phrases.of({
  get Find() {
    return tr('Suchen');
  },
  get Replace() {
    return tr('Ersetzen');
  },
  get next() {
    return tr('Weiter');
  },
  get previous() {
    return tr('Zurück');
  },
  get all() {
    return tr('Alle');
  },
  get 'match case'() {
    return tr('Groß-/Kleinschreibung');
  },
  get regexp() {
    return tr('Regulärer Ausdruck');
  },
  get 'by word'() {
    return tr('Ganzes Wort');
  },
  get replace() {
    return tr('Ersetzen');
  },
  get 'replace all'() {
    return tr('Alle ersetzen');
  },
  get close() {
    return tr('Schließen');
  },
  get 'current match'() {
    return tr('aktueller Treffer');
  },
  get 'on line'() {
    return tr('in Zeile');
  },
  get 'replaced $ matches'() {
    return tr('$ Treffer ersetzt');
  },
  get 'replaced match on line $'() {
    return tr('Treffer in Zeile $ ersetzt');
  },
  get 'Go to line'() {
    return tr('Gehe zu Zeile');
  },
  get go() {
    return tr('Los');
  },
});

/** Markdown editing extensions (without collaboration – add yCollab separately). */
export function markdownEditor(opts: MarkdownEditorOptions): Extension[] {
  const local = opts.history !== false;
  return [
    // A cell edit in a table is an undo step of its own (the host wires its own undo manager, see tableUndoGroups).
    ...(local ? [history(), tableUndoGroups()] : []),
    drawSelection(),
    dropCursor(),
    indentOnInput(),
    bracketMatching(),
    rectangularSelection(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    germanPhrases,
    EditorView.lineWrapping,
    // Wrapped list items continue under their text (2.20).
    listHang(),
    listHangTheme,
    EditorState.allowMultipleSelections.of(true),
    // Read-only blocks every local change, not just typing (Q-12).
    readOnlyGuard,
    // Tasks with any status character ([/], [-]) like Obsidian (Q-40); long runs of spaces in linear time (Q-157).
    // $…$ / $$…$$ as math, not markdown (2.19, `mathSyntax`). Disable Lezer's built-in `:emoji:` highlighter.
    markdown({ base: markdownLanguage, addKeymap: false, extensions: [{ remove: ['Emoji'] }, anyTaskList, spaceRuns, mathSyntax] }),
    // Before the Enter of lists (editorPrefs): a suggestion on screen wins (B-10).
    Prec.highest(keymap.of([{ key: 'Enter', run: (view) => enterTakesSuggestion(view) }])),
    editorPrefs.of(prefsExtension(opts.prefs ?? DEFAULT_EDITOR_PREFS)),
    syntaxHighlighting(highlight),
    emojiAutoReplace,
    autocompletion({
      // One source (B-10: several disabled the list after every key); Enter takes what is shown at once – a list that
      // opened just now (the first "[[" loads the aliases) ignored Enter for 75 ms.
      override: [firstCompletion(linkCompletion(opts.getFiles, opts.getVaults, opts.getVaultFiles, opts.linkFor, { getAliases: opts.getAliases, getOutline: opts.getOutline, assignBlockId: opts.assignBlockId }), highlightColorCompletion, ...(opts.getTags ? [tagCompletion(opts.getTags)] : []), emojiCompletion)],
      interactionDelay: 0,
      icons: false,
      addToOptions: [{ render: completionIcon, position: 20 }],
      // Headings indented by their level (like Obsidian's heading suggestions).
      optionClass: (c) => ((c as HeadingCompletion).level ? `cm-vault-heading-option cm-vault-level-${(c as HeadingCompletion).level}` : ''),
    }),
    reopenLinkCompletion,
    userCursorField,
    // Tab / Shift+Tab in numbered lists number them anew (Q-38); elsewhere the default indentation.
    keymap.of([...defaultKeymap, ...searchKeymap, ...(local ? historyKeymap : []), ...completionKeymap, { key: 'Tab', run: indentList(true), shift: indentList(false) }, indentWithTab]),
    ...(opts.linkFor ? [linkForFacet.of(opts.linkFor)] : []),
    linkHandlers(opts),
    editorOptionsFacet.of(opts),
    plainPasteKeymap,
    editorTheme,
    ...(opts.placeholder ? [placeholderExt(opts.placeholder)] : []),
  ];
}
