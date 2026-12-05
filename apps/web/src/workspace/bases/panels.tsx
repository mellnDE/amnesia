import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Columns3, Copy, Eye, EyeOff, FileDown, FunctionSquare, Group as GroupIcon, Plus, RotateCcw, Settings2, Trash2, X } from 'lucide-react';
import {
  NULL,
  StringValue,
  Value,
  allGroups,
  fromPropertyId,
  parsePropertyId,
  sameProp,
  toPropertyId,
  uniqueViewName,
  VIEW_TYPES,
  type BaseConfig,
  type BaseFile,
  type ViewConfig,
  type ViewResult,
  type editBase,
} from '@vault/bases';
import { t } from '@vault/shared';
import { prompt } from '../../components/ui';
import { FormulaInput } from './FormulaInput';
import { VIEW_LABELS } from './shared';
import { ValueView } from './ValueView';
import { flipReorder } from '../../lib/reorder';

/** "Nach oben/unten": the rows slide to their places like a drag, the moved one lights up (Gegenprüfung A, AV-04). */
function slide(e: React.MouseEvent, key: string, change: () => void) {
  const list = (e.currentTarget as HTMLElement).closest('[data-reorder-key]')?.parentElement;
  if (list) flipReorder(list, change, { dropped: key });
  else change();
}

type Edit = (fn: Parameters<typeof editBase>[1]) => void;
type PropOption = { id: string; label: string };

/* ---------------- properties ---------------- */

