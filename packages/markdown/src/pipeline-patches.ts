/**
 * Quadratic spots in libraries of the render pipeline, replaced by code with the same result (2.19.1, P7).
 *
 * - micromark's EditMap (lazy lines after lists and quotes, setext headings, attention) rebuilt the whole event list
 *   for every change – the events before the first change were copied out and back in. With thousands of lists in a
 *   note that is seconds; the events before the first change now stay where they are.
 * - parse5 (rehype-raw) hands the parsed nodes over one by one, each taken from the front of the children array
 *   (`splice(0, 1)` moves all the others): quadratic in the number of blocks. They now move all at once, in order.
 * - remark-gfm's URL/e-mail step looks up every text node's ancestors among their siblings: see
 *   `remarkGfmAutolinkPerBlock`; remark-rehype looks up every top-level block among the others: see
 *   `remarkRehypeLinear`.
 *
 * The two method patches are installed once, when the module loads, and only after a check at that moment: the
 * library's own method and the replacement must give the same result on probe inputs (`patchMethod`). A library
 * version that changed the method (or its data) keeps its own – correct, only slower; `pipelinePatches` says which
 * are in place, and render-linear-2191.test.ts fails then. Not a hash of `toString()` (minifiers of the server and web
 * bundles and micromark's `development` build change the text) and not the package version (neither package exports
 * its package.json, and the version says nothing about the method that was actually loaded).
 */
import { EditMap } from 'micromark-util-edit-map';
import { gfmAutolinkLiteralFromMarkdown } from 'mdast-util-gfm-autolink-literal';
import { Parser, defaultTreeAdapter, parseFragment, serialize } from 'parse5';
import remarkRehype from 'remark-rehype';
import type { Plugin } from 'unified';
import type { Root as MdastRoot } from 'mdast';
import type { Root as HastRoot } from 'hast';

/** Calls of the patched methods and wrappers (tests check that they are in use). */
export const pipelinePatchCalls = { consume: 0, adopt: 0, autolinkBlocks: 0, rootIndex: 0 };

/** Which method patches passed their check and are in place. */
export const pipelinePatches = { consume: false, adopt: false };

/**
 * Replaces `proto[name]` by `replacement` when `same(original)` holds (keeping the original as `proto[keep]`); a
 * check that fails or throws leaves the method alone. True when the replacement is in place (also from before).
 */
export function patchMethod(proto: any, name: string, keep: string, replacement: (...args: any[]) => unknown, same: (original: (...args: any[]) => unknown) => boolean): boolean {
  const original = proto?.[name];
  if (typeof original !== 'function') return false;
  // Loaded twice (bundle chunks, hot reload): already in place.
  if (typeof proto[keep] === 'function' && original !== proto[keep]) return true;
  let ok = false;
  try {
    ok = same(original) === true;
  } catch {
    ok = false;
  }
  // The check may have swapped methods for its probes: the original back in any case.
  proto[name] = original;
  if (!ok) return false;
  proto[keep] = original;
  proto[name] = replacement;
  return true;
}

type EditMapLike = { map: [number, number, unknown[]][]; index: Map<number, unknown> };

function consumeFromFirstChange(this: EditMapLike, events: unknown[]): void {
  pipelinePatchCalls.consume++;
  this.map.sort((a, b) => a[0] - b[0]);
  if (this.map.length === 0) return;
  // As in micromark: from the last change to the first, keep what follows it and its new events, cut the rest …
  let index = this.map.length;
  const vecs: unknown[][] = [];
  while (index > 0) {
    index -= 1;
    vecs.push(events.slice(this.map[index][0] + this.map[index][1]), this.map[index][2]);
    events.length = this.map[index][0];
  }
  // … then append the pieces in order – `events` now holds just what comes before the first change.
  let slice = vecs.pop();
  while (slice) {
    for (const element of slice) events.push(element);
    slice = vecs.pop();
  }
  this.map.length = 0;
  this.index.clear();
}

