import { useCallback, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { NULL, Value, type ResultGroup } from '@vault/bases';
import { t } from '@vault/shared';
import { ValueView } from './ValueView';

export interface GroupCollapse {
  isCollapsed: (label: string) => boolean;
  toggle: (label: string) => void;
}

/** Collapsed groups of one view – a per-viewer convenience, kept in localStorage (the file stays untouched). */
export function useCollapsedGroups(stateKey: string, viewName: string): GroupCollapse {
  const key = `vault.base.collapsed.${stateKey}.${viewName}`;
  const read = () => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? '[]');
      return new Set<string>(Array.isArray(v) ? v.map(String) : []);
    } catch {
      return new Set<string>();
    }
  };
  const [state, setState] = useState(() => ({ key, set: read() }));
  // Another view or base: load its state.
  const current = state.key === key ? state.set : read();
  if (state.key !== key) setState({ key, set: current });
  const toggle = useCallback(
    (label: string) =>
      setState((s) => {
        const set = new Set(s.set);
        if (set.has(label)) set.delete(label);
        else set.add(label);
        try {
          localStorage.setItem(s.key, JSON.stringify([...set]));
        } catch {
          /* ignore */
        }
        return { key: s.key, set };
      }),
    [],
  );
  return { isCollapsed: (label) => current.has(label), toggle };
}

/** Group id like Obsidian ("String:Offen"), the key of folded groups. */
export function groupId(g: ResultGroup): string {
  return `${g.key.typeName}:${g.key.toString()}`;
}

/** Group heading like Obsidian: property name, rendered value ("Keine" without value), count. */
export function groupHeading(property: string, g: ResultGroup): ReactNode {
  return (
    <>
      {property && <span className="bases-group-property faint">{property}</span>}
      <strong className="bases-group-value">{Value.equals(g.key, NULL) ? t('Keine') : <ValueView value={g.key} />}</strong>
      <span className="faint">{g.rows.length}</span>
    </>
  );
}

/** Clickable group heading (cards, list). */
export function GroupToggle({ property, group, collapse }: { property: string; group: ResultGroup; collapse: GroupCollapse }) {
  const collapsed = collapse.isCollapsed(groupId(group));
  return (
    <button type="button" className="base-group-toggle" aria-expanded={!collapsed} aria-label={group.label} onClick={() => collapse.toggle(groupId(group))}>
      {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
      {groupHeading(property, group)}
    </button>
  );
}
