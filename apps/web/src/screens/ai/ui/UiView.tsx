import { lazy, Suspense, useMemo, useRef, useState, type ReactNode } from 'react';
import { Database, Lock, RefreshCw, Star } from 'lucide-react';
import { formatUiValue, t, uiEval, uiLabel, uiNum, uiScope, uiTableColumns, uiTableRows, uiText, uiTruthy, UiExprError, type UiLeaf, type UiNode, type UiSpec, type UiValue, type UiVars } from '@vault/shared';
import { AiMarkdown } from '../Markdown';
import { UiExercise } from './UiExercise';
import { Toggle } from '../../../components/settings-ui';
import { copyText } from '../../../workspace/EditorMenu';
import { toast } from '../../../lib/store';
import { MapText, UiChart } from './UiChart';
import { dataVars, useUiData, type UiDataState } from './useBlockData';
import { learnSummary, UiCarousel, UiFlashcards, UiImage, UiList, UiQuiz, UiTimer } from './UiLearn';

const UiMap = lazy(() => import('./UiMap'));

/**
 * One interactive view (2.20, ```vault-ui): the spec rendered with the app's own components. Inputs change the state,
 * every formula is evaluated again in the browser (no round trip to the model); "send" buttons hand the values to
 * `onSend`, which asks the model with them.
 */

export interface UiSendPayload {
  /** Values for the model: state, computed values and what metrics show. */
  values: Record<string, UiValue>;
  /** Short readable line for the chip. */
  summary: string;
  /** The button's own message (template filled in), if any. */
  message?: string;
}

interface Ctx {
  vars: UiVars;
  state: Record<string, UiValue>;
  set: (patch: Record<string, UiValue>) => void;
  reset: () => void;
  send: (message?: string) => void;
  readOnly: boolean;
}

/** Evaluates a value of the spec; errors become a visible "⚠" with the message as tooltip. */
function value(v: unknown, vars: UiVars): { v: UiValue; error?: string } {
  try {
    return { v: uiEval(v, vars) };
  } catch (e) {
    return { v: null, error: e instanceof UiExprError ? e.message : String(e) };
  }
}

function listOf(v: unknown, vars: UiVars): { list: UiValue[]; error?: string } {
  const r = value(v, vars);
  if (r.error) return { list: [], error: r.error };
  return Array.isArray(r.v) ? { list: r.v } : { list: [], error: t('Hier wird eine Liste erwartet') };
}

const Err = ({ msg }: { msg: string }) => (
  <span className="iu-error" title={msg}>
    ⚠ {msg}
  </span>
);

let uid = 0;
const nextId = () => `iu-${++uid}`;

export function UiView({
  spec,
  saved,
  onState,
  onSend,
  readOnly = false,
}: {
  spec: UiSpec;
  saved?: Record<string, unknown>;
  onState?: (state: Record<string, UiValue>) => void;
  onSend?: (p: UiSendPayload) => void;
  readOnly?: boolean;
}) {
  const [state, setState] = useState<Record<string, UiValue>>(() => ({ ...spec.state, ...((saved ?? {}) as Record<string, UiValue>) }));
  // Data from the vault (2.20 extra): read only, with the viewer's rights; usable as variables by name.
  const data = useUiData(spec.data);
  const extra = useMemo(() => dataVars(data.results, spec.data), [data.results, spec.data]);
  const { vars, errors } = useMemo(() => uiScope(spec, state, extra), [spec, state, extra]);
  // The latest state also for components that set it later (a running timer): no change is lost to an old closure.
  const latest = useRef(state);
  latest.current = state;
  const set = (patch: Record<string, UiValue>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    setState(next);
    onState?.(next);
  };
  const reset = () => {
    latest.current = { ...spec.state };
    setState({ ...spec.state });
    onState?.({ ...spec.state });
  };
  const send = (message?: string) => {
    if (!onSend) return;
    const values: Record<string, UiValue> = {};
    for (const k of Object.keys({ ...spec.state, ...state })) values[k] = vars[k] ?? null;
    for (const k of Object.keys(spec.computed)) values[k] = vars[k] ?? null;
    const parts: string[] = [];
    collect(spec.body, vars, values, parts);
    onSend({ values, summary: parts.join(' · ').slice(0, 400), message: message ? uiLabel(message, vars) : undefined });
  };
  const ctx: Ctx = { vars, state, set, reset, send, readOnly };
  const computedErrors = Object.entries(errors);
  return (
    <div className="iu-body">
      {spec.description && <div className="iu-desc">{spec.description}</div>}
      {spec.data && <DataChips data={data} names={Object.keys(spec.data)} />}
      {computedErrors.length > 0 && <Err msg={`${computedErrors[0][0]}: ${computedErrors[0][1]}`} />}
      <Nodes nodes={spec.body} ctx={ctx} />
    </div>
  );
}

