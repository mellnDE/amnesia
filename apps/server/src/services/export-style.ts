/** Stylesheet embedded into HTML / PDF exports. */
export const EXPORT_CSS = `
:root { color-scheme: light; --text: #1f2328; --muted: #59636e; --accent: #7c3aed; --border: #d1d9e0; --code: #f6f8fa; }
* { box-sizing: border-box; }
body { margin: 0; font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; color: var(--text); background: #fff; }
main { max-width: 780px; margin: 0 auto; padding: 40px 24px 80px; }
body.print main { max-width: none; padding: 0; }
.export-nav { max-width: 780px; margin: 0 auto; padding: 16px 24px 0; font-size: 14px; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.6em 0 0.6em; }
h1 { font-size: 2em; } h2 { font-size: 1.5em; } h3 { font-size: 1.25em; }
.note-title { margin-top: 0; }
section.note + section.note { break-before: page; margin-top: 48px; }
a { color: var(--accent); text-decoration: none; }
a.internal-link.is-unresolved { opacity: .6; }
a.tag { background: color-mix(in srgb, var(--accent) 12%, transparent); padding: 1px 8px; border-radius: 999px; font-size: .85em; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .88em; background: var(--code); padding: .15em .35em; border-radius: 4px; }
pre { background: var(--code); padding: 14px 16px; border-radius: 8px; overflow: auto; }
pre code { background: none; padding: 0; }
blockquote { margin: 1em 0; padding: 0 1em; color: var(--muted); border-left: 3px solid var(--border); }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid var(--border); padding: 6px 12px; }
img { max-width: 100%; }
mark { background: #fff3a3; padding: 0 2px; }
mark[style] { color: #1c1c1c; }
mark.hl-red { background: rgba(239, 68, 68, .35); }
mark.hl-orange { background: rgba(249, 115, 22, .35); }
mark.hl-yellow { background: rgba(250, 204, 21, .35); }
mark.hl-green { background: rgba(34, 197, 94, .35); }
mark.hl-blue { background: rgba(59, 130, 246, .35); }
mark.hl-purple { background: rgba(168, 85, 247, .35); }
p { margin: 0 0 .85em; }
ul, ol { margin: 0 0 .85em; padding-left: 1.6em; }
li + li { margin-top: .1em; }
li > p { margin: 0; }
li > ul, li > ol { margin: .1em 0 0; }
ul > li.task-list-item { list-style: none; }
li.task-list-item > input, li.task-list-item > p > input { margin: 0 .45em 0 -1.35em; }
ol > li.task-list-item > input { margin-left: 0; }
.base-embed { display: block; border: 1px dashed var(--border); border-radius: 6px; padding: 8px 12px; color: var(--muted); font-size: .9em; margin: 1em 0; }
hr { border: 0; border-top: 1px solid var(--border); margin: 2em 0; }
.callout { border: 1px solid var(--border); border-left: 4px solid var(--accent); border-radius: 6px; padding: 10px 14px; margin: 1em 0; background: color-mix(in srgb, var(--accent) 5%, transparent); }
.callout-title { font-weight: 600; margin-bottom: 4px; }
.callout[data-callout="warning"], .callout[data-callout="caution"] { border-left-color: #d97706; }
.callout[data-callout="danger"], .callout[data-callout="error"], .callout[data-callout="bug"] { border-left-color: #dc2626; }
.callout[data-callout="tip"], .callout[data-callout="success"], .callout[data-callout="check"] { border-left-color: #059669; }
.callout[data-callout="info"], .callout[data-callout="note"] { border-left-color: #2563eb; }
.embed-note { display: block; border-left: 2px solid var(--accent); padding-left: 14px; margin: 1em 0; }
.embed-title { font-weight: 600; display: block; }
ul.index li { margin: 4px 0; }
.hljs-keyword, .hljs-selector-tag, .hljs-built_in { color: #cf222e; }
.hljs-string, .hljs-attr { color: #0a3069; }
.hljs-comment { color: #6e7781; font-style: italic; }
.hljs-number, .hljs-literal { color: #0550ae; }
.hljs-title, .hljs-function { color: #8250df; }
@media print { a { color: inherit; } }
`;
