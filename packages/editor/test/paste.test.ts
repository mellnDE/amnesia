import { describe, expect, it } from 'vitest';
import { parseFragment } from 'parse5';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { armPlainPaste, clipboardFiles, dataUrlToFile, extensionForMime, htmlImageSources, htmlToMarkdown, imageSourcesToFiles, linkOverSelection, MAX_DATA_URL, planPaste, readClipboard, takePlainPaste, type ClipboardLike, type HNode } from '../src/paste';
import { inCode, inFrontmatter } from '../src/index';

/* parse5 stands in for the browser's DOMParser (Node has no DOM). */
type P5 = { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: P5[] };
function toH(nodes: P5[]): HNode[] {
  const out: HNode[] = [];
  for (const n of nodes) {
    if (n.nodeName === '#text') out.push({ type: 'text', value: n.value ?? '' });
    else if (n.tagName) out.push({ type: 'element', tag: n.tagName, attrs: Object.fromEntries((n.attrs ?? []).map((a) => [a.name, a.value])), children: toH(n.childNodes ?? []) });
  }
  return out;
}
const parse = (html: string) => toH((parseFragment(html) as unknown as P5).childNodes ?? []);
const md = (html: string, linkFor?: (path: string, embed: boolean) => string) => htmlToMarkdown(html, parse, linkFor);

/** A fake clipboardData like the browsers deliver it. */
function clip(o: { files?: File[]; items?: File[]; data?: Record<string, string>; types?: string[] }): ClipboardLike {
  return {
    files: o.files ?? [],
    items: [...(o.items ?? []).map((f) => ({ kind: 'file', type: f.type, getAsFile: () => f })), ...Object.keys(o.data ?? {}).map((type) => ({ kind: 'string', type, getAsFile: () => null }))],
    types: o.types ?? Object.keys(o.data ?? {}),
    getData: (f: string) => o.data?.[f] ?? '',
  };
}
const png = (name = 'image.png', bytes = 4) => new File([new Uint8Array(bytes)], name, { type: 'image/png' });
const PIXEL = 'data:image/png;base64,iVBORw0KGgo=';

describe('clipboard files', () => {
  it('takes files that only come as items (WKWebView/Safari leave `files` empty)', () => {
    const f = png();
    expect(clipboardFiles(clip({ items: [f] }))).toEqual([f]);
  });

  it('does not count a file twice when it is in `files` and `items`', () => {
    const a = png('shot.png', 10);
    const sameAgain = png('shot.png', 10);
    const other = new File(['x'], 'notes.txt', { type: 'text/plain' });
    const got = clipboardFiles(clip({ files: [a, other], items: [sameAgain, other] }));
    expect(got).toHaveLength(2);
    expect(got.map((f) => f.name)).toEqual(['shot.png', 'notes.txt']);
  });

  it('ignores string items and missing data', () => {
    expect(clipboardFiles(clip({ data: { 'text/plain': 'hi' } }))).toEqual([]);
    expect(clipboardFiles(null)).toEqual([]);
  });

  it('turns data: images into files, other data: types not', async () => {
    const f = dataUrlToFile(PIXEL)!;
    expect(f.type).toBe('image/png');
    expect(f.size).toBe(8);
    expect(dataUrlToFile('data:text/html,<b>x</b>')).toBeNull();
    const svg = dataUrlToFile('data:image/svg+xml,%3Csvg%2F%3E')!;
    expect(await svg.text()).toBe('<svg/>');
    expect(await imageSourcesToFiles([PIXEL, 'blob:https://x/1'], async () => new Response(new Blob(['x'], { type: 'image/gif' })))).toHaveLength(2);
    expect(await imageSourcesToFiles(['blob:https://x/1'], async () => Promise.reject(new Error('gone')))).toEqual([]);
  });

  it('maps MIME types to file extensions', () => {
    expect(extensionForMime('image/jpeg')).toBe('jpg');
    expect(extensionForMime('image/svg+xml')).toBe('svg');
    expect(extensionForMime('image/png')).toBe('png');
    expect(extensionForMime('image/x-ms-bmp')).toBe('msbmp');
    expect(extensionForMime('')).toBe('bin');
  });
});

