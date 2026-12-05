import type { LucideIcon } from 'lucide-react';

/**
 * A renderable React component (function or forwardRef/memo object). On its own module (R2-P05): imported statically
 * from `all-icons`, the whole icon set (~650 kB) landed in the start bundle instead of its lazily loaded chunk.
 */
export function isIconComponent(x: unknown): x is LucideIcon {
  return typeof x === 'function' || (typeof x === 'object' && x !== null && '$$typeof' in x);
}