/** Where the data of a view comes from: chips per source, loading and errors, a refresh button. */
function DataChips({ data, names }: { data: UiDataState; names: string[] }) {
  const hidden = names.reduce((n, k) => n + (data.results?.[k]?.hidden ?? 0), 0);
  const areas = !hidden && names.some((k) => data.results?.[k]?.protectedAreas);
  return (
    <div className="iu-data" aria-busy={data.loading}>
      <div className="iu-data-chips">
        {names.map((k) => {
          const r = data.results?.[k];
          return (
            <span key={k} className={`iu-data-chip ${r?.error ? 'is-error' : ''}`} title={r ? `${r.vault} · ${r.label}${r.truncated ? ` · ${t('gekürzt')}` : ''}` : undefined}>
              <Database size={12} />
              {r ? t('Quelle: {source} · nur lesend', { source: r.label }) : t('Lädt Daten …')}
              {r && !r.error && <span className="faint">{t('{n} Einträge', { n: r.rows.length })}</span>}
            </span>
          );
        })}
        <button type="button" className="icon-btn small" title={t('Daten neu laden')} aria-label={t('Daten neu laden')} disabled={data.loading} onClick={data.reload}>
          <RefreshCw size={13} className={data.loading ? 'spin' : undefined} />
        </button>
      </div>
      {data.error && <Err msg={data.error} />}
      {names.map((k) => {
        const e = data.results?.[k]?.error;
        return e ? <Err key={k} msg={`${k}: ${e}`} /> : null;
      })}
      {hidden > 0 && (
        <span className="iu-data-note">
          <Lock size={12} /> {t('{n} geschützte Notizen ausgelassen', { n: hidden })}
        </span>
      )}
      {areas && (
        <span className="iu-data-note">
          <Lock size={12} /> {t('Geschützte Notizen werden nie gelesen')}
        </span>
      )}
    </div>
  );
}

/** Inputs and metrics in readable form (the chip of a sent view) and metric values for the model. */
function collect(nodes: UiNode[], vars: UiVars, values: Record<string, UiValue>, parts: string[]) {
  for (const n of nodes) {
    if ('children' in n) collect(n.children, vars, values, parts);
    else if (n.type === 'tabs') n.tabs.forEach((tab) => collect(tab.children, vars, values, parts));
    else if (n.type === 'metric') {
      const r = value(n.value, vars);
      if (!r.error) {
        const label = uiLabel(n.label, vars);
        if (label) values[label] = r.v;
        parts.push(`${label ? `${label}: ` : ''}${formatUiValue(r.v, n.format, n.digits, uiLabel(n.unit, vars) || undefined)}`);
      }
    } else if (learnSummary(n, vars) !== null) parts.push(learnSummary(n, vars)!);
    else if ('var' in n && n.var) {
      const v = vars[n.var];
      const shown =
        n.type === 'slider' ? formatUiValue(v, n.format, undefined, n.unit) : n.type === 'number' ? formatUiValue(v, undefined, undefined, n.unit) : n.type === 'checklist' ? `${Array.isArray(v) ? v.length : 0}/${n.items.length}` : uiText(v);
      const label = 'label' in n ? uiLabel(n.label, vars) : '';
      parts.push(`${label ? `${label}: ` : ''}${shown}`);
    }
  }
}

function Nodes({ nodes, ctx }: { nodes: UiNode[]; ctx: Ctx }) {
  return (
    <>
      {nodes.map((n, i) => (
        <Node key={i} node={n} ctx={ctx} />
      ))}
    </>
  );
}

function Node({ node, ctx }: { node: UiNode; ctx: Ctx }): ReactNode {
  if (node.visible !== undefined && node.visible !== true) {
    if (node.visible === false) return null;
    const r = value(node.visible, ctx.vars);
    if (r.error) return <Err msg={r.error} />;
    if (!uiTruthy(r.v)) return null;
  }
  switch (node.type) {
    case 'stack':
      return (
        <div className="iu-stack">
          <Nodes nodes={node.children} ctx={ctx} />
        </div>
      );
    case 'row':
      return (
        <div className="iu-flex">
          <Nodes nodes={node.children} ctx={ctx} />
        </div>
      );
    case 'grid':
      return (
        <div className="iu-grid" style={{ ['--iu-cols' as string]: node.columns ?? 2 }}>
          <Nodes nodes={node.children} ctx={ctx} />
        </div>
      );
    case 'card':
      return (
        <div className="iu-subcard">
          {node.title && <div className="iu-subcard-title">{uiLabel(node.title, ctx.vars)}</div>}
          <Nodes nodes={node.children} ctx={ctx} />
        </div>
      );
    case 'tabs':
      return <Tabs node={node} ctx={ctx} />;
    case 'carousel':
      return <UiCarousel node={node} vars={ctx.vars} render={(c) => <Node node={c} ctx={ctx} />} />;
    default:
      return <Leaf node={node} ctx={ctx} />;
  }
}

