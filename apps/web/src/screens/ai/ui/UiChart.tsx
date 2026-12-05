import { useEffect, useMemo, useRef, useState } from 'react';
import { formatUiValue, uiChartText, uiMapText, uiNum, uiText, type UiChartText, type UiValue, type UI_FORMATS } from '@vault/shared';

/**
 * Charts of interactive views (2.20): line, area, bar, scatter and pie as plain SVG – no chart library. Sizes adapt to
 * the width of the card (viewBox); values show on hover or touch.
 */

export interface ChartSeries {
  label?: string;
  values: UiValue[];
}

type Format = (typeof UI_FORMATS)[number] | undefined;

const COLORS = 8;
/** Width the chart is drawn at when its box is not measured yet. */
const DEFAULT_W = 600;

/** "Nice" steps for an axis (1, 2, 2.5, 5 × 10^n). */
function ticks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0];
  if (min === max) {
    if (min === 0) return [0, 1];
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * mag).find((s) => s >= raw) ?? raw;
  // From the step at or below the smallest value to the one at or above the largest (the top bar stays inside).
  const from = Math.floor(min / step + 1e-9);
  const to = Math.ceil(max / step - 1e-9);
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(Math.round(i * step * 1e10) / 1e10);
  return out;
}

/** Short axis numbers: 12.000 → 12k, 1.500.000 → 1,5 Mio. */
function short(v: number, format: Format): string {
  const a = Math.abs(v);
  if (format === 'percent') return formatUiValue(v, 'percent', a < 10 ? 1 : 0);
  if (format === 'ratio') return formatUiValue(v, 'ratio', a < 0.1 ? 1 : 0);
  if (a >= 1e6) return `${formatUiValue(v / 1e6, 'number', 1)} Mio.`;
  if (a >= 1e4) return `${formatUiValue(v / 1e3, 'number', 0)}k`;
  return formatUiValue(v, format === 'currency' || format === 'eur' ? 'number' : format, a < 10 && a !== Math.round(a) ? 1 : 0);
}

/** A value of the x axis as text: numbers in the user's format ("5,1"), small whole numbers like years as they are. */
export function xText(v: UiValue): string {
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 10000 ? String(v) : formatUiValue(v, 'number');
  return uiText(v);
}

/** Whether series `si` lies (mostly) on top of an earlier one – it is drawn dashed so both stay visible. */
export function overlaps(ys: number[][], si: number, tolerance: number): boolean {
  const own = ys[si];
  const pts = own.filter(Number.isFinite).length;
  if (!pts) return false;
  for (let o = 0; o < si; o++) {
    let same = 0;
    own.forEach((y, i) => Number.isFinite(y) && Math.abs(y - ys[o][i]) <= tolerance && same++);
    if (same / pts >= 0.6) return true;
  }
  return false;
}

