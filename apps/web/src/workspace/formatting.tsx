import type { EditorView } from '@codemirror/view';
import { Ban, Bold, Highlighter, Italic, Sparkles, Strikethrough } from 'lucide-react';
import { commands } from '@vault/editor';
import { HIGHLIGHT_COLORS } from '@vault/markdown';
import type { HighlightChoice } from '@vault/editor';
import { openMenu, type MenuEntry } from '../components/ui';
import { formatShortcut } from '../lib/util';
import { lucideSvg } from '../lib/lucide-dom';
import { stepIndex } from '../lib/a11y';

import { t } from '@vault/shared';

import { hotkeyLabelNow } from '../lib/hotkeys';
import { aiTextMenu } from './ai-actions';
/**
 * Formatting UI of the editor: coloured highlights (Obsidian 1.14 syntax `==🔴…==`) and the selection
 * toolbar. Older notes may still contain <mark style="background: …"> (former Textmarker extension);
 * they keep rendering and can be removed with "Hervorhebung entfernen".
 */

/** Highlight colours for menus and the toolbar ('default' = theme colour without emoji). */
export const HIGHLIGHT_CHOICES: { id: HighlightChoice & string; name: string }[] = [
  { id: 'default', get name() {
    return t('Standard');
  } },
  ...HIGHLIGHT_COLORS.map((c) => ({ id: c.id, name: c.label })),
];

function HighlightSwatch({ id }: { id: string }) {
  return <span className={`color-swatch hl-swatch hl-${id}`} />;
}

/** "Hervorheben" submenu: colours plus removal. */
export function highlightMenu(view: EditorView): MenuEntry {
  return {
    label: t('Hervorheben'),
    icon: <Highlighter size={15} />,
    items: [
      ...HIGHLIGHT_CHOICES.map((c) => ({
        label: c.name,
        icon: <HighlightSwatch id={c.id} />,
        hint: c.id === 'default' ? hotkeyLabelNow('format.highlight', 'Mod+Shift+H') || undefined : undefined,
        onClick: () => commands.setHighlight(view, c.id),
      })),
      'separator' as const,
      { label: t('Hervorhebung entfernen'), onClick: () => commands.setHighlight(view, null) },
    ],
  };
}

/** Colour picker for the swatch shown in live preview while the cursor is inside a highlight. */
export function openHighlightPicker(view: EditorView, from: number, anchor: HTMLElement) {
  const r = anchor.getBoundingClientRect();
  const at = () => view.dispatch({ selection: { anchor: from + 2 } });
  openMenu({ clientX: r.left, clientY: r.bottom + 4 }, [
    ...HIGHLIGHT_CHOICES.map((c) => ({
      label: c.name,
      icon: <HighlightSwatch id={c.id} />,
      onClick: () => {
        at();
        commands.setHighlight(view, c.id);
      },
    })),
    'separator',
    {
      label: t('Hervorhebung entfernen'),
      onClick: () => {
        at();
        commands.setHighlight(view, null);
      },
    },
  ]);
}

/* ---------------- floating selection toolbar (plain DOM, lives in a CodeMirror tooltip) ---------------- */

function button(label: string, html: string, onClick: () => void, extraClass = ''): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `sel-btn ${extraClass}`;
  b.title = label;
  b.setAttribute('aria-label', label);
  b.innerHTML = html;
  // Keep the editor selection: act on mousedown and never take focus.
  b.addEventListener('mousedown', (e) => {
    e.preventDefault();
    onClick();
  });
  // Keyboard (U-6): Enter/Space fire a click without a mouse press (detail 0); a mouse click was handled above.
  b.addEventListener('click', (e) => {
    if (e.detail === 0) onClick();
  });
  return b;
}

const ICON = {
  bold: lucideSvg(Bold, { size: 15, strokeWidth: 2.4 }),
  italic: lucideSvg(Italic, { size: 15, strokeWidth: 2.2 }),
  strike: lucideSvg(Strikethrough, { size: 15, strokeWidth: 2.2 }),
  clear: lucideSvg(Ban, { size: 14, strokeWidth: 2.2 }),
  sparkles: lucideSvg(Sparkles, { size: 15 }),
};

/**
 * Content of the selection toolbar: basic formatting and highlight colours; with `aiPath` (2.15.0) also "Ask AI",
 * the menu of the text actions for the selection of that note.
 */
export function buildSelectionToolbar(view: EditorView, aiPath?: (() => string) | null): HTMLElement {
  const root = document.createElement('div');
  root.className = 'sel-toolbar';
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', t('Formatierung'));
  root.append(
    button(t('Fett'), ICON.bold, () => commands.toggleBold(view)),
    button(t('Kursiv'), ICON.italic, () => commands.toggleItalic(view)),
    button(t('Durchgestrichen'), ICON.strike, () => commands.toggleStrike(view)),
  );
  const highlights = document.createElement('div');
  highlights.className = 'sel-group';
  highlights.setAttribute('role', 'group');
  highlights.setAttribute('aria-label', t('Hervorheben'));
  for (const c of HIGHLIGHT_CHOICES)
    highlights.append(button(t('Hervorheben: {name}', { name: c.name }), `<span class="color-swatch hl-swatch hl-${c.id}"></span>`, () => commands.setHighlight(view, c.id), 'sel-color'));
  highlights.append(button(t('Hervorhebung entfernen'), ICON.clear, () => commands.setHighlight(view, null), 'sel-clear'));
  root.append(highlights);
  if (aiPath) {
    // The menu opens on click: opened on mousedown, the same press would close it again (the menu closes on mousedown).
    const ai = button(t('Ask AI'), `${ICON.sparkles}<span>${t('Ask AI')}</span>`, () => undefined, 'sel-ai');
    ai.addEventListener('click', () => {
      const sel = view.state.selection.main;
      if (sel.empty) return;
      const r = ai.getBoundingClientRect();
      openMenu({ clientX: r.left, clientY: r.bottom + 4 }, aiTextMenu(aiPath(), view, view.state.sliceDoc(sel.from, sel.to)));
    });
    root.append(ai);
  }
  // A toolbar is one tab stop for screen readers' sake; the arrow keys move between its buttons (U-6).
  root.addEventListener('keydown', (e) => {
    const list = [...root.querySelectorAll<HTMLButtonElement>('.sel-btn')];
    const next = stepIndex(list.indexOf(document.activeElement as HTMLButtonElement), e.key, list.length, 'horizontal');
    if (next === null) return;
    e.preventDefault();
    list[next].focus();
  });
  return root;
}