/**
 * Probe edits for EditMap ([at, remove, number of new events, before?]): one change, several, a removal past the end,
 * two at the same place, insert before, none.
 */
const EDIT_PROBES: [number, number, number, boolean?][][] = [
  [[0, 1, 1]],
  [[2, 0, 2], [5, 2, 0]],
  [[6, 1, 1], [1, 0, 1], [3, 2, 2]],
  [[7, 5, 1]],
  [[2, 1, 1], [2, 0, 1], [2, 1, 1, true]],
  [],
];

/**
 * Events as micromark builds them – `['enter' | 'exit', token, context]` – whose tokens point at each other
 * (`previous`/`next`) and carry index links (`link`, the field a future micromark may shift on edits, see its
 * `shiftLinks` to-do). Every object is numbered, so two runs on two fresh copies can be compared exactly.
 */
function probeEvents(count: number, added: number[]) {
  const ids = new Map<object, number>();
  const id = (o: object | undefined) => (o === undefined ? -1 : (ids.get(o) ?? -2));
  const context = {};
  ids.set(context, 0);
  const tokens: any[] = [];
  const event = (kind: 'enter' | 'exit', i: number) => {
    const token: any = { type: 'chunkText', start: { line: 1, column: i + 1, offset: i }, end: { line: 1, column: i + 2, offset: i + 1 } };
    ids.set(token, ids.size);
    tokens.push(token);
    const e = [kind, token, context];
    ids.set(e, ids.size);
    return e;
  };
  const events = Array.from({ length: count }, (_, i) => event(i % 2 ? 'exit' : 'enter', i));
  // A chain of tokens (previous/next) and of index links two events apart.
  events.forEach((e: any, i) => {
    e[1].previous = events[i - 1]?.[1];
    e[1].next = events[i + 1]?.[1];
    e[1].link = { previous: i >= 2 ? i - 2 : undefined, next: i + 2 < count ? i + 2 : undefined };
  });
  const adds = added.map((n) => Array.from({ length: n }, (_, k) => event(k % 2 ? 'exit' : 'enter', 100 + k)));
  /** The result: which events in which order (by identity), and every token's references and links. */
  const state = () =>
    events.map((e) => (ids.has(e) ? id(e) : 'new')).join(',') +
    '|' +
    tokens.map((t) => `${id(t.previous)}>${id(t.next)}:${t.link?.previous ?? '-'}>${t.link?.next ?? '-'}`).join(',');
  return { events, adds, state };
}

pipelinePatches.consume = patchMethod((EditMap as any).prototype, 'consume', '_consumeCopyAll', consumeFromFirstChange, (original) => {
  // The data the replacement relies on: `map` of [at, remove, add] and `index`, both emptied by consume.
  for (const edits of EDIT_PROBES) {
    const run = (consume: (...args: any[]) => unknown) => {
      const probe = probeEvents(9, edits.map(([, , n]) => n));
      const m: any = new (EditMap as any)();
      edits.forEach(([at, remove, , before], i) => (before ? m.addBefore : m.add).call(m, at, remove, [...probe.adds[i]]));
      consume.call(m, probe.events);
      return { state: probe.state(), m };
    };
    const own = run(original);
    const fast = run(consumeFromFirstChange);
    if (own.state !== fast.state || !Array.isArray(own.m.map) || !(own.m.index instanceof Map)) return false;
    if (own.m.map.length !== 0 || own.m.index.size !== 0 || fast.m.map.length !== 0 || fast.m.index.size !== 0) return false;
  }
  return true;
});

function adoptAllAtOnce(this: any, donor: any, recipient: any): void {
  // Only parse5's own tree adapter (the one rehype-raw uses): its nodes are plain objects with `childNodes`.
  if (this.treeAdapter !== defaultTreeAdapter) return this._adoptNodesOneByOne(donor, recipient);
  pipelinePatchCalls.adopt++;
  for (const child of donor.childNodes.splice(0)) {
    child.parentNode = null;
    defaultTreeAdapter.appendChild(recipient, child);
  }
}

