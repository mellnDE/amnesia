import { describe, expect, it } from 'vitest';
import { visit as unistVisit } from 'unist-util-visit';
import { findAndReplace as libFindAndReplace } from 'mdast-util-find-and-replace';
import { EditMap } from 'micromark-util-edit-map';
import { Parser, parseFragment, serialize } from 'parse5';
import { renderMarkdown } from '../src/index';
import { findAndReplace, visit, SKIP, EXIT } from '../src/tree-walk';
import { patchMethod, pipelinePatchCalls, pipelinePatches } from '../src/pipeline-patches';

/**
 * 2.19.1 (P7): the render pipeline is linear in the length of a note. Before, 0.8 MB with 20 000 blocks took 5.7 s
 * (reading view, export): unist-util-visit and mdast-util-find-and-replace asked `indexOf` for every node among the
 * blocks under the root, parse5 took its nodes from the front of an array one by one, micromark copied all events per
 * lazy line, vfile-location searched a "\r" to the end of the note from every line. The test counts that work
 * (elements and characters scanned, moved or copied by indexOf/splice/slice) instead of measuring time: a quarter of
 * the note must cost about a quarter of the work (it was a sixteenth).
 */

function note(blocks: number): string {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const words = ['Notiz', 'Projekt', 'heute', 'Idee', 'wichtig', 'und', 'oder', 'mit'];
  const s = (n: number) => Array.from({ length: n }, () => words[Math.floor(rnd() * words.length)]).join(' ');
  const out = ['---', 'tags: [a]', '---', ''];
  for (let i = 0; i < blocks; i++) {
    const r = rnd();
    if (i % 200 === 0) out.push(`## Abschnitt ${i}`);
    else if (r < 0.45) out.push(`${s(2)} [[Ziel ${i % 50}]] ${s(1)} #tag${i % 30} www.example.com/${i}.`);
    else if (r < 0.6) out.push(`- ${s(2)} [[Ziel|Alias]]\n- [ ] Aufgabe ${i}`);
    else if (r < 0.68) out.push(`${s(2)} ==markiert== **fett** [Link](https://example.com/${i}) \`code\` <b>roh</b>`);
    else if (r < 0.72) out.push(`${s(2)} $x^${i % 9}$ ${s(1)}`);
    else if (r < 0.74) out.push(`> [!note] Titel ${i}\n> ${s(2)}`);
    else if (r < 0.75) out.push('```js\nconst a = ' + i + ';\n```');
    else if (r < 0.79) out.push(`${s(2)} %%Kommentar%% ${s(1)} ^block${i}`);
    else out.push(`${s(2)} [md](Ziel%20${i % 9}.md) Fußnote[^${i}]\n\n[^${i}]: Text`);
  }
  return out.join('\n\n') + '\n';
}

const opts = () => ({ path: 'Lang.md', resolve: (t: string) => (t.startsWith('Ziel') ? t.replace(/\.md$/, '') + '.md' : null), assetUrl: (p: string) => '/raw/' + p, readNote: () => null, mathJobs: [] });

/** Elements and characters touched by Array indexOf/splice/slice and String indexOf while rendering `src`. */
function work(src: string): number {
  let n = 0;
  const A = Array.prototype as any;
  const S = String.prototype as any;
  const orig = { indexOf: A.indexOf, splice: A.splice, slice: A.slice, sIndexOf: S.indexOf };
  A.indexOf = function (this: unknown[], ...args: unknown[]) {
    const r = orig.indexOf.apply(this, args);
    n += r === -1 ? this.length : r + 1;
    return r;
  };
  A.splice = function (this: unknown[], start: number, del?: number, ...items: unknown[]) {
    const s = start < 0 ? Math.max(0, this.length + start) : Math.min(start, this.length);
    const d = del === undefined ? this.length - s : Math.max(0, Math.min(del, this.length - s));
    // Removed and inserted elements, and the ones after them that move.
    n += d + items.length + (items.length !== d ? this.length - s - d : 0);
    return orig.splice.apply(this, arguments as any);
  };
  A.slice = function (this: unknown[], ...args: unknown[]) {
    const r = orig.slice.apply(this, args);
    n += r.length;
    return r;
  };
  S.indexOf = function (this: string, search: string, from?: number) {
    const r = orig.sIndexOf.call(this, search, from);
    const f = Math.max(0, Math.min(from ?? 0, this.length));
    n += r === -1 ? this.length - f : r - f + 1;
    return r;
  };
  try {
    renderMarkdown(src, opts());
  } finally {
    A.indexOf = orig.indexOf;
    A.splice = orig.splice;
    A.slice = orig.slice;
    S.indexOf = orig.sIndexOf;
  }
  return n;
}

