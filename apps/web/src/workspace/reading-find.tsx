import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { t } from '@vault/shared';

/**
 * Cmd/Ctrl+F in the reading view searches the rendered note, like Obsidian (Q-40): a small bar with the number of
 * places, Enter / Shift+Enter (or the arrows) go to the next / previous one, Escape closes it. The places are marked
 * with the CSS Custom Highlight API (without it, only scrolled to).
 */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Places of `query` in `text` (case-insensitive, offsets in `text`). */
export function matchOffsets(text: string, query: string, max = 2000): { from: number; to: number }[] {
  const q = query.trim();
  if (!q) return [];
  const re = new RegExp(escapeRe(q).replace(/\s+/g, '\\s+'), 'giu');
  const out: { from: number; to: number }[] = [];
  for (let m = re.exec(text); m && out.length < max; m = re.exec(text)) {
    out.push({ from: m.index, to: m.index + m[0].length });
    if (m[0].length === 0) re.lastIndex++;
  }
  return out;
}

/** Next place to show after `current` (wraps around); -1 without places. */
export function stepIndex(current: number, count: number, back: boolean): number {
  if (!count) return -1;
  if (current < 0) return back ? count - 1 : 0;
  return (current + (back ? count - 1 : 1)) % count;
}

/** Index of the text node holding offset `pos` of the joined text (`starts` ascending; binary search). */
export function nodeIndexAt(starts: readonly number[], pos: number, end = false): number {
  let lo = 0;
  let hi = starts.length - 1;
  // Last node starting before `pos` (at the end of a match: strictly before, so the range ends in the node it
  // covers and not at the start of the next one).
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] < pos || (!end && starts[mid] === pos)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Reading views that can search (the active note's view answers). */
const openers = new Set<(path: string) => boolean>();

/** Opens the find bar of the reading view of `path`; false when there is none (then the vault search opens). */
export function openReadingFind(path: string): boolean {
  for (const f of openers) if (f(path)) return true;
  return false;
}

/** `open` is called when Cmd/Ctrl+F asks the reading view of `path` to search. */
export function useReadingFindOpener(path: string, open: () => void) {
  const ref = useRef(open);
  ref.current = open;
  useEffect(() => {
    const f = (p: string) => (p === path ? (ref.current(), true) : false);
    openers.add(f);
    return () => void openers.delete(f);
  }, [path]);
}

type CssHighlights = { highlights?: Map<string, unknown> };
const highlightApi = () => {
  const css = (typeof CSS !== 'undefined' ? CSS : {}) as unknown as CssHighlights;
  const H = (typeof window !== 'undefined' ? (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight : undefined) ?? null;
  return css.highlights && H ? { map: css.highlights, H } : null;
};

/** The find bar whose places are marked: one at a time (another view's bar closing must not clear them). */
let highlightOwner: object | null = null;

export function ReadingFind({ root, version, focusSignal, onClose }: { root: HTMLElement | null; version: unknown; focusSignal: number; onClose: () => void }) {
  const me = useRef({}).current;
  const [query, setQuery] = useState('');
  const [ranges, setRanges] = useState<Range[]>([]);
  const [index, setIndex] = useState(-1);
  const input = useRef<HTMLInputElement>(null);

  // Opened, or Cmd/Ctrl+F again: focus and select the search text (it stays).
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusSignal]);

  // Places in the rendered text (again when the note changes).
  useLayoutEffect(() => {
    if (!root) return;
    const nodes: Text[] = [];
    const starts: number[] = [];
    let text = '';
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push(n as Text);
      starts.push(text.length);
      text += (n as Text).data;
    }
    if (!nodes.length) {
      setRanges([]);
      setIndex(-1);
      return;
    }
    const locate = (pos: number, end: boolean) => {
      const i = nodeIndexAt(starts, pos, end);
      return { node: nodes[i], offset: Math.min(pos - starts[i], nodes[i].data.length) };
    };
    const found = matchOffsets(text, query).map((m) => {
      const a = locate(m.from, false);
      const b = locate(m.to, true);
      const r = document.createRange();
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
      return r;
    });
    setRanges(found);
    setIndex(found.length ? 0 : -1);
  }, [root, query, version]);

  // Marks: all places, the current one stronger; scrolled into the middle.
  useEffect(() => {
    const api = highlightApi();
    const r = ranges[index];
    if (api) {
      highlightOwner = me;
      api.map.set('note-find', new api.H(...ranges));
      if (r) api.map.set('note-find-current', new api.H(r));
      else api.map.delete('note-find-current');
    } else if (r) {
      // Without the Highlight API: the current place as the page's selection (the search field keeps the focus).
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
    const el = r?.startContainer.parentElement;
    if (el) el.scrollIntoView({ block: 'center' });
  }, [ranges, index]);
  useEffect(
    () => () => {
      if (highlightOwner !== me) return;
      highlightOwner = null;
      const api = highlightApi();
      api?.map.delete('note-find');
      api?.map.delete('note-find-current');
    },
    [me],
  );

  const step = (back: boolean) => setIndex((i) => stepIndex(i, ranges.length, back));
  return (
    <div className="reading-find" role="search">
      <input
        ref={input}
        className="input"
        type="search"
        value={query}
        placeholder={t('In Notiz suchen')}
        aria-label={t('In Notiz suchen')}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            step(e.shiftKey);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="reading-find-count faint" aria-live="polite">
        {query.trim() ? (ranges.length ? t('{n} von {total}', { n: index + 1, total: ranges.length }) : t('Keine Treffer')) : ''}
      </span>
      <button type="button" className="icon-btn" onClick={() => step(true)} disabled={!ranges.length} title={t('Vorheriger Treffer')} aria-label={t('Vorheriger Treffer')}>
        <ChevronUp size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={() => step(false)} disabled={!ranges.length} title={t('Nächster Treffer')} aria-label={t('Nächster Treffer')}>
        <ChevronDown size={16} />
      </button>
      <button type="button" className="icon-btn" onClick={onClose} title={t('Schließen')} aria-label={t('Schließen')}>
        <X size={16} />
      </button>
    </div>
  );
}
