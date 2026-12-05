import { frontmatterBlock, getProperty, setProperty, splitFrontmatter, updateFrontmatter, type TextEdit } from '@vault/markdown';
import { parseDocument, isMap } from 'yaml';
import type { EditorState, TransactionSpec } from '@codemirror/state';

/**
 * "Insert template" like Obsidian (Q-35): the template's properties are merged into the note's frontmatter (no second
 * `---` block in the middle of the text), the rest goes to the cursor. Lists (tags, aliases …) are united, a property
 * the note already has keeps its value. Returns the text changes in the note's coordinates, sorted.
 */
export function planTemplateInsert(note: string, template: string, at: { from: number; to: number }, prefix = ''): TextEdit[] {
  return planTemplate(note, template, at, prefix).edits;
}

/** The edits of `planTemplateInsert` and which one carries the template's text (null: properties only). */
export function planTemplate(note: string, template: string, at: { from: number; to: number }, prefix = ''): { edits: TextEdit[]; body: TextEdit | null } {
  const tplBlock = frontmatterBlock(template);
  // The template's text with the note's line endings (Q-141: a CRLF note got LF lines in the middle). The properties
  // are written with them by updateFrontmatter. Editor and live document hold "\n" only (Q-156): a template read from
  // a CRLF/CR file never brings a "\r" into them – also not into a note without a line break.
  const nl = note.indexOf('\n');
  const raw = tplBlock ? template.slice(tplBlock.to) : template;
  const body = raw.replace(/\r\n?|\n/g, nl > 0 && note[nl - 1] === '\r' ? '\r\n' : '\n');
  let fmEdit: TextEdit | null = null;
  if (tplBlock) {
    const tpl = parseDocument(tplBlock.yaml);
    const props = !tpl.errors.length && isMap(tpl.contents) ? (tpl.toJSON() as Record<string, unknown>) : null;
    if (props) {
      try {
        fmEdit = updateFrontmatter(note, (doc) => {
          for (const [key, value] of Object.entries(props)) {
            const current = getProperty(doc, key);
            if (current === undefined || current === null || current === '') setProperty(doc, key, value);
            else if (Array.isArray(current) || Array.isArray(value)) {
              const list = [...(Array.isArray(current) ? current : [current])];
              for (const v of Array.isArray(value) ? value : [value]) if (v !== null && v !== undefined && !list.some((x) => String(x) === String(v))) list.push(v);
              if (list.length !== (Array.isArray(current) ? current.length : 1)) setProperty(doc, key, list);
            }
          }
        });
      } catch {
        // Broken properties in the note: leave them alone, insert the template's text only.
        fmEdit = null;
      }
    }
  }
  // The cursor in the note's frontmatter: the text goes right after it.
  const block = frontmatterBlock(note);
  const pos = block && at.from < block.to ? { from: block.to, to: Math.max(block.to, at.to) } : at;
  const edits: TextEdit[] = [];
  if (fmEdit) edits.push(fmEdit);
  // `prefix` (a line break in the reading view) goes in front of the text only, never in front of the template's
  // properties – "\n---" would not be read as frontmatter.
  const bodyEdit = body ? { from: pos.from, to: pos.to, insert: prefix + body } : null;
  if (bodyEdit) edits.push(bodyEdit);
  return { edits, body: bodyEdit };
}

/**
 * The editor transaction of "insert template": all edits at once, the cursor behind the inserted text – mapped
 * through the changes, since the frontmatter in front of it may grow or shrink.
 */
export function templateTransaction(state: EditorState, template: string): TransactionSpec {
  const { edits, body } = planTemplate(state.doc.toString(), template, state.selection.main);
  const changes = state.changes(edits);
  return { changes, selection: body ? { anchor: changes.mapPos(body.to, 1) } : undefined, scrollIntoView: true, userEvent: 'input.template' };
}

/** The note's text after the edits (they don't overlap; applied from the end). */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  let out = text;
  // From the end; at the same place the later edit first, so the earlier one stays in front (like CodeMirror).
  const order = edits.map((e, i) => ({ e, i })).sort((a, b) => b.e.from - a.e.from || b.i - a.i);
  for (const { e } of order) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return out;
}

/** Where a template goes in the reading view: at the end of the note (on a line of its own). */
export function endOfNote(note: string): { from: number; to: number; prefix: string } {
  const { body } = splitFrontmatter(note);
  return { from: note.length, to: note.length, prefix: note.endsWith('\n') || !body.trim() ? '' : '\n' };
}

/** Resolves once the live document has its text (true), or false after `ms`. */
export function whenSynced(handle: { synced: boolean; subscribe(fn: () => void): () => void }, ms = 5000): Promise<boolean> {
  if (handle.synced) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      unsub();
      resolve(handle.synced);
    }, ms);
    const unsub = handle.subscribe(() => {
      if (!handle.synced) return;
      clearTimeout(timer);
      unsub();
      resolve(true);
    });
  });
}