describe('HTML → Markdown', () => {
  it('headings, paragraphs, bold, italic, strike, highlight', () => {
    expect(md('<h1>Title</h1><p>Some <strong>bold</strong> and <em>italic</em> and <del>gone</del> and <mark>hi</mark>.</p>').markdown).toBe('# Title\n\nSome **bold** and *italic* and ~~gone~~ and ==hi==.');
  });

  it('keeps spaces outside the markers', () => {
    expect(md('<p>a<b> bold </b>b</p>').markdown).toBe('a **bold** b');
  });

  it('links, autolinks and unsafe links', () => {
    expect(md('<p>See <a href="https://example.com/a">the site</a></p>').markdown).toBe('See [the site](https://example.com/a)');
    expect(md('<p><a href="https://example.com">https://example.com</a></p>').markdown).toBe('https://example.com');
    expect(md('<p><a href="javascript:alert(1)">click</a> <a href="/rel">rel</a></p>').markdown).toBe('click rel');
    expect(md('<p><a href="https://en.wikipedia.org/wiki/A_(b)">wiki</a></p>').markdown).toBe('[wiki](<https://en.wikipedia.org/wiki/A_(b)>)');
  });

  it('lists: nested, ordered with start, task items', () => {
    expect(md('<ul><li>one</li><li>two<ul><li>deep</li></ul></li></ul>').markdown).toBe('- one\n- two\n  - deep');
    expect(md('<ol start="3"><li>c</li><li>d</li></ol>').markdown).toBe('3. c\n4. d');
    expect(md('<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> todo</li></ul>').markdown).toBe('- [x] done\n- [ ] todo');
  });

  it('code: inline and blocks with language', () => {
    expect(md('<p>Use <code>a`b</code> here</p>').markdown).toBe('Use ``a`b`` here');
    expect(md('<pre><code class="language-ts">const a = 1;\n  return a;\n</code></pre>').markdown).toBe('```ts\nconst a = 1;\n  return a;\n```');
  });

  it('tables become GFM tables', () => {
    expect(md('<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>x|y</td></tr><tr><td>2</td></tr></tbody></table>').markdown).toBe('| A | B |\n| --- | --- |\n| 1 | x\\|y |\n| 2 |  |');
  });

  it('images with an external URL; data: images inside text keep only the alt text', () => {
    expect(md('<p>Pic <img src="https://ex.com/a.png" alt="A"> end</p>').markdown).toBe('Pic ![A](https://ex.com/a.png) end');
    expect(md(`<p>Inline <img src="${PIXEL}" alt="tiny"> text</p>`).markdown).toBe('Inline tiny text');
  });

  it('blockquote and horizontal rule', () => {
    expect(md('<blockquote><p>a</p><p>b</p></blockquote><hr><p>c</p>').markdown).toBe('> a\n>\n> b\n\n---\n\nc');
  });

  it('Google Docs: the outer <b style="font-weight:normal"> is no bold, styled spans are', () => {
    const html = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700;">Fett</span><span> und </span><span style="font-style:italic;">kursiv</span></p><ul><li><p>Punkt</p></li></ul></b>';
    expect(md(html).markdown).toBe('**Fett** und *kursiv*\n\n- Punkt');
  });

  it('escapes text that would turn into Markdown', () => {
    expect(md('<p>2 * 3 and [x] and a_b and _x_</p>').markdown).toBe('2 \\* 3 and \\[x\\] and a_b and \\_x\\_');
    expect(md('<p># not a heading</p><p>1. not a list</p>').markdown).toBe('\\# not a heading\n\n1\\. not a list');
  });

  it('reading view of this app: wikilinks and tags back to Obsidian syntax', () => {
    expect(md('<p><a class="internal-link" data-href="Ordner/Notiz.md" href="#">Notiz</a> und <a class="internal-link" data-href="B.md" href="#">anders</a> <a class="tag" data-tag="todo" href="#">#todo</a></p>').markdown).toBe('[[Ordner/Notiz]] und [[B|anders]] #todo');
  });

  it('plain divs and spans are not "rich" (paste text/plain instead)', () => {
    expect(md('<div><span style="color:red">const</span> a</div><div>b</div>').rich).toBe(false);
    expect(md('<p><b>x</b></p>').rich).toBe(true);
  });

  it('skips scripts, styles and comments', () => {
    expect(md('<style>p{}</style><!--StartFragment--><p><b>a</b></p><script>alert(1)</script>').markdown).toBe('**a**');
  });

  it('finds HTML that is nothing but images', () => {
    expect(htmlImageSources(parse('<meta charset="utf-8"><img src="https://ex.com/a.png">'))).toEqual(['https://ex.com/a.png']);
    expect(htmlImageSources(parse('<p>text <img src="https://ex.com/a.png"></p>'))).toBeNull();
  });
});

