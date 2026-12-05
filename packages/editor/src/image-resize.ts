import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { IMAGE_EXTENSIONS, WIKILINK_RE, markdownLinks, parseImageSize, type MdLink } from '@vault/markdown';
import { extname, t } from '@vault/shared';

/** Smallest width an image can be dragged to (px). */
export const MIN_IMAGE_WIDTH = 48;

/** userEvent of a resize transaction (see resizeUndoBoundary). */
export const RESIZE_EVENT = 'input.resize';

/**
 * Markdown images `![alt](url)` of a text, found by the shared link scanner (Q-137): `<url with spaces>`, one pair of
 * parentheses (`x(1).png`), titles in `"…"`, `'…'` or `(…)`, brackets in the alt text (`![a [1]](b.png)`).
 */
const markdownImages = (text: string): MdLink[] => markdownLinks(text).filter((l) => l.embed);

export interface ImageEmbed {
  from: number;
  to: number;
  /** `![[…]]` or `![…](…)`. */
  kind: 'wiki' | 'markdown';
  text: string;
  /** Inside a table row: the pipe before the size is written as `\|`. */
  table: boolean;
}

/** Target of a wikilink match without the `\` of an escaped table pipe (`![[x.png\|300]]`). */
const unescapeTarget = (s: string) => s.replace(/\\$/, '');

function inTable(state: EditorState, pos: number): boolean {
  for (let n: { name: string; parent: any } | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (n.name === 'Table') return true;
  // Without a parsed tree (or a lone row): a line that starts with a pipe.
  return /^\s*\|/.test(state.doc.lineAt(pos).text);
}

/**
 * The image embed (wikilink with an image extension, or Markdown image) of a widget at `pos`: `side` 'start' for a
 * widget that replaces the embed (it starts there), 'end' for the widget behind an embed the cursor is in.
 * Without `side`: the one that starts or ends at `pos`, else the one containing it.
 */
export function findImageEmbedAt(state: EditorState, pos: number, side?: 'start' | 'end'): ImageEmbed | null {
  const line = state.doc.lineAt(pos);
  const found: Omit<ImageEmbed, 'table'>[] = [];
  for (const m of line.text.matchAll(new RegExp(WIKILINK_RE.source, 'g'))) {
    if (m[1] !== '!' || !IMAGE_EXTENSIONS.includes(extname(unescapeTarget(m[2].trim())))) continue;
    found.push({ from: line.from + m.index!, to: line.from + m.index! + m[0].length, kind: 'wiki', text: m[0] });
  }
  for (const l of markdownImages(line.text)) found.push({ from: line.from + l.from, to: line.from + l.to, kind: 'markdown', text: line.text.slice(l.from, l.to) });
  const hit =
    side === 'start'
      ? found.find((e) => e.from === pos)
      : side === 'end'
        ? found.find((e) => e.to === pos)
        : (found.find((e) => e.from === pos || e.to === pos) ?? found.find((e) => e.from <= pos && pos <= e.to));
  return hit ? { ...hit, table: inTable(state, hit.from) } : null;
}

/**
 * The embed with a new size like Obsidian writes it: `|300` after the target (an alias stays: `|Alt|300`), in
 * Markdown images inside the alt text (`![Alt|300](x.png)`), in tables with `\|`. An explicit height scales along
 * (`|300x200` keeps its ratio). `width` null removes the size.
 */
export function withImageWidth(embed: Pick<ImageEmbed, 'kind' | 'text'> & { table?: boolean }, width: number | null): string {
  const w = width === null ? null : Math.round(width);
  const sep = embed.table ? '\\|' : '|';
  const sized = (old: ReturnType<typeof parseImageSize>) => {
    if (w === null) return null;
    if (old?.height && old.width > 0) return `${w}x${Math.max(1, Math.round((w * old.height) / old.width))}`;
    return String(w);
  };
  if (embed.kind === 'wiki') {
    const m = new RegExp(WIKILINK_RE.source).exec(embed.text);
    if (!m) return embed.text;
    const alias = m[4];
    const old = parseImageSize(alias);
    // An alias that is no size is the alt text and stays in front of it.
    const alt = old ? old.alt : alias?.trim() || null;
    const size = sized(old);
    const label = [alt, size].filter((x): x is string => !!x).join(sep);
    const target = alias !== undefined && m[3] === undefined ? unescapeTarget(m[2]) : m[2];
    const heading = m[3] !== undefined ? '#' + (alias !== undefined ? unescapeTarget(m[3]) : m[3]) : '';
    return `![[${target}${heading}${label ? sep + label : ''}]]`;
  }
  // The size goes into the alt text; target and title stay exactly as written.
  const img = markdownImages(embed.text).find((l) => l.from === 0 && l.to === embed.text.length);
  if (!img) return embed.text;
  const old = parseImageSize(img.label, true);
  const alt = old ? (old.alt ?? '') : img.label;
  const size = sized(old);
  return `![${size ? `${alt}${sep}${size}` : alt}]${embed.text.slice(2 + img.label.length + 1)}`;
}

export const clampWidth = (w: number, max: number) => Math.round(Math.max(MIN_IMAGE_WIDTH, Math.min(w, Math.max(MIN_IMAGE_WIDTH, max))));

const canEdit = (view: EditorView) => !view.state.readOnly && view.state.facet(EditorView.editable);

/**
 * Keeps a resize its own undo step for an undo manager that merges changes close in time (Y.UndoManager):
 * `stop` (e.g. undoManager.stopCapturing) runs before a resize and before the first change after one.
 */
export function resizeUndoBoundary(stop: () => void): Extension {
  let lastWasResize = false;
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    const resize = tr.isUserEvent(RESIZE_EVENT);
    if (resize || lastWasResize) stop();
    lastWasResize = resize;
    return tr;
  });
}

