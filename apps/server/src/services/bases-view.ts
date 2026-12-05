import { DateValue, ErrorValue, ListValue, NullValue, PrimitiveValue, Value, parseBase, parsePropertyId, runView, type BaseFile } from '@vault/bases';
import { jsonValue, noteTitle, UI_DATA_LIMITS, type PropertyType, type UiDataRow, type UiValue } from '@vault/shared';

/**
 * Evaluation of one base view for `/ai/ui-data` and `vault.ai.ask` (2.24, Q1-01/Q1-02): a pure function on plain
 * data, so it can run in a worker thread (`bases-worker.ts`, see `bases-runner.ts`) – a formula never blocks or
 * crashes the server process.
 */
export interface BaseViewJob {
  /** Text of the .base file and its path (`this`). */
  text: string;
  path: string;
  view?: string;
  props?: string[];
  limit: number;
  visible: BaseFile[];
  /** Protected notes: file facts only, they are only counted. */
  locked: BaseFile[];
  types: Record<string, PropertyType>;
}

export type BaseViewOutput = { ok: true; rows: UiDataRow[]; label: string; truncated?: boolean; hidden?: number } | { ok: false; error: string };

/** A bases value as plain JSON for formulas, tables and charts. */
export function plainValue(v: unknown, depth = 0): UiValue {
  if (!(v instanceof Value)) return jsonValue(v);
  if (v instanceof NullValue || v instanceof ErrorValue) return null;
  if (v instanceof PrimitiveValue) return v.data as UiValue;
  if (v instanceof DateValue) {
    const d = v.date;
    const pad = (n: number) => String(n).padStart(2, '0');
    const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return v.time ? `${day}T${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
  }
  if (v instanceof ListValue) return depth > 3 ? v.toString() : v.data.slice(0, 200).map((x) => plainValue(x, depth + 1));
  return v.toString();
}

/** Short key of a property id for the row ("note.status" → "status", "formula.rest" → "rest"). */
function keyOf(id: string, used: Set<string>): string {
  const { name } = parsePropertyId(id);
  const k = used.has(name) || name === 'name' || name === 'path' ? id : name;
  used.add(k);
  return k;
}

export function evaluateBaseView(job: BaseViewJob): BaseViewOutput {
  const { config, error } = parseBase(job.text);
  if (error) return { ok: false, error };
  let index = 0;
  if (job.view) {
    index = config.views.findIndex((v) => v.name === job.view);
    if (index < 0) index = config.views.findIndex((v) => v.name.toLowerCase() === job.view!.toLowerCase());
    if (index < 0) return { ok: false, error: `Ansicht „${job.view}“ gibt es nicht (vorhanden: ${config.views.map((v) => v.name).join(', ')})` };
  }
  const { limit, types, path } = job;
  const result = runView(config, index, job.visible, { types, thisPath: path });
  const ids = job.props?.length
    ? job.props.map((p) => (p.includes('.') ? p : Object.hasOwn(config.formulas, p) ? `formula.${p}` : `note.${p}`))
    : result.properties.length
      ? result.properties
      : ['file.name'];
  const used = new Set<string>();
  const cols = ids.slice(0, UI_DATA_LIMITS.props).map((id) => ({ id, key: keyOf(id, used) }));
  const rows = result.rows.slice(0, limit).map((r): UiDataRow => {
    const row: UiDataRow = { name: noteTitle(r.file.path), path: r.file.path };
    for (const c of cols) {
      if (c.id === 'file.name' || c.id === 'file.path') continue;
      let v: Value | null = null;
      try {
        v = r.getValue(c.id);
      } catch {
        v = null;
      }
      row[c.key] = plainValue(v);
    }
    return row;
  });
  let hidden = 0;
  if (job.locked.length) {
    try {
      hidden = runView(config, index, job.locked, { types, thisPath: path }).total;
    } catch {
      hidden = 0;
    }
  }
  const view = config.views[result.index]?.name;
  return {
    ok: true,
    rows,
    label: `${path.split('/').pop()}${view ? ` · ${view}` : ''}`,
    ...(result.rows.length > limit ? { truncated: true } : {}),
    ...(hidden ? { hidden } : {}),
  };
}
