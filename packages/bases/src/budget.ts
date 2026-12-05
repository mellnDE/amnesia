import { t } from '@vault/shared';
import { BaseError } from './values.js';

/**
 * Evaluation budget of the formula language (2.24, Q1-01/Q1-02): no formula may crash or block the process – on the
 * server (`/ai/ui-data`, `vault.ai.ask`) nor in the browser. Every evaluated node costs a step, big strings and lists
 * cost extra; results longer than the limits are errors instead of allocations. A view shares one budget for all
 * rows (`viewSteps`), a single formula has `steps`.
 */
export const EVAL_LIMITS = {
  /** Steps of one top-level evaluation (a formula of one row, a filter). */
  steps: 500_000,
  /** Steps of a whole view (all rows, filters, sorting, groups). */
  viewSteps: 5_000_000,
  /** Nesting of the evaluation (calls, lambdas, formula references). */
  depth: 200,
  /** Longest string a formula may produce. */
  stringLength: 1_000_000,
  /** Longest list a formula may produce. */
  listLength: 100_000,
  /** Longest text a regular expression runs on. */
  regexInput: 100_000,
  /** Longest pattern of a regular expression. */
  regexSource: 1_000,
};

let steps = 0;
let viewLeft = Infinity;

/** Starts the budget of a top-level evaluation. */
export function resetSteps(): void {
  steps = 0;
}

/** Charges `n` steps; throws when the formula or the view has used up its budget. */
export function charge(n = 1): void {
  steps += n;
  viewLeft -= n;
  if (steps > EVAL_LIMITS.steps || viewLeft < 0) throw new BaseError(t('Formel zu aufwendig (Rechenbudget erschöpft)'));
}

/** Runs `fn` with one shared step budget (a whole view); restores the outer budget afterwards. */
export function withViewBudget<T>(fn: () => T, budget = EVAL_LIMITS.viewSteps): T {
  const outer = viewLeft;
  viewLeft = budget;
  try {
    return fn();
  } finally {
    viewLeft = outer;
  }
}

/** Extra cost of touching a string of `len` characters (1 step per 256 characters). */
export const stringCost = (len: number) => len >>> 8;
/** Extra cost of touching a list of `len` items (1 step per 16 items). */
export const listCost = (len: number) => len >>> 4;

export function checkString(len: number): void {
  if (len > EVAL_LIMITS.stringLength) throw new BaseError(t('Text zu lang (höchstens {max} Zeichen)', { max: EVAL_LIMITS.stringLength }));
}
export function checkList(len: number): void {
  if (len > EVAL_LIMITS.listLength) throw new BaseError(t('Liste zu lang (höchstens {max} Einträge)', { max: EVAL_LIMITS.listLength }));
}

/**
 * Patterns that can backtrack exponentially in V8 (ReDoS): a repeated group that itself contains an unbounded
 * quantifier (`(a+)+`, `(a*b?)*`), an alternation inside a repeated group whose branches are not plain literals with
 * different first characters (`(a|a)*`, `(\w|\d)+`), and back-references. Conservative by design; Obsidian's own
 * formulas rarely need any of these.
 */
export function unsafeRegex(source: string): boolean {
  if (source.length > EVAL_LIMITS.regexSource) return true;
  /** An open group: does it contain an unbounded quantifier, its alternatives, are they plain literals? */
  interface Group {
    quantified: boolean;
    alternatives: string[];
    current: string;
    plain: boolean;
  }
  const stack: Group[] = [];
  /** An unbounded quantifier at position `i` (*, +, {n,}); bounded ones ({n}, {n,m}, ?) are fine. */
  const unboundedAt = (i: number): boolean => {
    const c = source[i];
    if (c === '*' || c === '+') return true;
    return c === '{' && /^\{\d+,\}/.test(source.slice(i, i + 12));
  };
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    const g = stack[stack.length - 1];
    if (c === '\\') {
      const n = source[i + 1] ?? '';
      // Back-references can make matching NP-hard.
      if (!inClass && (/[1-9]/.test(n) || (n === 'k' && source[i + 2] === '<'))) return true;
      if (g && !inClass) {
        g.plain = false;
        g.current += c + n;
      }
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') {
      inClass = true;
      if (g) g.plain = false;
      continue;
    }
    if (c === '(') {
      stack.push({ quantified: false, alternatives: [], current: '', plain: true });
      // Group modifiers ((?:, (?<name>, lookarounds) are not content.
      const m = /^\(\?(?:<[^>=!]*>|[:=!]|<[=!])/.exec(source.slice(i, i + 64));
      if (m) i += m[0].length - 1;
      continue;
    }
    if (c === ')') {
      const closed = stack.pop();
      if (!closed) continue;
      closed.alternatives.push(closed.current);
      if (unboundedAt(i + 1)) {
        if (closed.quantified) return true;
        if (closed.alternatives.length > 1) {
          if (!closed.plain) return true;
          const firsts = closed.alternatives.map((a) => a.charAt(0).toLowerCase());
          if (firsts.includes('') || new Set(firsts).size !== firsts.length) return true;
        }
      }
      // An unbounded quantifier inside makes every enclosing group "quantified" too.
      if (closed.quantified) for (const o of stack) o.quantified = true;
      const parent = stack[stack.length - 1];
      if (parent) parent.plain = false;
      continue;
    }
    if (c === '|') {
      if (g) {
        g.alternatives.push(g.current);
        g.current = '';
      }
      continue;
    }
    if (unboundedAt(i)) for (const o of stack) o.quantified = true;
    if (g) {
      if (/[.*+?{}^$]/.test(c)) g.plain = false;
      g.current += c;
    }
  }
  return false;
}