export function UiChart({
  kind,
  x,
  series,
  format,
  unit,
  height = 220,
  title,
}: {
  kind: 'line' | 'bar' | 'area' | 'pie' | 'scatter';
  x?: UiValue[];
  series: ChartSeries[];
  format?: Format;
  unit?: string;
  height?: number;
  title?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  // Drawn at the real width of its box, so axis labels keep their size on phones.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(DEFAULT_W);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(260, Math.round(el.clientWidth) || DEFAULT_W)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const n = Math.max(0, ...series.map((s) => s.values.length));
  const labels = useMemo(() => Array.from({ length: n }, (_, i) => (x && x[i] !== undefined ? xText(x[i]) : String(i + 1))), [x, n]);
  const fmt = (v: UiValue) => formatUiValue(v, format, undefined, unit);
  // Text alternative for screen readers (2.20): summary and, with few points, the values as a table.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const text = useMemo(() => uiChartText(kind, x, series, fmt, title), [kind, x, series, format, unit, title]);
  if (!n) return <div className="iu-empty">{'–'}</div>;
  if (kind === 'pie') return <Pie labels={labels} values={series[0].values.map(uiNum)} fmt={fmt} text={text} />;

  const H = height;
  const padL = 52;
  const padR = 12;
  const padT = 10;
  const padB = 26;
  const all = series.flatMap((s) => s.values.map(uiNum)).filter(Number.isFinite);
  const lo = Math.min(0, ...all);
  const hi = Math.max(0, ...all);
  const ys = ticks(lo, hi);
  const y0 = ys[0];
  const y1 = ys[ys.length - 1] || 1;
  // Numbers on the x axis (scatter, and line/area with numbers only): a real scale, points spaced in proportion.
  const xsAll = x && x.length >= n ? x.slice(0, n).map((v) => (typeof v === 'number' || (kind === 'scatter' && typeof v === 'string') ? uiNum(v) : NaN)) : [];
  const xNum = kind !== 'bar' && xsAll.length > 0 && xsAll.every(Number.isFinite) && (kind === 'scatter' || new Set(xsAll).size > 1);
  const xs = xNum ? xsAll : [];
  const xMin = xNum ? Math.min(...xs) : 0;
  const xMax = xNum ? Math.max(...xs) : n - 1;
  const xTicks = xNum ? ticks(xMin, xMax, Math.max(2, Math.min(8, Math.floor(W / 90)))).filter((v) => v >= xMin - 1e-9 && v <= xMax + 1e-9) : [];
  // Lines run from left to right even when the x values come unsorted.
  const order = xNum ? [...Array(n).keys()].sort((a, b) => xs[a] - xs[b]) : [...Array(n).keys()];
  const band = (W - padL - padR) / n;
  const xScale = (v: number) => padL + ((v - xMin) / (xMax - xMin || 1)) * (W - padL - padR);
  const px = (i: number) => (kind === 'bar' ? padL + band * (i + 0.5) : xNum ? xScale(xs[i]) : padL + (n === 1 ? (W - padL - padR) / 2 : (i / (n - 1)) * (W - padL - padR)));
  const py = (v: number) => padT + (1 - (v - y0) / (y1 - y0 || 1)) * (H - padT - padB);
  // At most ~8 labels on the x axis.
  const every = Math.max(1, Math.ceil(n / Math.max(3, Math.floor(W / 70))));
  const pick = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(px(i) - sx) < Math.abs(px(best) - sx)) best = i;
    setHover(best);
  };
  // A series on top of an earlier one (e.g. two equal plans) is drawn dashed / hollow, so both stay visible.
  const screenYs = kind === 'bar' ? [] : series.map((s) => Array.from({ length: n }, (_, i) => (s.values[i] === undefined ? NaN : py(uiNum(s.values[i])))));
  const dup = series.map((_, si) => si > 0 && kind !== 'bar' && overlaps(screenYs, si, 2));
  const groupW = Math.min(band * 0.8, 48 * series.length);
  const barW = groupW / series.length;
  return (
    <div className="iu-chart-box" ref={box}>
      <ChartText text={text} />
      <svg className="iu-chart" viewBox={`0 0 ${W} ${H}`} aria-hidden="true" onPointerMove={pick} onPointerLeave={() => setHover(null)} onPointerDown={pick}>
        {ys.map((v) => (
          <g key={v}>
            <line className="iu-gridline" x1={padL} x2={W - padR} y1={py(v)} y2={py(v)} />
            <text className="iu-axis" x={padL - 6} y={py(v) + 3.5} textAnchor="end">
              {short(v, format)}
            </text>
          </g>
        ))}
        {xNum &&
          xTicks.map((v) => (
            <text key={v} className="iu-axis" x={xScale(v)} y={H - 8} textAnchor="middle">
              {Math.abs(v) >= 1e4 ? short(v, undefined) : xText(v)}
            </text>
          ))}
        {!xNum &&
          labels.map((l, i) =>
            i % every === 0 ? (
              <text key={i} className="iu-axis" x={px(i)} y={H - 8} textAnchor="middle">
                {l.length > 10 ? `${l.slice(0, 9)}…` : l}
              </text>
            ) : null,
          )}
        {series.map((s, si) => {
          const pts = order
            .filter((i) => i < s.values.length)
            .map((i) => [px(i), py(uiNum(s.values[i]))] as const)
            .filter(([, y]) => Number.isFinite(y));
          const c = `iu-c${(si % COLORS) + 1}${dup[si] ? ' is-dup' : ''}`;
          if (kind === 'bar')
            return (
              <g key={si} className={c}>
                {s.values.map((v, i) => {
                  const val = uiNum(v);
                  if (!Number.isFinite(val)) return null;
                  const top = py(Math.max(0, val));
                  return <rect key={i} className="iu-bar" x={px(i) - groupW / 2 + si * barW} y={top} width={Math.max(1, barW - 2)} height={Math.max(0, py(Math.min(0, val)) - top)} rx={2} />;
                })}
              </g>
            );
          if (kind === 'scatter')
            return (
              <g key={si} className={c}>
                {pts.map(([cx, cy], i) => (
                  <circle key={i} className="iu-dot" cx={cx} cy={cy} r={4} />
                ))}
              </g>
            );
          const line = pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ');
          return (
            <g key={si} className={c}>
              {kind === 'area' && pts.length > 1 && <polygon className="iu-area" points={`${pts[0][0]},${py(Math.max(y0, 0))} ${line} ${pts[pts.length - 1][0]},${py(Math.max(y0, 0))}`} />}
              <polyline className="iu-line" points={line} />
              {pts.length <= 24 && pts.map(([cx, cy], i) => <circle key={i} className="iu-point" cx={cx} cy={cy} r={2.5} />)}
            </g>
          );
        })}
        {hover !== null && <line className="iu-cursor" x1={px(hover)} x2={px(hover)} y1={padT} y2={H - padB} />}
      </svg>
      {(series.length > 1 || series[0].label) && (
        <div className="iu-legend">
          {series.map((s, si) => (
            <span key={si}>
              <i className={`iu-c${(si % COLORS) + 1}${dup[si] ? ' is-dup' : ''}`} />
              {s.label ?? `${si + 1}`}
            </span>
          ))}
        </div>
      )}
      <div className="iu-tip" aria-live="polite">
        {hover !== null && (
          <>
            <b>{labels[hover]}</b>
            {series.map((s, si) => (
              <span key={si}>
                <i className={`iu-c${(si % COLORS) + 1}`} />
                {s.label ? `${s.label}: ` : ''}
                {fmt(s.values[hover] ?? null)}
              </span>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

/** The chart as text, visually hidden (the SVG itself is hidden from screen readers). */
export function ChartText({ text }: { text: UiChartText }) {
  return (
    <div className="sr-only iu-chart-text">
      <p>{text.summary}</p>
      {text.table && (
        <table>
          <thead>
            <tr>
              {text.table.head.map((c, i) => (
                <th key={i} scope="col">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {text.table.rows.map((r, i) => (
              <tr key={i}>
                {r.map((c, j) =>
                  j === 0 ? (
                    <th key={j} scope="row">
                      {c}
                    </th>
                  ) : (
                    <td key={j}>{c}</td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** A map as text for screen readers (2.20): what it shows and its places, visually hidden. */
export function MapText({ markers, route }: { markers: { lat: number; lng: number; label?: string }[]; route: boolean }) {
  const text = useMemo(() => uiMapText(markers, route), [markers, route]);
  const List = route ? 'ol' : 'ul';
  return (
    <div className="sr-only iu-map-text">
      <p>{text.summary}</p>
      {text.items.length > 0 && (
        <List>
          {text.items.map((x, i) => (
            <li key={i}>{route ? x.replace(/^\d+\. /, '') : x}</li>
          ))}
        </List>
      )}
    </div>
  );
}

function Pie({ labels, values, fmt, text }: { labels: string[]; values: number[]; fmt: (v: UiValue) => string; text: UiChartText }) {
  const [hover, setHover] = useState<number | null>(null);
  const total = values.reduce((s, v) => s + (Number.isFinite(v) && v > 0 ? v : 0), 0);
  let a = -Math.PI / 2;
  const R = 70;
  const r = 42;
  const arcs = values.map((v, i) => {
    const part = total && Number.isFinite(v) && v > 0 ? v / total : 0;
    const from = a;
    a += part * Math.PI * 2;
    const to = a;
    const large = to - from > Math.PI ? 1 : 0;
    const p = (ang: number, rad: number) => `${(80 + Math.cos(ang) * rad).toFixed(2)},${(80 + Math.sin(ang) * rad).toFixed(2)}`;
    const d =
      part >= 0.9999
        ? `M ${p(0, R)} A ${R} ${R} 0 1 1 ${p(Math.PI, R)} A ${R} ${R} 0 1 1 ${p(0, R)} M ${p(0, r)} A ${r} ${r} 0 1 0 ${p(Math.PI, r)} A ${r} ${r} 0 1 0 ${p(0, r)} Z`
        : `M ${p(from, R)} A ${R} ${R} 0 ${large} 1 ${p(to, R)} L ${p(to, r)} A ${r} ${r} 0 ${large} 0 ${p(from, r)} Z`;
    return { d, part, i };
  });
  return (
    <div className="iu-pie">
      <ChartText text={text} />
      <svg viewBox="0 0 160 160" aria-hidden="true">
        {arcs.map((x) =>
          x.part > 0 ? (
            <path key={x.i} d={x.d} className={`iu-slice iu-c${(x.i % COLORS) + 1} ${hover === x.i ? 'is-hover' : ''}`} onPointerEnter={() => setHover(x.i)} onPointerLeave={() => setHover(null)} />
          ) : null,
        )}
        <text x="80" y="84" textAnchor="middle" className="iu-pie-center">
          {hover !== null ? `${Math.round(arcs[hover].part * 100)} %` : fmt(total)}
        </text>
      </svg>
      <ul className="iu-pie-legend">
        {labels.map((l, i) => (
          <li key={i} className={hover === i ? 'is-hover' : ''} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
            <i className={`iu-c${(i % COLORS) + 1}`} />
            <span>{l}</span>
            <b>{fmt(values[i])}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}