/** Shown properties (order, display names) and formulas. */
export function PropertiesPanel({ config, view, all, label, writable, setView, edit, removeFormula, focusFormula, editFormula }: { config: BaseConfig; view: ViewConfig; all: PropOption[]; label: (id: string) => string; writable: boolean; setView: (k: string, v: unknown) => void; edit: Edit; removeFormula: (name: string) => void; focusFormula?: string | null; editFormula?: (name: string) => void }) {
  const noteProps = all.filter((p) => p.id.startsWith('note.')).map((p) => p.id.slice(5));
  const formulaNames = Object.keys(config.formulas);
  const order = view.order ?? ['file.name'];
  const [filter, setFilter] = useState('');
  const setOrder = (ids: string[]) => setView('order', ids.map(fromPropertyId));
  const toggle = (id: string, on: boolean) => setOrder(on ? [...order, id] : order.filter((x) => !sameProp(x, id)));
  const move = (i: number, d: number) => {
    const next = [...order];
    const [x] = next.splice(i, 1);
    next.splice(Math.max(0, Math.min(next.length, i + d)), 0, x);
    setOrder(next);
  };
  const rename = async (id: string) => {
    const name = await prompt({ title: t('Anzeigename'), label: t('Anzeigename'), value: label(id), okLabel: t('Speichern') });
    if (name === null) return;
    edit((doc) => {
      const key = config.properties[fromPropertyId(id)] && !config.properties[id] ? fromPropertyId(id) : id;
      if (name && name !== parsePropertyId(id).name) doc.setIn(['properties', key, 'displayName'], name);
      else doc.deleteIn(['properties', key, 'displayName']);
    });
  };
  const hidden = all.filter((p) => !order.some((s) => sameProp(s, p.id)) && p.label.toLowerCase().includes(filter.toLowerCase()));
  const canCreate = filter.trim() !== '' && !all.some((p) => p.label.toLowerCase() === filter.trim().toLowerCase() || parsePropertyId(p.id).name.toLowerCase() === filter.trim().toLowerCase());
  return (
    <div className="base-props-panel">
      <div className="filter-editor-title">
        <Columns3 size={14} /> {t('Eigenschaften')}
      </div>
      {order.map((id, i) => (
        <div key={id} className="row base-prop-row" data-reorder-key={id}>
          <span style={{ flex: 1 }}>
            {label(id)} {parsePropertyId(id).type !== 'note' && <span className="faint">{parsePropertyId(id).type === 'file' ? t('Datei') : t('Formel')}</span>}
          </span>
          {writable && (
            <>
              <button className="icon-btn small" disabled={i === 0} onClick={(e) => slide(e, id, () => move(i, -1))} aria-label={t('{label} nach oben', { label: label(id) })}>
                <ArrowUp size={13} />
              </button>
              <button className="icon-btn small" disabled={i === order.length - 1} onClick={(e) => slide(e, id, () => move(i, 1))} aria-label={t('{label} nach unten', { label: label(id) })}>
                <ArrowDown size={13} />
              </button>
              <button className="icon-btn small" title={t('Anzeigename')} aria-label={t('Anzeigename von {label}', { label: label(id) })} onClick={() => void rename(id)}>
                <Settings2 size={13} />
              </button>
              <button className="icon-btn small" onClick={() => toggle(id, false)} aria-label={t('{label} ausblenden', { label: label(id) })} title={t('Eigenschaft ausblenden')}>
                <EyeOff size={13} />
              </button>
            </>
          )}
        </div>
      ))}
      {writable && (
        <>
          <div className="row" style={{ gap: 4, margin: '8px 0 4px' }}>
            <input
              className="input small"
              placeholder={t('Suchen oder erstellen …')}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              aria-label={t('Eigenschaft suchen')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && canCreate) {
                  toggle(toPropertyId(filter.trim()), true);
                  setFilter('');
                }
              }}
            />
            {order.length > 1 && (
              <button className="btn small ghost" onClick={() => setOrder([order[0]])} title={t('Alle ausblenden')}>
                <EyeOff size={13} /> {t('Alle ausblenden')}
              </button>
            )}
          </div>
          <div className="base-prop-list">
            {canCreate && (
              <button className="btn small ghost" onClick={() => (toggle(toPropertyId(filter.trim()), true), setFilter(''))}>
                <Plus size={13} /> {t('Eigenschaft „{name}“ hinzufügen', { name: filter.trim() })}
              </button>
            )}
            {hidden.map((p) => (
              <label key={p.id} className="checkbox base-prop-option">
                <input type="checkbox" checked={false} onChange={() => toggle(p.id, true)} />
                {p.label} <span className="faint">{parsePropertyId(p.id).type === 'note' ? '' : parsePropertyId(p.id).type === 'file' ? t('Datei') : t('Formel')}</span>
              </label>
            ))}
          </div>
          <div className="filter-editor-title" style={{ marginTop: 10 }}>
            <FunctionSquare size={14} /> {t('Berechnete Eigenschaften')}
          </div>
          {Object.entries(config.formulas).map(([name, expr]) => (
            <FormulaRow key={name} name={name} expr={expr} edit={edit} onDelete={() => removeFormula(name)} properties={noteProps} formulas={formulaNames} autoFocus={focusFormula === name} />
          ))}
          <button
            className="btn small ghost"
            onClick={() => {
              // Like Obsidian: "Unbenannt" (or the search text), empty, shown, and its editor opens.
              const name = uniqueViewName(Object.keys(config.formulas), filter.trim() || t('Unbenannt'));
              edit((doc) => doc.setIn(['formulas', name], ''));
              setOrder([...order, `formula.${name}`]);
              setFilter('');
              editFormula?.(name);
            }}
          >
            <Plus size={13} /> {t('Formel hinzufügen')}
          </button>
          <div className="filter-editor-title" style={{ marginTop: 10 }}>
            <FunctionSquare size={14} /> {t('Eigene Zusammenfassungen')}
          </div>
          {Object.entries(config.summaries).map(([name, expr]) => (
            <SummaryRow key={name} name={name} expr={expr} edit={edit} />
          ))}
          <button
            className="btn small ghost"
            onClick={() => {
              // Like Obsidian: "new summary" ("new summary 2" …) with an empty formula.
              const name = uniqueViewName(Object.keys(config.summaries), 'new summary');
              edit((doc) => doc.setIn(['summaries', name], ''));
            }}
          >
            <Plus size={13} /> {t('Zusammenfassung hinzufügen')}
          </button>
        </>
      )}
    </div>
  );
}

function FormulaRow({ name, expr, edit, onDelete, properties, formulas, autoFocus }: { name: string; expr: string; edit: Edit; onDelete: () => void; properties: string[]; formulas: string[]; autoFocus?: boolean }) {
  const [draft, setDraft] = useState(expr);
  useEffect(() => setDraft(expr), [expr]);
  return (
    <div className="row base-prop-row">
      <span className="faint" style={{ minWidth: 80 }}>
        {name}
      </span>
      <FormulaInput
        className="grow"
        value={draft}
        autoFocus={autoFocus}
        ariaLabel={t('Formel {name}', { name })}
        onChange={setDraft}
        onCommit={(v) => v !== expr && edit((doc) => doc.setIn(['formulas', name], doc.createNode(v)))}
        properties={properties}
        formulas={formulas.filter((f) => f !== name)}
      />
      <button className="icon-btn small" aria-label={t('Formel {name} löschen', { name })} title={t('Formel löschen')} onClick={onDelete}>
        <Trash2 size={13} />
      </button>
    </div>
  );
}