/** Probe HTML for parse5: a fragment of several blocks and the adoption agency (mis-nested formatting, nested links). */
const ADOPT_PROBES = ['<p>a</p>text<div>b<i>c</i></div><!--d-->', '<b><p>x</b>y</p>', '<a href=1>a<a href=2>b</a></a>', '<i><b><p>1<p>2</i>3</b>', '<table><td>x</table>'];

const parse5Proto = (Parser as any).prototype;
pipelinePatches.adopt = patchMethod(parse5Proto, '_adoptNodes', '_adoptNodesOneByOne', adoptAllAtOnce, (original) => {
  for (const html of ADOPT_PROBES) {
    parse5Proto._adoptNodes = original;
    const own = serialize(parseFragment(html));
    // The fallback inside the replacement calls the original by this name.
    parse5Proto._adoptNodesOneByOne = original;
    parse5Proto._adoptNodes = adoptAllAtOnce;
    const fast = serialize(parseFragment(html));
    delete parse5Proto._adoptNodesOneByOne;
    if (own !== fast || !own) return false;
  }
  return true;
});

/** GFM's step that turns bare URLs and e-mail addresses into links (the same function in every remark-gfm). */
const autolinkTransform = gfmAutolinkLiteralFromMarkdown().transforms?.[0];

/**
 * remark plugin, after remark-gfm: its URL/e-mail step on each top-level block on its own. The step runs
 * mdast-util-find-and-replace, which looks up the index of every text node's ancestors among their siblings – the
 * blocks under the root, so quadratic. It changes text inside one block only (the pattern sees one text node, the
 * character before the match in it), so block by block gives the same tree.
 */
export function remarkGfmAutolinkPerBlock(this: any): void {
  if (!autolinkTransform) return;
  const perBlock = (tree: any) => {
    pipelinePatchCalls.autolinkBlocks++;
    for (const child of tree.children) autolinkTransform({ type: 'root', children: [child] } as any);
  };
  const swap = (list: any[]) => {
    for (const ext of list) {
      if (Array.isArray(ext)) swap(ext);
      else if (Array.isArray(ext?.transforms)) ext.transforms = ext.transforms.map((t: unknown) => (t === autolinkTransform ? perBlock : t));
    }
  };
  swap((this.data('fromMarkdownExtensions') as any[] | undefined) ?? []);
}

/**
 * remark-rehype with the index of the top-level blocks at hand: before converting, mdast-util-to-hast walks the tree
 * for link and footnote definitions with unist-util-visit, which asks `parent.children.indexOf(node)` for every node –
 * quadratic among the blocks under the root. While it converts (it only reads the markdown tree), the root's children
 * answer `indexOf` from a map: the same index (each node is in the tree once), found at once.
 */
export const remarkRehypeLinear = function (this: any, options: Record<string, unknown>) {
  const transform = (remarkRehype as any).call(this, options);
  return (tree: any, file: any) => {
    const kids: unknown[] = tree.children;
    let at: Map<unknown, number> | undefined;
    Object.defineProperty(kids, 'indexOf', {
      configurable: true,
      writable: true,
      value(this: unknown[], item: unknown, from?: number) {
        if (from !== undefined || this !== kids || typeof item !== 'object' || item === null) return Array.prototype.indexOf.call(this, item, from);
        if (!at) {
          pipelinePatchCalls.rootIndex++;
          at = new Map();
          kids.forEach((k, i) => {
            if (!at!.has(k)) at!.set(k, i);
          });
        }
        return at.get(item) ?? -1;
      },
    });
    try {
      return transform(tree, file);
    } finally {
      delete (kids as any).indexOf;
    }
  };
} as unknown as Plugin<[Record<string, unknown>], MdastRoot, HastRoot>;
