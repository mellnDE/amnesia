import { useSyncExternalStore, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { t, type CourseLevel } from '@vault/shared';
import { NO_FILTER, type CourseFilter } from './learn-filter';

/**
 * 2.31 (C, D): pieces shared by the tabs of "Lernen" – section heads as on the start page (`.vault-section-head`,
 * folding), which sections are folded and the course filter, both remembered in this browser.
 */

const CLOSED_KEY = 'vault.learn.closed';
const FILTER_KEY = 'vault.learn.filter';

function stored<T>(key: string, fallback: T, valid: (v: unknown) => v is T) {
  let value: T = fallback;
  try {
    const raw = localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (valid(parsed)) value = parsed;
  } catch {
    // Private mode, blocked storage or junk: the default.
  }
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // Not remembered, still applied.
      }
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

const closed = stored<string[]>(CLOSED_KEY, [], (v): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string'));
const LEVELS: (CourseLevel | 'alle')[] = ['alle', 'einsteiger', 'fortgeschritten', 'experte'];
const filter = stored<CourseFilter>(FILTER_KEY, NO_FILTER, (v): v is CourseFilter => {
  const f = v as CourseFilter | null;
  return !!f && typeof f.q === 'string' && ['alle', 'offen', 'begonnen', 'fertig'].includes(f.state) && LEVELS.includes(f.level);
});

export function useClosedSections(): [Set<string>, (id: string) => void] {
  const list = useSyncExternalStore(closed.subscribe, closed.get);
  const toggle = (id: string) => closed.set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  return [new Set(list), toggle];
}

export function useCourseFilter(): [CourseFilter, (patch: Partial<CourseFilter>) => void] {
  const value = useSyncExternalStore(filter.subscribe, filter.get);
  return [value, (patch) => filter.set({ ...filter.get(), ...patch })];
}

export const levelText = (l: string | null | undefined) => (l === 'einsteiger' ? t('Einsteiger') : l === 'fortgeschritten' ? t('Fortgeschritten') : l === 'experte' ? t('Experte') : '');

/** A section of "Lernen" with a folding head like the start page's sections. */
export function LearnSection({ id, title, count, lead, actions, className = '', children }: { id: string; title: ReactNode; count?: ReactNode; lead?: ReactNode; actions?: ReactNode; className?: string; children: ReactNode }) {
  const [shut, toggle] = useClosedSections();
  const open = !shut.has(id);
  return (
    <section className={`learn-section ${className}`} data-section={id}>
      <div className="vault-section-head">
        <button type="button" className="vault-section-toggle" onClick={() => toggle(id)} aria-expanded={open}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          {lead}
          <h2>{title}</h2>
          {count !== undefined && <span className="faint vault-section-count">{count}</span>}
        </button>
        <span className="spacer" />
        {actions}
      </div>
      {open && children}
    </section>
  );
}
