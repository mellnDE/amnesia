import type { UiSpec } from '@vault/shared';

/** The kept values a version still has variables for (2.20 extra 4). */
export function keptState(saved: Record<string, unknown> | undefined, spec: UiSpec): Record<string, unknown> | undefined {
  if (!saved) return saved;
  const names = new Set(Object.keys(spec.state));
  const walk = (nodes: UiSpec['body']) => {
    for (const n of nodes) {
      if ('var' in n && n.var) names.add(n.var);
      if ('children' in n) walk(n.children);
      else if (n.type === 'tabs') n.tabs.forEach((x) => walk(x.children));
    }
  };
  walk(spec.body);
  return Object.fromEntries(Object.entries(saved).filter(([k]) => names.has(k)));
}
