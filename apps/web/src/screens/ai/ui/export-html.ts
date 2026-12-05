import { getLanguage, locale, t } from '@vault/shared';
// The view runtime as its own self-contained script (Vite bundles it like a worker); its text goes into the export.
import runtimeUrl from './export-runtime?worker&url';
import { IS_NATIVE } from '../../../lib/connection';
import { toast, toastError } from '../../../lib/store';
import { buildExportHtml, type ExportTheme } from './export-build';
import type { BlockRef } from './block-actions';

/** What an export needs: no answer (2.23: apps of "Meine Apps" export too). */
export type ExportRef = Pick<BlockRef, 'kind' | 'title' | 'source' | 'state'>;

/** Theme tokens the export carries (light and dark). */
const THEME_VARS = [
  '--bg', '--bg-secondary', '--bg-elevated', '--bg-hover', '--bg-active', '--border', '--text', '--text-muted', '--text-faint', '--accent', '--accent-strong', '--accent-contrast',
  '--accent-text', '--danger', '--success', '--warning', '--code-bg', '--font-ui', '--font-mono', '--radius',
  '--hl-red-solid', '--hl-orange-solid', '--hl-yellow-solid', '--hl-green-solid', '--hl-blue-solid', '--hl-purple-solid',
];

let runtimeText: Promise<string> | null = null;

/** Rules of the app's stylesheets (unreadable sheets are skipped). */
function allRules(): CSSRule[] {
  const out: CSSRule[] = [];
  const walk = (list: CSSRuleList) => {
    for (const r of Array.from(list)) {
      out.push(r);
      if (r instanceof CSSMediaRule || (typeof CSSSupportsRule !== 'undefined' && r instanceof CSSSupportsRule)) walk(r.cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      // cross-origin sheet
    }
  }
  return out;
}

/** var(--x, fallback) resolved against the theme's own values. */
function resolve(v: string, vars: Record<string, string>, depth = 0): string {
  if (depth > 5 || !v.includes('var(')) return v;
  return resolve(
    v.replace(/var\((--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (_m, name: string, fb?: string) => vars[name] ?? fb?.trim() ?? ''),
    vars,
    depth + 1,
  );
}

/**
 * Light and dark tokens: from the theme rules of the stylesheet (`:root` is dark, `[data-theme='light']` light), with
 * the user's own accent (inline on <html>) over both; the theme that shows now takes the computed values.
 */
export function readTheme(): ExportTheme {
  const base: Record<string, string> = {};
  const light: Record<string, string> = {};
  for (const r of allRules()) {
    if (!(r instanceof CSSStyleRule)) continue;
    const sel = r.selectorText.replace(/\s+/g, '');
    const into = sel === ':root' ? base : /^:root\[data-(?:theme|color-scheme)=['"]?light['"]?\]$/.test(sel) ? light : null;
    if (!into) continue;
    for (const name of Array.from(r.style)) if (name.startsWith('--')) into[name] = r.style.getPropertyValue(name).trim();
  }
  const inline: Record<string, string> = {};
  const st = document.documentElement.style;
  for (const name of Array.from(st)) if (name.startsWith('--')) inline[name] = st.getPropertyValue(name).trim();
  const darkAll = { ...base, ...inline };
  const lightAll = { ...base, ...light, ...inline };
  const pick = (all: Record<string, string>) => Object.fromEntries(THEME_VARS.map((k) => [k, resolve(all[k] ?? '', all)]).filter(([, v]) => v));
  const theme = { dark: pick(darkAll), light: pick(lightAll) };
  const cs = getComputedStyle(document.documentElement);
  const now = cs.colorScheme.includes('light') ? theme.light : theme.dark;
  for (const k of THEME_VARS) {
    const v = cs.getPropertyValue(k).trim();
    if (v) now[k] = v;
  }
  return theme;
}

/** The app's own rules of the view cards (so the export looks like the card); top-level ones only. */
function cardCss(): string {
  return allRules()
    .filter((r) => r instanceof CSSStyleRule && !r.parentRule && /\.iu-|\.segmented/.test(r.selectorText) && !/\.ai-|\.markdown-body|\.icon-btn/.test(r.selectorText))
    .map((r) => r.cssText)
    .join('\n');
}

function fileName(title: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || t('Ansicht');
  return `${base}.html`;
}

/** Builds the export file of a view or mini app (also used by the tests through `buildExportHtml`). */
export async function exportHtmlOf(ref: ExportRef): Promise<string> {
  let runtime: string | undefined;
  if (ref.kind === 'ui') {
    runtimeText ??= fetch(runtimeUrl).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
    try {
      runtime = await runtimeText;
    } catch (e) {
      runtimeText = null;
      throw e;
    }
  }
  return buildExportHtml({
    kind: ref.kind,
    title: ref.title,
    source: ref.source,
    state: ref.state,
    runtime,
    theme: readTheme(),
    css: ref.kind === 'ui' ? cardCss() : undefined,
    lang: getLanguage(),
    date: new Date().toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }),
  });
}

/** Exports a view as a standalone HTML file (2.20 extra 6): runs offline, without the server. */
export async function exportBlockHtml(ref: ExportRef): Promise<void> {
  try {
    const html = await exportHtmlOf(ref);
    if (IS_NATIVE) {
      // WebViews cannot save blob downloads.
      await navigator.clipboard.writeText(html);
      toast(t('HTML in die Zwischenablage kopiert'), 'success');
      return;
    }
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName(ref.title);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (e) {
    toastError(e);
  }
}
