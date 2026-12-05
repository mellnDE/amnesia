import { StateField, type Extension } from '@codemirror/state';
import { showTooltip, type EditorView, type Tooltip } from '@codemirror/view';

/**
 * Floating toolbar above a non-empty selection. `build` returns the toolbar content, or null to
 * show nothing (e.g. when no formatting extension is enabled). Buttons should preventDefault on
 * mousedown so the selection survives the click.
 */
export function selectionToolbar(build: (view: EditorView) => HTMLElement | null): Extension {
  return StateField.define<Tooltip | null>({
    create: () => null,
    update(tooltip, tr) {
      const sel = tr.state.selection.main;
      if (sel.empty || tr.state.readOnly || tr.state.selection.ranges.length > 1) return null;
      if (tooltip && tooltip.pos === sel.from && !tr.docChanged) return tooltip;
      return {
        pos: sel.from,
        above: true,
        strictSide: false,
        arrow: false,
        create: (view) => {
          const content = build(view);
          const dom = document.createElement('div');
          dom.className = 'cm-selection-toolbar';
          if (content) dom.appendChild(content);
          else dom.style.display = 'none';
          return { dom, offset: { x: 0, y: 6 } };
        },
      };
    },
    provide: (f) => showTooltip.from(f),
  });
}