function Tabs({ node, ctx }: { node: Extract<UiNode, { type: 'tabs' }>; ctx: Ctx }) {
  const [tab, setTab] = useState(0);
  const current = node.tabs[Math.min(tab, node.tabs.length - 1)];
  return (
    <div className="iu-tabs">
      <div className="segmented" role="tablist">
        {node.tabs.map((x, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === tab} className={i === tab ? 'active' : ''} onClick={() => setTab(i)}>
            {uiLabel(x.label, ctx.vars)}
          </button>
        ))}
      </div>
      <div role="tabpanel">
        <Nodes nodes={current.children} ctx={ctx} />
      </div>
    </div>
  );
}

function Field({ label, id, children, out }: { label?: string; id?: string; children: ReactNode; out?: ReactNode }) {
  return (
    // The wrapper is a size container: in a narrow place (a row of three sliders, a phone) label and value go above
    // the control instead of squeezing it to nothing.
    <div className="iu-field-wrap">
      <div className={`iu-field ${out !== undefined ? 'has-out' : ''}`}>
        {label && (
          <label className="iu-label" htmlFor={id}>
            {label}
          </label>
        )}
        <div className="iu-control">{children}</div>
        {out !== undefined && <output className="iu-out">{out}</output>}
      </div>
    </div>
  );
}

