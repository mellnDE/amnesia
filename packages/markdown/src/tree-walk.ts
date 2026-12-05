/**
 * Tree walks for the render pipeline, linear in the size of the tree (2.19.1, P7).
 *
 * `unist-util-visit` looks up every node's index with `parent.children.indexOf(node)` and names a function per node
 * (`Object.defineProperty`), and `mdast-util-find-and-replace` looks up the index of every ancestor of every text
 * node the same way: with 20 000 blocks under the root that is quadratic (seconds per note). These walks keep the
 * index while they go and otherwise behave exactly like the originals (same order, same return values: a number
 * continues at that index, `SKIP` does not enter the node's children, `EXIT` ends the walk).
 */

export const CONTINUE = true;
export const SKIP = 'skip';
export const EXIT = false;

export type Visitor = (node: any, index: number | undefined, parent: any) => unknown;
export type Test = string | ((node: any, index: number | undefined, parent: any) => boolean);

/** A walk's answer from below: the walk ended (`EXIT`). */
const ENDED = Symbol('ended');

/** Like `visit` of unist-util-visit (preorder, forwards), with or without a test (a node type or a predicate). */
export function visit(tree: any, test: Test, visitor: Visitor): void;
export function visit(tree: any, visitor: Visitor): void;
export function visit(tree: any, testOrVisitor: Test | Visitor, maybeVisitor?: Visitor): void {
  const visitor = (maybeVisitor ?? testOrVisitor) as Visitor;
  const test = maybeVisitor ? (testOrVisitor as Test) : undefined;
  const type = typeof test === 'string' ? test : undefined;
  const is = typeof test === 'function' ? test : undefined;
  /** The index to go on at (a number the visitor returned), nothing (the next one), or ENDED. */
  const walk = (node: any, index: number | undefined, parent: any): number | undefined | typeof ENDED => {
    let action: unknown;
    let next: number | undefined;
    if (type === undefined ? !is || is(node, index, parent) : node.type === type) {
      const value = visitor(node, index, parent);
      // The visitor's answer as in unist-util-visit: [action, index], an index, or an action.
      if (Array.isArray(value)) {
        action = value[0];
        if (typeof value[1] === 'number') next = value[1];
      } else if (typeof value === 'number') next = value;
      else action = value;
      if (action === EXIT) return ENDED;
    }
    // The node's own children (read after the visitor, which may have replaced them).
    if (node.children && action !== SKIP) {
      let offset = 0;
      while (offset > -1 && offset < node.children.length) {
        const sub = walk(node.children[offset], offset, node);
        if (sub === ENDED) return ENDED;
        offset = sub === undefined ? offset + 1 : sub;
      }
    }
    return next;
  };
  walk(tree, undefined, undefined);
}

type Replace = (...args: any[]) => unknown;

/**
 * Like `findAndReplace` of mdast-util-find-and-replace (the pairs one after another over the whole tree; text inside
 * a node of an `ignore` type stays), for patterns and functions only.
 */
export function findAndReplace(tree: any, pairs: [RegExp, Replace][], options: { ignore?: string[] } = {}): void {
  const ignore = new Set(options.ignore ?? []);
  for (const [find, replace] of pairs) {
    const parents: any[] = [];
    const handler = (node: any, index: number, parent: any): number => {
      let start = 0;
      let change = false;
      let nodes: any[] = [];
      find.lastIndex = 0;
      let match = find.exec(node.value);
      while (match) {
        const position = match.index;
        const matchObject = { index: match.index, input: match.input, stack: [...parents, node] };
        let value = replace(...match, matchObject) as any;
        if (typeof value === 'string') value = value.length > 0 ? { type: 'text', value } : undefined;
        // It wasn’t a match after all: on from the next character.
        if (value === false) find.lastIndex = position + 1;
        else {
          if (start !== position) nodes.push({ type: 'text', value: node.value.slice(start, position) });
          if (Array.isArray(value)) nodes.push(...value);
          else if (value) nodes.push(value);
          start = position + match[0].length;
          change = true;
        }
        if (!find.global) break;
        match = find.exec(node.value);
      }
      if (change) {
        if (start < node.value.length) nodes.push({ type: 'text', value: node.value.slice(start) });
        parent.children.splice(index, 1, ...nodes);
      } else nodes = [node];
      return index + nodes.length;
    };
    const walk = (node: any, ignored: boolean) => {
        parents.push(node);
      let offset = 0;
      while (offset > -1 && offset < node.children.length) {
        const child = node.children[offset];
        if (child.type === 'text') {
                offset = ignored ? offset + 1 : handler(child, offset, node);
          continue;
        }
        if (child.children) walk(child, ignored || ignore.has(child.type));
        offset++;
      }
      parents.pop();
    };
    if (tree.children) walk(tree, ignore.has(tree.type));
  }
}
