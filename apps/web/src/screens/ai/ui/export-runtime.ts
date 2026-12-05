// The modules themselves, not the package index: the export carries only what it needs (no other schemas).
import { formatUiValue, isFormula, parseUiSpec, uiEval, uiLabel, uiNum, uiScope, uiTableColumns, uiTableRows, uiText, uiTruthy, UiExprError, type UiLeaf, type UiNode, type UiSpec, type UiValue, type UiVars } from '../../../../../../packages/shared/src/ai-ui';
import {
  uiCardsDeck,
  uiCardsMark,
  uiCardsRestart,
  uiCardsState,
  uiClock,
  uiImageSource,
  uiListAdd,
  uiListBlank,
  uiListItems,
  uiListMove,
  uiListRemove,
  uiListSet,
  uiCloze,
  uiQuizAccepted,
  uiQuizAnswered,
  uiQuizCheck,
  uiQuizKey,
  uiQuizKind,
  uiQuizMatchChoices,
  uiQuizOptions,
  uiQuizOrderStart,
  uiQuizPick,
  uiQuizRetry,
  uiQuizScore,
  uiQuizSet,
  uiQuizSlots,
  uiQuizState,
  uiQuizTextRight,
  uiShuffled,
  uiTimerElapsed,
  uiTimerLength,
  uiTimerPause,
  uiTimerReset,
  uiTimerStart,
  uiTimerState,
  uiTimerTick,
  type UiListItem,
} from '../../../../../../packages/shared/src/ai-ui-learn';
import { registerEnglish, setLanguage, t } from '../../../../../../packages/shared/src/i18n';
import { EN } from '../../../../../../packages/shared/src/i18n-en';
import { uiChartText, type UiChartText } from '../../../../../../packages/shared/src/ai-ui-a11y';

/**
 * The runtime of an exported view (2.20 extra 6, "Als HTML exportieren"): renders a ```vault-ui spec with plain DOM in
 * a standalone HTML file – no React, no server, no network. Built by Vite as its own self-contained chunk and inlined
 * into the export. Model text only ever becomes text nodes (never innerHTML); formulas go through the same evaluator
 * as in the app. Starts by itself when the page has the payload (`<script type="application/json" id="vault-export">`).
 */

export interface ExportPayload {
  kind: 'ui';
  source: string;
  /** Kept values of the inputs. */
  state?: Record<string, unknown>;
  /** Snapshot of vault values (2.20 "Daten aus dem Vault"), usable in formulas. */
  data?: Record<string, unknown>;
  lang?: 'de' | 'en';
}

/* ---------------- minimal Markdown (pure, tested) ---------------- */

export type MdInline = { t: 'text' | 'b' | 'i' | 'code'; v: string };
export type MdBlock = { t: 'p' | 'h'; v: MdInline[] } | { t: 'ul' | 'ol'; items: MdInline[][] } | { t: 'code'; v: string };

/** Bold, italic and code spans; everything else stays text (links show their label). */
export function mdInline(text: string): MdInline[] {
  const out: MdInline[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|(?<![\w])_([^_\s][^_]*)_(?![\w])|\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ t: 'text', v: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: 'code', v: m[1] });
    else if (m[2] !== undefined || m[3] !== undefined) out.push({ t: 'b', v: m[2] ?? m[3] });
    else if (m[4] !== undefined || m[5] !== undefined) out.push({ t: 'i', v: m[4] ?? m[5] });
    else out.push({ t: 'text', v: m[6] });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) });
  return out;
}