describe('render pipeline in linear time (2.19.1)', () => {
  it('four times the blocks cost about four times the work, not sixteen', () => {
    const small = work(note(1500));
    const large = work(note(6000));
    // Linear: ≈ 4 (measured 4.0); with the quadratic steps it was ≈ 16.
    expect(large / small).toBeLessThan(6);
  }, 120_000);

  it('the library replacements are in place (a library update that drops them or fails their check shows here)', () => {
    expect(pipelinePatches).toEqual({ consume: true, adopt: true });
    const before = { ...pipelinePatchCalls };
    renderMarkdown('- a\n- b\n\nfaul\n\n> z\nfaul\n\nwww.example.com\n\n<b>roh</b>\n\n[x]\n\n[x]: Ziel.md', opts());
    expect(pipelinePatchCalls.consume).toBeGreaterThan(before.consume);
    expect(pipelinePatchCalls.adopt).toBeGreaterThan(before.adopt);
    expect(pipelinePatchCalls.autolinkBlocks).toBeGreaterThan(before.autolinkBlocks);
    expect(pipelinePatchCalls.rootIndex).toBeGreaterThan(before.rootIndex);
  });
});

/** Random trees with the node types the pipeline cares about. */
function tree(seed: number): any {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const types = ['paragraph', 'link', 'heading', 'listItem', 'code', 'emphasis', 'inlineCode'];
  const texts = ['a [[x]] b', '#tag und ==hl==', 'nichts', '[[y|z]] %%k%% c', 'x'];
  const node = (depth: number): any => {
    if (depth > 3 || rnd() < 0.3) return { type: 'text', value: texts[Math.floor(rnd() * texts.length)] };
    const type = types[Math.floor(rnd() * types.length)];
    if (type === 'code' || type === 'inlineCode') return { type, value: '[[c]]' };
    return { type, children: Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => node(depth + 1)) };
  };
  return { type: 'root', children: Array.from({ length: 2 + Math.floor(rnd() * 6) }, () => node(0)) };
}