describe('URL over a selection', () => {
  it('wraps the selection', () => {
    expect(linkOverSelection('Vault Server', 'https://example.com ')).toBe('[Vault Server](https://example.com)');
    expect(linkOverSelection('a [b]', 'https://x.y/(1)')).toBe('[a \\[b\\]](<https://x.y/(1)>)');
  });

  it('does not apply to non-URLs, URL selections, multi-line or empty selections', () => {
    expect(linkOverSelection('word', 'not a url')).toBeNull();
    expect(linkOverSelection('https://a.b', 'https://c.d')).toBeNull();
    expect(linkOverSelection('two\nlines', 'https://c.d')).toBeNull();
    expect(linkOverSelection('', 'https://c.d')).toBeNull();
    expect(linkOverSelection('[[Note]]', 'https://c.d')).toBeNull();
  });
});

describe('planPaste', () => {
  const filesOf = (p: ReturnType<typeof planPaste>) => (p?.kind === 'files' ? p.files.map((f) => [f.name, f.type, f.size]) : p);

  it('screenshot (items only) → files; the generic name "image.png" is dropped so the uploader names it', () => {
    expect(filesOf(planPaste(clip({ items: [png()] }), { parse }))).toEqual([['', 'image/png', 4]]);
  });

  it('Chrome "Copy image" (file + <img> HTML) → the file', () => {
    expect(filesOf(planPaste(clip({ items: [png()], data: { 'text/html': '<img src="https://ex.com/a.png">' } }), { parse }))).toEqual([['', 'image/png', 4]]);
  });

  it('generic clipboard names go, real names stay (K-9)', () => {
    const named = (name: string) => filesOf(planPaste(clip({ items: [new File(['x'], name, { type: 'image/png' })] }), { parse }));
    expect(named('Pasted Graphic 2.png')).toEqual([['', 'image/png', 1]]);
    expect(named('blob')).toEqual([['', 'image/png', 1]]);
    expect(named('.png')).toEqual([['', 'image/png', 1]]);
    expect(named('Bildschirmfoto 2026-10-20.png')).toEqual([['Bildschirmfoto 2026-10-20.png', 'image/png', 1]]);
    expect(named('image-of-cat.png')).toEqual([['image-of-cat.png', 'image/png', 1]]);
  });

  it('Word/Excel (picture of the text + HTML with text) → Markdown, not the picture', () => {
    const plan = planPaste(clip({ items: [png()], data: { 'text/html': '<p><b>Umsatz</b> 2026</p>', 'text/plain': 'Umsatz 2026' } }), { parse });
    expect(plan).toEqual({ kind: 'text', text: '**Umsatz** 2026' });
  });

  it('HTML with only a data: image → image sources to upload', () => {
    expect(planPaste(clip({ data: { 'text/html': `<img src="${PIXEL}">` } }), { parse })).toEqual({ kind: 'image-sources', srcs: [PIXEL] });
  });

  it('Safari "Copy image" with only an external URL → embed by URL (never fetched)', () => {
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/a b.png">' } }), { parse })).toEqual({ kind: 'text', text: '![](<https://ex.com/a b.png>)' });
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/a.png">' } }), { parse, markdown: false })).toBeNull();
  });

  it('URL over a selection → link', () => {
    expect(planPaste(clip({ data: { 'text/plain': 'https://ex.com' } }), { parse, selection: 'hier' })).toEqual({ kind: 'text', text: '[hier](https://ex.com)' });
  });

  it('rich HTML → Markdown; plain HTML, VS Code and the composer → default paste', () => {
    expect(planPaste(clip({ data: { 'text/html': '<h2>Hi</h2>', 'text/plain': 'Hi' } }), { parse })).toEqual({ kind: 'text', text: '## Hi' });
    expect(planPaste(clip({ data: { 'text/html': '<div>a</div>', 'text/plain': 'a' } }), { parse })).toBeNull();
    expect(planPaste(clip({ data: { 'text/html': '<div><b>let</b> a</div>', 'text/plain': 'let a', 'vscode-editor-data': '{}' } }), { parse })).toBeNull();
    expect(planPaste(clip({ data: { 'text/html': '<h2>Hi</h2>', 'text/plain': 'Hi' } }), { parse, markdown: false })).toBeNull();
    expect(planPaste(clip({ data: { 'text/plain': 'just text' } }), { parse })).toBeNull();
  });

  it('Mod-Shift-V (plain) → default paste, even with HTML or files', () => {
    expect(planPaste(clip({ items: [png()], data: { 'text/html': '<h2>Hi</h2>' } }), { parse, plain: true })).toBeNull();
  });
});

