import { syntaxTree } from '@codemirror/language';
import { MapMode, RangeSetBuilder, StateEffect, StateField, type EditorState, type Extension, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import type { markdown } from '@codemirror/lang-markdown';
import { WIKILINK_RE, TAG_RE, IMAGE_EXTENSIONS, HIGHLIGHT_RE, framablePdf, highlightColorOf, imageAltFromHref, maskLinkTargets, mediaEmbed, mediaKind, mediaSrc, parseImageSize, safeStyle, type HighlightColor, type MediaEmbed } from '@vault/markdown';
import { attachResize, imageLabel } from './image-resize.js';
import { parseColorLine } from './color-model.js';

import { basename, t } from '@vault/shared';
export interface LivePreviewOptions {
  /** Returns the URL of an embedded vault file (![[x.png]], ![[x.pdf]], ![[ton.mp3]], ![[clip.mp4]]), or null. */
  resolveImage?: (target: string) => string | null;
  /**
   * The vault path a link target resolves to, or null. PDF, audio and video play only when the file they resolve to is
   * of that kind: `![[x.pdf]]` may resolve to the note `x.pdf.md`, whose download a frame would start (2.19, N1).
   */
  resolvePath?: (target: string) => string | null;
  /** Whether a wikilink target exists (unresolved links are dimmed). */
  linkExists?: (target: string) => boolean;
  /** Whether a wikilink target points into another vault ([[Vault:Note]]): shown as just the note or vault name. */
  isVaultLink?: (target: string) => boolean;
  /** Click on the colour swatch of a highlight (opens a colour picker); `from` is the highlight start. */
  onHighlightSwatch?: (view: EditorView, from: number, anchor: HTMLElement) => void;
}

const hide = Decoration.replace({});
/** Hidden HTML tags of colour markup: always hidden in live preview and atomic for cursor and deletion. */
const hideTag = Decoration.replace({});

/** Dispatch to rebuild live-preview decorations (e.g. after an image finished loading). */
export const refreshLivePreview = StateEffect.define<null>();

/** Folds or unfolds the callout whose first line starts at the position (the text stays as it is, like Obsidian). */
export const toggleCalloutFold = StateEffect.define<number>({ map: (v, m) => m.mapPos(v, 1) });

/** Callouts folded or unfolded by a click, against their `-`/`+` (line starts of their first lines; per editor, not saved). */
export const calloutFolds = StateField.define<readonly number[]>({
  create: () => [],
  update(v, tr) {
    let out = v;
    if (tr.docChanged && v.length) out = v.map((p) => tr.changes.mapPos(p, 1, MapMode.TrackDel)).filter((p): p is number => p !== null);
    for (const e of tr.effects) if (e.is(toggleCalloutFold)) out = out.includes(e.value) ? out.filter((p) => p !== e.value) : [...out, e.value];
    return out;
  },
});

/** Whether the callout starting at `from` with the fold mark `fold` (`-` folded, `+` open) is folded now. */
export function calloutFolded(state: EditorState, from: number, fold: string): boolean {
  const toggled = state.field(calloutFolds, false)?.includes(from) ?? false;
  return (fold === '-') !== toggled;
}

/** Lezer leaf parser of a task item (as in @lezer/markdown's TaskList). */
class AnyTaskParser {
  nextLine() {
    return false;
  }
  finish(cx: any, leaf: any) {
    cx.addLeafElement(leaf, cx.elt('Task', leaf.start, leaf.start + leaf.content.length, [cx.elt('TaskMarker', leaf.start, leaf.start + 3), ...cx.parser.parseInline(leaf.content.slice(3), leaf.start + 3)]));
    return true;
  }
}

/**
 * Tasks with any status character (`- [/]`, `- [-]`, `- [>]`), like Obsidian: GFM only knows `[ ]` and `[x]` (Q-40).
 * Every character but a space counts as done. For `markdown({ extensions })`.
 */
export const anyTaskList: NonNullable<NonNullable<Parameters<typeof markdown>[0]>['extensions']> = {
  parseBlock: [
    {
      name: 'TaskListAny',
      leaf: (cx: any, leaf: any) => (/^\[[^\]\s]\][ \t]/.test(leaf.content) && cx.parentType().name === 'ListItem' ? (new AnyTaskParser() as any) : null),
      after: 'TaskList',
    },
  ],
};

/** Change that ticks or unticks the task box whose "[ ]" starts at `pos`; null if read-only (Q-12) or no task box. */
export function taskToggle(state: EditorState, pos: number): { changes: { from: number; to: number; insert: string } } | null {
  if (state.readOnly) return null;
  const marker = state.doc.sliceString(pos, pos + 3);
  // Any status character counts as done (`[/]`, `[-]`, like Obsidian, Q-40): a click opens the task again.
  if (!/^\[[^\]\n]\]$/.test(marker)) return null;
  return { changes: { from: pos + 1, to: pos + 2, insert: marker[1] === ' ' ? 'x' : ' ' } };
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(other: CheckboxWidget) {
    return other.checked === this.checked;
  }
  toDOM() {
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = this.checked;
    box.className = 'cm-task-checkbox';
    box.setAttribute('aria-label', this.checked ? t('Aufgabe erledigt') : t('Aufgabe offen'));
    return box;
  }
  ignoreEvent() {
    return false;
  }
}

