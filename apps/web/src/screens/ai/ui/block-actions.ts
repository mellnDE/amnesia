import type { AiMessageDTO } from '@vault/shared';

/**
 * What the "…" menu of a view card can do besides showing and copying its code (2.20 extras). Each action lives in its
 * own module; this is the one place the card imports them from.
 */
export interface BlockRef {
  message: AiMessageDTO;
  kind: 'ui' | 'app';
  /** Number of the block in its answer. */
  block: number;
  /** The source that shows (current version). */
  source: string;
  title: string;
  /** Kept state of the block (as the card shows it). */
  state?: Record<string, unknown>;
}

export { saveBlockAsNote } from './note-actions';
export { pinBlock, unpinBlock } from './gallery-actions';
export { exportBlockHtml } from './export-html';