describe('Mod-Shift-V flag', () => {
  it('is consumed by the next paste and expires', () => {
    const view = {};
    armPlainPaste(view, 1000);
    expect(takePlainPaste(view, 1500)).toBe(true);
    expect(takePlainPaste(view, 1500)).toBe(false);
    armPlainPaste(view, 1000);
    expect(takePlainPaste(view, 3000)).toBe(false);
  });
});

describe('editor wiring', () => {
  it('the paste handler uses planPaste (items, HTML, links), Mod-Shift-V is bound, code stays plain', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const branch = src.slice(src.indexOf('    paste(e, view) {'), src.indexOf('    drop(e, view) {'));
    expect(branch).toContain('applyPaste(view, e.clipboardData, opts, takePlainPaste(view))');
    expect(branch).not.toContain('clipboardData?.files');
    const apply = src.slice(src.indexOf('function applyPaste('), src.indexOf('export function pasteClipboard('));
    expect(apply).toContain('planPaste(data');
    expect(apply).toContain('inCode(view.state');
    expect(apply).toContain('inFrontmatter(view.state');
    expect(apply).toContain('imageSourcesToFiles(plan.srcs)');
    expect(apply).toContain('linkFor: opts.linkFor');
    // K-11: the fallback checks focus and read-only again after the timeout.
    expect(src).toContain('if (!takePlainPaste(view) || !view.hasFocus || view.state.readOnly) return;');
    // K-13: imports at the top.
    expect(src.indexOf("from './paste.js'")).toBeLessThan(src.indexOf('export '));
    expect(src).toContain("key: 'Mod-Shift-v'");
    expect(src).toMatch(/linkHandlers\(opts\),\s*editorOptionsFacet\.of\(opts\),\s*plainPasteKeymap,/);
  });
});

