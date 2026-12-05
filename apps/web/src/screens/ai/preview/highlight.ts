import { common, createLowlight } from 'lowlight';

/** Highlighting of code files (the common highlight.js languages, as in @vault/markdown). */
const lowlight = createLowlight(common);

/** Above this, code is shown without colours (highlighting is slow on very large files). */
export const HIGHLIGHT_MAX = 200_000;

interface HastNode {
  type: string;
  value?: string;
  properties?: { className?: string[] | string };
  children?: HastNode[];
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Code as HTML per line (for the line-number gutter): spans open across a line break are closed at its end and opened
 * again on the next line. Only text and `hljs-*` classes come out – everything else is escaped.
 */
export function codeLines(code: string, lang: string): string[] {
  const text = code.replace(/\r\n?/g, '\n');
  if (!lang || text.length > HIGHLIGHT_MAX || !lowlight.registered(lang)) return text.split('\n').map(esc);
  let tree: HastNode;
  try {
    tree = lowlight.highlight(lang, text) as unknown as HastNode;
  } catch {
    return text.split('\n').map(esc);
  }
  const lines: string[] = [];
  let cur = '';
  const open: string[] = [];
  const walk = (nodes: HastNode[] | undefined) => {
    for (const n of nodes ?? []) {
      if (n.type === 'text') {
        const parts = (n.value ?? '').split('\n');
        parts.forEach((p, i) => {
          if (i > 0) {
            lines.push(cur + '</span>'.repeat(open.length));
            cur = open.map((c) => `<span class="${c}">`).join('');
          }
          cur += esc(p);
        });
      } else if (n.type === 'element') {
        const raw = n.properties?.className;
        const cls = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter((c) => /^hljs-[\w-]+$/.test(c)).join(' ');
        open.push(cls);
        cur += `<span class="${cls}">`;
        walk(n.children);
        open.pop();
        cur += '</span>';
      }
    }
  };
  walk(tree.children);
  lines.push(cur);
  return lines;
}