/** Colour swatch shown in place of the colour emoji while the cursor is inside a highlight. */
class HighlightSwatchWidget extends WidgetType {
  constructor(
    readonly color: HighlightColor | null,
    readonly from: number,
  ) {
    super();
  }
  eq(other: HighlightSwatchWidget) {
    return other.color === this.color && other.from === this.from;
  }
  toDOM() {
    const b = document.createElement('span');
    b.className = `cm-hl-swatch ${this.color ? `hl-${this.color}` : 'hl-default'}`;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', t('Farbe der Hervorhebung ändern'));
    b.title = t('Farbe ändern');
    b.dataset.from = String(this.from);
    return b;
  }
  ignoreEvent() {
    return false;
  }
}

/**
 * Re-measures the line heights after a widget changed its size on its own (a picture finished loading). requestMeasure
 * alone is not enough: CodeMirror re-reads the line heights only after a DOM update or when the content's height
 * changed – in a note shorter than the editor the content keeps its minimum height (100 %), its height map stays stale
 * and every position below the picture maps to the wrong line (a drop beside it landed at the note's end, pack2182
 * A-1). `mustMeasureContent` is CodeMirror's own flag for that (internal; without it only requestMeasure).
 */
export function remeasureContent(view: EditorView): void {
  const vs = (view as unknown as { viewState?: { mustMeasureContent?: unknown } }).viewState;
  if (vs && 'mustMeasureContent' in vs && !vs.mustMeasureContent) vs.mustMeasureContent = true;
  view.requestMeasure();
}

export class ImageWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly alt: string,
    readonly width: number | null,
    readonly height: number | null = null,
    /** Shown behind the embed the cursor is in (not replacing it): where resizing looks for the link. */
    readonly after = false,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return other.src === this.src && other.width === this.width && other.height === this.height && other.alt === this.alt && other.after === this.after;
  }
  /**
   * On the picture itself the editor's handlers see Mod+click, double click/tap and the context menu (large view and
   * picture menu, Q-72). Everything else stays the widget's own: a plain click as before, the grip's pointer events
   * and its double click (reset the width), the keys of the focused picture.
   */
  ignoreEvent(e: Event) {
    const t = e.target as { closest?: (s: string) => unknown } | null;
    if (!t?.closest?.('img.cm-embed-image')) return true;
    if (e.type === 'contextmenu' || e.type === 'dblclick') return false;
    if (e.type === 'mousedown') return !((e as MouseEvent).metaKey || (e as MouseEvent).ctrlKey);
    return true;
  }
  private apply(wrap: HTMLElement, img: HTMLImageElement) {
    img.alt = this.alt;
    img.style.width = this.width ? `${this.width}px` : '';
    // |300x200: that box, the picture keeps its own ratio inside it (no distortion).
    img.style.aspectRatio = this.width && this.height ? `${this.width} / ${this.height}` : '';
    img.style.objectFit = this.width && this.height ? 'contain' : '';
    if (this.width) wrap.dataset.width = String(this.width);
    else delete wrap.dataset.width;
    if (this.after) wrap.dataset.after = '1';
    else delete wrap.dataset.after;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement('span');
    wrap.className = 'cm-image-embed';
    const img = document.createElement('img');
    img.src = this.src;
    img.className = 'cm-embed-image';
    img.draggable = false;
    // The loaded picture changes the line's height after CodeMirror measured it (pack2182 A-1, flaky under load).
    const measure = () => remeasureContent(view);
    img.addEventListener('load', measure);
    img.addEventListener('error', measure);
    wrap.append(img);
    this.apply(wrap, img);
    attachResize(view, wrap, img);
    return wrap;
  }
  /** A new size (after resizing) keeps the element: no reload of the picture, no flicker, the focus stays. */
  updateDOM(dom: HTMLElement, view: EditorView) {
    const img = dom.querySelector('img');
    if (!img || img.getAttribute('src') !== this.src) return false;
    this.apply(dom, img);
    dom.setAttribute('aria-label', imageLabel(view, this.alt));
    return true;
  }
}

/** An embedded PDF, audio or video file (![[x.pdf#page=3]], ![[ton.mp3]], ![[clip.mp4|400]]), like the reading view. */
export class MediaWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly media: MediaEmbed,
    readonly name: string,
    /** The link target as written (a PDF that cannot be framed is a link to it). */
    readonly target = name,
  ) {
    super();
  }
  eq(other: MediaWidget) {
    const a = this.media;
    const b = other.media;
    return other.src === this.src && other.target === this.target && a.kind === b.kind && a.page === b.page && a.width === b.width && a.height === b.height;
  }
  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = `cm-media-embed cm-media-${this.media.kind}`;
    const { kind, width, height } = this.media;
    if (kind === 'pdf' && !framablePdf(this.src)) {
      // Native apps (blob: address, no CSP of the server's answer): no frame, which would run in the app's origin –
      // a link that opens the file in its tab (2.19, H1).
      const link = document.createElement('span');
      link.className = 'cm-wikilink cm-wikilink-rendered cm-media-link';
      link.dataset.target = this.target;
      link.textContent = this.name;
      wrap.append(link);
      return wrap;
    }
    // A PDF without the sandbox attribute (it always blocks the browser's PDF viewer, H1): the server's answer isolates
    // it (CSP sandbox, type by name, nosniff), only addresses it answers are framed (framablePdf).
    const el = document.createElement(kind === 'pdf' ? 'iframe' : kind) as HTMLIFrameElement | HTMLMediaElement;
    if (kind === 'pdf') {
      el.setAttribute('loading', 'lazy');
    } else {
      el.setAttribute('controls', '');
      el.setAttribute('preload', 'metadata');
    }
    el.src = mediaSrc(this.src, this.media);
    el.title = this.name;
    el.className = `cm-embed-${kind}`;
    if (width) el.style.width = `${width}px`;
    if (height && kind !== 'audio') el.style.height = `${height}px`;
    wrap.append(el);
    return wrap;
  }
  /** The player and the PDF keep their own clicks, keys and scrolling (the link of a PDF goes to the editor's handler). */
  ignoreEvent(e: Event) {
    return !(e.target as { closest?: (s: string) => unknown } | null)?.closest?.('.cm-media-link');
  }
  get estimatedHeight() {
    return this.media.kind === 'audio' ? 54 : this.media.height ?? (this.media.kind === 'pdf' ? 480 : 300);
  }
}

