import { useEffect, useState } from 'react';
import { Code2, ListFilter, Plus, Trash2 } from 'lucide-react';
import { CONDITION_OPS, buildCondition, operatorLabel, operatorsFor, parseCondition, propKind, widgetOf, type Condition, type FilterNode } from '@vault/bases';

import { t } from '@vault/shared';
import { FormulaInput } from './FormulaInput';

type Conj = 'and' | 'or' | 'not';
interface Group {
  conj: Conj;
  items: FilterNode[];
}

function toGroup(node: FilterNode | undefined): Group {
  if (node === undefined || node === null || (node as unknown) === '') return { conj: 'and', items: [] };
  if (typeof node === 'string') return { conj: 'and', items: [node] };
  const n = node as Record<string, unknown>;
  for (const conj of ['and', 'or', 'not'] as Conj[]) {
    if (conj in n) {
      const v = n[conj];
      return { conj, items: Array.isArray(v) ? (v as FilterNode[]) : v === undefined || v === null ? [] : [v as FilterNode] };
    }
  }
  return { conj: 'and', items: [] };
}

function fromGroup(g: Group): FilterNode | undefined {
  const items = g.items.filter((i) => i !== undefined && i !== '');
  if (!items.length) return undefined;
  return { [g.conj]: items } as FilterNode;
}

const CONJ_LABELS: Record<Conj, string> = { get and() {
    return t('Alle folgenden Bedingungen treffen zu');
  }, get or() {
    return t('Mindestens eine der folgenden Bedingungen trifft zu');
  }, get not() {
    return t('Keine der folgenden Bedingungen trifft zu');
  } };

/** Visual editor for base filters (and/or/not groups of conditions). Free expressions stay possible. */
export function FilterEditor({ value, onChange, properties, label, types }: { value: FilterNode | undefined; onChange: (v: FilterNode | undefined) => void; properties: { id: string; label: string }[]; label?: string; types?: Record<string, string> }) {
  return (
    <div className="filter-editor">
      {label && (
        <div className="filter-editor-title">
          <ListFilter size={14} /> {label}
        </div>
      )}
      <FilterGroup group={toGroup(value)} onChange={(g) => onChange(fromGroup(g))} properties={properties} depth={0} types={types} />
    </div>
  );
}

