/**
 * ```html blocks that are a whole page (2.20): some models (qwen) write their mini app as ```html instead of
 * ```vault-app. Such a block stays code, with an offer to open it as a mini app – it never runs on its own.
 */

export type HtmlPart = { kind: 'md'; text: string } | { kind: 'page'; source: string };

/** A complete page or an app for the sandbox: a doctype, an <html> element or the `vault.` interface. */
export const isHtmlPage = (source: string) => /<!doctype\s+html|<html[\s>]|\bvault\.(send|state|data|theme)\b/i.test(source);

/** Markdown split at its finished ```html blocks that are pages; anything else (also unfinished blocks) stays Markdown. */
export function splitHtmlPages(text: string): HtmlPart[] {
  if (!/^ {0,3}(`{3,}|~{3,})[ \t]*html?\b/im.test(text)) return [{ kind: 'md', text }];
  const lines = text.split('\n');
  const out: HtmlPart[] = [];
  let md: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)/.exec(lines[i]);
    if (!open) {
      md.push(lines[i]);
      continue;
    }
    const fence = open[1];
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
    let j = i + 1;
    while (j < lines.length && !close.test(lines[j])) j++;
    const source = lines.slice(i + 1, j).join('\n');
    if (j < lines.length && /^html?$/i.test(open[2]) && isHtmlPage(source)) {
      if (md.length) out.push({ kind: 'md', text: md.join('\n') });
      md = [];
      out.push({ kind: 'page', source });
    } else md.push(...lines.slice(i, j < lines.length ? j + 1 : j));
    i = j;
  }
  if (md.length) out.push({ kind: 'md', text: md.join('\n') });
  return out;
}
