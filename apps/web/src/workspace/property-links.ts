import { WIKILINK_RE, markdownLinks, parseWikiLink, vaultHref } from '@vault/markdown';

/** A piece of a property value: text, a link into the vault (`[[Note#Teil|Alias]]`, `[x](Note.md)`) or a web address. */
export type PropertyPart = { kind: 'text'; text: string } | { kind: 'link'; text: string; target: string; heading?: string } | { kind: 'url'; text: string; url: string };

const URL_RE = /^(?:https?:\/\/|mailto:)\S+$/i;

/**
 * The links in a text property, like Obsidian shows them (2.19, Q-37): wikilinks anywhere in the value (with their
 * alias or "Note > Heading" as text), a Markdown link or a web address as the whole value. Null without links – the
 * value is shown as it is.
 */
export function propertyParts(value: string): PropertyPart[] | null {
  const trimmed = value.trim();
  if (URL_RE.test(trimmed)) return [{ kind: 'url', text: trimmed, url: trimmed }];
  const md = trimmed.startsWith('[') && trimmed.endsWith(')') ? markdownLinks(trimmed) : [];
  if (md.length === 1 && md[0].from === 0 && md[0].to === trimmed.length && !md[0].embed) {
    const { label, href } = md[0];
    if (/^(?:https?:|mailto:)/i.test(href)) return [{ kind: 'url', text: label || href, url: href }];
    const inVault = vaultHref(href);
    if (inVault?.target) return [{ kind: 'link', text: label || inVault.target, target: inVault.target, ...(inVault.heading ? { heading: inVault.heading } : {}) }];
  }
  const parts: PropertyPart[] = [];
  let at = 0;
  for (const m of value.matchAll(WIKILINK_RE)) {
    const l = parseWikiLink(m as RegExpExecArray);
    if (!l.target && !l.heading) continue;
    if (m.index! > at) parts.push({ kind: 'text', text: value.slice(at, m.index) });
    const shown = l.target.replace(/\.md$/i, '');
    const text = l.alias ?? (l.heading ? (shown ? `${shown} > ${l.heading}` : l.heading) : shown);
    parts.push({ kind: 'link', text, target: l.target, ...(l.heading ? { heading: l.heading } : {}) });
    at = m.index! + m[0].length;
  }
  if (!parts.length) return null;
  if (at < value.length) parts.push({ kind: 'text', text: value.slice(at) });
  return parts;
}

/** The one link a list item is (a chip shown as a link), else null. */
export function singleLink(value: string): Exclude<PropertyPart, { kind: 'text' }> | null {
  const parts = propertyParts(value);
  const links = parts?.filter((p) => p.kind !== 'text' || p.text.trim());
  return links?.length === 1 && links[0].kind !== 'text' ? links[0] : null;
}
