/**
 * Vault snippets only style the note (S-231): a vault owner's CSS must not reach the app around it – least of all the
 * AI approval card of a member. The browser parses the snippet (no second parser that could read it differently),
 * every selector is put under the note's containers, and only plain rule types survive. The text that goes into the
 * <style> is serialized by the browser, so it is always balanced: a stray `}` cannot close the scope.
 */
export const SNIPPET_SCOPE = ':where(.editor-host, .reading-view)';

/** Leading parts that mean "the whole page": dropped, the rule then starts at the note (`:root{--x}` sets it there). */
const GLOBAL_HEAD = /^(?:(?::root|html|body|\.theme-dark|\.theme-light|\.app-container|\*)(?![\w-]))+\s*(?:>\s*)?/i;
/** z-index above this is the app's chrome (menus, dialogs, the approval card's panel). */
const MAX_Z = 10;

/** Splits a selector list at top-level commas (not inside `:is(a, b)` or `[x="a,b"]`). */
export function splitSelectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === '\\') {
      i++;
      continue;
    }
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  out.push(list.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * One selector put under the note: `body .x` → `<scope> .x`, `:root` → `<scope>`. null: it would reach beside the
 * note (`body ~ .x` would become `<scope> ~ .x`, the note's siblings).
 */
export function scopeSelector(sel: string): string | null {
  const rest = sel.trim().replace(GLOBAL_HEAD, '');
  if (/^[~+]/.test(rest)) return null;
  return rest ? `${SNIPPET_SCOPE} ${rest}` : SNIPPET_SCOPE;
}

/**
 * How this browser writes the scope back (R5-R26): the check below compares against the browser's own serialization
 * instead of our spelling, so another spacing in `:where(…)` cannot drop every rule. Measured once with a probe rule.
 */
let browserScope: string | null = null;
const scopeAsSerialized = () => {
  if (browserScope !== null) return browserScope;
  browserScope = SNIPPET_SCOPE;
  try {
    const probe = new CSSStyleSheet();
    probe.replaceSync(`${SNIPPET_SCOPE} .x {}`);
    const text = (probe.cssRules[0] as CSSStyleRule | undefined)?.selectorText ?? '';
    if (text.endsWith(' .x') && text.startsWith(':where(')) browserScope = text.slice(0, -3);
  } catch {
    /* no constructable sheets: snippets stay off anyway (fail closed) */
  }
  return browserScope;
};
const scoped = (selectorText: string) => {
  const own = scopeAsSerialized();
  // The scope must stand alone or be followed by a space (descendant or `>` child) – `…)~x`/`…) + x` reach siblings.
  const under = (s: string, p: string) => s === p || (s.startsWith(p) && s[p.length] === ' ' && !/^\s*[~+]/.test(s.slice(p.length)));
  return splitSelectors(selectorText).every((s) => under(s, own) || under(s, SNIPPET_SCOPE));
};

/** What a rule on the note's container itself may set (`:root{}`, `body{}`): colours, fonts, variables – not its box. */
const HOST_OK = /^(--|color$|background|font|line-height$|letter-spacing$|word-spacing$|text-|caret-color$|accent-color$|tab-size$)/;

function cleanDeclarations(style: CSSStyleDeclaration, hostOnly = false) {
  // Only plain positions (a `var(--p)` could stand for `fixed`).
  const pos = style.getPropertyValue('position').trim().toLowerCase();
  if (pos && !/^(static|relative|absolute|inherit|initial|unset|revert)$/.test(pos)) style.removeProperty('position');
  const z = style.getPropertyValue('z-index').trim().toLowerCase();
  if (z && !/^(auto|inherit|initial|unset|revert)$/.test(z) && !(/^[+-]?\d+$/.test(z) && Number.parseInt(z, 10) <= MAX_Z)) style.removeProperty('z-index');
  if (hostOnly) for (const name of Array.from(style)) if (!HOST_OK.test(name)) style.removeProperty(name);
}

/** Walks a rule list: keeps style rules (scoped), @media and @supports (their inside), drops everything else. */
function walk(list: CSSRuleList, owner: { deleteRule(i: number): void }, nested: boolean, hostOnly = false) {
  for (let i = list.length - 1; i >= 0; i--) {
    const rule = list[i] as CSSRule & { selectorText?: string; style?: CSSStyleDeclaration; cssRules?: CSSRuleList };
    if (typeof rule.selectorText === 'string' && rule.style) {
      // Nested rules are relative to `&` and can reach out of it (`:has(&)`, `:not(&)`, `~ x`): not kept.
      if (nested) {
        owner.deleteRule(i);
        continue;
      }
      const parts = splitSelectors(rule.selectorText).map(scopeSelector);
      if (!parts.length || parts.some((p) => p === null)) {
        owner.deleteRule(i);
        continue;
      }
      rule.selectorText = parts.join(', ');
      // A selector the browser refused keeps the old text: away with the rule, never an unscoped one.
      if (!scoped(rule.selectorText)) {
        owner.deleteRule(i);
        continue;
      }
      const isHost = parts.includes(SNIPPET_SCOPE);
      cleanDeclarations(rule.style, isHost);
      if (rule.cssRules) walk(rule.cssRules, rule as unknown as CSSGroupingRule, true, isHost);
    } else if ((typeof CSSMediaRule !== 'undefined' && rule instanceof CSSMediaRule) || (typeof CSSSupportsRule !== 'undefined' && rule instanceof CSSSupportsRule)) {
      walk((rule as CSSGroupingRule).cssRules, rule as CSSGroupingRule, nested, hostOnly);
    } else if (nested && rule.style && typeof rule.selectorText !== 'string' && !rule.cssRules) {
      // Bare declarations inside a style rule after nested rules (CSSNestedDeclarations): like the rule's own.
      cleanDeclarations(rule.style, hostOnly);
    } else {
      // @import, @font-face, @keyframes, @layer, @scope, @container, @property, @page …
      owner.deleteRule(i);
    }
  }
}

/** The snippet as the browser read it, scoped to the note; '' if the browser cannot parse it this way. */
export function scopeSnippetCss(css: string): string {
  if (!css.trim() || typeof CSSStyleSheet === 'undefined') return '';
  let sheet: CSSStyleSheet;
  try {
    sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
  } catch {
    return '';
  }
  walk(sheet.cssRules, sheet, false);
  return Array.from(sheet.cssRules, (r) => r.cssText).join('\n');
}