/** Writes the new width of the image whose widget is `dom` (one transaction = one undo step); false if nothing was written. */
function commitWidth(view: EditorView, dom: HTMLElement, width: number | null): boolean {
  if (!canEdit(view)) return false;
  let pos: number;
  try {
    pos = view.posAtDOM(dom);
  } catch {
    return false;
  }
  const embed = findImageEmbedAt(view.state, pos, dom.dataset.after === '1' ? 'end' : 'start');
  if (!embed) return false;
  const insert = withImageWidth(embed, width);
  if (insert === embed.text) return false;
  view.dispatch({ changes: { from: embed.from, to: embed.to, insert }, annotations: isolateHistory.of('full'), userEvent: RESIZE_EVENT });
  return true;
}

/** Room for the image: the width of its line (at most the editor's text column). */
function maxWidth(view: EditorView, dom: HTMLElement): number {
  const line = dom.closest('.cm-line') as HTMLElement | null;
  return (line ?? view.contentDOM).clientWidth || 10_000;
}

/** Accessible name of the image: its alt text, plus the keyboard hint where it can be resized. */
export function imageLabel(view: EditorView, alt: string) {
  const name = alt || t('Bild');
  return canEdit(view) ? t('{name} – Pfeiltasten ändern die Größe', { name }) : name;
}

/**
 * Makes an image widget resizable: a handle at the bottom right (visible on hover and focus) drags the width live
 * (pointer events, so touch works too) and writes `|width` once on release; Escape cancels the drag; a double click
 * on the handle removes the size; the arrow keys change it by a factor of 1.1 while the image has the focus (undo/redo keys still work there). Nothing happens
 * in read-only notes.
 */
