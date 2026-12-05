import { isMap, isScalar, isSeq, parse as parseYaml, parseDocument, stringify as stringifyYaml, YAMLSeq, type Document } from 'yaml';

import { t } from '@vault/shared';

/** A single text replacement (applied to Y.Text or a string). */
export interface TextEdit {
  from: number;
  to: number;
  insert: string;
}

/** The empty block `---\n---` first (Q-141: it was not found, or the YAML ran on to a later `---`). */
const BLOCK_RE = /^---\r?\n(?:|([\s\S]*?)\r?\n)---[ \t]*(?:\r?\n|$)/;

/** Location of the frontmatter block (including the --- delimiters), or null. */
export function frontmatterBlock(text: string): { from: number; to: number; yaml: string } | null {
  const m = BLOCK_RE.exec(text);
  if (!m) return null;
  return { from: 0, to: m[0].length, yaml: m[1] ?? '' };
}

/** Line ending of the note (that of its first line): new frontmatter is written with it (Q-141). */
function lineEnding(text: string): string {
  const nl = text.indexOf('\n');
  return nl > 0 && text[nl - 1] === '\r' ? '\r\n' : '\n';
}

export function applyEdit(text: string, edit: TextEdit | null): string {
  return edit ? text.slice(0, edit.from) + edit.insert + text.slice(edit.to) : text;
}

/** Like Obsidian: empty values as "key:", flow lists without inner padding ("[a, b]"). */
const FM_STRINGIFY = { lineWidth: 0, indentSeq: true, nullStr: '', flowCollectionPadding: false } as const;

/**
 * Changes the frontmatter of a note through the YAML document model, so comments, key order and
 * formatting of untouched values survive. Creates the block when missing and removes it when the
 * last property is deleted. Returns null if nothing changed.
 */
export function updateFrontmatter(text: string, mutate: (doc: Document) => void): TextEdit | null {
  const block = frontmatterBlock(text);
  const doc = parseDocument(block?.yaml ?? '');
  if (doc.errors.length) throw new Error(t('Die Eigenschaften (YAML) der Notiz sind fehlerhaft – bitte im Quelltext korrigieren'));
  if (doc.contents && !isMap(doc.contents)) throw new Error(t('Die Eigenschaften der Notiz sind keine Schlüssel-Wert-Liste'));
  const unchanged = doc.toString(FM_STRINGIFY);
  mutate(doc);
  // Nothing changed semantically: leave the text (and its formatting) alone.
  if (block && doc.toString(FM_STRINGIFY) === unchanged) return null;
  const empty = !doc.contents || (isMap(doc.contents) && doc.contents.items.length === 0);
  let insert = '';
  if (!empty) {
    const yaml = doc.toString(FM_STRINGIFY);
    insert = `---\n${yaml.endsWith('\n') ? yaml : yaml + '\n'}---\n`;
    const eol = lineEnding(text);
    if (eol !== '\n') insert = insert.replace(/\n/g, eol);
  }
  const from = block?.from ?? 0;
  const to = block?.to ?? 0;
  if (text.slice(from, to) === insert) return null;
  return { from, to, insert };
}

/** Plain JS value of a property (lists as arrays). */
export function getProperty(doc: Document, key: string): unknown {
  const v = doc.get(key, true);
  if (v === undefined) return undefined;
  return isScalar(v) ? v.value : (v as any)?.toJSON?.() ?? v;
}

export function setProperty(doc: Document, key: string, value: unknown) {
  if (!doc.contents) doc.contents = doc.createNode({}) as any;
  // Keep the existing node (and its comments) when only a scalar value changes.
  const existing = doc.get(key, true);
  if (isScalar(existing) && (value === null || typeof value !== 'object')) {
    existing.value = value;
    return;
  }
  const node = doc.createNode(value);
  if (isSeq(node)) node.flow = false;
  doc.set(key, node);
}

export function removeProperty(doc: Document, key: string) {
  doc.delete(key);
}