/** Paragraphs, headings, lists and code blocks. */
export function mdBlocks(text: string): MdBlock[] {
  const out: MdBlock[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ t: 'p', v: mdInline(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*(```|~~~)/.test(lines[i]); i++) code.push(lines[i]);
      out.push({ t: 'code', v: code.join('\n') });
      continue;
    }
    const list = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (list) {
      flush();
      const kind = list[1] ? 'ul' : 'ol';
      const prev = out[out.length - 1];
      const item = mdInline(list[3]);
      if (prev && prev.t === kind && /^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i - 1] ?? '')) prev.items.push(item);
      else out.push({ t: kind, items: [item] });
      continue;
    }
    const head = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (head) {
      flush();
      out.push({ t: 'h', v: mdInline(head[1]) });
    } else if (!line.trim()) flush();
    else para.push(line.trim());
  }
  flush();
  return out;
}

/* ---------------- charts (pure description, tested) ---------------- */

/** An SVG element as data: tag, attributes, children or text. */
export interface VNode {
  tag: string;
  a?: Record<string, string | number>;
  kids?: VNode[];
  text?: string;
}

const COLORS = 8;
const W = 600;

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
  const out: number[] = [];
  for (let i = Math.floor(min / step + 1e-9); i <= Math.ceil(max / step - 1e-9); i++) out.push(Math.round(i * step * 1e10) / 1e10);
  return out;
}

const short = (v: number) => (Math.abs(v) >= 1e6 ? `${formatUiValue(v / 1e6, 'number', 1)}M` : Math.abs(v) >= 1e4 ? `${formatUiValue(v / 1e3, 'number', 0)}k` : formatUiValue(v, 'number'));
const tip = (text: string): VNode => ({ tag: 'title', text });

/** A chart as SVG: line, area, bar, scatter with axes, pie as a ring; values show as tooltips. */
export function chartTree(kind: 'line' | 'bar' | 'area' | 'pie' | 'scatter', x: UiValue[] | undefined, series: { label?: string; values: UiValue[] }[], fmt: (v: UiValue) => string, height = 220): VNode {
  const n = Math.max(0, ...series.map((s) => s.values.length));
  const labels = Array.from({ length: n }, (_, i) => (x && x[i] !== undefined ? uiText(x[i]) : String(i + 1)));
  if (kind === 'pie') {
    const values = (series[0]?.values ?? []).map(uiNum);
    const total = values.reduce((s, v) => s + (Number.isFinite(v) && v > 0 ? v : 0), 0);
    let a = -Math.PI / 2;
    const p = (ang: number, rad: number) => `${(80 + Math.cos(ang) * rad).toFixed(2)},${(80 + Math.sin(ang) * rad).toFixed(2)}`;
    const kids: VNode[] = [];
    values.forEach((v, i) => {
      const part = total && Number.isFinite(v) && v > 0 ? v / total : 0;
      if (!part) return;
      const from = a;
      a += part * Math.PI * 2;
      const large = a - from > Math.PI ? 1 : 0;
      const d = part >= 0.9999 ? `M ${p(0, 70)} A 70 70 0 1 1 ${p(Math.PI, 70)} A 70 70 0 1 1 ${p(0, 70)} M ${p(0, 42)} A 42 42 0 1 0 ${p(Math.PI, 42)} A 42 42 0 1 0 ${p(0, 42)} Z` : `M ${p(from, 70)} A 70 70 0 ${large} 1 ${p(a, 70)} L ${p(a, 42)} A 42 42 0 ${large} 0 ${p(from, 42)} Z`;
      kids.push({ tag: 'path', a: { d, class: `iu-slice iu-c${(i % COLORS) + 1}` }, kids: [tip(`${labels[i]}: ${fmt(v)} (${Math.round(part * 100)} %)`)] });
    });
    kids.push({ tag: 'text', a: { x: 80, y: 84, 'text-anchor': 'middle', class: 'iu-pie-center' }, text: fmt(total) });
    return { tag: 'svg', a: { viewBox: '0 0 160 160', class: 'iu-pie-svg', role: 'img', 'aria-label': labels.join(', ') }, kids };
  }
  const H = height;
  const [padL, padR, padT, padB] = [52, 12, 10, 26];
  const all = series.flatMap((s) => s.values.map(uiNum)).filter(Number.isFinite);
  const ys = ticks(Math.min(0, ...all), Math.max(0, ...all));
  const y0 = ys[0];
  const y1 = ys[ys.length - 1] || 1;
  const xNum = kind === 'scatter' && !!x?.length && x.every((v) => Number.isFinite(uiNum(v)));
  const xs = xNum ? x!.map(uiNum) : [];
  const xMin = xNum ? Math.min(...xs) : 0;
  const xMax = xNum ? Math.max(...xs) : n - 1;
  const band = (W - padL - padR) / Math.max(1, n);
  const px = (i: number) => (kind === 'bar' ? padL + band * (i + 0.5) : xNum ? padL + ((xs[i] - xMin) / (xMax - xMin || 1)) * (W - padL - padR) : padL + (n <= 1 ? (W - padL - padR) / 2 : (i / (n - 1)) * (W - padL - padR)));
  const py = (v: number) => padT + (1 - (v - y0) / (y1 - y0 || 1)) * (H - padT - padB);
  const kids: VNode[] = [];
  for (const v of ys) {
    kids.push({ tag: 'line', a: { class: 'iu-gridline', x1: padL, x2: W - padR, y1: py(v), y2: py(v) } });
    kids.push({ tag: 'text', a: { class: 'iu-axis', x: padL - 6, y: py(v) + 3.5, 'text-anchor': 'end' }, text: short(v) });
  }
  const every = Math.max(1, Math.ceil(n / 8));
  labels.forEach((l, i) => {
    if (i % every === 0) kids.push({ tag: 'text', a: { class: 'iu-axis', x: px(i), y: H - 8, 'text-anchor': 'middle' }, text: l.length > 10 ? `${l.slice(0, 9)}…` : l });
  });
  const groupW = Math.min(band * 0.8, 48 * series.length);
  const barW = groupW / Math.max(1, series.length);
  series.forEach((s, si) => {
    const g: VNode = { tag: 'g', a: { class: `iu-c${(si % COLORS) + 1}` }, kids: [] };
    const name = (i: number) => `${labels[i]}${s.label ? ` · ${s.label}` : ''}: ${fmt(s.values[i] ?? null)}`;
    const pts = s.values.map((v, i) => [px(i), py(uiNum(v)), i] as const).filter(([, y]) => Number.isFinite(y));
    if (kind === 'bar')
      s.values.forEach((v, i) => {
        const val = uiNum(v);
        if (!Number.isFinite(val)) return;
        const top = py(Math.max(0, val));
        g.kids!.push({ tag: 'rect', a: { class: 'iu-bar', x: px(i) - groupW / 2 + si * barW, y: top, width: Math.max(1, barW - 2), height: Math.max(0, py(Math.min(0, val)) - top), rx: 2 }, kids: [tip(name(i))] });
      });
    else if (kind === 'scatter') for (const [cx, cy, i] of pts) g.kids!.push({ tag: 'circle', a: { class: 'iu-dot', cx, cy, r: 4 }, kids: [tip(name(i))] });
    else {
      const line = pts.map(([a, b]) => `${a.toFixed(1)},${b.toFixed(1)}`).join(' ');
      const base = py(Math.max(y0, 0));
      if (kind === 'area' && pts.length > 1) g.kids!.push({ tag: 'polygon', a: { class: 'iu-area', points: `${pts[0][0]},${base} ${line} ${pts[pts.length - 1][0]},${base}` } });
      g.kids!.push({ tag: 'polyline', a: { class: 'iu-line', points: line } });
      if (pts.length <= 60) for (const [cx, cy, i] of pts) g.kids!.push({ tag: 'circle', a: { class: 'iu-point', cx, cy, r: 3 }, kids: [tip(name(i))] });
    }
    kids.push(g);
  });
  // Hidden from screen readers: the chart's text alternative stands next to it (`chartText`).
  return { tag: 'svg', a: { viewBox: `0 0 ${W} ${H}`, class: 'iu-chart', 'aria-hidden': 'true' }, kids };
}

/* ---------------- DOM ---------------- */

type Kid = Node | string | null | undefined | false;

/** A chart's text alternative (2.20), visually hidden: summary and, with few points, a table. */
function chartText(alt: UiChartText): HTMLElement {
  const box = h('div', { class: 'sr-only iu-chart-text' }, h('p', {}, alt.summary));
  if (alt.table)
    box.append(
      h(
        'table',
        {},
        h('thead', {}, h('tr', {}, ...alt.table.head.map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', {}, ...alt.table.rows.map((r) => h('tr', {}, ...r.map((c, j) => h(j === 0 ? 'th' : 'td', j === 0 ? { scope: 'row' } : {}, c))))),
      ),
    );
  return box;
}

function h(tag: string, attrs: Record<string, string | number | boolean | undefined> = {}, ...kids: Kid[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : String(v));
  for (const k of kids) if (k !== null && k !== undefined && k !== false) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
}

function svg(v: VNode): Element {
  const el = document.createElementNS('http://www.w3.org/2000/svg', v.tag);
  for (const [k, x] of Object.entries(v.a ?? {})) el.setAttribute(k, typeof x === 'number' ? String(Math.round(x * 100) / 100) : x);
  if (v.text !== undefined) el.textContent = v.text;
  for (const k of v.kids ?? []) el.appendChild(svg(k));
  return el;
}

function inline(parts: MdInline[]): Node[] {
  return parts.map((p) => (p.t === 'text' ? document.createTextNode(p.v) : h(p.t === 'b' ? 'strong' : p.t === 'i' ? 'em' : 'code', {}, p.v)));
}

function markdown(text: string): HTMLElement {
  const box = h('div', { class: 'iu-md' });
  for (const b of mdBlocks(text)) {
    if (b.t === 'p') box.append(h('p', {}, ...inline(b.v)));
    else if (b.t === 'h') box.append(h('p', { class: 'iu-md-h' }, h('strong', {}, ...inline(b.v))));
    else if (b.t === 'code') box.append(h('pre', {}, h('code', {}, b.v)));
    else if (b.t === 'ul' || b.t === 'ol') box.append(h(b.t, {}, ...b.items.map((it) => h('li', {}, ...inline(it)))));
  }
  return box;
}

type Update = (vars: UiVars) => void;

interface Ctx {
  spec: UiSpec;
  state: Record<string, UiValue>;
  vars: UiVars;
  set: (patch: Record<string, UiValue>) => void;
  reset: () => void;
  bind: (fn: Update) => void;
  note: (text: string) => void;
}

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

const err = (msg: string) => h('span', { class: 'iu-error', title: msg }, `⚠ ${msg}`);
/** A text field (label, title, text …): {{formula}} parts, or a whole "=formula". */
const fill = (text: string | undefined, vars: UiVars) => uiLabel(text, vars);
let uid = 0;

/** Replaces the children of `el` with what `make` builds, on every change. */
function live(ctx: Ctx, el: HTMLElement, make: (vars: UiVars) => Kid | Kid[]): HTMLElement {
  ctx.bind((vars) => {
    const kids = ([] as Kid[]).concat(make(vars));
    el.replaceChildren(...(kids.filter((k) => k !== null && k !== undefined && k !== false) as (Node | string)[]));
  });
  return el;
}

/** A text field built once (a label): plain text, or a span kept up to date when it has formulas. */
function txt(ctx: Ctx, text: string | undefined): Kid {
  if (!text) return null;
  if (!text.includes('{{') && !isFormula(text)) return text;
  const el = h('span');
  ctx.bind((vars) => (el.textContent = fill(text, vars)));
  return el;
}

/** Sets an input's value unless the user is typing in it. */
const setValue = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) => {
  if (el.value !== v && document.activeElement !== el) el.value = v;
};

function field(label: Kid, control: HTMLElement, id?: string, out?: HTMLElement): HTMLElement {
  return h('div', { class: 'iu-field-wrap' }, h('div', { class: `iu-field${out ? ' has-out' : ''}` }, label ? h('label', { class: 'iu-label', for: id }, label) : null, h('div', { class: 'iu-control' }, control), out));
}

function nodes(list: UiNode[], ctx: Ctx): HTMLElement[] {
  return list.map((n) => node(n, ctx));
}

function node(n: UiNode, ctx: Ctx): HTMLElement {
  const el = build(n, ctx);
  if (n.visible !== undefined && n.visible !== true) {
    if (n.visible === false) el.hidden = true;
    else
      ctx.bind((vars) => {
        const r = value(n.visible, vars);
        el.hidden = !r.error && !uiTruthy(r.v);
      });
  }
  return el;
}

function build(n: UiNode, ctx: Ctx): HTMLElement {
  switch (n.type) {
    case 'stack':
      return h('div', { class: 'iu-stack' }, ...nodes(n.children, ctx));
    case 'row':
      return h('div', { class: 'iu-flex' }, ...nodes(n.children, ctx));
    case 'grid': {
      const el = h('div', { class: 'iu-grid' }, ...nodes(n.children, ctx));
      el.style.setProperty('--iu-cols', String(n.columns ?? 2));
      return el;
    }
    case 'card': {
      const title = n.title;
      const head = title ? live(ctx, h('div', { class: 'iu-subcard-title' }), (vars) => fill(title, vars)) : null;
      return h('div', { class: 'iu-subcard' }, head, ...nodes(n.children, ctx));
    }
    case 'tabs': {
      const panels = n.tabs.map((tab, i) => {
        const p = h('div', { role: 'tabpanel', class: 'iu-stack' }, ...nodes(tab.children, ctx));
        p.hidden = i > 0;
        return p;
      });
      const buttons = n.tabs.map((tab, i) => {
        const b = h('button', { type: 'button', role: 'tab', 'aria-selected': String(i === 0), class: i === 0 ? 'active' : '' }, txt(ctx, tab.label));
        b.addEventListener('click', () => {
          buttons.forEach((x, j) => {
            x.className = j === i ? 'active' : '';
            x.setAttribute('aria-selected', String(j === i));
          });
          panels.forEach((p, j) => (p.hidden = j !== i));
        });
        return b;
      });
      return h('div', { class: 'iu-tabs' }, h('div', { class: 'segmented', role: 'tablist' }, ...buttons), ...panels);
    }
    case 'carousel':
      return carousel(n, ctx);
    default:
      return leaf(n, ctx);
  }
}

function leaf(n: UiLeaf, ctx: Ctx): HTMLElement {
  const id = `iu-${++uid}`;
  switch (n.type) {
    case 'text':
      return live(ctx, h('div'), (vars) => markdown(fill(n.text, vars)));
    case 'metric':
      return live(ctx, h('div', { class: 'iu-metric' }), (vars) => {
        const r = value(n.value, vars);
        return [n.label ? h('small', {}, fill(n.label, vars)) : null, h('b', {}, r.error ? err(r.error) : formatUiValue(r.v, n.format, n.digits, fill(n.unit, vars) || undefined)), n.hint ? h('span', { class: 'iu-hint' }, fill(n.hint, vars)) : null];
      });
    case 'badge':
      return live(ctx, h('span', { class: `iu-badge tone-${n.tone ?? 'info'}` }), (vars) => fill(n.text, vars));
    case 'callout':
      return live(ctx, h('div', { class: `iu-callout tone-${n.tone ?? 'info'}` }), (vars) => [n.title ? h('b', {}, fill(n.title, vars)) : null, markdown(fill(n.text, vars))]);
    case 'divider':
      return h('hr', { class: 'iu-divider' });
    case 'slider': {
      const step = n.step ?? (n.max - n.min > 20 ? 1 : (n.max - n.min) / 100);
      const input = h('input', { id, type: 'range', min: n.min, max: n.max, step }) as HTMLInputElement;
      const out = h('output', { class: 'iu-out' });
      input.addEventListener('input', () => ctx.set({ [n.var]: Number(input.value) }));
      ctx.bind((vars) => {
        const v = uiNum(vars[n.var] ?? n.min);
        setValue(input, String(Number.isFinite(v) ? v : n.min));
        out.textContent = formatUiValue(v, n.format, undefined, fill(n.unit, vars) || undefined);
      });
      return field(txt(ctx, n.label), input, id, out);
    }
    case 'number': {
      const input = h('input', { id, class: 'input', type: 'number', inputmode: 'decimal', min: n.min, max: n.max, step: n.step ?? 'any' }) as HTMLInputElement;
      input.addEventListener('input', () => ctx.set({ [n.var]: input.value === '' ? null : Number(input.value) }));
      ctx.bind((vars) => {
        const v = vars[n.var];
        setValue(input, typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
      });
      return field(txt(ctx, n.label), h('span', { class: 'iu-number' }, input, n.unit ? h('span', { class: 'faint' }, txt(ctx, n.unit)) : null), id);
    }
    case 'input': {
      const input = (n.multiline ? h('textarea', { id, class: 'input', rows: 3, maxlength: 5000, placeholder: n.placeholder }) : h('input', { id, class: 'input', maxlength: 1000, placeholder: n.placeholder })) as HTMLInputElement;
      input.addEventListener('input', () => ctx.set({ [n.var]: input.value }));
      ctx.bind((vars) => setValue(input, uiText(vars[n.var] ?? '')));
      return field(txt(ctx, n.label), input, id);
    }
    case 'select': {
      const opts = n.options.map((o) => (typeof o === 'object' ? { value: o.value, label: o.label } : { value: o, label: String(o) }));
      if (n.style === 'buttons' || (n.style === undefined && opts.length <= 4 && opts.every((o) => o.label.length <= 24))) {
        const buttons = opts.map((o) => {
          const b = h('button', { type: 'button', role: 'radio', class: 'iu-opt' }, o.label);
          b.addEventListener('click', () => ctx.set({ [n.var]: o.value }));
          return b;
        });
        ctx.bind((vars) =>
          buttons.forEach((b, i) => {
            const on = opts[i].value === vars[n.var];
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-checked', String(on));
          }),
        );
        return field(txt(ctx, n.label), h('div', { class: 'iu-opts', role: 'radiogroup', 'aria-label': n.label }, ...buttons));
      }
      const sel = h('select', { id, class: 'input' }, h('option', { value: '' }, t('Bitte wählen')), ...opts.map((o) => h('option', { value: String(o.value) }, o.label))) as HTMLSelectElement;
      sel.addEventListener('change', () => ctx.set({ [n.var]: opts.find((o) => String(o.value) === sel.value)?.value ?? sel.value }));
      ctx.bind((vars) => setValue(sel, String(vars[n.var] ?? '')));
      return field(txt(ctx, n.label), sel, id);
    }
    case 'toggle': {
      const input = h('input', { id, type: 'checkbox', role: 'switch', class: 'iu-switch' }) as HTMLInputElement;
      input.addEventListener('change', () => ctx.set({ [n.var]: input.checked }));
      ctx.bind((vars) => (input.checked = uiTruthy(vars[n.var] ?? false)));
      return h('label', { class: 'iu-toggle', for: id }, h('span', {}, txt(ctx, n.label)), input);
    }
    case 'date': {
      const input = h('input', { id, class: 'input', type: 'date' }) as HTMLInputElement;
      input.addEventListener('input', () => ctx.set({ [n.var]: input.value }));
      ctx.bind((vars) => setValue(input, uiText(vars[n.var] ?? '')));
      return field(txt(ctx, n.label), input, id);
    }
    case 'rating': {
      const max = n.max ?? 5;
      const stars = Array.from({ length: max }, (_, i) => {
        const b = h('button', { type: 'button', role: 'radio', 'aria-label': String(i + 1) }, '★');
        b.addEventListener('click', () => ctx.set({ [n.var]: uiNum(ctx.vars[n.var] ?? 0) === i + 1 ? 0 : i + 1 }));
        return b;
      });
      ctx.bind((vars) => {
        const v = uiNum(vars[n.var] ?? 0);
        stars.forEach((b, i) => {
          b.classList.toggle('is-on', i < v);
          b.setAttribute('aria-checked', String(v === i + 1));
        });
      });
      return field(txt(ctx, n.label), h('div', { class: 'iu-rating', role: 'radiogroup', 'aria-label': n.label }, ...stars));
    }
    case 'checklist': {
      const boxes = n.items.map((item, i) => {
        const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
        box.addEventListener('change', () => {
          const raw = ctx.vars[n.var];
          const on = new Set(Array.isArray(raw) ? raw.map(uiNum) : []);
          if (box.checked) on.add(i);
          else on.delete(i);
          ctx.set({ [n.var]: [...on].sort((a, b) => a - b) });
        });
        return { box, li: h('li', {}, h('label', {}, box, h('span', {}, item))) };
      });
      ctx.bind((vars) => {
        const raw = vars[n.var];
        const on = new Set(Array.isArray(raw) ? raw.map(uiNum) : []);
        boxes.forEach((b, i) => (b.box.checked = on.has(i)));
      });
      return field(txt(ctx, n.label), h('ul', { class: 'iu-checklist' }, ...boxes.map((b) => b.li)));
    }
    case 'chart':
      return live(ctx, h('div', { class: 'iu-chart-wrap' }), (vars) => {
        const x = n.x === undefined ? undefined : listOf(n.x, vars);
        const series = n.series.map((s) => ({ label: s.label ? fill(s.label, vars) : undefined, ...listOf(s.values, vars) }));
        const e = x?.error ?? series.find((s) => s.error)?.error;
        const head = n.title ? h('div', { class: 'iu-subcard-title' }, fill(n.title, vars)) : null;
        const unit = n.unit && fill(n.unit, vars);
        if (e) return [head, err(e)];
        if (!Math.max(0, ...series.map((s) => s.list.length))) return [head, h('div', { class: 'iu-empty' }, '–')];
        const fmt = (v: UiValue) => formatUiValue(v, n.format, undefined, unit || undefined);
        const tree = chartTree(n.kind, x?.list, series.map((s) => ({ label: s.label, values: s.list })), fmt, n.height);
        const alt = chartText(uiChartText(n.kind, x?.list, series.map((s) => ({ label: s.label, values: s.list })), fmt, n.title ? fill(n.title, vars) : undefined));
        const legend =
          n.kind === 'pie'
            ? h('ul', { class: 'iu-pie-legend' }, ...series[0].list.map((v, i) => h('li', {}, h('i', { class: `iu-c${(i % COLORS) + 1}` }), h('span', {}, x?.list[i] !== undefined ? uiText(x.list[i]) : String(i + 1)), h('b', {}, formatUiValue(v, n.format, undefined, unit || undefined)))))
            : series.length > 1 || series[0].label
              ? h('div', { class: 'iu-legend' }, ...series.map((s, si) => h('span', {}, h('i', { class: `iu-c${(si % COLORS) + 1}` }), s.label ?? String(si + 1))))
              : null;
        return [head, alt, n.kind === 'pie' ? h('div', { class: 'iu-pie' }, svg(tree) as unknown as HTMLElement, legend) : (svg(tree) as unknown as HTMLElement), n.kind === 'pie' ? null : legend];
      });
    case 'table':
      return table(n, ctx);
    case 'progress':
      return live(ctx, h('div', { class: 'iu-progress' }), (vars) => {
        const r = value(n.value, vars);
        const m = n.max === undefined ? { v: 100 as UiValue } : value(n.max, vars);
        const part = Math.max(0, Math.min(1, uiNum(r.v) / (uiNum(m.v) || 1)));
        const bar = h('div');
        bar.style.width = `${part * 100}%`;
        const e = r.error ?? m.error;
        const label = fill(n.label, vars);
        return [
          h('div', { class: 'iu-progress-head' }, h('span', {}, label), h('span', {}, e ? err(e) : n.format ? formatUiValue(r.v, n.format) : `${Math.round(part * 100)} %`)),
          h('div', { class: 'iu-progress-bar', role: 'progressbar', 'aria-valuenow': Math.round(part * 100), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': label || undefined }, bar),
        ];
      });
    case 'map':
      // No map tiles without network: the places as a list.
      return live(ctx, h('div', { class: 'iu-places' }), (vars) => {
        const list = typeof n.markers === 'string' ? listOf(n.markers, vars) : { list: n.markers as unknown as UiValue[] };
        if (list.error) return err(list.error);
        const places = list.list.slice(0, 200).flatMap((m) => {
          if (!m || typeof m !== 'object' || Array.isArray(m)) return [];
          const o = m as Record<string, UiValue>;
          const lat = uiNum(o.lat);
          const lng = uiNum(o.lng ?? o.lon);
          return Number.isFinite(lat) && Number.isFinite(lng) ? [{ where: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, label: o.label == null ? null : uiText(o.label) }] : [];
        });
        // A route numbers its stops in order (the map in the app connects them with a line).
        const rows = places.map((p, i) => {
          const no = n.route ? `${i + 1}. ` : '';
          return h('li', {}, p.label === null ? `${no}${p.where}` : h('span', {}, no, h('b', {}, p.label), ` – ${p.where}`));
        });
        return [h('div', { class: 'iu-label' }, n.route ? t('Route') : t('Orte')), h('ul', {}, ...rows)];
      });
    case 'mermaid':
      return h('pre', { class: 'iu-code' }, h('code', {}, n.code));
    case 'image':
      return image(n, ctx);
    case 'quiz':
      return quiz(n, ctx);
    case 'flashcard':
      return flashcards(n, ctx);
    case 'exercise':
      // 2.29 (L-4): the task and the starting code; running needs the server.
      return h('div', { class: 'iu-exercise' }, n.title ? h('div', { class: 'iu-label' }, n.title) : null, n.task ? h('p', {}, n.task) : null, h('pre', { class: 'iu-code' }, h('code', {}, n.code ?? '')), h('p', { class: 'iu-muted' }, t('Ausführen ist im Export nicht verfügbar.')));
    case 'timer':
      return timer(n, ctx);
    case 'list':
      return list(n, ctx);
    case 'button': {
      const b = h('button', { type: 'button', class: `btn${n.primary || n.action === 'send' ? ' primary' : ''}` }, txt(ctx, n.label), n.action === 'send' ? ' ↗' : null);
      b.addEventListener('click', () => {
        if (n.action === 'send') ctx.note(t('Im Export nicht verfügbar'));
        else if (n.action === 'reset') ctx.reset();
        else if (n.action === 'set' && n.set) {
          const patch: Record<string, UiValue> = {};
          for (const [k, f] of Object.entries(n.set)) {
            const r = value(f, ctx.vars);
            if (r.error) return ctx.note(r.error);
            patch[k] = r.v;
          }
          ctx.set(patch);
        } else if (n.action === 'copy') void copy(fill(n.text ?? '', ctx.vars)).then((ok) => ctx.note(ok ? t('Kopiert') : t('Kopieren nicht möglich')));
      });
      return b;
    }
  }
}

/* ---------------- image and learning components (2.20) ---------------- */

const btn = (label: Kid, cls = 'btn', attrs: Record<string, string | number | boolean | undefined> = {}) => h('button', { type: 'button', class: cls, ...attrs }, label) as HTMLButtonElement;

function carousel(n: Extract<UiNode, { type: 'carousel' }>, ctx: Ctx): HTMLElement {
  let at = 0;
  const pages = n.children.map((c, k) => h('div', { class: 'iu-carousel-page iu-stack', role: 'group', 'aria-roledescription': t('Seite'), 'aria-label': t('{n} von {total}', { n: k + 1, total: n.children.length }) }, node(c, ctx)));
  const track = h('div', { class: 'iu-carousel-track' }, ...pages);
  const prev = btn('‹', 'icon-btn', { 'aria-label': t('Vorherige Seite') });
  const next = btn('›', 'icon-btn', { 'aria-label': t('Nächste Seite') });
  const dots = n.children.map((_, k) => btn(null, '', { 'aria-label': t('Seite {n}', { n: k + 1 }) }));
  const show = (to: number, scroll = true) => {
    at = Math.max(0, Math.min(pages.length - 1, to));
    pages.forEach((p, k) => (p.inert = k !== at));
    dots.forEach((d, k) => {
      d.className = k === at ? 'is-on' : '';
      if (k === at) d.setAttribute('aria-current', 'true');
      else d.removeAttribute('aria-current');
    });
    prev.disabled = at === 0;
    next.disabled = at === pages.length - 1;
    if (scroll) track.scrollTo({ left: at * track.clientWidth });
  };
  prev.addEventListener('click', () => show(at - 1));
  next.addEventListener('click', () => show(at + 1));
  dots.forEach((d, k) => d.addEventListener('click', () => show(k)));
  track.addEventListener('scroll', () => {
    const k = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
    if (k !== at) show(k, false);
  });
  const box = h('section', { class: 'iu-carousel', 'aria-roledescription': t('Karussell'), 'aria-label': n.label }, track, h('div', { class: 'iu-carousel-nav' }, prev, h('div', { class: 'iu-carousel-dots' }, ...dots), next));
  box.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest('input, textarea, select') || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    show(at + (e.key === 'ArrowLeft' ? -1 : 1));
  });
  show(0, false);
  return box;
}

/** Only inline pictures travel with the file; vault and chat pictures become their description. */
function image(n: Extract<UiLeaf, { type: 'image' }>, ctx: Ctx): HTMLElement {
  const fig = h('figure', { class: `iu-image${n.width ? ' has-width' : ''}` });
  if (n.width) fig.style.width = `${n.width}px`;
  return live(ctx, fig, (vars) => {
    const s = uiImageSource(fill(n.src, vars));
    const alt = fill(n.alt, vars);
    const pic =
      s.kind === 'data'
        ? h('img', { src: s.src, alt })
        : h('div', { class: 'iu-image-ph is-error', role: 'img', 'aria-label': alt }, h('span', {}, alt), h('small', {}, s.kind === 'remote' ? t('Bild von fremder Adresse nicht erlaubt') : t('Bild im Export nicht enthalten')));
    return [pic, n.caption ? h('figcaption', {}, fill(n.caption, vars)) : null];
  });
}

function quiz(n: Extract<UiLeaf, { type: 'quiz' }>, ctx: Ctx): HTMLElement {
  const key = n.var!;
  const name = `iu-quiz-${++uid}`;
  const qs = n.questions;
  const seedOf = (qi: number) => `${key}:${qi}:${qs[qi].question || qs[qi].text || ''}`;
  // The export shows all questions at once (also a "step" quiz); typed answers are kept on change, not per key.
  return live(ctx, h('div', { class: 'iu-quiz' }), (vars) => {
    const st = uiQuizState(vars[key], qs.length);
    const save = (next: ReturnType<typeof uiQuizState>) => ctx.set({ [key]: { ...next } as unknown as UiValue });
    const result = st.checked ? uiQuizScore(qs, st.answers, st.texts) : null;
    const items = qs.map((q, qi) => {
      const kind = uiQuizKind(q);
      const points = result ? result.points[qi] : null;
      let body: HTMLElement;
      if (kind === 'choice' || kind === 'truefalse') {
        const options = uiQuizOptions(q, t('Wahr'), t('Falsch'));
        const { correct, multiple } = uiQuizKey(q);
        const order = n.shuffle && kind === 'choice' ? uiShuffled(options.length, seedOf(qi)) : options.map((_, i) => i);
        body = h(
          'div',
          { class: 'iu-quiz-opts' },
          ...order.map((oi) => {
            const on = st.answers[qi]?.includes(oi) ?? false;
            const mark = result ? (correct.includes(oi) ? ' is-correct' : on ? ' is-miss' : '') : '';
            const input = h('input', { type: multiple ? 'checkbox' : 'radio', name: `${name}-${qi}`, checked: on, disabled: st.checked }) as HTMLInputElement;
            input.addEventListener('change', () => save(uiQuizPick(st, qi, oi, multiple)));
            return h('label', { class: `iu-quiz-opt${on ? ' is-on' : ''}${mark}` }, input, h('span', {}, options[oi]), mark === ' is-correct' ? ' ✓' : mark === ' is-miss' ? ' ✗' : null);
          }),
        );
      } else if (kind === 'input' || kind === 'cloze') {
        const parts = kind === 'input' ? [{ accept: uiQuizAccepted(q) }] : uiCloze(q.text ?? '');
        let gap = -1;
        body = h(
          kind === 'input' ? 'div' : 'p',
          { class: kind === 'input' ? 'iu-quiz-typed' : 'iu-cloze' },
          ...parts.map((p) => {
            if (typeof p === 'string') return h('span', {}, fill(p, vars));
            const g = ++gap;
            const value = st.texts[qi]?.[g] ?? '';
            const right = result ? uiQuizTextRight(value, p.accept, kind === 'input' ? q : { exact: q.exact }) : null;
            const input = h('input', { class: `${kind === 'input' ? 'iu-quiz-input' : 'iu-cloze-gap'}${right === null ? '' : right ? ' is-correct' : ' is-miss'}`, value, disabled: st.checked, placeholder: kind === 'input' ? t('Antwort eintippen') : '' }) as HTMLInputElement;
            input.addEventListener('change', () => {
              const texts = Array.from({ length: uiQuizSlots(q) }, (_, i) => st.texts[qi]?.[i] ?? '');
              texts[g] = input.value;
              save(uiQuizSet(st, qi, { texts }));
            });
            return right === false ? h('span', {}, input, h('small', { class: 'faint' }, ` → ${p.accept[0]}`)) : input;
          }),
        );
      } else if (kind === 'order') {
        const list = q.items ?? [];
        const arranged = st.answers[qi]?.length === list.length ? st.answers[qi] : uiQuizOrderStart(q, seedOf(qi));
        body = h(
          'ol',
          { class: 'iu-quiz-order' },
          ...arranged.map((item, pos) => {
            const up = btn('↑', 'icon-btn small', { disabled: st.checked || pos === 0 });
            const down = btn('↓', 'icon-btn small', { disabled: st.checked || pos === arranged.length - 1 });
            const move = (by: number) => {
              const next = arranged.slice();
              [next[pos], next[pos + by]] = [next[pos + by], next[pos]];
              save(uiQuizSet(st, qi, { answers: next }));
            };
            up.addEventListener('click', () => move(-1));
            down.addEventListener('click', () => move(1));
            return h('li', { class: result ? (item === pos ? 'is-correct' : 'is-miss') : '' }, h('span', { class: 'iu-quiz-order-no' }, String(pos + 1)), h('span', { class: 'iu-quiz-order-text' }, list[item]), result ? h('small', { class: 'faint' }, item === pos ? '✓' : t('gehört an Stelle {n}', { n: item + 1 })) : h('span', { class: 'iu-quiz-order-btns' }, up, down));
          }),
        );
      } else {
        const pairs = q.pairs ?? [];
        const choices = uiQuizMatchChoices(q, seedOf(qi));
        const picked = Array.from({ length: pairs.length }, (_, i) => st.answers[qi]?.[i] ?? -1);
        body = h(
          'div',
          { class: 'iu-quiz-match' },
          ...pairs.map((p, i) => {
            const right = result ? picked[i] >= 0 && pairs[picked[i]]?.right === p.right : null;
            const sel = h('select', { disabled: st.checked }, h('option', { value: '-1' }, t('wählen …')), ...choices.map((c) => h('option', { value: String(c), selected: picked[i] === c }, pairs[c].right))) as HTMLSelectElement;
            sel.addEventListener('change', () => {
              const next = picked.slice();
              next[i] = Number(sel.value);
              save(uiQuizSet(st, qi, { answers: next }));
            });
            return h('label', { class: `iu-quiz-match-row${right === null ? '' : right ? ' is-correct' : ' is-miss'}` }, h('span', {}, p.left), sel, right === false ? h('small', { class: 'faint' }, `→ ${p.right}`) : null);
          }),
        );
      }
      const explain =
        points !== null
          ? h('div', { class: 'iu-quiz-explain' }, h('b', {}, points === 1 ? t('Richtig') : points > 0 ? t('Teilweise richtig ({n} von 1 Punkt)', { n: String(Math.round(points * 10) / 10) }) : t('Leider falsch')), q.explain ? ` – ${fill(q.explain, vars)}` : '')
          : null;
      const title = q.question || (kind === 'cloze' ? t('Fülle die Lücken.') : '');
      return h('li', { class: `iu-quiz-q${points === null ? '' : points === 1 ? ' is-right' : points > 0 ? ' is-part' : ' is-wrong'}`, role: 'group' }, h('div', { class: 'iu-quiz-qtext' }, h('span', { class: 'iu-quiz-no' }, `${qi + 1}.`), ` ${fill(title, vars)}`), body, explain);
    });
    const answered = qs.filter((q, i) => uiQuizAnswered(q, st.answers[i], st.texts[i])).length;
    let foot: HTMLElement;
    if (result) {
      const again = btn(t('Neu starten'), 'btn');
      again.addEventListener('click', () => save(uiQuizRetry(qs, st, false)));
      const wrong = btn(t('Falsche wiederholen'), 'btn primary');
      wrong.addEventListener('click', () => save(uiQuizRetry(qs, st, true)));
      foot = h('div', { class: 'iu-quiz-foot' }, h('span', { class: 'iu-quiz-score', role: 'status' }, t('{n} von {total} Punkten', { n: String(result.score), total: result.total })), h('span', { class: 'iu-quiz-foot-btns' }, result.right.some((r) => !r) ? wrong : null, again));
    } else {
      const check = btn(t('Auswerten'), 'btn primary', { disabled: !answered });
      check.addEventListener('click', () => {
        let next = st;
        qs.forEach((q, i) => {
          if (uiQuizKind(q) === 'order' && next.answers[i]?.length !== (q.items?.length ?? 0)) next = uiQuizSet(next, i, { answers: uiQuizOrderStart(q, seedOf(i)) });
        });
        save(uiQuizCheck(qs, next));
      });
      foot = h('div', { class: 'iu-quiz-foot' }, h('span', { class: 'faint' }, t('{n} von {total} beantwortet', { n: answered, total: qs.length })), check);
    }
    return [n.title ? h('div', { class: 'iu-subcard-title' }, fill(n.title, vars)) : null, h('ol', { class: 'iu-quiz-list' }, ...items), foot];
  });
}

function flashcards(n: Extract<UiLeaf, { type: 'flashcard' }>, ctx: Ctx): HTMLElement {
  const key = n.var!;
  let flipped = false;
  const box = h('div', { class: 'iu-cards' });
  const save = (v: ReturnType<typeof uiCardsState>) => {
    flipped = false;
    ctx.set({ [key]: { ...v } as unknown as UiValue });
  };
  const draw = (vars: UiVars) => {
    const st = uiCardsState(vars[key], n.cards.length);
    const deck = uiCardsDeck(st, !!n.shuffle, key);
    const card = st.index < deck.length ? deck[st.index] : -1;
    const bar = h('div');
    bar.style.width = `${(Math.min(st.index, deck.length) / Math.max(1, deck.length)) * 100}%`;
    const head = h('div', { class: 'iu-cards-head' }, h('span', {}, card < 0 ? t('Fertig') : t('Karte {n} von {total}', { n: st.index + 1, total: deck.length })), h('span', { class: 'faint' }, `${t('Gewusst {n}', { n: st.known.length })} · ${t('Noch üben {n}', { n: st.unknown.length })}`));
    const kids: Kid[] = [n.title ? h('div', { class: 'iu-subcard-title' }, fill(n.title, vars)) : null, head, h('div', { class: 'iu-progress-bar' }, bar)];
    if (card >= 0) {
      const c = n.cards[card];
      const face = btn(null, `iu-card-face${flipped ? ' is-back' : ''}`);
      face.append(h('small', { class: 'faint' }, flipped ? t('Rückseite') : t('Vorderseite')), h('span', { 'aria-live': 'polite' }, fill(flipped ? c.back : c.front, vars)));
      face.addEventListener('click', () => {
        flipped = !flipped;
        draw(ctx.vars);
      });
      const prev = btn('‹', 'icon-btn', { 'aria-label': t('Vorherige Karte'), disabled: st.index === 0 });
      prev.addEventListener('click', () => save({ ...st, index: st.index - 1 }));
      const nextB = btn('›', 'icon-btn', { 'aria-label': t('Nächste Karte') });
      nextB.addEventListener('click', () => save({ ...st, index: st.index + 1 }));
      const no = btn(t('Noch nicht'));
      no.addEventListener('click', () => save(uiCardsMark(st, card, false, deck.length)));
      const yes = btn(t('Gewusst'), 'btn primary');
      yes.addEventListener('click', () => save(uiCardsMark(st, card, true, deck.length)));
      kids.push(face, h('div', { class: 'iu-cards-actions' }, prev, no, yes, nextB));
    } else {
      const acts: HTMLElement[] = [];
      if (st.unknown.length) {
        const only = btn(t('Nur offene üben'), 'btn primary');
        only.addEventListener('click', () => save(uiCardsRestart(st, true)));
        acts.push(only);
      }
      const all = btn(t('Alle von vorn'));
      all.addEventListener('click', () => save(uiCardsRestart(st, false)));
      acts.push(all);
      kids.push(h('div', { class: 'iu-cards-done', role: 'status' }, h('b', {}, t('{n} von {total} gewusst', { n: st.known.length, total: st.total })), h('div', { class: 'iu-cards-actions' }, ...acts)));
    }
    box.replaceChildren(...(kids.filter(Boolean) as Node[]));
  };
  ctx.bind(draw);
  return box;
}

function timer(n: Extract<UiLeaf, { type: 'timer' }>, ctx: Ctx): HTMLElement {
  const key = n.var!;
  const mode = n.mode ?? 'countdown';
  const seconds = n.seconds ?? (mode === 'pomodoro' ? 1500 : 300);
  const pause = n.pause ?? 300;
  const clock = h('div', { class: 'iu-timer-clock', 'aria-hidden': 'true' });
  const bar = h('div');
  const meta = h('div', { class: 'iu-timer-meta faint' });
  const said = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'assertive' });
  const go = btn(t('Start'), 'btn primary');
  const reset = btn(t('Zurücksetzen'));
  let tick: ReturnType<typeof setInterval> | undefined;
  const save = (v: ReturnType<typeof uiTimerState>) => ctx.set({ [key]: { ...v } as unknown as UiValue });
  const paint = () => {
    const st = uiTimerState(ctx.vars[key]);
    const now = Date.now();
    const r = uiTimerTick(mode, st, now, seconds, pause);
    if (r.ended) {
      said.textContent = mode === 'countdown' ? t('Die Zeit ist um.') : r.state.phase === 'break' ? t('Pause!') : t('Weiter geht’s.');
      return save(r.state);
    }
    const len = uiTimerLength(mode, st, seconds, pause);
    const el = Math.min(uiTimerElapsed(st, now), len ?? Infinity);
    clock.textContent = uiClock(len === null ? el : Math.ceil(len - el - 1e-6));
    clock.classList.toggle('is-done', st.done);
    bar.parentElement!.hidden = len === null;
    bar.style.width = `${len ? (el / len) * 100 : 0}%`;
    go.textContent = st.running ? t('Pause') : st.elapsed > 0 && !st.done ? t('Weiter') : t('Start');
    go.className = st.running ? 'btn' : 'btn primary';
    meta.textContent = mode === 'pomodoro' ? `${st.phase === 'break' ? t('Pause') : t('Arbeitsphase')} · ${t('{n} Runden', { n: st.rounds })}` : mode === 'countdown' && st.done ? t('Die Zeit ist um.') : '';
    if (st.running && !tick) tick = setInterval(paint, 250);
    if (!st.running && tick) {
      clearInterval(tick);
      tick = undefined;
    }
  };
  go.addEventListener('click', () => {
    const st = uiTimerState(ctx.vars[key]);
    said.textContent = '';
    save(st.running ? uiTimerPause(st, Date.now()) : uiTimerStart(st, Date.now()));
  });
  reset.addEventListener('click', () => save(uiTimerReset()));
  ctx.bind(paint);
  return h('div', { class: 'iu-timer', role: 'group', 'aria-label': n.label || t('Timer') }, n.label ? h('div', { class: 'iu-label' }, txt(ctx, n.label)) : null, h('div', { class: 'iu-timer-row' }, clock, h('div', { class: 'iu-timer-btns' }, go, reset)), h('div', { class: 'iu-progress-bar' }, bar), meta, said);
}

function list(n: Extract<UiLeaf, { type: 'list' }>, ctx: Ctx): HTMLElement {
  const cols = n.columns;
  const max = n.max ?? 200;
  const box = h('div', { class: 'iu-list', role: 'group', 'aria-label': n.label || t('Liste') });
  const rowsBox = h('div');
  const save = (next: UiListItem[]) => ctx.set({ [n.var]: next as UiValue });
  const acts = (items: UiListItem[], i: number) => {
    const up = btn('↑', 'icon-btn small', { 'aria-label': t('Nach oben'), disabled: i === 0 });
    up.addEventListener('click', () => save(uiListMove(items, i, -1)));
    const down = btn('↓', 'icon-btn small', { 'aria-label': t('Nach unten'), disabled: i === items.length - 1 });
    down.addEventListener('click', () => save(uiListMove(items, i, 1)));
    const del = btn('×', 'icon-btn small', { 'aria-label': t('Entfernen') });
    del.addEventListener('click', () => save(uiListRemove(items, i)));
    return h('div', { class: 'iu-list-act' }, up, down, del);
  };
  // Text cells set the state on every key: while one is being typed in (same number of rows), the rows stay.
  let count = -1;
  const draw = (vars: UiVars) => {
    const items = uiListItems(vars[n.var], cols);
    const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.type !== 'checkbox' && rowsBox.contains(document.activeElement);
    if (typing && items.length === count) return;
    count = items.length;
    if (!cols?.length) {
      rowsBox.replaceChildren(
        h(
          'ul',
          { class: 'iu-list-plain' },
          ...items.map((it, i) => {
            const input = h('input', { class: 'input', 'aria-label': t('Eintrag {n}', { n: i + 1 }), value: String(it), maxlength: 1000 }) as HTMLInputElement;
            input.addEventListener('input', () => save(uiListSet(uiListItems(ctx.vars[n.var], cols), i, null, input.value)));
            return h('li', {}, input, acts(items, i));
          }),
        ),
      );
    } else {
      const head = h('tr', {}, ...cols.map((c) => h('th', {}, c.label ?? c.key)), h('th', {}, h('span', { class: 'sr-only' }, t('Aktionen'))));
      const body = items.map((it, i) =>
        h(
          'tr',
          {},
          ...cols.map((c) => {
            const v = typeof it === 'string' ? (c === cols[0] ? it : null) : (it[c.key] ?? null);
            const label = `${c.label ?? c.key} ${i + 1}`;
            const put = (x: UiValue) => save(uiListSet(uiListItems(ctx.vars[n.var], cols), i, c.key, x, c.type));
            let cell: HTMLElement;
            if (c.type === 'check') {
              const box = h('input', { type: 'checkbox', 'aria-label': label, checked: v === true }) as HTMLInputElement;
              box.addEventListener('change', () => put(box.checked));
              cell = box;
            } else if (c.type === 'rating') {
              const r = typeof v === 'number' ? v : 0;
              cell = h(
                'div',
                { class: 'iu-rating is-small', role: 'radiogroup', 'aria-label': label },
                ...Array.from({ length: c.max ?? 5 }, (_, k) => {
                  const b = btn('★', k < r ? 'is-on' : '', { role: 'radio', 'aria-checked': String(r === k + 1), 'aria-label': String(k + 1) });
                  b.addEventListener('click', () => put(r === k + 1 ? 0 : k + 1));
                  return b;
                }),
              );
            } else {
              const input = h('input', { class: 'input', 'aria-label': label, value: v === null ? '' : uiText(v), ...(c.type === 'number' ? { type: 'number', step: 'any', inputmode: 'decimal' } : { maxlength: 1000 }) }) as HTMLInputElement;
              input.addEventListener('input', () => put(input.value));
              cell = input;
            }
            return h('td', { class: `is-${c.type ?? 'text'}` }, cell);
          }),
          h('td', {}, acts(items, i)),
        ),
      );
      rowsBox.replaceChildren(h('div', { class: 'iu-table-wrap' }, h('table', { class: 'iu-table iu-list-table' }, h('thead', {}, head), h('tbody', {}, ...body))));
    }
    if (!items.length) rowsBox.append(h('div', { class: 'iu-empty' }, t('Noch keine Einträge')));
    add.disabled = draft.disabled = items.length >= max;
  };
  const draft = h('input', { class: 'input', 'aria-label': t('Neuer Eintrag'), placeholder: n.placeholder ?? t('Neuer Eintrag …'), maxlength: 1000 }) as HTMLInputElement;
  const add = h('button', { type: 'submit', class: 'btn' }, t('Hinzufügen')) as HTMLButtonElement;
  const form = h('form', { class: 'iu-list-add' }, draft, add);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save(uiListAdd(uiListItems(ctx.vars[n.var], cols), uiListBlank(cols, draft.value.trim()), max));
    draft.value = '';
  });
  ctx.bind(draw);
  box.append(n.label ? h('div', { class: 'iu-label' }, txt(ctx, n.label)) : '', rowsBox, form);
  return box;
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea') as HTMLTextAreaElement;
    area.value = text;
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

function table(n: Extract<UiLeaf, { type: 'table' }>, ctx: Ctx): HTMLElement {
  const cols = uiTableColumns(n.columns);
  let sort: { col: number; dir: 1 | -1 } | null = null;
  const sortable = n.sortable !== false;
  const box = h('div', { class: 'iu-table-wrap' });
  const draw = (vars: UiVars) => {
    const src = typeof n.rows === 'string' ? listOf(n.rows, vars) : { list: n.rows as unknown as UiValue[] };
    if (src.error) return box.replaceChildren(err(src.error));
    const rows = uiTableRows(src.list, cols, vars);
    const s = sort;
    if (s) rows.sort((a, b) => s.dir * (typeof a[s.col] === 'string' && typeof b[s.col] === 'string' ? String(a[s.col]).localeCompare(String(b[s.col])) : uiNum(a[s.col]) - uiNum(b[s.col])));
    const head = cols.map((c, i) => {
      const label = `${c.label}${s?.col === i ? (s.dir === 1 ? ' ▲' : ' ▼') : ''}`;
      if (!sortable) return h('th', {}, label);
      const b = h('button', { type: 'button' }, label);
      b.addEventListener('click', () => {
        sort = sort?.col === i ? (sort.dir === 1 ? { col: i, dir: -1 } : null) : { col: i, dir: 1 };
        draw(ctx.vars);
      });
      return h('th', { 'aria-sort': s?.col === i ? (s.dir === 1 ? 'ascending' : 'descending') : undefined }, b);
    });
    box.replaceChildren(
      h('table', { class: 'iu-table' }, h('thead', {}, h('tr', {}, ...head)), h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((v, i) => h('td', { class: typeof v === 'number' ? 'is-num' : undefined }, formatUiValue(v, cols[i].format))))))),
    );
  };
  ctx.bind(draw);
  return box;
}

/** Renders the view into `root`. Returns the state accessor (for tests). */
export function mountExport(root: HTMLElement, payload: ExportPayload): { state: () => Record<string, UiValue> } {
  // The export is a standalone file: the dictionary is part of it (in the app it is loaded on demand, R3-P06).
  if (payload.lang === 'en') registerEnglish(EN);
  if (payload.lang) setLanguage(payload.lang);
  const parsed = parseUiSpec(payload.source);
  if (!parsed.ok) {
    root.replaceChildren(err(parsed.error));
    return { state: () => ({}) };
  }
  const spec = parsed.spec;
  const data = (payload.data ?? {}) as UiVars;
  const updates: Update[] = [];
  const noteEl = h('div', { class: 'iu-note', role: 'status', 'aria-live': 'polite' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctx: Ctx = {
    spec,
    state: { ...spec.state, ...((payload.state ?? {}) as Record<string, UiValue>) },
    vars: {},
    set: (patch) => {
      ctx.state = { ...ctx.state, ...patch };
      refresh();
    },
    reset: () => {
      ctx.state = { ...spec.state };
      refresh();
    },
    bind: (fn) => updates.push(fn),
    note: (text) => {
      noteEl.textContent = text;
      clearTimeout(timer);
      timer = setTimeout(() => (noteEl.textContent = ''), 3000);
    },
  };
  const errors = h('div');
  const refresh = () => {
    const s = uiScope(spec, ctx.state, data);
    ctx.vars = s.vars;
    const first = Object.entries(s.errors)[0];
    errors.replaceChildren(...(first ? [err(`${first[0]}: ${first[1]}`)] : []));
    for (const u of updates) u(ctx.vars);
  };
  const body = h('div', { class: 'iu-body' }, spec.description ? h('div', { class: 'iu-desc' }, spec.description) : null, errors, ...nodes(spec.body, ctx), noteEl);
  root.replaceChildren(body);
  refresh();
  return { state: () => ctx.state };
}

// Started by the exported page.
if (typeof document !== 'undefined') {
  const payload = document.getElementById('vault-export');
  const root = document.getElementById('vault-root');
  if (payload && root) mountExport(root, JSON.parse(payload.textContent ?? '{}') as ExportPayload);
}