function SummaryRow({ name, expr, edit }: { name: string; expr: string; edit: Edit }) {
  const [draft, setDraft] = useState(expr);
  useEffect(() => setDraft(expr), [expr]);
  return (
    <div className="row base-prop-row">
      <span className="faint" style={{ minWidth: 80 }}>
        {name}
      </span>
      <FormulaInput className="grow" value={draft} ariaLabel={t('Zusammenfassung {name}', { name })} onChange={setDraft} onCommit={(v) => v !== expr && edit((doc) => doc.setIn(['summaries', name], doc.createNode(v)))} properties={['values']} formulas={[]} />
      <button className="icon-btn small" aria-label={t('Zusammenfassung {name} löschen', { name })} title={t('Zusammenfassung löschen')} onClick={() => edit((doc) => doc.deleteIn(['summaries', name]))}>
        <Trash2 size={13} />
      </button>
    </div>
  );
}

/* ---------------- grouping ---------------- */

/** Group by a property, A→Z / Z→A / manual; in manual mode choose and order the shown groups. */
export function GroupPanel({ result, files, props, writable, label, setGroupBy, setGroupOrder }: { result: ViewResult; files: BaseFile[]; props: PropOption[]; writable: boolean; label: (id: string) => string; setGroupBy: (g: { property: string; direction: 'ASC' | 'DESC' } | null) => void; setGroupOrder: (keys: Value[] | null) => void }) {
  const view = result.view;
  const g = view.groupBy;
  const manual = Array.isArray(view.groupOrder);
  const groups = manual ? allGroups(result, files) : [];
  const visible = groups.filter((x) => x.visible);
  const [adding, setAdding] = useState('');
  const writeVisible = (keys: Value[]) => setGroupOrder(keys);
  return (
    <div className="base-group-panel">
      <div className="filter-editor-title">
        <GroupIcon size={14} /> {t('Gruppieren nach')}
      </div>
      <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <select className="input small" aria-label={t('Gruppieren nach')} disabled={!writable} value={g?.property ?? ''} onChange={(e) => setGroupBy(e.target.value ? { property: e.target.value, direction: g?.direction ?? 'ASC' } : null)}>
          <option value="">{t('Keine')}</option>
          {props.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
          {g && !props.some((p) => p.id === g.property) && <option value={g.property}>{label(g.property)}</option>}
        </select>
        {g && (
          <select
            className="input small"
            aria-label={t('Reihenfolge der Gruppen')}
            disabled={!writable}
            value={manual ? 'MANUAL' : g.direction}
            onChange={(e) => {
              const v = e.target.value;
              if (v === 'MANUAL') setGroupOrder([]);
              else {
                setGroupOrder(null);
                setGroupBy({ property: g.property, direction: v as 'ASC' | 'DESC' });
              }
            }}
          >
            <option value="ASC">A → Z</option>
            <option value="DESC">Z → A</option>
            <option value="MANUAL">{t('Manuell')}</option>
          </select>
        )}
      </div>
      {g && manual && (
        <div className="base-group-list">
          {groups.map((x, i) => {
            const vi = visible.findIndex((v) => v === x);
            return (
              <div key={i} className={`row base-prop-row ${x.visible ? '' : 'faint'}`} data-reorder-key={x.label}>
                <button
                  className="icon-btn small"
                  disabled={!writable}
                  aria-label={x.visible ? t('{label} ausblenden', { label: x.label }) : t('{label} anzeigen', { label: x.label })}
                  onClick={() => writeVisible(x.visible ? visible.filter((v) => v !== x).map((v) => v.key) : [...visible.map((v) => v.key), x.key])}
                >
                  {x.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                </button>
                <span style={{ flex: 1 }}>{Value.equals(x.key, NULL) ? t('Keine') : <ValueView value={x.key} />}</span>
                <span className="faint">{x.count}</span>
                {x.visible && writable && (
                  <>
                    <button className="icon-btn small" disabled={vi === 0} aria-label={t('{label} nach oben', { label: x.label })} onClick={(e) => slide(e, x.label, () => writeVisible(moveItem(visible.map((v) => v.key), vi, -1)))}>
                      <ArrowUp size={13} />
                    </button>
                    <button className="icon-btn small" disabled={vi === visible.length - 1} aria-label={t('{label} nach unten', { label: x.label })} onClick={(e) => slide(e, x.label, () => writeVisible(moveItem(visible.map((v) => v.key), vi, 1)))}>
                      <ArrowDown size={13} />
                    </button>
                  </>
                )}
              </div>
            );
          })}
          {writable && (
            <div className="row" style={{ gap: 4, marginTop: 6 }}>
              <input className="input small" placeholder={t('Gruppe hinzufügen')} value={adding} onChange={(e) => setAdding(e.target.value)} aria-label={t('Gruppe hinzufügen')} onKeyDown={(e) => e.key === 'Enter' && adding.trim() && (writeVisible([...visible.map((v) => v.key), new StringValue(adding.trim())]), setAdding(''))} />
              <button className="btn small ghost" disabled={!adding.trim()} onClick={() => (writeVisible([...visible.map((v) => v.key), new StringValue(adding.trim())]), setAdding(''))}>
                <Plus size={13} /> {t('Gruppe hinzufügen')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function moveItem<T>(list: T[], i: number, d: number): T[] {
  const next = [...list];
  const [x] = next.splice(i, 1);
  next.splice(Math.max(0, Math.min(next.length, i + d)), 0, x);
  return next;
}

/* ---------------- results ---------------- */

export function ResultsPanel({ result, writable, setView, onCopy, onExport }: { result: ViewResult; writable: boolean; setView: (k: string, v: unknown) => void; onCopy: () => void; onExport: () => void }) {
  const limit = result.view.limit ?? 0;
  const [draft, setDraft] = useState(limit ? String(limit) : '');
  useEffect(() => setDraft(limit ? String(limit) : ''), [limit]);
  return (
    <div className="base-results-panel">
      <div className="filter-editor-title">{t('Ergebnisse')}</div>
      <div className="field">
        <label>{t('Anzahl der Ergebnisse eingrenzen')}</label>
        <input
          className={`input small ${draft && !(parseInt(draft) >= 0) ? 'error' : ''}`}
          type="number"
          min={1}
          value={draft}
          disabled={!writable}
          placeholder={t('z.B. 10')}
          aria-label={t('Anzahl der Ergebnisse eingrenzen')}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            const n = parseInt(draft);
            if (draft === '') setView('limit', undefined);
            else if (!Number.isNaN(n) && n >= 0) setView('limit', n || undefined);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
      </div>
      {limit > 0 && writable && (
        <button className="btn small ghost" onClick={() => setView('limit', undefined)}>
          <RotateCcw size={13} /> {t('Alle anzeigen ({count})', { count: result.total })}
        </button>
      )}
      <div className="row" style={{ gap: 4 }}>
        <button className="btn small ghost" onClick={onCopy}>
          <Copy size={13} /> {t('Kopieren')}
        </button>
        <button className="btn small ghost" onClick={onExport}>
          <FileDown size={13} /> {t('CSV exportieren …')}
        </button>
      </div>
    </div>
  );
}

/* ---------------- view options ---------------- */

type Option =
  | { type: 'slider'; key: string; label: string; min: number; max: number; step: number; def: number }
  | { type: 'dropdown'; key: string; label: string; options: [string, string][]; def: string }
  | { type: 'toggle'; key: string; label: string }
  | { type: 'text'; key: string; label: string; def?: string; hidden?: boolean }
  | { type: 'property'; key: string; label: string; filter: (id: string) => boolean }
  | { type: 'formula'; key: string; label: string; placeholder: string }
  | { type: 'multitext'; key: string; label: string };

function layoutOptions(view: ViewConfig, embedded: boolean): Option[] {
  const imageFilter = (id: string) => id === 'file.file' || !id.startsWith('file.');
  switch (view.type) {
    case 'table':
      return [{ type: 'dropdown', key: 'rowHeight', label: t('Zeilenhöhe'), def: '', options: [['', t('Klein')], ['medium', t('Mittel')], ['tall', t('Groß')], ['extra', t('Extra groß')]] }];
    case 'cards':
      return [
        { type: 'slider', key: 'cardSize', label: t('Kartengröße'), min: 50, max: 800, step: 10, def: 200 },
        { type: 'property', key: 'image', label: t('Bild-Eigenschaft'), filter: imageFilter },
        { type: 'dropdown', key: 'imageFit', label: t('Bildanpassung'), def: '', options: [['', t('Ausfüllen')], ['contain', t('Einpassen')]] },
        { type: 'slider', key: 'imageAspectRatio', label: t('Bildformat'), min: 0.25, max: 2.5, step: 0.05, def: 1 },
      ];
    case 'list':
      return [
        { type: 'dropdown', key: 'markers', label: t('Marker'), def: 'bullet', options: [['bullet', t('Aufzählung')], ['number', t('Nummer')], ['none', t('Keine')]] },
        { type: 'toggle', key: 'indentProperties', label: t('Eigenschaften einrücken') },
        { type: 'text', key: 'separator', label: t('Eigenschaftentrennzeichen'), def: ', ', hidden: !!view.indentProperties },
      ];
    case 'kanban':
      return [
        { type: 'slider', key: 'columnWidth', label: t('Spaltenbreite'), min: 200, max: 500, step: 10, def: 280 },
        { type: 'property', key: 'image', label: t('Bild-Eigenschaft'), filter: imageFilter },
        { type: 'dropdown', key: 'imageFit', label: t('Bildanpassung'), def: '', options: [['', t('Ausfüllen')], ['contain', t('Einpassen')]] },
        { type: 'slider', key: 'imageAspectRatio', label: t('Bildformat'), min: 0.25, max: 2.5, step: 0.05, def: 0.5 },
      ];
    case 'map': {
      const notFile = (id: string) => !id.startsWith('file.');
      return [
        ...(embedded ? [{ type: 'slider', key: 'mapHeight', label: t('Embedded height'), min: 200, max: 800, step: 20, def: 400 } as Option] : []),
        { type: 'formula', key: 'center', label: t('Center coordinates'), placeholder: t('[Breitengrad, Längengrad]') },
        { type: 'slider', key: 'defaultZoom', label: t('Default zoom'), min: 1, max: 18, step: 1, def: 4 },
        { type: 'slider', key: 'minZoom', label: t('Minimum zoom'), min: 0, max: 24, step: 1, def: 0 },
        { type: 'slider', key: 'maxZoom', label: t('Maximum zoom'), min: 0, max: 24, step: 1, def: 18 },
        { type: 'property', key: 'coordinates', label: t('Marker coordinates'), filter: notFile },
        { type: 'property', key: 'markerIcon', label: t('Marker icon'), filter: notFile },
        { type: 'property', key: 'markerColor', label: t('Marker color'), filter: notFile },
        { type: 'multitext', key: 'mapTiles', label: t('Map tiles') },
        { type: 'multitext', key: 'mapTilesDark', label: t('Map tiles in dark mode') },
      ];
    }
  }
  return [];
}

/** View name, layout and the layout's options; new-item folder and template of the base. */
export function ViewSettings({ config, view, props, writable, embedded, setView, edit, renameView }: { config: BaseConfig; view: ViewConfig; props: PropOption[]; writable: boolean; embedded: boolean; setView: (k: string, v: unknown) => void; edit: Edit; renameView: (name: string) => string | null }) {
  const [name, setName] = useState(view.name);
  const [nameError, setNameError] = useState<string | null>(null);
  useEffect(() => setName(view.name), [view.name]);
  const opts = layoutOptions(view, embedded);
  return (
    <div className="base-settings">
      <div className="filter-editor-title">
        <Settings2 size={14} /> {t('Sicht konfigurieren')}
      </div>
      <div className="field">
        <label>{t('Name anzeigen')}</label>
        <input
          className="input small"
          value={name}
          disabled={!writable}
          aria-label={t('Name anzeigen')}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name === view.name) return setNameError(null);
            setNameError(renameView(name));
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {nameError && <p className="hint error-text">{nameError}</p>}
      </div>
      <div className="field">
        <label>{t('Layout')}</label>
        {/* Like Obsidian: the layout is chosen in the view's settings (a new view starts as table). */}
        <select className="input small" value={view.type} disabled={!writable} aria-label={t('Layout')} onChange={(e) => setView('type', e.target.value)}>
          {VIEW_TYPES.map((type) => (
            <option key={type} value={type}>
              {VIEW_LABELS[type]()}
            </option>
          ))}
          {!VIEW_TYPES.includes(view.type as (typeof VIEW_TYPES)[number]) && <option value={view.type}>{view.type}</option>}
        </select>
      </div>
      {opts.map((o) => (
        <OptionField key={o.key} option={o} view={view} props={props} writable={writable} setView={setView} />
      ))}
      <div className="filter-editor-title" style={{ marginTop: 10 }}>
        {t('Neue Elemente')}
      </div>
      <BaseTextField label={t('Ordner für neue Elemente')} value={config.newItemFolder ?? ''} writable={writable} onChange={(v) => edit((doc) => (v ? doc.set('newItemFolder', v) : doc.delete('newItemFolder')))} placeholder={t('aus den Filtern')} />
      <BaseTextField label={t('Vorlagendatei für neues Element')} value={config.newItemTemplate ?? ''} writable={writable} onChange={(v) => edit((doc) => (v ? doc.set('newItemTemplate', v) : doc.delete('newItemTemplate')))} placeholder={t('Vorlagen/Notiz.md')} />
    </div>
  );
}

function BaseTextField({ label, value, writable, onChange, placeholder }: { label: string; value: string; writable: boolean; onChange: (v: string) => void; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <div className="field">
      <label>{label}</label>
      <input className="input small" value={draft} disabled={!writable} placeholder={placeholder} aria-label={label} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== value && onChange(draft.trim())} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </div>
  );
}

function OptionField({ option: o, view, props, writable, setView }: { option: Option; view: ViewConfig; props: PropOption[]; writable: boolean; setView: (k: string, v: unknown) => void }) {
  const raw = view[o.key];
  const [draft, setDraft] = useState<string>(Array.isArray(raw) ? raw.join('\n') : raw === undefined || raw === null ? '' : String(raw));
  useEffect(() => setDraft(Array.isArray(raw) ? raw.join('\n') : raw === undefined || raw === null ? '' : String(raw)), [raw]);
  switch (o.type) {
    case 'slider': {
      const value = typeof raw === 'number' ? raw : o.def;
      return (
        <div className="field base-slider">
          <label>
            {o.label} <span className="faint">{value}</span>
            {typeof raw === 'number' && writable && (
              <button className="icon-btn small" aria-label={t('Zurücksetzen')} title={t('Zurücksetzen')} onClick={() => setView(o.key, undefined)}>
                <X size={12} />
              </button>
            )}
          </label>
          <input type="range" min={o.min} max={o.max} step={o.step} value={value} disabled={!writable} aria-label={o.label} onChange={(e) => setView(o.key, Number(e.target.value))} />
        </div>
      );
    }
    case 'dropdown':
      return (
        <div className="field">
          <label>{o.label}</label>
          <select className="input small" value={typeof raw === 'string' ? raw : o.def} disabled={!writable} aria-label={o.label} onChange={(e) => setView(o.key, e.target.value || undefined)}>
            {o.options.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </div>
      );
    case 'toggle':
      return (
        <label className="checkbox normal-case">
          <input type="checkbox" checked={!!raw} disabled={!writable} onChange={(e) => setView(o.key, e.target.checked || undefined)} /> {o.label}
        </label>
      );
    case 'text':
      if (o.hidden) return null;
      return (
        <div className="field">
          <label>{o.label}</label>
          <input className="input small" value={draft} placeholder={o.def} disabled={!writable} aria-label={o.label} onChange={(e) => setDraft(e.target.value)} onBlur={() => setView(o.key, draft === '' ? undefined : draft)} />
        </div>
      );
    case 'formula':
      return (
        <div className="field">
          <label>{o.label}</label>
          <FormulaInput
            value={draft}
            placeholder={o.placeholder}
            disabled={!writable}
            ariaLabel={o.label}
            onChange={setDraft}
            onCommit={(v) => v !== (raw ?? '') && setView(o.key, v.trim() === '' ? undefined : v)}
            properties={props.filter((p) => p.id.startsWith('note.')).map((p) => p.id.slice(5))}
            formulas={props.filter((p) => p.id.startsWith('formula.')).map((p) => p.id.slice(8))}
          />
        </div>
      );
    case 'multitext':
      return (
        <div className="field">
          <label>{o.label}</label>
          <textarea
            className="input small mono"
            rows={2}
            value={draft}
            placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
            disabled={!writable}
            aria-label={o.label}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              const list = draft.split('\n').map((s) => s.trim()).filter(Boolean);
              setView(o.key, list.length ? list : undefined);
            }}
          />
        </div>
      );
    case 'property': {
      const value = typeof raw === 'string' ? toPropertyId(raw) : '';
      const options = props.filter((p) => o.filter(p.id));
      return (
        <div className="field">
          <label>{o.label}</label>
          <select className="input small" value={value} disabled={!writable} onChange={(e) => setView(o.key, e.target.value || undefined)} aria-label={o.label}>
            <option value="">{t('– keine –')}</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
            {value && !options.some((p) => p.id === value) && <option value={value}>{parsePropertyId(value).name}</option>}
          </select>
        </div>
      );
    }
  }
}