export function renameProperty(doc: Document, from: string, to: string) {
  if (from === to || !doc.has(from)) return;
  const map = doc.contents as any;
  const pair = map.items.find((p: any) => (isScalar(p.key) ? p.key.value : p.key) === from);
  if (pair) pair.key = doc.createNode(to);
}

const tagKey = (doc: Document) => (doc.has('tags') ? 'tags' : doc.has('tag') ? 'tag' : 'tags');

function tagList(doc: Document): string[] {
  const v = getProperty(doc, tagKey(doc));
  if (Array.isArray(v)) return v.filter((x) => x != null).map(String);
  if (typeof v === 'string') return v.split(/[,\s]+/).filter(Boolean);
  return [];
}

const cleanTag = (t: string) => t.trim().replace(/^#/, '');

/** Adds a tag to the frontmatter (as YAML list, without "#", like Obsidian). */
export function addTag(doc: Document, tag: string) {
  const t = cleanTag(tag);
  if (!t) return;
  const list = tagList(doc).map(cleanTag);
  if (list.some((x) => x.toLowerCase() === t.toLowerCase())) return;
  const key = tagKey(doc);
  const node = doc.get(key, true);
  if (isSeq(node)) {
    (node as YAMLSeq).flow = false;
    (node as YAMLSeq).add(doc.createNode(t));
  } else setProperty(doc, key, [...list, t]);
}

export function removeTag(doc: Document, tag: string) {
  const t = cleanTag(tag).toLowerCase();
  const key = tagKey(doc);
  const node = doc.get(key, true);
  if (isSeq(node)) {
    const seq = node as YAMLSeq;
    seq.flow = false;
    seq.items = seq.items.filter((i: any) => cleanTag(String(isScalar(i) ? i.value : i)).toLowerCase() !== t);
    if (!seq.items.length) doc.delete(key);
    return;
  }
  const rest = tagList(doc).filter((x) => cleanTag(x).toLowerCase() !== t);
  if (rest.length) setProperty(doc, key, rest);
  else doc.delete(key);
}

/** Tags written in the frontmatter (without "#"). */
export function frontmatterTags(text: string): string[] {
  const block = frontmatterBlock(text);
  if (!block) return [];
  const doc = parseDocument(block.yaml);
  if (doc.errors.length || !isMap(doc.contents)) return [];
  return tagList(doc).map(cleanTag).filter(Boolean);
}

/**
 * Changes the frontmatter like Obsidian's fileManager.processFrontMatter (measured against Obsidian 1.14):
 * the block is parsed to plain values (YAML 1.2, dates stay text) and written anew – quotes only where
 * needed, lists as block lists, comments dropped. The delimiter lines stay as they are; without a block
 * one is added at the top; when the last property goes, the block goes. Returns null if nothing changed.
 */
export function rewriteFrontmatter(text: string, mutate: (fm: Record<string, unknown>) => void): TextEdit | null {
  // The empty block first (Q-141), else "---\n---\nText\n---" would read "---\nText" as its YAML.
  const m = /^---(\r?\n)(?:|([\s\S]*?)\r?\n)---([ \t]*)(\r?\n|$)/.exec(text);
  let fm: Record<string, unknown> = {};
  if (m) {
    const parsed = parseYaml(m[2] ?? '');
    if (parsed !== null && parsed !== undefined) {
      if (typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('Die Eigenschaften der Notiz sind keine Schlüssel-Wert-Liste'));
      fm = parsed as Record<string, unknown>;
    }
  }
  mutate(fm);
  const empty = Object.keys(fm).length === 0;
  // LF lines also in a CRLF note: measured so in Obsidian (fixture case 6).
  const yaml = empty ? '' : stringifyYaml(fm, FM_STRINGIFY);
  let edit: TextEdit;
  if (!m) {
    if (empty) return null;
    edit = { from: 0, to: 0, insert: `---\n${yaml}---\n` };
  } else if (empty) edit = { from: 0, to: m[0].length, insert: '' };
  else {
    const head = `---${m[1]}`;
    edit = { from: head.length, to: m[0].length, insert: `${yaml}---${m[3]}${m[4]}` };
  }
  return text.slice(edit.from, edit.to) === edit.insert ? null : edit;
}
