import { useRef, useState } from 'react';
import { t } from '@vault/shared';
import { applyWidth, dragWidth, saveWidth, storedWidth, type WidthSpec } from '../lib/sidebar-width';

/**
 * The grip at the inner edge of a side column: drag to change its width (live, only the CSS variable changes), let
 * go to keep it; dragged very narrow, the column folds away (`onCollapse`). Double click: back to the usual width.
 * Arrow keys change it in steps. `side`: the column's edge it sits on.
 */
export function ResizeHandle({ spec, side, onCollapse, label }: { spec: WidthSpec; side: 'left' | 'right'; onCollapse?: () => void; label?: string }) {
  const drag = useRef<{ x: number; width: number; raw: number } | null>(null);
  const [width, setWidth] = useState(() => storedWidth(spec));
  const [dragging, setDragging] = useState(false);
  const sign = side === 'right' ? 1 : -1;
  const set = (w: number, save: boolean) => {
    applyWidth(spec, w);
    setWidth(w);
    if (save) saveWidth(spec, w === spec.fallback ? null : w);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label ?? t('Breite der Seitenleiste ändern')}
      aria-valuemin={spec.min}
      aria-valuemax={spec.max}
      aria-valuenow={width}
      tabIndex={0}
      title={t('Ziehen ändert die Breite · Doppelklick setzt zurück')}
      className={`resize-handle is-${side} ${dragging ? 'is-dragging' : ''}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const current = (e.currentTarget.parentElement?.getBoundingClientRect().width ?? width) || width;
        drag.current = { x: e.clientX, width: current, raw: current };
        setDragging(true);
        document.documentElement.classList.add('is-resizing');
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        d.raw = d.width + sign * (e.clientX - d.x);
        const next = dragWidth(d.raw, spec);
        applyWidth(spec, next.width);
        e.currentTarget.classList.toggle('will-collapse', next.collapse && !!onCollapse);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        setDragging(false);
        document.documentElement.classList.remove('is-resizing');
        e.currentTarget.classList.remove('will-collapse');
        if (!d) return;
        const next = dragWidth(d.raw, spec);
        if (next.collapse && onCollapse) {
          // Folds away; it opens again with the width it had before.
          applyWidth(spec, width);
          onCollapse();
        } else set(next.width, true);
      }}
      onPointerCancel={() => {
        drag.current = null;
        setDragging(false);
        document.documentElement.classList.remove('is-resizing');
        applyWidth(spec, width);
      }}
      onDoubleClick={() => {
        applyWidth(spec, null);
        setWidth(spec.fallback);
        saveWidth(spec, null);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const step = (e.key === 'ArrowRight' ? 16 : -16) * sign;
        set(dragWidth(width + step, spec).width, true);
      }}
    />
  );
}
