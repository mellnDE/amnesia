import { BaseError } from './values.js';

import { t as tr } from '@vault/shared';

/** AST of the bases expression language – the same grammar as Obsidian (no ternary, no object literals). */
export type Node =
  | { t: 'lit'; v: null | boolean | number | string }
  | { t: 'id'; name: string }
  | { t: 'list'; items: Node[] }
  | { t: 'regex'; source: string; flags: string }
  | { t: 'un'; op: '!' | '-'; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'mem'; obj: Node; name: string }
  | { t: 'idx'; obj: Node; index: Node }
  | { t: 'call'; callee: Node; args: Node[] };

type Tok =
  | { k: 'num'; v: number }
  | { k: 'str'; v: string }
  | { k: 'id'; v: string }
  | { k: 'regex'; source: string; flags: string }
  | { k: 'op'; v: string }
  | { k: 'eof' };

const OPS = ['==', '!=', '<=', '>=', '&&', '||', '<', '>', '+', '-', '*', '/', '%', '!', '(', ')', '[', ']', ',', '.'];
const ID_START = /[\p{L}_$]/u;
const ID_PART = /[\p{L}\p{N}_$]/u;

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const valueEnded = () => {
    const last = out[out.length - 1];
    if (!last) return false;
    if (last.k === 'num' || last.k === 'str' || last.k === 'id' || last.k === 'regex') return true;
    return last.k === 'op' && (last.v === ')' || last.v === ']');
  };
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ k: 'num', v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const n = src[j + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new BaseError(tr('Zeichenkette nicht abgeschlossen'));
      out.push({ k: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (c === '/' && !valueEnded()) {
      let j = i + 1;
      let inClass = false;
      while (j < src.length && (src[j] !== '/' || inClass)) {
        if (src[j] === '\\') j++;
        else if (src[j] === '[') inClass = true;
        else if (src[j] === ']') inClass = false;
        j++;
      }
      if (j >= src.length) throw new BaseError(tr('Regulärer Ausdruck nicht abgeschlossen'));
      const flags = /^[gimsuy]*/.exec(src.slice(j + 1))![0];
      out.push({ k: 'regex', source: src.slice(i + 1, j), flags });
      i = j + 1 + flags.length;
      continue;
    }
    if (ID_START.test(c)) {
      let j = i + 1;
      while (j < src.length && ID_PART.test(src[j])) j++;
      out.push({ k: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new BaseError(tr('Unerwartetes Zeichen „{c}“', { c }));
    out.push({ k: 'op', v: op });
    i += op.length;
  }
  out.push({ k: 'eof' });
  return out;
}

const BINARY: Record<string, number> = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };

class Parser {
  private p = 0;
  constructor(private toks: Tok[]) {}

  private peek(): Tok {
    return this.toks[this.p];
  }
  private next(): Tok {
    return this.toks[this.p++];
  }
  private isOp(v: string) {
    const t = this.peek();
    return t.k === 'op' && t.v === v;
  }
  private expect(v: string) {
    if (!this.isOp(v)) throw new BaseError(tr('„{v}“ erwartet', { v }));
    this.p++;
  }

  parse(): Node {
    const n = this.expr(0);
    if (this.peek().k !== 'eof') throw new BaseError(tr('Unerwartetes Ende des Ausdrucks'));
    return n;
  }

  private expr(min: number): Node {
    let left = this.unary();
    for (;;) {
      const t = this.peek();
      if (t.k !== 'op' || !(t.v in BINARY) || BINARY[t.v] <= min) break;
      this.p++;
      left = { t: 'bin', op: t.v, a: left, b: this.expr(BINARY[t.v]) };
    }
    return left;
  }

  private unary(): Node {
    const t = this.peek();
    if (t.k === 'op' && (t.v === '!' || t.v === '-')) {
      this.p++;
      return { t: 'un', op: t.v, a: this.unary() };
    }
    return this.postfix(this.primary());
  }

  private postfix(n: Node): Node {
    for (;;) {
      if (this.isOp('.')) {
        this.p++;
        const t = this.next();
        if (t.k !== 'id') throw new BaseError(tr('Name nach „.“ erwartet'));
        n = { t: 'mem', obj: n, name: t.v };
      } else if (this.isOp('[')) {
        this.p++;
        const index = this.expr(0);
        this.expect(']');
        n = { t: 'idx', obj: n, index };
      } else if (this.isOp('(')) {
        this.p++;
        const args: Node[] = [];
        if (!this.isOp(')')) {
          do args.push(this.expr(0));
          while (this.isOp(',') && this.p++);
        }
        this.expect(')');
        n = { t: 'call', callee: n, args };
      } else return n;
    }
  }

  private primary(): Node {
    const t = this.next();
    switch (t.k) {
      case 'num':
        return { t: 'lit', v: t.v };
      case 'str':
        return { t: 'lit', v: t.v };
      case 'regex':
        return { t: 'regex', source: t.source, flags: t.flags };
      case 'id':
        if (t.v === 'true') return { t: 'lit', v: true };
        if (t.v === 'false') return { t: 'lit', v: false };
        if (t.v === 'null') return { t: 'lit', v: null };
        return { t: 'id', name: t.v };
      case 'op':
        if (t.v === '(') {
          const n = this.expr(0);
          this.expect(')');
          return n;
        }
        if (t.v === '[') {
          const items: Node[] = [];
          if (!this.isOp(']')) {
            do {
              if (this.isOp(']')) break;
              items.push(this.expr(0));
            } while (this.isOp(',') && this.p++);
          }
          this.expect(']');
          return { t: 'list', items };
        }
        throw new BaseError(tr('Unerwartetes „{v}“', { v: t.v }));
      default:
        throw new BaseError(tr('Ausdruck unvollständig'));
    }
  }
}

const cache = new Map<string, Node>();

/** Parses an expression (cached). Throws BaseError with a German message on syntax errors. */
export function parseExpression(src: string): Node {
  let n = cache.get(src);
  if (!n) {
    n = new Parser(lex(src)).parse();
    if (cache.size > 5000) cache.clear();
    cache.set(src, n);
  }
  return n;
}