function FilterGroup({ group, onChange, properties, depth, onRemove, types }: { group: Group; onChange: (g: Group) => void; properties: { id: string; label: string }[]; depth: number; onRemove?: () => void; types?: Record<string, string> }) {
  const [drafts, setDrafts] = useState<string[]>([]);
  const setItem = (i: number, v: FilterNode | undefined) => {
    const items = [...group.items];
    if (v === undefined) items.splice(i, 1);
    else items[i] = v;
    onChange({ ...group, items });
  };
  return (
    <div className={`filter-group depth-${depth}`}>
      <div className="row filter-group-head">
        <select className="input small" value={group.conj} onChange={(e) => onChange({ ...group, conj: e.target.value as Conj })} aria-label={t('Verknüpfung')}>
          {(Object.keys(CONJ_LABELS) as Conj[]).map((c) => (
            <option key={c} value={c}>
              {CONJ_LABELS[c]}
            </option>
          ))}
        </select>
        {onRemove && (
          <button className="icon-btn small" onClick={onRemove} aria-label={t('Gruppe entfernen')} title={t('Gruppe entfernen')}>
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {group.items.map((item, i) =>
        typeof item === 'string' || typeof item === 'boolean' ? (
          <ConditionRow key={i} expr={String(item)} properties={properties} types={types} onChange={(v) => setItem(i, v)} onRemove={() => setItem(i, undefined)} />
        ) : (
          <FilterGroup key={i} group={toGroup(item)} properties={properties} types={types} depth={depth + 1} onChange={(g) => setItem(i, fromGroup(g) ?? { and: [] })} onRemove={() => setItem(i, undefined)} />
        ),
      )}
      {drafts.map((d, i) => (
        <ConditionRow
          key={'draft' + i}
          expr={d}
          properties={properties}
          types={types}
          onChange={(v) => {
            // Like Obsidian: a condition is saved once it is complete (value given or no value needed).
            const c = parseCondition(v);
            const op = c && CONDITION_OPS.find((o) => o.op === c.op);
            if (c && (op?.noValue || c.value !== '')) {
              setDrafts(drafts.filter((_, j) => j !== i));
              onChange({ ...group, items: [...group.items, v] });
            } else setDrafts(drafts.map((x, j) => (j === i ? v : x)));
          }}
          onRemove={() => setDrafts(drafts.filter((_, j) => j !== i))}
        />
      ))}
      {!group.items.length && !drafts.length && <div className="hint">{t('Keine Bedingungen – alle Dateien passen.')}</div>}
      <div className="row filter-group-actions">
        <button className="btn small ghost" onClick={() => setDrafts([...drafts, buildCondition({ property: 'file.file', op: 'linksTo', value: '' })])}>
          <Plus size={13} /> {t('Filter hinzufügen')}
        </button>
        {depth < 2 && (
          <button className="btn small ghost" onClick={() => onChange({ ...group, items: [...group.items, { or: [] } as FilterNode] })}>
            <Plus size={13} /> {t('Filtergruppe hinzufügen')}
          </button>
        )}
      </div>
    </div>
  );
}

function ConditionRow({ expr, properties, onChange, onRemove, types }: { expr: string; properties: { id: string; label: string }[]; onChange: (v: string) => void; onRemove: () => void; types?: Record<string, string> }) {
  // Like Obsidian: a condition whose operator the property's type does not offer can only be shown as
  // an expression ("Unsupported operator" → advanced mode).
  const simple = (e: string) => {
    const c = parseCondition(e);
    return c && operatorsFor(c.property, widgetOf(c.property, types ?? {})).includes(c.op) ? c : null;
  };
  const parsed = simple(expr);
  const [raw, setRaw] = useState(!parsed && expr !== '');
  const [draft, setDraft] = useState(expr);
  const [value, setValue] = useState(parsed?.value ?? '');
  useEffect(() => setDraft(expr), [expr]);
  useEffect(() => setValue(parseCondition(expr)?.value ?? ''), [expr]);

  if (raw || !parsed) {
    return (
      <div className="row filter-condition">
        <FormulaInput
          className="grow"
          value={draft}
          placeholder={t('z. B. file.hasTag("buch") && seiten > 100')}
          ariaLabel={t('Filterausdruck')}
          onChange={setDraft}
          onCommit={(v) => v !== expr && onChange(v)}
          properties={properties.filter((p) => p.id.startsWith('note.')).map((p) => p.id.slice(5))}
          formulas={properties.filter((p) => p.id.startsWith('formula.')).map((p) => p.id.slice(8))}
        />
        {simple(draft) && (
          <button className="icon-btn small" title={t('Als Bedingung bearbeiten')} aria-label={t('Als Bedingung bearbeiten')} onClick={() => setRaw(false)}>
            <ListFilter size={14} />
          </button>
        )}
        <button className="icon-btn small" onClick={onRemove} aria-label={t('Bedingung entfernen')} title={t('Entfernen')}>
          <Trash2 size={14} />
        </button>
      </div>
    );
  }
  const op = CONDITION_OPS.find((o) => o.op === parsed.op)!;
  const set = (patch: Partial<Condition>) => onChange(buildCondition({ ...parsed, ...patch }, types ?? {}));
  // Like Obsidian: the operators depend on the property's type; "file" has the file functions.
  const widget = widgetOf(parsed.property, types ?? {});
  const allowed = operatorsFor(parsed.property, widget);
  const propOptions = (properties.some((p) => p.id === parsed.property) ? properties : [{ id: parsed.property, label: propKind(parsed.property).name }, ...properties]).filter(
    (p) => (p.id !== 'note.tags' && p.id !== 'file.backlinks') || p.id === parsed.property,
  );
  const changeProperty = (property: string) => {
    const next = operatorsFor(property, widgetOf(property, types ?? {}));
    set({ property, op: next.includes(parsed.op) ? parsed.op : next[0] });
  };
  return (
    <div className="row filter-condition">
      <select className="input small" value={parsed.property} onChange={(e) => changeProperty(e.target.value)} aria-label={t('Eigenschaft')} style={{ flex: 1, minWidth: 0 }}>
        {propOptions.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <select className="input small" value={parsed.op} onChange={(e) => set({ op: e.target.value as Condition['op'] })} aria-label={t('Operator')}>
        {allowed.map((op) => (
          <option key={op} value={op}>
            {operatorLabel(op, widget)}
          </option>
        ))}
      </select>
      {!op.noValue && (
        <input
          className="input small"
          style={{ flex: 1, minWidth: 0 }}
          value={value}
          aria-label={t('Wert')}
          placeholder={['containsAny', 'notContainsAny', 'containsAll', 'notContainsAll', 'hasTag', 'notHasTag'].includes(parsed.op) ? t('Werte, durch Komma getrennt') : t('Wert')}
          onChange={(e) => setValue(e.target.value)}
          onBlur={() => value !== parsed.value && set({ value })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      )}
      <button className="icon-btn small" title={t('Als Ausdruck bearbeiten')} aria-label={t('Als Ausdruck bearbeiten')} onClick={() => setRaw(true)}>
        <Code2 size={14} />
      </button>
      <button className="icon-btn small" onClick={onRemove} aria-label={t('Bedingung entfernen')} title={t('Entfernen')}>
        <Trash2 size={14} />
      </button>
    </div>
  );
}
