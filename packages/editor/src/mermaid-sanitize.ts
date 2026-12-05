/**
 * Mermaid's SVG before it goes into the page (W1-02, S-97): nothing in it may load from elsewhere. Mermaid sanitizes
 * labels (DOMPurify, strict mode), but lets through what only *loads*: image nodes (`A@{ img: "https://…" }`), `<img>`
 * in HTML labels and `url(https://…)` in styles (`style`/`classDef` lines, `%%{init}%%` themeCSS). The app's CSP allows
 * `img-src https:`, so an answer of the AI could send chat contents out in a URL without any tool or approval.
 *
 * String based (no DOM needed, the parse happens only when the result is put into the page):
 * - elements that fetch are dropped (`<image>`, `<img>`, `<use>`, `<feImage>`, media, frames, `<link>`, `<meta>` …);
 * - `src`/`srcset`/`background`/`poster`/`data` and `on*` attributes go; `href` stays only on `<a>` or as `#fragment`;
 * - CSS in `<style>`, `style` and the presentation attributes that take a url() (`fill`, `stroke`, `filter` …): escapes are
 *   resolved, comments become spaces, and `url(…)` (except `url(#id)`), `image()`, `image-set()`, `src()` and
 *   `@import` are made invalid, so the browser drops the declaration.
 */

const FETCHING = 'image|img|use|feimage|iframe|frame|object|embed|applet|audio|video|source|track|picture|link|meta|base|script|form|input|portal';
const FETCHING_TAG = new RegExp(`</?(?:${FETCHING})\\b[^>]*>`, 'gi');
/** Attributes the browser parses as CSS (the style and SVG's presentation attributes that take a url()). */
const CSS_ATTR = /^(?:style|fill|stroke|filter|mask|clip-path|marker|marker-start|marker-mid|marker-end|cursor|color-profile|background-image|list-style-image|content)$/;
const DROP_ATTR = /^(?:src|srcset|background|poster|data|lowsrc|dynsrc|ping|action|formaction|style-src)$/i;

/** CSS that cannot load anything: escapes resolved, url()/image()/image-set()/src()/@import disarmed. */
export function safeMermaidCss(css: string): string {
  const plain = css
    .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex: string) => {
      const n = parseInt(hex, 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '�';
    })
    .replace(/\\([^\n\r\f])/g, '$1')
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ' ');
  return plain
    .replace(/@import/gi, '@x-import')
    .replace(/url\((?!\s*(?:["']|&quot;|&#0*3[49];)?\s*#)/gi, 'x-url(')
    .replace(/((?:-webkit-)?image-set|image|src)\(/gi, 'x-$1(');
}

function decodeEntities(v: string): string {
  return v.replace(/&(#x[0-9a-f]+|#\d+|quot|apos|amp|lt|gt);?/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    if (k === 'amp') return '&';
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    const n = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });
}

const encodeAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function safeTag(name: string, attrs: string, selfClose: string): string {
  const out: string[] = [];
  const tag = name.toLowerCase();
  for (const m of attrs.matchAll(/([^\s=/>"']+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
    const attr = m[1]!;
    const lower = attr.toLowerCase();
    if (lower.startsWith('on') || DROP_ATTR.test(lower)) continue;
    if (m[2] === undefined) {
      out.push(attr);
      continue;
    }
    const raw = m[2]!;
    let value = decodeEntities(raw.startsWith('"') || raw.startsWith("'") ? raw.slice(1, -1) : raw);
    if (lower === 'href' || lower === 'xlink:href') {
      const v = value.trim();
      if (!v.startsWith('#') && !(tag === 'a' && /^(?:https?:|mailto:)/i.test(v))) continue;
    } else if (CSS_ATTR.test(lower)) value = safeMermaidCss(value);
    out.push(`${attr}="${encodeAttr(value)}"`);
  }
  return `<${name}${out.length ? ' ' + out.join(' ') : ''}${selfClose}>`;
}

/** The SVG of a diagram without anything that would load from elsewhere. */
export function sanitizeMermaidSvg(svg: string): string {
  return svg
    .replace(FETCHING_TAG, '')
    // Inside <svg> a <style> is foreign content: character references count, so they are resolved first.
    .replace(/(<(?:[\w-]+:)?style\b[^>]*>)([\s\S]*?)(<\/(?:[\w-]+:)?style\s*>|$)/gi, (_, open: string, css: string, close: string) => open + safeMermaidCss(decodeEntities(css)).replace(/&/g, '&amp;').replace(/</g, '&lt;') + close)
    .replace(/<([a-zA-Z][\w:.-]*)((?:\s+[^>]*?)?)(\/?)>/g, (_, name: string, attrs: string, slash: string) => safeTag(name, attrs, slash));
}

/**
 * The diagram's source before mermaid draws it (W1-02): mermaid measures labels and loads images in the page while
 * rendering – before `sanitizeMermaidSvg` sees anything. So image nodes lose their `img:` (they become plain boxes
 * with their label), and the lines that are CSS (`classDef`, `style`, `linkStyle`, `%%{init}%%` directives, the YAML
 * front matter) get `safeMermaidCss`. Labels keep their text; HTML in labels is limited by `MERMAID_PURIFY`.
 */
export function safeMermaidSource(source: string): string {
  let src = source;
  // Image nodes: `A@{ img: "https://…", label: "…" }` → `A@{ label: "…" }`.
  for (let i = 0; i < 20; i++) {
    const next = src.replace(/(@\{[^}]*?)\s*\bimg\s*:\s*(?:"[^"]*"|'[^']*'|[^,}\n]*)\s*,?/g, '$1').replace(/(@\{[^}]*?),\s*\}/g, '$1 }');
    if (next === src) break;
    src = next;
  }
  const front = /^\s*---\r?\n[\s\S]*?\r?\n---/.exec(src);
  const head = front ? safeMermaidCss(front[0]) : '';
  const body = (front ? src.slice(front[0].length) : src)
    .split('\n')
    .map((line) => (/^\s*(?:classDef|style|linkStyle|%%)/.test(line) ? safeMermaidCss(line) : line))
    .join('\n');
  return head + body;
}

/** DOMPurify settings for mermaid's labels: nothing that loads (pictures, media, frames, styles, inline style). */
export const MERMAID_PURIFY = {
  FORBID_TAGS: ['img', 'image', 'picture', 'source', 'video', 'audio', 'track', 'iframe', 'object', 'embed', 'link', 'style', 'svg', 'use', 'input', 'form'],
  FORBID_ATTR: ['style', 'srcset', 'background', 'poster'],
};
