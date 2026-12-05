import { lazy, Suspense, useEffect, useId, useRef } from 'react';
import { closePreview, registerSlot, usePreview } from './store';

// The preview with its renderers (pdf.js, highlighting) loads on first use.
const FilePreview = lazy(() => import('./FilePreview'));

/**
 * Where the file preview shows (2.23): `panel` beside the chat of the AI mode (a full-screen layer below 800 px),
 * `overlay` as a layer over the page (the vault's AI panel is too narrow for a panel). `scope`: another chat or page
 * closes the preview.
 */
export function FilePreviewSlot({ variant, scope }: { variant: 'panel' | 'overlay'; scope?: string | null }) {
  const id = useId();
  const target = usePreview((s) => s.target);
  const mine = usePreview((s) => s.slots[s.slots.length - 1] === id);
  useEffect(() => registerSlot(id), [id]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    closePreview();
  }, [scope]);
  if (!target || !mine) return null;
  return (
    <Suspense fallback={null}>
      <FilePreview target={target} variant={variant} />
    </Suspense>
  );
}