describe('review fixes (2.18.2)', () => {
  it('K-1: emphasis around very long whitespace is linear', () => {
    const pad = '&nbsp;'.repeat(30000);
    const t0 = performance.now();
    expect(md(`<p><b>x${pad}y</b></p>`).markdown).toBe('**x y**');
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('K-2: URL over a selection only up to 2000 characters', () => {
    expect(linkOverSelection('a'.repeat(2000), 'https://x.y')).not.toBeNull();
    expect(linkOverSelection('a'.repeat(2001), 'https://x.y')).toBeNull();
  });

  it('K-3: unsafe internal links and tags stay text; the vault link format is used', () => {
    expect(md('<p><a class="internal-link" data-href="a]]b.md">x</a> <a class="internal-link" data-href="a|b.md">y</a> <a class="tag" data-tag="a b">#a b</a></p>').markdown).toBe('x y #a b');
    const wiki = (p: string) => `[[${p.split('/').pop()!.replace(/\.md$/, '')}]]`;
    expect(md('<p><a class="internal-link" data-href="Ordner/Notiz.md" data-heading="Teil 2">Notiz</a></p>', wiki).markdown).toBe('[[Notiz#Teil 2]]');
    expect(md('<p><a class="internal-link" data-href="Ordner/Notiz.md">anders</a></p>', wiki).markdown).toBe('[[Notiz|anders]]');
    const mdLink = (p: string) => `[${p.split('/').pop()!.replace(/\.md$/, '')}](${encodeURI(p)})`;
    expect(md('<p><a class="internal-link" data-href="Ordner/Notiz.md" data-heading="Teil 2">Notiz</a></p>', mdLink).markdown).toBe('[Notiz](Ordner/Notiz.md#Teil%202)');
    expect(md('<p><a class="internal-link" data-href="Notiz.md" data-heading="a]b">Notiz</a></p>').markdown).toBe('[[Notiz]]');
  });

  it('K-6: data: URLs above ~20 MB are skipped', () => {
    expect(dataUrlToFile('data:image/png;base64,' + 'A'.repeat(MAX_DATA_URL))).toBeNull();
  });

  it('K-8: readClipboard takes one picture per item (PNG first) and joins texts with a newline', async () => {
    const item = (types: Record<string, Blob>) => ({ types: Object.keys(types), getType: async (t: string) => types[t] });
    const data = await readClipboard({
      read: async () => [item({ 'image/tiff': new Blob(['t'], { type: 'image/tiff' }), 'image/png': new Blob(['pp'], { type: 'image/png' }), 'text/plain': new Blob(['eins']) }), item({ 'text/plain': new Blob(['zwei']) })] as unknown as ClipboardItems,
    });
    expect(Array.from(data!.files!).map((f) => [f.type, f.size])).toEqual([['image/png', 2]]);
    expect(data!.getData('text/plain')).toBe('eins\nzwei');
    expect(await readClipboard({ read: async () => Promise.reject(new Error('denied')) })).toBeNull();
    expect(await readClipboard(undefined)).toBeNull();
  });

  it('K-14: code and frontmatter boundaries', () => {
    const st = (doc: string) => EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    const a = st('Text `x` und mehr');
    const tick = a.doc.toString().indexOf('`');
    expect(inCode(a, tick + 1)).toBe(true);
    expect(inCode(a, tick + 3)).toBe(false); // right after the closing backtick
    expect(inCode(a, a.doc.toString().indexOf('`'))).toBe(false); // right before the opening one
    const b = st('```\ncode\n```\nnach');
    expect(inCode(b, 5)).toBe(true);
    expect(inCode(b, b.doc.toString().indexOf('nach'))).toBe(false);
    const c = st('---\ntitle: a\n---\nText');
    expect(inFrontmatter(c, 6)).toBe(true);
    expect(inFrontmatter(c, c.doc.toString().indexOf('Text'))).toBe(false);
    expect(inFrontmatter(c, 0)).toBe(false);
    expect(inFrontmatter(st('Text\n---\n'), 6)).toBe(false);
  });
});

describe('second review (2.18.2)', () => {
  const st = (doc: string) => EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });

  it('N-1: unclosed fences and indented code count as code up to their end', () => {
    const a = st('text\n```js\n');
    expect(inCode(a, a.doc.length)).toBe(true);
    const b = st('```js\nfoo');
    expect(inCode(b, b.doc.length)).toBe(true);
    const c = st('    code');
    expect(inCode(c, c.doc.length)).toBe(true);
    const d = st('a\n\n    code\nnext');
    expect(inCode(d, d.doc.toString().indexOf('next'))).toBe(false);
    const e = st('```\nx\n```');
    expect(inCode(e, e.doc.length)).toBe(false); // closed: behind the fence is outside
    expect(inCode(e, 0)).toBe(false);
  });

  it('N-3: long <br> runs and whitespace in code blocks are linear', () => {
    let t0 = performance.now();
    expect(md(`<p><b>x</b>${'<br>'.repeat(30000)}y</p>`).markdown).toBe('**x**\n\ny');
    expect(performance.now() - t0).toBeLessThan(1000);
    t0 = performance.now();
    expect(md(`<pre>x${' \t'.repeat(30000)}y</pre>`).markdown).toBe('```\nx' + ' \t'.repeat(30000) + 'y\n```');
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it('N-6: one screenshot in PNG and TIFF is one picture (PNG); named files stay', () => {
    const plan = planPaste(clip({ items: [new File(['t'], 'image.tiff', { type: 'image/tiff' }), new File(['pp'], 'image.png', { type: 'image/png' })] }), { parse });
    expect(plan?.kind === 'files' && plan.files.map((f) => [f.name, f.type])).toEqual([['', 'image/png']]);
    const named = planPaste(clip({ items: [new File(['a'], 'a.tiff', { type: 'image/tiff' }), new File(['b'], 'b.png', { type: 'image/png' })] }), { parse });
    expect(named?.kind === 'files' && named.files.map((f) => f.name)).toEqual(['a.tiff', 'b.png']);
  });

  it('N-7: one import of @codemirror/language', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    expect(src.match(/from '@codemirror\/language'/g)).toHaveLength(1);
  });
});

describe('Q-8: alt text of pasted images', () => {
  it('external images keep their alt text, escaped', () => {
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/bild.png" alt="Web">' } }), { parse })).toEqual({ kind: 'text', text: '![Web](https://ex.com/bild.png)' });
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/a.png" alt="a [b]\n c\\d">' } }), { parse })).toEqual({ kind: 'text', text: '![a \\[b\\] c\\\\d](https://ex.com/a.png)' });
    expect(md('<p>x <img src="https://ex.com/a.png" alt="[1]"></p>').markdown).toBe('x ![\\[1\\]](https://ex.com/a.png)');
  });

  it('uploaded images (data:) go as files without alt, like Obsidian\'s "Pasted image"', () => {
    expect(planPaste(clip({ data: { 'text/html': `<img src="${PIXEL}" alt="Web">` } }), { parse })).toEqual({ kind: 'image-sources', srcs: [PIXEL] });
  });
});

describe('Q-8 follow-up: | and backticks in alt text', () => {
  it('"|" becomes " / " (no width, no broken table row), backticks are escaped', () => {
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/l.png" alt="Logo | 2024">' } }), { parse })).toEqual({ kind: 'text', text: '![Logo / 2024](https://ex.com/l.png)' });
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/l.png" alt="a|300">' } }), { parse })).toEqual({ kind: 'text', text: '![a / 300](https://ex.com/l.png)' });
    expect(planPaste(clip({ data: { 'text/html': '<img src="https://ex.com/c.png" alt="`code`">' } }), { parse })).toEqual({ kind: 'text', text: '![\\`code\\`](https://ex.com/c.png)' });
    expect(md('<table><tr><th>Bild</th></tr><tr><td><img src="https://ex.com/l.png" alt="A|B"></td></tr></table>').markdown).toBe('| Bild |\n| --- |\n| ![A / B](https://ex.com/l.png) |');
  });
});