describe('tree walks behave like unist-util-visit and mdast-util-find-and-replace', () => {
  it('visit: same order, index, parent and answers (skip, continue at an index, exit, replacing nodes)', () => {
    for (let seed = 1; seed < 200; seed++) {
      const run = (impl: (t: any, test: any, v: any) => void) => {
        const t = tree(seed);
        const log: string[] = [];
        let n = 0;
        impl(t, (node: any) => node.type !== 'text', (node: any, index: number | undefined, parent: any) => {
          log.push(`${node.type}@${index}<${parent?.type}`);
          n++;
          if (node.type === 'heading') return SKIP;
          // Replace a list item by a new paragraph and go on after it.
          if (node.type === 'listItem' && parent && index !== undefined) {
            parent.children[index] = { type: 'paragraph', children: [{ type: 'text', value: 'neu' }] };
            return index + 1;
          }
          // Remove an emphasis, go on at its index.
          if (node.type === 'emphasis' && parent && index !== undefined) {
            parent.children.splice(index, 1);
            return index;
          }
          if (n > 40) return EXIT;
          return undefined;
        });
        return JSON.stringify([log, t]);
      };
      expect(run(visit)).toBe(run(unistVisit as any));
    }
  });

  it('findAndReplace: same tree as mdast-util-find-and-replace', () => {
    const pairs = (): any => [
      [/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_: string, a: string, b?: string) => ({ type: 'link', url: a, children: [{ type: 'text', value: b ?? a }] })],
      [/==([^=]+)==/g, (_: string, x: string) => ({ type: 'mark', children: [{ type: 'text', value: x }] })],
      [/(^|\s)#(\w+)/g, (_: string, p: string, tag: string) => [...(p ? [{ type: 'text', value: p }] : []), { type: 'tag', children: [{ type: 'text', value: '#' + tag }] }]],
      [/%%[^%]*%%/g, () => ''],
      [/nichts/g, () => false],
    ];
    for (let seed = 1; seed < 300; seed++) {
      const a = tree(seed);
      const b = tree(seed);
      findAndReplace(a, pairs(), { ignore: ['link', 'inlineCode', 'code'] });
      libFindAndReplace(b, pairs(), { ignore: ['link', 'inlineCode', 'code'] });
      expect(a).toEqual(b);
    }
  });

  it('patchMethod replaces a method only when its check passes (an unknown library version keeps its own)', () => {
    class Lib {
      twice(x: number) {
        return x * 2;
      }
    }
    const fast = function (this: unknown, x: number) {
      return x + x;
    };
    const wrong = function (this: unknown, x: number) {
      return x * 3;
    };
    const proto = Lib.prototype as any;
    const own = proto.twice;
    // Check fails or throws: untouched.
    expect(patchMethod(proto, 'twice', '_own', wrong, (orig) => orig.call(null, 4) === wrong.call(null, 4))).toBe(false);
    expect(patchMethod(proto, 'twice', '_own', fast, () => {
      throw new Error('probe');
    })).toBe(false);
    expect(proto.twice).toBe(own);
    expect(proto._own).toBeUndefined();
    // A check that swaps methods for its probes cannot leave a swapped one behind.
    expect(patchMethod(proto, 'twice', '_own', fast, () => {
      proto.twice = wrong;
      return false;
    })).toBe(false);
    expect(proto.twice).toBe(own);
    // Check passes: replaced, the original kept; a second load leaves it so.
    expect(patchMethod(proto, 'twice', '_own', fast, (orig) => [0, 1, 7].every((x) => orig.call(null, x) === fast.call(null, x)))).toBe(true);
    expect(proto.twice).toBe(fast);
    expect(proto._own).toBe(own);
    expect(patchMethod(proto, 'twice', '_own', fast, () => false)).toBe(true);
    expect(new Lib().twice(5)).toBe(10);
    // No such method: nothing to do.
    expect(patchMethod(proto, 'missing', '_m', fast, () => true)).toBe(false);
  });

  it('EditMap.consume: the same events as micromark’s own', () => {
    const own = (EditMap.prototype as any)._consumeCopyAll;
    expect(typeof own).toBe('function');
    let s = 3;
    const rnd = () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let round = 0; round < 500; round++) {
      const events = Array.from({ length: Math.floor(rnd() * 40) }, (_, i) => ['e', i] as any);
      const edits: [number, number, any[]][] = Array.from({ length: Math.floor(rnd() * 5) }, () => {
        const at = Math.floor(rnd() * (events.length + 1));
        return [at, Math.floor(rnd() * 3), Array.from({ length: Math.floor(rnd() * 3) }, (_, k) => ['n', round * 10 + k])];
      });
      const fast = new EditMap();
      const slow = new EditMap();
      for (const [at, rm, add] of edits) {
        fast.add(at, rm, [...add]);
        slow.add(at, rm, [...add]);
      }
      const a = [...events];
      const b = [...events];
      fast.consume(a);
      own.call(slow, b);
      expect(a).toEqual(b);
    }
  });

  it('parse5 hands over the same tree as one by one (fragments, mis-nested formatting)', () => {
    const proto = (Parser as any).prototype;
    const fast = proto._adoptNodes;
    expect(typeof proto._adoptNodesOneByOne).toBe('function');
    for (const html of ['<p>a</p><p>b</p>'.repeat(50), '<b><p>x</b>y</p>', '<a href=1>a<a href=2>b</a></a>', '<i><b><p>1<p>2</i>3</b>', '<table><td>x</table>', 'text<div>d</div>more']) {
      const a = serialize(parseFragment(html));
      proto._adoptNodes = proto._adoptNodesOneByOne;
      try {
        expect(a).toBe(serialize(parseFragment(html)));
      } finally {
        proto._adoptNodes = fast;
      }
    }
  });
});
