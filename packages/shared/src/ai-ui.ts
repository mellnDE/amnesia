import { z } from 'zod';
import { t } from './i18n.js';
import { Budget, UI_FORMATS, UiExprError, evalUiExpr, formatUiValue, uiText, uiTruthy, type UiValue, type UiVars } from './ai-ui-expr.js';
import { UI_LEARN_LIMITS as LL, UI_QUIZ_LIMITS as QL, uiCloze, uiQuizAccepted, uiQuizKind, type UiQuizKind, type UiQuizQuestion } from './ai-ui-learn.js';

export * from './ai-ui-expr.js';
export * from './ai-ui-learn.js';

/**
 * Interactive views in answers (2.20, "Intelligent UI"). The model writes them as fenced blocks in its answer:
 * - ```vault-ui: a view as JSON (`UiSpec`) the app builds from its own components – no code of the model runs;
 *   formulas go through the expression language of `ai-ui-expr.ts`.
 * - ```vault-app: a mini app as HTML/CSS/JS, run only in a sandboxed iframe without network (`/api/ai/app-sandbox`).
 * Blocks are numbered in the order they appear in an answer (`index`); their state is kept per index.
 */

export const UI_FENCE = 'vault-ui';
export const APP_FENCE = 'vault-app';

export const UI_LIMITS = {
  /** Characters of one view block / mini app. */
  uiSource: 64_000,
  appSource: 200_000,
  /** Components of a view and their nesting. */
  nodes: 400,
  depth: 10,
  /** JSON of the kept state of one answer (all its blocks). */
  state: 64_000,
  /** Inputs sent back to the model with a question. */
  input: 16_000,
  /** Versions of one block made by "Bearbeiten lassen". */
  versions: 10,
} as const;

/* ---------------- blocks in a text ---------------- */

export type UiSegment = { kind: 'md'; text: string } | { kind: 'ui' | 'app'; source: string; index: number; complete: boolean };

/**
 * The text split into Markdown and view blocks. Fences inside other code blocks are not views; an open fence at the
 * end (still streaming) gives a block with `complete: false`. `start`: number of the first block (blocks of earlier
 * text parts of the same answer).
 */
