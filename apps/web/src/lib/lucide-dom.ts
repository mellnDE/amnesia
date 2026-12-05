import type { LucideIcon } from 'lucide-react';

/**
 * lucide icons for plain-DOM UI (2.18.1, U-9): the selection toolbar and the AI result card live in CodeMirror
 * widgets without React, but should use the same icons as the rest of the app instead of hand-copied SVG.
 */

type IconNode = [string, Record<string, string | number>][];

/** The shapes of a lucide-react icon (read from the element its forwardRef render returns; no hooks run). */
export function iconNode(Icon: LucideIcon): IconNode {
  const render = (Icon as unknown as { render?: (props: object, ref: null) => { props?: { icon?: { node?: IconNode }; iconNode?: IconNode } } | null }).render;
  const el = render?.({}, null);
  return el?.props?.icon?.node ?? el?.props?.iconNode ?? [];
}

const esc = (v: string | number) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const cache = new WeakMap<LucideIcon, Map<string, string>>();

/** SVG markup of a lucide icon, like `<Icon size strokeWidth />` renders it (cached). */
export function lucideSvg(Icon: LucideIcon, { size = 16, strokeWidth = 2 }: { size?: number; strokeWidth?: number } = {}): string {
  const key = `${size}/${strokeWidth}`;
  let byIcon = cache.get(Icon);
  if (!byIcon) cache.set(Icon, (byIcon = new Map()));
  const hit = byIcon.get(key);
  if (hit) return hit;
  const shapes = iconNode(Icon)
    .map(([tag, attrs]) => `<${tag}${Object.entries(attrs).filter(([k]) => k !== 'key').map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}/>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
  byIcon.set(key, svg);
  return svg;
}

