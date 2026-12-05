import { formatUiValue, uiNum, uiText, type UiValue } from './ai-ui-expr.js';
import { t } from './i18n.js';

/**
 * Text alternatives of charts and maps of interactive views (2.20): a short summary and, for charts with few points,
 * the values as a table. Shown visually hidden (`sr-only`) for screen readers, in the app and in the HTML export.
 */

/** Rows of the table at most; more points: the summary alone. */
export const UI_CHART_TABLE_ROWS = 40;
/** Places of a map listed at most. */
export const UI_MAP_TEXT_PLACES = 100;

export type UiChartKind = 'line' | 'bar' | 'area' | 'pie' | 'scatter';

export interface UiChartText {
  summary: string;
  table: { head: string[]; rows: string[][] } | null;
}

function kindName(kind: UiChartKind): string {
  switch (kind) {
    case 'line':
      return t('Liniendiagramm');
    case 'bar':
      return t('Balkendiagramm');
    case 'area':
      return t('Flächendiagramm');
    case 'pie':
      return t('Kreisdiagramm');
    default:
      return t('Punktdiagramm');
  }
}

/** A value of the x axis as text (years without thousands separator). */
function xLabel(v: UiValue | undefined, i: number): string {
  if (v === undefined) return String(i + 1);
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 10000 ? String(v) : formatUiValue(v, 'number');
  return uiText(v);
}

/** The text alternative of a chart; `fmt` formats a value like the chart does (format and unit). */
export function uiChartText(
  kind: UiChartKind,
  x: UiValue[] | undefined,
  series: { label?: string; values: UiValue[] }[],
  fmt: (v: UiValue) => string = (v) => formatUiValue(v),
  title?: string,
): UiChartText {
  const n = Math.max(0, ...series.map((s) => s.values.length));
  const labels = Array.from({ length: n }, (_, i) => xLabel(x?.[i], i));
  const head = [title?.trim() ? `${kindName(kind)} „${title.trim()}“` : kindName(kind)];
  if (!n) return { summary: `${head[0]}: ${t('keine Werte')}`, table: null };
  if (kind === 'pie') {
    const values = (series[0]?.values ?? []).map(uiNum);
    const total = values.reduce((s, v) => s + (Number.isFinite(v) && v > 0 ? v : 0), 0);
    const share = (v: number) => (total && Number.isFinite(v) && v > 0 ? `${Math.round((v / total) * 100)} %` : '0 %');
    const parts = labels.slice(0, UI_CHART_TABLE_ROWS).map((l, i) => `${l} ${share(values[i])}`);
    return {
      summary: `${head[0]}, ${t('{n} Anteile, Summe {total}', { n, total: fmt(total) })}: ${parts.join(', ')}${n > UI_CHART_TABLE_ROWS ? ' …' : ''}`,
      table: n <= UI_CHART_TABLE_ROWS ? { head: [t('Eintrag'), t('Wert'), t('Anteil')], rows: labels.map((l, i) => [l, fmt(series[0]?.values[i] ?? null), share(values[i])]) } : null,
    };
  }
  const lines = series.map((s, si) => {
    const name = s.label?.trim() || t('Reihe {n}', { n: si + 1 });
    // null is no value here (not 0).
    const nums = s.values.map((v) => (v === null || v === '' ? NaN : uiNum(v)));
    let lo = -1;
    let hi = -1;
    let last = -1;
    nums.forEach((v, i) => {
      if (!Number.isFinite(v)) return;
      if (lo < 0 || v < nums[lo]) lo = i;
      if (hi < 0 || v > nums[hi]) hi = i;
      last = i;
    });
    if (last < 0) return `${name}: ${t('keine Werte')}`;
    return `${name}: ${t('Minimum {min} bei {at}', { min: fmt(s.values[lo]), at: labels[lo] })}, ${t('Maximum {max} bei {at}', { max: fmt(s.values[hi]), at: labels[hi] })}, ${t('letzter Wert {v} bei {at}', { v: fmt(s.values[last]), at: labels[last] })}`;
  });
  const summary = `${head[0]}, ${series.length === 1 ? t('{n} Werte', { n }) : t('{count} Reihen mit je bis zu {n} Werten', { count: series.length, n })}. ${lines.join('. ')}.`;
  const table =
    n <= UI_CHART_TABLE_ROWS
      ? {
          head: [t('Eintrag'), ...series.map((s, si) => s.label?.trim() || t('Reihe {n}', { n: si + 1 }))],
          rows: labels.map((l, i) => [l, ...series.map((s) => (s.values[i] === undefined ? '–' : fmt(s.values[i])))]),
        }
      : null;
  return { summary, table };
}

/** The text alternative of a map: what it shows and the places (a route: numbered stops in order). */
export function uiMapText(markers: { lat: number; lng: number; label?: string }[], route = false): { summary: string; items: string[] } {
  const summary = route ? t('Karte mit einer Route über {n} Stopps', { n: markers.length }) : t('Karte mit {n} Orten', { n: markers.length });
  const items = markers.slice(0, UI_MAP_TEXT_PLACES).map((m, i) => {
    const where = `${m.lat.toFixed(4)}, ${m.lng.toFixed(4)}`;
    const name = m.label?.trim();
    return `${route ? `${i + 1}. ` : ''}${name ? `${name} (${where})` : where}`;
  });
  if (markers.length > UI_MAP_TEXT_PLACES) items.push(t('… und {n} weitere', { n: markers.length - UI_MAP_TEXT_PLACES }));
  return { summary, items };
}
