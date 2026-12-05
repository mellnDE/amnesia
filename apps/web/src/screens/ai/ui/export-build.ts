import { t } from '@vault/shared';

/**
 * The standalone HTML file of "Als HTML exportieren" (2.20 extra 6), as a pure function: a view gets the vanilla
 * runtime (`export-runtime.ts`) and its spec inlined, a mini app runs in a sandboxed srcdoc frame with the CSP of
 * `/api/ai/app-sandbox`. No network in either: everything is in the one file.
 */

/** CSP of an exported view: only its own inline script and styles, images as data. */
export const EXPORT_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:";

/**
 * CSP of a mini app's frame: `APP_SANDBOX_CSP` of the server without `sandbox` and `frame-ancestors` (not allowed in a
 * meta tag; the frame's sandbox attribute does the former). A test keeps both in step.
 */
export const EXPORT_APP_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** The page around the app's frame: as strict, but it must allow its one srcdoc frame (which inherits this policy). */
const EXPORT_APP_OUTER_CSP = EXPORT_APP_CSP.replace("; frame-src 'none'", '');

export interface ExportTheme {
  light: Record<string, string>;
  dark: Record<string, string>;
}

export interface ExportInput {
  kind: 'ui' | 'app';
  title: string;
  source: string;
  /** Kept state as the card shows it (a view: its values; an app: `{ app }`; vault data under `__data`). */
  state?: Record<string, unknown>;
  /** The view runtime (built JS); needed for views. */
  runtime?: string;
  theme: ExportTheme;
  /** More CSS (the app's own rules of the cards). */
  css?: string;
  lang: 'de' | 'en';
  /** Shown in the footer. */
  date: string;
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** JSON safe inside a <script> element. */
export const scriptJson = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** Script text that cannot end its element early (and without the link to a source map the file does not have). */
const scriptText = (js: string) => js.replace(/\n\/\/# sourceMappingURL=\S*\s*$/, '').replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

/** CSS custom properties of a theme; values that could leave the rule are dropped. */
export function themeCss(vars: Record<string, string>): string {
  return Object.entries(vars)
    .filter(([k, v]) => /^--[\w-]+$/.test(k) && v && !/[;{}<>]/.test(v))
    .map(([k, v]) => `${k}:${v}`)
    .join(';');
}

/** Light by default, dark when the system asks for it. */
const themeBlock = (theme: ExportTheme) => `:root{color-scheme:light;${themeCss(theme.light)}}\n@media (prefers-color-scheme: dark){:root{color-scheme:dark;${themeCss(theme.dark)}}}`;

/** Base styles: enough on their own; the app's card rules (`css`) refine them. */
const BASE_CSS = `*{box-sizing:border-box}[hidden]{display:none!important}
html,body{margin:0;background:var(--bg-secondary,#f6f6f8);color:var(--text,#222);font:14px/1.5 var(--font-ui,system-ui,-apple-system,sans-serif)}
main{max-width:760px;margin:24px auto;padding:0 16px}
.iu-card{padding:14px 16px;border:1px solid var(--border,#ddd);border-radius:14px;background:var(--bg-elevated,#fff)}
.iu-head{display:flex;align-items:center;gap:8px;margin:0 0 10px}.iu-title{font-weight:600;font-size:16px;margin:0}
.iu-body,.iu-stack,.iu-subcard,.iu-tabs>[role=tabpanel]{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-start}
.iu-body>*,.iu-stack>*,.iu-subcard>*,.iu-tabs>[role=tabpanel]>*{flex:1 1 100%;min-width:0}
.iu-body>.iu-metric,.iu-stack>.iu-metric,.iu-subcard>.iu-metric{flex:1 1 140px}.iu-body>.btn,.iu-stack>.btn,.iu-subcard>.btn{flex:0 0 auto}
.iu-flex{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}.iu-flex>*{flex:1 1 140px}.iu-flex>.btn{flex:0 0 auto}
.iu-grid{display:grid;grid-template-columns:repeat(var(--iu-cols,2),minmax(0,1fr));gap:10px}
.iu-subcard,.iu-metric{padding:8px 10px;border:1px solid var(--border,#ddd);border-radius:var(--radius,8px);background:var(--bg-secondary,#f6f6f8)}
.iu-subcard-title{font-weight:600}.iu-metric small{display:block;font-size:12px;color:var(--text-muted,#666)}.iu-metric b{display:block;font-size:18px}
.iu-field{display:grid;grid-template-columns:minmax(96px,150px) minmax(0,1fr);align-items:center;gap:6px 12px}.iu-field.has-out{grid-template-columns:minmax(96px,150px) minmax(0,1fr) minmax(64px,max-content)}
.iu-field-wrap{container-type:inline-size;min-width:0}.iu-flex>.iu-field-wrap{flex-basis:220px}
@container (max-width:400px){.iu-field,.iu-field.has-out{grid-template-columns:minmax(0,1fr) max-content;gap:2px 10px}.iu-field>.iu-label{grid-column:1;grid-row:1}.iu-field>.iu-control{grid-column:1/-1;grid-row:2}.iu-field>.iu-out{grid-column:2;grid-row:1}}
.iu-label,.iu-desc,.iu-hint{color:var(--text-muted,#666)}.iu-out{text-align:right;font-weight:600;white-space:nowrap}
.iu-control input[type=range]{width:100%;accent-color:var(--accent)}
.input{width:100%;max-width:360px;padding:5px 9px;border:1px solid var(--border,#ccc);border-radius:var(--radius,8px);background:var(--bg,#fff);color:var(--text,#222);font:inherit}
.btn{padding:5px 14px;border:1px solid var(--border,#ccc);border-radius:var(--radius,8px);background:var(--bg,#fff);color:var(--text,#222);font:inherit;cursor:pointer}
.btn.primary{background:var(--accent-strong,#6d28d9);border-color:transparent;color:var(--accent-contrast,#fff)}
.segmented{display:inline-flex;gap:2px;padding:2px;border-radius:var(--radius,8px);background:var(--bg-hover,#eee)}.segmented button{border:0;background:none;padding:4px 12px;border-radius:6px;color:var(--text-muted,#666);font:inherit;cursor:pointer}.segmented button.active{background:var(--bg-elevated,#fff);color:var(--text,#222)}
.iu-opts{display:flex;flex-wrap:wrap;gap:6px}.iu-opt{padding:3px 12px;border:1px solid var(--border,#ccc);border-radius:999px;background:none;color:var(--text,#222);font:inherit;cursor:pointer}.iu-opt.is-on{border-color:var(--accent);color:var(--accent-text,var(--accent))}
.iu-toggle{display:flex;align-items:center;justify-content:space-between;gap:12px}.iu-switch{accent-color:var(--accent);width:18px;height:18px}
.iu-rating button{border:0;background:none;font-size:20px;color:var(--text-faint,#999);cursor:pointer}.iu-rating button.is-on{color:var(--warning,#d97706)}
.iu-checklist{list-style:none;margin:0;padding:0;display:grid;gap:4px}.iu-checklist label{display:flex;gap:8px}
.iu-badge{display:inline-block;padding:0 8px;border-radius:999px;font-size:12px;background:var(--bg-hover,#eee)}
.iu-callout{padding:8px 12px;border-radius:var(--radius,8px);border:1px solid var(--border,#ddd)}.iu-callout>b{display:block}
.iu-divider{border:0;border-top:1px solid var(--border,#ddd)}.iu-error{color:var(--danger,#dc2626);font-size:12.5px}
.iu-md p{margin:0 0 .4em}.iu-md ul,.iu-md ol{margin:0 0 .4em;padding-left:1.4em}code,pre{font-family:var(--font-mono,monospace);background:var(--code-bg,#f3f3f6);border-radius:4px}code{padding:0 3px}pre{padding:8px 10px;overflow:auto;margin:0}pre code{padding:0;background:none}
.iu-c1{--iu-color:var(--accent,#7c3aed)}.iu-c2{--iu-color:var(--hl-green-solid,#22c55e)}.iu-c3{--iu-color:var(--hl-orange-solid,#f97316)}.iu-c4{--iu-color:var(--hl-blue-solid,#3b82f6)}.iu-c5{--iu-color:var(--hl-red-solid,#ef4444)}.iu-c6{--iu-color:var(--hl-yellow-solid,#facc15)}.iu-c7{--iu-color:var(--hl-purple-solid,#a855f7)}.iu-c8{--iu-color:var(--text-muted,#666)}
.iu-chart{display:block;width:100%;height:auto}.iu-gridline{stroke:var(--border,#ddd)}.iu-axis{fill:var(--text-faint,#999);font-size:11px}
.iu-line{fill:none;stroke:var(--iu-color);stroke-width:2.5}.iu-area{fill:var(--iu-color);fill-opacity:.16}.iu-point{fill:var(--bg-elevated,#fff);stroke:var(--iu-color);stroke-width:2}.iu-dot,.iu-bar,.iu-slice{fill:var(--iu-color)}.iu-slice{stroke:var(--bg-elevated,#fff);stroke-width:1.5}
.iu-pie{display:flex;flex-wrap:wrap;align-items:center;gap:12px 20px}.iu-pie svg{width:160px;height:160px}.iu-pie-center{fill:var(--text,#222);font-size:13px;font-weight:600}
.iu-legend{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:var(--text-muted,#666)}.iu-pie-legend{list-style:none;margin:0;padding:0;display:grid;gap:4px;flex:1}.iu-pie-legend li{display:flex;gap:4px;align-items:center}.iu-pie-legend span{flex:1}
.iu-legend i,.iu-pie-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;background:var(--iu-color);margin-right:5px}
.iu-table-wrap{overflow:auto;max-height:420px;border:1px solid var(--border,#ddd);border-radius:var(--radius,8px)}.iu-table{width:100%;border-collapse:collapse}.iu-table th,.iu-table td{padding:6px 10px;text-align:left;border-bottom:1px solid var(--border,#ddd)}.iu-table td.is-num{text-align:right}.iu-table th button{border:0;background:none;padding:0;color:inherit;font:inherit;font-weight:600;cursor:pointer}
.iu-progress-head{display:flex;justify-content:space-between;font-size:13px;color:var(--text-muted,#666)}.iu-progress-bar{height:8px;border-radius:999px;background:var(--bg-hover,#eee);overflow:hidden}.iu-progress-bar>div{height:100%;background:var(--accent,#7c3aed)}
.iu-places ul{margin:4px 0 0;padding-left:1.2em}.iu-note{min-height:1.2em;font-size:13px;color:var(--text-muted,#666)}
.icon-btn{min-width:28px;height:28px;padding:0 6px;border:0;border-radius:6px;background:none;color:var(--text-muted,#666);font:inherit;cursor:pointer}.icon-btn:hover:not(:disabled){background:var(--bg-hover,#eee)}.icon-btn:disabled,.btn:disabled{opacity:.5;cursor:default}
.faint{color:var(--text-faint,#999)}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.iu-frame{display:block;width:100%;height:calc(100vh - 150px);min-height:320px;border:1px solid var(--border,#ddd);border-radius:10px;background:var(--bg-secondary,#f6f6f8)}
footer{margin:10px 2px;font-size:12px;color:var(--text-faint,#999)}`;

/** The mini app as the srcdoc of its frame: CSP, theme and a `window.vault` that keeps state in memory only. */
export function appDocument(html: string, opts: { state?: unknown; data?: unknown; theme: ExportTheme }): string {
  const note = t('Im Export nicht verfügbar');
  const noAi = t('vault.ai gibt es im HTML-Export nicht (ohne Server keine KI)');
  const shim = `<script>(function(){
['RTCPeerConnection','webkitRTCPeerConnection','RTCDataChannel'].forEach(function(k){try{delete window[k];window[k]=undefined;}catch(e){}});
var saved=${scriptJson(opts.state ?? null)};
function clone(v){try{return JSON.parse(JSON.stringify(v));}catch(e){return null;}}
function note(){var n=document.getElementById('vault-export-note');if(!n){n=document.createElement('div');n.id='vault-export-note';n.setAttribute('role','status');n.style.cssText='position:fixed;left:50%;bottom:12px;transform:translateX(-50%);padding:6px 12px;border-radius:8px;background:#222;color:#fff;font:13px system-ui,sans-serif;z-index:2147483647';document.body.appendChild(n);}n.textContent=${scriptJson(note)};clearTimeout(n._t);n._t=setTimeout(function(){n.remove();},3000);}
window.vault={data:${scriptJson(opts.data ?? {})},theme:{},ai:{ask:function(){return Promise.reject(new Error(${scriptJson(noAi)}));}},send:function(){note();},state:{get:function(){return clone(saved);},set:function(v){saved=clone(v);}}};
})();</script>`;
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${EXPORT_APP_CSP}"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${themeBlock(opts.theme)}\nhtml,body{margin:0;padding:0;background:transparent;color:var(--text);font:14px/1.5 var(--font-ui,system-ui,-apple-system,sans-serif)}*{box-sizing:border-box}button,input,select,textarea{font:inherit}</style>${shim}`;
  // The CSP must come before the app's own markup: into its <head>, else a head of our own.
  if (/<head[\s>]/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (m) => m + head);
  if (/<html[\s>]/i.test(html)) return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${head}</head>`);
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}

/** The whole export file. */
export function buildExportHtml(input: ExportInput): string {
  const { __data: data, ...rest } = input.state ?? {};
  const title = input.title.trim() || t('Ansicht');
  const foot = `<footer>${escapeHtml(t('Exportiert am {date} · läuft ohne Server und ohne Internet', { date: input.date }))}</footer>`;
  const top = (csp: string, extraCss = '') =>
    `<!doctype html>\n<html lang="${input.lang}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${escapeHtml(title)}</title><style>${themeBlock(input.theme)}\n${BASE_CSS}\n${extraCss.replace(/<\/style/gi, '<\\/style')}</style></head>`;
  const head = `<div class="iu-head"><h1 class="iu-title">${escapeHtml(title)}</h1></div>`;
  if (input.kind === 'app') {
    const doc = appDocument(input.source, { state: (rest as { app?: unknown }).app ?? null, data, theme: input.theme });
    return `${top(EXPORT_APP_OUTER_CSP)}<body><main><div class="iu-card">${head}<iframe class="iu-frame" title="${escapeHtml(title)}" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escapeHtml(doc)}"></iframe></div>${foot}</main></body></html>\n`;
  }
  if (!input.runtime) throw new Error('runtime missing');
  const payload = { kind: 'ui', source: input.source, state: rest, data: data && typeof data === 'object' ? data : undefined, lang: input.lang };
  return `${top(EXPORT_CSP, input.css)}<body><main><div class="iu-card">${head}<div id="vault-root"></div></div>${foot}</main><script type="application/json" id="vault-export">${scriptJson(payload)}</script><script>${scriptText(input.runtime)}</script></body></html>\n`;
}