export function attachResize(view: EditorView, wrap: HTMLElement, img: HTMLImageElement) {
  const handle = document.createElement('span');
  handle.className = 'cm-image-resize';
  handle.setAttribute('aria-hidden', 'true');
  handle.title = t('Ziehen ändert die Größe, Doppelklick setzt sie zurück');
  const badge = document.createElement('span');
  badge.className = 'cm-image-size';
  badge.setAttribute('aria-hidden', 'true');
  wrap.append(handle, badge);
  // Focus by click only: Tab belongs to indenting in the editor.
  wrap.tabIndex = -1;
  wrap.setAttribute('role', 'img');
  wrap.setAttribute('aria-label', imageLabel(view, img.alt));
  // Read-only can change meanwhile: the hint is set again when the image takes the focus.
  wrap.addEventListener('focus', () => wrap.setAttribute('aria-label', imageLabel(view, img.alt)));

  let drag: { id: number; x: number; start: number; max: number; width: number } | null = null;
  /** Arrow key steps since the last other change (for exact steps back). */
  const steps: { from: number; to: number; dir: number }[] = [];
  const show = (w: number) => {
    img.style.width = `${w}px`;
    badge.textContent = `${w} px`;
  };
  const restore = () => (img.style.width = wrap.dataset.width ? `${wrap.dataset.width}px` : '');
  const stopDrag = (pointerId: number) => {
    drag = null;
    wrap.classList.remove('cm-image-resizing');
    window.removeEventListener('keydown', onEscape, true);
    if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
  };
  const onEscape = (e: KeyboardEvent) => {
    // The widget went away meanwhile (rebuild, note closed): only clean up.
    if (drag && !handle.isConnected) return stopDrag(drag.id);
    if (e.key !== 'Escape' || !drag) return;
    e.preventDefault();
    e.stopPropagation();
    // The pointerup that follows finds no drag and writes nothing.
    stopDrag(drag.id);
    restore();
  };
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !canEdit(view)) return;
    e.preventDefault();
    e.stopPropagation();
    const start = img.getBoundingClientRect().width;
    drag = { id: e.pointerId, x: e.clientX, start, max: maxWidth(view, wrap), width: Math.round(start) };
    handle.setPointerCapture?.(e.pointerId);
    wrap.classList.add('cm-image-resizing');
    window.addEventListener('keydown', onEscape, true);
    show(drag.width);
  });
  handle.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    drag.width = clampWidth(drag.start + e.clientX - drag.x, drag.max);
    // Only the element changes while dragging: no transaction, no rebuild, no flicker.
    show(drag.width);
  });
  const end = (e: PointerEvent, commit: boolean) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { width, start } = drag;
    stopDrag(e.pointerId);
    if (!(commit && Math.abs(width - start) >= 1 && commitWidth(view, wrap, width))) restore();
  };
  handle.addEventListener('pointerup', (e) => end(e, true));
  handle.addEventListener('pointercancel', (e) => end(e, false));
  // Capture lost without a pointerup (the widget was redrawn or removed): end without writing.
  handle.addEventListener('lostpointercapture', (e) => end(e, false));
  handle.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    commitWidth(view, wrap, null);
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.target !== wrap) return;
    // Undo/redo while the image has the focus: CodeMirror ignores keys from widgets, so hand them to the editor's
    // keymap (with Yjs that is the Y.UndoManager of the note). keyCode for layouts without latin letters.
    if (isUndoRedoKey(e)) {
      // Read-only: no undo/redo at all (Y.UndoManager would write past readOnlyGuard, Q-131).
      if (view.state.readOnly) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      view.focus();
      if (runScopeHandlers(view, e, 'editor')) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      view.focus();
      return;
    }
    // Plain arrow keys only (with Cmd, Alt or Shift they are no resize).
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!dir || !canEdit(view)) return;
    e.preventDefault();
    e.stopPropagation();
    const max = maxWidth(view, wrap);
    const next = nextStepWidth(steps, Number(wrap.dataset.width) || img.getBoundingClientRect().width, dir, max);
    if (next === null || !commitWidth(view, wrap, next)) restore();
  });
}

/** Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z, Cmd/Ctrl+Y – by letter, or by key code where the layout has no latin letters. */
export function isUndoRedoKey(e: Pick<KeyboardEvent, 'key' | 'keyCode' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  const k = e.key.toLowerCase();
  if (k === 'z' || k === 'y') return true;
  return !/^[a-z]$/.test(k) && (e.keyCode === 90 || e.keyCode === 89);
}

/**
 * Width after one arrow key step (×1.1 / ÷1.1, within 48 px … `max`), or null when nothing changes. A step back
 * returns exactly to the width before the last step (`steps` remembers them), so there is no rounding drift.
 */
export function nextStepWidth(steps: { from: number; to: number; dir: number }[], current: number, dir: number, max: number): number | null {
  const now = Math.round(Math.min(current, Math.max(MIN_IMAGE_WIDTH, max)));
  const last = steps[steps.length - 1];
  if (last && last.to !== now) steps.length = 0;
  const top = steps[steps.length - 1];
  if (top && top.dir === -dir) {
    steps.pop();
    return top.from === now ? null : top.from;
  }
  // Already as wide as the line (also a wider |1200 in a narrow line): bigger is not possible.
  if (dir > 0 && now >= max) return null;
  const next = clampWidth(dir > 0 ? now * 1.1 : now / 1.1, max);
  if (next === now) return null;
  steps.push({ from: now, to: next, dir });
  return next;
}
