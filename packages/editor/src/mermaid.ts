import { WidgetType, type EditorView } from '@codemirror/view';
import { t } from '@vault/shared';
import { remeasureContent } from './live-preview.js';
import { MERMAID_PURIFY, safeMermaidSource, sanitizeMermaidSvg } from './mermaid-sanitize.js';

/**
 * Mermaid diagrams (2.19), like Obsidian: ```mermaid blocks as SVG in reading view, embeds and live preview.
 * Mermaid is big (~2 MB): loaded only when a note shows a diagram (dynamic import → own chunks). It runs with
 * `securityLevel: 'strict'` (labels sanitized, no click handlers or scripts); the CSP blocks inline scripts anyway.
 * Colours follow the app theme (light/dark, accent); a theme change draws the diagrams on screen again.
 */

type Mermaid = typeof import('mermaid').default;

let loader: Promise<Mermaid> | null = null;
let configured = '';
/** One render at a time: mermaid keeps global state while rendering. */
let queue: Promise<unknown> = Promise.resolve();
let seq = 0;

const CACHE_MAX = 100;
const cache = new Map<string, { svg: string } | { error: string }>();

function cssVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  // Mermaid computes shades from these: only plain colours (no var(), color-mix()).
  return /^(#[0-9a-f]{3,8}|rgba?\([^()]*\)|hsla?\([^()]*\))$/i.test(v) ? v : fallback;
}

/** The theme for mermaid from the app's colours; its JSON is part of the cache key. */
function themeConfig() {
  // Without data-theme the app follows the system (styles.css: prefers-color-scheme).
  const set = typeof document !== 'undefined' ? document.documentElement.dataset.theme : 'dark';
  const dark = set ? set !== 'light' : !(typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: light)').matches);
  const text = cssVar('--text', dark ? '#dcddde' : '#222228');
  const bg = cssVar('--bg', dark ? '#1e1e24' : '#ffffff');
  const accent = cssVar('--accent', dark ? '#a78bfa' : '#7c3aed');
  return {
    darkMode: dark,
    background: bg,
    primaryColor: cssVar('--bg-elevated', dark ? '#26262e' : '#ffffff'),
    primaryTextColor: text,
    primaryBorderColor: accent,
    secondaryColor: cssVar('--bg-secondary', dark ? '#17171c' : '#f6f6f8'),
    tertiaryColor: cssVar('--bg-hover', dark ? '#2e2e38' : '#ececf1'),
    lineColor: cssVar('--text-muted', dark ? '#a3a3ad' : '#5c5c66'),
    textColor: text,
    mainBkg: cssVar('--bg-elevated', dark ? '#26262e' : '#ffffff'),
    nodeBorder: accent,
    clusterBkg: cssVar('--bg-secondary', dark ? '#17171c' : '#f6f6f8'),
    fontFamily: 'var(--font-text, sans-serif)',
    fontSize: '14px',
  };
}

function load(): Promise<Mermaid> {
  loader ??= import('mermaid').then((m) => m.default);
  return loader;
}

/** SVG of a diagram (cached per source and theme), or the error message. Never throws. */
export async function renderMermaid(source: string): Promise<{ svg: string } | { error: string }> {
  const theme = themeConfig();
  const themeKey = JSON.stringify(theme);
  const key = themeKey + '\n' + source;
  const hit = cache.get(key);
  if (hit) return hit;
  const run = queue.then(async () => {
    const mermaid = await load();
    if (configured !== themeKey) {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        themeVariables: theme,
        // Edge labels on the page's background: the base theme darkens its own shade to black in dark mode.
        themeCSS: `.edgeLabel, .edgeLabel p { background-color: ${theme.background}; } .edgeLabel rect, .labelBkg { fill: ${theme.background}; background-color: ${theme.background}; opacity: 1; }`,
        maxTextSize: 50_000,
        maxEdges: 1000,
        // W1-02 (S-97): a diagram's `%%{init}%%` must not set its own CSS, theme values or fonts (themeCSS took
        // `url(https://…)`), nor loosen the sanitizer; mermaid's own secure keys stay.
        dompurifyConfig: MERMAID_PURIFY,
        secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'themeCSS', 'themeVariables', 'fontFamily', 'altFontFamily', 'dompurifyConfig'],
      });
      configured = themeKey;
    }
    const id = `vault-mermaid-${++seq}`;
    try {
      const { svg } = await mermaid.render(id, safeMermaidSource(source));
      // Nothing in the picture may load from elsewhere (image nodes, <img> labels, url() in styles; W1-02).
      return { svg: sanitizeMermaidSvg(svg) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    } finally {
      // A failed render may leave its scratch element behind.
      document.getElementById(id)?.remove();
      document.getElementById('d' + id)?.remove();
    }
  });
  queue = run.catch(() => undefined);
  const out = await run.catch((e) => ({ error: e instanceof Error ? e.message : String(e) }));
  cache.set(key, out);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return out;
}

