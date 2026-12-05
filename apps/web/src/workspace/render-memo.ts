import { renderMarkdown, type RenderOptions } from '@vault/markdown';
import { getLanguage } from '@vault/shared';

/**
 * The last render of a reading view with what it asked its callbacks (R2-P03).
 *
 * The reading view renders again whenever something in the vault changes (tree, contents, protections, vault names,
 * an embedded note loaded) – any of these *may* change how the note looks. For a 5 MB note one render costs ~3 s, and
 * every change by anyone in the vault froze the tab that long. The render only depends on the text, the plain options,
 * the language and the answers of the option callbacks (link resolution, lock checks, asset URLs, embedded notes …).
 * So the memo records every distinct callback call and its answer; the next render with the same text and plain
 * options asks the new callbacks the same questions and reuses the HTML when every answer is the same. The result is
 * exactly what a fresh render would give – only cheaper (one call per distinct question instead of a parse).
 */
export interface RenderMemo {
  readonly text: string;
  /** Plain options, which callbacks exist, the language. */
  readonly key: string;
  /** Distinct callback calls of the render and their answers (first answer per question). */
  readonly calls: Map<string, { name: string; args: unknown[]; out: unknown }>;
  readonly html: string;
}

type Callback = (...args: unknown[]) => unknown;

const argKey = (a: unknown) => (a === undefined ? '\u0001' : a === null ? '\u0002' : typeof a + ':' + String(a));

/** Key of the plain options, or null when an option cannot be compared (an output array like `mathJobs`). */
function optionKey(opts: RenderOptions): string | null {
  const parts: string[] = [getLanguage()];
  for (const [k, v] of Object.entries(opts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (typeof v === 'function') parts.push(k + '()');
    else if (v === undefined || v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') parts.push(k + '=' + argKey(v));
    else return null;
  }
  return parts.join('\u0000');
}

function sameAnswers(memo: RenderMemo, opts: RenderOptions): boolean {
  const fns = opts as unknown as Record<string, Callback>;
  for (const { name, args, out } of memo.calls.values()) if (!Object.is(fns[name](...args), out)) return false;
  return true;
}

/** `renderMarkdown(text, opts)`, reusing `prev` when nothing it depends on changed. */
export function memoRender(prev: RenderMemo | null, text: string, opts: RenderOptions): RenderMemo {
  const key = optionKey(opts);
  if (key === null) return { text, key: '', calls: new Map(), html: renderMarkdown(text, opts) };
  if (prev && prev.key === key && prev.text === text && sameAnswers(prev, opts)) return prev;
  const calls = new Map<string, { name: string; args: unknown[]; out: unknown }>();
  const recorded: Record<string, unknown> = { ...opts };
  for (const [name, f] of Object.entries(opts)) {
    if (typeof f !== 'function') continue;
    recorded[name] = (...args: unknown[]) => {
      const out = (f as Callback)(...args);
      const k = name + '\u0000' + args.map(argKey).join('\u0000');
      if (!calls.has(k)) calls.set(k, { name, args, out });
      return out;
    };
  }
  return { text, key, calls, html: renderMarkdown(text, recorded as RenderOptions) };
}
