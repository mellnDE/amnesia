import { BaseContext } from './evaluate.js';
import { BooleanValue, DateValue, DurationValue, FileValue, LinkValue, ListValue, NumberValue, StringValue, TagListValue, type BaseFile, type Value } from './values.js';

/*
 * Widgets of formula columns like Obsidian's filter editor: it evaluates the formula against a mock note
 * whose properties hold a sample value of their type (MockContext / "y$" in 1.14) and uses the result's
 * type to choose the operators.
 */

const MOCK: Record<string, unknown> = { text: '', file: '', folder: '', number: 0, checkbox: true, multitext: [''], aliases: [''], tags: [''] };

/** Filter-editor widget of a value class (measured for every value class in Obsidian 1.14.4). */
function widgetOfValue(v: Value): string {
  if (v instanceof NumberValue) return 'number';
  if (v instanceof BooleanValue) return 'checkbox';
  if (v instanceof DateValue) return v.time ? 'datetime' : 'date';
  if (v instanceof DurationValue) return 'duration';
  if (v instanceof FileValue) return 'file-object';
  if (v instanceof TagListValue) return 'tags';
  if (v instanceof ListValue) return 'multitext';
  if (v instanceof LinkValue) return 'link';
  if (v instanceof StringValue) return 'text';
  // null, errors, objects: only is / is not / is empty
  return 'unknown';
}

/**
 * "formula.x" → widget, for every formula of the base. `widgets` are the property widgets (lower-case
 * keys); `files` lets file()/link lookups resolve like in Obsidian; `this` is the mock note.
 */
export function formulaWidgets(formulas: Record<string, string>, widgets: Record<string, string>, files: BaseFile[] = []): Record<string, string> {
  const today = new Date().toISOString().slice(0, 10);
  const props: Record<string, unknown> = {};
  for (const [k, w] of Object.entries(widgets)) props[k] = w === 'date' ? today : w === 'datetime' ? `${today}T00:00` : MOCK[w];
  const mock: BaseFile = { path: '\u0000mock.md', size: 0, ctime: 0, mtime: 0, props };
  const ctx = new BaseContext([...files, mock], { formulas, thisPath: mock.path });
  const row = ctx.row(mock);
  const out: Record<string, string> = {};
  for (const name of Object.keys(formulas)) {
    try {
      out[`formula.${name}`] = widgetOfValue(row.getValue(`formula.${name}`));
    } catch {
      out[`formula.${name}`] = 'unknown';
    }
  }
  return out;
}