/** Elements showing a diagram: drawn again when the theme changes. */
const shown = new Map<HTMLElement, string>();
let observer: MutationObserver | null = null;

function watchTheme() {
  if (observer || typeof MutationObserver === 'undefined') return;
  let last = JSON.stringify(themeConfig());
  // `style` on <html> changes often (sidebar widths while dragging): draw again only when the colours changed.
  const check = () => {
    const now = JSON.stringify(themeConfig());
    if (now === last) return;
    last = now;
    for (const [el, src] of shown) {
      if (!el.isConnected) shown.delete(el);
      else void draw(el, src);
    }
  };
  observer = new MutationObserver(check);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-app-theme', 'data-color-scheme', 'style', 'class'] });
  // The system switching between light and dark (theme "system").
  if (typeof matchMedia !== 'undefined') matchMedia('(prefers-color-scheme: dark)').addEventListener('change', check);
}

async function draw(el: HTMLElement, source: string, done?: () => void) {
  const out = await renderMermaid(source);
  if (!el.isConnected && !el.dataset.mermaidPending) return;
  delete el.dataset.mermaidPending;
  el.classList.toggle('mermaid-error', 'error' in out);
  if ('svg' in out) {
    // Mermaid output in strict mode (sanitized by mermaid itself), without anything that loads (sanitizeMermaidSvg).
    el.innerHTML = out.svg;
  } else {
    const msg = document.createElement('div');
    msg.className = 'mermaid-error-message';
    msg.textContent = t('Mermaid-Diagramm fehlerhaft: {error}', { error: out.error.split('\n')[0] });
    const pre = document.createElement('pre');
    pre.textContent = source;
    el.replaceChildren(msg, pre);
  }
  done?.();
}

/** Draws `source` into `el` (async); `done` after drawing (e.g. let CodeMirror measure the new height). */
export function mountMermaid(el: HTMLElement, source: string, done?: () => void): void {
  el.classList.add('mermaid-diagram');
  el.dataset.mermaidPending = '1';
  el.setAttribute('role', 'img');
  el.setAttribute('aria-label', t('Mermaid-Diagramm'));
  if (shown.size > 50) for (const old of shown.keys()) if (!old.isConnected && !old.dataset.mermaidPending) shown.delete(old);
  shown.set(el, source);
  watchTheme();
  void draw(el, source, done);
}

/** Reading view and embeds: every ```mermaid block under `root` becomes its diagram. */
export function renderMermaidIn(root: HTMLElement): void {
  for (const code of root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')) {
    const pre = code.parentElement!;
    const box = document.createElement('div');
    // Keeps the source line (switching between reading and editing keeps the place).
    const line = code.dataset.line ?? pre.dataset.line;
    if (line) box.dataset.line = line;
    pre.replaceWith(box);
    mountMermaid(box, code.textContent ?? '');
  }
}

export class MermaidWidget extends WidgetType {
  constructor(
    readonly source: string,
    /** Where a click puts the cursor (first line of the code). */
    readonly at: number,
  ) {
    super();
  }
  eq(other: MermaidWidget) {
    return other.source === this.source && other.at === this.at;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement('div');
    dom.className = 'cm-mermaid-block';
    dom.title = t('Klicken zum Bearbeiten');
    mountMermaid(dom, this.source, () => remeasureContent(view));
    dom.addEventListener('mousedown', (e) => {
      e.preventDefault();
      view.dispatch({ selection: { anchor: Math.min(this.at, view.state.doc.length) } });
      view.focus();
    });
    return dom;
  }
  destroy(dom: HTMLElement) {
    shown.delete(dom);
    delete dom.dataset.mermaidPending;
  }
  ignoreEvent() {
    return true;
  }
  get estimatedHeight() {
    return 200;
  }
}