function Leaf({ node, ctx }: { node: UiLeaf; ctx: Ctx }): ReactNode {
  const { vars, set } = ctx;
  const [id] = useState(nextId);
  switch (node.type) {
    case 'text':
      return <AiMarkdown text={uiLabel(node.text, vars)} />;
    case 'metric': {
      const r = value(node.value, vars);
      return (
        <div className="iu-metric">
          {node.label && <small>{uiLabel(node.label, vars)}</small>}
          <b>{r.error ? <Err msg={r.error} /> : formatUiValue(r.v, node.format, node.digits, uiLabel(node.unit, vars) || undefined)}</b>
          {node.hint && <span className="iu-hint">{uiLabel(node.hint, vars)}</span>}
        </div>
      );
    }
    case 'badge':
      return <span className={`iu-badge tone-${node.tone ?? 'info'}`}>{uiLabel(node.text, vars)}</span>;
    case 'callout':
      return (
        <div className={`iu-callout tone-${node.tone ?? 'info'}`}>
          {node.title && <b>{uiLabel(node.title, vars)}</b>}
          <AiMarkdown text={uiLabel(node.text, vars)} />
        </div>
      );
    case 'divider':
      return <hr className="iu-divider" />;
    case 'slider': {
      const v = uiNum(vars[node.var] ?? node.min);
      return (
        <Field label={uiLabel(node.label, vars)} id={id} out={formatUiValue(v, node.format, undefined, uiLabel(node.unit, vars) || undefined)}>
          <input id={id} type="range" min={node.min} max={node.max} step={node.step ?? (node.max - node.min > 20 ? 1 : (node.max - node.min) / 100)} value={Number.isFinite(v) ? v : node.min} disabled={ctx.readOnly} onChange={(e) => set({ [node.var]: Number(e.target.value) })} />
        </Field>
      );
    }
    case 'number': {
      const v = vars[node.var];
      return (
        <Field label={uiLabel(node.label, vars)} id={id}>
          <span className="iu-number">
            <input
              id={id}
              className="input"
              type="number"
              inputMode="decimal"
              min={node.min}
              max={node.max}
              step={node.step ?? 'any'}
              value={typeof v === 'number' && Number.isFinite(v) ? v : ''}
              disabled={ctx.readOnly}
              onChange={(e) => set({ [node.var]: e.target.value === '' ? null : Number(e.target.value) })}
            />
            {node.unit && <span className="faint">{uiLabel(node.unit, vars)}</span>}
          </span>
        </Field>
      );
    }
    case 'input': {
      const v = uiText(vars[node.var] ?? '');
      const placeholder = node.placeholder && uiLabel(node.placeholder, vars);
      return (
        <Field label={uiLabel(node.label, vars)} id={id}>
          {node.multiline ? (
            <textarea id={id} className="input" rows={3} value={v} placeholder={placeholder} disabled={ctx.readOnly} maxLength={5000} onChange={(e) => set({ [node.var]: e.target.value })} />
          ) : (
            <input id={id} className="input" value={v} placeholder={placeholder} disabled={ctx.readOnly} maxLength={1000} onChange={(e) => set({ [node.var]: e.target.value })} />
          )}
        </Field>
      );
    }
    case 'select': {
      const opts = node.options.map((o) => (typeof o === 'object' ? { value: o.value, label: o.label } : { value: o, label: String(o) }));
      const v = vars[node.var];
      const label = uiLabel(node.label, vars);
      if (node.style === 'buttons' || (node.style === undefined && opts.length <= 4 && opts.every((o) => o.label.length <= 24)))
        return (
          <Field label={label}>
            <div className="iu-opts" role="radiogroup" aria-label={label}>
              {opts.map((o) => (
                <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === v} className={`iu-opt ${o.value === v ? 'is-on' : ''}`} disabled={ctx.readOnly} onClick={() => set({ [node.var]: o.value })}>
                  {o.label}
                </button>
              ))}
            </div>
          </Field>
        );
      return (
        <Field label={label} id={id}>
          <select id={id} className="input" value={String(v ?? '')} disabled={ctx.readOnly} onChange={(e) => set({ [node.var]: opts.find((o) => String(o.value) === e.target.value)?.value ?? e.target.value })}>
            {v === undefined || v === null ? <option value="">{t('Bitte wählen')}</option> : null}
            {opts.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      );
    }
    case 'toggle':
      return (
        <div className="iu-toggle">
          <span>{uiLabel(node.label, vars)}</span>
          <Toggle label={uiLabel(node.label, vars)} checked={uiTruthy(vars[node.var] ?? false)} disabled={ctx.readOnly} onChange={(b) => set({ [node.var]: b })} />
        </div>
      );
    case 'date':
      return (
        <Field label={uiLabel(node.label, vars)} id={id}>
          <input id={id} className="input" type="date" value={uiText(vars[node.var] ?? '')} disabled={ctx.readOnly} onChange={(e) => set({ [node.var]: e.target.value })} />
        </Field>
      );
    case 'rating': {
      const v = uiNum(vars[node.var] ?? 0);
      const max = node.max ?? 5;
      return (
        <Field label={uiLabel(node.label, vars)}>
          <div className="iu-rating" role="radiogroup" aria-label={uiLabel(node.label, vars)}>
            {Array.from({ length: max }, (_, i) => (
              <button key={i} type="button" role="radio" aria-checked={v === i + 1} aria-label={String(i + 1)} className={i < v ? 'is-on' : ''} disabled={ctx.readOnly} onClick={() => set({ [node.var]: v === i + 1 ? 0 : i + 1 })}>
                <Star size={18} />
              </button>
            ))}
          </div>
        </Field>
      );
    }
    case 'checklist': {
      const raw = vars[node.var];
      const on = new Set(Array.isArray(raw) ? raw.map(uiNum) : []);
      return (
        <Field label={uiLabel(node.label, vars)}>
          <ul className="iu-checklist">
            {node.items.map((item, i) => (
              <li key={i}>
                <label>
                  <input
                    type="checkbox"
                    checked={on.has(i)}
                    disabled={ctx.readOnly}
                    onChange={(e) => {
                      const next = new Set(on);
                      if (e.target.checked) next.add(i);
                      else next.delete(i);
                      set({ [node.var]: [...next].sort((a, b) => a - b) });
                    }}
                  />
                  <span>{item}</span>
                </label>
              </li>
            ))}
          </ul>
        </Field>
      );
    }
    case 'chart': {
      const x = node.x === undefined ? undefined : listOf(node.x, vars);
      const series = node.series.map((s) => ({ label: s.label ? uiLabel(s.label, vars) : undefined, ...listOf(s.values, vars) }));
      const err = x?.error ?? series.find((s) => s.error)?.error;
      return (
        <div className="iu-chart-wrap">
          {node.title && <div className="iu-subcard-title">{uiLabel(node.title, vars)}</div>}
          {err ? <Err msg={err} /> : <UiChart kind={node.kind} x={x?.list} series={series.map((s) => ({ label: s.label, values: s.list }))} format={node.format} unit={node.unit && uiLabel(node.unit, vars)} height={node.height} title={node.title && uiLabel(node.title, vars)} />}
        </div>
      );
    }
    case 'table':
      return <Table node={node} vars={vars} />;
    case 'progress': {
      const r = value(node.value, vars);
      const m = node.max === undefined ? { v: 100 as UiValue } : value(node.max, vars);
      const part = Math.max(0, Math.min(1, uiNum(r.v) / (uiNum(m.v) || 1)));
      const label = uiLabel(node.label, vars);
      return (
        <div className="iu-progress">
          <div className="iu-progress-head">
            <span>{label}</span>
            <span>{r.error || m.error ? <Err msg={(r.error ?? m.error)!} /> : node.format ? formatUiValue(r.v, node.format) : `${Math.round(part * 100)} %`}</span>
          </div>
          <div className="iu-progress-bar" role="progressbar" aria-valuenow={Math.round(part * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
            <div style={{ width: `${part * 100}%` }} />
          </div>
        </div>
      );
    }
    case 'map': {
      const list = typeof node.markers === 'string' ? listOf(node.markers, vars) : { list: node.markers as unknown as UiValue[] };
      if (list.error) return <Err msg={list.error} />;
      const markers = list.list.flatMap((m) => {
        if (!m || typeof m !== 'object' || Array.isArray(m)) return [];
        const o = m as Record<string, UiValue>;
        const lat = uiNum(o.lat);
        const lng = uiNum(o.lng ?? o.lon);
        return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? [{ lat, lng, label: o.label == null ? '' : uiText(o.label) }] : [];
      });
      return (
        <>
          <Suspense fallback={<div className="iu-map" style={{ height: node.height ?? 260 }} />}>
            <UiMap markers={markers.slice(0, 200)} zoom={node.zoom} height={node.height ?? 260} route={node.route} profile={node.profile} />
          </Suspense>
          <MapText markers={markers} route={!!node.route} />
        </>
      );
    }
    case 'image':
      return <UiImage node={node} vars={vars} />;
    case 'quiz':
      return <UiQuiz node={node} ctx={ctx} />;
    case 'flashcard':
      return <UiFlashcards node={node} ctx={ctx} />;
    case 'exercise':
      return <UiExercise node={node} ctx={ctx} />;
    case 'timer':
      return <UiTimer node={node} ctx={ctx} />;
    case 'list':
      return <UiList node={node} ctx={ctx} />;
    case 'mermaid':
      return <AiMarkdown text={`\`\`\`mermaid\n${node.code.replace(/`{3,}/g, '')}\n\`\`\``} />;
    case 'button':
      return (
        <button
          type="button"
          className={`btn small ${node.primary || node.action === 'send' ? 'primary' : ''}`}
          disabled={ctx.readOnly && node.action === 'send'}
          onClick={() => {
            if (node.action === 'send') ctx.send(node.message);
            else if (node.action === 'reset') ctx.reset();
            else if (node.action === 'set' && node.set) {
              const patch: Record<string, UiValue> = {};
              for (const [k, f] of Object.entries(node.set)) {
                const r = value(f, vars);
                if (r.error) return toast(r.error, 'error');
                patch[k] = r.v;
              }
              set(patch);
            } else if (node.action === 'copy')
              void copyText(uiLabel(node.text, vars)).then((ok) => ok && toast(t('Kopiert'), 'success'));
          }}
        >
          {node.action === 'send' ? `${uiLabel(node.label, vars)} ↗` : uiLabel(node.label, vars)}
        </button>
      );
  }
}

function Table({ node, vars }: { node: Extract<UiLeaf, { type: 'table' }>; vars: UiVars }) {
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const cols = uiTableColumns(node.columns);
  const src = typeof node.rows === 'string' ? listOf(node.rows, vars) : { list: node.rows as unknown as UiValue[] };
  if (src.error) return <Err msg={src.error} />;
  const rows = uiTableRows(src.list, cols, vars);
  if (sort) rows.sort((a, b) => sort.dir * (typeof a[sort.col] === 'string' && typeof b[sort.col] === 'string' ? String(a[sort.col]).localeCompare(String(b[sort.col])) : uiNum(a[sort.col]) - uiNum(b[sort.col])));
  const sortable = node.sortable !== false;
  return (
    <div className="iu-table-wrap">
      <table className="iu-table">
        <thead>
          <tr>
            {cols.map((c, i) => (
              <th key={i} aria-sort={sort?.col === i ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                {sortable ? (
                  <button type="button" onClick={() => setSort(sort?.col === i ? (sort.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 })}>
                    {c.label}
                    {sort?.col === i ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((v, i) => (
                <td key={i} className={typeof v === 'number' ? 'is-num' : ''}>
                  {formatUiValue(v, cols[i].format)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
