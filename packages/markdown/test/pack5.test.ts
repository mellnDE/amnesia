import { describe, expect, it } from 'vitest';
import { addTag, applyEdit, extractMetadata, frontmatterTags, removeProperty, removeTag, renameProperty, renderMarkdown, safeStyle, setProperty, updateFrontmatter } from '../src/index.js';

const edit = (text: string, fn: Parameters<typeof updateFrontmatter>[1]) => applyEdit(text, updateFrontmatter(text, fn));

describe('frontmatter editing', () => {
  it('keeps comments, order and untouched formatting', () => {
    const t = '---\n# Kopf\ntitle: Hallo # wichtig\nnum: 1\n---\nBody';
    expect(edit(t, (d) => setProperty(d, 'num', 2))).toBe('---\n# Kopf\ntitle: Hallo # wichtig\nnum: 2\n---\nBody');
  });
  it('creates and removes the block', () => {
    const t = 'Text';
    const a = edit(t, (d) => addTag(d, '#neu'));
    expect(a).toBe('---\ntags:\n  - neu\n---\nText');
    expect(edit(a, (d) => removeTag(d, 'neu'))).toBe('Text');
    expect(updateFrontmatter('---\na: 1\n---\n', (d) => setProperty(d, 'a', 1))).toBeNull();
  });
  it('tags: no duplicates (case-insensitive), string lists become YAML lists', () => {
    expect(updateFrontmatter('---\ntags: [a, B]\n---\n', (d) => addTag(d, 'b'))).toBeNull();
    expect(edit('---\ntags: a, b\n---\n', (d) => addTag(d, 'c'))).toBe('---\ntags:\n  - a\n  - b\n  - c\n---\n');
    expect(edit('---\ntag: x\n---\n', (d) => removeTag(d, 'x'))).toBe('');
    expect(frontmatterTags('---\ntags:\n  - "#eins"\n  - zwei\n---\n#inline')).toEqual(['eins', 'zwei']);
  });
  it('rename and remove properties', () => {
    expect(edit('---\nalt: 1\nb: 2\n---\n', (d) => renameProperty(d, 'alt', 'neu'))).toBe('---\nneu: 1\nb: 2\n---\n');
    expect(edit('---\na: 1\nb: 2\n---\n', (d) => removeProperty(d, 'a'))).toBe('---\nb: 2\n---\n');
  });
  it('refuses to rewrite invalid YAML', () => {
    expect(() => updateFrontmatter('---\na: [x\n---\n', (d) => setProperty(d, 'b', 1))).toThrow(/YAML/);
  });
});

describe('Textmarker / Colorful rendering', () => {
  it('keeps only safe color declarations', () => {
    expect(safeStyle('background: #FFB8EBA6;')).toBe('background: #FFB8EBA6');
    expect(safeStyle('color: rgb(10, 20, 30); position: fixed; top: 0')).toBe('color: rgb(10, 20, 30)');
    expect(safeStyle('background: url(javascript:alert(1))')).toBe('');
    expect(safeStyle('color: expression(alert(1))')).toBe('');
    expect(safeStyle('background-image: url(x); color: red !important')).toBe('color: red');
    expect(safeStyle('color: inherit')).toBe('');
  });
  it('renders marks and colored spans, drops unsafe styles', () => {
    const html = renderMarkdown('<mark style="background: #FFB8EBA6;">a</mark> <span style="color: #E5484D; position:absolute">b</span> <div style="color:red">c</div> <font color="blue">d</font> <span style="background:url(x)">e</span>');
    expect(html).toContain('<mark style="background: #FFB8EBA6">a</mark>');
    expect(html).toContain('<span style="color: #E5484D">b</span>');
    expect(html).toContain('<span style="color: blue">d</span>');
    expect(html).not.toMatch(/position|url\(|<div style/);
  });
  it('hex colors inside HTML attributes are no tags', () => {
    expect(extractMetadata('<span style="color: #E5484D;">x</span> #echt').tags).toEqual(['echt']);
  });
  it('marks tasks with their source line and base blocks as placeholders', () => {
    const html = renderMarkdown('---\na: 1\n---\nText\n\n- [ ] eins\n- [x] zwei\n\n```base\nviews: []\n```\n\n![[Liste.base#Alle]]', { resolve: (t) => t });
    expect(html).toContain('data-line="5"');
    expect(html).toContain('data-line="6"');
    expect(html).toContain('class="base-embed" data-base="views: []"');
    expect(html).toContain('data-path="Liste.base" data-view="Alle"');
  });
});