export function splitUiBlocks(text: string, start = 0): UiSegment[] {
  if (!text.includes(UI_FENCE) && !text.includes(APP_FENCE)) return [{ kind: 'md', text }];
  const lines = text.split('\n');
  const out: UiSegment[] = [];
  let md: string[] = [];
  let index = start;
  const flush = () => {
    if (md.length) out.push({ kind: 'md', text: md.join('\n') });
    md = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/.exec(lines[i]);
    if (!open) {
      md.push(lines[i]);
      continue;
    }
    const fence = open[1];
    const lang = open[2].toLowerCase();
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
    let j = i + 1;
    while (j < lines.length && !close.test(lines[j])) j++;
    let complete = j < lines.length;
    if (lang === UI_FENCE || lang === APP_FENCE) {
      flush();
      let body = lines.slice(i + 1, j);
      {
        // Models sometimes close on the line of the last character (`]}```` or `</html>````): that line ends the block
        // (also when a later code block's fence would otherwise be taken as its end).
        const end = lang === UI_FENCE ? '[\\]}]' : '>';
        const tail = new RegExp(`^(.*${end})[ \\t]*${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
        const k = body.findIndex((l) => tail.test(l));
        if (k >= 0) {
          body = [...body.slice(0, k), tail.exec(body[k])![1]];
          j = i + 1 + k;
          complete = true;
        }
      }
      out.push({ kind: lang === UI_FENCE ? 'ui' : 'app', source: body.join('\n'), index: index++, complete });
    } else md.push(...lines.slice(i, complete ? j + 1 : j));
    i = j;
  }
  flush();
  return out;
}

/** Number of view blocks in a text (to number the blocks of a later text part). */
export const countUiBlocks = (text: string) => splitUiBlocks(text).filter((s) => s.kind !== 'md').length;

/** The text with block `index` replaced by `source` (a new version), or null when there is no such block. */
export function replaceUiBlock(text: string, index: number, source: string): string | null {
  const segs = splitUiBlocks(text);
  const hit = segs.find((s) => s.kind !== 'md' && s.index === index);
  if (!hit || hit.kind === 'md') return null;
  return segs.map((s) => (s.kind === 'md' ? s.text : fenced(s.kind, s === hit ? source : s.source))).join('\n');
}

/** A block as Markdown (for notes, copying, a new version). */
export const fenced = (kind: 'ui' | 'app', source: string) => `\`\`\`${kind === 'ui' ? UI_FENCE : APP_FENCE}\n${source.replace(/\n+$/, '')}\n\`\`\``;

/* ---------------- the view spec ---------------- */

const VAR = z.string().regex(/^[A-Za-z_][\w]{0,63}$/, 'Variablenname ungültig');
/** A value or formula: numbers, booleans, text; text starting with "=" is a formula. */
const val = z.union([z.number(), z.boolean(), z.string().max(4000), z.null()]);
const scalarList = z.array(z.union([z.number(), z.string().max(500), z.boolean(), z.null()])).max(2000);
/** A list given literally or as a formula ("=range(0, 10)"). */
const listVal = z.union([scalarList, z.string().max(4000)]);
const label = z.string().max(300).optional();
const tone = z.enum(['info', 'success', 'warning', 'danger', 'neutral']).optional();
const format = z.enum(UI_FORMATS).optional();
const base = { visible: z.union([z.string().max(2000), z.boolean()]).optional(), id: z.string().max(64).optional() };

export const UI_ICONS = ['calculator', 'chart', 'list', 'check', 'calendar', 'map', 'quiz', 'table', 'clock', 'money', 'heart', 'book', 'target', 'sparkles', 'form'] as const;

export type UiNode =
  | { type: 'stack' | 'row'; children: UiNode[]; visible?: string | boolean }
  | { type: 'grid'; columns?: number; children: UiNode[]; visible?: string | boolean }
  | { type: 'card'; title?: string; children: UiNode[]; visible?: string | boolean }
  | { type: 'tabs'; tabs: { label: string; children: UiNode[] }[]; visible?: string | boolean }
  /** Pages side by side, one shown at a time (swipe, arrows, dots). */
  | { type: 'carousel'; label?: string; children: UiNode[]; visible?: string | boolean }
  | UiLeaf;

const QUIZ_KINDS: Record<string, UiQuizKind> = {
  choice: 'choice', single: 'choice', multiple: 'choice', mc: 'choice', options: 'choice',
  truefalse: 'truefalse', true_false: 'truefalse', tf: 'truefalse', boolean: 'truefalse', bool: 'truefalse', wahrfalsch: 'truefalse',
  input: 'input', text: 'input', type: 'input', typing: 'input', free: 'input', short: 'input', open: 'input', eingabe: 'input',
  order: 'order', sort: 'order', sequence: 'order', ordering: 'order', reihenfolge: 'order',
  match: 'match', matching: 'match', pairs: 'match', zuordnen: 'match', zuordnung: 'match',
  cloze: 'cloze', gap: 'cloze', gaps: 'cloze', fill: 'cloze', fillin: 'cloze', lueckentext: 'cloze', lückentext: 'cloze',
};
const qText = z.union([z.string().max(QL.text), z.number().transform(String)]);

/** Models name the fields of a quiz question in many ways ("q", "text", "correct" …): one shape (2.27: with kinds). */
const quizQuestion = z.preprocess(
  (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    const o = { ...(v as Record<string, unknown>) };
    const kind = o.kind ?? o.type ?? o.format;
    if (typeof kind === 'string') o.kind = QUIZ_KINDS[kind.toLowerCase().replace(/[\s-]/g, '')] ?? o.kind;
    if (typeof o.kind !== 'string' || !Object.values(QUIZ_KINDS).includes(o.kind as UiQuizKind)) delete o.kind;
    // A cloze text with {{gaps}} is the "text"; else "text" is the question.
    const clozeText = [o.text, o.cloze, o.question].find((x) => typeof x === 'string' && /\{\{[^}]+\}\}/.test(x));
    if (clozeText !== undefined && (o.kind === undefined || o.kind === 'cloze')) {
      o.text = clozeText;
      if (o.question === clozeText) delete o.question;
      o.kind = 'cloze';
    }
    o.question ??= o.q ?? (o.kind === 'cloze' ? o.prompt : (o.text ?? o.prompt)) ?? o.title;
    o.answer ??= o.correct ?? o.answers ?? o.solution;
    o.explain ??= o.explanation;
    o.options ??= o.choices;
    o.items ??= o.order ?? o.sequence ?? o.steps;
    o.accept ??= o.alternatives ?? o.accepted;
    if (!o.pairs && o.left && o.right && Array.isArray(o.left) && Array.isArray(o.right)) o.pairs = (o.left as unknown[]).map((l, i) => ({ left: l, right: (o.right as unknown[])[i] }));
    if (Array.isArray(o.pairs))
      o.pairs = (o.pairs as unknown[]).map((p) => {
        if (Array.isArray(p)) return { left: p[0], right: p[1] };
        if (p && typeof p === 'object') {
          const x = p as Record<string, unknown>;
          return { left: x.left ?? x.term ?? x.a ?? x.key, right: x.right ?? x.definition ?? x.b ?? x.value };
        }
        return p;
      });
    if (typeof o.accept === 'string') o.accept = [o.accept];
    if (o.kind !== 'cloze') delete o.text;
    for (const k of ['q', 'type', 'format', 'prompt', 'title', 'correct', 'answers', 'solution', 'explanation', 'choices', 'order', 'sequence', 'steps', 'alternatives', 'accepted', 'cloze', 'left', 'right']) delete o[k];
    if (o.kind === undefined) o.kind = uiQuizKind(o as unknown as UiQuizQuestion);
    if (o.kind === 'cloze') o.question ??= '';
    return o;
  },
  z
    .object({
      kind: z.enum(['choice', 'truefalse', 'input', 'order', 'match', 'cloze']),
      question: z.string().max(1000),
      options: z.array(qText).min(2).max(LL.options).optional(),
      answer: z.union([z.boolean(), z.number(), z.string().max(QL.text), z.array(z.union([z.number().int(), z.string().max(QL.text)])).max(QL.accept)]).optional(),
      accept: z.array(qText).max(QL.accept).optional(),
      tolerance: z.number().min(0).optional(),
      exact: z.boolean().optional(),
      hint: z.string().max(500).optional(),
      items: z.array(qText).min(2).max(QL.items).optional(),
      pairs: z.array(z.object({ left: qText, right: qText })).min(2).max(QL.pairs).optional(),
      text: z.string().max(4000).optional(),
      explain: z.string().max(2000).optional(),
      multiple: z.boolean().optional(),
    })
    .superRefine((q, ctx) => {
      const need = (ok: boolean, message: string) => ok || ctx.addIssue({ code: 'custom', message });
      if (q.kind === 'choice') need(!!q.options && q.answer !== undefined, 'choice braucht options und answer');
      if (q.kind === 'truefalse') need(q.answer !== undefined, 'truefalse braucht answer (true/false)');
      if (q.kind === 'input') need(uiQuizAccepted(q).length > 0, 'input braucht answer (oder accept)');
      if (q.kind === 'order') need(!!q.items, 'order braucht items in der richtigen Reihenfolge');
      if (q.kind === 'match') need(!!q.pairs, 'match braucht pairs [{left,right}]');
      if (q.kind === 'cloze') need(!!q.text && uiCloze(q.text).some((p) => typeof p !== 'string'), 'cloze braucht text mit {{Lücken}}');
      if (q.kind !== 'cloze') need(q.question.trim().length > 0, 'question fehlt');
    }),
);
const listCell = z.union([z.string().max(1000), z.number(), z.boolean(), z.null()]);

const leafSchemas = {
  text: z.object({ type: z.literal('text'), text: z.string().max(20_000), ...base }),
  metric: z.object({ type: z.literal('metric'), label: label, value: val, format, digits: z.number().int().min(0).max(10).optional(), unit: z.string().max(20).optional(), hint: z.string().max(300).optional(), ...base }),
  badge: z.object({ type: z.literal('badge'), text: z.string().max(200), tone, ...base }),
  callout: z.object({ type: z.literal('callout'), text: z.string().max(5000), title: label, tone, ...base }),
  divider: z.object({ type: z.literal('divider'), ...base }),
  slider: z.object({ type: z.literal('slider'), var: VAR, label, min: z.number(), max: z.number(), step: z.number().positive().optional(), unit: z.string().max(20).optional(), format, ...base }),
  number: z.object({ type: z.literal('number'), var: VAR, label, min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional(), unit: z.string().max(20).optional(), ...base }),
  input: z.object({ type: z.literal('input'), var: VAR, label, placeholder: z.string().max(200).optional(), multiline: z.boolean().optional(), ...base }),
  select: z.object({
    type: z.literal('select'),
    var: VAR,
    label,
    options: z.array(z.union([z.string().max(200), z.number(), z.object({ value: z.union([z.string().max(200), z.number()]), label: z.string().max(200) })])).min(1).max(100),
    style: z.enum(['dropdown', 'buttons']).optional(),
    ...base,
  }),
  toggle: z.object({ type: z.literal('toggle'), var: VAR, label: z.string().max(300), ...base }),
  date: z.object({ type: z.literal('date'), var: VAR, label, ...base }),
  rating: z.object({ type: z.literal('rating'), var: VAR, label, max: z.number().int().min(2).max(10).optional(), ...base }),
  checklist: z.object({ type: z.literal('checklist'), var: VAR, label, items: z.array(z.string().max(500)).min(1).max(100), ...base }),
  chart: z.object({
    type: z.literal('chart'),
    kind: z.enum(['line', 'bar', 'area', 'pie', 'scatter']),
    title: label,
    x: listVal.optional(),
    series: z.array(z.object({ label: z.string().max(100).optional(), values: listVal })).min(1).max(8),
    format,
    unit: z.string().max(20).optional(),
    height: z.number().int().min(80).max(600).optional(),
    ...base,
  }),
  table: z.object({
    type: z.literal('table'),
    columns: z.array(z.union([z.string().max(100), z.object({ label: z.string().max(100), key: z.string().max(64).optional(), format })])).min(1).max(20),
    /** Rows: lists of cells, objects by column key, or {cells:[…], visible:"=formula"} for rows shown only sometimes. */
    rows: z.union([z.array(z.union([z.array(val).max(20), z.object({ cells: z.array(val).max(20), visible: z.union([z.string().max(2000), z.boolean()]).optional() }), z.record(z.string(), val)])).max(500), z.string().max(4000)]),
    sortable: z.boolean().optional(),
    ...base,
  }),
  progress: z.object({ type: z.literal('progress'), label, value: val, max: val.optional(), format, ...base }),
  map: z.object({
    type: z.literal('map'),
    markers: z.union([z.array(z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), label: z.string().max(200).optional() })).max(200), z.string().max(4000)]),
    /**
     * Connect the markers in their order and number them 1, 2, 3 … (a trip, a route). `true`/"road": along the roads when
     * the admin set up a routing server (else a straight line), "line": always a straight line (flights, off-road).
     */
    route: z.union([z.boolean(), z.enum(['road', 'line'])]).optional(),
    /** Travel mode of a road route (the admin's default when left out). */
    profile: z.enum(['driving', 'cycling', 'foot']).optional().catch(undefined),
    zoom: z.number().min(1).max(18).optional(),
    height: z.number().int().min(120).max(600).optional(),
    ...base,
  }),
  mermaid: z.object({ type: z.literal('mermaid'), code: z.string().max(20_000), ...base }),
  /** A picture from the vault, this chat or a data: URL – never a foreign address (see `uiImageSource`). */
  image: z.object({ type: z.literal('image'), src: z.string().min(1).max(LL.imageSrc), alt: z.string().trim().min(1).max(300), caption: z.string().max(500).optional(), width: z.number().int().min(40).max(1200).optional(), ...base }),
  /** Questions (choice, true/false, typed, order, match, cloze), checked in the browser – all at once or one at a time (`mode: "step"`); the variable keeps {answers, texts, seen, at, checked, score, total}. `pass`: share that counts as passed (course: lesson done, default 0.6). */
  quiz: z.object({ type: z.literal('quiz'), var: VAR.optional(), title: label, questions: z.array(quizQuestion).min(1).max(LL.questions), shuffle: z.boolean().optional(), mode: z.enum(['all', 'step']).optional(), pass: z.number().min(0).max(1).optional(), ...base }),
  /** Cards to flip; the variable keeps {index, known, unknown, score, total}. */
  flashcard: z.object({
    type: z.literal('flashcard'),
    var: VAR.optional(),
    title: label,
    cards: z.array(z.object({ front: z.string().min(1).max(1000), back: z.string().max(2000) })).min(1).max(LL.cards),
    shuffle: z.boolean().optional(),
    ...base,
  }),
  /**
   * 2.29 (L-4): a code exercise – the task, starting code and tests run in the server's sandbox ("Ausführen" runs the
   * code, "Prüfen" runs it with the tests: passed when they end without an error). The variable keeps {code, passed,
   * checked, score, total} (a passed one counts like a passed quiz: lesson done).
   */
  exercise: z.object({
    type: z.literal('exercise'),
    var: VAR.optional(),
    title: label,
    lang: z.enum(['python', 'javascript', 'bash']).optional().catch('python'),
    task: z.string().max(10_000).optional(),
    code: z.string().max(20_000).optional(),
    tests: z.string().min(1).max(20_000),
    solution: z.string().max(20_000).optional(),
    ...base,
  }),
  /** Countdown, stopwatch or pomodoro; the variable keeps {elapsed, running, startedAt, phase, rounds, done}. */
  timer: z.object({
    type: z.literal('timer'),
    var: VAR.optional(),
    label,
    mode: z.enum(['countdown', 'stopwatch', 'pomodoro']).optional().catch(undefined),
    seconds: z.number().int().min(1).max(LL.timer).optional(),
    pause: z.number().int().min(1).max(LL.timer).optional(),
    sound: z.boolean().optional(),
    ...base,
  }),
  /** An editable list bound to `var`: strings, or objects with typed columns (packing list, plan, decision matrix). */
  list: z.object({
    type: z.literal('list'),
    var: VAR,
    label,
    columns: z
      .array(z.object({ key: z.string().regex(/^[\w-]{1,40}$/), label: z.string().max(100).optional(), type: z.enum(['text', 'number', 'check', 'rating']).optional().catch('text'), max: z.number().int().min(2).max(10).optional() }))
      .min(1)
      .max(LL.listColumns)
      .optional(),
    /** Starting entries when `state` has none. */
    // A formula like "=liste" (models point back at the state the list edits anyway) means: no starting entries.
    items: z.preprocess(
      (v) => (typeof v === 'string' && v.trim().startsWith('=') ? undefined : v),
      z.array(z.union([listCell, z.record(z.string().max(40), listCell), z.array(listCell).max(LL.listColumns)])).max(LL.listItems).optional(),
    ),
    placeholder: z.string().max(200).optional(),
    max: z.number().int().min(1).max(LL.listItems).optional(),
    ...base,
  }),
  button: z.object({
    type: z.literal('button'),
    label: z.string().max(100),
    action: z.enum(['send', 'set', 'reset', 'copy']),
    primary: z.boolean().optional(),
    /** send: the message (template with {{formula}}); default "Eingaben aus „Titel“". */
    message: z.string().max(2000).optional(),
    /** set: new values ("=formula" or plain). */
    set: z.record(VAR, val).optional(),
    /** copy: what is copied (template). */
    text: z.string().max(20_000).optional(),
    ...base,
  }),
} as const;

export type UiLeaf = { [K in keyof typeof leafSchemas]: z.infer<(typeof leafSchemas)[K]> }[keyof typeof leafSchemas];
export type UiLeafType = UiLeaf['type'];
const CONTAINERS = ['stack', 'row', 'grid', 'card', 'tabs', 'carousel'] as const;
export const UI_NODE_TYPES = [...CONTAINERS, ...(Object.keys(leafSchemas) as UiLeafType[])];

export interface UiSpec {
  title?: string;
  icon?: (typeof UI_ICONS)[number];
  description?: string;
  /** Starting values of the inputs (`var`). */
  state: Record<string, UiValue>;
  /** Derived values, evaluated in order ("=formula"); usable like state in later formulas. */
  computed: Record<string, string>;
  body: UiNode[];
  /** Read-only data from the vault (2.20 extra): name → source; rows load in the browser with the viewer's rights. */
  data?: Record<string, UiDataSource>;
}

/* ---------------- data from the vault (2.20 extra) ---------------- */

export const UI_DATA_LIMITS = { sources: 5, rows: 500, props: 30 } as const;

const dataProps = z.array(z.string().trim().min(1).max(100)).max(UI_DATA_LIMITS.props).optional();
const dataLimit = z.number().int().min(1).max(UI_DATA_LIMITS.rows).optional();
const dataVault = z.string().trim().min(1).max(200).optional();
/** A base view (`base`, optional `view`) or a search (`query`: "tag:#x" or words). */
export const uiDataSourceSchema = z.union([
  z.object({ base: z.string().trim().min(1).max(300), view: z.string().trim().max(200).optional(), vault: dataVault, props: dataProps, limit: dataLimit }).strict(),
  z.object({ query: z.string().trim().min(1).max(500), vault: dataVault, props: dataProps, limit: dataLimit }).strict(),
]);
export type UiDataSource = z.infer<typeof uiDataSourceSchema>;
export const uiDataSchema = z
  .record(VAR, uiDataSourceSchema)
  .refine((o) => Object.keys(o).length <= UI_DATA_LIMITS.sources, { message: `Höchstens ${UI_DATA_LIMITS.sources} Datenquellen` });

/** One row: file name (without extension), path and the chosen properties / formula values. */
export type UiDataRow = Record<string, UiValue> & { name: string; path: string };

/** What the server returns for one source (`POST /ai/ui-data`). */
export interface UiDataResult {
  rows: UiDataRow[];
  /** Vault the rows come from. */
  vault: string;
  /** Readable source ("Projekte.base · Offen", "tag:#projekt"). */
  label: string;
  /** More rows matched than were returned. */
  truncated?: boolean;
  /** Notes of a base view left out for read protection (counted on file facts only: path, size, dates). */
  hidden?: number;
  /** The vault has read-protected areas; they are never read. */
  protectedAreas?: boolean;
  error?: string;
}

export const aiUiDataSchema = z.object({ sources: uiDataSchema, vaultId: z.string().max(64).optional() });

/** Road routes for maps of views (2.20, `POST /ai/route`): the stops as [lat, lng] in their order. */
export const UI_ROUTE_LIMITS = { points: 25, geometry: 1000 } as const;
export const aiRouteRequestSchema = z.object({
  points: z.array(z.tuple([z.number().finite().min(-90).max(90), z.number().finite().min(-180).max(180)])).min(2).max(UI_ROUTE_LIMITS.points),
  profile: z.enum(['driving', 'cycling', 'foot']).optional(),
});
export type AiRouteRequest = z.infer<typeof aiRouteRequestSchema>;

/** A road route: the line as [lat, lng] (5 decimals, at most `UI_ROUTE_LIMITS.geometry` points), metres and seconds. */
export interface AiRouteResult {
  geometry: [number, number][];
  distance: number;
  duration: number;
}

/** Data a mini app declares: `<script type="application/json" id="vault-data">{ "name": source }</script>`. */
export function appDataSources(html: string): Record<string, UiDataSource> | null {
  const m = /<script\b(?=[^>]*\bid\s*=\s*["']?vault-data\b)(?=[^>]*\btype\s*=\s*["']?application\/json\b)[^>]*>([\s\S]{0,8000}?)<\/script>/i.exec(html);
  if (!m) return null;
  try {
    const r = uiDataSchema.safeParse(JSON.parse(m[1]));
    return r.success && Object.keys(r.data).length ? r.data : null;
  } catch {
    return null;
  }
}

/** Short note of a view's changed values for a spoken question ("„Sparrechner“: rate=300, jahre=12"). */
export function uiChangeNote(title: string, values: Record<string, unknown>, max = 300): string {
  const show = (v: unknown): string => {
    if (typeof v === 'number') return String(Math.round(v * 1e4) / 1e4);
    if (typeof v === 'string') return v.length > 40 ? `${v.slice(0, 40)}…` : v;
    if (v === null || v === undefined) return '–';
    const s = JSON.stringify(v) ?? '';
    return s.length > 60 ? `${s.slice(0, 60)}…` : s;
  };
  const parts = Object.entries(values)
    .filter(([k]) => !k.startsWith('__'))
    .map(([k, v]) => `${k}=${show(v)}`);
  const text = `„${title.slice(0, 80)}“: ${parts.join(', ')}`;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

const topSchema = z.object({
  title: z.string().max(200).optional(),
  icon: z.enum(UI_ICONS).optional().catch(undefined),
  description: z.string().max(1000).optional(),
  state: z.record(VAR, z.unknown()).optional(),
  // Models also write constants here ("total": 45); they become formulas of themselves.
  computed: z.record(VAR, z.union([z.string().max(4000), z.number(), z.boolean(), z.null()])).optional(),
  body: z.array(z.unknown()).max(UI_LIMITS.nodes),
  data: uiDataSchema.optional(),
});

/** Distance of two words (for "did you mean"). */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

/** JSON as models write it: trailing commas are allowed (removed outside strings). */
function lenientJson(src: string): unknown {
  try {
    return JSON.parse(src);
  } catch (first) {
    let out = '';
    let inStr = false;
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (inStr) {
        out += c;
        if (c === '\\') out += src[++i] ?? '';
        else if (c === '"') inStr = false;
      } else if (c === '"') {
        inStr = true;
        out += c;
      } else if (c === ',') {
        const rest = /^\s*([\]}])/.exec(src.slice(i + 1));
        if (!rest) out += c;
      } else out += c;
    }
    try {
      return JSON.parse(out);
    } catch {
      throw first;
    }
  }
}

/** Line of a position in the text (for JSON errors). */
function lineAt(src: string, pos: number): number {
  return src.slice(0, pos).split('\n').length;
}

export type UiParseResult = { ok: true; spec: UiSpec } | { ok: false; error: string };

/** Reads and checks a ```vault-ui block. Errors are readable sentences (shown on the card and sent with "Reparieren"). */
export function parseUiSpec(source: string): UiParseResult {
  if (source.length > UI_LIMITS.uiSource) return { ok: false, error: t('Die Ansicht ist zu groß (höchstens {n} Zeichen).', { n: UI_LIMITS.uiSource }) };
  let raw: unknown;
  try {
    raw = lenientJson(source);
  } catch (e) {
    const m = /position (\d+)/.exec(String((e as Error).message));
    return { ok: false, error: m ? t('Kein gültiges JSON (Zeile {line}).', { line: lineAt(source, Number(m[1])) }) : t('Kein gültiges JSON.') };
  }
  if (Array.isArray(raw)) raw = { body: raw };
  if (raw && typeof raw === 'object' && Array.isArray((raw as { body?: unknown }).body)) raw = { ...(raw as object), body: liftQuizCards((raw as { body: unknown[] }).body, 0) };
  const top = topSchema.safeParse(raw);
  if (!top.success) return { ok: false, error: issueText(top.error.issues[0], '') };
  let count = 0;
  const node = (v: unknown, path: string, depth: number): UiNode => {
    if (++count > UI_LIMITS.nodes) throw new UiSpecError(t('Zu viele Bausteine (höchstens {n}).', { n: UI_LIMITS.nodes }));
    if (depth > UI_LIMITS.depth) throw new UiSpecError(t('{path}: zu tief verschachtelt.', { path }));
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new UiSpecError(t('{path}: Baustein muss ein Objekt sein.', { path }));
    const o = v as Record<string, unknown>;
    const type = typeof o.type === 'string' ? o.type : '';
    if ((CONTAINERS as readonly string[]).includes(type)) {
      const kids = (k: unknown, p: string) => {
        if (!Array.isArray(k)) throw new UiSpecError(t('{path}: „children“ muss eine Liste sein.', { path: p }));
        return k.map((c, i) => node(c, `${p}.children[${i}]`, depth + 1));
      };
      const visible = typeof o.visible === 'string' || typeof o.visible === 'boolean' ? o.visible : undefined;
      if (type === 'tabs') {
        if (!Array.isArray(o.tabs) || !o.tabs.length || o.tabs.length > 8) throw new UiSpecError(t('{path}: „tabs“ braucht 1 bis 8 Reiter.', { path }));
        return { type, visible, tabs: o.tabs.map((tab, i) => ({ label: String((tab as { label?: unknown })?.label ?? `${i + 1}`).slice(0, 100), children: kids((tab as { children?: unknown })?.children, `${path}.tabs[${i}]`) })) };
      }
      const children = kids(o.children ?? [], path);
      if (type === 'grid') return { type, visible, columns: Math.max(1, Math.min(6, Math.trunc(Number(o.columns) || 2))), children };
      if (type === 'card') return { type, visible, title: typeof o.title === 'string' ? o.title.slice(0, 200) : undefined, children };
      if (type === 'carousel') {
        if (!children.length || children.length > 20) throw new UiSpecError(t('{path}: „carousel“ braucht 1 bis 20 Seiten.', { path }));
        return { type, visible, label: typeof o.label === 'string' ? o.label.slice(0, 200) : undefined, children };
      }
      return { type: type as 'stack' | 'row', visible, children };
    }
    const schema = (leafSchemas as Record<string, z.ZodType>)[type];
    if (!schema) {
      const near = UI_NODE_TYPES.map((n) => [n, distance(type.toLowerCase(), n.toLowerCase())] as const).sort((a, b) => a[1] - b[1])[0];
      throw new UiSpecError(
        type
          ? near && near[1] <= 3
            ? t('{path}: Baustein „{type}“ gibt es nicht. Gemeint war vermutlich „{near}“.', { path, type, near: near[0] })
            : t('{path}: Baustein „{type}“ gibt es nicht.', { path, type })
          : t('{path}: „type“ fehlt.', { path }),
      );
    }
    const r = schema.safeParse(o);
    if (!r.success) throw new UiSpecError(issueText(r.error.issues[0], path));
    const leaf = r.data as UiLeaf;
    // Learning components without a variable get their own (numbered by kind), so their progress is kept too.
    if ((leaf.type === 'quiz' || leaf.type === 'flashcard' || leaf.type === 'timer' || leaf.type === 'exercise') && !leaf.var) {
      auto[leaf.type] = (auto[leaf.type] ?? 0) + 1;
      leaf.var = `__${leaf.type}${auto[leaf.type]}`;
    }
    if (leaf.type === 'list' && leaf.items) lists.push(leaf);
    return leaf;
  };
  const auto: Record<string, number> = {};
  const lists: Extract<UiLeaf, { type: 'list' }>[] = [];
  try {
    const body = top.data.body.map((n, i) => node(n, `body[${i}]`, 1));
    const state: Record<string, UiValue> = {};
    for (const [k, v] of Object.entries(top.data.state ?? {})) state[k] = jsonValue(v);
    // A list's own starting entries count when the state has none.
    for (const l of lists) if (!(l.var in state)) state[l.var] = jsonValue(l.items);
    const computed: Record<string, string> = {};
    for (const [k, v] of Object.entries(top.data.computed ?? {})) computed[k] = typeof v === 'string' ? v : typeof v === 'number' && !Number.isFinite(v) ? 'null' : String(v);
    return { ok: true, spec: { title: top.data.title, icon: top.data.icon, description: top.data.description, state, computed, body, ...(top.data.data && Object.keys(top.data.data).length ? { data: top.data.data } : {}) } };
  } catch (e) {
    if (e instanceof UiSpecError) return { ok: false, error: e.message };
    throw e;
  }
}

class UiSpecError extends Error {}

/**
 * Flashcards a model put among a quiz's questions (2.27, live test with Claude: `{"type":"flashcard","cards":[…]}` as
 * the last "question" made 4 of 5 course quizzes fail) become their own flashcard block right after the quiz.
 */
function liftQuizCards(list: unknown[], depth: number): unknown[] {
  if (depth > UI_LIMITS.depth) return list;
  const out: unknown[] = [];
  for (const n of list) {
    if (!n || typeof n !== 'object' || Array.isArray(n)) {
      out.push(n);
      continue;
    }
    const o = { ...(n as Record<string, unknown>) };
    if (Array.isArray(o.children)) o.children = liftQuizCards(o.children, depth + 1);
    if (Array.isArray(o.tabs)) o.tabs = o.tabs.map((tab) => (tab && typeof tab === 'object' && Array.isArray((tab as { children?: unknown }).children) ? { ...tab, children: liftQuizCards((tab as { children: unknown[] }).children, depth + 1) } : tab));
    if (o.type !== 'quiz' || !Array.isArray(o.questions)) {
      out.push(o);
      continue;
    }
    const isCards = (q: unknown) => !!q && typeof q === 'object' && Array.isArray((q as { cards?: unknown }).cards) && ((q as { type?: unknown }).type === 'flashcard' || (q as { kind?: unknown }).kind === 'flashcard' || !(q as { question?: unknown }).question);
    const cards = o.questions.filter(isCards) as Record<string, unknown>[];
    if (!cards.length) {
      out.push(o);
      continue;
    }
    o.questions = o.questions.filter((q) => !isCards(q));
    if ((o.questions as unknown[]).length) out.push(o);
    out.push({ type: 'flashcard', ...(typeof cards[0].title === 'string' ? { title: cards[0].title } : {}), cards: cards.flatMap((c) => c.cards as unknown[]) });
  }
  return out;
}

function issueText(issue: z.core.$ZodIssue | undefined, prefix: string): string {
  if (!issue) return t('Ungültige Ansicht.');
  const path = [prefix, ...issue.path.map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`))].join('').replace(/^\./, '') || t('Ansicht');
  const field = String(issue.path.at(-1) ?? '');
  if (issue.code === 'invalid_type' && /undefined/.test(issue.message)) return t('{path}: „{field}“ fehlt.', { path, field });
  return t('{path}: {message}', { path, message: issue.message });
}

/** A state value as JSON allows it (no functions; nested values cut to sensible sizes). */
export function jsonValue(v: unknown, depth = 0): UiValue {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.slice(0, 20_000);
  if (depth > 6) return null;
  if (Array.isArray(v)) return v.slice(0, 2000).map((x) => jsonValue(x, depth + 1));
  if (typeof v === 'object') {
    const o: Record<string, UiValue> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 200)) o[k] = jsonValue(x, depth + 1);
    return o;
  }
  return null;
}

/* ---------------- evaluation ---------------- */

/** Whether a value is a formula ("=…"). */
export const isFormula = (v: unknown): v is string => typeof v === 'string' && v.trimStart().startsWith('=');

/** All variables of a view: its state (current values over the starting ones) plus the computed values. */
export function uiScope(spec: UiSpec, state: Record<string, UiValue>, extra: UiVars = {}): { vars: UiVars; errors: Record<string, string> } {
  const vars: UiVars = Object.assign(Object.create(null), extra, spec.state, state);
  const errors: Record<string, string> = {};
  const budget = new Budget();
  for (const [k, f] of Object.entries(spec.computed)) {
    try {
      vars[k] = formula(f.replace(/^\s*=/, ''), vars, budget);
    } catch (e) {
      vars[k] = null;
      errors[k] = e instanceof UiExprError ? e.message : String(e);
    }
  }
  return { vars, errors };
}

/**
 * A formula without its "=". Models mix in template braces: "={{lv}}" is the formula lv, "={{done}} / {{total}}" the
 * text "3 / 10" (a template).
 */
function formula(src: string, vars: UiVars, budget?: Budget): UiValue {
  if (src.includes('{{')) {
    const whole = /^\s*\{\{([\s\S]*?)\}\}\s*$/.exec(src);
    if (whole && !whole[1].includes('{{') && !whole[1].includes('}}')) return evalUiExpr(whole[1].trim(), vars, budget);
    return uiTemplate(src.trim(), vars, (v) => formatUiValue(v));
  }
  return evalUiExpr(src, vars, budget);
}

/** A value or formula of a component, evaluated. */
export function uiEval(v: unknown, vars: UiVars): UiValue {
  if (!isFormula(v)) return (v ?? null) as UiValue;
  return formula(v.trimStart().slice(1), vars);
}

/**
 * A text field of a component (label, unit, title, text, hint …): {{formula}} parts filled in, and a text starting with
 * "=" is one formula whose value is shown ("label":"=nach"). When that formula fails, the text stays as written (it
 * may simply start with "=", like "=== Ergebnis ===").
 */
export function uiLabel(text: string | undefined, vars: UiVars, fmt: (v: UiValue) => string = (v) => formatUiValue(v)): string {
  if (!text) return '';
  if (isFormula(text)) {
    try {
      const v = uiEval(text, vars);
      return typeof v === 'string' ? v : fmt(v);
    } catch {
      return text;
    }
  }
  return uiTemplate(text, vars, fmt);
}

export type UiTableColumn = { label: string; key?: string; format?: (typeof UI_FORMATS)[number] };

/** The columns of a table as objects. */
export const uiTableColumns = (columns: Extract<UiLeaf, { type: 'table' }>['columns']): UiTableColumn[] => columns.map((c) => (typeof c === 'string' ? { label: c } : c));

/**
 * The cells of a table, evaluated (a failing cell is empty). Rows are lists of cells, objects by column key/label, or
 * {cells, visible} – rows whose `visible` is false are left out.
 */
export function uiTableRows(rows: UiValue[], cols: UiTableColumn[], vars: UiVars, max = 500): UiValue[][] {
  const cell = (c: unknown): UiValue => {
    try {
      return uiEval(c, vars);
    } catch {
      return null;
    }
  };
  const out: UiValue[][] = [];
  for (const row of rows) {
    if (out.length >= max) break;
    let r: UiValue = row;
    if (r && typeof r === 'object' && !Array.isArray(r) && !('fn' in r)) {
      const o = r as Record<string, UiValue>;
      const keyed = cols.some((c) => (c.key ?? c.label) === 'visible');
      if (Object.hasOwn(o, 'visible') && !keyed) {
        const vis = o.visible;
        if (vis === false) continue;
        if (typeof vis === 'string') {
          try {
            if (!uiTruthy(uiEval(vis, vars))) continue;
          } catch {
            // A broken condition shows the row.
          }
        }
      }
      if (Array.isArray(o.cells) && Object.hasOwn(o, 'cells')) r = o.cells;
    }
    if (Array.isArray(r)) {
      const list = r;
      out.push(cols.map((_, i) => cell(list[i] ?? null)));
    } else if (r && typeof r === 'object') {
      const o = r as Record<string, UiValue>;
      out.push(cols.map((c) => cell(Object.hasOwn(o, c.key ?? c.label) ? o[c.key ?? c.label] : Object.hasOwn(o, c.label) ? o[c.label] : null)));
    } else out.push(cols.map((_, i) => (i === 0 ? r : null)));
  }
  return out;
}

/** A text with {{formula}} parts filled in (plain values; errors as "⚠"). */
export function uiTemplate(text: string, vars: UiVars, fmt?: (v: UiValue) => string): string {
  if (!text.includes('{{')) return text;
  return text.replace(/\{\{([\s\S]*?)\}\}/g, (_m, src: string) => {
    try {
      const v = evalUiExpr(src.trim(), vars);
      return fmt ? fmt(v) : uiText(v);
    } catch {
      return '⚠';
    }
  });
}

/** The inputs of a view as sent back to the model: state plus computed and shown values, as compact JSON. */
export function uiInputJson(values: Record<string, UiValue>): string {
  const s = JSON.stringify(values, (_k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v));
  return s.length > UI_LIMITS.input ? s.slice(0, UI_LIMITS.input) : s;
}

/* ---------------- data kept with messages ---------------- */

/** What a view sent with a question (shown as a chip instead of the raw text). */
export interface AiUiInput {
  /** Title of the view. */
  title: string;
  /** Short readable line ("10.000 €, 200 €/Monat …"). */
  summary: string;
  /** The answer and block it came from. */
  messageId: string;
  block: number;
  kind: 'ui' | 'app';
}

/** Versions of a block made by "Bearbeiten lassen" (2.20): the sources, the one shown. */
export interface AiUiVersions {
  sources: string[];
  current: number;
  /** What was asked for each version after the first. */
  asks: string[];
}

/** A field of a question to the user (`ask_user`). */
export interface AiAskField {
  id: string;
  label: string;
  type: 'choice' | 'text' | 'number' | 'toggle' | 'date';
  options?: string[];
  multi?: boolean;
  required?: boolean;
  placeholder?: string;
}

/** The model asks the user something before it goes on (tool `ask_user`): shown as a form card until answered. */
export interface AiPendingAsk {
  /** Id of the call (= the step's id). */
  id: string;
  title: string;
  fields: AiAskField[];
  /** Filled in once answered (the card stays, read only). */
  answer?: Record<string, UiValue> | null;
  skipped?: boolean;
}

export const aiAskFieldSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  label: z.string().min(1).max(300),
  type: z.enum(['choice', 'text', 'number', 'toggle', 'date']).catch('text'),
  options: z.array(z.string().max(200)).max(20).optional(),
  multi: z.boolean().optional(),
  required: z.boolean().optional(),
  placeholder: z.string().max(200).optional(),
});

export const aiAskAnswerSchema = z.object({
  callId: z.string().min(1).max(128),
  skipped: z.boolean().optional(),
  values: z.record(z.string().max(40), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.string().max(200)).max(20), z.null()])).optional(),
});

export const aiUiStateSchema = z.object({ block: z.number().int().min(0).max(99), state: z.record(z.string().max(64), z.unknown()).nullable() });

export const aiUiInputSchema = z.object({
  title: z.string().max(200),
  summary: z.string().max(1000),
  messageId: z.string().min(1).max(64),
  block: z.number().int().min(0).max(99),
  kind: z.enum(['ui', 'app']),
});

export const aiUiEditSchema = z.object({ block: z.number().int().min(0).max(99), ask: z.string().trim().min(1).max(2000), modelId: z.string().max(64).optional() });
export const aiUiVersionSchema = z.object({ block: z.number().int().min(0).max(99), current: z.number().int().min(0).max(UI_LIMITS.versions) });