/** " > " between a link's note and its heading or block (`[[Ziel#Teil]]` → "Ziel > Teil", B-13); part of the link. */
class LinkSeparatorWidget extends WidgetType {
  constructor(
    readonly cls: string,
    readonly attrs: Record<string, string>,
  ) {
    super();
  }
  eq(other: LinkSeparatorWidget) {
    return other.cls === this.cls && JSON.stringify(other.attrs) === JSON.stringify(this.attrs);
  }
  toDOM() {
    const span = document.createElement('span');
    span.className = this.cls;
    for (const [k, v] of Object.entries(this.attrs)) span.setAttribute(k, v);
    span.textContent = ' > ';
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

/**
 * A callout title as plain words for the label of its fold arrow (2.19.1, B-11): no Markdown, links as their text, a
 * formula as its TeX without the dollars ("Einklappbar $E=mc^2$" → "Einklappbar E=mc^2"). Linear regexes only (S-65).
 */
export function plainCalloutTitle(md: string): string {
  return md
    .replace(/\$\$([^$\n]+)\$\$/g, '$1')
    .replace(/\$([^\s$][^$\n]*)\$/g, (whole, tex: string) => (/\s$/.test(tex) ? whole : tex))
    .replace(/!?\[\[([^\[\]\n|]*)\|([^\[\]\n]*)\]\]/g, '$2')
    .replace(/!?\[\[([^\[\]\n|]*)\]\]/g, (_m, link: string) => (link.startsWith('#') ? link.slice(1) : link.replace('#', ' > ')))
    .replace(/!?\[([^[\]\n]*)\]\([^()\n]*\)/g, '$1')
    .replace(/<[^<>\n]*>/g, '')
    .replace(/\*\*|__|~~|==|`|\*/g, '')
    .replace(/(^|\s)_|_(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The arrow of a foldable callout title (`> [!note]-`): a click folds or unfolds it. */
class CalloutFoldWidget extends WidgetType {
  constructor(
    readonly folded: boolean,
    readonly from: number,
    readonly title: string,
  ) {
    super();
  }
  eq(other: CalloutFoldWidget) {
    return other.folded === this.folded && other.from === this.from && other.title === this.title;
  }
  toDOM(view: EditorView) {
    const b = document.createElement('span');
    b.setAttribute('role', 'button');
    // Reachable with Tab and usable with Enter / Space (K4); not part of the editable text.
    b.tabIndex = 0;
    b.contentEditable = 'false';
    this.apply(b);
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      view.dispatch({ effects: toggleCalloutFold.of(Number(b.dataset.from)) });
    });
    return b;
  }
  private apply(b: HTMLElement) {
    b.className = `cm-callout-fold${this.folded ? ' is-folded' : ''}`;
    b.setAttribute('aria-expanded', String(!this.folded));
    b.setAttribute('aria-label', t(this.folded ? '{name} aufklappen' : '{name} einklappen', { name: this.title }));
    b.dataset.from = String(this.from);
  }
  /** Folded or unfolded: the same element (the keyboard focus stays on it). */
  updateDOM(dom: HTMLElement) {
    this.apply(dom);
    return true;
  }
  /** Keys on the focused arrow are its own; clicks go to the live preview's handler (it folds). */
  ignoreEvent(e: Event) {
    return e.type.startsWith('key');
  }
}

/** A reference definition `[label]: Ziel` (line start, up to 3 spaces). */
export interface LinkDefinition {
  from: number;
  label: string;
  url: string;
}

const DEFINITION_RE = /^ {0,3}\[((?:[^\]\\\n]|\\.){1,999})\]:[ \t]*(?:<([^>\n]*)>|(\S+))/;

/** Definitions on lines first..last (numbers), line by line – no syntax tree, so also past where the parse got (K1). */
function scanDefinitions(doc: Text, first: number, last: number): LinkDefinition[] {
  const out: LinkDefinition[] = [];
  let pos = doc.line(first).from;
  for (const text of doc.iterLines(first, last + 1)) {
    const from = pos;
    pos += text.length + 1;
    if (!text.includes(']:')) continue;
    const m = DEFINITION_RE.exec(text);
    if (m && !/^[!^]/.test(m[1])) out.push({ from, label: normalizeLabel(m[1]), url: m[2] ?? m[3] });
  }
  return out;
}

/**
 * The reference definitions of the note, kept line by line (2.19, K1): an edit rescans only its lines – before, every
 * key read all block nodes of the tree (up to 200 ms in long lists), and definitions past the parse were never found.
 */
export const linkDefinitions = StateField.define<readonly LinkDefinition[]>({
  create: (state) => scanDefinitions(state.doc, 1, state.doc.lines),
  update(defs, tr) {
    if (!tr.docChanged) return defs;
    let lo = Infinity;
    let hi = -1;
    tr.changes.iterChangedRanges((_fa, _ta, fb, tb) => {
      lo = Math.min(lo, fb);
      hi = Math.max(hi, tb);
    });
    const doc = tr.state.doc;
    const first = doc.lineAt(lo);
    const last = doc.lineAt(hi);
    const kept = defs.map((d) => ({ ...d, from: tr.changes.mapPos(d.from, 1) })).filter((d) => d.from < first.from || d.from > last.to);
    return [...kept, ...scanDefinitions(doc, first.number, last.number)].sort((a, b) => a.from - b.from);
  },
});

const fallbackDefinitions = new WeakMap<Text, readonly LinkDefinition[]>();

/**
 * The target of a reference link (`[text][ref]`, `[text][]`, `[ref]` with `[ref]: Ziel.md` somewhere in the note),
 * or null when the note defines no such reference (then it is plain text, as in CommonMark). The first definition of a
 * label counts; none in code.
 */
export function referenceTarget(state: EditorState, label: string): string | null {
  let defs = state.field(linkDefinitions, false);
  if (!defs) {
    defs = fallbackDefinitions.get(state.doc);
    if (!defs) fallbackDefinitions.set(state.doc, (defs = scanDefinitions(state.doc, 1, state.doc.lines)));
  }
  const key = normalizeLabel(label);
  for (const d of defs) if (d.label === key && !definitionInCode(state, d.from)) return d.url;
  return null;
}

/** A definition line inside a code block is none. */
function definitionInCode(state: EditorState, pos: number): boolean {
  for (let n: { name: string; parent: any } | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (n.name === 'FencedCode' || n.name === 'CodeBlock') return true;
  return false;
}

/** Reference labels match case-insensitively, runs of white space as one (CommonMark). */
const normalizeLabel = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();

class BulletWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const dot = document.createElement('span');
    dot.className = 'cm-bullet';
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }
}
const bullet = Decoration.replace({ widget: new BulletWidget() });

const CALLOUT_RE = /^(\s*>\s*)\[!([\w-]+)\]([+-]?)\s*/;

class CalloutTitleWidget extends WidgetType {
  constructor(readonly title: string) {
    super();
  }
  eq(o: CalloutTitleWidget) {
    return o.title === this.title;
  }
  toDOM() {
    const el = document.createElement('span');
    el.className = 'cm-callout-default-title';
    el.textContent = this.title;
    return el;
  }
}

class HrWidget extends WidgetType {
  toDOM() {
    const hr = document.createElement('span');
    hr.className = 'cm-hr-widget';
    return hr;
  }
}

/** The embed only when the target resolves to a file of the kind its name says (else the link stays a link, N1). */
function mediaOf(opts: LivePreviewOptions, target: string, media: MediaEmbed | null): MediaEmbed | null {
  if (!media || !opts.resolvePath) return null;
  const path = opts.resolvePath(target);
  return path && mediaKind(path) === media.kind ? media : null;
}

/** %XX decoded (kept as written when malformed). */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Nesting depth of a list item (1 = top level). */
function listLevel(node: { parent: any }): number {
  let level = 0;
  for (let n = node.parent; n; n = n.parent) if (n.name === 'BulletList' || n.name === 'OrderedList') level++;
  return Math.max(1, level);
}

/** True if any selection range touches [from, to]. */
function touches(state: EditorState, from: number, to: number): boolean {
  for (const r of state.selection.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

function lineTouches(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return touches(state, line.from, line.to);
}

/** Exported for tests. `view` needs only state and visibleRanges. */
export function buildDecorations(view: Pick<EditorView, 'state' | 'visibleRanges'>, opts: LivePreviewOptions): DecorationSet {
  const { state } = view;
  const decos: Range<Decoration>[] = [];
  const codeRanges: [number, number][] = [];
  /** Quotes already drawn: a folded callout splits the visible ranges, the quote reaches into both (2.19). */
  const quotes = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (node) => {
        const name = node.name;
        const heading = /^ATXHeading(\d)$/.exec(name);
        if (heading) {
          const line = state.doc.lineAt(node.from);
          decos.push(Decoration.line({ class: `cm-h cm-h${heading[1]}` }).range(line.from));
          return;
        }
        if (name === 'HeaderMark') {
          if (!lineTouches(state, node.from)) {
            const after = state.doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
            decos.push(hide.range(node.from, after));
          }
          return;
        }
        if (name === 'EmphasisMark' || name === 'StrikethroughMark') {
          const parent = node.node.parent;
          if (parent && !touches(state, parent.from, parent.to)) decos.push(hide.range(node.from, node.to));
          return;
        }
        if (name === 'Emphasis') decos.push(Decoration.mark({ class: 'cm-em' }).range(node.from, node.to));
        if (name === 'StrongEmphasis') decos.push(Decoration.mark({ class: 'cm-strong' }).range(node.from, node.to));
        if (name === 'Strikethrough') decos.push(Decoration.mark({ class: 'cm-strike' }).range(node.from, node.to));
        if (name === 'InlineCode') {
          codeRanges.push([node.from, node.to]);
          decos.push(Decoration.mark({ class: 'cm-inline-code' }).range(node.from, node.to));
          if (!touches(state, node.from, node.to)) {
            const c = node.node.getChildren('CodeMark');
            for (const m of c) decos.push(hide.range(m.from, m.to));
          }
          return false;
        }
        if (name === 'FencedCode' || name === 'CodeBlock') {
          codeRanges.push([node.from, node.to]);
          const first = state.doc.lineAt(node.from).number;
          const last = state.doc.lineAt(node.to).number;
          const visFirst = Math.max(first, state.doc.lineAt(from).number);
          const visLast = Math.min(last, state.doc.lineAt(to).number);
          for (let l = visFirst; l <= visLast; l++) {
            const line = state.doc.line(l);
            const cls = l === first ? 'cm-codeblock cm-codeblock-first' : l === last ? 'cm-codeblock cm-codeblock-last' : 'cm-codeblock';
            decos.push(Decoration.line({ class: cls }).range(line.from));
          }
          return false;
        }
        if (name === 'Image') {
          // ![alt](Anhänge/x%20y.png), ![Alt|300](…): the picture like a wikilink embed (vault files and web images).
          const url = node.node.getChild('URL');
          const marks = node.node.getChildren('LinkMark');
          if (url && marks.length >= 2) {
            let href = state.doc.sliceString(url.from, url.to).replace(/^<|>$/g, '');
            const web = /^https?:\/\//i.test(href);
            if (!web) {
              try {
                href = decodeURIComponent(href.split('#')[0]);
              } catch {
                /* as written */
              }
            }
            const ext = href.split('?')[0].split('.').pop()?.toLowerCase() ?? '';
            // ![](x.pdf#page=2), ![](ton.mp3), ![Alt|400](clip.mp4): a player or the PDF, like ![[…]].
            const subpath = state.doc.sliceString(url.from, url.to).replace(/^<|>$/g, '').split('#')[1];
            const media = !web && opts.resolveImage ? mediaOf(opts, href, mediaEmbed(href, subpath ? safeDecode(subpath) : null, state.doc.sliceString(marks[0].to, marks[1].from))) : null;
            const mediaUrl = media ? opts.resolveImage!(href) : null;
            if (media && mediaUrl) {
              const widget = new MediaWidget(mediaUrl, media, basename(href), href);
              if (!touches(state, node.from, node.to)) decos.push(Decoration.replace({ widget }).range(node.from, node.to));
              else decos.push(Decoration.widget({ widget, side: 1 }).range(node.to));
              return false;
            }
            const src = web ? href : IMAGE_EXTENSIONS.includes(ext) && opts.resolveImage ? opts.resolveImage(href) : null;
            if (src) {
              const altText = state.doc.sliceString(marks[0].to, marks[1].from);
              const size = parseImageSize(altText, true);
              const active = touches(state, node.from, node.to);
              // Only a size (`![300](x.png)`, no pipe): the file name is the alt text (Q-179).
              const widget = new ImageWidget(src, size ? (size.alt ?? (altText.includes('|') ? '' : imageAltFromHref(href))) : altText, size?.width ?? null, size?.height ?? null, active);
              if (!active) decos.push(Decoration.replace({ widget }).range(node.from, node.to));
              else decos.push(Decoration.widget({ widget, side: 1 }).range(node.to));
            }
          }
          return false;
        }
        if (name === 'Link') {
          const marks = node.node.getChildren('LinkMark');
          const url = node.node.getChild('URL');
          if (marks.length >= 2 && url) {
            const textFrom = marks[0].to;
            const textTo = marks[1].from;
            if (textTo > textFrom) decos.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-url': state.doc.sliceString(url.from, url.to) } }).range(textFrom, textTo));
            // A link over a line break (title on the next line) stays as written: hiding across lines would break the
            // editor (Q-104).
            if (!touches(state, node.from, node.to) && !state.doc.sliceString(marks[1].from, node.to).includes('\n')) {
              decos.push(hide.range(marks[0].from, marks[0].to));
              decos.push(hide.range(marks[1].from, node.to));
            }
          } else if (marks.length >= 2) {
            // Reference links (Q-165): [text][ref], [text][], [ref] – a link only when the note defines `[ref]: Ziel`.
            const textFrom = marks[0].to;
            const textTo = marks[1].from;
            const labelNode = node.node.getChild('LinkLabel');
            const own = labelNode && labelNode.to - labelNode.from > 2 ? state.doc.sliceString(labelNode.from + 1, labelNode.to - 1) : null;
            const label = own ?? state.doc.sliceString(textFrom, textTo);
            // Not a callout's [!type], a footnote [^1], or brackets of a wikilink.
            const plain = !/^[!^]/.test(label) && state.doc.sliceString(node.from - 1, node.from) !== '[' && state.doc.sliceString(node.to, node.to + 1) !== ']';
            const target = plain && label.trim() && label.length <= 999 ? referenceTarget(state, label) : null;
            if (target !== null && textTo > textFrom) {
              decos.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-url': target } }).range(textFrom, textTo));
              if (!touches(state, node.from, node.to) && !state.doc.sliceString(node.from, node.to).includes('\n')) {
                decos.push(hide.range(marks[0].from, marks[0].to));
                decos.push(hide.range(marks[1].from, node.to));
              }
            }
          }
          return false;
        }
        if (name === 'URL' && node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') {
          decos.push(Decoration.mark({ class: 'cm-md-link', attributes: { 'data-url': state.doc.sliceString(node.from, node.to) } }).range(node.from, node.to));
          return;
        }
        if (name === 'TaskMarker') {
          if (!touches(state, node.from, node.to)) {
            const checked = state.doc.sliceString(node.from + 1, node.from + 2) !== ' ';
            decos.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(node.from, node.to));
          }
          return;
        }
        if (name === 'Task') {
          if (/^\[[^\]\s]\]/.test(state.doc.sliceString(node.from, node.from + 3))) decos.push(Decoration.mark({ class: 'cm-task-done' }).range(node.from + 3, node.to));
          return;
        }
        if (name === 'HorizontalRule') {
          if (!lineTouches(state, node.from)) decos.push(Decoration.replace({ widget: new HrWidget() }).range(node.from, node.to));
          return;
        }
        if (name === 'Blockquote') {
          if (quotes.has(node.from)) return;
          quotes.add(node.from);
          const first = state.doc.lineAt(node.from).number;
          const last = state.doc.lineAt(node.to).number;
          const head = state.doc.line(first);
          const callout = CALLOUT_RE.exec(head.text);
          if (callout) {
            // > [!type] Title – colored box; the marker is hidden unless the cursor is on the first line.
            const type = callout[2].toLowerCase();
            const titleText = head.text.slice(callout[0].length).trim();
            // > [!type]- / + folds (top-level callouts; the folding itself comes from blocks.ts): an arrow after the
            // title, a click on the title folds or unfolds it while the cursor is not on that line.
            const foldable = !!callout[3] && node.node.parent?.name === 'Document';
            const end = state.doc.line(last).to;
            const isFolded = foldable && calloutFolded(state, head.from, callout[3]);
            // The body is hidden (blocks.ts) unless the cursor is in it.
            const folded = isFolded && last > first && !touches(state, head.to + 1, end);
            const onTitle = lineTouches(state, head.from);
            for (let l = first; l <= (folded ? first : last); l++) {
              const cls = `cm-callout${l === first ? ' cm-callout-first' : ''}${l === last || folded ? ' cm-callout-last' : ''}`;
              decos.push(Decoration.line({ class: cls, attributes: { 'data-callout': type } }).range(state.doc.line(l).from));
            }
            const markFrom = head.from + callout[1].length;
            const markTo = head.from + callout[0].length;
            decos.push(Decoration.line({ class: `cm-callout-title${foldable && !onTitle ? ' cm-callout-foldable' : ''}`, attributes: foldable && !onTitle ? { 'data-fold-from': String(head.from) } : {} }).range(head.from));
            if (!onTitle) {
              decos.push(titleText ? hide.range(markFrom, markTo) : Decoration.replace({ widget: new CalloutTitleWidget(type.charAt(0).toUpperCase() + type.slice(1)) }).range(markFrom, markTo));
            }
            if (foldable) decos.push(Decoration.widget({ widget: new CalloutFoldWidget(isFolded, head.from, plainCalloutTitle(titleText) || type.charAt(0).toUpperCase() + type.slice(1)), side: -1 }).range(head.to));
            return;
          }
          for (let l = first; l <= last; l++) decos.push(Decoration.line({ class: 'cm-quote' }).range(state.doc.line(l).from));
          return;
        }
        if (name === 'QuoteMark') {
          if (!lineTouches(state, node.from)) decos.push(hide.range(node.from, Math.min(node.to + 1, state.doc.lineAt(node.from).to)));
          return;
        }
        if (name === 'ListMark') {
          const item = node.node.parent;
          const isBullet = /^[-*+]$/.test(state.doc.sliceString(node.from, node.to));
          const line = state.doc.lineAt(node.from);
          const task = item?.getChild('Task');
          const level = listLevel(node.node);
          decos.push(Decoration.line({ class: `cm-list-line cm-list-l${Math.min(level, 6)}${task ? ' cm-task-line' : ''}` }).range(line.from));
          const markerTouched = touches(state, node.from, node.to + 1);
          if (task && isBullet && !markerTouched && !touches(state, task.from, task.from + 3)) {
            // "- [ ] text": only the checkbox is shown, like Obsidian.
            const after = state.doc.sliceString(node.to, node.to + 1) === ' ' ? node.to + 1 : node.to;
            decos.push(hide.range(node.from, after));
          } else if (isBullet && !markerTouched) decos.push(bullet.range(node.from, node.to));
          else decos.push(Decoration.mark({ class: 'cm-list-mark' }).range(node.from, node.to));
          return;
        }
      },
    });

    const text = state.doc.sliceString(from, to);
    // Inside HTML tags (attributes) nothing is a tag or link.
    const htmlRanges: [number, number][] = [];
    // No "<" inside a tag: linear also for a crafted "<a<a<a…" (S-65).
    for (const m of text.matchAll(/<\/?[a-zA-Z][^<>\n]*>/g)) htmlRanges.push([from + m.index!, from + m.index! + m[0].length]);
    const inCodeOnly = (pos: number) => codeRanges.some(([a, b]) => pos >= a && pos < b);
    const inCode = (pos: number) => inCodeOnly(pos) || htmlRanges.some(([a, b]) => pos >= a && pos < b);

    // Wikilinks and embeds
    for (const m of text.matchAll(new RegExp(WIKILINK_RE.source, 'g'))) {
      const start = from + m.index!;
      const end = start + m[0].length;
      if (inCode(start)) continue;
      // An empty link ([[]] while typing) stays as it is: hidden, there would be nothing to click back into.
      if (!m[2].trim() && m[3] === undefined && m[4] === undefined) continue;
      const embed = m[1] === '!';
      const alias = m[4];
      // In tables the pipe before the alias is escaped: [[Note\|Alias]], ![[x.png\|300]].
      const target = (alias !== undefined && m[3] === undefined ? m[2].replace(/\\\s*$/, '') : m[2]).trim();
      const active = touches(state, start, end);
      const ext = target.split('.').pop()?.toLowerCase() ?? '';
      // ![[x.pdf#page=3]], ![[ton.mp3]], ![[clip.mp4|400]]: the PDF or a player (shown behind the link the cursor is in).
      const media = embed && opts.resolveImage ? mediaOf(opts, target, mediaEmbed(target, m[3], alias)) : null;
      const mediaUrl = media ? opts.resolveImage!(target) : null;
      if (media && mediaUrl) {
        const widget = new MediaWidget(mediaUrl, media, basename(target), target);
        if (!active) {
          decos.push(Decoration.replace({ widget }).range(start, end));
          continue;
        }
        decos.push(Decoration.widget({ widget, side: 1 }).range(end));
      }
      if (embed && IMAGE_EXTENSIONS.includes(ext) && opts.resolveImage) {
        const src = opts.resolveImage(target);
        if (src) {
          // |300, |300x200, |Alt|300 (the alias is the alt text).
          const size = parseImageSize(alias);
          const widget = new ImageWidget(src, size ? (size.alt ?? target) : (alias?.trim() || target), size?.width ?? null, size?.height ?? null, active);
          if (!active) {
            decos.push(Decoration.replace({ widget }).range(start, end));
            continue;
          }
          decos.push(Decoration.widget({ widget, side: 1 }).range(end));
        }
      }
      const exists = opts.linkExists ? opts.linkExists(target) : true;
      const vaultLink = !exists && !!target && !!opts.isVaultLink?.(target);
      const linkText = m[3] !== undefined && !target ? m[3] : target + (m[3] ? '#' + m[3] : '');
      const cls = `cm-wikilink${active ? '' : ' cm-wikilink-rendered'}${exists || !target || vaultLink ? '' : ' cm-wikilink-unresolved'}`;
      const attrs = { 'data-target': target, ...(m[3] ? { 'data-heading': m[3] } : {}) };
      if (active) {
        decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(start, end));
      } else {
        // Hide "[[", "target|" (when aliased) and "]]"; keep the visible label clickable.
        let labelStart = alias !== undefined ? end - 2 - alias.length : start + 2 + (embed ? 1 : 0);
        let labelEnd = end - 2;
        /** Hidden inside the label: "Vault:Folder/" before the name, ".md" after it, or the colon of [[Vault:]]. */
        let gap: [number, number] | null = null;
        if (vaultLink && alias === undefined) {
          const raw = m[2];
          const colon = labelStart + raw.indexOf(':');
          const path = raw.slice(raw.indexOf(':') + 1);
          if (!path.trim()) gap = [colon, colon + 1 + path.length];
          else {
            labelStart = colon + 1 + path.lastIndexOf('/') + 1;
            const ext = /\.md\s*$/i.exec(path);
            if (ext && !m[3]) labelEnd = colon + 1 + ext.index;
          }
        }
        // [[Ziel#Teil]] / [[Ziel#^id]] read "Ziel > Teil" like the reading view and Obsidian, [[#Teil]] just "Teil"
        // (2.19.1, B-13); with an alias only the alias shows (above).
        if (alias === undefined && m[3] !== undefined && !gap) {
          const hash = start + 2 + (embed ? 1 : 0) + m[2].length;
          if (hash >= labelStart && hash < labelEnd) {
            if (!target) labelStart = hash + 1;
            else if (hash > labelStart) {
              decos.push(hide.range(start, labelStart));
              decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(labelStart, hash));
              decos.push(Decoration.replace({ widget: new LinkSeparatorWidget(cls, attrs) }).range(hash, hash + 1));
              if (labelEnd > hash + 1) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(hash + 1, labelEnd));
              decos.push(hide.range(labelEnd, end));
              continue;
            }
          }
        }
        decos.push(hide.range(start, labelStart));
        if (gap) {
          decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(labelStart, gap[0]));
          decos.push(hide.range(gap[0], gap[1]));
          if (labelEnd > gap[1]) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(gap[1], labelEnd));
        } else if (labelEnd > labelStart) decos.push(Decoration.mark({ class: cls, attributes: attrs }).range(labelStart, labelEnd));
        decos.push(hide.range(labelEnd, end));
        void linkText;
      }
    }

    // Tags
    // Not in link targets ([x](#Abschnitt), URLs with #fragment, Q-61).
    for (const m of maskLinkTargets(text).matchAll(new RegExp(TAG_RE.source, 'gu'))) {
      const start = from + m.index! + m[1].length;
      const end = start + 1 + m[2].length;
      if (inCode(start)) continue;
      const line = state.doc.lineAt(start);
      if (/^#{1,6}\s/.test(line.text) && start === line.from) continue;
      decos.push(Decoration.mark({ class: 'cm-tag', attributes: { 'data-tag': m[2] } }).range(start, end));
    }

    // Textmarker / Colorful: <mark style="background: …">, <span style="color: …">, <font color="…">,
    // also nested (<mark><span>…</span></mark>); parsed per line with a tag stack.
    let lineStart = 0;
    for (const lineText of text.split('\n')) {
      const base = from + lineStart;
      lineStart += lineText.length + 1;
      if (!lineText.includes('<')) continue;
      for (const p of parseColorLine(lineText).pairs) {
        const start = base + p.openFrom;
        if (inCodeOnly(start)) continue;
        const style = p.style ? safeStyle(p.style) : '';
        const cls = p.kind === 'mark' ? (style ? 'cm-mark-colored' : 'cm-highlight') : 'cm-text-colored';
        if (p.kind === 'color' && !style) continue;
        if (p.closeFrom > p.openTo) decos.push(Decoration.mark({ class: cls, attributes: style ? { style } : {} }).range(base + p.openTo, base + p.closeFrom));
        // The tags stay hidden even with the cursor inside: revealing them shifted the text under the
        // mouse, so clicks landed in the style attribute. The raw markup is visible in source mode.
        decos.push(hideTag.range(start, base + p.openTo));
        decos.push(hideTag.range(base + p.closeFrom, base + p.closeTo));
      }
    }

    // ==highlights==, optionally coloured: ==🔴text== (Obsidian 1.14)
    for (const m of text.matchAll(new RegExp(HIGHLIGHT_RE.source, 'gu'))) {
      const start = from + m.index!;
      const end = start + m[0].length;
      if (inCode(start)) continue;
      const color = highlightColorOf(m[1]);
      const markupEnd = start + 2 + (m[1]?.length ?? 0);
      decos.push(Decoration.mark({ class: color ? `cm-highlight hl-${color}` : 'cm-highlight' }).range(start, end));
      if (!touches(state, start, end)) {
        decos.push(hide.range(start, markupEnd));
        decos.push(hide.range(end - 2, end));
      } else if (opts.onHighlightSwatch) {
        // Cursor inside: the markup is shown, the colour emoji becomes a clickable swatch.
        if (m[1]) decos.push(Decoration.replace({ widget: new HighlightSwatchWidget(color, start) }).range(start + 2, markupEnd));
        else decos.push(Decoration.widget({ widget: new HighlightSwatchWidget(null, start), side: 1 }).range(start + 2));
      }
    }
  }

  // RangeSetBuilder needs sorted input; line decorations (point at line start) must come first.
  decos.sort((a, b) => a.from - b.from || (a.value.startSide ?? 0) - (b.value.startSide ?? 0));
  const builder = new RangeSetBuilder<Decoration>();
  let replacedUntil = -1;
  for (const d of decos) {
    // Guard (Q-104): a replacing decoration from a view plugin must not span a line break – CodeMirror's view then
    // loses its tiles ("No tile at position"), and nothing typed reaches the document any more. Block widgets come
    // from state fields (blocks.ts), never from here.
    if (d.to > d.from && (d.value as { point?: boolean }).point && state.doc.sliceString(d.from, d.to).includes('\n')) continue;
    const isReplace = d.to > d.from && ((d.value as any).spec?.widget !== undefined || d.value === hide || d.value === hideTag);
    // Overlapping replacements (e.g. a hidden mark inside a replaced embed) are dropped.
    if (isReplace && d.from < replacedUntil) continue;
    builder.add(d.from, d.to, d.value);
    if (isReplace) replacedUntil = d.to;
  }
  return builder.finish();
}

export function livePreview(opts: LivePreviewOptions = {}): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = buildDecorations(view, opts);
      }
      update(u: ViewUpdate) {
        const refresh = u.transactions.some((t) => t.effects.some((e) => e.is(refreshLivePreview)));
        if (refresh || u.docChanged || u.viewportChanged || u.selectionSet || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
          this.decorations = buildDecorations(u.view, opts);
        }
      }
    },
    {
      decorations: (v) => v.decorations,
      eventHandlers: {
        click(e, view) {
          const target = e.target as HTMLElement;
          // The native click would still tick the box of a read-only note (the text stays unchanged, Q-12).
          if (target instanceof HTMLInputElement && target.classList.contains('cm-task-checkbox') && view.state.readOnly) {
            e.preventDefault();
            return true;
          }
          if (target.closest?.('.cm-callout-fold, .cm-callout-foldable')) {
            e.preventDefault();
            return true;
          }
          if (!target.classList?.contains('cm-hl-swatch') || !opts.onHighlightSwatch) return false;
          opts.onHighlightSwatch(view, Number(target.dataset.from), target);
          e.preventDefault();
          return true;
        },
        mousedown(e, view) {
          if (e.button !== 0) return false;
          const target = e.target as HTMLElement;
          // A callout's arrow, or its title while the cursor is elsewhere: fold or unfold (the text stays unchanged).
          const fold = target.closest?.('.cm-callout-fold') as HTMLElement | null;
          const title = fold ? null : (target.closest?.('.cm-callout-foldable') as HTMLElement | null);
          if ((fold || title) && !(e.metaKey || e.ctrlKey) && !target.closest?.('.cm-wikilink, .cm-md-link, .cm-tag')) {
            const from = Number((fold ?? title)!.dataset[fold ? 'from' : 'foldFrom']);
            if (Number.isFinite(from)) {
              e.preventDefault();
              view.dispatch({ effects: toggleCalloutFold.of(from) });
              return true;
            }
          }
          // The colour picker opens on click (a menu opened on mousedown would close again on the click).
          if (target.classList.contains('cm-hl-swatch') && opts.onHighlightSwatch) {
            e.preventDefault();
            return true;
          }
          if (target instanceof HTMLInputElement && target.classList.contains('cm-task-checkbox')) {
            // Read-only (write protection, reader): the box stays as it is (Q-12).
            if (view.state.readOnly) {
              e.preventDefault();
              return true;
            }
            const toggle = taskToggle(view.state, view.posAtDOM(target));
            if (toggle) {
              view.dispatch(toggle);
              e.preventDefault();
              return true;
            }
          }
          return false;
        },
      },
    },
  );
  // Hidden colour tags behave like one character for cursor motion and deletion.
  const atomic = EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations.update({ filter: (_f, _t, v) => v === hideTag }) ?? Decoration.none);
  return [calloutFolds, linkDefinitions, plugin, atomic];
}
